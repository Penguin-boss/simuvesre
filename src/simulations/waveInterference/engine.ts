import type {
  GraphSpec,
  Measurement,
  ParameterValues,
  SimulationResult,
} from '../types';

export interface WaveParams {
  amplitude1: number;
  amplitude2: number;
  frequency1: number;
  frequency2: number;
  waveSpeed: number;
  phaseDiff: number;
}

export type InterferenceKind = 'constructive' | 'destructive' | 'partial' | 'beats';

export interface WaveClassification {
  kind: InterferenceKind;
  label: string;
  detail: string;
  /** Beat frequency in Hz, or 0 when the frequencies match. */
  beatFrequency: number;
}

export interface WavePoint {
  x: number;
  y1: number;
  y2: number;
  sum: number;
}

export interface WaveData {
  params: WaveParams;
  domainLength: number;
  lambda1: number;
  lambda2: number;
  classification: WaveClassification;
}

export interface WaveResult extends SimulationResult {
  params: WaveParams;
  lambda1: number;
  lambda2: number;
  period1: number;
  period2: number;
  domainLength: number;
  classification: WaveClassification;
  resultantAmplitude: number | null;
  beatFrequency: number;
  spatialSamples: WavePoint[];
  graphs: GraphSpec[];
  data: WaveData;
}

const DEG = Math.PI / 180;

function assertParams(p: WaveParams): void {
  const entries: Array<[string, number]> = [
    ['amplitude1', p.amplitude1],
    ['amplitude2', p.amplitude2],
    ['frequency1', p.frequency1],
    ['frequency2', p.frequency2],
    ['waveSpeed', p.waveSpeed],
    ['phaseDiff', p.phaseDiff],
  ];
  for (const [name, value] of entries) {
    if (!Number.isFinite(value)) throw new RangeError(`Wave parameter "${name}" must be finite.`);
  }
  if (p.amplitude1 < 0 || p.amplitude2 < 0) throw new RangeError('Wave amplitudes cannot be negative.');
  if (p.frequency1 <= 0 || p.frequency2 <= 0) throw new RangeError('Frequencies must be positive.');
  if (p.waveSpeed <= 0) throw new RangeError('Wave speed must be positive.');
}

/** λ = v / f. Wavelength is always derived so v, f and λ stay consistent. */
export function wavelength(waveSpeed: number, frequency: number): number {
  if (!Number.isFinite(waveSpeed) || !Number.isFinite(frequency) || waveSpeed <= 0 || frequency <= 0) {
    throw new RangeError('Wave speed and frequency must be finite and positive.');
  }
  return waveSpeed / frequency;
}

/**
 * Resultant amplitude of two coherent waves: A = √(a₁² + a₂² + 2a₁a₂ cos φ),
 * with φ in radians. Valid only when both waves share the same frequency.
 */
export function resultantAmplitude(a1: number, a2: number, phaseRad: number): number {
  if (Math.abs(phaseRad % (2 * Math.PI)) === Math.PI) return Math.abs(a1 - a2);
  // Half-angle form avoids subtracting nearly equal large terms near cancellation.
  return Math.hypot(a1 - a2, 2 * Math.sqrt(a1) * Math.sqrt(a2) * Math.cos(phaseRad / 2));
}

function formatBeatFrequency(hz: number): string {
  return hz > 0 && hz < 0.005 ? hz.toExponential(2) : hz.toFixed(2);
}

export function interferenceState(p: WaveParams): WaveClassification {
  assertParams(p);
  const beatFrequency = Math.abs(p.frequency1 - p.frequency2);
  if (beatFrequency > 0) {
    return {
      kind: 'beats',
      label: 'Beats',
      detail: `At any fixed position, the envelope repeats at ${formatBeatFrequency(beatFrequency)} Hz, the difference between the two frequencies.`,
      beatFrequency,
    };
  }
  const phase = ((p.phaseDiff % 360) + 360) % 360;
  const equalAmplitudes = p.amplitude1 === p.amplitude2;
  if (phase === 0) {
    return {
      kind: 'constructive',
      label: 'Constructive interference',
      detail: 'The waves arrive in phase, so their displacements add to give the largest possible resultant amplitude.',
      beatFrequency: 0,
    };
  }
  if (phase === 180) {
    return {
      kind: 'destructive',
      label: equalAmplitudes ? 'Destructive interference' : 'Destructive interference (partial cancellation)',
      detail: equalAmplitudes
        ? 'The waves arrive exactly out of phase with equal amplitudes, so they cancel completely.'
        : 'The waves arrive out of phase, so they partially cancel; the larger amplitude sets the size of the leftover wave.',
      beatFrequency: 0,
    };
  }
  return {
    kind: 'partial',
    label: 'Partial interference',
    detail: 'The relative phase lies between reinforcement and cancellation, producing an intermediate resultant amplitude.',
    beatFrequency: 0,
  };
}

export function domainLengthFor(p: WaveParams): number {
  const maxLambda = Math.max(wavelength(p.waveSpeed, p.frequency1), wavelength(p.waveSpeed, p.frequency2));
  return Math.min(12, Math.max(4 * maxLambda, 4));
}

/**
 * Evaluate the two travelling waves and their superposition at time t.
 * y₁(x,t) = A₁ cos(k₁x − ω₁t), y₂(x,t) = A₂ cos(k₂x − ω₂t + φ).
 */
export function sampleWaves(p: WaveParams, t: number, count = 260): { points: WavePoint[]; domainLength: number } {
  assertParams(p);
  if (!Number.isFinite(t)) throw new RangeError('Time must be finite.');
  const lambda1 = wavelength(p.waveSpeed, p.frequency1);
  const lambda2 = wavelength(p.waveSpeed, p.frequency2);
  const k1 = (2 * Math.PI) / lambda1;
  const k2 = (2 * Math.PI) / lambda2;
  const w1 = 2 * Math.PI * p.frequency1;
  const w2 = 2 * Math.PI * p.frequency2;
  const phase = p.phaseDiff * DEG;
  const domainLength = domainLengthFor(p);
  const n = Math.max(2, Math.floor(count));
  const points: WavePoint[] = [];
  for (let i = 0; i < n; i += 1) {
    const x = (i / (n - 1)) * domainLength;
    const y1 = p.amplitude1 * Math.cos(k1 * x - w1 * t);
    const y2 = p.amplitude2 * Math.cos(k2 * x - w2 * t + phase);
    points.push({ x, y1, y2, sum: y1 + y2 });
  }
  return { points, domainLength };
}

function measurement(label: string, value: string, unit?: string, hint?: string, tone?: Measurement['tone']): Measurement {
  return { label, value, unit, hint, tone };
}

export function simulateWaves(p: WaveParams): WaveResult {
  assertParams(p);
  const lambda1 = wavelength(p.waveSpeed, p.frequency1);
  const lambda2 = wavelength(p.waveSpeed, p.frequency2);
  const period1 = 1 / p.frequency1;
  const period2 = 1 / p.frequency2;
  const classification = interferenceState(p);
  const beatFrequency = classification.beatFrequency;
  const equalFrequency = beatFrequency === 0;
  const resultant = equalFrequency
    ? resultantAmplitude(p.amplitude1, p.amplitude2, p.phaseDiff * DEG)
    : null;
  const domainLength = domainLengthFor(p);
  // The chart is a t = 0 reference; the canvas samples the same model as time advances.
  const spatialSamples = sampleWaves(p, 0, 260).points;
  const graphSample = sampleWaves(p, 0, 180).points;
  const graphs: GraphSpec[] = [
    {
      id: 'wave-profile',
      title: 'Spatial profile at t = 0',
      description:
        'Snapshots of wave 1, wave 2 and their superposition along the x-axis. The canvas above evolves this profile in time.',
      xLabel: 'Position x (m)',
      yLabel: 'Displacement (m)',
      xUnit: 'm',
      yUnit: 'm',
      series: [
        { name: 'Wave 1', color: '#22D3EE', data: graphSample.map((pt) => ({ x: pt.x, y: pt.y1 })) },
        { name: 'Wave 2', color: '#8B5CF6', data: graphSample.map((pt) => ({ x: pt.x, y: pt.y2 })) },
        { name: 'Resultant', color: '#34D399', data: graphSample.map((pt) => ({ x: pt.x, y: pt.sum })) },
      ],
    },
  ];

  const measurements: Measurement[] = [
    measurement('Wavelength 1', lambda1.toFixed(2), 'm', 'λ₁ = v / f₁', 'accent'),
    measurement('Wavelength 2', lambda2.toFixed(2), 'm', 'λ₂ = v / f₂', 'violet'),
    measurement('Phase difference', `${(((p.phaseDiff % 360) + 360) % 360).toFixed(0)}`, '°', 'Initial phase offset at x = 0, t = 0; not the changing relative phase for unequal frequencies', 'neutral'),
    equalFrequency
      ? measurement('Resultant amplitude', (resultant ?? 0).toFixed(2), 'm', 'A = √(a₁² + a₂² + 2a₁a₂ cos φ)', 'success')
      : measurement('Resultant amplitude', 'Varies', '', `Envelope oscillates at ${formatBeatFrequency(beatFrequency)} Hz at a fixed position`, 'warning'),
    equalFrequency
      ? measurement('Beat frequency', '0.00', 'Hz', 'Only when f₁ ≠ f₂', 'neutral')
      : measurement('Beat frequency', formatBeatFrequency(beatFrequency), 'Hz', 'f_beat = |f₁ − f₂|', 'success'),
    measurement('Wave speed', p.waveSpeed.toFixed(2), 'm/s', 'Shared by both waves (same medium)', 'neutral'),
  ];

  let summary: string;
  if (classification.kind === 'beats') {
    summary = `The two frequencies are unequal, so the resultant amplitude is not constant. At any fixed position the envelope repeats at |f₁ − f₂| = ${formatBeatFrequency(beatFrequency)} Hz.`;
  } else if (classification.kind === 'constructive') {
    summary = `The waves are in phase, so they interfere constructively. With amplitudes ${p.amplitude1.toFixed(2)} m and ${p.amplitude2.toFixed(2)} m, the resultant amplitude is ${(resultant ?? 0).toFixed(2)} m.`;
  } else if (classification.kind === 'destructive') {
    summary = `The waves interfere destructively (${p.amplitude1 === p.amplitude2 ? 'complete cancellation' : 'partial cancellation'}): the ${p.amplitude1.toFixed(2)} m and ${p.amplitude2.toFixed(2)} m waves are 180° out of phase, leaving a resultant amplitude of ${(resultant ?? 0).toFixed(2)} m.`;
  } else {
    summary = `With a phase difference of ${(((p.phaseDiff % 360) + 360) % 360).toFixed(0)}°, the resultant amplitude is ${(resultant ?? 0).toFixed(2)} m, between |A₁ − A₂| and A₁ + A₂.`;
  }

  return {
    measurements,
    graphs,
    summary,
    valid: true,
    duration: Math.max(2 * Math.max(period1, period2), equalFrequency ? 0 : 1 / beatFrequency),
    data: { params: { ...p }, domainLength, lambda1, lambda2, classification } satisfies WaveData,
    params: { ...p },
    lambda1,
    lambda2,
    period1,
    period2,
    domainLength,
    classification,
    resultantAmplitude: resultant,
    beatFrequency,
    spatialSamples,
  };
}

/** Wrapper used by the registry after Zod has validated the parameters. */
export function computeWaves(params: ParameterValues): SimulationResult {
  return simulateWaves({
    amplitude1: Number(params.amplitude1),
    amplitude2: Number(params.amplitude2),
    frequency1: Number(params.frequency1),
    frequency2: Number(params.frequency2),
    waveSpeed: Number(params.waveSpeed),
    phaseDiff: Number(params.phaseDiff),
  });
}
