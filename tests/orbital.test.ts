import { describe, expect, it } from 'vitest';
import {
  circularSpeed,
  escapeSpeed,
  G,
  M_EARTH,
  orbitalElements,
  simulateOrbit,
} from '../src/simulations/orbitalMechanics/engine';

const AU = 1e7;

describe('orbital mechanics engine', () => {
  it('computes circular and escape speeds from μ = GM', () => {
    const mu = G * M_EARTH;
    expect(circularSpeed(1, 2)).toBeCloseTo(Math.sqrt(mu / (2 * AU)), 8);
    expect(escapeSpeed(1, 2) / circularSpeed(1, 2)).toBeCloseTo(Math.SQRT2, 12);
    expect(circularSpeed(1, 2) / 1000).toBeCloseTo(4.4646, 3);
  });

  it('identifies an exact circular orbit with near-zero eccentricity and the right period', () => {
    const vc = circularSpeed(1, 2);
    const elements = orbitalElements(1, 2 * AU, vc);
    expect(elements.classification).toBe('circular');
    expect(elements.bound).toBe(true);
    expect(elements.eccentricity).toBeLessThan(1e-6);
    const expectedPeriod = 2 * Math.PI * Math.sqrt((2 * AU) ** 3 / (G * M_EARTH));
    expect(elements.period).toBeCloseTo(expectedPeriod, 4);
    expect(elements.specificEnergy).toBeCloseTo(-(G * M_EARTH) / (2 * 2 * AU), 6);

    const result = simulateOrbit({ centralMass: 1, initialDistance: 2, initialVelocity: vc / 1000 });
    expect(result.measurements.find((m) => m.label === 'Orbit class')?.value).toBe('Circular orbit');
    // The radius should remain within a small tolerance of 2 × 10^7 m over several orbits.
    for (const sample of result.samples) {
      expect(sample.r).toBeGreaterThan(2 * AU * 0.999);
      expect(sample.r).toBeLessThan(2 * AU * 1.001);
    }
    expect(result.energyDriftPct).toBeLessThan(0.01);
    expect(result.truncated).toBe(false);
  });

  it('produces a bound ellipse when launched below circular speed (launch point is apoapsis)', () => {
    const elements = orbitalElements(1, 2 * AU, 3300);
    expect(elements.classification).toBe('elliptical');
    expect(elements.bound).toBe(true);
    expect(elements.eccentricity).toBeGreaterThan(0.4);
    expect(elements.eccentricity).toBeLessThan(0.5);
    // v0 = 3.3 km/s is below circular speed at 2×10^7 m, so r0 is apoapsis; periapsis is smaller.
    expect(elements.apoapsis).toBeCloseTo(2 * AU, 2);
    expect(elements.periapsis!).toBeLessThan(elements.apoapsis!);
    expect(elements.v0).toBeLessThan(Math.sqrt(elements.mu / elements.r0));

    const result = simulateOrbit({ centralMass: 1, initialDistance: 2, initialVelocity: 3.3 });
    expect(result.measurements.find((m) => m.label === 'Orbit class')?.value).toBe('Elliptical orbit');
    expect(result.samples[1].r).toBeLessThan(2 * AU);
    expect(result.energyDriftPct).toBeLessThan(0.05);
    expect(result.summary).toMatch(/ellipse/i);
  });

  it('classifies speeds at or above escape speed as unbound', () => {
    const escape = escapeSpeed(1, 2) / 1000;
    const parabolic = orbitalElements(1, 2 * AU, escape * 1000);
    expect(parabolic.bound).toBe(false);
    expect(parabolic.classification).toBe('parabolic');
    expect(parabolic.period).toBeNull();
    expect(parabolic.apoapsis).toBeNull();

    const result = simulateOrbit({ centralMass: 1, initialDistance: 2, initialVelocity: 7 });
    expect(result.measurements.find((m) => m.label === 'Orbit class')?.value).toBe('Hyperbolic escape');
    expect(result.measurements.find((m) => m.label === 'Orbital period')?.value).toBe('Unbound');
    expect(result.elements.specificEnergy).toBeGreaterThan(0);
    expect(result.maxRadius).toBeGreaterThan(2 * AU);
    expect(result.samples.length).toBeGreaterThan(50);
    expect(result.truncated).toBe(true);
  });

  it('closes a higher-energy ellipse that takes longer than three circular periods', () => {
    const result = simulateOrbit({ centralMass: 1, initialDistance: 2, initialVelocity: 5.9 });
    // Tangential launch at periapsis: vis-viva and Kepler give the far point and period.
    expect(result.elements.period).toBeCloseTo(220673.429219, 4);
    expect(result.duration).toBeGreaterThanOrEqual(result.elements.period!);
    expect(result.maxRadius / 1e7).toBeCloseTo(13.78544399, 2);
    expect(result.truncated).toBe(false);
  });

  it('resolves the close approach at the most eccentric UI-supported point-mass launch', () => {
    const result = simulateOrbit({ centralMass: 5, initialDistance: 0.8, initialVelocity: 1 });
    const minRadius = result.samples.reduce((min, s) => Math.min(min, s.r), Infinity);
    expect(minRadius / 16088.38376445).toBeCloseTo(1, 3);
    expect(result.duration).toBeGreaterThanOrEqual(result.elements.period!);
    expect(result.truncated).toBe(false);
    const expectedH = 8e9;
    const maxAngularMomentumError = result.samples.reduce((peak, s) => Math.max(peak, Math.abs((s.y * s.vx - s.x * s.vy) / expectedH - 1)), 0);
    expect(maxAngularMomentumError).toBeLessThan(1e-10);
    const peakEnergyErrorPct = result.samples.reduce((peak, s) => Math.max(peak, Math.abs(s.specificEnergy - result.elements.specificEnergy)), 0) / (result.elements.mu / result.elements.r0) * 100;
    expect(peakEnergyErrorPct).toBeLessThan(0.1);
    expect(result.energyDriftPct).toBeCloseTo(peakEnergyErrorPct, 9);
  });

  it('reports zero energy at the escape threshold rather than positive energy', () => {
    const result = simulateOrbit({ centralMass: 1, initialDistance: 2, initialVelocity: escapeSpeed(1, 2) / 1000 });
    expect(result.elements.classification).toBe('parabolic');
    expect(result.elements.periapsis).toBe(2e7);
    expect(result.summary).toMatch(/energy is zero/i);
    expect(result.summary).not.toMatch(/energy is positive/i);
  });

  it('distinguishes near-escape bound and hyperbolic launches from exact parabolic escape', () => {
    const escape = escapeSpeed(1, 2);
    expect(orbitalElements(1, 2 * AU, escape * (1 - 1e-13)).classification).toBe('elliptical');
    expect(orbitalElements(1, 2 * AU, escape * (1 + 1e-13)).classification).toBe('hyperbolic');
  });

  it('reports the display cutoff without making a bound near-escape ellipse unbound', () => {
    const result = simulateOrbit({ centralMass: 1, initialDistance: 2, initialVelocity: 6.31 });
    expect(result.elements.bound).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.maxRadius / result.elements.r0).toBeCloseTo(10, 8);
    expect(result.summary).toMatch(/remains bound/i);
  });

  it('keeps the integrator stable and the measurements finite', () => {
    const result = simulateOrbit({ centralMass: 1, initialDistance: 2, initialVelocity: 4.465 });
    expect(result.samples.length).toBeGreaterThan(1000);
    expect(result.duration).toBeGreaterThan(0);
    expect(result.graphs).toHaveLength(2);
    expect(result.graphs[0].series[0].data.length).toBeGreaterThan(100);
    for (const sample of result.samples) {
      expect(Number.isFinite(sample.x)).toBe(true);
      expect(Number.isFinite(sample.speed)).toBe(true);
      expect(sample.r).toBeGreaterThan(0);
    }
    expect(result.energyDriftPct).toBeLessThan(0.05);
    expect(() => simulateOrbit({ centralMass: 0, initialDistance: 2, initialVelocity: 4 })).toThrow();
    expect(() => simulateOrbit({ centralMass: 1, initialDistance: -1, initialVelocity: 4 })).toThrow();
    expect(() => simulateOrbit({ centralMass: 1, initialDistance: 2, initialVelocity: Number.NaN })).toThrow();
  });
});
