import type { Difficulty, ParamValue, ParameterValues, SimulationResult } from '../simulations/types';
import type { RegisteredSimulation } from '../simulations/registry';
import { sanitizeParams } from './validation';
import { convertUnit, parseMeasurementValue } from './quantity';
import { circularSpeed } from '../simulations/orbitalMechanics/engine';
import { assessUnderstanding, emptyLearnerProfile, type LearnerLevel, type LearnerProfile, type UnderstandingSummary } from './learner';
import { classifyGradientDynamics, type GradientRegime } from './dynamics';

/**
 * Adaptive experimental challenges.
 *
 * Every template is parameterised by the active simulation, the current
 * parameters and the engine's computed measurements. Success criteria are
 * deterministic checks against engine output or parameter values, so a
 * challenge is never graded by the language model. Selection adapts to the
 * requested difficulty and to the student's recorded prediction history.
 */

export type ChallengeTier = 'foundation' | 'targeted' | 'transfer';

export type ChallengeCheck =
  | { kind: 'measurement'; label: string; comparator: 'approx' | 'atLeast' | 'atMost'; target: number; tolerance?: number; unit?: string }
  | { kind: 'parameter'; key: string; comparator: 'equals' | 'approx' | 'atLeast' | 'atMost'; value: ParamValue; tolerance?: number }
  | { kind: 'measurementText'; label: string; includes: string }
  | { kind: 'dynamics'; regime: GradientRegime; lossFunction?: 'quadratic' | 'double_well' };

export interface ChallengeCheckDetail {
  check: string;
  met: boolean;
  current: string;
  expected: string;
}

export interface ChallengeCheckResult {
  met: boolean;
  details: ChallengeCheckDetail[];
}

export interface AdaptiveChallenge {
  id: string;
  simulationId: string;
  title: string;
  tier: ChallengeTier;
  difficulty: Difficulty;
  prompt: string;
  steps: string[];
  hint: string;
  successCriteria: string;
  checks: ChallengeCheck[];
  targetSummary: string;
  reason: string;
  focusMisconception?: { id: string; myth: string; correction: string };
  currentSnapshot: Array<{ label: string; value: string; unit?: string }>;
  understanding: { level: LearnerLevel; accuracy: number | null; attempts: number; activeMisconceptions: number };
}

interface TemplateContext {
  meta: RegisteredSimulation;
  params: ParameterValues;
  result: SimulationResult;
}

interface ChallengeTemplate {
  key: string;
  tier: ChallengeTier;
  /** Gradient-descent templates declare which loss function they are valid for. */
  loss?: 'quadratic' | 'double_well';
  focusMisconception?: string;
  title: string;
  prompt: string;
  steps: string[];
  available?: (ctx: TemplateContext) => boolean;
  hint: (ctx: TemplateContext) => string;
  successCriteria: (ctx: TemplateContext) => string;
  checks: (ctx: TemplateContext) => ChallengeCheck[];
}

const round = (value: number, digits = 3): number => Number(value.toFixed(digits));

function measure(ctx: TemplateContext, label: string, unit?: string): number {
  const found = ctx.result.measurements.find((m) => m.label === label);
  return found ? reading(found, unit) ?? NaN : NaN;
}

function reading(measurement: SimulationResult['measurements'][number], unit?: string): number | null {
  const value = parseMeasurementValue(measurement.value);
  if (value === null || !unit) return value;
  if (unit === 's' && measurement.unit === 'days') return value * 86400;
  return convertUnit(value, measurement.unit ?? '', unit) ?? null;
}

function snapshot(ctx: TemplateContext): AdaptiveChallenge['currentSnapshot'] {
  return ctx.result.measurements.slice(0, 6).map((m) => ({ label: m.label, value: m.value, unit: m.unit }));
}

function pendulumTemplates(): ChallengeTemplate[] {
  const measurable = (ctx: TemplateContext) => Number.isFinite(measure(ctx, 'Measured period', 's'));
  return [
    {
      key: 'half-period',
      available: (ctx) => measurable(ctx) && Number(ctx.params.length) >= 0.8,
      tier: 'foundation',
      title: 'Halve the swing time',
      prompt: 'Change only the length so the measured period becomes about half of its current value.',
      steps: [
        'Write a prediction for the measured period before changing anything.',
        'Use T = 2π√(L/g): the period scales with √L, so a quarter of the length halves the period.',
        'Change only the length, run, and compare the measured period with your prediction.',
      ],
      hint: () => 'T = 2π√(L/g). To halve the period, multiply the length by (1/2)² = 0.25 — for a 2.00 m pendulum that is 0.50 m (within the 0.2–5 m slider).',
      successCriteria: (ctx) => `Measured period ≈ ${round(measure(ctx, 'Measured period') / 2)} s (±8%).`,
      checks: (ctx) => [{ kind: 'measurement', label: 'Measured period', comparator: 'approx', target: round(measure(ctx, 'Measured period') / 2), tolerance: 0.08 }],
    },
    {
      key: 'mass-independence',
      available: measurable,
      tier: 'targeted',
      focusMisconception: 'simple_pendulum:0',
      title: 'Does a heavier bob swing slower?',
      prompt: 'Test the claim “a heavier bob has a longer period”: change only the bob mass to at least 3 kg, predict the period, then check the measured value.',
      steps: [
        'Predict whether the measured period will increase, decrease or stay the same when the bob gets heavier.',
        'Raise Bob mass to at least 3 kg and keep length, gravity and release angle fixed.',
        'Compare the measured period with the value before your change.',
      ],
      hint: () => 'For an ideal pendulum T = 2π√(L/g): the bob mass does not appear in the period. At a fixed length and angle, changing mass leaves the measured period unchanged.',
      successCriteria: (ctx) => `Bob mass ≥ 3 kg and measured period within 1% of ${round(measure(ctx, 'Measured period'))} s.`,
      checks: (ctx) => [
        { kind: 'parameter', key: 'mass', comparator: 'atLeast', value: 3 },
        { kind: 'measurement', label: 'Measured period', comparator: 'approx', target: round(measure(ctx, 'Measured period')), tolerance: 0.01 },
      ],
    },
    {
      key: 'lengthen-period',
      available: measurable,
      tier: 'targeted',
      title: 'Lengthen the period by 40%',
      prompt: 'Change only the length so the measured period becomes about 40% longer than its current value.',
      steps: [
        'Predict the length change: because T ∝ √L, a 1.4× period needs a 1.4² ≈ 1.96× length.',
        'Change only the length (if the slider limit is reached, shorten it to get a shorter period instead).',
        'Run and compare the measured period with the target.',
      ],
      hint: (ctx) => {
        const length = Number(ctx.params.length);
        if (length * 1.96 <= 5) return `Multiply the length by 1.96: ${length.toFixed(2)} m → ${(length * 1.96).toFixed(2)} m.`;
        return `The 5 m slider limit prevents a 40% longer period here, so shorten the pendulum: a quarter of the length halves the period.`;
      },
      successCriteria: (ctx) => {
        const length = Number(ctx.params.length);
        const target = length * 1.96 <= 5 ? measure(ctx, 'Measured period') * 1.4 : measure(ctx, 'Measured period') / 2;
        return `Measured period ≈ ${round(target)} s (±8%).`;
      },
      checks: (ctx) => {
        const length = Number(ctx.params.length);
        const base = measure(ctx, 'Measured period');
        const target = length * 1.96 <= 5 ? base * 1.4 : base / 2;
        return [{ kind: 'measurement', label: 'Measured period', comparator: 'approx', target: round(target), tolerance: 0.08 }];
      },
    },
    {
      key: 'moon-gravity',
      available: (ctx) => measurable(ctx) && Number(ctx.params.damping) === 0 && Number(ctx.params.length) * 1.62 / Number(ctx.params.gravity) >= 0.2 && Number(ctx.params.length) * 1.62 / Number(ctx.params.gravity) <= 5,
      tier: 'transfer',
      title: "Move the pendulum to the Moon",
      prompt: "Set gravity to the Moon's 1.62 m/s² and adjust the length so the measured period matches your starting period.",
      steps: [
        'Predict how the period changes when gravity drops to about one sixth.',
        'Set gravity to 1.62 m/s², then shorten the length to restore the original period.',
        'Check that the measured period is back to its starting value.',
      ],
      hint: (ctx) => {
        const length = Number(ctx.params.length);
        const target = length * 1.62 / Number(ctx.params.gravity);
        return `With no damping and a fixed release angle, keep L/g unchanged. Set gravity to 1.62 m/s² and length to about ${target.toFixed(2)} m.`;
      },
      successCriteria: (ctx) => `g ≈ 1.62 m/s² (±0.05) and measured period within 4% of ${round(measure(ctx, 'Measured period'))} s.`,
      checks: (ctx) => [
        { kind: 'parameter', key: 'gravity', comparator: 'approx', value: 1.62, tolerance: 0.05 },
        { kind: 'measurement', label: 'Measured period', comparator: 'approx', target: round(measure(ctx, 'Measured period')), tolerance: 0.04 },
      ],
    },
    {
      key: 'measurable-period', tier: 'foundation', available: (ctx) => !measurable(ctx),
      title: 'Find a measurable swing',
      prompt: 'A period needs repeated crossings. Choose settings that produce a measurable oscillation.',
      steps: ['Try the Earth preset or set damping to zero to restore repeated crossings.', 'Run the simulation and look for the measured period in seconds.'],
      hint: () => 'A stationary release or one with too few crossings does not give a measured period.',
      successCriteria: () => 'The measured period is a positive time in seconds.',
      checks: () => [{ kind: 'measurement', label: 'Measured period', comparator: 'atLeast', target: 0.001, unit: 's' }],
    },
  ];
}

function waveTemplates(): ChallengeTemplate[] {
  return [
    {
      key: 'perfect-cancellation',
      tier: 'foundation',
      title: 'Cancel two equal waves',
      prompt: 'Keep both amplitudes equal and set the phase difference so the resultant amplitude becomes zero.',
      steps: [
        'Predict the phase difference that cancels two equal waves.',
        'Set the phase difference while keeping the amplitudes equal.',
        'Check the resultant amplitude readout.',
      ],
      hint: () => 'Equal amplitudes with phase φ give A = 2a·|cos(φ/2)|. At φ = 180° the cosine is zero, so the waves cancel exactly.',
      successCriteria: () => 'Phase difference 180° (±1°), equal amplitudes and resultant amplitude ≤ 0.05 m.',
      checks: (ctx) => [
        { kind: 'measurement', label: 'Phase difference', comparator: 'approx', target: 180, tolerance: 0.006 },
        { kind: 'parameter', key: 'amplitude1', comparator: 'approx', value: Number(ctx.params.amplitude1), tolerance: 0.01 },
        { kind: 'parameter', key: 'amplitude2', comparator: 'approx', value: Number(ctx.params.amplitude1), tolerance: 0.01 },
        { kind: 'measurement', label: 'Resultant amplitude', comparator: 'atMost', target: 0.05 },
      ],
    },
    {
      key: 'unequal-cancellation',
      tier: 'targeted',
      focusMisconception: 'wave_interference:1',
      title: 'Can unequal waves cancel?',
      prompt: 'Set the amplitudes to 3 m and 4 m, then try to make the resultant amplitude as small as possible. What is the smallest value the engine can produce?',
      steps: [
        'Predict whether unequal amplitudes can still cancel completely.',
        'Set Amplitude of wave 1 to 3 m and Amplitude of wave 2 to 4 m.',
        'Sweep the phase difference and find the minimum resultant amplitude the engine reports.',
      ],
      hint: () => 'At 180° the resultant is |a₁ − a₂| = |3 − 4| = 1.00 m. Perfect cancellation requires equal amplitudes; unequal waves leave a residual difference wave.',
      successCriteria: () => 'Amplitudes 3 m and 4 m, resultant amplitude ≤ 1.02 m (perfect cancellation is impossible).',
      checks: (ctx) => [
        { kind: 'parameter', key: 'amplitude1', comparator: 'approx', value: 3, tolerance: 0.02 },
        { kind: 'parameter', key: 'amplitude2', comparator: 'approx', value: 4, tolerance: 0.02 },
        { kind: 'measurement', label: 'Resultant amplitude', comparator: 'atMost', target: 1.02 },
        { kind: 'measurement', label: 'Phase difference', comparator: 'approx', target: 180, tolerance: 0.01 },
      ],
    },
    {
      key: 'beats',
      tier: 'targeted',
      title: 'Produce a 0.2 Hz beat',
      prompt: 'Give the two waves slightly different frequencies so the envelope beats at 0.2 Hz.',
      steps: [
        'Predict the beat frequency from the frequency difference.',
        'Choose two frequencies whose difference is 0.20 Hz while keeping the phase difference at 0°.',
        'Check the Beat frequency readout.',
      ],
      hint: () => 'Beats occur at |f₁ − f₂| when the frequencies differ. Try 1.00 Hz and 0.80 Hz; the resultant amplitude then varies instead of settling to a steady value.',
      successCriteria: () => 'Beat frequency ≈ 0.20 Hz (±0.03 Hz) with f₁ ≠ f₂.',
      checks: (ctx) => [
        { kind: 'measurement', label: 'Beat frequency', comparator: 'approx', target: 0.2, tolerance: 0.03 },
        { kind: 'parameter', key: 'frequency1', comparator: 'atLeast', value: 0.8 },
        { kind: 'parameter', key: 'frequency2', comparator: 'atMost', value: 1.0 },
      ],
    },
    {
      key: 'quadrature-5m',
      tier: 'transfer',
      title: 'Build a 5 m resultant at 90°',
      prompt: 'With the waves in quadrature (phase 90°) and amplitudes 3 m and 4 m, confirm the resultant amplitude equals 5 m.',
      steps: [
        'Predict the resultant using A = √(a₁² + a₂² + 2a₁a₂ cos φ) with cos 90° = 0.',
        'Set amplitudes 3 m and 4 m and phase 90°.',
        'Check the resultant amplitude against the 3–4–5 triangle.',
      ],
      hint: () => 'At φ = 90° the cosine term is zero, so A = √(3² + 4²) = 5.00 m — the resultant forms a right triangle with the two component amplitudes.',
      successCriteria: () => 'Resultant amplitude ≈ 5.00 m (±0.40 m) at 90° phase.',
      checks: () => [
        { kind: 'measurement', label: 'Phase difference', comparator: 'approx', target: 90, tolerance: 0.01 },
        { kind: 'measurement', label: 'Resultant amplitude', comparator: 'approx', target: 5, tolerance: 0.08 },
        { kind: 'parameter', key: 'amplitude1', comparator: 'approx', value: 3, tolerance: 0.02 },
        { kind: 'parameter', key: 'amplitude2', comparator: 'approx', value: 4, tolerance: 0.02 },
      ],
    },
  ];
}

function orbitalTemplates(): ChallengeTemplate[] {
  return [
    {
      key: 'bound-ellipse',
      tier: 'foundation',
      title: 'Shape a bound ellipse',
      prompt: 'Lower the launch speed below circular speed (but above zero) so the orbit becomes a bound ellipse with eccentricity between 0.2 and 0.9.',
      steps: [
        'Read the current circular speed from the Specific energy / Orbit class readouts.',
        'Predict what happens when the launch speed drops slightly below circular speed.',
        'Reduce the Initial tangential velocity and check the eccentricity and orbit class.',
      ],
      hint: (ctx) => {
        const cs = circularSpeed(Number(ctx.params.centralMass), Number(ctx.params.initialDistance)) / 1000;
        return `Circular speed here is ${cs.toFixed(3)} km/s. A launch a little slower than ${cs.toFixed(3)} km/s (but above 0) makes this point the apoapsis of a bound ellipse; escape needs √2 × circular ≈ ${(cs * Math.SQRT2).toFixed(3)} km/s.`;
      },
      successCriteria: () => '0.2 ≤ eccentricity ≤ 0.9 and specific energy < 0 MJ/kg.',
      checks: () => [
        { kind: 'measurement', label: 'Eccentricity', comparator: 'atLeast', target: 0.2 },
        { kind: 'measurement', label: 'Eccentricity', comparator: 'atMost', target: 0.9 },
        { kind: 'measurement', label: 'Specific energy', comparator: 'atMost', target: -0.1 },
      ],
    },
    {
      key: 'faster-than-circular',
      tier: 'targeted',
      focusMisconception: 'orbital_mechanics:3',
      title: 'Faster than circular, still bound',
      prompt: 'Find a launch speed above circular speed that still produces a bound elliptical orbit. What does the specific energy tell you?',
      steps: [
        'Predict whether every speed above circular speed escapes.',
        'Raise the launch speed slightly above circular speed (but below escape speed).',
        'Check that specific energy is still negative and eccentricity is between 0.15 and 0.98.',
      ],
      hint: (ctx) => {
        const cs = circularSpeed(Number(ctx.params.centralMass), Number(ctx.params.initialDistance)) / 1000;
        return `Between circular speed ${cs.toFixed(3)} km/s and escape speed ${(cs * Math.SQRT2).toFixed(3)} km/s the launch point becomes periapsis of a bound ellipse. Only v ≥ ${(cs * Math.SQRT2).toFixed(3)} km/s is unbound.`;
      },
      successCriteria: () => 'Launch speed above circular speed, specific energy < 0 MJ/kg and 0.15 ≤ eccentricity ≤ 0.98.',
      checks: (ctx) => {
        const cs = circularSpeed(Number(ctx.params.centralMass), Number(ctx.params.initialDistance)) / 1000;
        return [
          { kind: 'parameter', key: 'initialVelocity', comparator: 'atLeast', value: round(cs + 0.05) },
          { kind: 'measurement', label: 'Eccentricity', comparator: 'atLeast', target: 0.15 },
          { kind: 'measurement', label: 'Eccentricity', comparator: 'atMost', target: 0.98 },
          { kind: 'measurement', label: 'Specific energy', comparator: 'atMost', target: -0.05 },
        ];
      },
    },
    {
      key: 'half-period',
      available: (ctx) => Number.isFinite(measure(ctx, 'Orbital period', 's')),
      tier: 'targeted',
      title: 'Halve the orbital period',
      prompt: 'Adjust the initial orbital distance so the orbital period becomes about half of its current value.',
      steps: [
        'Predict how the period depends on the semi-major axis (Kepler’s third law).',
        'The circular-orbit shortcut is to reduce radius to about 0.63× and adjust launch speed. For an ellipse, vary launch distance and use the measured semi-major axis to guide the change.',
        'Check the orbital period against half of its starting value.',
      ],
      hint: (ctx) => {
        const r = Number(ctx.params.initialDistance);
        const targetR = r * 0.63;
        const csNew = circularSpeed(Number(ctx.params.centralMass), targetR) / 1000;
        const csNow = circularSpeed(Number(ctx.params.centralMass), r) / 1000;
        return `T = 2π√(a³/μ), so halving T needs an orbital radius about 2^(−2/3) ≈ 0.63× the current value (${round(targetR)} ×10⁷ m). Because lowering the radius raises the circular speed, also raise the launch speed from ${csNow.toFixed(3)} to about ${csNew.toFixed(3)} km/s (or change the radius and let the ellipse's period tell you).`;
      },
      successCriteria: (ctx) => `Orbital period ≈ ${round(measure(ctx, 'Orbital period', 's') / 2)} s (±8%).`,
      checks: (ctx) => [{ kind: 'measurement', label: 'Orbital period', comparator: 'approx', target: round(measure(ctx, 'Orbital period', 's') / 2), unit: 's', tolerance: 0.08 }],
    },
    {
      key: 'escape',
      tier: 'transfer',
      title: 'Escape the central body',
      prompt: 'Raise the launch speed until the trajectory becomes unbound: eccentricity at least 1 and specific energy non-negative.',
      steps: [
        'Predict the escape speed from v_escape = √2·v_circular.',
        'Increase the Initial tangential velocity until the orbit class reports an escape trajectory.',
        'Check eccentricity and specific energy.',
      ],
      hint: (ctx) => {
        const cs = circularSpeed(Number(ctx.params.centralMass), Number(ctx.params.initialDistance)) / 1000;
        return `Escape needs v ≥ √2 × circular speed ≈ ${(cs * Math.SQRT2).toFixed(3)} km/s at this radius. Raise the launch speed to at least that value.`;
      },
      successCriteria: () => 'Eccentricity ≥ 1 and specific energy ≥ 0 MJ/kg.',
      checks: () => [
        { kind: 'measurement', label: 'Eccentricity', comparator: 'atLeast', target: 1 },
        { kind: 'measurement', label: 'Specific energy', comparator: 'atLeast', target: 0 },
      ],
    },
  ];
}

function matrixTemplates(): ChallengeTemplate[] {
  return [
    {
      key: 'singular-collapse',
      tier: 'foundation',
      title: 'Collapse the plane onto a line',
      prompt: 'Choose matrix entries that make the transformation singular: the determinant becomes 0 and rank drops to 1.',
      steps: [
        'Predict what happens to the unit square when the determinant is zero.',
        'Make one column a multiple of the other, for example [[1, 0], [0, 0]].',
        'Check the Determinant and Rank readouts.',
      ],
      hint: () => 'A 2×2 matrix is singular when ad − bc = 0. Setting the bottom row to [0, 0] gives [[1, 0], [0, 0]]: determinant 0, rank 1, everything projects onto the x-axis.',
      successCriteria: () => 'Determinant ≈ 0 (±0.03) and rank 1.',
      checks: () => [
        { kind: 'measurement', label: 'Determinant', comparator: 'approx', target: 0, tolerance: 0.03 },
        { kind: 'measurement', label: 'Rank', comparator: 'approx', target: 1, tolerance: 0.01 },
      ],
    },
    {
      key: 'negative-determinant-area',
      tier: 'targeted',
      focusMisconception: 'matrix_transformations:0',
      title: 'Negative determinant, same area',
      prompt: 'Find a matrix with determinant −1 and area scale 1.000×. What changed — the size of the shape or its orientation?',
      steps: [
        'Predict whether a negative determinant makes the transformed shape smaller.',
        'Try a reflection such as [[1, 0], [0, −1]].',
        'Read the Determinant and Area scale measurements and the orientation of the image.',
      ],
      hint: () => 'Area scale is |det|. A reflection such as [[1, 0], [0, −1]] keeps area factor 1 (the shape is just as large) but reverses orientation, so det = −1.',
      successCriteria: () => 'Determinant ≈ −1.00 (±0.05) and area scale ≈ 1.00.',
      checks: () => [
        { kind: 'measurement', label: 'Determinant', comparator: 'approx', target: -1, tolerance: 0.05 },
        { kind: 'measurement', label: 'Area scale', comparator: 'approx', target: 1, tolerance: 0.03 },
      ],
    },
    {
      key: 'shear',
      tier: 'targeted',
      title: 'Make an area-preserving shear',
      prompt: 'Build a shear matrix that preserves area (determinant 1) while moving one basis vector: aim for trace 2.',
      steps: [
        'Predict whether a shear changes the area of the unit square.',
        'Set the matrix to [[1, 1], [0, 1]] so the determinant stays 1 and the diagonal sums to 2.',
        'Check the Determinant, Trace and the dashed eigenvector line.',
      ],
      hint: () => 'A shear [[1, k], [0, 1]] has determinant 1 and trace 2. The x-axis is fixed (a real eigenvector with λ = 1) while vertical lines slant.',
      successCriteria: () => 'Determinant ≈ 1.00 and trace ≈ 2.00 (±0.05).',
      checks: () => [
        { kind: 'measurement', label: 'Determinant', comparator: 'approx', target: 1, tolerance: 0.03 },
        { kind: 'measurement', label: 'Trace', comparator: 'approx', target: 2, tolerance: 0.03 },
      ],
    },
    {
      key: 'rotation-90',
      tier: 'transfer',
      title: 'Build a 90° rotation',
      prompt: 'Construct a 90° rotation: its trace should be 0, its determinant 1, and it should have no real eigenvectors.',
      steps: [
        'Predict the trace 2cos θ and the determinant of a rotation.',
        'Enter [[0, −1], [1, 0]].',
        'Check Trace = 0, Determinant = 1 and Real eigenvectors = None.',
      ],
      hint: () => 'A rotation by θ has trace 2cos θ and determinant 1. At θ = 90°, cos θ = 0 so the trace is 0: [[0, −1], [1, 0]].',
      successCriteria: () => 'Trace ≈ 0.00 and determinant ≈ 1.00 (±0.03).',
      checks: () => [
        { kind: 'measurement', label: 'Trace', comparator: 'approx', target: 0, tolerance: 0.03 },
        { kind: 'measurement', label: 'Determinant', comparator: 'approx', target: 1, tolerance: 0.03 },
      ],
    },
  ];
}

function functionTemplates(): ChallengeTemplate[] {
  return [
    {
      key: 'find-root',
      tier: 'foundation',
      title: 'Find a root visually',
      prompt: 'Move the point of interest x₀ to where the curve crosses the horizontal axis so f(x₀) ≈ 0.',
      steps: [
        'Predict roughly where the curve crosses y = 0.',
        'Read the “Roots in view” measurement, which lists x values where f(x) = 0.',
        'Set x₀ to one of those values and check f(x₀).',
      ],
      hint: () => 'The “Roots in view” measurement lists candidate x values. Set x₀ to one of them; the curve and tangent marker snap to the crossing.',
      successCriteria: () => 'f(x₀) ≈ 0 (±0.05).',
      checks: () => [{ kind: 'measurement', label: 'f(x₀)', comparator: 'approx', target: 0, tolerance: 0.05 }],
    },
    {
      key: 'increasing-below-axis',
      tier: 'targeted',
      focusMisconception: 'function_explorer:0',
      title: 'Increasing below the axis',
      prompt: 'Set x₀ where f(x₀) is negative but the slope f′(x₀) is positive: the function is rising while still below the x-axis.',
      steps: [
        'Predict whether a function can be increasing while its value is negative.',
        'On the default sine curve, move x₀ just left of 0 (around x₀ = −1.00).',
        'Check that f(x₀) is negative and the slope is positive.',
      ],
      hint: () => 'Sign of f(x) is position, sign of f′(x) is direction. On f(x) = 1.5 sin(x) + 0.5, at x₀ ≈ −1.00 the value is about −0.76 while the slope is about +0.81.',
      successCriteria: () => 'f(x₀) ≤ −0.2 and slope f′(x₀) ≥ 0.1.',
      checks: () => [
        { kind: 'measurement', label: 'f(x₀)', comparator: 'atMost', target: -0.2 },
        { kind: 'measurement', label: 'Slope f′(x₀)', comparator: 'atLeast', target: 0.1 },
      ],
    },
    {
      key: 'turning-point',
      tier: 'targeted',
      title: 'Locate a turning point',
      prompt: 'Set x₀ to a critical point so the tangent is horizontal: the slope f′(x₀) should be zero.',
      steps: [
        'Predict what the slope is at a peak or trough.',
        'Read the “Critical points” measurement for x values where f′(x) = 0.',
        'Set x₀ to one of them and confirm the slope is approximately zero.',
      ],
      hint: () => '“Critical points” lists x values where f′(x) = 0. Set x₀ to one of those values, or pick a family whose turning point lies inside the domain.',
      successCriteria: () => 'Slope f′(x₀) ≈ 0 (±0.05).',
      checks: () => [{ kind: 'measurement', label: 'Slope f′(x₀)', comparator: 'approx', target: 0, tolerance: 0.05 }],
    },
    {
      key: 'zero-integral',
      tier: 'transfer',
      title: 'Balance the area under the curve',
      prompt: 'Choose a function and domain so the definite integral equals zero: the areas above and below the axis cancel.',
      steps: [
        'Predict when the accumulated area from the left domain edge to x₀ becomes zero.',
        'Try the sine family with the vertical offset d set to 0 so the curve is odd about the origin.',
        'Adjust x₀ until the Definite integral readout returns to zero.',
      ],
      hint: () => 'For an odd sine curve (d = 0), the integral from −x₀ to x₀ is zero. With the default sine and d = 0, the accumulated integral from −6 returns to zero near x₀ ≈ ±0.28 (where cos x₀ ≈ cos 6).',
      successCriteria: () => 'Definite integral ≈ 0 (±0.05 area).',
      checks: () => [{ kind: 'measurement', label: 'Definite integral', comparator: 'approx', target: 0, tolerance: 0.05 }],
    },
  ];
}

function gradientTemplates(): ChallengeTemplate[] {
  // Every gradient-descent challenge is scoped to its loss function and its
  // hints/checks are derived from the deterministic dynamics classification.
  const quadraticHint = (ctx: TemplateContext, overrides: Record<string, number | string>, note: string) => {
    const c = classifyGradientDynamics({ ...ctx.params, lossFunction: 'quadratic', ...overrides });
    return `${note} Engine-verified for this configuration: ${c.statement}`;
  };
  return [
    {
      key: 'gentle-convergence',
      tier: 'foundation',
      loss: 'quadratic',
      title: 'Converge gently at η = 0.15',
      prompt: 'On the quadratic bowl, set the learning rate to 0.15 and raise the iteration limit enough that the run converges.',
      steps: [
        'Predict whether a smaller learning rate needs more or fewer iterations than η = 0.30.',
        'Keep Loss function = Quadratic, set the learning rate to 0.15 and raise Max iterations to at least 100.',
        'Check Outcome = Converged and the final loss.',
      ],
      hint: (ctx) =>
        quadraticHint(ctx, { learningRate: 0.15, maxIterations: 100 }, 'On the quadratic bowl (f″ = 1) each step shrinks the error by |1 − η| = 0.85.'),
      successCriteria: () => 'Loss function = quadratic, η ≈ 0.150, verified regime = monotone convergence, Outcome Converged, final loss ≈ 0.2500.',
      checks: () => [
        { kind: 'parameter', key: 'lossFunction', comparator: 'equals', value: 'quadratic' },
        { kind: 'parameter', key: 'learningRate', comparator: 'approx', value: 0.15, tolerance: 0.01 },
        { kind: 'dynamics', regime: 'monotone-convergence', lossFunction: 'quadratic' },
        { kind: 'measurementText', label: 'Outcome', includes: 'Converged' },
        { kind: 'measurement', label: 'Final loss f(x)', comparator: 'atMost', target: 0.2501 },
      ],
    },
    {
      key: 'past-stability-limit',
      tier: 'targeted',
      loss: 'quadratic',
      focusMisconception: 'gradient_descent:0',
      title: 'Push past the stability limit',
      prompt: 'On the quadratic bowl, raise the learning rate above 2.00 until the run actually diverges. Where is the stability boundary?',
      steps: [
        'Predict whether a larger learning rate always reaches the minimum faster.',
        'Keep the loss function on Quadratic and raise η above 2.00 — try 2.10.',
        'Read the Outcome and the iterates in the loss-vs-iteration chart.',
      ],
      hint: (ctx) =>
        quadraticHint(
          ctx,
          { learningRate: 2.1 },
          'On a bowl with curvature 1, |1 − η| < 1 (0 < η < 2.00) is required for convergence. Exactly η = 2.00 has error factor −1: undamped oscillation reported as Iteration limit. Only η > 2.00 makes every step grow — and η must be far enough above 2 for the iterate to leave the tracked range within the iteration budget.',
        ),
      successCriteria: () => 'Loss function = quadratic, η > 2.00 large enough to diverge in the budget (e.g. 2.10), verified regime = divergence, Outcome reports Diverged.',
      checks: () => [
        { kind: 'parameter', key: 'lossFunction', comparator: 'equals', value: 'quadratic' },
        { kind: 'parameter', key: 'learningRate', comparator: 'atLeast', value: 2.08 },
        { kind: 'dynamics', regime: 'divergence', lossFunction: 'quadratic' },
        { kind: 'measurementText', label: 'Outcome', includes: 'Diverged' },
      ],
    },
    {
      key: 'overshoot-converges',
      tier: 'targeted',
      loss: 'quadratic',
      title: 'Overshoot but still converge',
      prompt: 'Choose a learning rate strictly between 1 and 2 on the quadratic bowl so the iterates overshoot the minimum yet the run still converges.',
      steps: [
        'Predict whether a rate between 1 and 2 oscillates or diverges.',
        'Keep Loss function = Quadratic and set the learning rate to about 1.20.',
        'Confirm Outcome = Converged and read the alternating signs in the loss chart.',
      ],
      hint: (ctx) =>
        quadraticHint(ctx, { learningRate: 1.2 }, 'For 1 < η < 2 the error factor 1 − η is negative with magnitude below 1, so iterates overshoot and alternate sign while still shrinking.'),
      successCriteria: () => 'Loss function = quadratic, 1.00 < η < 2.00, verified regime = oscillatory convergence, Outcome Converged, final loss ≈ 0.2500.',
      checks: () => [
        { kind: 'parameter', key: 'lossFunction', comparator: 'equals', value: 'quadratic' },
        { kind: 'parameter', key: 'learningRate', comparator: 'atLeast', value: 1.01 },
        { kind: 'parameter', key: 'learningRate', comparator: 'atMost', value: 1.99 },
        { kind: 'dynamics', regime: 'oscillatory-convergence', lossFunction: 'quadratic' },
        { kind: 'measurementText', label: 'Outcome', includes: 'Converged' },
        { kind: 'measurement', label: 'Final loss f(x)', comparator: 'atMost', target: 0.2501 },
      ],
    },
    {
      key: 'stability-edge',
      tier: 'transfer',
      loss: 'quadratic',
      title: 'At the stability edge: η = 2.00',
      prompt: 'On the quadratic bowl set the learning rate to exactly 2.00 and run. Does the engine report convergence, divergence, or oscillation without settling?',
      steps: [
        'Predict what the error factor 1 − η equals at η = 2.00.',
        'Set Loss function = Quadratic and the learning rate to exactly 2.00.',
        'Read the Outcome and the loss-vs-iteration chart: is the loss growing, shrinking or constant?',
      ],
      hint: (ctx) =>
        quadraticHint(ctx, { learningRate: 2.0 }, 'At η = 2.00 the error factor is 1 − η = −1: the error keeps its magnitude and flips sign every step. It is neither convergence nor runaway divergence.'),
      successCriteria: () => 'Loss function = quadratic, η = 2.00 (±0.005), verified regime = undamped oscillation, Outcome reports Iteration limit.',
      checks: () => [
        { kind: 'parameter', key: 'lossFunction', comparator: 'equals', value: 'quadratic' },
        { kind: 'parameter', key: 'learningRate', comparator: 'approx', value: 2, tolerance: 0.0025 },
        { kind: 'dynamics', regime: 'undamped-oscillation', lossFunction: 'quadratic' },
        { kind: 'measurementText', label: 'Outcome', includes: 'Iteration limit' },
      ],
    },
    {
      key: 'settle-left',
      tier: 'foundation',
      loss: 'double_well',
      title: 'Settle calmly into the left minimum',
      prompt: 'On the double well, start at x₀ = −1.6 and choose a small learning rate (below 0.3) so the run settles monotonically into the left minimum without crossing the barrier.',
      steps: [
        'Predict whether a small step from x₀ = −1.6 stays in the left well.',
        'Set Loss function = Double well, Starting position x₀ = −1.6 and η = 0.20.',
        'Check Outcome = Converged and that Final position x stays near −1.',
      ],
      hint: (ctx) => {
        const c = classifyGradientDynamics({ ...ctx.params, lossFunction: 'double_well', learningRate: 0.2, initialX: -1.6 });
        return `The double well has f″ = 2 near its minima, so a small step contracts locally. Engine-verified for this configuration: ${c.statement}`;
      },
      successCriteria: () => 'Loss function = double well, x₀ ≈ −1.60, verified regime = monotone convergence, Outcome Converged, final position x ≤ −0.9 (left minimum).',
      checks: () => [
        { kind: 'parameter', key: 'lossFunction', comparator: 'equals', value: 'double_well' },
        { kind: 'parameter', key: 'initialX', comparator: 'approx', value: -1.6, tolerance: 0.02 },
        { kind: 'dynamics', regime: 'monotone-convergence', lossFunction: 'double_well' },
        { kind: 'measurementText', label: 'Outcome', includes: 'Converged' },
        { kind: 'measurement', label: 'Final position x', comparator: 'atMost', target: -0.9 },
      ],
    },
    {
      key: 'near-min-overshoot',
      tier: 'targeted',
      loss: 'double_well',
      focusMisconception: 'gradient_descent:0',
      title: 'Overshoot near a minimum',
      prompt: 'On the double well start near the left minimum at x₀ = −1.05 and set η = 0.80. Does the run settle monotonically, or overshoot while converging?',
      steps: [
        'Predict whether a step near the minimum of a double well is still on the stable side of the local limit η < 1.',
        'Set Loss function = Double well, x₀ = −1.05 and η = 0.80.',
        'Check Outcome = Converged and read the direction reversals in the loss-vs-iteration chart.',
      ],
      hint: (ctx) => {
        const c = classifyGradientDynamics({ ...ctx.params, lossFunction: 'double_well', learningRate: 0.8, initialX: -1.05 });
        return `Near x = ±1 the curvature is f″ = 2, so the local linear stability limit is η < 1. At η = 0.80 the local error factor |1 − 2η| = 0.6 is still below 1: the approach alternates but still settles. Engine-verified: ${c.statement}`;
      },
      successCriteria: () => 'Loss function = double well, x₀ ≈ −1.05, η ≈ 0.80, verified regime = oscillatory convergence, Outcome Converged, final position x ≤ −0.9 (left minimum).',
      checks: () => [
        { kind: 'parameter', key: 'lossFunction', comparator: 'equals', value: 'double_well' },
        { kind: 'parameter', key: 'initialX', comparator: 'approx', value: -1.05, tolerance: 0.01 },
        { kind: 'parameter', key: 'learningRate', comparator: 'approx', value: 0.8, tolerance: 0.02 },
        { kind: 'dynamics', regime: 'oscillatory-convergence', lossFunction: 'double_well' },
        { kind: 'measurementText', label: 'Outcome', includes: 'Converged' },
        { kind: 'measurement', label: 'Final position x', comparator: 'atMost', target: -0.9 },
      ],
    },
    {
      key: 'barrier-jump',
      tier: 'targeted',
      loss: 'double_well',
      title: 'Jump the barrier',
      prompt: 'Starting at x₀ = −1.6 on the double well, find a learning rate below 1.0 that lets gradient descent cross the barrier at x = 0 and settle in the right-hand minimum x = +1.',
      steps: [
        'Predict which minimum a small step (η = 0.2) reaches from x₀ = −1.6.',
        'Raise η to about 0.80 while keeping x₀ = −1.6 and run.',
        'Check that Final position x lands near +1 and that the loss decreases monotonically.',
      ],
      hint: (ctx) => {
        const c08 = classifyGradientDynamics({ ...ctx.params, lossFunction: 'double_well', learningRate: 0.8, initialX: -1.6 });
        const c02 = classifyGradientDynamics({ ...ctx.params, lossFunction: 'double_well', learningRate: 0.2, initialX: -1.6 });
        return `The barrier at x = 0 has negative curvature (f″ = −1), so a large enough step from the left well overshoots it. Engine-verified at η = 0.80: ${c08.statement} Engine-verified at η = 0.20: ${c02.statement}`;
      },
      successCriteria: () => 'Loss function = double well, x₀ ≈ −1.60, verified regime = oscillatory convergence, Outcome Converged, final position x ≥ 0.9 (right minimum).',
      checks: () => [
        { kind: 'parameter', key: 'lossFunction', comparator: 'equals', value: 'double_well' },
        { kind: 'parameter', key: 'initialX', comparator: 'approx', value: -1.6, tolerance: 0.02 },
        { kind: 'dynamics', regime: 'oscillatory-convergence', lossFunction: 'double_well' },
        { kind: 'measurementText', label: 'Outcome', includes: 'Converged' },
        { kind: 'measurement', label: 'Final position x', comparator: 'atLeast', target: 0.9 },
      ],
    },
    {
      key: 'local-edge',
      tier: 'transfer',
      loss: 'double_well',
      title: 'At the local stability edge',
      prompt: 'Near a minimum of the double well (f″ = 2) the linearised error factor is 1 − 2η. Start at x₀ = −1.05, set η = 1.00, and predict what the engine reports.',
      steps: [
        'Predict the value of the linearised factor 1 − 2η at η = 1.00.',
        'Set Loss function = Double well, x₀ = −1.05 and η = 1.00, then run.',
        'Read Outcome and the iterates: does the run converge, diverge, or oscillate with steady amplitude?',
      ],
      hint: (ctx) => {
        const c = classifyGradientDynamics({ ...ctx.params, lossFunction: 'double_well', learningRate: 1, initialX: -1.05 });
        return `At η = 1.00 the linearised factor 1 − 2η = −1 sits on the local stability boundary; the full nonlinear map decides what happens next, so check the engine rather than assuming divergence. Verified regime: ${c.label}. Engine-verified: ${c.statement}`;
      },
      successCriteria: () => 'Loss function = double well, x₀ ≈ −1.05, η ≈ 1.00, verified regime = undamped oscillation, Outcome reports Iteration limit (not Converged and not Diverged).',
      checks: () => [
        { kind: 'parameter', key: 'lossFunction', comparator: 'equals', value: 'double_well' },
        { kind: 'parameter', key: 'initialX', comparator: 'approx', value: -1.05, tolerance: 0.01 },
        { kind: 'parameter', key: 'learningRate', comparator: 'approx', value: 1, tolerance: 0.0025 },
        { kind: 'dynamics', regime: 'undamped-oscillation', lossFunction: 'double_well' },
        { kind: 'measurementText', label: 'Outcome', includes: 'Iteration limit' },
      ],
    },
  ];
}

function kmeansTemplates(): ChallengeTemplate[] {
  return [
    {
      key: 'smallest-k',
      tier: 'foundation',
      title: 'Smallest allowed k',
      prompt: 'Cluster the dataset with the smallest allowed number of clusters (k = 2) and read the final WCSS.',
      steps: [
        'Predict whether WCSS will be higher or lower than at k = 3.',
        'Lower k to 2 while keeping the dataset and seed fixed.',
        'Compare the Final WCSS with the k = 3 value.',
      ],
      hint: () => 'Lower k merges groups, so each point is farther from its centroid and WCSS rises. Keep the seed identical so both runs use the same points.',
      successCriteria: () => 'k = 2 and the run converged.',
      checks: (ctx) => [
        { kind: 'parameter', key: 'clusters', comparator: 'equals', value: 2 },
        { kind: 'measurementText', label: 'Converged', includes: 'Yes' },
        { kind: 'parameter', key: 'seed', comparator: 'equals', value: Number(ctx.params.seed) },
      ],
    },
    {
      key: 'rings',
      tier: 'targeted',
      focusMisconception: 'kmeans_clustering:2',
      title: 'Can k-means separate rings?',
      prompt: 'Switch the dataset to concentric rings and run k = 2. Can straight-boundary clusters separate the inner ring from the outer one?',
      steps: [
        'Predict whether two centroids can represent two concentric rings.',
        'Set the dataset distribution to Rings and k to 2.',
        'Inspect the partition and compare the final WCSS with a well-separated blobs dataset.',
      ],
      hint: () => 'K-means assigns each point to the nearest centroid, so every boundary between clusters is a straight line. Concentric rings need circular boundaries, which Lloyd’s algorithm cannot form at any k.',
      successCriteria: () => 'Dataset = rings, k = 2 and the run converged.',
      checks: (ctx) => [
        { kind: 'parameter', key: 'distribution', comparator: 'equals', value: 'rings' },
        { kind: 'parameter', key: 'clusters', comparator: 'equals', value: 2 },
        { kind: 'measurementText', label: 'Converged', includes: 'Yes' },
        { kind: 'parameter', key: 'seed', comparator: 'equals', value: Number(ctx.params.seed) },
      ],
    },
    {
      key: 'more-clusters',
      tier: 'targeted',
      title: 'More clusters, lower WCSS (this run)',
      prompt: 'On the three-blob dataset with 90 points and seed 7, raise k from 3 to 6. Read the final WCSS and decide whether fewer squared distances mean a more meaningful clustering.',
      steps: [
        'Predict how a bigger k changes WCSS on a fixed seed.',
        'Set Distribution = Blobs, Points = 90, Seed = 7 and raise k to 6.',
        'Compare Final WCSS with the k = 3 value (92.83) and inspect whether the clusters are still meaningful.',
      ],
      hint: () =>
        'With seed 7 and 90 points on blobs, k = 3 gives WCSS 92.83 and k = 6 gives 61.58 — lower for this run. That is not guaranteed in general: every k restarts Lloyd’s algorithm from new centroids and can land in a worse local minimum (on rings with seed 1 and 90 points, WCSS actually rises from 163.61 at k = 5 to 164.26 at k = 6). Fewer squared distances do not by themselves mean a better partition.',
      successCriteria: () => 'Distribution = blobs, 90 points, seed 7, k = 6, converged, final WCSS ≤ 61.6 (engine value 61.58; the k = 3 run gives 92.83).',
      checks: () => [
        { kind: 'parameter', key: 'distribution', comparator: 'equals', value: 'blobs' },
        { kind: 'parameter', key: 'points', comparator: 'equals', value: 90 },
        { kind: 'parameter', key: 'seed', comparator: 'equals', value: 7 },
        { kind: 'parameter', key: 'clusters', comparator: 'equals', value: 6 },
        { kind: 'measurementText', label: 'Converged', includes: 'Yes' },
        { kind: 'measurement', label: 'Final WCSS', comparator: 'atMost', target: 61.6 },
      ],
    },
    {
      key: 'uniform-square',
      tier: 'transfer',
      title: 'Clusters on a uniform square',
      prompt: 'Run the uniform-square dataset with k = 3 and decide whether the three groups are real structure or just a partition.',
      steps: [
        'Predict whether k-means can discover groups that are not there.',
        'Set the dataset distribution to Uniform and k = 3, keeping the rest fixed.',
        'Use the WCSS reduction and the scatter plot to justify your conclusion.',
      ],
      hint: () => 'Uniform data has no true groups, yet k-means always returns k clusters. Judge the result by inspecting the scatter and the WCSS reduction rather than trusting the number of clusters.',
      successCriteria: () => 'Dataset = uniform, k = 3, then justify the partition with computed measurements.',
      checks: (ctx) => [
        { kind: 'parameter', key: 'distribution', comparator: 'equals', value: 'uniform' },
        { kind: 'parameter', key: 'clusters', comparator: 'equals', value: 3 },
        { kind: 'parameter', key: 'seed', comparator: 'equals', value: Number(ctx.params.seed) },
      ],
    },
  ];
}

const TEMPLATES: Record<string, () => ChallengeTemplate[]> = {
  simple_pendulum: pendulumTemplates,
  wave_interference: waveTemplates,
  orbital_mechanics: orbitalTemplates,
  matrix_transformations: matrixTemplates,
  function_explorer: functionTemplates,
  gradient_descent: gradientTemplates,
  kmeans_clustering: kmeansTemplates,
};

/* ------------------------------ check evaluation ------------------------------ */

function approxTolerance(target: number, tolerance?: number): number {
  return Math.max(0.001, Math.max(1, Math.abs(target)) * (tolerance ?? 0.05));
}

function parameterComparable(value: ParamValue): number | null {
  return typeof value === 'number' ? value : Number.isFinite(Number(value)) && String(value).trim() !== '' ? Number(value) : null;
}

function evaluateCheck(check: ChallengeCheck, params: ParameterValues, result: SimulationResult): ChallengeCheckDetail {
  if (check.kind === 'dynamics') {
    const classification = classifyGradientDynamics({ ...params, ...(check.lossFunction ? { lossFunction: check.lossFunction } : {}) });
    const met = classification.regime === check.regime && (!check.lossFunction || classification.lossFunction === check.lossFunction);
    return {
      check: `verified dynamics = ${check.regime}`,
      met,
      current: `${classification.label}${check.lossFunction ? ` (${classification.lossLabel})` : ''}`,
      expected: `regime ${check.regime}`,
    };
  }
  if (check.kind === 'parameter') {
    const current = params[check.key];
    const numericCurrent = current === undefined ? null : parameterComparable(current);
    const numericTarget = parameterComparable(check.value);
    let met = false;
    if (check.comparator === 'equals') met = String(current) === String(check.value);
    else if (numericCurrent !== null && numericTarget !== null) {
      if (check.comparator === 'approx') met = Math.abs(numericCurrent - numericTarget) <= approxTolerance(numericTarget, check.tolerance);
      else if (check.comparator === 'atLeast') met = numericCurrent >= numericTarget - 1e-9;
      else met = numericCurrent <= numericTarget + 1e-9;
    }
    const expected =
      check.comparator === 'equals'
        ? `= ${String(check.value)}`
        : check.comparator === 'approx'
          ? `≈ ${String(check.value)}`
          : check.comparator === 'atLeast'
            ? `≥ ${String(check.value)}`
            : `≤ ${String(check.value)}`;
    return { check: `${check.key} ${expected}`, met, current: String(current ?? '—'), expected };
  }
  if (check.kind === 'measurementText') {
    const measurement = result.measurements.find((m) => m.label === check.label);
    const value = measurement?.value ?? '—';
    const met = value.toLowerCase().includes(check.includes.toLowerCase());
    return { check: `${check.label} includes "${check.includes}"`, met, current: value, expected: `contains ${check.includes}` };
  }
  const measurement = result.measurements.find((m) => m.label === check.label);
  const currentText = measurement ? `${measurement.value}${measurement.unit ? ' ' + measurement.unit : ''}` : '—';
  const numeric = measurement ? reading(measurement, check.unit) : null;
  let met = false;
  if (numeric !== null) {
    if (check.comparator === 'approx') met = Math.abs(numeric - check.target) <= approxTolerance(check.target, check.tolerance);
    else if (check.comparator === 'atLeast') met = numeric >= check.target - 1e-9;
    else met = numeric <= check.target + 1e-9;
  }
  const expected =
    check.comparator === 'approx'
      ? `≈ ${check.target}${check.tolerance ? ` (±${round(check.tolerance * 100, 1)}%)` : ''}`
      : check.comparator === 'atLeast'
        ? `≥ ${check.target}`
        : `≤ ${check.target}`;
  return { check: `${check.label} ${expected}${check.unit ? ` ${check.unit}` : ''}`, met, current: currentText, expected };
}

function evaluateTemplate(template: ChallengeTemplate, meta: RegisteredSimulation, params: ParameterValues, result: SimulationResult): ChallengeCheckResult {
  const ctx: TemplateContext = { meta, params, result };
  const details = template.checks(ctx).map((check) => evaluateCheck(check, params, result));
  return { met: details.length > 0 && details.every((detail) => detail.met), details };
}

/** Evaluates an adaptive challenge against a parameter set by recomputing with the engine. */
export function checkChallenge(challenge: AdaptiveChallenge, meta: RegisteredSimulation, params: ParameterValues): ChallengeCheckResult {
  let clean: ParameterValues;
  let result: SimulationResult;
  try {
    clean = sanitizeParams(meta, params).params;
    result = meta.compute(clean);
  } catch {
    return { met: false, details: [] };
  }
  const details = challenge.checks.map((check) => evaluateCheck(check, clean, result));
  return { met: details.length > 0 && details.every((detail) => detail.met), details };
}

function summariseChecks(checks: ChallengeCheck[]): string {
  return checks
    .map((check) => {
      if (check.kind === 'parameter') {
        const op = check.comparator === 'equals' ? '=' : check.comparator === 'approx' ? '≈' : check.comparator === 'atLeast' ? '≥' : '≤';
        return `${check.key} ${op} ${String(check.value)}`;
      }
      if (check.kind === 'measurementText') return `${check.label} contains “${check.includes}”`;
      if (check.kind === 'dynamics') return `verified dynamics = ${check.regime}`;
      const op = check.comparator === 'approx' ? '≈' : check.comparator === 'atLeast' ? '≥' : '≤';
      return `${check.label} ${op} ${check.target}${check.unit ? ` ${check.unit}` : ''}`;
    })
    .join('; ');
}

export interface AdaptiveChallengeInput {
  meta: RegisteredSimulation;
  params: ParameterValues;
  result?: SimulationResult;
  difficulty: Difficulty;
  profile?: LearnerProfile;
}

/**
 * Builds the next challenge for the active simulation. Priority:
 *  1. a challenge that directly targets an unresolved misconception;
 *  2. otherwise the tier suggested by difficulty and assessed understanding;
 *  3. within the tier, a challenge whose criteria are not already satisfied.
 */
export function buildAdaptiveChallenge(input: AdaptiveChallengeInput): AdaptiveChallenge {
  const { meta, difficulty } = input;
  const clean = sanitizeParams(meta, input.params).params;
  let result = input.result;
  if (!result) {
    try {
      result = meta.compute(clean);
    } catch {
      result = meta.compute(meta.defaultParams);
    }
  }
  const ctx: TemplateContext = { meta, params: clean, result };
  const profile = input.profile ?? emptyLearnerProfile();
  const understanding: UnderstandingSummary = assessUnderstanding(profile, meta.id);
  const lossKey = meta.id === 'gradient_descent' ? String(clean.lossFunction ?? 'quadratic') : undefined;
  const templates = (TEMPLATES[meta.id] ?? [])().filter((template) => (!template.loss || template.loss === lossKey) && (!template.available || template.available(ctx)));

  const focus = understanding.activeMisconceptions[0];
  let selected: ChallengeTemplate | undefined;
  let tier: ChallengeTier = 'foundation';
  let reason = 'Chosen from the deterministic challenge library for this simulation.';

  if (focus) {
    selected = templates.find((template) => template.focusMisconception === focus.id);
    if (selected) {
      tier = selected.tier;
      reason = `Targets a misconception from your prediction history: “${focus.myth}”.`;
    }
  }
  if (!selected) {
    if (understanding.recommendation === 'simplify' && difficulty !== 'advanced') tier = 'foundation';
    else if (difficulty === 'beginner') tier = 'foundation';
    else if (difficulty === 'advanced' || understanding.recommendation === 'stretch') tier = 'transfer';
    else tier = 'targeted';

    const inTier = templates.filter((template) => template.tier === tier);
    const completedIds = new Set(
      profile.challenges.filter((item) => item.simulationId === meta.id && item.completedAt).map((item) => item.id),
    );
    const notCompleted = inTier.filter((template) => !completedIds.has(`${meta.id}:${template.tier}:${template.key}`));
    // Prefer an uncompleted, not-yet-satisfied challenge; then any uncompleted;
    // then any unsatisfied; finally the first template of the tier.
    const notYetMetIn = (pool: ChallengeTemplate[]) => pool.find((template) => !evaluateTemplate(template, meta, clean, result).met);
    const picked =
      notYetMetIn(notCompleted) ??
      notCompleted[0] ??
      notYetMetIn(inTier) ??
      inTier[0] ??
      templates[0];
    const selectionReason =
      understanding.recommendation === 'simplify' && tier === 'foundation'
        ? 'Chosen at foundation level because recent predictions did not match the computed outcomes.'
        : tier === 'transfer'
          ? 'Chosen as a transfer challenge to stretch your reasoning beyond the current settings.'
          : tier === 'foundation'
            ? 'Chosen as a first guided step for this difficulty level.'
            : 'Chosen to match the intermediate difficulty and current settings.';
    selected = picked ?? selected;
    if (selected) reason = selectionReason;
  }

  const checks = selected.checks(ctx);
  const focusMisconception = selected.focusMisconception
    ? (() => {
        const [simId, indexText] = selected.focusMisconception.split(':');
        const misconception = meta.learning.misconceptions[Number(indexText)];
        return simId === meta.id && misconception
          ? { id: selected.focusMisconception, myth: misconception.myth, correction: misconception.truth }
          : undefined;
      })()
    : undefined;

  return {
    id: `${meta.id}:${selected.tier}:${selected.key}`,
    simulationId: meta.id,
    title: selected.title,
    tier: selected.tier,
    difficulty,
    prompt: selected.prompt,
    steps: selected.steps,
    hint: selected.hint(ctx),
    successCriteria: selected.successCriteria(ctx),
    checks,
    targetSummary: summariseChecks(checks),
    reason,
    focusMisconception,
    currentSnapshot: snapshot(ctx),
    understanding: {
      level: understanding.level,
      accuracy: understanding.accuracy,
      attempts: understanding.attempts,
      activeMisconceptions: understanding.activeMisconceptions.length,
    },
  };
}

/** Plain-text description of a challenge for the Copilot prompt. */
export function describeChallengeForPrompt(challenge: AdaptiveChallenge): object {
  return {
    id: challenge.id,
    title: challenge.title,
    tier: challenge.tier,
    reason: challenge.reason,
    prompt: challenge.prompt,
    steps: challenge.steps,
    hint: challenge.hint,
    successCriteria: challenge.successCriteria,
    deterministicChecks: challenge.targetSummary,
    note: 'This challenge and its criteria were generated deterministically from the engine. Present it as given; do not invent additional measurements or a different pass/fail rule.',
  };
}
