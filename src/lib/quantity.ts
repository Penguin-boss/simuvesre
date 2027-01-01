/**
 * Deterministic quantity extraction for natural-language experiment prompts.
 *
 * Parses numbers written in plain, decimal, comma-grouped and scientific
 * notation, attaches the unit that follows them (if it is a known unit) and
 * converts between units of the same dimension. No code is ever generated or
 * evaluated from user text.
 */

export type UnitDimension = 'length' | 'time' | 'mass' | 'angle' | 'frequency' | 'speed' | 'acceleration' | 'rate' | 'fraction';

export interface Quantity {
  /** Numeric value as written, after expanding scientific notation (e.g. 2 × 10^7 → 2e7). */
  value: number;
  /** Normalised unit token ('' when no unit follows). */
  unit: string;
  /** Unit dimension when the unit is recognised. */
  dimension?: UnitDimension;
  /** Value converted to the canonical SI-like unit of its dimension. */
  canonical?: number;
  raw: string;
  start: number;
  end: number;
  index: number;
}

interface UnitDef {
  dimension: UnitDimension;
  /** Multiplier to the canonical unit: m, s, kg, degrees, Hz, m/s, m/s², s⁻¹, 1. */
  factor: number;
}

const UNITS: Record<string, UnitDef> = {
  m: { dimension: 'length', factor: 1 },
  cm: { dimension: 'length', factor: 0.01 },
  mm: { dimension: 'length', factor: 0.001 },
  km: { dimension: 'length', factor: 1000 },
  s: { dimension: 'time', factor: 1 },
  ms: { dimension: 'time', factor: 0.001 },
  min: { dimension: 'time', factor: 60 },
  h: { dimension: 'time', factor: 3600 },
  kg: { dimension: 'mass', factor: 1 },
  g: { dimension: 'mass', factor: 0.001 },
  '°': { dimension: 'angle', factor: 1 },
  rad: { dimension: 'angle', factor: 180 / Math.PI },
  hz: { dimension: 'frequency', factor: 1 },
  khz: { dimension: 'frequency', factor: 1000 },
  'm/s': { dimension: 'speed', factor: 1 },
  'km/s': { dimension: 'speed', factor: 1000 },
  'cm/s': { dimension: 'speed', factor: 0.01 },
  'm/s2': { dimension: 'acceleration', factor: 1 },
  's-1': { dimension: 'rate', factor: 1 },
  '%': { dimension: 'fraction', factor: 0.01 },
};

/** Unit spellings ordered longest-first so "m/s" wins over "m". */
const UNIT_CANDIDATES = [
  'm/s^2', 'm/s²', 'm/s2', 'm/s', 'km/s', 'cm/s', 'kilometres', 'kilometers', 'kilometre', 'kilometer',
  'metres', 'metre', 'meters', 'meter', 'kilograms', 'kilogram', 'km', 'cm', 'mm', 'khz', 'hz',
  'minutes', 'minute', 'mins', 'min', 'hours', 'hour', 'hrs', 'hr', 'h',
  'seconds', 'second', 'secs', 'sec', 'ms', 's⁻¹', 's-1', '1/s',
  'kg', 'g', '%', '°', 'º', 'degrees', 'degree', 'deg', 'radians', 'radian', 'rad',
  'm', 's',
];

function normaliseUnitToken(raw: string): string {
  const token = raw.trim().toLowerCase().replace(/μ|µ/g, 'u').replace(/º/g, '°').replace(/\s+/g, '');
  if (token === 'm/s^2' || token === 'm/s²' || token === 'm/s2') return 'm/s2';
  if (token === 's⁻¹' || token === 's-1' || token === '1/s') return 's-1';
  if (token === 'degrees' || token === 'degree' || token === 'deg' || token === '°') return '°';
  if (token === 'radians' || token === 'radian' || token === 'rad') return 'rad';
  if (token === 'hours' || token === 'hour' || token === 'hrs' || token === 'hr' || token === 'h') return 'h';
  if (token === 'minutes' || token === 'minute' || token === 'mins' || token === 'min') return 'min';
  if (token === 'seconds' || token === 'second' || token === 'secs' || token === 'sec' || token === 's') return 's';
  if (token === 'metres' || token === 'metre' || token === 'meters' || token === 'meter') return 'm';
  if (token === 'kilometres' || token === 'kilometers' || token === 'kilometre' || token === 'kilometer') return 'km';
  if (token === 'kilograms' || token === 'kilogram') return 'kg';
  return token;
}

export function normalizeUnit(raw: string): string {
  return normaliseUnitToken(raw);
}

export function dimensionOf(unit: string): UnitDimension | undefined {
  return UNITS[normaliseUnitToken(unit)]?.dimension;
}

/** Canonical value of a quantity in the base unit of its dimension (m, s, kg, °, Hz, m/s, m/s², s⁻¹, 1). */
export function canonicalValue(quantity: Quantity): number | undefined {
  const def = UNITS[quantity.unit];
  return def ? quantity.value * def.factor : undefined;
}

/** Converts a value from one unit to another of the same dimension. */
export function convertUnit(value: number, fromUnit: string, toUnit: string): number | undefined {
  const from = UNITS[normaliseUnitToken(fromUnit)];
  const to = UNITS[normaliseUnitToken(toUnit)];
  if (!from || !to || from.dimension !== to.dimension) return undefined;
  return (value * from.factor) / to.factor;
}

function readUnitAt(text: string, position: number): { raw: string; end: number } | null {
  const rest = text.slice(position);
  const lead = /^\s*/.exec(rest)?.[0].length ?? 0;
  const afterSpace = rest.slice(lead);
  for (const candidate of UNIT_CANDIDATES) {
    if (afterSpace.slice(0, candidate.length).toLowerCase() !== candidate) continue;
    const next = afterSpace[candidate.length] ?? '';
    const symbolic = candidate === '%' || candidate === '°' || candidate === 'º' || candidate === 's⁻¹' || candidate === 'm/s²';
    // Alphabetic units need a boundary so "2 mass" does not become "2 m".
    if (!symbolic && /[A-Za-z0-9_]/.test(next)) continue;
    return { raw: candidate, end: position + lead + candidate.length };
  }
  return null;
}

const NUMBER_RE = /(?<![A-Za-z0-9_.])-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*(?:[×*]|x)\s*10\s*(?:\^|\*\*)?\s*([+-]?\d+))?/g;

/**
 * Extracts every numeric quantity with its optional trailing unit.
 * Scientific forms like "2 × 10^7 m" are expanded to 2e7 m.
 */
export function parseQuantities(text: string): Quantity[] {
  const quantities: Quantity[] = [];
  NUMBER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NUMBER_RE.exec(text)) !== null) {
    const rawNumber = match[0];
    let numericText = rawNumber.split(/[×*x]\s*10\s*/)[0];
    numericText = numericText.replace(/,/g, '');
    const base = Number(numericText);
    if (!Number.isFinite(base)) continue;
    const exponent = match[1] !== undefined ? Number(match[1]) : 0;
    if (!Number.isFinite(exponent)) continue;
    const value = base * 10 ** exponent;
    if (!Number.isFinite(value)) continue;
    const unitInfo = readUnitAt(text, match.index + rawNumber.length);
    const unit = unitInfo ? normaliseUnitToken(unitInfo.raw) : '';
    const def = UNITS[unit];
    const quantity: Quantity = {
      value,
      unit,
      dimension: def?.dimension,
      canonical: def ? value * def.factor : undefined,
      raw: text.slice(match.index, unitInfo ? unitInfo.end : match.index + rawNumber.length),
      start: match.index,
      end: unitInfo ? unitInfo.end : match.index + rawNumber.length,
      index: quantities.length,
    };
    quantities.push(quantity);
  }
  return quantities;
}

/** Reads the numeric portion of a formatted engine measurement ("2.849 s", "−9.962", "<0.001"). */
export function parseMeasurementValue(value: string): number | null {
  const cleaned = value.replace(/[−–]/g, '-').replace(/,/g, '');
  const match = /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/i.exec(cleaned);
  if (!match) return null;
  const number = Number(match[0]);
  return Number.isFinite(number) ? number : null;
}

/** True when the two values agree within a relative and absolute tolerance. */
export function approximatelyEqual(a: number, b: number, tolerance = 0.005): boolean {
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= Math.max(0.005, tolerance * scale);
}
