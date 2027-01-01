import { describe, expect, it } from 'vitest';
import { compareResults } from '../src/lib/compare';
import { getSimulation } from '../src/simulations/registry';
import type { ParameterValues } from '../src/simulations/types';

const gradient = getSimulation('gradient_descent')!;
function compareGradient(overridesA: ParameterValues, overridesB: ParameterValues) {
  const a = { ...gradient.defaultParams, ...overridesA };
  const b = { ...gradient.defaultParams, ...overridesB };
  const ra = gradient.compute(a);
  const rb = gradient.compute(b);
  return { ra, rb, bullets: compareResults(gradient, a, b, ra, rb).bullets.join(' ') };
}

describe('scientific comparison readout', () => {
  it('does not select a WCSS winner for identical runs or across different datasets', () => {
    const sim = getSimulation('kmeans_clustering')!;
    const a = sim.defaultParams;
    const res = sim.compute(a);
    expect(compareResults(sim, a, a, res, res).bullets.join(' ')).toMatch(/equivalent at the displayed precision/i);
    const b = { ...a, seed: Number(a.seed) + 1 };
    expect(compareResults(sim, a, b, res, sim.compute(b)).bullets.join(' ')).toMatch(/not ranked.*different datasets/i);
  });

  it('does not attribute a damping-only pendulum difference to gravity', () => {
    const sim = getSimulation('simple_pendulum')!;
    const a = sim.defaultParams;
    const b = { ...a, damping: 0.4 };
    const summary = compareResults(sim, a, b, sim.compute(a), sim.compute(b)).bullets.join(' ');
    expect(summary).not.toMatch(/difference comes from gravity/i);
    expect(summary).toMatch(/damping differs/i);
  });
  it('reports the two 0.2500 losses as equivalent and separates the convergence, gradient and stability results', () => {
    const { ra, rb, bullets } = compareGradient({ learningRate: 0.3 }, { learningRate: 1.2 });
    for (const r of [ra, rb]) expect(r.measurements.find(({ label }) => label === 'Final loss f(x)')?.value).toBe('0.2500');
    expect(bullets).toMatch(/equivalent at the displayed precision/i);
    expect(bullets).not.toMatch(/lower final loss belongs/i);
    expect(bullets).toMatch(/B reached the (?:gradient )?tolerance in fewer updates/i);
    expect(bullets).toMatch(/gradient magnitude/i);
    expect(bullets).toMatch(/stability.*oscillat/i);
  });

  it('does not rank losses from different objective functions', () => {
    const { bullets } = compareGradient({}, { lossFunction: 'double_well' });
    expect(bullets).toMatch(/different objectives.*not directly comparable/i);
    expect(bullets).not.toMatch(/lower final loss belongs/i);
  });

  it('compares distinguishable loss values with the same objective', () => {
    const { bullets } = compareGradient({ learningRate: 0.05 }, { learningRate: 0.30 });
    expect(bullets).toMatch(/B has the lower final loss/i);
  });

  it('does not rank a truncated trajectory against a completed one', () => {
    const { bullets } = compareGradient({ learningRate: 2.5 }, { learningRate: 0.3 });
    expect(bullets).toMatch(/not ranked.*tracking/i);
  });

  it('uses the actual iteration budget on each side', () => {
    const { bullets } = compareGradient({ learningRate: 0.05, maxIterations: 5 }, { learningRate: 0.05, maxIterations: 10 });
    expect(bullets).toMatch(/5\/5.*10\/10/);
    expect(bullets).not.toMatch(/within the same maximum/);
  });
});
