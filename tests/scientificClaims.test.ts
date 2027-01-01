import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSimulation } from '../src/simulations/registry';
import { auditQualitativeClaims, guardExperimentConfig, repairQualitativeClaims } from '../src/lib/claims';
import { classifyGradientDynamics } from '../src/lib/dynamics';
import { finalizeAiDraft } from '../src/lib/aiConfig';
import { generateDemoExperiment } from '../src/lib/demoAi';
import { buildAdaptiveChallenge, checkChallenge } from '../src/lib/challenges';
import { addRecentGeneration, loadRecentGenerations } from '../src/lib/storage';
import { sanitizeParams } from '../src/lib/validation';
import { emptyLearnerProfile, recordChallengeCompleted } from '../src/lib/learner';
import type { ExperimentConfig, ParameterValues } from '../src/simulations/types';

const gd = getSimulation('gradient_descent')!;
const pendulum = getSimulation('simple_pendulum')!;

function context(simulationId: string, overrides: Partial<ParameterValues> = {}) {
  const meta = getSimulation(simulationId)!;
  const params = sanitizeParams(meta, { ...meta.defaultParams, ...overrides }).params;
  return { meta, params, result: meta.compute(params) };
}
const audit = (simulationId: string, overrides: Partial<ParameterValues>, text: string) => {
  const ctx = context(simulationId, overrides);
  return auditQualitativeClaims(text, ctx);
};

describe('gradient descent qualitative claim audit (reported incident)', () => {
  const rate08 = { learningRate: 0.8, lossFunction: 'quadratic' };

  it('flags the false overshoot/oscillation claim for η = 0.80 on the quadratic bowl', () => {
    const incident = audit('gradient_descent', rate08, 'At η = 0.80 the iterates overshoot the minimum and oscillate while shrinking.');
    expect(incident.ok).toBe(false);
    expect(incident.tags).toEqual(expect.arrayContaining(['overshoot', 'oscillation']));
    expect(incident.contradictions.join(' ')).toMatch(/monotone convergence/);

    const plannerStyle = audit('gradient_descent', rate08, '0.80 causes overshooting and oscillation for L(x) = 0.5(x−1)² + 0.25.');
    expect(plannerStyle.ok).toBe(false);
    expect(plannerStyle.tags).toContain('overshoot');
  });

  it('accepts the engine-verified description and legal general statements', () => {
    for (const text of [
      'At η = 0.80 the iterates converge monotonically in 7 iterations with no overshoot or oscillation.',
      'With η = 0.80 the error factor is |1 − η| = 0.20 > 0, so the run is monotone and stable.',
      'Values above 2 diverge on this quadratic bowl, while values just below 2 oscillate slowly.',
      'For this bowl f″ = 1, so gradient descent converges for 0 < η < 2.00; learning rates between 1 and 2 overshoot while shrinking.',
      'A larger learning rate is not always faster: beyond the stability limit the iterates grow without bound.',
    ]) {
      expect(audit('gradient_descent', rate08, text).ok, text).toBe(true);
    }
  });

  it('flags monotone/overshoot contradictions in the other regimes', () => {
    const at12 = audit('gradient_descent', { learningRate: 1.2 }, 'At η = 1.20 the iterates converge monotonically without overshooting or oscillating.');
    expect(at12.ok).toBe(false);
    expect(at12.tags).toContain('monotone-convergence');
    const at12b = audit('gradient_descent', { learningRate: 1.2 }, 'At η = 1.20 the iterates converge monotonically with no overshoot or oscillation.');
    expect(at12b.ok).toBe(false);
    expect(at12b.tags).toContain('monotone-convergence');

    const at20 = audit('gradient_descent', { learningRate: 2.0 }, 'At η = 2.00 the run diverges to infinity and the loss grows without bound.');
    expect(at20.ok).toBe(false);
    expect(at20.tags).toContain('divergence');

    const at20b = audit('gradient_descent', { learningRate: 2.0 }, 'At η = 2.00 the iterates converge to x = 1.');
    expect(at20b.ok).toBe(false);
    expect(at20b.tags).toContain('convergence');

    const at21 = audit('gradient_descent', { learningRate: 2.1 }, 'At η = 2.10 the iterates converge monotonically toward the minimum.');
    expect(at21.ok).toBe(false);
    expect(at21.tags).toContain('monotone-convergence');

    const dw08 = audit('gradient_descent', { lossFunction: 'double_well', initialX: -1.6, learningRate: 0.8 }, 'The run never crosses the barrier and stays in the left basin.');
    expect(dw08.ok).toBe(false);
    expect(dw08.tags).toContain('stays-in-same-basin');
    const dw08ok = audit('gradient_descent', { lossFunction: 'double_well', initialX: -1.6, learningRate: 0.8 }, 'The run crosses the barrier, converges to the right minimum and its loss decreases monotonically.');
    expect(dw08ok.ok).toBe(true);
    const dw02 = audit('gradient_descent', { lossFunction: 'double_well', initialX: -1.6, learningRate: 0.2 }, 'The run jumps across the barrier into the right basin.');
    expect(dw02.ok).toBe(false);
    expect(dw02.tags).toContain('basin-switch');
  });

  it('repairs a contradictory Copilot answer and keeps the true remainder', () => {
    const ctx = context('gradient_descent', rate08);
    const repaired = repairQualitativeClaims(
      'At η = 0.80 the iterates overshoot the minimum and oscillate while shrinking.\nThe final loss settles at 0.2500 after 7 iterations.',
      ctx,
    );
    expect(repaired.repaired).toBe(true);
    expect(repaired.text).not.toMatch(/overshoot the minimum/i);
    expect(repaired.text).toContain('Engine verification');
    expect(repaired.text).toContain('no overshoot or oscillation');
    expect(repaired.text).toContain('monotone convergence');
    expect(repaired.text).toContain('The final loss settles at 0.2500 after 7 iterations.');
    expect(repaired.audit.tags).toEqual(expect.arrayContaining(['overshoot', 'oscillation']));

    // Quoted myths, questions and "Myth:" lines are reports, not assertions.
    const quoted = repairQualitativeClaims('A student might claim “At η = 0.80 the iterates overshoot the minimum”. That claim is wrong: the run is monotone.', ctx);
    expect(quoted.repaired).toBe(false);
    const mythLine = repairQualitativeClaims('• Myth: At η = 0.80 the iterates overshoot the minimum.\n  Reality: η = 0.80 gives monotone convergence.', ctx);
    expect(mythLine.repaired).toBe(false);
  });
});

describe('qualitative audit of the other six simulation models', () => {
  it('flags claims that contradict each model’s deterministic state or documented rules', () => {
    const flagged: Array<[string, Partial<ParameterValues>, string, string]> = [
      ['simple_pendulum', { mass: 3 }, 'A heavier bob swings with a longer period.', 'pendulum-mass'],
      ['simple_pendulum', { initialAngle: 60 }, 'The small-angle formula works for any release angle.', 'pendulum-small-angle'],
      ['simple_pendulum', { damping: 0.3 }, 'Damping does not remove energy from the pendulum.', 'pendulum-damping-energy'],
      ['simple_pendulum', {}, 'The Moon has no gravity, so a pendulum there would not swing.', 'pendulum-moon-gravity'],
      ['wave_interference', {}, 'Destructive interference destroys wave energy.', 'wave-energy-destroyed'],
      ['wave_interference', {}, 'The two waves travel at different speeds.', 'wave-different-speeds'],
      ['wave_interference', {}, 'Wavelength and frequency can be chosen independently.', 'wave-independent-lambda-f'],
      ['wave_interference', { amplitude1: 3, amplitude2: 4, phaseDiff: 180 }, 'With a 180° phase difference the waves cancel completely.', 'wave-unequal-cancel'],
      ['wave_interference', { amplitude1: 3, amplitude2: 4, phaseDiff: 180 }, 'The resultant amplitude is zero.', 'wave-zero-resultant'],
      ['wave_interference', { frequency1: 1, frequency2: 0.8, phaseDiff: 0 }, 'The resultant amplitude stays constant at 2 m.', 'wave-steady-beats'],
      ['orbital_mechanics', { initialVelocity: 7 }, 'The orbit is bound and the satellite will return.', 'orbit-unbound-bound'],
      ['orbital_mechanics', { initialVelocity: 3.3 }, 'The orbit is unbound and the satellite will escape.', 'orbit-bound-escape'],
      ['orbital_mechanics', {}, 'A higher circular orbit needs a faster speed.', 'orbit-higher-faster'],
      ['orbital_mechanics', {}, 'The satellite mass changes the period.', 'orbit-mass-period'],
      ['orbital_mechanics', {}, 'There is no gravity in orbit, which is why satellites need engines to stay up.', 'orbit-no-gravity'],
      ['matrix_transformations', { a: 1, b: 0, c: 0, d: -1 }, 'This matrix preserves orientation.', 'matrix-orientation'],
      ['matrix_transformations', { a: 1, b: 0, c: 0, d: 1 }, 'This matrix reverses orientation.', 'matrix-orientation'],
      ['matrix_transformations', { a: 0, b: -1, c: 1, d: 0 }, 'Rotation changes the area of the shape.', 'matrix-rotation-area'],
      ['matrix_transformations', { a: 1, b: 0, c: 0, d: 0 }, 'This matrix is invertible and has rank 2.', 'matrix-invertible'],
      ['matrix_transformations', { a: 1, b: 0, c: 0, d: -1 }, 'This matrix is singular and collapses area to zero.', 'matrix-invertible'],
      ['matrix_transformations', {}, 'The determinant measures the size (length) of the shape.', 'matrix-det-size'],
      ['matrix_transformations', { a: 1, b: 0, c: 0, d: -1 }, 'A negative determinant makes the shape smaller.', 'matrix-neg-det'],
      ['matrix_transformations', { a: 2, b: 1, c: 0, d: 1 }, 'An eigenvector is a fixed point that does not move.', 'matrix-eigen-point'],
      ['matrix_transformations', {}, 'The rows are the images of the basis vectors.', 'matrix-rows-basis'],
      ['function_explorer', { x0: -1 }, 'The function is decreasing at x₀ = −1 and f(x₀) is above the x-axis.', 'fn-direction-decreasing'],
      ['function_explorer', { x0: 1 }, 'The derivative is equal to f(x).', 'fn-derivative-value'],
      ['function_explorer', {}, 'The definite integral always equals the geometric area.', 'fn-integral-area'],
      ['function_explorer', {}, 'A positive value of f(x) always means the function is increasing.', 'fn-positive-increasing'],
      ['function_explorer', {}, 'Every zero slope on this function is a maximum or minimum.', 'fn-extremum'],
      ['kmeans_clustering', { distribution: 'rings', clusters: 2 }, 'K-means can separate the two concentric rings.', 'km-rings'],
      ['kmeans_clustering', {}, 'K-means automatically chooses the correct number of clusters.', 'km-auto-k'],
      ['kmeans_clustering', {}, 'K-means finds the globally optimal clustering.', 'km-global'],
      ['kmeans_clustering', {}, 'The centroid must be one of the data points.', 'km-centroid-point'],
      ['kmeans_clustering', { clusters: 6 }, 'Adding clusters always lowers WCSS, so WCSS always falls as k rises.', 'km-wcss-monotone'],
      ['kmeans_clustering', {}, 'Feature scaling does not matter for k-means.', 'km-scaling'],
    ];
    for (const [sim, overrides, text, tag] of flagged) {
      const result = audit(sim, overrides, text);
      expect(result.ok, `${sim}: ${text}`).toBe(false);
      expect(result.tags, `${sim}: ${text}`).toContain(tag);
    }
  });

  it('accepts true statements about the same models (no over-flagging)', () => {
    const accepted: Array<[string, Partial<ParameterValues>, string]> = [
      ['simple_pendulum', { mass: 3 }, 'Bob mass does not affect the period; it cancels from θ″ = −(g/L) sin θ.'],
      ['simple_pendulum', { initialAngle: 60 }, 'The small-angle formula is only an approximation; at 60° the period is longer than T₀.'],
      ['wave_interference', { amplitude1: 3, amplitude2: 4, phaseDiff: 180 }, 'At 180° with unequal amplitudes the resultant is |a₁ − a₂| = 1 m; complete cancellation requires equal amplitudes.'],
      ['wave_interference', { frequency1: 1, frequency2: 0.8 }, 'Because f₁ ≠ f₂ the beat frequency is 0.2 Hz and the resultant amplitude varies in time.'],
      ['wave_interference', {}, 'Superposition conserves energy; destructive interference redistributes it rather than destroying it.'],
      ['orbital_mechanics', { initialVelocity: 3.3 }, 'Specific energy is negative, so the orbit is bound and elliptical.'],
      ['orbital_mechanics', { initialVelocity: 7 }, 'Specific energy is positive, so the trajectory is unbound and the satellite escapes.'],
      ['orbital_mechanics', {}, 'Once on a higher circular orbit the satellite moves more slowly because v_c = √(μ/r) decreases with radius.'],
      ['orbital_mechanics', {}, 'The satellite mass cancels from the two-body acceleration and does not affect the period.'],
      ['matrix_transformations', { a: 1, b: 0, c: 0, d: -1 }, 'Determinant −1 reverses orientation while |det| = 1 keeps the area unchanged.'],
      ['matrix_transformations', { a: 0, b: -1, c: 1, d: 0 }, 'This rotation has determinant 1, so it preserves area and orientation.'],
      ['matrix_transformations', { a: 1, b: 0, c: 0, d: 0 }, 'Determinant 0 means the matrix is singular and not invertible.'],
      ['matrix_transformations', {}, 'The columns of M are the images of the basis vectors e₁ and e₂.'],
      ['function_explorer', { x0: -1 }, 'At x₀ = −1 the slope is positive, so the function is increasing there; f(x₀) is negative (below the axis).'],
      ['function_explorer', {}, 'Increasing is decided by the sign of the slope f′(x), not by the sign of f(x).'],
      ['function_explorer', {}, 'The definite integral is signed area: regions below the x-axis contribute negatively.'],
      ['function_explorer', {}, 'A stationary point with f′(x) = 0 may be a maximum, a minimum or an inflection point.'],
      ['kmeans_clustering', { distribution: 'rings', clusters: 2 }, 'K-means boundaries are straight Voronoi lines, so it cannot recover concentric rings at any k.'],
      ['kmeans_clustering', {}, 'K-means needs k as an input; within one run WCSS never increases, but across k the result depends on initialisation.'],
      ['kmeans_clustering', {}, 'The centroid is the mean of its cluster and usually lies between points.'],
    ];
    for (const [sim, overrides, text] of accepted) {
      const result = audit(sim, overrides, text);
      expect(result.ok, `${sim}: ${text} — flagged ${result.tags.join(',')}`).toBe(true);
    }
  });

  it('repairs wrong claims in single-experiment plans', () => {
    const config: ExperimentConfig = {
      status: 'supported',
      simulationId: 'simple_pendulum',
      title: 'Heavier bobs swing slower',
      description: 'A heavier bob swings with a longer period. The engine uses θ″ = −(g/L) sin θ.',
      parameters: { ...pendulum.defaultParams, mass: 3 },
      difficulty: 'intermediate',
      learningObjectives: ['Relate period to length'],
      predictionQuestion: 'What happens when the bob gets heavier?',
      caveats: ['A heavier bob swings with a longer period.'],
    };
    const guarded = guardExperimentConfig(config);
    expect(guarded.repairs.length).toBeGreaterThan(0);
    expect(guarded.config.title).toBe(pendulum.title);
    expect(guarded.config.description).not.toMatch(/heavier bob swings with a longer period/i);
    expect(guarded.config.description).toContain('Engine verification');
    expect(guarded.config.description).toContain('Measured period = 2.849 s');
    expect(guarded.config.caveats?.[0]).not.toMatch(/heavier bob swings with a longer period/i);
    expect(guarded.config.notes?.join(' ')).toMatch(/Scientific guard/);
    expect(guarded.config.parameters.mass).toBe(3); // configuration itself untouched
  });

  it('repairs a k-means rings misconception and an unbound-orbit contradiction', () => {
    const kmMeta = getSimulation('kmeans_clustering')!;
    const km = guardExperimentConfig({
      status: 'supported',
      simulationId: 'kmeans_clustering',
      title: 'K-means finds concentric rings',
      description: 'K-means can separate the two concentric rings using circular clusters.',
      parameters: { ...kmMeta.defaultParams, distribution: 'rings', clusters: 2 },
      difficulty: 'intermediate',
      learningObjectives: ['Understand k-means limits'],
      predictionQuestion: 'Can k-means separate the rings?',
      caveats: [],
    });
    expect(km.config.description).toMatch(/Engine verification/);
    expect(km.config.description).not.toMatch(/can separate the two concentric rings/i);
    expect(km.config.comparison).toBeUndefined();

    const orbital = guardExperimentConfig({
      status: 'supported',
      simulationId: 'orbital_mechanics',
      title: 'Bound orbit',
      description: 'At 7 km/s the orbit is bound and the satellite will return.',
      parameters: { ...getSimulation('orbital_mechanics')!.defaultParams, initialVelocity: 7 },
      difficulty: 'intermediate',
      learningObjectives: ['Classify orbits'],
      predictionQuestion: 'Is the orbit bound?',
      caveats: [],
    });
    expect(orbital.config.description).toContain('Engine verification');
    expect(orbital.config.description).toContain('Hyperbolic escape');
    expect(orbital.config.description).toContain('unbound');
    expect(orbital.config.description).not.toMatch(/At 7 km\/s the orbit is bound/i);
    expect(orbital.config.title).toBe(getSimulation('orbital_mechanics')!.title);
    expect(orbital.repairs.join(' ')).toMatch(/description/);
  });
});

describe('planner comparison guard (reported incident)', () => {
  const draft = {
    status: 'supported' as const,
    simulationId: 'gradient_descent',
    title: 'Overshooting at η = 0.80',
    description: 'Compare η = 0.01 with η = 0.80: 0.8 causes overshooting and oscillation, while 0.01 converges monotonically.',
    parameters: { lossFunction: 'quadratic', learningRate: 0.01, initialX: -1, maxIterations: 30 },
    comparison: {
      aParameters: { learningRate: 0.01 },
      bParameters: { learningRate: 0.8 },
      aLabel: 'Stable rate η = 0.01',
      bLabel: 'Overshooting rate η = 0.80',
      rationale: 'The larger learning rate 0.80 overshoots and oscillates around the minimum.',
    },
    caveats: ['η = 0.80 oscillates around the minimum.'],
    predictionQuestion: 'Which learning rate overshoots?',
  };

  it('removes the false claim from every field, pins labels/rationale and preserves both configurations', () => {
    const config = finalizeAiDraft(draft, 'intermediate');
    const comparison = config.comparison!;
    expect(comparison).toBeDefined();
    expect(comparison.a).toMatchObject({ learningRate: 0.01, lossFunction: 'quadratic' });
    expect(comparison.b).toMatchObject({ learningRate: 0.8, lossFunction: 'quadratic' });
    expect(config.parameters).toEqual(comparison.a);

    expect(config.title).not.toMatch(/Overshooting at η = 0\.80/);
    expect(config.title).toContain('Monotone convergence (η = 0.80)');
    expect(config.description).not.toMatch(/0\.8 causes overshooting/i);
    expect(config.description).toContain('no overshoot or oscillation');
    expect(config.description).toContain('monotone convergence');
    expect(config.description).not.toMatch(/oscillatio$/i); // never cut mid-word

    expect(comparison.aLabel).toBe('Monotone convergence (η = 0.01)');
    expect(comparison.bLabel).toBe('Monotone convergence (η = 0.80)');
    expect(comparison.rationale).not.toMatch(/overshoots and oscillates/i);
    expect(comparison.rationale).toContain('η = 0.01');
    expect(comparison.rationale).toContain('η = 0.80');
    expect(comparison.rationale).toContain('no overshoot or oscillation');
    expect(comparison.rationale).toContain('converged in 7 iterations');

    expect(config.predictionQuestion).not.toMatch(/Which learning rate overshoots/);
    expect(config.predictionQuestion).toContain('Monotone convergence (η = 0.80)');
    expect(config.predictionQuestion).not.toContain('Overshooting rate');
    expect(config.predictionQuestion).not.toMatch(/\?$/);

    expect(config.caveats?.join(' ')).not.toMatch(/oscillates around the minimum/);
    expect(config.caveats?.join(' ')).toContain('no overshoot or oscillation');
    for (const caveat of config.caveats ?? []) expect(caveat.trim().endsWith('.') || caveat.trim().endsWith(')')).toBe(true);
    expect(config.notes?.join(' ')).toMatch(/Scientific guard/);
    // Both sides still compute.
    expect(() => gd.compute(comparison.a)).not.toThrow();
    expect(() => gd.compute(comparison.b)).not.toThrow();
  });

  it('keeps correct planning text and neutral prediction questions intact', () => {
    const config = finalizeAiDraft(
      {
        status: 'supported',
        simulationId: 'gradient_descent',
        title: 'Compare η = 0.01 and η = 0.80',
        description: 'Both learning rates converge monotonically on the quadratic bowl with no overshoot or oscillation; 0.80 reaches the minimum in 7 iterations.',
        parameters: { lossFunction: 'quadratic', learningRate: 0.01, initialX: -1, maxIterations: 30 },
        comparison: {
          aParameters: { learningRate: 0.01 },
          bParameters: { learningRate: 0.8 },
          aLabel: 'η = 0.01',
          bLabel: 'η = 0.80',
        },
        predictionQuestion: 'Predict whether each run converges monotonically, oscillates while converging, or diverges, and compare the iteration counts.',
        caveats: ['Run A is limited by the 30-iteration budget.'],
      },
      'intermediate',
    );
    expect(config.title).toBe('Compare η = 0.01 and η = 0.80');
    expect(config.description).toContain('Both learning rates converge monotonically');
    expect(config.predictionQuestion).toContain('Predict whether each run converges monotonically');
    expect(config.caveats?.[0]).toBe('Run A is limited by the 30-iteration budget.');
    expect(config.comparison?.aLabel).toBe('Monotone convergence (η = 0.01)');
    expect(config.comparison?.bLabel).toBe('Monotone convergence (η = 0.80)');
    expect(config.comparison?.rationale).toContain('no overshoot or oscillation');
    // The rationale is still pinned to verified dynamics (a deterministic correction, not a contradiction repair).
    expect(config.notes?.join(' ')).not.toMatch(/contradict/i);
  });

  it('inherits the model’s loss function into side B when only the rate is compared', () => {
    const config = finalizeAiDraft(
      {
        status: 'supported',
        simulationId: 'gradient_descent',
        title: 'Double-well step sizes',
        parameters: { lossFunction: 'double_well', learningRate: 0.1, initialX: -1.6, maxIterations: 30 },
        comparison: { bParameters: { learningRate: 0.8 }, aLabel: 'Small step', bLabel: 'Big step' },
      },
      'advanced',
    );
    const plan = config.comparison!;
    expect(plan.a).toMatchObject({ lossFunction: 'double_well', learningRate: 0.1, initialX: -1.6 });
    expect(plan.b).toMatchObject({ lossFunction: 'double_well', learningRate: 0.8, initialX: -1.6 });
    // Labels are pinned to the verified classification; the rationale carries both briefs.
    expect(plan.aLabel).toBe('Monotone convergence (η = 0.10)');
    expect(plan.bLabel).toBe('Oscillatory convergence (η = 0.80)');
    expect(plan.rationale).toContain('double well');
    expect(plan.rationale).toMatch(/monotone (?:convergence|descent)/);
    expect(plan.rationale).toContain('oscillatory convergence');
    expect(plan.rationale).toContain('crossed the barrier');
    expect(plan.rationale).not.toContain('quadratic bowl');
  });

  it('inherits the draft parameters into deterministically detected comparison sides', () => {
    const config = finalizeAiDraft(
      {
        status: 'supported',
        simulationId: 'gradient_descent',
        title: 'Double-well comparison',
        parameters: { lossFunction: 'double_well', learningRate: 0.3, initialX: -1.6 },
      },
      'intermediate',
      { detectedComparison: { a: { learningRate: 0.1 }, b: { learningRate: 0.8 }, aLabel: 'η = 0.1', bLabel: 'η = 0.8' } },
    );
    const plan = config.comparison!;
    expect(plan.a).toMatchObject({ lossFunction: 'double_well', initialX: -1.6, learningRate: 0.1 });
    expect(plan.b).toMatchObject({ lossFunction: 'double_well', initialX: -1.6, learningRate: 0.8 });
    expect(plan.rationale).toContain('double well');
    expect(config.parameters).toEqual(plan.a);
  });

  it('uses the model comparison labels when they agree with the engine', () => {
    const config = finalizeAiDraft(
      {
        status: 'supported',
        simulationId: 'gradient_descent',
        title: 'Rate comparison',
        parameters: { lossFunction: 'quadratic', learningRate: 0.01 },
        comparison: {
          bParameters: { learningRate: 0.8 },
          aLabel: 'Monotone convergence (η = 0.01)',
          bLabel: 'Monotone convergence (η = 0.80)',
        },
      },
      'intermediate',
    );
    expect(config.comparison?.aLabel).toBe('Monotone convergence (η = 0.01)');
    expect(config.comparison?.bLabel).toBe('Monotone convergence (η = 0.80)');
  });
});

describe('demo planner scientific consistency', () => {
  it('labels a keyword-requested "oscillating" run with η = 0.8 as monotone convergence', () => {
    const config = generateDemoExperiment({ prompt: 'Simulate gradient descent oscillating with a learning rate of 0.8.' });
    expect(config.status).toBe('supported');
    expect(config.parameters.learningRate).toBe(0.8);
    expect(config.title).toBe('Gradient Descent: Monotone convergence');
    expect(config.predictionQuestion).not.toMatch(/between 1 and 2/);
    expect(config.predictionQuestion).toMatch(/monotone convergence, oscillatory/i);
    expect(config.description).not.toMatch(/with η = 0\.8[^.]*overshoot/i);
    expect(config.caveats ?? []).toEqual([]);
  });

  it('attaches verified regime labels and rationale to the 0.01 vs 0.8 comparison', () => {
    const config = generateDemoExperiment({ prompt: 'Compare learning rates 0.01 and 0.8 on the quadratic bowl.' });
    const plan = config.comparison!;
    expect(plan).toMatchObject({ aLabel: 'Monotone convergence (η = 0.01)', bLabel: 'Monotone convergence (η = 0.80)' });
    expect(plan.b).toMatchObject({ learningRate: 0.8, lossFunction: 'quadratic' });
    expect(plan.rationale).toContain('no overshoot or oscillation');
    expect(plan.rationale).not.toMatch(/(?<!no )(?<!without )overshoot/i);
    expect(config.parameters.learningRate).toBe(0.01);
    expect(config.predictionQuestion).toContain('η = 0.01');
    expect(config.predictionQuestion).not.toContain('η = 0.3');
    expect(() => gd.compute(plan.a)).not.toThrow();
    expect(() => gd.compute(plan.b)).not.toThrow();
  });

  it('keeps a double-well rate comparison on the double well with its own classifications', () => {
    const config = generateDemoExperiment({ prompt: 'Compare learning rates 0.2 and 0.8 on the double well.' });
    const plan = config.comparison!;
    expect(plan.a).toMatchObject({ lossFunction: 'double_well', initialX: -1.6, learningRate: 0.2 });
    expect(plan.b).toMatchObject({ lossFunction: 'double_well', initialX: -1.6, learningRate: 0.8 });
    expect(plan.aLabel).toBe('Monotone convergence (η = 0.20)');
    expect(plan.bLabel).toBe('Oscillatory convergence (η = 0.80)');
    expect(plan.rationale).toContain('double well');
    expect(plan.rationale).toContain('crossed the barrier');
    expect(plan.rationale).not.toContain('quadratic bowl');
    expect(config.title).toContain('Double Well');
  });

  it('matches wave predictions to the configured amplitudes and frequencies', () => {
    const unequal = generateDemoExperiment({ prompt: 'Show destructive interference with amplitudes 3 m and 4 m.' });
    expect(unequal.parameters).toMatchObject({ amplitude1: 3, amplitude2: 4, phaseDiff: 180 });
    expect(unequal.comparison).toBeUndefined(); // two amplitudes are the two waves of ONE run, not two sides
    expect(unequal.predictionQuestion).toContain('3 m and 4 m');
    expect(unequal.predictionQuestion).not.toMatch(/equal 2 m/i);

    const equal = generateDemoExperiment({ prompt: 'Show constructive and destructive wave interference.' });
    expect(equal.predictionQuestion ?? equal.title).toBeTruthy();

    const beats = generateDemoExperiment({ prompt: 'Show beats from two waves with frequencies 1 Hz and 0.5 Hz.' });
    expect(beats.parameters).toMatchObject({ frequency1: 1, frequency2: 0.5 });
    expect(beats.comparison).toBeUndefined(); // one beats experiment, not two single-frequency runs
    expect(beats.predictionQuestion).toContain('differ by 0.50 Hz');
  });

  it('uses the configured k in the rings prediction and real eigenvalues for a 180° rotation', () => {
    const rings = generateDemoExperiment({ prompt: 'Run k-means with k = 5 on 120 points using concentric rings.' });
    expect(rings.parameters.clusters).toBe(5);
    expect(rings.predictionQuestion).toContain('k = 5');

    const rot180 = generateDemoExperiment({ prompt: 'Rotate a matrix by 180°.' });
    expect(rot180.simulationId).toBe('matrix_transformations');
    expect(rot180.caveats?.join(' ')).toContain('real eigenvalues');
    expect(rot180.caveats?.join(' ')).not.toContain('complex eigenvalues');
    expect(rot180.predictionQuestion).toContain('determinant 1.000');

    const rot30 = generateDemoExperiment({ prompt: 'Rotate a matrix by 30°.' });
    expect(rot30.caveats?.join(' ')).toContain('complex eigenvalues');
  });

  it('uses the actual distance in the escape prediction and the actual planets in pendulum comparisons', () => {
    const escape = generateDemoExperiment({ prompt: 'Show an escape trajectory starting at 3×10^7 m.' });
    expect(escape.simulationId).toBe('orbital_mechanics');
    expect(escape.parameters.initialDistance).toBe(3);
    expect(escape.predictionQuestion).toContain('3×10⁷ m');
    expect(escape.predictionQuestion).toContain('7 km/s');

    const planets = generateDemoExperiment({ prompt: 'Compare a pendulum on Earth and Mars.' });
    expect(planets.caveats?.join(' ')).toContain('Earth and Mars');
    expect(planets.caveats?.join(' ')).not.toContain('Moon');
    expect(planets.predictionQuestion).toContain('Mars');
    expect(planets.predictionQuestion).not.toContain('Moon');
  });

  it('gives matrix prediction questions that describe the configured matrix', () => {
    const singular = generateDemoExperiment({ prompt: 'Show a singular matrix projection.' });
    expect(singular.parameters).toMatchObject({ a: 1, b: 0, c: 0, d: 0 });
    expect(singular.predictionQuestion).toContain('determinant 0.000');
    expect(singular.predictionQuestion).toContain('rank 1');
    expect(singular.predictionQuestion).not.toContain('−2');
    const shear = generateDemoExperiment({ prompt: 'Show a shear matrix.' });
    expect(shear.predictionQuestion).toContain('determinant 1.000');
    expect(shear.predictionQuestion).not.toContain('−2');
  });
});

describe('engine/meta audit fixes', () => {
  it('fixes the gradient meta stability boundary text and preset step count', () => {
    const lr = gd.parameters.find((p) => p.key === 'learningRate')!;
    expect(lr.derived!({ ...gd.defaultParams, learningRate: 0.8 })).toContain('monotonic');
    expect(lr.derived!({ ...gd.defaultParams, learningRate: 1.2 })).toContain('oscillates toward');
    expect(lr.derived!({ ...gd.defaultParams, learningRate: 2.0 })).toContain('undamped oscillation');
    expect(lr.derived!({ ...gd.defaultParams, learningRate: 2.0 })).not.toContain('diverges');
    expect(lr.derived!({ ...gd.defaultParams, learningRate: 2.5 })).toContain('diverges');
    expect(lr.derived!({ lossFunction: 'double_well', learningRate: 1.0 })).toContain('oscillates without settling');

    const stable = gd.presets.find((p) => p.id === 'stable')!;
    expect(stable.description).toContain('28 steps');
    const result = gd.compute({ ...gd.defaultParams, ...(stable.values ?? {}) } as ParameterValues);
    expect(result.measurements.find((m) => m.label === 'Outcome')?.value).toBe('Converged');
    expect(result.measurements.find((m) => m.label === 'Iterations run')?.value).toBe('28');
  });

  it('removes the false k-means WCSS monotonicity claims and documents a real counterexample', () => {
    const km = getSimulation('kmeans_clustering')!;
    expect(km.compare.note).not.toMatch(/always lowers/i);
    expect(km.compare.note).toContain('do not guarantee');
    const formulaNote = km.learning.formulas.find((f) => f.label.includes('within-cluster'))!.note;
    expect(formulaNote).not.toMatch(/always lowers/i);
    expect(formulaNote).toContain('does not always fall');
    const myth = km.learning.misconceptions.find((m) => m.myth.includes('correct'))!;
    expect(myth.truth).not.toMatch(/always falls as k rises/i);
    expect(myth.truth).toContain('can even increase');

    // Engine counterexample within the UI parameter ranges (slider: k 2–6, points step 10).
    const wcss = (k: number) => Number(km.compute({ ...km.defaultParams, distribution: 'rings', points: 90, seed: 1, clusters: k }).measurements.find((m) => m.label === 'Final WCSS')!.value);
    expect(wcss(5)).toBeCloseTo(163.61, 2);
    expect(wcss(6)).toBeGreaterThan(wcss(5));
    expect(wcss(6)).toBeCloseTo(164.26, 2);
  });

  it('scopes gradient challenges to the active loss function and grades with the verified dynamics', () => {
    const quadratic = buildAdaptiveChallenge({ meta: gd, params: gd.defaultParams, difficulty: 'intermediate' });
    expect(quadratic.id).toBe('gradient_descent:targeted:past-stability-limit');
    expect(quadratic.hint).toContain('quadratic bowl');
    expect(quadratic.hint).toContain('Engine-verified');
    expect(quadratic.hint).toContain('Iteration limit');
    expect(quadratic.hint).toContain('Diverged');
    expect(quadratic.hint).not.toContain('double well');
    expect(quadratic.checks.some((c) => c.kind === 'dynamics' && c.regime === 'divergence')).toBe(true);
    // η = 2.00 is NOT divergence; η = 2.10 is.
    expect(checkChallenge(quadratic, gd, { ...gd.defaultParams, learningRate: 2 }).met).toBe(false);
    expect(checkChallenge(quadratic, gd, { ...gd.defaultParams, learningRate: 2.1 }).met).toBe(true);

    const doubleWellParams = { ...gd.defaultParams, lossFunction: 'double_well' };
    const doubleWell = buildAdaptiveChallenge({ meta: gd, params: doubleWellParams, difficulty: 'intermediate' });
    expect(doubleWell.id).toBe('gradient_descent:targeted:near-min-overshoot');
    expect(doubleWell.hint).toContain('double well');
    expect(doubleWell.hint).not.toContain('quadratic bowl');
    expect(doubleWell.successCriteria).toContain('oscillatory convergence');
    expect(checkChallenge(doubleWell, gd, { ...doubleWellParams, initialX: -1.05, learningRate: 0.8 }).met).toBe(true);
    expect(checkChallenge(doubleWell, gd, { ...doubleWellParams, initialX: -1.6, learningRate: 0.8 }).met).toBe(false);

    const edge = buildAdaptiveChallenge({ meta: gd, params: gd.defaultParams, difficulty: 'advanced' });
    expect(edge.id).toBe('gradient_descent:transfer:stability-edge');
    expect(edge.successCriteria).toContain('Iteration limit');
    expect(edge.hint).toContain('undamped oscillation');
    expect(edge.hint).not.toMatch(/η = 2\.00 diverges/i);
    expect(checkChallenge(edge, gd, { ...gd.defaultParams, learningRate: 2 }).met).toBe(true);
    expect(checkChallenge(edge, gd, { ...gd.defaultParams, learningRate: 2.1 }).met).toBe(false);

    // Double-well transfer challenge: the local edge is an undamped period-2 oscillation, not divergence.
    const localEdge = buildAdaptiveChallenge({ meta: gd, params: doubleWellParams, difficulty: 'advanced' });
    expect(localEdge.id).toBe('gradient_descent:transfer:local-edge');
    expect(localEdge.hint).toContain('undamped oscillation');
    expect(localEdge.successCriteria).toContain('Iteration limit');
    expect(checkChallenge(localEdge, gd, { ...doubleWellParams, initialX: -1.05, learningRate: 1 }).met).toBe(true);

    // Every gradient challenge carries the engine-verified classification for its own target.
    for (const difficulty of ['beginner', 'intermediate', 'advanced'] as const) {
      for (const params of [gd.defaultParams, doubleWellParams]) {
        const challenge = buildAdaptiveChallenge({ meta: gd, params, difficulty });
        expect(challenge.hint.length, `${difficulty}`).toBeGreaterThan(40);
        expect(challenge.hint, challenge.id).toContain('Engine-verified');
        expect(challenge.hint, challenge.id).not.toMatch(/probably|may diverge|is likely to/i);
        expect(challenge.successCriteria.length, challenge.id).toBeGreaterThan(20);
        expect(challenge.checks.some((c) => c.kind === 'dynamics'), challenge.id).toBe(true);
      }
    }
  });

  it('states the k-means WCSS nuance in the challenge library', () => {
    const km = getSimulation('kmeans_clustering')!;
    const challenge = buildAdaptiveChallenge({ meta: km, params: km.defaultParams, difficulty: 'intermediate' });
    // rings is the first unmet targeted template at defaults; complete it to reach more-clusters.
    const completed = recordChallengeCompleted(emptyLearnerProfile(), 'kmeans_clustering:targeted:rings', km.id);
    const more = buildAdaptiveChallenge({ meta: km, params: km.defaultParams, difficulty: 'intermediate', profile: completed });
    expect(more.id).toBe('kmeans_clustering:targeted:more-clusters');
    expect(more.hint).toContain('not guaranteed in general');
    expect(more.hint).toContain('164.26');
    expect(more.successCriteria).toContain('seed 7');
    expect(checkChallenge(more, km, { ...km.defaultParams, distribution: 'blobs', points: 90, seed: 7, clusters: 6 }).met).toBe(true);
    expect(checkChallenge(more, km, { ...km.defaultParams, distribution: 'rings', clusters: 6 }).met).toBe(false);
    expect(challenge.id).toBe('kmeans_clustering:targeted:rings');
  });
});

function emptyProfile() {
  return emptyLearnerProfile();
}

describe('comparison experiments reopened from history', () => {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() { return store.size; },
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    store.clear();
  });

  it('preserves both configurations, labels, rationale and the lab parameters across a storage round trip', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage });
    const first = generateDemoExperiment({ prompt: 'Compare learning rates 0.01 and 0.8 on the quadratic bowl.' });
    const second = generateDemoExperiment({ prompt: 'Compare pendulums with lengths 1 m and 4 m.' });
    expect(first.comparison).toBeDefined();
    expect(second.comparison).toBeDefined();
    addRecentGeneration('Compare learning rates 0.01 and 0.8 on the quadratic bowl.', first, 'demo');
    addRecentGeneration('Compare pendulums with lengths 1 m and 4 m.', second, 'demo');

    const loaded = loadRecentGenerations();
    expect(loaded).toHaveLength(2);
    // Newest first: pendulums were added second.
    expect(loaded.map((item) => item.config.simulationId)).toEqual(['simple_pendulum', 'gradient_descent']);
    const gradientItem = loaded.find((item) => item.config.simulationId === 'gradient_descent')!;
    const plan = gradientItem.config.comparison!;
    expect(plan.a).toMatchObject({ learningRate: 0.01, lossFunction: 'quadratic' });
    expect(plan.b).toMatchObject({ learningRate: 0.8, lossFunction: 'quadratic' });
    expect(plan.aLabel).toBe('Monotone convergence (η = 0.01)');
    expect(plan.bLabel).toBe('Monotone convergence (η = 0.80)');
    expect(plan.rationale).toContain('no overshoot or oscillation');
    expect(plan.rationale).toBe(first.comparison!.rationale);
    expect(plan.detectedFrom).toBe('deterministic');
    expect(gradientItem.config.parameters).toEqual(plan.a);
    expect(gradientItem.config.title).toBe(first.title);
    expect(gradientItem.config.predictionQuestion).toBe(first.predictionQuestion);
    expect(gradientItem.config.difficulty).toBe(first.difficulty);
    expect(() => gd.compute(plan.a)).not.toThrow();
    expect(() => gd.compute(plan.b)).not.toThrow();

    const pendulumItem = loaded.find((item) => item.config.simulationId === 'simple_pendulum')!;
    const pendulumPlan = pendulumItem.config.comparison!;
    expect(pendulumPlan.a.length).toBe(1);
    expect(pendulumPlan.b.length).toBe(4);
    expect(pendulumPlan.aLabel).toBe('L = 1 m');
    expect(pendulumPlan.bLabel).toBe('L = 4 m');
    expect(pendulumItem.config.parameters.length).toBe(1);
    expect(() => pendulum.compute(pendulumPlan.a)).not.toThrow();
    expect(() => pendulum.compute(pendulumPlan.b)).not.toThrow();
  });

  it('re-validates tampered history and never reopens a half-missing or corrupted comparison', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage });
    const base = generateDemoExperiment({ prompt: 'Compare pendulums with lengths 1 m and 4 m.' });
    const now = '2026-01-01T00:00:00.000Z';
    store.set('simuverse:recent:v1', JSON.stringify([
      {
        id: 'tampered-side',
        prompt: 'Compare pendulums',
        mode: 'demo',
        createdAt: now,
        config: { ...base, comparison: { ...base.comparison, b: { ...base.comparison!.b, length: 999 } } },
      },
      {
        id: 'missing-side',
        prompt: 'Compare pendulums half',
        mode: 'demo',
        createdAt: now,
        config: { ...base, comparison: { ...base.comparison, b: undefined } },
      },
      {
        id: 'plain',
        prompt: 'A pendulum',
        mode: 'demo',
        createdAt: now,
        config: { ...base, comparison: undefined },
      },
    ]));
    const loaded = loadRecentGenerations();
    expect(loaded.map((item) => item.id)).toEqual(['tampered-side', 'missing-side', 'plain']);
    const tampered = loaded[0].config.comparison!;
    expect(tampered.a.length).toBe(1); // side A untouched
    expect(tampered.b.length).toBe(2); // out-of-range B repaired to the default
    expect(tampered.caveats?.join(' ')).toMatch(/Side B/);
    expect(loaded[1].config.comparison).toBeUndefined(); // incomplete comparison dropped
    expect(loaded[1].config.parameters.length).toBe(1);
    expect(loaded[2].config.comparison).toBeUndefined();
  });
});
