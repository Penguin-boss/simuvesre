import type { ParameterValues, SimulationResult } from '../simulations/types';
import type { RegisteredSimulation } from '../simulations/registry';
import { getSimulation } from '../simulations/registry';
import { getLoss, GRADIENT_TOLERANCE, runGradientDescent, type GradientRun, type LossId } from '../simulations/gradientDescent/engine';
import { parseMeasurementValue } from './quantity';
import { sanitizeParams } from './validation';
import { detectComparison, defaultComparisonSides, type ComparisonSides } from './comparison';
import { isComparisonRequest } from './nlu';

/**
 * Deterministic dynamics classification.
 *
 * For gradient descent the closed-form analysis of the quadratic bowl is used
 * where it applies (error multiplier 1 − η f″), while the double well is
 * classified empirically from the engine's own iterates plus the local
 * curvature f″(x) = 3x² − 1. Nothing here asks a language model to decide
 * whether a run overshoots, oscillates or diverges.
 */

export type GradientRegime =
  | 'stationary-nonminimum'
  | 'converged-at-start'
  | 'one-step-convergence'
  | 'monotone-convergence'
  | 'oscillatory-convergence'
  | 'undamped-oscillation'
  | 'growing-oscillation'
  | 'divergence';

export interface GradientDynamics {
  lossFunction: LossId;
  lossLabel: string;
  formula: string;
  gradientFormula: string;
  learningRate: number;
  initialX: number;
  maxIterations: number;
  /** Authoritative classification of the iteration. */
  regime: GradientRegime;
  /** Human-readable regime, e.g. "monotone convergence". */
  label: string;
  /** True when the classification follows from the closed-form quadratic analysis. */
  analytic: boolean;
  curvature: { kind: 'constant' | 'local'; value: number; note: string };
  /** Quadratic only: per-step error multiplier 1 − η. */
  errorFactor?: number;
  outcome: 'Converged' | 'Diverged' | 'Iteration limit' | 'Stationary, not a minimum';
  converged: boolean;
  diverged: boolean;
  iterations: number;
  signFlips: number;
  oscillates: boolean;
  overshoots: boolean;
  monotonicLoss: boolean;
  lossIncreased: boolean;
  basinSwitched: boolean | null;
  finalPosition: number | null;
  finalLoss: number | null;
  /** True when repeated application would converge (asymptotically) even if the budget stopped early. */
  convergesEventually: boolean;
  /** Semantic claim tags that are impossible for this run (e.g. 'overshoot', 'oscillation', 'divergence'). */
  impossibleClaims: string[];
  /** One engine-verified sentence describing the run. */
  statement: string;
  /** Short verified summary (used in repaired text, labels context and rationale). */
  brief: string;
}

const EPS = 1e-12;

function finiteOr(value: unknown, fallback: number): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function nearestMinimizerX(loss: ReturnType<typeof getLoss>, x: number): number {
  return loss.minimizers.reduce((best, m) => (Math.abs(m.x - x) < Math.abs(best.x - x) ? m : best), loss.minimizers[0]).x;
}

function fmt(value: number, digits = 3): string {
  return value.toFixed(digits);
}

function regimeLabel(regime: GradientRegime): string {
  switch (regime) {
    case 'stationary-nonminimum': return 'stationary, not a minimum';
    case 'converged-at-start': return 'converged at start';
    case 'one-step-convergence': return 'one-step convergence';
    case 'monotone-convergence': return 'monotone convergence';
    case 'oscillatory-convergence': return 'oscillatory convergence (overshoot)';
    case 'undamped-oscillation': return 'undamped oscillation';
    case 'growing-oscillation': return 'growing oscillation';
    case 'divergence': return 'divergence';
  }
}

/**
 * Classifies one gradient-descent run. Uses the closed-form update analysis
 * for the quadratic bowl (f″ = 1) and the engine's actual iterates plus local
 * curvature for the double well.
 */
export function classifyGradientDynamics(input: {
  lossFunction?: unknown;
  learningRate?: unknown;
  initialX?: unknown;
  maxIterations?: unknown;
}, computedRun?: GradientRun): GradientDynamics {
  const lossFunction: LossId = String(input.lossFunction) === 'double_well' ? 'double_well' : 'quadratic';
  const loss = getLoss(lossFunction);
  let learningRate = finiteOr(input.learningRate, 0.3);
  if (learningRate <= 0) learningRate = 0.3;
  const initialX = finiteOr(input.initialX, -1);
  const maxIterations = Math.min(500, Math.max(1, Math.round(finiteOr(input.maxIterations, 30))));
  const run = computedRun ?? runGradientDescent({ lossFunction, learningRate, initialX, maxIterations }, 'Current run');

  const xs = run.points.map((point) => point.x);
  const losses = run.points.map((point) => point.loss);
  let signFlips = 0;
  for (let i = 2; i < xs.length; i++) {
    const stepNow = xs[i] - xs[i - 1];
    const stepBefore = xs[i - 1] - xs[i - 2];
    if (stepNow * stepBefore < 0) signFlips += 1;
  }
  let lossIncreased = false;
  for (let i = 1; i < losses.length; i++) {
    if (losses[i] > losses[i - 1] + 1e-12) { lossIncreased = true; break; }
  }
  const monotonicLoss = !lossIncreased;
  const outcome: GradientDynamics['outcome'] = run.diverged ? 'Diverged' : run.stationaryNonMinimum ? 'Stationary, not a minimum' : run.converged ? 'Converged' : 'Iteration limit';
  const startGradient = Math.abs(run.points[0]?.gradient ?? 0) < GRADIENT_TOLERANCE;

  let regime: GradientRegime;
  let analytic = false;
  let errorFactor: number | undefined;
  let oscillates: boolean;
  let overshoots: boolean;
  let convergesEventually: boolean;
  let basinSwitched: boolean | null = null;

  if (lossFunction === 'quadratic') {
    analytic = true;
    errorFactor = 1 - learningRate;
    const absFactor = Math.abs(errorFactor);
    if (startGradient) regime = 'converged-at-start';
    else if (learningRate === 1) regime = 'one-step-convergence';
    else if (errorFactor > 0 && absFactor < 1) regime = 'monotone-convergence';
    else if (errorFactor < 0 && absFactor < 1) regime = 'oscillatory-convergence';
    else if (learningRate === 2) regime = 'undamped-oscillation';
    else regime = 'divergence';
    oscillates = !startGradient && errorFactor < 0;
    overshoots = !startGradient && learningRate > 1;
    convergesEventually = startGradient || absFactor < 1;
  } else {
    oscillates = false;
    overshoots = false;
    convergesEventually = false;
    if (run.stationaryNonMinimum) {
      regime = 'stationary-nonminimum';
    } else if (startGradient) {
      regime = 'converged-at-start';
      convergesEventually = true;
    } else if (run.diverged) regime = 'divergence';
    else {
      basinSwitched = Math.abs(initialX) > 1e-9 && Math.sign(initialX) !== Math.sign(run.finalX) && !run.diverged;
      if (run.converged) {
        regime = signFlips > 0 ? 'oscillatory-convergence' : 'monotone-convergence';
      } else if (signFlips > 0) {
        // Not converged within the budget and oscillating: distinguish constant
        // (undamped) from growing amplitude with an empirical envelope.
        const nearest = nearestMinimizerX(loss, run.finalX);
        const window = xs.slice(-8).map((x) => Math.abs(x - nearest));
        const half = Math.max(1, Math.floor(window.length / 2));
        const first = window.slice(0, half).reduce((a, b) => a + b, 0) / half;
        const second = window.slice(-half).reduce((a, b) => a + b, 0) / half;
        const ratio = first > 1e-12 ? second / first : 1;
        // Nonlinear double well: beyond the local linear limit the iterates can
        // either grow or saturate into a stable period-2 oscillation, so use a
        // generous band for "essentially constant amplitude".
        if (ratio > 1.1) regime = 'growing-oscillation';
        else if (ratio < 0.9) regime = 'oscillatory-convergence';
        else regime = 'undamped-oscillation';
      } else {
        regime = 'monotone-convergence';
      }
      oscillates = signFlips > 0;
      overshoots = signFlips > 0 || basinSwitched === true;
      convergesEventually = run.converged || regime === 'monotone-convergence' || regime === 'oscillatory-convergence';
    }
  }
  if (regime === 'divergence') {
    oscillates = signFlips > 0;
    overshoots = true;
    convergesEventually = false;
  }

  const impossibleClaims: string[] = [];
  if (!oscillates) impossibleClaims.push('oscillation', 'zigzag', 'sign-flip');
  if (!overshoots) impossibleClaims.push('overshoot');
  if (!run.diverged && regime !== 'divergence') impossibleClaims.push('divergence');
  if (oscillates || regime === 'undamped-oscillation' || regime === 'growing-oscillation' || regime === 'divergence' || regime === 'one-step-convergence') {
    impossibleClaims.push('monotone-convergence');
  }
  if (!convergesEventually) impossibleClaims.push('convergence');
  if (!run.converged) impossibleClaims.push('settled-within-budget');
  if (monotonicLoss) impossibleClaims.push('loss-increase');
  if (lossFunction === 'double_well') {
    if (basinSwitched === false) impossibleClaims.push('basin-switch');
    if (basinSwitched === true) impossibleClaims.push('stays-in-same-basin');
  }

  const curvature =
    lossFunction === 'quadratic'
      ? { kind: 'constant' as const, value: 1, note: 'f″(x) = 1 everywhere: per-step error factor is 1 − η.' }
      : { kind: 'local' as const, value: 2, note: 'f″(x) = 3x² − 1: f″ = 2 at the minima x = ±1 (local linear stability 0 < η < 1) and f″ = −1 at the barrier x = 0.' };

  const finalLoss = run.finalLoss;
  const finalPosition = run.finalX;
  const statement = buildGradientStatement({
    lossFunction, lossLabel: loss.label, learningRate, initialX, maxIterations, regime, outcome,
    converged: run.converged, diverged: run.diverged, iterations: run.steps, signFlips,
    oscillates, overshoots, monotonicLoss, basinSwitched, finalPosition, finalLoss, errorFactor,
    startGradient, startGradientValue: run.points[0]?.gradient ?? 0,
  });
  const brief = buildGradientBrief({ lossFunction, learningRate, initialX, regime, converged: run.converged, iterations: run.steps, signFlips, basinSwitched, finalPosition, errorFactor });

  return {
    lossFunction,
    lossLabel: loss.label,
    formula: loss.formula,
    gradientFormula: loss.gradientFormula,
    learningRate,
    initialX,
    maxIterations,
    regime,
    label: regimeLabel(regime),
    analytic,
    curvature,
    errorFactor,
    outcome,
    converged: run.converged,
    diverged: run.diverged,
    iterations: run.steps,
    signFlips,
    oscillates,
    overshoots,
    monotonicLoss,
    lossIncreased,
    basinSwitched,
    finalPosition,
    finalLoss,
    convergesEventually,
    impossibleClaims,
    statement,
    brief,
  };
}

function buildGradientBrief(d: {
  lossFunction: LossId;
  learningRate: number;
  initialX: number;
  regime: GradientRegime;
  converged: boolean;
  iterations: number;
  signFlips: number;
  basinSwitched: boolean | null;
  finalPosition: number | null;
  errorFactor?: number;
}): string {
  const eta = fmt(d.learningRate, 2);
  if (d.lossFunction === 'quadratic') {
    const f = d.errorFactor ?? 1 - d.learningRate;
    switch (d.regime) {
      case 'converged-at-start':
        return `η = ${eta} on the quadratic bowl: the starting point is ${d.initialX === 1 ? 'already the minimum' : 'already within the gradient tolerance'} (0 steps).`;
      case 'one-step-convergence':
        return `η = ${eta} on the quadratic bowl: error factor 0 → lands on the minimum in one step (no overshoot).`;
      case 'monotone-convergence':
        return d.converged
          ? `η = ${eta} on the quadratic bowl: error factor |1 − η| = ${fmt(f)} → monotone convergence with no overshoot or oscillation (converged in ${d.iterations} iterations).`
          : `η = ${eta} on the quadratic bowl: error factor |1 − η| = ${fmt(f)} → monotone slow convergence with no overshoot or oscillation; stopped at the iteration limit at x = ${fmt(d.finalPosition ?? 0)} within ${d.iterations} steps.`;
      case 'oscillatory-convergence':
        return d.converged
          ? `η = ${eta} on the quadratic bowl: error factor 1 − η = ${fmt(f)} → overshoots and alternates sign while shrinking (oscillatory convergence, ${d.iterations} iterations).`
          : `η = ${eta} on the quadratic bowl: error factor ${fmt(f)} → oscillatory convergence with overshoot; stopped at the iteration limit after ${d.iterations} steps.`;
      case 'undamped-oscillation':
        return 'η = 2.00 on the quadratic bowl: error factor −1 → undamped oscillation with constant amplitude (Iteration limit; neither convergence nor divergence).';
      default:
        return `η = ${eta} on the quadratic bowl: error factor ${fmt(f)} with |1 − η| > 1 → divergence (Outcome Diverged).`;
    }
  }
  const side = d.finalPosition !== null && d.finalPosition >= 0 ? 'right' : 'left';
  const crossed = d.basinSwitched === true ? '; crossed the barrier to the other basin' : '';
  switch (d.regime) {
    case 'stationary-nonminimum':
      return `double well at η = ${eta}: stopped near a local maximum, not a minimum.`;
    case 'converged-at-start':
      return `double well at η = ${eta}: starts at a stationary point (0 steps).`;
    case 'monotone-convergence':
      return d.converged
        ? `double well at η = ${eta} from x₀ = ${fmt(d.initialX)}: monotone convergence to the ${side} minimum in ${d.iterations} iterations (no overshoot or oscillation)${crossed}.`
        : `double well at η = ${eta}: monotone descent stopped at the iteration limit after ${d.iterations} steps (no oscillation).`;
    case 'oscillatory-convergence':
      return `double well at η = ${eta} from x₀ = ${fmt(d.initialX)}: oscillatory convergence to the ${side} minimum in ${d.iterations} iterations (${d.signFlips} direction reversals${crossed}).`;
    case 'undamped-oscillation':
      return `double well at η = ${eta} from x₀ = ${fmt(d.initialX)}: undamped oscillation around the ${side} minimum with essentially constant amplitude (Iteration limit; neither convergence nor divergence).`;
    case 'growing-oscillation':
      return `double well at η = ${eta}: oscillation with growing amplitude near the ${side} minimum; stopped at the iteration limit (not converged; Diverged not yet reported).`;
    default:
      return `double well at η = ${eta} from x₀ = ${fmt(d.initialX)}: divergence (Outcome Diverged).`;
  }
}

interface StatementInput {
  lossFunction: LossId;
  lossLabel: string;
  learningRate: number;
  initialX: number;
  maxIterations: number;
  regime: GradientRegime;
  outcome: GradientDynamics['outcome'];
  converged: boolean;
  diverged: boolean;
  iterations: number;
  signFlips: number;
  oscillates: boolean;
  overshoots: boolean;
  monotonicLoss: boolean;
  basinSwitched: boolean | null;
  finalPosition: number | null;
  finalLoss: number | null;
  errorFactor?: number;
  startGradient: boolean;
  startGradientValue: number;
}

function buildGradientStatement(d: StatementInput): string {
  const eta = fmt(d.learningRate);
  const steps = `${d.iterations} iteration${d.iterations === 1 ? '' : 's'}`;
  const lossText = d.finalLoss !== null ? fmt(d.finalLoss, 4) : 'unbounded';
  const xText = d.finalPosition !== null ? fmt(d.finalPosition, 4) : 'unbounded';

  if (d.lossFunction === 'quadratic') {
    if (d.regime === 'converged-at-start') {
      return `On the quadratic bowl f(x) = ½(x − 1)² + 0.25 (f′(x) = x − 1, f″ = 1), η = ${eta} starting at x₀ = ${fmt(d.initialX)}: the starting point is already within the gradient tolerance near the minimum (f′(x₀) = ${fmt(d.startGradientValue, 4)}), so the run converges in 0 steps with no motion, overshoot or oscillation.`;
    }
    const factor = d.errorFactor ?? 1 - d.learningRate;
    const absFactor = Math.abs(factor);
    if (d.regime === 'one-step-convergence') {
      return `On the quadratic bowl f(x) = ½(x − 1)² + 0.25 (f′(x) = x − 1, f″ = 1), η = ${eta}: the error factor is 1 − η = 0, so the first update lands exactly on the minimum x = 1 (${steps}, final loss ${lossText}). There is no overshoot or oscillation.`;
    }
    if (d.regime === 'monotone-convergence') {
      const budget =
        d.converged
          ? `The engine meets |f′| < 10⁻⁴ in ${steps} (final loss ${lossText}).`
          : `Within the ${d.maxIterations}-iteration budget it stops at the iteration limit at x = ${xText} (loss ${lossText}); the error still contracts monotonically, so this is budget-limited slow convergence, not divergence.`;
      return `On the quadratic bowl f(x) = ½(x − 1)² + 0.25 (f′(x) = x − 1, f″ = 1), η = ${eta}: the error contracts by the positive factor |1 − η| = ${fmt(absFactor)} each step, so the iterates approach x = 1 monotonically with no overshoot and no oscillation. ${budget}`;
    }
    if (d.regime === 'oscillatory-convergence') {
      const budget = d.converged
        ? `The engine meets |f′| < 10⁻⁴ in ${steps} (final loss ${lossText}).`
        : `Within the ${d.maxIterations}-iteration budget it stops at the iteration limit at x = ${xText} while the oscillation still shrinks.`;
      return `On the quadratic bowl f(x) = ½(x − 1)² + 0.25 (f′(x) = x − 1, f″ = 1), η = ${eta}: the error factor 1 − η = ${fmt(factor)} is negative with magnitude < 1, so the iterates overshoot the minimum and alternate sign (oscillate) while still shrinking toward x = 1. ${budget}`;
    }
    if (d.regime === 'undamped-oscillation') {
      return `On the quadratic bowl f(x) = ½(x − 1)² + 0.25 (f′(x) = x − 1, f″ = 1), η = 2.00: the error factor 1 − η = −1, so the iterates alternate with constant amplitude around x = 1 (undamped oscillation). The engine reports Iteration limit after ${steps} because |f′| never falls below 10⁻⁴; the run neither converges to the tolerance nor diverges to infinity.`;
    }
    return `On the quadratic bowl f(x) = ½(x − 1)² + 0.25 (f′(x) = x − 1, f″ = 1), η = ${eta}: |1 − η| = ${fmt(absFactor)} > 1, so the error grows by this factor every step. The engine reports Diverged (${steps}, last finite x = ${xText}).`;
  }

  // Double well
  const curvature = 'f″(x) = 3x² − 1, so f″ = 2 at the minima x = ±1 (local linear stability 0 < η < 1) and f″ = −1 at the barrier x = 0';
  const start = `On the double well f(x) = ¼x⁴ − ½x² (f′(x) = x³ − x; ${curvature}), from x₀ = ${fmt(d.initialX)} with η = ${eta}`;
  const side = d.finalPosition !== null && d.finalPosition >= 0 ? 'right' : 'left';
  const startSide = d.initialX >= 0 ? 'right' : 'left';
  const localFactor = `|1 − 2η| = ${fmt(Math.abs(1 - 2 * d.learningRate))}`;

  if (d.regime === 'stationary-nonminimum') {
    return `${start}: the run met the gradient tolerance at x = ${xText} after ${steps}, but the curvature is negative near the barrier, not a minimum.`;
  }
  if (d.regime === 'converged-at-start') {
    return `${start}: the starting point already satisfies the gradient tolerance near a minimum, so the run stops without an update.`;
  }
  if (d.regime === 'divergence') {
    return `${start}: the iterates left the tracked range after ${steps} (last retained x = ${xText}), so the engine reports Diverged.`;
  }
  if (d.regime === 'monotone-convergence') {
    const budget = d.converged
      ? `The run converged to the ${side} minimum x = ${fmt(d.finalPosition ?? d.initialX)} in ${steps} (final loss ${lossText}).`
      : `Within the ${d.maxIterations}-iteration budget it stops at the iteration limit at x = ${xText} while descending monotonically (no direction reversals).`;
    const basin = d.basinSwitched === true ? ` It crossed the barrier from the ${startSide} basin to the ${side} basin.` : '';
    const loss = d.monotonicLoss ? ' The loss decreases monotonically.' : '';
    return `${start}: the steps never reverse direction — monotone convergence with no oscillation and no overshoot. ${budget}${basin}${loss}`;
  }
  if (d.regime === 'oscillatory-convergence') {
    const budget = d.converged
      ? `The run converged to the ${side} minimum x = ${fmt(d.finalPosition ?? d.initialX)} in ${steps} (final loss ${lossText}).`
      : `Within the ${d.maxIterations}-iteration budget it stops at the iteration limit at x = ${xText} while the oscillation still shrinks.`;
    const basin = d.basinSwitched === true ? ` It crossed the barrier at x = 0 from the ${startSide} basin into the ${side} basin.` : '';
    const loss = d.monotonicLoss ? ' The loss decreases monotonically along the way.' : ` The loss is not monotone (it rises on some steps).`;
    return `${start}: the iterates overshoot and alternate around the ${side} minimum (${d.signFlips} direction reversal${d.signFlips === 1 ? '' : 's'}), giving oscillatory convergence; the local linear factor is ${localFactor}. ${budget}${basin}${loss}`;
  }
  if (d.regime === 'undamped-oscillation') {
    const localNote =
      Math.abs(1 - 2 * d.learningRate) > 1.05
        ? ` the linearised error factor |1 − 2η| = ${fmt(Math.abs(1 - 2 * d.learningRate))} exceeds 1, but the nonlinear map saturates into a stable period-2 oscillation whose amplitude stops growing within the budget;`
        : '';
    return `${start}: within the ${d.maxIterations}-iteration budget the iterates oscillate with essentially constant amplitude around the ${side} minimum (${d.signFlips} direction reversals) and do not meet the convergence tolerance;${localNote} the local linear factor is ${localFactor}. The engine reports Iteration limit — neither convergence nor divergence.`;
  }
  // growing-oscillation
  return `${start}: the iterates oscillate around the ${side} minimum with growing amplitude (${d.signFlips} direction reversals); the local linear factor ${localFactor} exceeds 1, so the run is locally unstable near x = ±1 and does not converge. The engine reports Iteration limit because the tracked range was not left within ${d.maxIterations} steps — it has not (yet) reported Diverged.`;
}

const SHORT_REGIME_LABELS: Record<GradientRegime, string> = {
  'stationary-nonminimum': 'Stationary, not a minimum',
  'converged-at-start': 'Converged at start',
  'one-step-convergence': 'One-step convergence',
  'monotone-convergence': 'Monotone convergence',
  'oscillatory-convergence': 'Oscillatory convergence',
  'undamped-oscillation': 'Undamped oscillation',
  'growing-oscillation': 'Growing oscillation',
  divergence: 'Divergence',
};

/** Short deterministic label for a gradient configuration (≤ 40 chars). */
export function gradientDynamicsLabel(classification: GradientDynamics): string {
  return `${SHORT_REGIME_LABELS[classification.regime]} (η = ${fmt(classification.learningRate, 2)})`.slice(0, 44);
}

/* -------------------------------------------------------------------------- */
/* Dynamics for comparisons and planner pre-analysis                          */
/* -------------------------------------------------------------------------- */

export interface GradientSideAnalysis {
  side?: 'a' | 'b';
  label?: string;
  classification: GradientDynamics;
}

/** Classifies both sides of a gradient-descent comparison and produces verified labels/rationale. */
export function analyseGradientComparison(
  a: ParameterValues,
  b: ParameterValues,
  labels?: { aLabel?: string; bLabel?: string },
): { a: GradientDynamics; b: GradientDynamics; aLabel: string; bLabel: string; rationale: string } {
  const defaults = getSimulation('gradient_descent')!.defaultParams;
  const cleanA = sanitizeParams(getSimulation('gradient_descent')!, a).params;
  const cleanB = sanitizeParams(getSimulation('gradient_descent')!, b).params;
  const da = classifyGradientDynamics({ ...defaults, ...cleanA });
  const db = classifyGradientDynamics({ ...defaults, ...cleanB });
  const aLabel = labels?.aLabel || gradientDynamicsLabel(da);
  const bLabel = labels?.bLabel || gradientDynamicsLabel(db);
  const rationale = `${da.brief} ${db.brief}`.slice(0, 600);
  return { a: da, b: db, aLabel, bLabel, rationale };
}

/**
 * Builds a concise, deterministic dynamics brief for the experiment planner.
 * Returns an empty string when the prompt is not about gradient-descent dynamics.
 */
export function buildPlannerDynamicsBrief(prompt: string): string {
  if (!/gradient|learning[\s-]?rate|double[\s-]?well|loss\s+function|overshoot|diverge|converg|\beta\b|η|backprop|step size/i.test(prompt)) return '';
  const meta = getSimulation('gradient_descent')!;
  const defaults = meta.defaultParams;
  const doubleWell = /double[\s-]?well|non[\s-]?convex|two minima|multiple minima|local minim|two wells/.test(prompt.toLowerCase());
  const base: ParameterValues = { ...defaults };
  if (doubleWell) {
    base.lossFunction = 'double_well';
    base.initialX = -1.6;
  }
  const startX = /(?:start(?:ing)?(?:\s+(?:at|from|position|x0?))?|initial(?:\s+position)?|x0?|x₀)\s*(?:=|at|of|:|is)?\s*(-?\d+(?:\.\d+)?)/i.exec(prompt);
  if (startX) base.initialX = Number(startX[1]);
  const iterations = /(\d+)\s*iterations?\b/i.exec(prompt);
  if (iterations) base.maxIterations = Number(iterations[1]);

  let sides: ComparisonSides | null = detectComparison(meta, prompt, { anchor: base });
  if (!sides && isComparisonRequest(prompt)) sides = defaultComparisonSides(meta, base);

  const lines: string[] = [];
  if (sides) {
    const mergeSide = (partial: Partial<ParameterValues> | undefined): ParameterValues => {
      const merged: ParameterValues = { ...base };
      for (const [key, value] of Object.entries(partial ?? {})) {
        if (value !== undefined) merged[key] = value;
      }
      return merged;
    };
    const a = mergeSide(sides.a);
    const b = mergeSide(sides.b);
    const analysis = analyseGradientComparison(a, b, { aLabel: sides.aLabel, bLabel: sides.bLabel });
    lines.push(`Side A — ${sides.aLabel}: ${analysis.a.statement}`);
    lines.push(`Side B — ${sides.bLabel}: ${analysis.b.statement}`);
    lines.push(`Verified labels: A = "${gradientDynamicsLabel(analysis.a)}", B = "${gradientDynamicsLabel(analysis.b)}".`);
    lines.push(impossibleLine('Side A', analysis.a));
    lines.push(impossibleLine('Side B', analysis.b));
  } else {
    const explicit = /(?:learning[\s-]?rate|step size|eta|η)\s*(?:of|is|=|:|to)?\s*(-?\d+(?:\.\d+)?)/i.exec(prompt);
    const config: ParameterValues = { ...base };
    if (explicit) config.learningRate = Number(explicit[1]);
    const c = classifyGradientDynamics(config);
    lines.push(`Requested run: ${c.statement}`);
    lines.push(`Verified label: "${gradientDynamicsLabel(c)}".`);
    lines.push(impossibleLine('This run', c));
  }
  lines.push(
    'Quadratic bowl reference (f″ = 1): 0 < η < 1 monotone convergence; η = 1 lands in one step; 1 < η < 2 overshoots/oscillates while converging; η = 2 undamped oscillation with constant amplitude (engine outcome Iteration limit); η > 2 divergence.',
  );
  lines.push('Double well reference: f″ = 2 at the minima x = ±1, so the local linear stability limit is 0 < η < 1; larger steps may cross the barrier at x = 0 and the global outcome must be read from the verified run classification, not assumed from the quadratic bowl.');
  return lines.join('\n');
}

function impossibleLine(subject: string, c: GradientDynamics): string {
  const forbidden = c.impossibleClaims.filter((tag) => ['overshoot', 'oscillation', 'divergence', 'monotone-convergence', 'settled-within-budget', 'basin-switch', 'stays-in-same-basin', 'loss-increase', 'convergence'].includes(tag));
  if (forbidden.length === 0) return `${subject}: no forbidden qualitative claims.`;
  return `${subject}: do NOT claim ${forbidden.map((tag) => `"${tag.replace(/-/g, ' ')}"`).join(', ')} — those contradict the deterministic run.`;
}

/* -------------------------------------------------------------------------- */
/* Verified facts for all simulations (Copilot context + claim rules)         */
/* -------------------------------------------------------------------------- */

function measurement(result: SimulationResult, label: string): { value: string; unit?: string } | undefined {
  const found = result.measurements.find((m) => m.label === label);
  return found ? { value: found.value, unit: found.unit } : undefined;
}

function withUnit(entry: { value: string; unit?: string } | undefined): string {
  return entry ? `${entry.value}${entry.unit ? ' ' + entry.unit : ''}` : '—';
}

/** Deterministic, verified qualitative facts for the current run of any simulation. */
export function buildVerifiedFacts(meta: RegisteredSimulation, params: ParameterValues, result: SimulationResult): string[] {
  const facts: string[] = [];
  if (meta.id === 'gradient_descent') {
    const c = classifyGradientDynamics(params);
    facts.push(c.statement);
    facts.push(`Verified regime: ${c.label}; loss change is ${c.monotonicLoss ? 'monotone non-increasing' : 'not monotone'}.`);
    return facts;
  }
  if (meta.id === 'simple_pendulum') {
    const period = measurement(result, 'Measured period');
    const small = measurement(result, 'Small-angle period');
    const exact = measurement(result, 'Undamped nonlinear period');
    const correction = measurement(result, 'Amplitude correction');
    const retained = measurement(result, 'Energy retained');
    facts.push(`Measured period = ${withUnit(period)}; small-angle period = ${withUnit(small)}; exact undamped nonlinear period (elliptic integral, rounded) = ${withUnit(exact)}.`);
    facts.push(`Configured amplitude correction = ${withUnit(correction)} relative to the small-angle period. This compares undamped model periods; it is not a damping correction or a measurement from the angle trace.`);
    facts.push('Bob mass does not enter the period: it cancels from the restoring and linear damping terms. A larger release angle lengthens the period of the undamped nonlinear model.');
    const damping = Number(params.damping ?? 0);
    if (damping > 0) facts.push(`With damping b = ${fmt(damping, 2)} s⁻¹ the engine reports ${withUnit(retained)} of the initial energy retained at the end of the run; damping removes mechanical energy.`);
    return facts;
  }
  if (meta.id === 'wave_interference') {
    const resultant = measurement(result, 'Resultant amplitude');
    const phase = measurement(result, 'Phase difference');
    const beat = measurement(result, 'Beat frequency');
    const speed = measurement(result, 'Wave speed');
    const a1 = finiteOr(params.amplitude1, 2);
    const a2 = finiteOr(params.amplitude2, 2);
    const f1 = finiteOr(params.frequency1, 0.8);
    const f2 = finiteOr(params.frequency2, 0.8);
    if (resultant && parseMeasurementValue(resultant.value) !== null) {
      facts.push(`Resultant amplitude = ${withUnit(resultant)} at phase difference ${withUnit(phase)} with amplitudes ${fmt(a1, 2)} m and ${fmt(a2, 2)} m.`);
    } else {
      facts.push(`Frequencies f₁ = ${fmt(f1, 2)} Hz and f₂ = ${fmt(f2, 2)} Hz differ: the beat frequency is ${withUnit(beat)} and the resultant amplitude varies in time — no single steady resultant amplitude exists.`);
    }
    if (Math.abs(f1 - f2) > 1e-9) facts.push(`With f₁ ≠ f₂ the envelope beats at |f₁ − f₂| = ${withUnit(beat)}; the relative phase keeps changing.`);
    facts.push(`Both waves share the same medium speed v = ${withUnit(speed)}; wavelength is derived from λ = v/f.`);
    if (phase && Math.abs(parseMeasurementValue(phase.value) ?? 0) > 179) {
      if (Math.abs(a1 - a2) < 1e-9) facts.push('With equal amplitudes and a 180° phase difference the waves cancel completely (resultant amplitude 0).');
      else facts.push(`With unequal amplitudes ${fmt(a1, 2)} m and ${fmt(a2, 2)} m at 180° the resultant is |a₁ − a₂| = ${fmt(Math.abs(a1 - a2), 2)} m (partial cancellation); complete cancellation requires equal amplitudes.`);
    }
    return facts;
  }
  if (meta.id === 'orbital_mechanics') {
    const orbitClass = measurement(result, 'Orbit class');
    const energy = measurement(result, 'Specific energy');
    const e = measurement(result, 'Eccentricity');
    const period = measurement(result, 'Orbital period');
    const energyValue = energy ? parseMeasurementValue(energy.value) : null;
    const bound = energyValue !== null ? energyValue < 0 : undefined;
    facts.push(`Orbit class = ${withUnit(orbitClass)}; specific energy ε = ${withUnit(energy)} (${bound === undefined ? 'unknown' : bound ? 'negative → bound' : 'non-negative → unbound'}); eccentricity e = ${withUnit(e)}; orbital period = ${withUnit(period)}.`);
    facts.push('Escape requires v ≥ √2·v_circular = √(2μ/r); below escape speed the orbit is bound (circular when v equals the local circular speed √(μ/r), elliptical otherwise for a tangential launch).');
    facts.push('Circular speed v_c = √(μ/r) decreases as the orbital radius r grows, so a higher circular orbit is slower and has a longer period.');
    facts.push('The satellite mass cancels from the two-body acceleration: it does not affect the orbit or its period.');
    return facts;
  }
  if (meta.id === 'matrix_transformations') {
    const det = measurement(result, 'Determinant');
    const area = measurement(result, 'Area scale');
    const rank = measurement(result, 'Rank');
    const trace = measurement(result, 'Trace');
    const detValue = det ? parseMeasurementValue(det.value) : null;
    facts.push(`Determinant det = ${withUnit(det)}; area scale |det| = ${withUnit(area)}; rank = ${withUnit(rank)}; trace = ${withUnit(trace)}.`);
    if (detValue !== null) {
      if (detValue < 0) facts.push('A negative determinant reverses orientation like a reflection while |det| still gives the area scale.');
      else if (detValue > 0) facts.push('A positive determinant preserves orientation; |det| gives the area scale.');
      else facts.push('Determinant 0: the matrix is singular, collapses area to zero and is not invertible (rank 1 for a non-zero 2×2 matrix).');
    }
    facts.push('The columns of M are the images of the basis vectors e₁ and e₂ (the rows do not transform the basis vectors).');
    return facts;
  }
  if (meta.id === 'function_explorer') {
    const fx = measurement(result, 'f(x₀)');
    const slope = measurement(result, 'Slope f′(x₀)');
    const roots = measurement(result, 'Roots in view');
    const crit = measurement(result, 'Critical points');
    const family = measurement(result, 'Family');
    const slopeValue = slope ? parseMeasurementValue(slope.value) : null;
    const fxValue = fx ? parseMeasurementValue(fx.value) : null;
    const direction = slopeValue === null ? 'unknown' : slopeValue > 0.0005 ? 'positive → the function is increasing at x₀' : slopeValue < -0.0005 ? 'negative → the function is decreasing at x₀' : 'zero to displayed precision → horizontal tangent';
    facts.push(`At x₀ = ${fmt(finiteOr(params.x0, 1), 3)}: f(x₀) = ${withUnit(fx)} (${fxValue !== null && fxValue > 0 ? 'positive, above the x-axis' : fxValue !== null && fxValue < 0 ? 'negative, below the x-axis' : 'zero'}); slope f′(x₀) = ${withUnit(slope)} (${direction}).`);
    facts.push(`Roots in view = ${withUnit(roots)}; critical points = ${withUnit(crit)}; family = ${withUnit(family)}.`);
    facts.push('Increasing/decreasing is determined by the sign of the slope f′(x), not by the sign of f(x); the derivative is computed by a central difference and the integral is signed area (composite Simpson’s rule).');
    return facts;
  }
  if (meta.id === 'kmeans_clustering') {
    const updates = measurement(result, 'Centroid updates');
    const wcss = measurement(result, 'Final WCSS');
    const reduction = measurement(result, 'WCSS reduction');
    const converged = measurement(result, 'Converged');
    const k = measurement(result, 'Clusters k');
    const points = measurement(result, 'Dataset size');
    facts.push(`Run: k = ${withUnit(k)} on ${withUnit(points)} points (${String(params.distribution)}, seed ${String(params.seed)}, init ${String(params.initMethod)}); converged = ${withUnit(converged)} after ${withUnit(updates)} centroid update(s); final WCSS = ${withUnit(wcss)}; WCSS reduction = ${withUnit(reduction)}.`);
    facts.push('Within one Lloyd run, assignment and update steps never increase WCSS; the process stops at a local minimum that depends on k and the initialisation.');
    facts.push('Across different k values each run restarts from new centroids, so a higher k does not guarantee a lower WCSS in a single run (in this engine, some seeds and datasets show WCSS rising from k to k+1); WCSS alone cannot choose k.');
    facts.push('K-means boundaries are straight Voronoi lines; it cannot recover concentric rings at any k, and centroids need not be data points.');
    return facts;
  }
  return facts;
}

/** Compact, prompt-ready verified dynamics for the Copilot (gradient classification + all-lab facts). */
export function buildVerifiedDynamicsDigest(meta: RegisteredSimulation, params: ParameterValues, result: SimulationResult): object {
  const facts = buildVerifiedFacts(meta, params, result);
  if (meta.id === 'gradient_descent') {
    const c = classifyGradientDynamics(params);
    return {
      simulationId: meta.id,
      lossFunction: c.lossFunction,
      lossLabel: c.lossLabel,
      formula: c.formula,
      gradientFormula: c.gradientFormula,
      learningRate: c.learningRate,
      initialX: c.initialX,
      regime: c.regime,
      label: c.label,
      analytic: c.analytic,
      curvature: c.curvature,
      errorFactor: c.errorFactor === undefined ? undefined : Number(c.errorFactor.toFixed(6)),
      engineOutcome: c.outcome,
      converged: c.converged,
      diverged: c.diverged,
      oscillates: c.oscillates,
      overshoots: c.overshoots,
      monotonicLoss: c.monotonicLoss,
      basinSwitched: c.basinSwitched,
      impossibleClaims: c.impossibleClaims,
      verifiedStatement: c.statement,
      verifiedBrief: c.brief,
      verifiedFacts: facts,
      note: 'These classifications were computed deterministically from the engine. Explanations, titles, labels and caveats must agree with them.',
    };
  }
  return { simulationId: meta.id, verifiedFacts: facts, note: 'These facts were computed deterministically from the engine; explanations must agree with them.' };
}
