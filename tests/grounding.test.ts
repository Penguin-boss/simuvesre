import { describe, expect, it } from 'vitest';
import { getSimulation } from '../src/simulations/registry';
import { buildSimulationDigest, describeDigestForPrompt, hasUnsupportedNumbers } from '../src/lib/grounding';

const pendulum = getSimulation('simple_pendulum')!;

describe('deterministic Copilot context digest', () => {
  it('computes baseline deltas from real engine runs, not from a language model', () => {
    const params = { ...pendulum.defaultParams, gravity: 1.62 };
    const result = pendulum.compute(params);
    const digest = buildSimulationDigest(pendulum, params, result);

    expect(digest.parameterChanges).toEqual([
      expect.objectContaining({ key: 'gravity', before: expect.stringContaining('9.81'), after: expect.stringContaining('1.62') }),
    ]);
    const period = digest.measurementDeltas.find((delta) => delta.label === 'Measured period');
    expect(period?.changed).toBe(true);
    expect(period?.direction).toBe('increase');
    expect(period?.current).toBe(result.measurements[0].value);
    expect(period?.baseline).toBe('2.849');
    expect(period?.unit).toBe('s');
    expect(period?.percentChange).toBeGreaterThan(100);

    // Each value retains its quantity, unit and run scope.
    for (const measurement of result.measurements) {
      expect(digest.currentEvidence).toContainEqual(expect.objectContaining({ label: measurement.label, value: measurement.value, unit: measurement.unit }));
    }
    expect(digest.currentEvidence).toContainEqual(expect.objectContaining({ label: 'Gravitational acceleration', value: '1.62', kind: 'setting' }));
    expect(digest.baselineEvidence).toContainEqual(expect.objectContaining({ label: 'Gravitational acceleration', value: '9.81', kind: 'setting' }));
    expect(digest.baselineSummary).toMatch(/Earth/);
    expect(JSON.stringify(describeDigestForPrompt(digest))).toContain('parameterChanges');
  });

  it('supports a custom baseline (the locked prediction parameters) and reports unchanged runs', () => {
    const baseline = { ...pendulum.defaultParams, length: 1 };
    const params = { ...pendulum.defaultParams, length: 4 };
    const digest = buildSimulationDigest(pendulum, params, pendulum.compute(params), { baseline });
    const delta = digest.measurementDeltas.find((d) => d.label === 'Measured period');
    expect(delta?.direction).toBe('increase');
    expect(delta?.baseline).toBe(pendulum.compute(baseline).measurements[0].value);
    expect(Number(delta?.baseline)).toBeLessThan(Number(delta?.current));

    const same = buildSimulationDigest(pendulum, pendulum.defaultParams, pendulum.compute(pendulum.defaultParams));
    expect(same.parameterChanges).toEqual([]);
    expect(same.measurementDeltas.every((d) => d.changed === false)).toBe(true);
  });
});

describe('numeric claim audit', () => {
  const params = { ...pendulum.defaultParams, gravity: 1.62, initialAngle: 75, damping: 0.2 };
  const result = pendulum.compute(params);
  const digest = buildSimulationDigest(pendulum, params, result);
  const unsupported = (text: string) => hasUnsupportedNumbers(text, digest.currentEvidence, {
    baseline: digest.baselineEvidence, formulas: pendulum.learning.formulas.map((f) => f.latex),
  });
  const reading = (label: string) => result.measurements.find((entry) => entry.label === label)!.value;

  it('accepts named measurements, conversions, and explicitly identified baseline values', () => {
    expect(unsupported(`The measured period is ${reading('Measured period')} seconds. Gravity is 1.62 m/s².`)).toBe(false);
    expect(unsupported(`The measured period is ${Number(reading('Measured period')) * 1000} ms.`)).toBe(false);
    expect(unsupported('The baseline measured period is 2.849 s.')).toBe(false);
    expect(unsupported(`The amplitude correction is ${reading('Amplitude correction')}%.`)).toBe(false);
  });

  it('blocks numeric coincidences across quantities, units, signs and runs', () => {
    expect(unsupported('The measured period is 1.62 s.')).toBe(true);
    expect(unsupported('The measured period is 2.849 s.')).toBe(true);
    expect(unsupported(`The measured period is ${reading('Undamped nonlinear period')} s.`)).toBe(true);
    expect(unsupported(`The energy retained is ${reading('Amplitude correction')}%.`)).toBe(true);
    expect(unsupported(`The amplitude correction is −${reading('Amplitude correction').replace('+', '')}%.`)).toBe(true);
    expect(unsupported(`The measured period is ${reading('Measured period')} J.`)).toBe(true);
  });

  it('blocks unsupported ratios, graph coordinates, and LaTeX or scientific-notation results', () => {
    expect(unsupported('The ratio is about 2.46.')).toBe(true);
    expect(unsupported('The graph peaks at 13.4 s.')).toBe(true);
    expect(unsupported(`The graph peaks at ${reading('Measured period')} s.`)).toBe(true);
    expect(unsupported(`If you increase the length, the measured period will be ${reading('Measured period')} s.`)).toBe(true);
    expect(unsupported('The measured period is $1.62\\times 10^{2}\\;\\mathrm{s}$.')).toBe(true);
    expect(unsupported('The measured period is 1.62e-4 s.')).toBe(true);
    expect(unsupported(`1. Formula: $${pendulum.learning.formulas[0].latex}$.`)).toBe(false);
    expect(unsupported('The angle trace has decaying amplitude.')).toBe(false);
  });
});
