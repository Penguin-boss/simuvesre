import { describe, expect, it } from 'vitest';
import { getSimulation, simulations } from '../src/simulations/registry';
import { buildComparisonPlan, defaultComparisonSides, detectComparison, summariseComparisonDifference } from '../src/lib/comparison';
import { generateDemoExperiment } from '../src/lib/demoAi';

const pendulum = getSimulation('simple_pendulum')!;

function expectComputable(simulationId: string, params: Record<string, number | string>) {
  const meta = getSimulation(simulationId)!;
  expect(() => meta.compute(params)).not.toThrow();
}

describe('deterministic comparison detection', () => {
  it('extracts independent sides for named environments and aligns A to the anchor', () => {
    const detected = detectComparison(pendulum, 'Compare a pendulum on Earth and the Moon.');
    expect(detected).not.toBeNull();
    expect(detected?.aLabel).toBe('Earth');
    expect(detected?.bLabel).toBe('Moon');
    expect(detected?.a).toEqual({ gravity: 9.81 });
    expect(detected?.b).toEqual({ gravity: 1.62 });

    // The demo configuration uses the Moon as side A; alignment must swap sides and labels together.
    const aligned = detectComparison(pendulum, 'Compare a pendulum on Earth and the Moon.', { anchor: { ...pendulum.defaultParams, gravity: 1.62 } });
    expect(aligned?.aLabel).toBe('Moon');
    expect(aligned?.bLabel).toBe('Earth');
    expect(aligned?.a).toEqual({ gravity: 1.62 });
    expect(aligned?.b).toEqual({ gravity: 9.81 });
  });

  it('extracts two-value comparisons with unit conversion across simulations', () => {
    const wave = getSimulation('wave_interference')!;
    const phases = detectComparison(wave, 'Show constructive and destructive wave interference.');
    expect(phases?.a).toEqual({ phaseDiff: 0 });
    expect(phases?.b).toEqual({ phaseDiff: 180 });
    expect(phases?.aLabel).toMatch(/Constructive/);

    const freq = detectComparison(wave, 'Compare waves with frequencies 1 Hz and 2 Hz.');
    expect(freq?.a).toEqual({ frequency1: 1, frequency2: 1 });
    expect(freq?.b).toEqual({ frequency1: 2, frequency2: 2 });

    const gradient = getSimulation('gradient_descent')!;
    const rates = detectComparison(gradient, 'Compare learning rates 0.1 and 1.5 for gradient descent.');
    expect(rates?.a).toEqual({ learningRate: 0.1 });
    expect(rates?.b).toEqual({ learningRate: 1.5 });
    expect(rates?.aLabel).toBe('η = 0.1');

    const kmeans = getSimulation('kmeans_clustering')!;
    const ks = detectComparison(kmeans, 'Compare k = 2 and k = 5.');
    expect(ks?.a).toEqual({ clusters: 2 });
    expect(ks?.b).toEqual({ clusters: 5 });

    const orbital = getSimulation('orbital_mechanics')!;
    const orbits = detectComparison(orbital, 'Compare circular and elliptical orbits.');
    expect(orbits?.aLabel).toBe('Circular orbit');
    expect(orbits?.bLabel).toBe('Elliptical orbit');
    expect(orbits?.b.initialVelocity).toBe(3.3);

    const matrix = getSimulation('matrix_transformations')!;
    const reflections = detectComparison(matrix, 'Compare reflections across the x-axis and y-axis.');
    expect(reflections).toMatchObject({ a: { a: 1, b: 0, c: 0, d: -1 }, b: { a: -1, b: 0, c: 0, d: 1 } });
    const rotations = detectComparison(matrix, 'Compare rotations by 30 and 90 degrees.');
    expect(rotations?.aLabel).toBe('Rotation by 30°');
    expect(rotations?.bLabel).toBe('Rotation by 90°');
    expect(rotations?.b).toEqual({ a: 0, b: -1, c: 1, d: 0 });

    const fn = getSimulation('function_explorer')!;
    const families = detectComparison(fn, 'Compare quadratic and cubic functions.');
    expect(families?.aLabel).toBe('Quadratic');
    expect(families?.bLabel).toBe('Cubic');
    expect(families?.a.family).toBe('quadratic');
    const expressions = detectComparison(fn, 'Compare f(x) = x^2 and f(x) = x^3.');
    expect(expressions?.a.expression).toBe('x^2');
    expect(expressions?.b.expression).toBe('x^3');
  });

  it('returns null when no two configurations are named', () => {
    expect(detectComparison(pendulum, 'Pendulum of length 3.5 m on the Moon released from 40°.')).toBeNull();
    expect(detectComparison(getSimulation('kmeans_clustering')!, 'Explain how K-means clustering works.')).toBeNull();
    expect(detectComparison(getSimulation('wave_interference')!, 'Show beats from two waves with different frequencies.')).toBeNull();
    expect(detectComparison(pendulum, '')).toBeNull();
  });
});

describe('comparison validation is independent per side', () => {
  it('repairs an invalid side without contaminating the other side', () => {
    const plan = buildComparisonPlan(pendulum, { aParameters: { length: 500 }, bParameters: { length: 1 } });
    expect(plan).not.toBeNull();
    expect(plan?.a.length).toBe(2); // out-of-range A value restored to default
    expect(plan?.b.length).toBe(1); // B untouched
    expect(plan?.caveats?.join(' ')).toMatch(/Side A/);
    expect(plan?.caveats?.join(' ')).toMatch(/Length/);
    expect(plan?.caveats?.join(' ')).not.toMatch(/Side B/);
    // Both sides are independently computable by the deterministic engine.
    expectComputable('simple_pendulum', plan!.a);
    expectComputable('simple_pendulum', plan!.b);
  });

  it('repairs invalid B values, rejects identical sides and respects compare.enabled', () => {
    const plan = buildComparisonPlan(pendulum, {
      aParameters: { length: 3, gravity: 9.81 },
      bParameters: { length: 3, gravity: 1.62, damping: 99 },
      aLabel: 'Earth 3 m',
      bLabel: 'Moon 3 m',
    });
    expect(plan?.b.damping).toBe(pendulum.defaultParams.damping);
    expect(plan?.caveats?.join(' ')).toMatch(/Side B/);
    expect(plan?.caveats?.join(' ')).not.toMatch(/Side A/);
    expect(plan?.aLabel).toBe('Earth 3 m');

    expect(buildComparisonPlan(pendulum, { aParameters: { gravity: 9.81 }, bParameters: { gravity: 9.81 } })).toBeNull();

    const noCompare = { ...pendulum, compare: { ...pendulum.compare, enabled: false } };
    expect(buildComparisonPlan(noCompare, { aParameters: { gravity: 9.81 }, bParameters: { gravity: 1.62 } })).toBeNull();

    const summary = summariseComparisonDifference(pendulum, plan!);
    expect(summary.join(' ')).toMatch(/Gravitational acceleration/);
  });

  it('default fallback produces two different computable sides for every comparable lab', () => {
    for (const sim of simulations) {
      const sides = defaultComparisonSides(sim);
      expect(sides).not.toBeNull();
      const plan = buildComparisonPlan(sim, { aParameters: sides!.a, bParameters: sides!.b });
      expect(plan, sim.id).not.toBeNull();
      expectComputable(sim.id, plan!.a);
      expectComputable(sim.id, plan!.b);
    }
  });
});

describe('demo planner routes comparison requests to Compare mode', () => {
  it('attaches a validated plan whose side A equals the laboratory configuration', () => {
    const earthMoon = generateDemoExperiment({ prompt: 'Simulate a pendulum on Earth and the Moon.' });
    expect(earthMoon.status).toBe('supported');
    expect(earthMoon.comparison).toBeDefined();
    expect(earthMoon.comparison?.aLabel).toBe('Moon');
    expect(earthMoon.comparison?.bLabel).toBe('Earth');
    expect(earthMoon.comparison?.a).toEqual(earthMoon.parameters);
    expect(earthMoon.comparison?.b.gravity).toBe(9.81);
    expect(earthMoon.caveats?.join(' ')).toMatch(/Compare/i);

    const waves = generateDemoExperiment({ prompt: 'Show constructive and destructive wave interference.' });
    expect(waves.comparison?.a.phaseDiff).toBe(0);
    expect(waves.comparison?.b.phaseDiff).toBe(180);

    const lengths = generateDemoExperiment({ prompt: 'Compare pendulums with lengths 1 m and 4 m.' });
    expect(lengths.parameters.length).toBe(1);
    expect(lengths.comparison?.a.length).toBe(1);
    expect(lengths.comparison?.b.length).toBe(4);

    const rates = generateDemoExperiment({ prompt: 'Compare learning rates 0.1 and 1.5 for gradient descent.' });
    expect(rates.parameters.learningRate).toBe(0.1);
    expect(rates.comparison?.a.learningRate).toBe(0.1);
    expect(rates.comparison?.b.learningRate).toBe(1.5);

    const different = generateDemoExperiment({ prompt: 'Demonstrate gradient descent with different learning rates.' });
    expect(different.comparison?.a.learningRate).toBe(0.3);
    expect(different.comparison?.b.learningRate).toBe(1.2);

    const orbits = generateDemoExperiment({ prompt: 'Compare circular and elliptical orbits.' });
    // The demo anchor is the elliptical preset, so side A is the ellipse and side B the circle.
    expect(orbits.parameters.initialVelocity).toBe(3.3);
    expect(orbits.comparison?.a.initialVelocity).toBe(3.3);
    expect(orbits.comparison?.b.initialVelocity).toBe(4.465);
    expect(orbits.comparison?.bLabel).toBe('Circular orbit');

    for (const config of [earthMoon, waves, lengths, rates, different, orbits]) {
      expectComputable(config.comparison!.simulationId, config.comparison!.a);
      expectComputable(config.comparison!.simulationId, config.comparison!.b);
    }
  });

  it('does not invent comparisons for single-experiment prompts', () => {
    for (const prompt of [
      'Explain how K-means clustering works.',
      'Show a shear matrix that preserves area.',
      'Pendulum of length 3.5 m on the Moon released from 40°.',
      'Explore f(x) = x^2 - 4x + 3 and its derivative.',
      'Show beats from two waves with different frequencies.',
    ]) {
      expect(generateDemoExperiment({ prompt }).comparison, prompt).toBeUndefined();
    }
    // Regression: "clustering" contains "ring" but must not select the rings dataset.
    expect(generateDemoExperiment({ prompt: 'Explain how K-means clustering works.' }).parameters.distribution).toBe('blobs');
  });
});
