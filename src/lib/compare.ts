import type { ParameterValues, SimulationResult } from '../simulations/types';
import type { RegisteredSimulation } from '../simulations/registry';
import { circularSpeed } from '../simulations/orbitalMechanics/engine';
import { GRADIENT_MEASUREMENT_DIGITS, type GradientData } from '../simulations/gradientDescent/engine';
import { classifyGradientDynamics } from './dynamics';

export interface CompareSummary {
  headline: string;
  bullets: string[];
}

function measurement(res: SimulationResult, label: string) {
  return res.measurements.find((m) => m.label === label);
}

function numeric(res: SimulationResult, label: string): number | null {
  const m = measurement(res, label);
  if (!m) return null;
  const value = Number.parseFloat(m.value.replace(/,/g, ''));
  return Number.isFinite(value) ? value : null;
}

function text(res: SimulationResult, label: string): string {
  const m = measurement(res, label);
  return m ? `${m.value}${m.unit ? ' ' + m.unit : ''}` : '—';
}

function fmt(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1e6 || (Math.abs(value) > 0 && Math.abs(value) < 0.001)) return value.toExponential(2);
  return value.toFixed(digits);
}

function p(params: ParameterValues, key: string): number {
  return Number(params[key]);
}

/**
 * Produces a concise, deterministic comparison grounded in the same computed
 * measurements shown on the page. No AI call is needed, so it always works in
 * offline Demo Mode.
 */
export function compareResults(
  meta: RegisteredSimulation,
  a: ParameterValues,
  b: ParameterValues,
  resA: SimulationResult,
  resB: SimulationResult,
): CompareSummary {
  switch (meta.id) {
    case 'simple_pendulum': {
      const tA = numeric(resA, 'Measured period');
      const tB = numeric(resB, 'Measured period');
      const t0A = 2 * Math.PI * Math.sqrt(p(a, 'length') / p(a, 'gravity'));
      const t0B = 2 * Math.PI * Math.sqrt(p(b, 'length') / p(b, 'gravity'));
      const bullets: string[] = [];
      let headline = `Measured period: A = ${text(resA, 'Measured period')}, B = ${text(resB, 'Measured period')}.`;
      const dampA = p(a, 'damping');
      const dampB = p(b, 'damping');
      if (tA && tB) {
        const ratio = tB / tA;
        headline += ` B’s period is ${fmt(ratio, 3)}× A’s.`;
        bullets.push(
          `The measured period ratio (B/A) is ${fmt(ratio, 3)}. The small-angle estimate 2π√(L/g) for the same two settings gives ${fmt(t0A, 3)} s vs ${fmt(t0B, 3)} s, a ratio of ${fmt(t0B / t0A, 3)}.`,
        );
        const sameLength = Math.abs(p(a, 'length') - p(b, 'length')) < 1e-9;
        const sameAngle = Math.abs(p(a, 'initialAngle') - p(b, 'initialAngle')) < 1e-9;
        if (sameLength && !sameAngle) {
          bullets.push('Both sides use the same length, but different release angles. The nonlinear period lengthens with amplitude, so the angle difference shifts the periods beyond the √(L/g) effect.');
        } else if (sameLength && sameAngle && dampA === 0 && dampB === 0 && p(a, 'gravity') !== p(b, 'gravity')) {
          bullets.push(`Length and release angle match and both runs are undamped. The predicted gravity-only ratio is √(g_A/g_B) = ${fmt(Math.sqrt(p(a, 'gravity') / p(b, 'gravity')), 3)}.`);
        } else if (!sameLength || !sameAngle || p(a, 'gravity') !== p(b, 'gravity')) {
          bullets.push('Length, gravity and release angle all feed the period: T grows with √L, falls with √g, and lengthens slightly with release angle. Compare the measured ratio with the small-angle estimate above to see the nonlinear contribution.');
        }
      }
      if (dampA !== dampB) {
        bullets.push(`Damping differs: ${fmt(dampA, 2)} s⁻¹ (A) vs ${fmt(dampB, 2)} s⁻¹ (B). Energy retained at the end of each run: ${text(resA, 'Energy retained')} (A), ${text(resB, 'Energy retained')} (B).`);
      }
      bullets.push(`Undamped amplitude correction relative to the small-angle estimate: ${text(resA, 'Amplitude correction')} (A), ${text(resB, 'Amplitude correction')} (B).`);
      return { headline, bullets };
    }

    case 'wave_interference': {
      const a1 = text(resA, 'Resultant amplitude');
      const a2 = text(resB, 'Resultant amplitude');
      const ampA = numeric(resA, 'Resultant amplitude');
      const ampB = numeric(resB, 'Resultant amplitude');
      const bullets: string[] = [];
      let headline = `Resultant amplitude: A = ${a1}, B = ${a2}.`;
      if (ampA !== null && ampB !== null) {
        headline += ` The difference is ${fmt(ampA - ampB, 2)} m.`;
      }
      bullets.push(`Phase difference is ${text(resA, 'Phase difference')} in A and ${text(resB, 'Phase difference')} in B. With equal frequencies, A = √(a₁² + a₂² + 2a₁a₂ cos φ), so phase can move the result from reinforcement to cancellation. Complete cancellation also requires equal amplitudes.`);
      bullets.push(`Wavelengths: A has λ₁ = ${text(resA, 'Wavelength 1')} and λ₂ = ${text(resA, 'Wavelength 2')}; B has λ₁ = ${text(resB, 'Wavelength 1')} and λ₂ = ${text(resB, 'Wavelength 2')}. These are derived from the same relation λ = v/f shown by the wave speed ${text(resA, 'Wave speed')} (A) and ${text(resB, 'Wave speed')} (B).`);
      if (ampA === null || ampB === null) {
        bullets.push('At least one side has unequal frequencies, so the relative phase drifts and the envelope beats at |f₁ − f₂| instead of settling to a single resultant amplitude.');
      }
      bullets.push(`Engine summaries — A: ${resA.summary} B: ${resB.summary}`);
      return { headline, bullets: bullets.slice(0, 4) };
    }

    case 'orbital_mechanics': {
      const eA = numeric(resA, 'Eccentricity');
      const eB = numeric(resB, 'Eccentricity');
      const bullets: string[] = [];
      const headline = `Orbit class: A = ${text(resA, 'Orbit class')} (e = ${fmt(eA ?? 0, 3)}), B = ${text(resB, 'Orbit class')} (e = ${fmt(eB ?? 0, 3)}).`;
      const vcA = circularSpeed(p(a, 'centralMass'), p(a, 'initialDistance')) / 1000;
      const vcB = circularSpeed(p(b, 'centralMass'), p(b, 'initialDistance')) / 1000;
      bullets.push(`Local circular speed at launch: ${fmt(vcA, 3)} km/s for A and ${fmt(vcB, 3)} km/s for B. A launches at ${fmt(p(a, 'initialVelocity'), 3)} km/s, B at ${fmt(p(b, 'initialVelocity'), 3)} km/s. The ratio v_launch/v_circular determines whether the launch point is periapsis, apoapsis or part of a circle.`);
      bullets.push(`Specific orbital energy: ${text(resA, 'Specific energy')} (A) vs ${text(resB, 'Specific energy')} (B). Negative means bound; zero is parabolic escape; positive is hyperbolic escape.`);
      bullets.push(`Eccentricity: ${fmt(eA ?? 0, 3)} vs ${fmt(eB ?? 0, 3)}. A circular orbit has e ≈ 0; an ellipse has 0 < e < 1; an unbound trajectory has e ≥ 1.`);
      const perA = measurement(resA, 'Orbital period');
      const perB = measurement(resB, 'Orbital period');
      if (perA && perB) bullets.push(`Orbital period: A = ${text(resA, 'Orbital period')}, B = ${text(resB, 'Orbital period')}. Period follows T = 2π√(a³/μ) and is only defined for bound orbits.`);
      return { headline, bullets };
    }

    case 'matrix_transformations': {
      const detA = numeric(resA, 'Determinant');
      const detB = numeric(resB, 'Determinant');
      const bullets: string[] = [];
      const headline = `Determinant: det(A) = ${fmt(detA ?? 0, 3)}, det(B) = ${fmt(detB ?? 0, 3)}.`;
      bullets.push(`Area scale is |det|: A scales areas by ${fmt(Math.abs(detA ?? 0), 3)}× and B by ${fmt(Math.abs(detB ?? 0), 3)}×. ${detA !== null && detB !== null ? `The ratio of area factors (B/A) is ${Math.abs(detA) > 1e-12 ? fmt(Math.abs(detB / detA), 3) : 'undefined (A is singular)'}.` : ''}`);
      bullets.push(`Rank: A = ${text(resA, 'Rank')}, B = ${text(resB, 'Rank')}. A rank-2 matrix is invertible; rank 1 collapses the plane onto a line; rank 0 maps everything to the origin.`);
      bullets.push(`Eigenvalues: A has ${text(resA, 'Eigenvalues')}; B has ${text(resB, 'Eigenvalues')}. Complex conjugate eigenvalues signal a rotation component; real eigenvalues give eigen-directions that the canvas draws as dashed lines. A has ${text(resA, 'Real eigenvectors')} real eigenvector(s), B has ${text(resB, 'Real eigenvectors')}.`);
      bullets.push(`Engine summaries — A: ${resA.summary} B: ${resB.summary}`);
      return { headline, bullets: bullets.slice(0, 4) };
    }

    case 'function_explorer': {
      const bullets: string[] = [];
      const headline = `Slope at x₀: A = ${text(resA, 'Slope f′(x₀)')}, B = ${text(resB, 'Slope f′(x₀)')}.`;
      bullets.push(`Function value: A = ${text(resA, 'f(x₀)')}, B = ${text(resB, 'f(x₀)')}; definite integral from the left edge of each domain to x₀: A = ${text(resA, 'Definite integral')}, B = ${text(resB, 'Definite integral')}.`);
      bullets.push(`Roots in view: A = ${text(resA, 'Roots in view')}, B = ${text(resB, 'Roots in view')}; critical points: A = ${text(resA, 'Critical points')}, B = ${text(resB, 'Critical points')}.`);
      bullets.push(`Engine summaries — A: ${resA.summary} B: ${resB.summary}`);
      const famA = text(resA, 'Family');
      const famB = text(resB, 'Family');
      if (famA !== famB) bullets.unshift(`Different function families: A is ${famA}, B is ${famB}. Slopes, roots and areas describe different shapes, so compare the shapes and the formulas rather than treating the numbers as the same quantity.`);
      return { headline, bullets: bullets.slice(0, 4) };
    }

    case 'gradient_descent': {
      const dataA = resA.data as GradientData;
      const dataB = resB.data as GradientData;
      const { run: runA, params: settingsA } = dataA;
      const { run: runB, params: settingsB } = dataB;
      const sameLoss = settingsA.lossFunction === settingsB.lossFunction;
      const comparable = sameLoss && !runA.diverged && !runB.diverged;
      const digits = GRADIENT_MEASUREMENT_DIGITS;
      // Half the smallest displayed unit is the display's rounding uncertainty.
      // Values in the same display bin are equivalent even if their raw floats differ.
      const equivalent = (x: number, y: number) =>
        x.toFixed(digits) === y.toFixed(digits) || Math.abs(x - y) <= 0.5 * 10 ** -digits;
      const lossConclusion = !sameLoss
        ? 'Different objectives: their loss values are not directly comparable.'
        : !comparable
          ? 'The final losses are not ranked because at least one run hit the tracking cutoff.'
          : equivalent(runA.finalLoss, runB.finalLoss)
            ? 'The losses are equivalent at the displayed precision.'
            : `${runA.finalLoss < runB.finalLoss ? 'A' : 'B'} has the lower final loss on this objective.`;
      let speedConclusion: string;
      if (runA.converged && runB.converged) {
        speedConclusion = runA.steps === runB.steps
          ? 'Both reached the gradient tolerance in the same number of updates.'
          : `${runA.steps < runB.steps ? 'A' : 'B'} reached the gradient tolerance in fewer updates.`;
      } else if (runA.converged || runB.converged) {
        speedConclusion = `Only ${runA.converged ? 'A' : 'B'} reached the tolerance near a minimum within its run.`;
      } else {
        speedConclusion = 'Neither run met the tolerance near a minimum; update counts alone do not measure convergence speed.';
      }
      const absA = Math.abs(runA.finalGradient);
      const absB = Math.abs(runB.finalGradient);
      const gradientConclusion = !comparable ? 'Reported separately, without ranking.'
        : equivalent(absA, absB) ? 'Equivalent at the displayed precision.'
          : `${absA < absB ? 'A' : 'B'} ended with the smaller magnitude; slope alone does not establish a minimum.`;
      const dynA = classifyGradientDynamics(settingsA, runA);
      const dynB = classifyGradientDynamics(settingsB, runB);
      const stability = (d: typeof dynA) => d.diverged ? 'tracking cutoff reached'
        : d.outcome === 'Stationary, not a minimum' ? 'stopped near a non-minimum stationary point'
          : d.iterations === 0 ? 'stopped at the starting point'
            : d.regime === 'undamped-oscillation' ? 'sustained oscillation within the run'
              : d.oscillates ? 'oscillatory updates' : 'no oscillation observed';
      return {
        headline: `Outcome: A = ${text(resA, 'Outcome')}; B = ${text(resB, 'Outcome')}.`,
        bullets: [
          `Final loss: ${text(resA, 'Final loss f(x)')} (A) vs ${text(resB, 'Final loss f(x)')} (B). ${lossConclusion}`,
          `Convergence speed: A used ${runA.steps}/${settingsA.maxIterations} updates; B used ${runB.steps}/${settingsB.maxIterations}. ${speedConclusion}${!sameLoss || settingsA.initialX !== settingsB.initialX ? ' The starting conditions or objectives differ, so the counts do not isolate the learning-rate effect.' : ''}`,
          `Final gradient magnitude |f′(x)|: ${absA.toFixed(digits)} (A) vs ${absB.toFixed(digits)} (B). ${gradientConclusion}`,
          `Stability: A — ${stability(dynA)}; B — ${stability(dynB)}.${sameLoss && settingsA.lossFunction === 'quadratic' ? ` Quadratic error factors |1 − η|: ${fmt(Math.abs(1 - runA.learningRate), 3)} (A) vs ${fmt(Math.abs(1 - runB.learningRate), 3)} (B).` : ''}`,
        ],
      };
    }

    case 'kmeans_clustering': {
      const wA = numeric(resA, 'Final WCSS');
      const wB = numeric(resB, 'Final WCSS');
      const bullets: string[] = [];
      const headline = `Final WCSS: A = ${text(resA, 'Final WCSS')} (k = ${text(resA, 'Clusters k')}), B = ${text(resB, 'Final WCSS')} (k = ${text(resB, 'Clusters k')}).`;
      const sameDataset = a.points === b.points && a.distribution === b.distribution && a.seed === b.seed;
      bullets.push(sameDataset
        ? `Both runs use the same dataset (${text(resA, 'Dataset size')}, seed ${a.seed}, ${a.distribution}).`
        : 'WCSS is not ranked across different datasets; match size, distribution and seed for a controlled comparison.');
      if (sameDataset && wA !== null && wB !== null) {
        bullets.push(wA === wB ? 'Final WCSS is equivalent at the displayed precision.'
          : `${wA < wB ? 'A' : 'B'} has lower final WCSS. WCSS measures within-cluster spread, not clustering correctness; compare k, initialization and convergence before drawing a conclusion.`);
      }
      bullets.push(`Centroid updates: A = ${text(resA, 'Centroid updates')}, B = ${text(resB, 'Centroid updates')}. Convergence: A = ${text(resA, 'Converged')}, B = ${text(resB, 'Converged')}. A run that stops at the iteration limit has not yet reached a fixed partition.`);
      bullets.push(`The three-blob dataset is the fairest controlled comparison: use the same points, distribution and seed, then change only k or the initialisation. On rings or elongated clouds, k-means’s straight-line boundaries may not match the visual groups at any k.`);
      return { headline, bullets: bullets.slice(0, 4) };
    }

    default: {
      const count = Math.min(resA.measurements.length, resB.measurements.length, 3);
      const bullets: string[] = [];
      for (let i = 0; i < count; i += 1) {
        bullets.push(`${resA.measurements[i].label}: A = ${text(resA, resA.measurements[i].label)}, B = ${text(resB, resB.measurements[i].label)}.`);
      }
      return { headline: `${meta.title}: compare the measurements below.`, bullets };
    }
  }
}
