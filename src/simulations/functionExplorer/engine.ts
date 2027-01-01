import type { GraphSpec, Measurement, SeriesPoint, SimulationResult } from '../types';
import { compileExpression, validateExpression, type CompiledExpression, type Scope } from './parser';

export type FunctionFamily = 'sine' | 'quadratic' | 'cubic' | 'exponential' | 'custom';

export interface FunctionParams {
  family: FunctionFamily;
  expression: string;
  a: number;
  b: number;
  c: number;
  d: number;
  domainMin: number;
  domainMax: number;
  x0: number;
}

export interface FunctionSample {
  x: number;
  /** NaN where the function is undefined at this sample. */
  f: number;
  /** Two-sided numeric derivative; NaN where it cannot be estimated. */
  df: number;
}

export interface FunctionData {
  params: FunctionParams;
  resolvedExpression: string;
  samples: FunctionSample[];
  plotSamples: FunctionSample[];
  stationaryMarkers: SeriesPoint[];
  tangent: SeriesPoint[];
  roots: number[];
  criticalPoints: number[];
  x0Used: number;
  fx: number;
  dfx: number;
  integral: number | null;
  integralFrom: number;
  integralTo: number;
  yDomain: [number, number];
  xDomain: [number, number];
  familyLabel: string;
}

export interface FunctionResult extends SimulationResult {
  data: FunctionData;
  roots: number[];
  criticalPoints: number[];
}

export const FAMILY_LABELS: Record<FunctionFamily, string> = {
  sine: 'Trigonometric',
  quadratic: 'Quadratic',
  cubic: 'Cubic polynomial',
  exponential: 'Exponential',
  custom: 'Custom safe expression',
};

export function expressionForFamily(p: Pick<FunctionParams, 'family' | 'expression' | 'a' | 'b' | 'c' | 'd'>): string {
  switch (p.family) {
    case 'quadratic':
      return `a*x^2 + b*x + c`;
    case 'cubic':
      return `a*x^3 + b*x^2 + c*x + d`;
    case 'sine':
      return `a*sin(b*x + c) + d`;
    case 'exponential':
      return `a*exp(b*x) + c`;
    case 'custom':
      return p.expression;
    default:
      return `a*x^2 + b*x + c`;
  }
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function dedupe(values: number[], tolerance: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const value of sorted) {
    if (!Number.isFinite(value)) continue;
    if (out.length === 0 || Math.abs(value - out[out.length - 1]) > tolerance) out.push(value);
  }
  return out;
}

function bisect(fn: (x: number) => number, lo: number, hi: number, iterations = 60): number | null {
  let fLo = fn(lo);
  const fHi = fn(hi);
  if (!Number.isFinite(fLo) || !Number.isFinite(fHi)) return null;
  if (fLo === 0) return lo;
  if (fHi === 0) return hi;
  if (Math.sign(fLo) === Math.sign(fHi)) return null;
  let a = lo;
  let b = hi;
  for (let i = 0; i < iterations; i += 1) {
    const mid = 0.5 * (a + b);
    const fMid = fn(mid);
    if (!Number.isFinite(fMid)) return null;
    if (fMid === 0 || mid === a || mid === b) return mid;
    if (Math.sign(fLo) !== Math.sign(fMid)) {
      b = mid;
    } else {
      a = mid;
      fLo = fMid;
    }
  }
  return 0.5 * (a + b);
}

/** Golden-section minimisation of |fn| over [lo, hi]. */
function minimiseAbs(fn: (x: number) => number, lo: number, hi: number, iterations = 48): { x: number; value: number } {
  const phi = (Math.sqrt(5) - 1) / 2;
  let a = lo;
  let b = hi;
  let c = b - phi * (b - a);
  let d = a + phi * (b - a);
  const absAt = (x: number) => {
    const v = fn(x);
    return Number.isFinite(v) ? Math.abs(v) : Number.POSITIVE_INFINITY;
  };
  let fc = absAt(c);
  let fd = absAt(d);
  for (let i = 0; i < iterations; i += 1) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - phi * (b - a);
      fc = absAt(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + phi * (b - a);
      fd = absAt(d);
    }
  }
  const x = 0.5 * (a + b);
  return { x, value: absAt(x) };
}

/** Find numerical zeros. A sign change alone is not evidence of a zero across a jump. */
function scanZeros(points: SeriesPoint[], fn: (x: number) => number, residualTol: number): number[] {
  const zeros: number[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const cur = points[i];
    const prev = points[i - 1];
    const next = points[i + 1];
    if (!Number.isFinite(cur.y)) continue;
    const left = Number.isFinite(prev?.y) ? prev : undefined;
    const right = Number.isFinite(next?.y) ? next : undefined;
    if (cur.y === 0 && (left?.y !== 0 || right?.y !== 0)) zeros.push(cur.x);
    if ((i === 0 && right && Math.abs(cur.y) < 1e-12 * Math.abs(right.y)) ||
        (i === points.length - 1 && left && Math.abs(cur.y) < 1e-12 * Math.abs(left.y))) zeros.push(cur.x);
    if (left && cur.y !== 0 && left.y !== 0 && Math.sign(cur.y) !== Math.sign(left.y)) {
      const root = bisect(fn, left.x, cur.x);
      if (root !== null && Math.abs(fn(root)) <= residualTol * Math.max(Math.abs(left.y), Math.abs(cur.y))) zeros.push(root);
    }
    if (!left || !right || cur.y === 0) continue;
    const localScale = Math.max(Math.abs(left.y), Math.abs(right.y));
    if (Math.abs(cur.y) <= Math.min(Math.abs(left.y), Math.abs(right.y)) && Math.abs(cur.y) < localScale) {
      const best = minimiseAbs(fn, left.x, right.x);
      if (best.value <= residualTol * localScale) zeros.push(best.x);
    }
  }
  return zeros;
}

/** Probe denominators and other excluded operands on a finer grid than the plotted curve. */
function excludedPoints(compiled: CompiledExpression, scope: Scope, xs: number[]): number[] {
  const probes = new Map<number, SeriesPoint[]>();
  const excluded: number[] = [];
  xs.forEach((x, i) => {
    const value = compiled.evaluate({ ...scope, x }, (index, y) => {
      let series = probes.get(index);
      if (!series) {
        series = xs.map((x) => ({ x, y: Number.NaN }));
        probes.set(index, series);
      }
      series[i].y = y;
    });
    if (!Number.isFinite(value)) excluded.push(x);
  });
  for (const [index, series] of probes) {
    const operand = (x: number) => {
      let result = Number.NaN;
      compiled.evaluate({ ...scope, x }, (i, y) => { if (i === index) result = y; });
      return result;
    };
    excluded.push(...scanZeros(series, operand, 1e-10));
  }
  return dedupe(excluded, 8 * Number.EPSILON * Math.max(1, Math.abs(xs[0]), Math.abs(xs[xs.length - 1])));
}

function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const idx = clamp(q, 0, 1) * (values.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const t = idx - lo;
  return values[lo] * (1 - t) + values[hi] * t;
}

function displayValue(value: number): string {
  return Math.abs(value) >= 1e6 || (value !== 0 && Math.abs(value) < 0.00005) ? value.toExponential(4) : value.toFixed(4);
}

/**
 * Numerically evaluate f, f′, roots, critical points and the definite integral.
 * The engine only ever evaluates the expression through the safe parser.
 */
export function simulateFunction(params: FunctionParams): FunctionResult {
  const family = params.family;
  if (!['sine', 'quadratic', 'cubic', 'exponential', 'custom'].includes(family)) {
    throw new RangeError('Unknown function family.');
  }
  const a = Number(params.a);
  const b = Number(params.b);
  const c = Number(params.c);
  const d = Number(params.d);
  const xMin = Number(params.domainMin);
  const xMax = Number(params.domainMax);
  const requestedX0 = Number(params.x0);
  if (![a, b, c, d, xMin, xMax, requestedX0].every(Number.isFinite)) {
    throw new RangeError('Function parameters must all be finite.');
  }
  if (xMax - xMin < 0.05) throw new RangeError('Domain must have a width of at least 0.05.');
  if (xMax - xMin > 40) throw new RangeError('Domain width must not exceed 40.');
  const resolvedExpression = expressionForFamily({ family, expression: params.expression, a, b, c, d });
  const compiled: CompiledExpression = compileExpression(resolvedExpression);
  const scopeBase: Scope = { a, b, c, d };
  const f = (x: number): number => compiled.evaluate({ ...scopeBase, x });
  const span = xMax - xMin;
  const x0Used = clamp(requestedX0, xMin, xMax);

  const N = 500;
  const gridX = (i: number, n: number) => i === n ? xMax : xMin + (i / n) * span;
  const cuts = family === 'custom' ? excludedPoints(compiled, scopeBase,
    [...new Set([...Array.from({ length: 2 * N + 1 }, (_, i) => gridX(i, 2 * N)), x0Used])].sort((p, q) => p - q),
  ) : [];

  const df = (x: number): number => {
    // The exponential has an analytic slope. Differencing a large vertical
    // offset would round away the signal in the tails.
    if (family === 'exponential') return a === 0 || b === 0 ? 0 : a * b * Math.exp(b * x);
    const f0 = f(x);
    if (!Number.isFinite(f0)) return Number.NaN;
    const scale = Math.max(1, Math.abs(x));
    let h = 1e-5 * scale;
    for (const cut of cuts) h = Math.min(h, Math.abs(cut - x) / 2);
    if (h < 16 * Number.EPSILON * scale) return Number.NaN;
    const sides = (step: number) => {
      const lo = x - step;
      const hi = x + step;
      const fm = f(lo);
      const fp = f(hi);
      return { left: (f0 - fm) / (x - lo), right: (fp - f0) / (hi - x), central: (fp - fm) / (hi - lo) };
    };
    let coarse = sides(h);
    let fine = sides(h / 2);
    // Shrink the stencil near real-domain boundaries; never substitute a one-sided tangent.
    for (let i = 0; i < 8 && !Number.isFinite(coarse.central); i += 1) {
      h /= 2;
      coarse = fine;
      fine = sides(h / 2);
    }
    if (!Number.isFinite(coarse.central) || !Number.isFinite(fine.central)) return Number.NaN;
    const mismatch = Math.abs(fine.left - fine.right);
    const slopeScale = Math.max(Math.abs(fine.left), Math.abs(fine.right));
    const roundoff = 32 * Number.EPSILON * Math.abs(f0) / h;
    if (mismatch > 1e-3 * slopeScale + roundoff && mismatch > 0.75 * Math.abs(coarse.left - coarse.right) + roundoff) return Number.NaN;
    // Richardson refinement removes the O(h²) bias (notably at stationary inflections).
    return fine.central + (fine.central - coarse.central) / 3;
  };

  const samples = Array.from({ length: N + 1 }, (_, i): FunctionSample => {
    const x = gridX(i, N);
    return { x, f: f(x), df: df(x) };
  });
  const fx = f(x0Used);
  const dfx = df(x0Used);
  const plotSamples = [...new Map([
    ...samples.map((s) => [s.x, s] as const),
    [x0Used, { x: x0Used, f: fx, df: dfx }] as const,
    ...cuts.map((x) => [x, { x, f: f(x) === 0 ? 0 : Number.NaN, df: Number.NaN }] as const),
  ]).values()].sort((p, q) => p.x - q.x);
  const fSeries = plotSamples.map((s) => ({ x: s.x, y: s.f }));
  const dfSeries = plotSamples.map((s) => ({ x: s.x, y: s.df }));
  const sampledConstant = plotSamples.every((s) => s.f === samples[0].f && s.df === 0);
  const sampledZero = sampledConstant && samples[0].f === 0;
  const tolerance = Math.max(1e-7, span * 1e-5);
  const closedBoundaryRoots = cuts.filter((x) => f(x) === 0);
  const roots = sampledConstant ? [] : dedupe([...scanZeros(fSeries, f, 1e-10), ...closedBoundaryRoots], tolerance);
  const criticalPoints = sampledConstant ? [] : dedupe(scanZeros(dfSeries, df, 1e-6), tolerance);
  const stationaryMarkers = criticalPoints.map((x) => ({ x, y: f(x) }));

  const fxFinite = Number.isFinite(fx) ? fx : Number.NaN;
  const dfxFinite = Number.isFinite(dfx) ? dfx : Number.NaN;

  // Definite integral from domainMin to x0 by composite Simpson's rule.
  let integral: number | null;
  if (x0Used === xMin) {
    integral = 0;
  } else if (cuts.some((x) => x <= x0Used && f(x) !== 0)) {
    integral = null;
  } else {
    const M = 2000;
    const step = (x0Used - xMin) / M;
    let sum = 0;
    let valid = true;
    for (let i = 0; i <= M; i += 1) {
      const x = i === M ? x0Used : xMin + i * step;
      const value = f(x);
      if (!Number.isFinite(value)) {
        valid = false;
        break;
      }
      const weight = i === 0 || i === M ? 1 : i % 2 === 1 ? 4 : 2;
      sum += weight * value;
    }
    integral = valid ? (sum * step) / 3 : null;
    if (integral !== null && !Number.isFinite(integral)) integral = null;
  }

  const yValues = samples.map((s) => s.f).filter((v) => Number.isFinite(v)).sort((p, q) => p - q);
  let yLo: number;
  let yHi: number;
  if (yValues.length < 8) {
    yLo = -1;
    yHi = 1;
  } else {
    yLo = quantile(yValues, 0.02);
    yHi = quantile(yValues, 0.98);
    if (yHi - yLo < 1e-9) {
      yLo -= 1;
      yHi += 1;
    }
    // Pad each bound without overflowing the finite IEEE range, even when
    // opposite signs make a single subtraction overflow.
    const pad = 0.1 * yHi - 0.1 * yLo;
    yLo = Math.max(-Number.MAX_VALUE, yLo - pad);
    yHi = Math.min(Number.MAX_VALUE, yHi + pad);
  }
  const yDomain: [number, number] = [yLo, yHi];

  // Clip the plotted derivative/tangent to a readable window based on the samples.
  const allPlotValues = samples
    .flatMap((s) => [s.f, s.df])
    .filter((v) => Number.isFinite(v))
    .sort((p, q) => p - q);
  const graphLimit = Math.max(
    Math.abs(yDomain[0]),
    Math.abs(yDomain[1]),
    allPlotValues.length ? Math.min(Number.MAX_VALUE, Math.max(Math.abs(quantile(allPlotValues, 0.03)), Math.abs(quantile(allPlotValues, 0.97))) * 1.25) : 1,
  );

  const series: GraphSpec['series'] = [
    { name: 'f(x)', color: '#22D3EE', data: fSeries },
    { name: 'f′(x)', color: '#8B5CF6', dashed: true, data: dfSeries },
  ];
  let tangent: SeriesPoint[] = [];
  if (Number.isFinite(fxFinite) && Number.isFinite(dfxFinite)) {
    const half = 0.12 * span;
    tangent = plotSamples.filter(({ x }) => Math.abs(x - x0Used) <= half)
      .map(({ x }) => ({ x, y: fxFinite + dfxFinite * (x - x0Used) }));
    series.push({ name: 'Tangent at x₀', color: '#F59E0B', data: tangent });
  }

  const graphs: GraphSpec[] = [
    {
      id: 'function-graph',
      title: `f(x) = ${resolvedExpression}`,
      description:
        'The function, its numerical derivative (dashed), and the tangent at x₀ when a two-sided slope is available. Extreme values beyond the readable window are clipped.',
      xLabel: 'x',
      yLabel: 'y',
      series,
      referenceX: x0Used,
      referenceLabel: 'x₀',
      yCap: graphLimit,
    },
  ];

  const x0Label = Math.abs(x0Used - requestedX0) > 1e-9 ? ` (clamped from ${requestedX0.toFixed(2)} to stay in the domain)` : '';
  const rootHint =
    sampledZero ? 'The sampled function is zero throughout the plotted interval.' : roots.length === 0
      ? 'No isolated roots detected in the visible interval.'
      : `x ≈ ${roots.slice(0, 4).map((r) => r.toFixed(3)).join(', ')}${roots.length > 4 ? ', …' : ''}`;
  const critHint =
    sampledConstant ? 'The sampled function is constant, with f′ = 0 throughout the plotted interval.' : criticalPoints.length === 0
      ? 'No isolated stationary points detected. This scan does not count corners or domain endpoints with undefined slope.'
      : `Stationary points (f′(x) ≈ 0) at x ≈ ${criticalPoints.slice(0, 4).map((r) => r.toFixed(3)).join(', ')}${criticalPoints.length > 4 ? ', …' : ''}`;

  const measurements: Measurement[] = [
    {
      label: 'f(x₀)',
      value: Number.isFinite(fxFinite) ? displayValue(fxFinite) : 'Undefined',
      hint: `x₀ = ${x0Used.toFixed(3)}${x0Label}`,
      tone: 'accent',
    },
    {
      label: 'Slope f′(x₀)',
      value: Number.isFinite(dfxFinite) ? displayValue(dfxFinite) : 'Undefined',
      hint: 'Refined two-sided difference; no tangent is drawn when it does not yield a reliable slope.',
      tone: 'violet',
    },
    {
      label: 'Definite integral',
      value: integral === null ? 'Unavailable' : displayValue(integral),
      unit: integral === null ? '' : 'signed area',
      hint: integral === null ? 'The numeric estimate encountered an undefined value, a break or overflow. Improper integrals are not evaluated.' : `∫ from x = ${xMin.toFixed(2)} to x₀ = ${x0Used.toFixed(2)} by composite Simpson’s rule.`,
      tone: integral === null ? 'warning' : 'success',
    },
    {
      label: 'Roots in view',
      value: sampledZero ? 'Infinitely many' : String(roots.length),
      hint: rootHint,
      tone: roots.length > 0 ? 'success' : 'neutral',
    },
    {
      label: 'Critical points',
      value: sampledConstant ? 'Infinitely many' : String(criticalPoints.length),
      hint: critHint,
      tone: criticalPoints.length > 0 ? 'warning' : 'neutral',
    },
    {
      label: 'Family',
      value: FAMILY_LABELS[family],
      hint: 'Use Custom to type a safe expression with x and coefficients a, b, c, d.',
      tone: 'neutral',
    },
  ];

  const summary = `For f(x) = ${resolvedExpression} on [${xMin.toFixed(2)}, ${xMax.toFixed(2)}], f(${x0Used.toFixed(3)}) = ${Number.isFinite(fxFinite) ? displayValue(fxFinite) : 'undefined'}${x0Label} and the two-sided slope is ${Number.isFinite(dfxFinite) ? displayValue(dfxFinite) : 'unavailable'}. The integral from ${xMin.toFixed(2)} to ${x0Used.toFixed(3)} is ${integral === null ? 'unavailable by this method' : displayValue(integral)}. ${sampledZero ? 'The sampled function is zero throughout, so every x is a root and stationary.' : sampledConstant ? 'The sampled function is constant and nonzero, so there are no roots and every x is stationary.' : `The scan detects ${roots.length} isolated root(s) and ${criticalPoints.length} isolated stationary point(s).`}`;

  const data: FunctionData = {
    params: { ...params, family, x0: requestedX0 },
    resolvedExpression,
    samples,
    plotSamples,
    stationaryMarkers,
    tangent,
    roots,
    criticalPoints,
    x0Used,
    fx: fxFinite,
    dfx: dfxFinite,
    integral,
    integralFrom: xMin,
    integralTo: x0Used,
    yDomain,
    xDomain: [xMin, xMax],
    familyLabel: FAMILY_LABELS[family],
  };

  return {
    measurements,
    graphs,
    summary,
    valid: true,
    duration: 1,
    data,
    roots,
    criticalPoints,
  };
}

/** External helper used by presets/tests: validate a custom expression safely. */
export function isSafeExpression(expression: string): boolean {
  return validateExpression(expression).valid;
}
