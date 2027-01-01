import { describe, expect, it } from 'vitest';
import { computePendulum, pendulumMeta } from '../src/simulations/simplePendulum/meta';
import {
  ellipticPeriod,
  simulatePendulum,
  smallAnglePeriod,
} from '../src/simulations/simplePendulum/engine';

describe('simple pendulum engine', () => {
  it('computes the small-angle period for a 1 m pendulum on Earth', () => {
    expect(smallAnglePeriod(1, 9.81)).toBeCloseTo(2.0060667, 5);
  });

  it('computes the Moon period for a 2 m pendulum', () => {
    const t0 = smallAnglePeriod(2, 1.62);
    const exact = ellipticPeriod(2, 1.62, (10 * Math.PI) / 180);
    expect(t0).toBeCloseTo(6.9813, 3);
    // For 10 degrees the nonlinear correction is about 0.19%.
    expect(exact / t0).toBeCloseTo(1.0019, 3);
    expect(exact).toBeCloseTo(6.9946, 2);
  });

  it('increases the period with amplitude and stays above the small-angle limit', () => {
    const small = ellipticPeriod(1, 9.81, (2 * Math.PI) / 180);
    const medium = ellipticPeriod(1, 9.81, (30 * Math.PI) / 180);
    const large = ellipticPeriod(1, 9.81, (80 * Math.PI) / 180);
    expect(small).toBeGreaterThanOrEqual(smallAnglePeriod(1, 9.81));
    expect(medium).toBeGreaterThan(small);
    expect(large).toBeGreaterThan(medium);
    // 80 degrees has a known nonlinear period lengthening of about 13.7%.
    expect(large / smallAnglePeriod(1, 9.81)).toBeGreaterThan(1.13);
    expect(large / smallAnglePeriod(1, 9.81)).toBeLessThan(1.15);
  });

  it('conserves energy and matches the elliptic period for an undamped run', () => {
    const result = simulatePendulum({
      length: 1,
      gravity: 9.81,
      initialAngle: 20,
      mass: 1,
      damping: 0,
    });
    expect(result.samples[0].thetaDeg).toBeCloseTo(20, 8);
    expect(result.samples[0].omega).toBeCloseTo(0, 8);
    expect(result.initialEnergy).toBeGreaterThan(0.58);
    expect(result.initialEnergy).toBeLessThan(0.60);
    expect(result.maxSpeed).toBeCloseTo(Math.sqrt(2 * 9.81 * 1 * (1 - Math.cos((20 * Math.PI) / 180))), 4);
    expect(result.periodMeasured).toBeCloseTo(ellipticPeriod(1, 9.81, (20 * Math.PI) / 180), 3);
    expect(result.energyRetainedPct).toBeCloseTo(100, 1);
    expect(result.nonlinearCorrectionPct).toBeGreaterThan(0.5);
    expect(result.method).toMatch(/Runge-Kutta|RK4/i);
    for (const s of result.samples) {
      expect(Number.isFinite(s.theta)).toBe(true);
      expect(Number.isFinite(s.omega)).toBe(true);
      expect(s.total).toBeLessThan(result.initialEnergy * 1.002);
    }
  });

  it('dissipates energy when damping is present and measures the changing period', () => {
    const undamped = simulatePendulum({ length: 1, gravity: 9.81, initialAngle: 30, mass: 2, damping: 0 });
    const damped = simulatePendulum({ length: 1, gravity: 9.81, initialAngle: 30, mass: 2, damping: 0.15 });
    expect(damped.energyRetainedPct).toBeLessThan(90);
    expect(damped.maxSpeed).toBeCloseTo(damped.params.length * Math.max(...damped.samples.map((s) => Math.abs(s.omega))), 10);
    expect(damped.maxSpeed).toBeLessThan(undamped.maxSpeed);
    // With large amplitude and damping, the swing shrinks quickly, so the
    // measured period falls between the small-angle limit and the undamped
    // finite-amplitude period.
    expect(damped.periodMeasured!).toBeLessThan(damped.periodExact);
    expect(damped.periodMeasured!).toBeGreaterThan(damped.periodSmall);
    expect(damped.samples.at(-1)!.total).toBeLessThan(undamped.samples.at(-1)!.total);
    // In the small-angle regime, viscous damping lengthens the period slightly.
    const smallUndamped = simulatePendulum({ length: 1, gravity: 9.81, initialAngle: 2, mass: 2, damping: 0 });
    const smallDamped = simulatePendulum({ length: 1, gravity: 9.81, initialAngle: 2, mass: 2, damping: 0.15 });
    expect(smallDamped.periodMeasured!).toBeGreaterThan(smallUndamped.periodExact);
  });

  it('scales the period as sqrt(L/g) and returns an evenly sampled graph', () => {
    const earth = simulatePendulum({ length: 1.5, gravity: 9.81, initialAngle: 15, mass: 1, damping: 0 });
    const moon = simulatePendulum({ length: 1.5, gravity: 1.62, initialAngle: 15, mass: 1, damping: 0 });
    expect(moon.periodMeasured! / earth.periodMeasured!).toBeCloseTo(Math.sqrt(9.81 / 1.62), 2);
    const xs = earth.graphSamples.map((s) => s.t);
    expect(xs[0]).toBe(0);
    expect(xs.at(-1)).toBeCloseTo(earth.duration, 6);
    expect(xs.length).toBeGreaterThan(100);
    expect(xs[xs.length >> 1]).toBeGreaterThan(xs[0]);
  });

  it('does not substitute the undamped formula for a period when the run never completes a swing', () => {
    const params = { length: 5, gravity: 0.5, initialAngle: 15, mass: 1, damping: 0.8 };
    const result = simulatePendulum(params);
    expect(result.samples.every((s) => s.theta > 0)).toBe(true);
    expect(result.periodMeasured).toBeNull();
    expect(result.frequency).toBeNull();
    expect(computePendulum(params).measurements.find((m) => m.label === 'Measured period')?.value).toBe('Not applicable');
    expect(computePendulum(params).summary).toMatch(/without oscillating/i);
  });

  it('does not report an analytic period as measured in an undamped quarter-cycle run', () => {
    const result = simulatePendulum({ length: 2, gravity: 7, initialAngle: 75, mass: 1, damping: 0 }, { cycles: 0.25 });
    expect(result.periodExact).toBeGreaterThan(result.periodSmall);
    expect(result.periodMeasured).toBeNull();
  });

  it('shows a distinct numerical period and undamped nonlinear reference', () => {
    const result = computePendulum({ ...pendulumMeta.defaultParams, initialAngle: 120 });
    expect(result.measurements.find((m) => m.label === 'Measured period')?.value).toBe('3.895');
    expect(result.measurements.find((m) => m.label === 'Undamped nonlinear period')?.value).toBe('3.895');
  });

  it('rejects non-finite or non-physical inputs', () => {
    expect(() =>
      simulatePendulum({ length: -1, gravity: 9.81, initialAngle: 20, mass: 1, damping: 0 }),
    ).toThrow();
    expect(() =>
      simulatePendulum({ length: 1, gravity: Number.NaN, initialAngle: 20, mass: 1, damping: 0 }),
    ).toThrow();
  });

  it('rejects invalid time steps instead of returning an unintegrated trajectory', () => {
    const params = { length: 1, gravity: 9.81, initialAngle: 20, mass: 1, damping: 0 };
    expect(() => simulatePendulum(params, { dt: -1 })).toThrow(RangeError);
    expect(() => simulatePendulum(params, { dt: Number.NaN })).toThrow(RangeError);
    expect(() => simulatePendulum(params, { cycles: -2 })).toThrow(RangeError);
  });
});
