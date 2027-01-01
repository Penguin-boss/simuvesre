import { describe, expect, it } from 'vitest';
import { getSimulation, simulations } from '../src/simulations/registry';
import { buildAdaptiveChallenge, checkChallenge, describeChallengeForPrompt, type AdaptiveChallenge } from '../src/lib/challenges';
import { emptyLearnerProfile, recordChallengeCompleted, recordEvaluation, type LearnerProfile } from '../src/lib/learner';
import { detectMisconceptions } from '../src/lib/misconceptions';

const pendulum = getSimulation('simple_pendulum')!;

function profileWithMisconception(base: LearnerProfile, simulationId: string, index: number): LearnerProfile {
  const meta = getSimulation(simulationId)!;
  return {
    ...base,
    misconceptions: [
      ...base.misconceptions,
      {
        id: `${simulationId}:${index}`,
        simulationId,
        myth: meta.learning.misconceptions[index].myth,
        correction: meta.learning.misconceptions[index].truth,
        count: 1,
        lastSeen: new Date(0).toISOString(),
        resolved: false,
      },
    ],
  };
}

describe('adaptive challenge selection', () => {
  it('builds a valid, un-met challenge for every simulation at every difficulty', () => {
    for (const sim of simulations) {
      for (const difficulty of ['beginner', 'intermediate', 'advanced'] as const) {
        const challenge = buildAdaptiveChallenge({ meta: sim, params: sim.defaultParams, difficulty });
        expect(challenge.simulationId, sim.id).toBe(sim.id);
        expect(challenge.difficulty).toBe(difficulty);
        expect(challenge.checks.length, `${sim.id}/${difficulty}`).toBeGreaterThan(0);
        expect(challenge.prompt.length).toBeGreaterThan(10);
        expect(challenge.hint.length).toBeGreaterThan(10);
        expect(challenge.steps.length).toBeGreaterThanOrEqual(3);
        expect(challenge.currentSnapshot.length).toBeGreaterThan(0);
        // Defaults must not already satisfy the criteria, otherwise there is nothing to solve.
        expect(checkChallenge(challenge, sim, sim.defaultParams).met, `${sim.id}/${difficulty}`).toBe(false);
      }
    }
  });

  it('adapts the tier to difficulty and to recorded understanding', () => {
    expect(buildAdaptiveChallenge({ meta: pendulum, params: pendulum.defaultParams, difficulty: 'beginner' }).tier).toBe('foundation');
    expect(buildAdaptiveChallenge({ meta: pendulum, params: pendulum.defaultParams, difficulty: 'advanced' }).tier).toBe('transfer');

    const proficient: LearnerProfile = { ...emptyLearnerProfile(), records: Array.from({ length: 4 }, (_, i) => ({ simulationId: pendulum.id, at: '', verdict: 'consistent' as const, signature: `s${i}` })) };
    const stretched = buildAdaptiveChallenge({ meta: pendulum, params: pendulum.defaultParams, difficulty: 'intermediate', profile: proficient });
    expect(stretched.tier).toBe('transfer');
    expect(stretched.reason).toMatch(/transfer/i);

    const contradictory: LearnerProfile = { ...emptyLearnerProfile(), records: [{ simulationId: pendulum.id, at: '', verdict: 'contradicted', signature: 'x' }] };
    const supported = buildAdaptiveChallenge({ meta: pendulum, params: pendulum.defaultParams, difficulty: 'intermediate', profile: contradictory });
    expect(supported.tier).toBe('foundation');
  });

  it('targets an unresolved misconception from the student prediction history', () => {
    const baseline = { ...pendulum.defaultParams };
    const current = { ...pendulum.defaultParams, mass: 3 };
    const report = detectMisconceptions(pendulum, {
      prediction: 'A heavier bob swings slower, so the period will increase.',
      baselineParams: baseline,
      currentParams: current,
    });
    let profile = emptyLearnerProfile();
    profile = recordEvaluation(profile, pendulum.id, report);

    const challenge = buildAdaptiveChallenge({ meta: pendulum, params: current, difficulty: 'intermediate', profile });
    expect(challenge.id).toBe('simple_pendulum:targeted:mass-independence');
    expect(challenge.tier).toBe('targeted');
    expect(challenge.focusMisconception?.id).toBe('simple_pendulum:0');
    expect(challenge.reason).toContain('A heavier bob swings with a longer period.');
    expect(challenge.successCriteria).toMatch(/Bob mass ≥ 3 kg/);
    expect(challenge.understanding.activeMisconceptions).toBe(1);
  });
});

describe('deterministic challenge checking', () => {
  const cases: Array<{
    sim: string;
    difficulty: 'beginner' | 'intermediate' | 'advanced';
    id: string;
    solution: Record<string, number | string>;
    /** Alternative parameters used to build the challenge (e.g. to select a double-well template). */
    buildParams?: Record<string, number | string>;
    /** Same-tier challenges already completed by the student; the next one should be picked. */
    complete?: string[];
  }> = [
    { sim: 'simple_pendulum', difficulty: 'beginner', id: 'half-period', solution: { length: 0.5 } },
    { sim: 'simple_pendulum', difficulty: 'intermediate', id: 'mass-independence', solution: { mass: 3 } },
    { sim: 'simple_pendulum', difficulty: 'intermediate', id: 'lengthen-period', solution: { length: 3.92 }, complete: ['simple_pendulum:targeted:mass-independence'] },
    { sim: 'simple_pendulum', difficulty: 'advanced', id: 'moon-gravity', solution: { gravity: 1.62, length: 0.33 } },
    { sim: 'wave_interference', difficulty: 'beginner', id: 'perfect-cancellation', solution: { phaseDiff: 180 } },
    { sim: 'wave_interference', difficulty: 'intermediate', id: 'unequal-cancellation', solution: { amplitude1: 3, amplitude2: 4, phaseDiff: 180 } },
    { sim: 'wave_interference', difficulty: 'intermediate', id: 'beats', solution: { frequency1: 1, frequency2: 0.8, phaseDiff: 0 }, complete: ['wave_interference:targeted:unequal-cancellation'] },
    { sim: 'wave_interference', difficulty: 'advanced', id: 'quadrature-5m', solution: { amplitude1: 3, amplitude2: 4, phaseDiff: 90 } },
    { sim: 'orbital_mechanics', difficulty: 'beginner', id: 'bound-ellipse', solution: { initialVelocity: 3.3 } },
    { sim: 'orbital_mechanics', difficulty: 'intermediate', id: 'faster-than-circular', solution: { initialVelocity: 5.2 } },
    { sim: 'orbital_mechanics', difficulty: 'intermediate', id: 'half-period', solution: { initialDistance: 1.26, initialVelocity: 5.62 }, complete: ['orbital_mechanics:targeted:faster-than-circular'] },
    { sim: 'orbital_mechanics', difficulty: 'advanced', id: 'escape', solution: { initialVelocity: 7 } },
    { sim: 'matrix_transformations', difficulty: 'beginner', id: 'singular-collapse', solution: { a: 1, b: 0, c: 0, d: 0 } },
    { sim: 'matrix_transformations', difficulty: 'intermediate', id: 'negative-determinant-area', solution: { a: 1, b: 0, c: 0, d: -1 } },
    { sim: 'matrix_transformations', difficulty: 'intermediate', id: 'shear', solution: { a: 1, b: 1, c: 0, d: 1 }, complete: ['matrix_transformations:targeted:negative-determinant-area'] },
    { sim: 'matrix_transformations', difficulty: 'advanced', id: 'rotation-90', solution: { a: 0, b: -1, c: 1, d: 0 } },
    { sim: 'function_explorer', difficulty: 'beginner', id: 'find-root', solution: { x0: 3.481 } },
    { sim: 'function_explorer', difficulty: 'intermediate', id: 'increasing-below-axis', solution: { x0: -1 } },
    { sim: 'function_explorer', difficulty: 'intermediate', id: 'turning-point', solution: { x0: 1.571 }, complete: ['function_explorer:targeted:increasing-below-axis'] },
    { sim: 'gradient_descent', difficulty: 'beginner', id: 'gentle-convergence', solution: { learningRate: 0.15, maxIterations: 100 } },
    { sim: 'gradient_descent', difficulty: 'intermediate', id: 'past-stability-limit', solution: { learningRate: 2.1 } },
    { sim: 'gradient_descent', difficulty: 'intermediate', id: 'overshoot-converges', solution: { learningRate: 1.2 }, complete: ['gradient_descent:targeted:past-stability-limit'] },
    { sim: 'gradient_descent', difficulty: 'advanced', id: 'stability-edge', solution: { learningRate: 2 } },
    { sim: 'gradient_descent', difficulty: 'beginner', id: 'settle-left', solution: { lossFunction: 'double_well', initialX: -1.6, learningRate: 0.2 }, buildParams: { lossFunction: 'double_well' } },
    { sim: 'gradient_descent', difficulty: 'intermediate', id: 'near-min-overshoot', solution: { lossFunction: 'double_well', initialX: -1.05, learningRate: 0.8 }, buildParams: { lossFunction: 'double_well' } },
    { sim: 'gradient_descent', difficulty: 'intermediate', id: 'barrier-jump', solution: { lossFunction: 'double_well', initialX: -1.6, learningRate: 0.8 }, complete: ['gradient_descent:targeted:near-min-overshoot'], buildParams: { lossFunction: 'double_well' } },
    { sim: 'gradient_descent', difficulty: 'advanced', id: 'local-edge', solution: { lossFunction: 'double_well', initialX: -1.05, learningRate: 1 }, buildParams: { lossFunction: 'double_well' } },
    { sim: 'kmeans_clustering', difficulty: 'beginner', id: 'smallest-k', solution: { clusters: 2 } },
    { sim: 'kmeans_clustering', difficulty: 'intermediate', id: 'rings', solution: { distribution: 'rings', clusters: 2 } },
    { sim: 'kmeans_clustering', difficulty: 'intermediate', id: 'more-clusters', solution: { clusters: 6 }, complete: ['kmeans_clustering:targeted:rings'] },
    { sim: 'kmeans_clustering', difficulty: 'advanced', id: 'uniform-square', solution: { distribution: 'uniform', clusters: 3 } },
  ];

  it('accepts engine-computed solutions for every template', () => {
    for (const item of cases) {
      const meta = getSimulation(item.sim)!;
      let profile = emptyLearnerProfile();
      for (const completedId of item.complete ?? []) profile = recordChallengeCompleted(profile, completedId, item.sim);
      const buildBase = { ...meta.defaultParams, ...(item.buildParams ?? {}) };
      const challenge: AdaptiveChallenge = buildAdaptiveChallenge({ meta, params: buildBase, difficulty: item.difficulty, profile });
      expect(challenge.id, `${item.sim}/${item.id}`).toBe(`${item.sim}:${challenge.tier}:${item.id}`);
      const solution = { ...meta.defaultParams, ...item.solution };
      const result = checkChallenge(challenge, meta, solution);
      const failures = result.details.filter((detail) => !detail.met).map((detail) => `${detail.check} (current ${detail.current})`);
      expect(result.met, `${item.sim}/${item.id} failed: ${failures.join('; ')}`).toBe(true);
    }
  });

  it('moves to the next same-tier challenge once the student completes the current one', () => {
    const wave = getSimulation('wave_interference')!;
    const first = buildAdaptiveChallenge({ meta: wave, params: wave.defaultParams, difficulty: 'intermediate' });
    expect(first.id).toBe('wave_interference:targeted:unequal-cancellation');
    const completed = recordChallengeCompleted(emptyLearnerProfile(), first.id, wave.id);
    const second = buildAdaptiveChallenge({ meta: wave, params: { ...wave.defaultParams, amplitude1: 3, amplitude2: 4, phaseDiff: 180 }, difficulty: 'intermediate', profile: completed });
    expect(second.id).toBe('wave_interference:targeted:beats');
    // A completed challenge no longer shadows the misconception-targeted one when the misconception is active again.
    const withMyth = emptyLearnerProfile();
    const reactivated = profileWithMisconception(withMyth, wave.id, 1);
    const targeted = buildAdaptiveChallenge({ meta: wave, params: wave.defaultParams, difficulty: 'advanced', profile: reactivated });
    expect(targeted.id).toBe('wave_interference:targeted:unequal-cancellation');
  });

  it('rejects non-solutions and invalid parameters without throwing', () => {
    const challenge = buildAdaptiveChallenge({ meta: pendulum, params: pendulum.defaultParams, difficulty: 'beginner' });
    expect(checkChallenge(challenge, pendulum, pendulum.defaultParams).met).toBe(false);
    const partial = checkChallenge(challenge, pendulum, { ...pendulum.defaultParams, length: 1 });
    expect(partial.met).toBe(false);
    expect(partial.details).toHaveLength(1);
    expect(partial.details[0].expected).toContain('≈');

    const invalid = checkChallenge(challenge, pendulum, { length: -50 });
    expect(invalid.met).toBe(false); // sanitised to defaults → criteria still unmet
  });

  it('exposes a prompt-ready description that forbids inventing criteria', () => {
    const challenge = buildAdaptiveChallenge({ meta: pendulum, params: pendulum.defaultParams, difficulty: 'advanced' });
    const described = describeChallengeForPrompt(challenge);
    expect(described).toMatchObject({ id: challenge.id, successCriteria: challenge.successCriteria, tier: 'transfer' });
    expect((described as { note: string }).note).toMatch(/do not invent/i);
  });
});

it('does not assign a zero-second period target to an overdamped pendulum', () => {
  const meta = getSimulation('simple_pendulum')!;
  const params = { ...meta.defaultParams, length: 5, gravity: 0.5, damping: 0.8 };
  const challenge = buildAdaptiveChallenge({ meta, params, difficulty: 'beginner' });
  expect(challenge.title).toBe('Find a measurable swing');
  expect(checkChallenge(challenge, meta, params).met).toBe(false);
  expect(checkChallenge(challenge, meta, meta.defaultParams).met).toBe(true);
});
