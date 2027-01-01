import { describe, expect, it } from 'vitest';
import { getSimulation, simulations } from '../src/simulations/registry';
import {
  analyseGradientComparison,
  buildPlannerDynamicsBrief,
  buildVerifiedDynamicsDigest,
  buildVerifiedFacts,
  classifyGradientDynamics,
  gradientDynamicsLabel,
} from '../src/lib/dynamics';

const gd = getSimulation('gradient_descent')!;

describe('gradient descent engine audit: verified dynamics classification', () => {
  it('classifies the reported quadratic case η = 0.80 as monotone convergence (no overshoot or oscillation)', () => {
    const c = classifyGradientDynamics({ learningRate: 0.8, initialX: -1, lossFunction: 'quadratic' });
    expect(c.regime).toBe('monotone-convergence');
    expect(c.analytic).toBe(true);
    expect(c.errorFactor).toBeCloseTo(0.2, 10);
    expect(c.converged).toBe(true);
    expect(c.iterations).toBe(7);
    expect(c.oscillates).toBe(false);
    expect(c.overshoots).toBe(false);
    expect(c.signFlips).toBe(0);
    expect(c.monotonicLoss).toBe(true);
    expect(c.outcome).toBe('Converged');
    expect(c.impossibleClaims).toEqual(expect.arrayContaining(['overshoot', 'oscillation', 'divergence', 'loss-increase']));
    expect(c.impossibleClaims).not.toContain('convergence');
    expect(c.brief).toContain('monotone convergence');
    expect(c.brief).toContain('no overshoot or oscillation');
    expect(c.brief).toContain('error factor');
    expect(c.statement).toContain('f(x) = ½(x − 1)² + 0.25');
    expect(c.statement).toContain('f″ = 1');
    expect(c.statement).toContain('monotonically');
    expect(c.curvature).toMatchObject({ kind: 'constant', value: 1 });
    expect(c.formula).toContain('x-1');
    expect(c.formula).toContain('0.25');
    expect(gradientDynamicsLabel(c)).toBe('Monotone convergence (η = 0.80)');
  });

  it('distinguishes every quadratic-bowl regime from the closed-form error factor 1 − η', () => {
    const slow = classifyGradientDynamics({ learningRate: 0.01 });
    expect(slow.regime).toBe('monotone-convergence');
    expect(slow.converged).toBe(false); // budget-limited at 30 iterations
    expect(slow.outcome).toBe('Iteration limit');
    expect(slow.convergesEventually).toBe(true);
    expect(slow.oscillates).toBe(false);
    expect(slow.overshoots).toBe(false);
    expect(slow.impossibleClaims).toContain('settled-within-budget');
    expect(slow.brief).toContain('iteration limit');
    expect(slow.brief).toContain('not'); // distinguishes from divergence in statement

    const oneStep = classifyGradientDynamics({ learningRate: 1 });
    expect(oneStep.regime).toBe('one-step-convergence');
    expect(oneStep.iterations).toBe(1);
    expect(oneStep.converged).toBe(true);
    expect(oneStep.oscillates).toBe(false);
    expect(oneStep.overshoots).toBe(false);

    const overshoot = classifyGradientDynamics({ learningRate: 1.2 });
    expect(overshoot.regime).toBe('oscillatory-convergence');
    expect(overshoot.errorFactor).toBeCloseTo(-0.2, 10);
    expect(overshoot.oscillates).toBe(true);
    expect(overshoot.overshoots).toBe(true);
    expect(overshoot.converged).toBe(true);
    expect(overshoot.signFlips).toBeGreaterThan(0);
    expect(overshoot.iterations).toBe(7);
    expect(overshoot.impossibleClaims).toEqual(expect.arrayContaining(['monotone-convergence', 'divergence', 'loss-increase']));
    expect(overshoot.impossibleClaims).not.toContain('overshoot');
    expect(overshoot.impossibleClaims).not.toContain('oscillation');
    expect(overshoot.statement).toContain('overshoot');
    expect(overshoot.statement).toContain('alternate sign');

    const edge = classifyGradientDynamics({ learningRate: 2 });
    expect(edge.regime).toBe('undamped-oscillation');
    expect(edge.converged).toBe(false);
    expect(edge.diverged).toBe(false);
    expect(edge.outcome).toBe('Iteration limit');
    expect(edge.oscillates).toBe(true);
    expect(edge.overshoots).toBe(true);
    expect(edge.convergesEventually).toBe(false);
    expect(edge.impossibleClaims).toEqual(expect.arrayContaining(['divergence', 'convergence', 'monotone-convergence']));
    expect(edge.statement).toContain('constant amplitude');
    expect(edge.statement).toContain('neither converges');
    expect(edge.brief).toContain('undamped oscillation');

    const diverge = classifyGradientDynamics({ learningRate: 2.1 });
    expect(diverge.regime).toBe('divergence');
    expect(diverge.diverged).toBe(true);
    expect(diverge.outcome).toBe('Diverged');
    expect(diverge.oscillates).toBe(true); // sign alternates while growing
    expect(diverge.overshoots).toBe(true);
    expect(diverge.convergesEventually).toBe(false);
    expect(diverge.impossibleClaims).toEqual(expect.arrayContaining(['convergence', 'monotone-convergence']));
    expect(diverge.impossibleClaims).not.toContain('divergence');
    expect(diverge.statement).toContain('Diverged');
  });

  it('handles the already-minimal start without inventing motion', () => {
    const c = classifyGradientDynamics({ learningRate: 0.8, initialX: 1 });
    expect(c.regime).toBe('converged-at-start');
    expect(c.converged).toBe(true);
    expect(c.iterations).toBe(0);
    expect(c.oscillates).toBe(false);
    expect(c.overshoots).toBe(false);
    expect(c.brief).toContain('already the minimum');
  });

  it('classifies the double well empirically with local curvature f″ = 2 at the minima', () => {
    const calm = classifyGradientDynamics({ lossFunction: 'double_well', learningRate: 0.2, initialX: -1.6 });
    expect(calm.regime).toBe('monotone-convergence');
    expect(calm.analytic).toBe(false);
    expect(calm.converged).toBe(true);
    expect(calm.oscillates).toBe(false);
    expect(calm.overshoots).toBe(false);
    expect(calm.basinSwitched).toBe(false);
    expect(calm.finalPosition).toBeLessThan(-0.9);
    expect(calm.curvature).toMatchObject({ kind: 'local', value: 2 });
    expect(calm.curvature.note).toContain('f″ = 2');
    expect(calm.impossibleClaims).toEqual(expect.arrayContaining(['overshoot', 'oscillation', 'basin-switch']));

    const jump = classifyGradientDynamics({ lossFunction: 'double_well', learningRate: 0.8, initialX: -1.6 });
    expect(jump.regime).toBe('oscillatory-convergence');
    expect(jump.converged).toBe(true);
    expect(jump.basinSwitched).toBe(true);
    expect(jump.overshoots).toBe(true);
    expect(jump.oscillates).toBe(true);
    expect(jump.signFlips).toBeGreaterThan(0);
    expect(jump.finalPosition).toBeGreaterThan(0.9);
    expect(jump.monotonicLoss).toBe(true); // loss still decreases monotonically
    expect(jump.impossibleClaims).toContain('stays-in-same-basin');
    expect(jump.statement).toContain('crossed the barrier');
    expect(jump.statement).toContain('right minimum');
    expect(jump.brief).toContain('oscillatory convergence');
    expect(jump.brief).toContain('reversals');

    const nearMin = classifyGradientDynamics({ lossFunction: 'double_well', learningRate: 0.8, initialX: -1.05 });
    expect(nearMin.regime).toBe('oscillatory-convergence');
    expect(nearMin.basinSwitched).toBe(false);
    expect(nearMin.finalPosition).toBeLessThan(-0.9);
    expect(nearMin.oscillates).toBe(true);

    // At/above the local linear limit the nonlinear map settles into a period-2 oscillation.
    for (const eta of [1.0, 1.2]) {
      const edge = classifyGradientDynamics({ lossFunction: 'double_well', learningRate: eta, initialX: -1.05 });
      expect(edge.regime, `eta ${eta}`).toBe('undamped-oscillation');
      expect(edge.converged).toBe(false);
      expect(edge.diverged).toBe(false);
      expect(edge.outcome).toBe('Iteration limit');
      expect(edge.oscillates).toBe(true);
      expect(edge.convergesEventually).toBe(false);
      expect(edge.impossibleClaims).toEqual(expect.arrayContaining(['convergence', 'monotone-convergence', 'divergence']));
      expect(edge.statement).toContain('constant amplitude');
      expect(edge.statement).toContain('Iteration limit');
    }
    const hard = classifyGradientDynamics({ lossFunction: 'double_well', learningRate: 1.2, initialX: -1.05 });
    expect(hard.statement).toContain('saturates into a stable period-2 oscillation');
  });

  it('matches the engine outcome fields exactly (no classification may contradict the run)', () => {
    for (const lossFunction of ['quadratic', 'double_well'] as const) {
      for (const learningRate of [0.05, 0.2, 0.3, 0.8, 1.0, 1.2, 1.8, 2.0, 2.1]) {
        const params = { ...gd.defaultParams, lossFunction, learningRate, initialX: lossFunction === 'double_well' ? -1.2 : -1 };
        const run = gd.compute(params);
        const outcomeText = run.measurements.find((m) => m.label === 'Outcome')?.value ?? '';
        const c = classifyGradientDynamics(params);
        const expectedOutcome = c.diverged ? 'Diverged' : c.converged ? 'Converged' : 'Iteration limit';
        expect(c.outcome, `${lossFunction}@${learningRate}`).toBe(expectedOutcome);
        expect(outcomeText.toLowerCase()).toContain(expectedOutcome.toLowerCase());
        expect(c.iterations).toBe(Number(run.measurements.find((m) => m.label === 'Iterations run')?.value));
        if (c.regime === 'divergence') expect(c.diverged).toBe(true);
        if (c.regime === 'monotone-convergence' && c.converged) expect(c.oscillates).toBe(false);
      }
    }
  });
});

describe('verified dynamics passed to planner and Copilot', () => {
  it('builds a planner brief that classifies 0.8 as monotone and forbids overshoot claims', () => {
    const brief = buildPlannerDynamicsBrief('Compare learning rates 0.01 and 0.8 on the quadratic bowl.');
    expect(brief.length).toBeGreaterThan(100);
    expect(brief).toContain('Side A');
    expect(brief).toContain('Side B');
    expect(brief).toContain('η = 0.010');
    expect(brief).toContain('η = 0.800');
    expect(brief).toContain('monotone convergence');
    expect(brief.match(/no overshoot and no oscillation/g)?.length).toBeGreaterThanOrEqual(2);
    expect(brief).toContain('Verified labels: A = "Monotone convergence (η = 0.01)", B = "Monotone convergence (η = 0.80)"');
    const sideB = brief.split('\n').find((line) => line.startsWith('Side B:')) ?? '';
    expect(sideB).toContain('do NOT claim');
    expect(sideB).toContain('"overshoot"');
    expect(sideB).toContain('"oscillation"');
    expect(brief).toContain('Quadratic bowl reference');
    expect(brief).toContain('η = 2 undamped oscillation');
    expect(brief).toContain('η > 2 divergence');
  });

  it('classifies a single requested rate correctly even when the prompt names a regime', () => {
    const brief = buildPlannerDynamicsBrief('Simulate gradient descent oscillating with a learning rate of 0.8.');
    expect(brief).toContain('η = 0.800');
    expect(brief).toContain('monotone convergence');
    expect(brief).toContain('do NOT claim "oscillation"');
    expect(brief).toContain('no overshoot and no oscillation');
    expect(brief).not.toMatch(/Requested run:.*(?:causes|shows|exhibits|has) overshoot/i);
  });

  it('uses the double-well classification when the double well is requested, not quadratic rules', () => {
    const brief = buildPlannerDynamicsBrief('Compare learning rates 0.2 and 0.8 on the double well from x0 = -1.6.');
    expect(brief).toContain('double well');
    expect(brief).toContain('Verified labels: A = "Monotone convergence (η = 0.20)", B = "Oscillatory convergence (η = 0.80)"');
    expect(brief).toContain('Double well reference');
    const sideB = brief.split('\n').find((line) => line.startsWith('Side B —')) ?? '';
    expect(sideB).toContain('double well');
    expect(sideB).toContain('crossed the barrier');
    expect(sideB).not.toContain('quadratic bowl');
  });

  it('returns no dynamics brief for unrelated experiments', () => {
    expect(buildPlannerDynamicsBrief('Simulate a pendulum on Earth and the Moon.')).toBe('');
    expect(buildPlannerDynamicsBrief('Show constructive wave interference.')).toBe('');
  });

  it('produces verified comparison labels and a rationale from briefs', () => {
    const analysis = analyseGradientComparison(
      { ...gd.defaultParams, learningRate: 0.01 },
      { ...gd.defaultParams, learningRate: 0.8 },
    );
    expect(analysis.a.regime).toBe('monotone-convergence');
    expect(analysis.b.regime).toBe('monotone-convergence');
    expect(analysis.aLabel).toBe('Monotone convergence (η = 0.01)');
    expect(analysis.bLabel).toBe('Monotone convergence (η = 0.80)');
    expect(analysis.rationale).toContain('no overshoot or oscillation');
    expect(analysis.rationale).not.toMatch(/overshoots and oscillates/i);
    expect(analysis.rationale.length).toBeLessThanOrEqual(600);
  });

  it('includes verified dynamics in the Copilot digest for gradient descent and facts for the other labs', () => {
    const params = { ...gd.defaultParams, learningRate: 0.8 };
    const result = gd.compute(params);
    const digest = buildVerifiedDynamicsDigest(gd, params, result) as Record<string, unknown>;
    expect(digest).toMatchObject({
      simulationId: 'gradient_descent',
      regime: 'monotone-convergence',
      label: 'monotone convergence',
      overshoots: false,
      oscillates: false,
      analytic: true,
      engineOutcome: 'Converged',
    });
    expect(digest.verifiedBrief).toContain('monotone convergence');
    expect(digest.verifiedStatement).toContain('monotonically');
    expect(digest.errorFactor).toBeCloseTo(0.2, 10);
    expect(digest.impossibleClaims).toEqual(expect.arrayContaining(['overshoot', 'oscillation']));

    for (const sim of simulations) {
      const p = sim.defaultParams;
      const r = sim.compute(p);
      const facts = buildVerifiedFacts(sim, p, r);
      expect(facts.length, sim.id).toBeGreaterThanOrEqual(2);
      const joined = facts.join(' ');
      if (sim.id === 'simple_pendulum') {
        expect(joined).toContain('does not enter the period');
        expect(joined).toContain('lengthens the period');
        expect(joined).toContain('Measured period =');
      }
      if (sim.id === 'wave_interference') {
        expect(joined).toContain('share the same medium speed');
        const cancelled = { ...p, amplitude1: 2, amplitude2: 2, phaseDiff: 180 };
        const cancelFacts = buildVerifiedFacts(sim, cancelled, sim.compute(cancelled)).join(' ');
        expect(cancelFacts).toContain('cancel completely');
      }
      if (sim.id === 'orbital_mechanics') {
        expect(joined).toContain('negative → bound');
        expect(joined).toContain('decreases as the orbital radius');
        expect(joined).toContain('satellite mass cancels');
      }
      if (sim.id === 'matrix_transformations') {
        expect(joined).toContain('Determinant det =');
        expect(joined).toContain('columns of M');
      }
      if (sim.id === 'function_explorer') {
        expect(joined).toContain('slope f′(x₀) =');
        expect(joined).toContain('signed area');
      }
      if (sim.id === 'kmeans_clustering') {
        expect(joined).toContain('final WCSS =');
        expect(joined).toContain('does not guarantee a lower WCSS');
        expect(joined).toContain('concentric rings');
      }
      const digestOther = buildVerifiedDynamicsDigest(sim, p, r) as Record<string, unknown>;
      expect(digestOther.simulationId).toBe(sim.id);
      expect(Array.isArray(digestOther.verifiedFacts)).toBe(true);
    }

    // Wave beat state and unequal destructive state produce different verified facts.
    const wave = getSimulation('wave_interference')!;
    const beatParams = { ...wave.defaultParams, frequency1: 1, frequency2: 0.8 };
    const beatFacts = buildVerifiedFacts(wave, beatParams, wave.compute(beatParams)).join(' ');
    expect(beatFacts).toContain('no single steady resultant amplitude exists');
    expect(beatFacts).toContain('beat frequency');
    const unequal = { ...wave.defaultParams, amplitude1: 3, amplitude2: 4, phaseDiff: 180 };
    const unequalFacts = buildVerifiedFacts(wave, unequal, wave.compute(unequal)).join(' ');
    expect(unequalFacts).toContain('partial cancellation');
    expect(unequalFacts).toContain('|a₁ − a₂| = 1.00 m');
  });
});
