import type { Measurement, ParameterValues, SimulationResult } from '../simulations/types';
import type { RegisteredSimulation } from '../simulations/registry';
import { getLoss, type LossId } from '../simulations/gradientDescent/engine';
import { formatParamValue, paramsEqual, sanitizeParams } from './validation';
import { approximatelyEqual, convertUnit, normalizeUnit, parseMeasurementValue } from './quantity';

/**
 * Deterministic grounding helpers.
 *
 * The language model never calculates. This module builds the verified ledger
 * of computed measurements and parameter deltas that the Copilot prompt is
 * given, and audits numeric claims in a reply against that ledger.
 */

export type Direction = 'increase' | 'decrease' | 'unchanged';

export interface MeasurementDelta {
  label: string;
  unit?: string;
  baseline: string;
  current: string;
  changed: boolean;
  direction?: Direction;
  numericDelta?: number;
  percentChange?: number;
}

export interface ParameterChange {
  key: string;
  label: string;
  unit?: string;
  before: string;
  after: string;
}

export interface SimulationDigest {
  baselineParameters: ParameterValues;
  baselineSummary: string;
  parameterChanges: ParameterChange[];
  measurementDeltas: MeasurementDelta[];
  currentEvidence: NumericEvidence[];
  baselineEvidence: NumericEvidence[];
  /** Every number a grounded answer may quote, including derived ratios and percentages. */
  allowedNumbers: number[];
}

type EvidenceKind = 'setting' | 'engine reading' | 'exact undamped model (numerically evaluated)' | 'small-angle approximation' | 'undamped amplitude correction' | 'analytic property';
export interface NumericEvidence {
  label: string;
  value: string;
  unit?: string;
  kind: EvidenceKind;
}

/** Use the existing run's results, not a second formula or a worked example. */
export function verifiedRunNumbers(meta: RegisteredSimulation, params: ParameterValues, result: SimulationResult): NumericEvidence[] {
  const readings: NumericEvidence[] = result.measurements.map(({ label, value, unit }) => ({
    label, value, unit,
    kind: meta.id === 'simple_pendulum' && label === 'Small-angle period' ? 'small-angle approximation'
      : meta.id === 'simple_pendulum' && label === 'Undamped nonlinear period' ? 'exact undamped model (numerically evaluated)'
      : meta.id === 'simple_pendulum' && label === 'Amplitude correction' ? 'undamped amplitude correction'
      : 'engine reading',
  }));
  if (meta.id === 'gradient_descent' && params.lossFunction === 'quadratic') {
    readings.push({ label: 'Quadratic error factor', value: Math.abs(1 - Number(params.learningRate)).toPrecision(15), kind: 'analytic property' });
    readings.push({ label: 'Analytic minimum position', value: String(getLoss(params.lossFunction as LossId).minimizers[0].x), kind: 'analytic property' });
  }
  return [...readings, ...meta.parameters.flatMap((spec): NumericEvidence[] => {
    const value = params[spec.key];
    return typeof value === 'number' && (!spec.visibleWhen || spec.visibleWhen(params))
      ? [{ label: spec.label, value: formatParamValue(spec, value), unit: spec.unit, kind: 'setting' }]
      : [];
  })];
}

export function describePendulumPeriod(params: ParameterValues, result: SimulationResult): string | undefined {
  const measured = result.measurements.find((m) => m.label === 'Measured period');
  const small = result.measurements.find((m) => m.label === 'Small-angle period');
  const exact = result.measurements.find((m) => m.label === 'Undamped nonlinear period');
  const correction = result.measurements.find((m) => m.label === 'Amplitude correction');
  if (!measured || !small || !exact || !correction) return undefined;
  const observation = measured.unit === 's'
    ? `The engine’s “Measured period” readout is ${measured.value} s, estimated from successive upward zero crossings of the simulated angle trace.`
    : 'The engine has no measured period for this run: the angle trace did not have enough successive upward zero crossings.';
  return `At the configured release angle of ${params.initialAngle}°, the small-angle approximation gives ${small.value} s. `
    + `The exact **undamped** nonlinear model (elliptic integral, evaluated numerically) gives ${exact.value} s, an amplitude correction of ${correction.value}% relative to the small-angle period. `
    + `${observation}${Number(params.damping) > 0 ? ' The amplitude correction is not a damping correction.' : ''}`;
}

function collectNumbers(text: string, sink: number[]): void {
  const matches = text.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi);
  if (!matches) return;
  for (const match of matches) {
    const value = Number(match.replace(/[−–]/g, '-'));
    if (Number.isFinite(value)) sink.push(value);
  }
}

function formatValueForChange(spec: RegisteredSimulation['parameters'][number], value: unknown): string {
  if (typeof value === 'number') return `${formatParamValue(spec, value)}${spec.unit ? ' ' + spec.unit : ''}`;
  return String(value);
}

function directionOf(delta: number, epsilon: number): Direction {
  if (Math.abs(delta) <= epsilon) return 'unchanged';
  return delta > 0 ? 'increase' : 'decrease';
}

/**
 * Builds the deterministic baseline comparison for a run. `baseline` defaults
 * to the simulation's default parameters; pass the previous run's parameters
 * to describe the effect of a specific change.
 */
export function buildSimulationDigest(
  meta: RegisteredSimulation,
  params: ParameterValues,
  result: SimulationResult,
  options: { baseline?: ParameterValues } = {},
): SimulationDigest {
  const current = sanitizeParams(meta, params).params;
  const baselineParams = sanitizeParams(meta, options.baseline ?? meta.defaultParams).params;

  let baselineResult: SimulationResult | null = null;
  try {
    baselineResult = meta.compute(baselineParams);
  } catch {
    baselineResult = null;
  }

  const parameterChanges: ParameterChange[] = [];
  for (const spec of meta.parameters) {
    if (spec.visibleWhen && !spec.visibleWhen(current) && !spec.visibleWhen(baselineParams)) continue;
    if (current[spec.key] === baselineParams[spec.key]) continue;
    parameterChanges.push({
      key: spec.key,
      label: spec.label,
      unit: spec.unit,
      before: formatValueForChange(spec, baselineParams[spec.key]),
      after: formatValueForChange(spec, current[spec.key]),
    });
  }

  const baselineByLabel = new Map<string, Measurement>();
  for (const measurement of baselineResult?.measurements ?? []) baselineByLabel.set(measurement.label, measurement);

  const measurementDeltas: MeasurementDelta[] = result.measurements.map((measurement) => {
    const base = baselineByLabel.get(measurement.label);
    const baseValue = base ? parseMeasurementValue(base.value) : null;
    const currentValue = parseMeasurementValue(measurement.value);
    let changed = false;
    let direction: Direction | undefined;
    let numericDelta: number | undefined;
    let percentChange: number | undefined;
    if (baseValue !== null && currentValue !== null) {
      numericDelta = currentValue - baseValue;
      const epsilon = Math.max(1e-6, Math.abs(baseValue) * 1e-4);
      direction = directionOf(numericDelta, epsilon);
      changed = direction !== 'unchanged';
      if (baseValue !== 0) percentChange = (numericDelta / Math.abs(baseValue)) * 100;
      numericDelta = Number(numericDelta.toPrecision(8));
      if (percentChange !== undefined) percentChange = Number(percentChange.toPrecision(6));
    } else if (base) {
      changed = base.value !== measurement.value;
      if (changed) direction = undefined;
    }
    return {
      label: measurement.label,
      unit: measurement.unit,
      baseline: base?.value ?? 'not available',
      current: measurement.value,
      changed,
      direction,
      numericDelta,
      percentChange,
    };
  });

  // Build the verified number set: measured values, both parameter states,
  // engine summaries, and derived ratios/percent differences between measurements.
  const allowed: number[] = [];
  const measurementNumbers: number[] = [];
  const push = (value: number) => {
    if (Number.isFinite(value) && Math.abs(value) < 1e15) allowed.push(value);
  };
  for (const measurement of [...result.measurements, ...(baselineResult?.measurements ?? [])]) {
    const parsed = parseMeasurementValue(measurement.value);
    if (parsed !== null) {
      push(parsed);
      measurementNumbers.push(parsed);
    }
    collectNumbers(measurement.value, allowed);
    if (measurement.hint) collectNumbers(measurement.hint, allowed);
  }
  for (const value of [...Object.values(current), ...Object.values(baselineParams)]) {
    if (typeof value === 'number') push(value);
    else collectNumbers(String(value), allowed);
  }
  collectNumbers(result.summary, allowed);
  if (baselineResult) collectNumbers(baselineResult.summary, allowed);
  for (const change of parameterChanges) {
    collectNumbers(change.before, allowed);
    collectNumbers(change.after, allowed);
  }
  const unique = [...new Set(measurementNumbers)].slice(0, 12);
  for (let i = 0; i < unique.length; i++) {
    for (let j = 0; j < unique.length; j++) {
      if (i === j) continue;
      const a = unique[i];
      const b = unique[j];
      if (b !== 0) push(Number((a / b).toPrecision(6)));
      if (Math.abs(b) > 1e-12) push(Number((((a - b) / Math.abs(b)) * 100).toPrecision(6)));
      push(Number((a + b).toPrecision(8)));
      push(Number(Math.abs(a - b).toPrecision(8)));
    }
  }

  return {
    baselineParameters: baselineParams,
    baselineSummary: baselineResult?.summary ?? 'The default run could not be computed.',
    parameterChanges,
    measurementDeltas,
    currentEvidence: verifiedRunNumbers(meta, current, result),
    baselineEvidence: baselineResult ? verifiedRunNumbers(meta, baselineParams, baselineResult) : [],
    allowedNumbers: [...new Set(allowed)],
  };
}

export interface GroundingAudit {
  ok: boolean;
  checked: number;
  unverified: string[];
}

/** Units that denote a physical measurement rather than an explanatory angle or ratio. */
const AUDITED_UNIT_RE = /(?<![A-Za-z0-9])(-?\d+(?:\.\d+)?(?:\s*[×x*]\s*10\s*(?:\^|\*\*)?\s*[⁻\-]?[⁰¹²³⁴⁵⁶⁷⁸⁹0-9]+)?)\s*(mj\/kg|km\/s|m\/s²|m\/s2|m\/s|khz|hz|kg|j|ms|s|m|h)(?![A-Za-z0-9])/gi;

const SUPERSCRIPTS: Record<string, string> = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-' };

function expandTokenNumber(text: string): number[] {
  let cleaned = text.replace(/[−–]/g, '-');
  cleaned = cleaned.replace(/10([⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_all, sup: string) => `10^${[...sup].map((ch) => SUPERSCRIPTS[ch] ?? ch).join('')}`);
  cleaned = cleaned.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]/g, (ch) => SUPERSCRIPTS[ch] ?? ch);
  const sci = /^(-?\d+(?:\.\d+)?)\s*[×x*]\s*10\s*\^?\s*([+-]?\d+)/i.exec(cleaned);
  if (sci) {
    const base = Number(sci[1]);
    const exp = Number(sci[2]);
    return Number.isFinite(base) && Number.isFinite(exp) ? [base, base * 10 ** exp] : [];
  }
  const value = Number(cleaned.replace(/,/g, ''));
  return Number.isFinite(value) ? [value] : [];
}

/**
 * Audits measurement-like numeric claims in a model answer against the
 * verified digest. Numbers without a physical unit (ratios, counts, angles)
 * are not audited, so legitimate qualitative reasoning is never blocked.
 */
export function auditNumericClaims(answer: string, digest: SimulationDigest | null | undefined): GroundingAudit {
  if (!digest) return { ok: true, checked: 0, unverified: [] };
  const unverified: string[] = [];
  let checked = 0;
  AUDITED_UNIT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = AUDITED_UNIT_RE.exec(answer)) !== null) {
    checked++;
    const rawNumber = match[1];
    const unit = match[2].toLowerCase().replace('m/s2', 'm/s²');
    const displayUnit: Record<string, string> = { j: 'J', hz: 'Hz', khz: 'kHz', 'mj/kg': 'MJ/kg' };
    const candidates = expandTokenNumber(rawNumber);
    const token = `${rawNumber.replace(/\s+/g, ' ').trim()} ${displayUnit[unit] ?? unit}`;
    const verified = candidates.some((value) => digest.allowedNumbers.some((allowed) => approximatelyEqual(value, allowed, 0.006)));
    if (!verified && !unverified.includes(token)) unverified.push(token);
  }
  return { ok: unverified.length === 0, checked, unverified: unverified.slice(0, 5) };
}

/** The uncertainty note appended when unverified figures are detected. */
export function groundingWarning(unverified: string[]): string | undefined {
  if (unverified.length === 0) return undefined;
  return `Some quoted figures (${unverified.join(', ')}) could not be traced to the engine's computed measurements in this run and should not be treated as verified results.`;
}

/** Compact list of measurement deltas used in the Copilot prompt. */
export function describeDigestForPrompt(digest: SimulationDigest): object {
  return {
    baselineParameters: digest.baselineParameters,
    baselineSummary: digest.baselineSummary,
    parameterChanges: digest.parameterChanges,
    measurementDeltas: digest.measurementDeltas,
    note: 'Every value in measurementDeltas and baselineSummary was computed deterministically by the simulation engine for this run.',
  };
}

const CLAIM_NUMBER = /(?<![\p{L}\p{N}_.])([+\-−]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:e[+\-−]?\d+|\s*[×x*]\s*10\s*(?:\^|\*\*)?\s*[+\-−⁻]?[\d⁰¹²³⁴⁵⁶⁷⁸⁹]+)?)(?:\s*(MJ\/kg|m\/s(?:\^?2|²)|km\/s|cm\/s|m\/s|s⁻¹|s\^?-1|kHz|Hz|kilograms?|kg|grams?|g|joules?|J|milliseconds?|ms|seconds?|secs?|minutes?|min|hours?|hrs?|s|h|kilomet(?:er|re)s?|centimet(?:er|re)s?|met(?:er|re)s?|km|cm|mm|m|degrees?|deg|radians?|rad|°|%|percent(?:age points?)?)(?![\p{L}\p{N}_]))?/giu;

const evidenceAliases: Record<string, string[]> = {
  'Measured period': ['measured period', 'readout period', 'simulated period', 'observed period', 'period'],
  'Small-angle period': ['small-angle period', 'small-angle approximation', 'small-angle formula', 'linearized period', 'T₀', 'T_0'],
  'Undamped nonlinear period': ['exact undamped nonlinear period', 'exact period', 'nonlinear period', 'elliptic period', 'undamped period', 'elliptic result'],
  'Amplitude correction': ['amplitude correction', 'nonlinear correction', 'period correction', 'amplitude shift'],
  'Energy retained': ['energy retained', 'retained energy', 'energy retention', 'retained', 'remains'],
  'Initial angle': ['initial angle', 'release angle', 'angle', 'release'],
  'Damping coefficient': ['damping coefficient', 'damping'],
  'Gravitational acceleration': ['gravitational acceleration', 'gravity', 'g'],
  'Bob mass': ['bob mass', 'mass'],
  'Length': ['length', 'L'],
  'Learning rate η': ['learning rate η', 'learning rates', 'learning rate', 'η'],
  'Starting position x₀': ['starting position', 'initial position', 'x₀', 'x_0'],
  'Maximum iterations': ['maximum iterations', 'max iterations', 'iteration budget', 'iteration limit'],
  'Iterations run': ['iterations run', 'iterations', 'updates', 'steps taken'],
  'Final loss f(x)': ['final loss f(x)', 'final loss', 'loss at the final iterate'],
  'Quadratic error factor': ['quadratic error factor', 'error factor', 'contracts by'],
  'Analytic minimum position': ['approach x', 'minimum at x', 'minimum x'],
};

function claimUnit(unit: string): string {
  if (/^percent/i.test(unit)) return '%';
  if (/^joules?$/i.test(unit)) return 'j';
  if (/^grams?$/i.test(unit)) return 'g';
  if (/^milliseconds?$/i.test(unit)) return 'ms';
  if (/^centimet(?:er|re)s?$/i.test(unit)) return 'cm';
  if (unit === 's^-1') return 's-1';
  return normalizeUnit(unit);
}

function numberAsWritten(text: string): number {
  const raw = text.replace(/,/g, '').replace(/−/g, '-').replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]/g, (c) => SUPERSCRIPTS[c]);
  const parts = raw.split(/\s*[×x*]\s*10\s*(?:\^|\*\*)?\s*/i);
  return parts.length === 2 ? Number(parts[0]) * 10 ** Number(parts[1]) : Number(raw);
}

function nearestEvidenceLabel(text: string, before: boolean, evidence: readonly NumericEvidence[]): string | undefined {
  let found: { label: string; distance: number; length: number } | undefined;
  for (const { label } of evidence) {
    for (const alias of evidenceAliases[label] ?? [label]) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      for (const match of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'giu'))) {
        const distance = before ? text.length - match.index - match[0].length : match.index;
        if (!found || distance < found.distance || (distance === found.distance && alias.length > found.length)) {
          found = { label, distance, length: alias.length };
        }
      }
    }
  }
  return found?.label;
}

/**
 * Conservative gate for model prose. Units, named readings, and run scope must
 * agree; never authorize a number merely because it appears somewhere in a run.
 * App-authored equations may be quoted exactly; arbitrary LaTeX is not exempt.
 */
export function hasUnsupportedNumbers(
  text: string,
  current: readonly NumericEvidence[],
  options: { baseline?: readonly NumericEvidence[]; comparisonB?: readonly NumericEvidence[]; formulas?: readonly string[]; settingsOnly?: boolean } = {},
): boolean {
  let normalized = text.replace(/\|\s*1\s*[−-]\s*η\s*\|\s*=/g, 'quadratic error factor =');
  for (const latex of options.formulas ?? []) normalized = normalized.replaceAll(latex, ' ');
  normalized = normalized.replace(/(?:\$|\\\(|\\\)|\\,|\\;|\\ |[*`_]{2,}|`)/g, ' ').replace(/\\(?:text|mathrm)\{([^{}]+)\}/g, '$1')
    .replace(/\\times/g, '×').replace(/\\%/g, '%').replace(/\^\{([+\-]?\d+)\}/g, '^$1')
    .replace(/\\circ/g, '°').replace(/[{}]/g, ' ').replace(/^\s*\d+[.)]\s+/gm, '');
  // Keep all quantities within a clause, but never borrow a label or scope
  // from previous sentences. In particular, a trailing unit can cover a range.
  for (const clause of normalized.split(/(?<=[.!?])\s+(?!\d)|\n+|;/)) {
    const tokens = [...clause.matchAll(CLAIM_NUMBER)];
    for (const [index, token] of tokens.entries()) {
      const [, raw, unit = ''] = token;
      const before = clause.slice(0, token.index).trimEnd();
      const after = clause.slice(token.index + token[0].length);
      const sincePrevious = index ? clause.slice(tokens[index - 1].index + tokens[index - 1][0].length, token.index) : before;
      const nextBoundary = tokens[index + 1]?.index ?? clause.length;
      const localAfter = clause.slice(token.index + token[0].length, nextBoundary);
      const baseline = options.baseline;
      const usesBaseline = /\b(?:baseline|default|previous|run\s+a|side\s+a)\b/i.test(sincePrevious + localAfter);
      const usesCurrent = /\b(?:current|configured|this run|run\s+b|side\s+b)\b/i.test(sincePrevious + localAfter);
      const arrow = /^\s*(?:→|->|to\b)/.test(after) && index + 1 < tokens.length;
      const sideB = /\b(?:run\s+b|side\s+b|configuration\s+b)\b/i.test(sincePrevious + localAfter);
      const pool = sideB && options.comparisonB ? options.comparisonB
        : baseline && !usesCurrent && (usesBaseline || arrow) ? baseline : current;
      const suffixUnit = unit || (arrow ? tokens[index + 1][2] : '') || '';
      const inheritedLabel = index > 0 && /^\s*(?:→|->|to\b|and\b|with\b|vs\.?)/.test(sincePrevious);
      const slot = nearestEvidenceLabel(sincePrevious.slice(-90), true, pool)
        ?? nearestEvidenceLabel(localAfter.slice(0, 35), false, pool)
        ?? (inheritedLabel ? nearestEvidenceLabel(before.slice(-90), true, pool) : undefined);
      const parsed = numberAsWritten(raw);
      const explicitlyScoped = /\b(?:run|side|configuration)\s+[ab]\b/i.test(sincePrevious + localAfter);
      const eligible = options.comparisonB && options.settingsOnly && !explicitlyScoped ? [...pool, ...options.comparisonB] : pool;
      // In planner comparisons, an unlabelled rate following a colon or a
      // conjunction can refer back to the explicitly named rate family.
      const implicitRate = options.settingsOnly && options.comparisonB && !suffixUnit && /^\s+(?:contracts?|converges?|oscillates?|overshoots?)\b/i.test(localAfter);
      const candidates = eligible.filter((entry) => (entry.label === slot || implicitRate && entry.label === 'Learning rate η')
        && (!options.settingsOnly || entry.kind === 'setting' || entry.kind === 'analytic property'));
      const hypothetical = /\b(?:if|suppose|were|hypothetically)\b/i.test(clause)
        && /\b(?:would|will|could|should|predict|expect)\b/i.test(before);
      const verified = candidates.some(({ value, unit: evidenceUnit, kind }) => {
        if (hypothetical && kind !== 'setting') return false;
        // Inequality readouts are bounds, not point estimates.
        if (/^\s*[<>≤≥]/.test(value) && !/[<>≤≥]\s*$/.test(before)) return false;
        if (!/^[-+−]?(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim().replace(/^[<>≤≥]\s*/, ''))) return false;
        const reading = parseMeasurementValue(value);
        if (reading === null || !Number.isFinite(parsed)) return false;
        const from = claimUnit(evidenceUnit ?? '');
        const to = claimUnit(suffixUnit);
        const displayed = !to || from === to ? reading : convertUnit(reading, from, to);
        if (displayed === undefined) return false;
        // Rounding is allowed only to precision actually expressed; never
        // accept more digits or a blanket relative tolerance across readings.
        const literal = raw.replace(/,/g, '');
        if (Math.abs(displayed - parsed) <= Number.EPSILON * Math.max(1, Math.abs(parsed)) * 8) return true;
        const places = /\.(\d+)$/.exec(literal)?.[1].length;
        return kind !== 'setting' && /\b(?:about|roughly|approximately|rounded)\b|[≈~]/i.test(sincePrevious)
          && places !== undefined && places < 12 && Number(displayed.toFixed(places)) === parsed;
      });
      if (!verified) return true;
    }
  }
  return false;
}

export function asksAboutPendulumCorrection(question: string): boolean {
  return /\b(?:amplitude correction|nonlinear correction|period correction|elliptic|small[- ]angle|exact (?:period|solution|formula))\b/i.test(question);
}

export function removeUnsupportedNumericProse(text: string, isUnsupported: (sentence: string) => boolean): string {
  const repaired = text.split('\n').map((line) => line.split(/(?<=[.!?;])\s+/).filter((sentence) => !isUnsupported(sentence)).join(' '))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim().replace(/;$/, '.');
  return isUnsupported(repaired) ? '' : repaired;
}

export { paramsEqual };
