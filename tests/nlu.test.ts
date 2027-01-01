import { describe, expect, it } from 'vitest';
import {
  approximatelyEqual,
  canonicalValue,
  convertUnit,
  dimensionOf,
  normalizeUnit,
  parseMeasurementValue,
  parseQuantities,
} from '../src/lib/quantity';
import { describeInterpretation, detectOutOfScope, interpretPrompt, isComparisonRequest } from '../src/lib/nlu';
import { getSimulation } from '../src/simulations/registry';

describe('unit-aware quantity parsing', () => {
  it('expands scientific notation, comma groups and trailing units', () => {
    const sci = parseQuantities('Orbit at 2 × 10^7 m from a 1 M⊕ body');
    expect(sci[0]).toMatchObject({ value: 2e7, unit: 'm', dimension: 'length' });
    expect(sci[0].canonical).toBe(2e7);

    const grouped = parseQuantities('a radius of 20,000 km');
    expect(grouped[0].value).toBe(20000);
    expect(grouped[0].unit).toBe('km');
    expect(grouped[0].canonical).toBe(2e7);

    const decimals = parseQuantities('length 3.5 m, released from 40 degrees at 4.465 km/s');
    expect(decimals.map((q) => [q.value, q.unit])).toEqual([[3.5, 'm'], [40, '°'], [4.465, 'km/s']]);
    expect(decimals[2].canonical).toBe(4465);
  });

  it('recognises accelerations, frequencies, rates and unitless numbers without gluing words', () => {
    const quantities = parseQuantities('g = 9.81 m/s², f = 1.0 Hz, damping 0.2 s⁻¹ and k = 5');
    expect(quantities.map((q) => [q.value, q.unit, q.dimension])).toEqual([
      [9.81, 'm/s2', 'acceleration'],
      [1, 'hz', 'frequency'],
      [0.2, 's-1', 'rate'],
      [5, '', undefined],
    ]);
    // "m" from "mass" must never be captured as a unit.
    expect(parseQuantities('2 mass and 3 metres')[0].unit).toBe('');
    expect(parseQuantities('2 mass and 3 metres')[1]).toMatchObject({ value: 3, unit: 'm' });
    expect(parseQuantities('x^2 - 4x + 3')[0].value).toBe(2);
  });

  it('converts between compatible units and rejects incompatible ones', () => {
    expect(convertUnit(250, 'cm', 'm')).toBe(2.5);
    expect(convertUnit(4.465, 'km/s', 'm/s')).toBeCloseTo(4465, 6);
    expect(convertUnit(180, '°', 'rad')).toBeCloseTo(Math.PI, 6);
    expect(convertUnit(2, 'm', 's')).toBeUndefined();
    expect(normalizeUnit('m/s²')).toBe('m/s2');
    expect(dimensionOf('degrees')).toBe('angle');
  });

  it('reads engine-formatted measurement strings safely', () => {
    expect(parseMeasurementValue('2.849 s')).toBe(2.849);
    expect(parseMeasurementValue('-9.962 MJ/kg')).toBe(-9.962);
    expect(parseMeasurementValue('−9.962')).toBe(-9.962);
    expect(parseMeasurementValue('<0.001')).toBe(0.001);
    expect(parseMeasurementValue('Varies')).toBeNull();
    expect(parseMeasurementValue('Yes')).toBeNull();
    expect(approximatelyEqual(2.85, 2.849)).toBe(true);
    expect(approximatelyEqual(2.85, 9.99)).toBe(false);
    const q = parseQuantities('2 kg')[0];
    expect(canonicalValue(q)).toBe(2);
  });
});

describe('natural-language interpretation', () => {
  it('matches confident, unambiguous scientific requests', () => {
    const pendulum = interpretPrompt('Simulate a pendulum on Earth and the Moon.');
    expect(pendulum.kind).toBe('match');
    expect(pendulum.top?.simulationId).toBe('simple_pendulum');
    expect(pendulum.confidence).toBe('high');
    expect(pendulum.isComparisonRequest).toBe(false);

    const kmeans = interpretPrompt('Explain how K-means clustering works.');
    expect(kmeans.kind).toBe('match');
    expect(kmeans.top?.simulationId).toBe('kmeans_clustering');

    for (const [prompt, id] of [
      ['Show constructive and destructive wave interference.', 'wave_interference'],
      ['Visualise how a matrix rotates a two-dimensional object.', 'matrix_transformations'],
      ['Demonstrate gradient descent with different learning rates.', 'gradient_descent'],
      ['Explore f(x) = x^2 - 4x + 3 and its derivative.', 'function_explorer'],
      ['Compare circular and elliptical orbits.', 'orbital_mechanics'],
      ['Compare pendulums with lengths 1 m and 4 m.', 'simple_pendulum'],
    ] as const) {
      expect(interpretPrompt(prompt).kind, prompt).toBe('match');
      expect(interpretPrompt(prompt).top?.simulationId, prompt).toBe(id);
    }
  });

  it('detects multi-concept requests and vague requests as ambiguities with real candidates', () => {
    const multi = interpretPrompt('Simulate a pendulum and also show wave interference.');
    expect(multi.kind).toBe('ambiguous');
    expect(multi.ambiguity?.reason).toBe('multiple_concepts');
    expect(multi.ambiguity?.options.map((o) => o.simulationId)).toEqual(expect.arrayContaining(['wave_interference', 'simple_pendulum']));

    const vague = interpretPrompt('Show me a physics experiment.');
    expect(vague.kind).toBe('ambiguous');
    expect(vague.ambiguity?.reason).toBe('vague');
    expect(vague.ambiguity?.options.length).toBeGreaterThanOrEqual(3);
    for (const option of vague.ambiguity?.options ?? []) {
      expect(getSimulation(option.simulationId)).toBeDefined();
    }
    // Subject guidance steers the offered candidates.
    const chem = interpretPrompt('Show me something interesting.', { subject: 'chemistry' });
    expect(chem.kind).toBe('ambiguous');
    for (const option of chem.ambiguity?.options ?? []) {
      expect(getSimulation(option.simulationId)).toBeDefined();
    }
  });

  it('flags out-of-scope concepts before any keyword matching', () => {
    for (const [prompt, concept] of [
      ['Simulate projectile motion with air resistance.', 'projectile motion'],
      ['Show a standing wave in a vibrating string.', 'standing waves'],
      ['Simulate an acid-base titration.', 'chemistry'],
      ['Show a sorting algorithm.', 'computer science algorithms'],
      ['Simulate a double pendulum.', 'double pendulum'],
      ['Show a lens and refraction.', 'optics'],
      ['Simulate a circuit with a resistor.', 'electricity and magnetism'],
    ] as const) {
      const result = interpretPrompt(prompt);
      expect(result.kind, prompt).toBe('unsupported');
      expect(result.outOfScope?.concept, prompt).toBe(concept);
      expect(result.outOfScope?.suggestions.length, prompt).toBeGreaterThan(0);
    }
    expect(detectOutOfScope('A pendulum of length 2 m')).toBeUndefined();
    expect(detectOutOfScope('Gradient descent on a quadratic bowl')).toBeUndefined();
  });

  it('distinguishes comparison requests from single experiments', () => {
    for (const prompt of [
      'Compare a pendulum on Earth and the Moon.',
      'Compare pendulums with lengths 1 m and 4 m.',
      'Compare k = 2 and k = 5.',
      'Compare learning rates 0.1 and 1.5 for gradient descent.',
      'Demonstrate gradient descent with different learning rates.',
      'Compare two oscillating systems.',
      'Compare reflections across the x-axis and y-axis.',
    ]) {
      expect(isComparisonRequest(prompt), prompt).toBe(true);
    }
    for (const prompt of [
      'Explain how K-means clustering works.',
      'Show beats from two waves with different frequencies.',
      'Pendulum of length 3.5 m on the Moon released from 40°.',
      'Explore f(x) = x^2 - 4x + 3 and its derivative.',
      'Show a shear matrix that preserves area.',
    ]) {
      expect(isComparisonRequest(prompt), prompt).toBe(false);
    }
  });

  it('produces planner hints that expose scores, comparison intent and ambiguity', () => {
    const hints = describeInterpretation(interpretPrompt('Compare a pendulum on Earth and the Moon.'));
    expect(hints).toContain('Comparison request detected: yes');
    expect(hints).toContain('simple_pendulum=6');

    const ambiguous = describeInterpretation(interpretPrompt('Show me a physics experiment.'));
    expect(ambiguous).toContain('Ambiguity detected');
    expect(ambiguous).toContain('needs_clarification');

    const outOfScope = describeInterpretation(interpretPrompt('Simulate projectile motion.'));
    expect(outOfScope).toContain('Out-of-scope concept detected: projectile motion');
  });
});
