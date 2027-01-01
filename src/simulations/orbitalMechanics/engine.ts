export const G = 6.6743e-11;
export const M_EARTH = 5.9722e24;
export const R_EARTH = 6.371e6;
/** UI distance unit: 10^7 m. */
export const DISTANCE_UNIT = 1e7;

export interface OrbitalParams {
  /** Central mass in Earth masses. */
  centralMass: number;
  /** Initial orbital distance in units of 10^7 m. */
  initialDistance: number;
  /** Initial tangential speed in km/s. */
  initialVelocity: number;
}

export interface OrbitalElements {
  mu: number;
  r0: number;
  v0: number;
  specificEnergy: number;
  angularMomentum: number;
  semiMajorAxis: number | null;
  eccentricity: number;
  periapsis: number | null;
  apoapsis: number | null;
  period: number | null;
  bound: boolean;
  classification: 'circular' | 'elliptical' | 'parabolic' | 'hyperbolic';
  label: string;
}

export interface OrbitSample {
  t: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  speed: number;
  specificEnergy: number;
}

export interface OrbitalData {
  params: OrbitalParams;
  elements: OrbitalElements;
  samples: OrbitSample[];
  graphSamples: OrbitSample[];
  duration: number;
  bodyRadiusM: number;
  maxRadius: number;
  energyDriftPct: number;
  truncated: boolean;
}

export interface OrbitalResult extends OrbitalData {
  measurements: import('../types').Measurement[];
  graphs: import('../types').GraphSpec[];
  summary: string;
  valid: boolean;
}

export function circularSpeed(centralMassEarth: number, distanceUnits: number): number {
  const mu = G * M_EARTH * centralMassEarth;
  const r = distanceUnits * DISTANCE_UNIT;
  return Math.sqrt(mu / r);
}

export function escapeSpeed(centralMassEarth: number, distanceUnits: number): number {
  return Math.sqrt(2) * circularSpeed(centralMassEarth, distanceUnits);
}

export function orbitalElements(centralMassEarth: number, r0: number, v0: number): OrbitalElements {
  if (![centralMassEarth, r0, v0].every(Number.isFinite)) {
    throw new RangeError('Orbital parameters must be finite.');
  }
  if (centralMassEarth <= 0) throw new RangeError('Central mass must be positive.');
  if (r0 <= 0) throw new RangeError('Orbital distance must be positive.');
  if (v0 < 0) throw new RangeError('Launch speed cannot be negative.');
  const mu = G * M_EARTH * centralMassEarth;
  const potentialScale = mu / r0;
  const speedRatioSquared = (v0 / Math.sqrt(potentialScale)) ** 2;
  // Treat only floating-point roundoff at v_escape as zero, not nearby bound launches.
  const parabolic = Math.abs(speedRatioSquared - 2) <= 8 * Number.EPSILON;
  const specificEnergy = parabolic ? 0 : (v0 * v0) / 2 - potentialScale;
  const angularMomentum = r0 * v0;
  const bound = specificEnergy < 0;
  // For a tangential launch the eccentricity vector is radial, giving e = |r₀v₀²/μ − 1|.
  const eccentricity = parabolic ? 1 : Math.abs(speedRatioSquared - 1);
  const semiMajorAxis = bound ? -mu / (2 * specificEnergy) : null;
  const period = semiMajorAxis === null ? null : 2 * Math.PI * Math.sqrt((semiMajorAxis ** 3) / mu);
  const periapsis = speedRatioSquared >= 1 ? r0 : (r0 * speedRatioSquared) / (1 + eccentricity);
  const apoapsis = semiMajorAxis === null ? null : speedRatioSquared <= 1 ? r0 : semiMajorAxis * (1 + eccentricity);
  let classification: OrbitalElements['classification'];
  let label: string;
  if (!bound) {
    classification = parabolic ? 'parabolic' : 'hyperbolic';
    label = classification === 'parabolic' ? 'Parabolic escape' : 'Hyperbolic escape';
  } else if (eccentricity < 0.004) {
    classification = 'circular';
    label = 'Circular orbit';
  } else {
    classification = 'elliptical';
    label = 'Elliptical orbit';
  }
  return {
    mu,
    r0,
    v0,
    specificEnergy,
    angularMomentum,
    semiMajorAxis,
    eccentricity,
    periapsis,
    apoapsis,
    period,
    bound,
    classification,
    label,
  };
}

function measurement(
  label: string,
  value: string,
  unit?: string,
  hint?: string,
  tone?: import('../types').Measurement['tone'],
): import('../types').Measurement {
  return { label, value, unit, hint, tone };
}

function formatPeriod(period: number): { value: string; unit: string } {
  if (period >= 86400) return { value: (period / 86400).toFixed(2), unit: 'days' };
  if (period >= 3600) return { value: (period / 3600).toFixed(2), unit: 'h' };
  return { value: period.toFixed(1), unit: 's' };
}

/**
 * Integrates the two-body problem using velocity Verlet with local step limits.
 * Initial state: position (0, r0), tangential velocity (v0, 0). Units are SI.
 */
export function simulateOrbit(params: OrbitalParams): OrbitalResult {
  const { centralMass, initialDistance, initialVelocity } = params;
  if (![centralMass, initialDistance, initialVelocity].every(Number.isFinite)) {
    throw new RangeError('Orbital parameters must be finite.');
  }
  if (centralMass < 0.01 || centralMass > 100) throw new RangeError('Central mass is outside the supported range.');
  if (initialDistance <= 0.05 || initialDistance > 100) throw new RangeError('Initial distance is outside the supported range.');
  if (initialVelocity <= 0 || initialVelocity > 100) throw new RangeError('Initial velocity must be positive and finite.');

  const r0 = initialDistance * DISTANCE_UNIT;
  const v0 = initialVelocity * 1000;
  const elements = orbitalElements(centralMass, r0, v0);
  const mu = elements.mu;

  const circularPeriod = 2 * Math.PI * Math.sqrt((r0 ** 3) / mu);
  const stopRadius = 10 * r0;
  const clip = elements.apoapsis === null || elements.apoapsis > stopRadius;
  // At least one full displayed ellipse, up to three revolutions. A clipped
  // path needs only the outbound leg: 8 circular periods exceed the time to
  // apoapsis of an ellipse whose apoapsis lies at the cutoff.
  const targetSpan = !clip && elements.period !== null
    ? Math.min(3 * elements.period, Math.max(elements.period, 3 * circularPeriod))
    : 8 * circularPeriod;
  const maxStep = targetSpan / 3600;
  // Near very small periapsides, limit the fractional step further because
  // the local kinetic and potential terms dwarf the binding energy at launch.
  const localStepFraction = Math.min(0.005, 0.035 * Math.sqrt((elements.periapsis ?? r0) / r0));

  let x = 0;
  let y = r0;
  let vx = v0;
  let vy = 0;
  let t = 0;

  const makeSample = (): OrbitSample => {
    const r = Math.hypot(x, y);
    const speed = Math.hypot(vx, vy);
    return {
      t,
      x,
      y,
      vx,
      vy,
      r,
      speed,
      specificEnergy: (speed * speed) / 2 - mu / r,
    };
  };

  const samples: OrbitSample[] = [makeSample()];
  const first = samples[0];
  let closest = first;
  let farthest = first;
  let peakEnergyError = first;
  let maxEnergyError = 0;
  let truncated = false;

  const accel = (px: number, py: number): [number, number] => {
    const r3 = (px * px + py * py) ** 1.5;
    return [(-mu * px) / r3, (-mu * py) / r3];
  };

  let [ax, ay] = accel(x, y);
  for (let i = 0; t < targetSpan; i += 1) {
    if (i >= 100_000) throw new RangeError('This launch requires too many steps to resolve its closest approach.');
    const previous = samples[samples.length - 1];
    let dt = Math.min(
      maxStep,
      localStepFraction * Math.sqrt((previous.r ** 3) / mu),
      0.01 * previous.r / previous.speed,
      targetSpan - t,
    );
    const trialRadius = (h: number) => Math.hypot(x + vx * h + 0.5 * ax * h * h, y + vy * h + 0.5 * ay * h * h);
    if (clip && trialRadius(dt) >= stopRadius) {
      // Shorten the last Verlet step to the display boundary; do not rescale
      // the position independently of the velocity and timestamp.
      let lo = 0;
      let hi = dt;
      for (let j = 0; j < 40; j += 1) {
        const mid = (lo + hi) / 2;
        if (trialRadius(mid) < stopRadius) lo = mid;
        else hi = mid;
      }
      dt = (lo + hi) / 2;
      truncated = true;
    }
    x += vx * dt + 0.5 * ax * dt * dt;
    y += vy * dt + 0.5 * ay * dt * dt;
    const r = Math.hypot(x, y);
    if (!Number.isFinite(r) || r <= 0) throw new Error('Orbital integration encountered an invalid state.');
    const [nax, nay] = accel(x, y);
    vx += 0.5 * (ax + nax) * dt;
    vy += 0.5 * (ay + nay) * dt;
    ax = nax;
    ay = nay;
    t += dt;
    const sample = makeSample();
    samples.push(sample);
    if (sample.r < closest.r) closest = sample;
    if (sample.r > farthest.r) farthest = sample;
    const energyError = Math.abs(sample.specificEnergy - first.specificEnergy);
    if (energyError > maxEnergyError) {
      maxEnergyError = energyError;
      peakEnergyError = sample;
    }
    if (truncated) break;
  }

  const last = samples[samples.length - 1];
  const energyDriftPct = (maxEnergyError / (mu / r0)) * 100;
  const maxRadius = farthest.r;

  const stride = Math.max(1, Math.floor(samples.length / 320));
  const graphSamples = samples.filter((sample, index) => index % stride === 0 ||
    sample === last || sample === closest || sample === farthest || sample === peakEnergyError);

  const duration = last.t;
  const data: OrbitalData = {
    params: { ...params },
    elements,
    samples,
    graphSamples,
    duration,
    bodyRadiusM: R_EARTH,
    maxRadius,
    energyDriftPct,
    truncated,
  };

  const measurements: import('../types').Measurement[] = [
    measurement('Orbit class', elements.label, '', undefined, elements.bound ? 'accent' : 'warning'),
  ];
  if (elements.bound && elements.period !== null && elements.semiMajorAxis !== null) {
    const p = formatPeriod(elements.period);
    measurements.push(
      measurement('Orbital period', p.value, p.unit, 'Kepler’s third law, T = 2π√(a³/μ)', 'violet'),
      measurement('Semi-major axis', (elements.semiMajorAxis / DISTANCE_UNIT).toFixed(3), '×10⁷ m', 'From the vis-viva relation 1/a = 2/r₀ − v₀²/μ', 'neutral'),
    );
  } else {
    measurements.push(
      measurement('Orbital period', 'Unbound', '', 'No closed orbit exists when specific energy ε ≥ 0', 'warning'),
      measurement('Semi-major axis', '—', '', 'Hyperbolic or parabolic trajectory', 'neutral'),
    );
  }
  measurements.push(
    measurement('Eccentricity', elements.eccentricity.toFixed(3), '', '0 = circle, 0 < e < 1 = ellipse, e ≥ 1 = escape', 'accent'),
    measurement('Specific energy', (elements.specificEnergy / 1e6).toFixed(3), 'MJ/kg', 'ε = v₀²/2 − μ/r₀; negative means bound', elements.bound ? 'success' : 'warning'),
    measurement('Angular momentum', (elements.angularMomentum / 1e10).toFixed(3), '×10¹⁰ m²/s', 'h = r₀ v₀ for a tangential launch', 'neutral'),
    measurement(
      'Integration energy drift',
      energyDriftPct < 0.001 ? '<0.001' : energyDriftPct.toFixed(3),
      '%',
      'Peak |ε(t) − ε(0)| as a percentage of μ/r₀ (finite even at escape speed)',
      energyDriftPct < 0.1 ? 'success' : 'warning',
    ),
  );

  const graphs: import('../types').GraphSpec[] = [
    {
      id: 'orbit-radius',
      title: 'Orbital radius vs time',
      description: 'Distance from the central body. A circle stays flat; an ellipse rises and falls between periapsis and apoapsis.',
      xLabel: 'Time (h)',
      yLabel: 'Radius (×10⁷ m)',
      xUnit: 'h',
      yUnit: '×10⁷ m',
      series: [
        {
          name: 'r(t)',
          color: '#22D3EE',
          data: graphSamples.map((s) => ({ x: s.t / 3600, y: s.r / DISTANCE_UNIT })),
        },
      ],
    },
    {
      id: 'orbit-energy',
      title: 'Specific energy conservation',
      description: 'Specific orbital energy is conserved in the point-mass model. Any variation here is numerical, not physical.',
      xLabel: 'Time (h)',
      yLabel: 'Specific energy (MJ/kg)',
      xUnit: 'h',
      yUnit: 'MJ/kg',
      series: [
        {
          name: 'ε(t)',
          color: '#34D399',
          data: graphSamples.map((s) => ({ x: s.t / 3600, y: s.specificEnergy / 1e6 })),
        },
      ],
    },
  ];

  let summary: string;
  if (elements.classification === 'circular') {
    summary = `The launch speed ${initialVelocity.toFixed(3)} km/s is at or near the circular speed at ${initialDistance.toFixed(2)}×10⁷ m from a ${centralMass.toFixed(2)} M⊕ body. The orbit is ${elements.eccentricity > 0 ? 'nearly circular' : 'circular'} with period ${elements.period ? formatPeriod(elements.period).value + ' ' + formatPeriod(elements.period).unit : '—'} and specific energy ${(elements.specificEnergy / 1e6).toFixed(3)} MJ/kg.`;
  } else if (elements.classification === 'elliptical') {
    summary = `At ${initialDistance.toFixed(2)}×10⁷ m the speed ${initialVelocity.toFixed(3)} km/s differs from the local circular speed, so the trajectory is an ellipse (e = ${elements.eccentricity.toFixed(3)}) with period ${elements.period ? formatPeriod(elements.period).value + ' ' + formatPeriod(elements.period).unit : '—'}. The launch point is the ${elements.v0 > Math.sqrt(elements.mu / elements.r0) ? 'periapsis' : 'apoapsis'}.`;
  } else {
    const energyNote = elements.classification === 'parabolic' ? 'zero at the escape threshold' : `positive (${(elements.specificEnergy / 1e6).toFixed(3)} MJ/kg)`;
    summary = `The launch speed ${initialVelocity.toFixed(3)} km/s is at least the local escape speed, so the orbit is unbound (${elements.label.toLowerCase()}, e = ${elements.eccentricity.toFixed(3)}). Specific orbital energy is ${energyNote}.`;
  }
  if (truncated) {
    summary += ` The plotted path stops at ten times the launch radius.${elements.bound ? ' The ellipse remains bound; the rest lies outside the display window.' : ''}`;
  }
  summary += ` The peak numerical energy error is ${energyDriftPct < 0.001 ? 'below 0.001' : energyDriftPct.toFixed(3)}% of μ/r₀.`;

  return {
    measurements,
    graphs,
    summary,
    valid: true,
    ...data,
  };
}
