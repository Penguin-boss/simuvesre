import { describe, expect, it } from 'vitest';
import {
  interferenceState,
  resultantAmplitude,
  sampleWaves,
  simulateWaves,
  wavelength,
} from '../src/simulations/waveInterference/engine';

const base = {
  amplitude1: 2,
  amplitude2: 2,
  frequency1: 0.8,
  frequency2: 0.8,
  waveSpeed: 2,
  phaseDiff: 0,
};

describe('wave interference engine', () => {
  it('keeps wavelength, frequency and speed consistent', () => {
    const r = simulateWaves(base);
    expect(wavelength(2, 0.8)).toBeCloseTo(2.5, 10);
    expect(r.lambda1).toBeCloseTo(2.5, 10);
    expect(r.lambda2).toBeCloseTo(2.5, 10);
    expect(r.period1).toBeCloseTo(1 / 0.8, 10);
    expect(r.lambda1 * r.params.frequency1).toBeCloseTo(r.params.waveSpeed, 10);
  });

  it('computes resultant amplitudes for constructive, destructive and quadrature phases', () => {
    expect(resultantAmplitude(2, 2, 0)).toBeCloseTo(4, 10);
    expect(resultantAmplitude(2, 2, Math.PI)).toBeCloseTo(0, 10);
    expect(resultantAmplitude(3, 4, Math.PI / 2)).toBeCloseTo(5, 10);
    expect(resultantAmplitude(4, 2, Math.PI)).toBeCloseTo(2, 10);
  });

  it('classifies interference states from phase and frequencies', () => {
    expect(interferenceState(base).kind).toBe('constructive');
    expect(interferenceState({ ...base, phaseDiff: 180 }).kind).toBe('destructive');
    expect(interferenceState({ ...base, phaseDiff: 90 }).kind).toBe('partial');
    const beats = interferenceState({ ...base, frequency2: 0.6 });
    expect(beats.kind).toBe('beats');
    expect(beats.beatFrequency).toBeCloseTo(0.2, 10);
  });

  it('does not claim complete cancellation or reinforcement at nearby phases', () => {
    const almostOpposed = simulateWaves({ ...base, phaseDiff: 175 });
    expect(almostOpposed.resultantAmplitude).toBeCloseTo(0.1744775495, 9);
    expect(almostOpposed.summary).not.toMatch(/complete cancellation|180° out of phase/);
    expect(almostOpposed.classification.detail).not.toMatch(/cancel completely/);
    expect(simulateWaves({ ...base, phaseDiff: 5 }).summary).not.toMatch(/are in phase/);
    expect(interferenceState({ ...base, phaseDiff: 360 }).kind).toBe('constructive');
  });

  it('spans a full beat in playback and repeats the local envelope after one beat', () => {
    const params = { ...base, frequency1: 1, frequency2: 0.8 };
    const result = simulateWaves(params);
    expect(result.duration).toBeGreaterThanOrEqual(1 / result.beatFrequency);
    for (const [time, expected] of [[0, 4], [2.5, 0], [5, 4]]) {
      expect(sampleWaves(params, time).points[0].sum).toBeCloseTo(expected, 10);
    }
  });

  it('preserves a tiny frequency difference from custom input as a nonzero beat', () => {
    const r = simulateWaves({ ...base, frequency2: base.frequency1 + 5e-10 });
    expect(r.classification.kind).toBe('beats');
    expect(r.resultantAmplitude).toBeNull();
    expect(r.beatFrequency).toBeGreaterThan(0);
    expect(Number(r.measurements.find((m) => m.label === 'Beat frequency')?.value)).toBeGreaterThan(0);
  });

  it('uses the same spatial waveform for the t = 0 graph and the animation model', () => {
    const p = { ...base, amplitude1: 1.1, amplitude2: 4.3, frequency1: 3, frequency2: 0.2, waveSpeed: 0.5, phaseDiff: 120 };
    const result = simulateWaves(p);
    const series = result.graphs[0].series;
    const snapshot = sampleWaves(p, 0, series[0].data.length).points;
    const moving = sampleWaves(p, 0.137, series[0].data.length).points;
    for (let i = 0; i < snapshot.length; i += 1) {
      expect(series.map((s) => s.data[i])).toEqual([snapshot[i].y1, snapshot[i].y2, snapshot[i].sum].map((y) => ({ x: snapshot[i].x, y })));
      const { x } = moving[i];
      const retardedTime = x / p.waveSpeed - 0.137;
      expect(moving[i].sum).toBeCloseTo(
        p.amplitude1 * Math.cos(2 * Math.PI * p.frequency1 * retardedTime) +
        p.amplitude2 * Math.cos(2 * Math.PI * p.frequency2 * retardedTime + 2 * Math.PI / 3),
        10,
      );
    }
  });

  it('superposes two travelling waves sample by sample', () => {
    const params = { ...base, amplitude1: 3, amplitude2: 4, frequency1: 1, frequency2: 1, waveSpeed: 2, phaseDiff: 90 };
    const atOrigin = sampleWaves(params, 0);
    expect(atOrigin.points[0].x).toBe(0);
    expect(atOrigin.points[0].y1).toBeCloseTo(3, 10);
    expect(atOrigin.points[0].y2).toBeCloseTo(0, 10);
    expect(atOrigin.points[0].sum).toBeCloseTo(3, 10);

    const later = sampleWaves(params, 0.125);
    // y1 = 3 cos(πx − 2πt), y2 = 4 cos(πx − 2πt + π/2)
    for (const pt of later.points.slice(0, 20)) {
      const expected1 = 3 * Math.cos(Math.PI * pt.x - 2 * Math.PI * 0.125);
      const expected2 = 4 * Math.cos(Math.PI * pt.x - 2 * Math.PI * 0.125 + Math.PI / 2);
      expect(pt.y1).toBeCloseTo(expected1, 10);
      expect(pt.y2).toBeCloseTo(expected2, 10);
      expect(pt.sum).toBeCloseTo(expected1 + expected2, 10);
    }
  });

  it('reports beating and no fixed resultant amplitude when frequencies differ', () => {
    const r = simulateWaves({ ...base, frequency1: 1, frequency2: 0.8, waveSpeed: 2 });
    expect(r.classification.kind).toBe('beats');
    expect(r.resultantAmplitude).toBeNull();
    expect(r.beatFrequency).toBeCloseTo(0.2, 10);
    // Wavelengths are distinct in the same medium: λ = v / f.
    expect(r.lambda1).toBeCloseTo(2, 10);
    expect(r.lambda2).toBeCloseTo(2.5, 10);
    expect(r.graphs[0].series[0].data.length).toBeGreaterThan(40);
  });

  it('describes destructive interference when amplitudes are unequal', () => {
    const r = simulateWaves({ ...base, amplitude1: 4, amplitude2: 2, phaseDiff: 180 });
    expect(r.classification.kind).toBe('destructive');
    expect(r.resultantAmplitude).toBeCloseTo(2, 10);
    expect(r.classification.label).toMatch(/partial cancellation/i);
    expect(r.summary).toMatch(/2\.00/);
  });

  it('produces a spatial domain with finite values and rejects invalid inputs', () => {
    const r = simulateWaves(base);
    expect(r.domainLength).toBeGreaterThan(2.5);
    expect(r.domainLength).toBeLessThanOrEqual(12);
    for (const pt of r.spatialSamples) {
      expect(Number.isFinite(pt.sum)).toBe(true);
    }
    expect(() => simulateWaves({ ...base, waveSpeed: 0 })).toThrow();
    expect(() => simulateWaves({ ...base, frequency1: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => simulateWaves({ ...base, amplitude1: -1 })).toThrow();
  });
});
