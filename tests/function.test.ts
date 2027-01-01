import { describe, expect, it } from 'vitest';
import {
  compileExpression,
  evaluateExpression,
  validateExpression,
} from '../src/simulations/functionExplorer/parser';
import { simulateFunction, type FunctionParams } from '../src/simulations/functionExplorer/engine';

describe('safe expression parser', () => {
  it('evaluates arithmetic with the correct precedence', () => {
    expect(evaluateExpression('2*x^2 + 3*x - 1', 2)).toBeCloseTo(13, 12);
    expect(evaluateExpression('2 + 3 * 4', 0)).toBeCloseTo(14, 12);
    expect(evaluateExpression('(2 + 3) * 4', 0)).toBeCloseTo(20, 12);
    expect(evaluateExpression('2^3^2', 0)).toBeCloseTo(512, 12);
    expect(evaluateExpression('-x^2', 3)).toBeCloseTo(-9, 12);
    expect(evaluateExpression('(-x)^2', 3)).toBeCloseTo(9, 12);
    expect(evaluateExpression('2^-3', 0)).toBeCloseTo(0.125, 12);
    expect(evaluateExpression('10 - 4 - 3', 0)).toBeCloseTo(3, 12);
    expect(evaluateExpression('12 / 3 / 2', 0)).toBeCloseTo(2, 12);
  });

  it('supports named constants, coefficients and whitelisted functions', () => {
    expect(evaluateExpression('sin(pi/2)', 0)).toBeCloseTo(1, 12);
    expect(evaluateExpression('cos(0) + ln(e) + log(100) + sqrt(16) + abs(-3)', 0)).toBeCloseTo(1 + 1 + 2 + 4 + 3, 12);
    expect(evaluateExpression('a*exp(b*x) + c', 2, { a: 3, b: 0.5, c: -1 })).toBeCloseTo(3 * Math.exp(1) - 1, 12);
    expect(evaluateExpression('tanh(0) + atan(0) + asin(0)', 0)).toBeCloseTo(0, 12);
  });

  it('returns NaN for undefined real results instead of throwing unsafe values', () => {
    const div = compileExpression('1/x');
    expect(div.evaluate({ x: 0 })).toBeNaN();
    expect(div.evaluate({ x: 2 })).toBeCloseTo(0.5, 12);
    expect(evaluateExpression('sqrt(x)', -4)).toBeNaN();
    expect(evaluateExpression('ln(x)', -1)).toBeNaN();
    expect(evaluateExpression('exp(x)', 1000)).toBeNaN(); // Infinity is normalised to NaN
  });

  it('does not turn an undefined real subexpression into a finite value', () => {
    for (const expression of ['sqrt(-1)^0', 'ln(0)^0', '1/ln(0)', 'atan(ln(0))', '0^0', 'tan(pi/2)', 'tan(5*pi/2)']) {
      expect(evaluateExpression(expression, 0), expression).toBeNaN();
    }
    expect(evaluateExpression('tan(pi/2 - 1e-6)', 0)).toBeGreaterThan(999999);
    expect(evaluateExpression('2^0 + (-2)^3 + 0^3', 0)).toBe(-7);
  });

  it('rejects arbitrary code, unknown identifiers and malformed expressions', () => {
    const rejected = [
      'alert(1)',
      'process.exit(1)',
      'window.location',
      '__proto__',
      'constructor.constructor("return 1")()',
      '2x',
      'x**2',
      'sin(x, 2)',
      'sin()',
      'x +',
      '(x + 1',
      'x + 1)',
      '',
      'x; y',
      'x = 2',
      '`x`',
      '2/0 + x',
    ];
    // The last string is syntactically valid; it should evaluate to NaN rather than be accepted as finite.
    for (const expression of rejected.slice(0, -1)) {
      expect(validateExpression(expression).valid, expression).toBe(false);
    }
    expect(validateExpression('2/0 + x').valid).toBe(true);
    expect(compileExpression('2/0 + x').evaluate({ x: 1 })).toBeNaN();
    expect(validateExpression('x'.repeat(201)).valid).toBe(false);
    expect(validateExpression('('.repeat(40) + 'x' + ')'.repeat(40)).valid).toBe(false);
  });
});

describe('function explorer engine', () => {
  const quad: FunctionParams = {
    family: 'quadratic',
    expression: 'a*x^2 + b*x + c',
    a: 1,
    b: -2,
    c: 0,
    d: 0,
    domainMin: -3,
    domainMax: 5,
    x0: 1,
  };

  it('finds roots, the vertex, the tangent slope and the integral of x^2 - 2x', () => {
    const r = simulateFunction(quad);
    expect(r.roots).toHaveLength(2);
    expect(r.roots[0]).toBeCloseTo(0, 6);
    expect(r.roots[1]).toBeCloseTo(2, 6);
    expect(r.criticalPoints).toHaveLength(1);
    expect(r.criticalPoints[0]).toBeCloseTo(1, 6);
    expect(r.data.fx).toBeCloseTo(-1, 10);
    expect(r.data.dfx).toBeCloseTo(0, 6);
    // ∫_{-3}^{1} (x² - 2x) dx = [x³/3 - x²] = (1/3 - 1) - (-9 - 9) = 52/3
    expect(r.data.integral).toBeCloseTo(52 / 3, 3);
    expect(r.measurements.find((m) => m.label === 'Definite integral')?.value).toBe('17.3333');
    expect(r.data.samples.length).toBe(501);
    expect(r.graphs[0].series[0].data.length).toBeGreaterThan(300);
    expect(r.graphs[0].series.some((s) => s.name === "f′(x)")).toBe(true);
  });

  it('handles a cubic with three roots and two turning points', () => {
    const r = simulateFunction({ ...quad, family: 'cubic', a: 1, b: 0, c: -3, d: 0, domainMin: -3, domainMax: 3, x0: 2 });
    // f = x³ - 3x → roots -√3, 0, √3; critical points at x = ±1
    expect(r.roots).toHaveLength(3);
    expect(r.roots[0]).toBeCloseTo(-Math.sqrt(3), 5);
    expect(r.roots[1]).toBeCloseTo(0, 6);
    expect(r.roots[2]).toBeCloseTo(Math.sqrt(3), 5);
    expect(r.criticalPoints).toHaveLength(2);
    expect(r.criticalPoints[0]).toBeCloseTo(-1, 5);
    expect(r.criticalPoints[1]).toBeCloseTo(1, 5);
    expect(r.data.fx).toBeCloseTo(2, 8);
    expect(r.data.dfx).toBeCloseTo(9, 4);
    // ∫_{-3}^{2} (x³ − 3x) dx = [x⁴/4 − 1.5x²] = (4 − 6) − (20.25 − 13.5) = −8.75
    expect(r.data.integral).toBeCloseTo(-8.75, 5);
  });

  it('evaluates trigonometric and exponential presets with finite output', () => {
    const sine = simulateFunction({ ...quad, family: 'sine', a: 1.5, b: 1, c: 0, d: 0.5, domainMin: -6, domainMax: 6, x0: 1 });
    expect(sine.data.fx).toBeCloseTo(1.5 * Math.sin(1) + 0.5, 10);
    expect(sine.data.dfx).toBeCloseTo(1.5 * Math.cos(1), 6);
    expect(sine.roots.length).toBeGreaterThanOrEqual(3);
    const exp = simulateFunction({ ...quad, family: 'exponential', a: 1, b: 0.5, c: 0, d: 0, domainMin: -4, domainMax: 4, x0: 1 });
    expect(exp.data.fx).toBeCloseTo(Math.exp(0.5), 10);
    expect(exp.data.dfx).toBeCloseTo(0.5 * Math.exp(0.5), 6);
  });

  it('clamps x0 to the domain and reports an undefined integral across a singularity', () => {
    const clamped = simulateFunction({ ...quad, x0: 10 });
    expect(clamped.data.x0Used).toBe(5);
    expect(clamped.summary).toMatch(/clamped/i);
    const singular = simulateFunction({
      ...quad,
      family: 'custom',
      expression: '1/x',
      a: 1,
      b: 0,
      c: 0,
      d: 0,
      domainMin: -1,
      domainMax: 2,
      x0: 1,
    });
    expect(singular.data.integral).toBeNull();
    expect(singular.measurements.find((m) => m.label === 'Definite integral')?.value).toBe('Unavailable');
  });

  it('rejects invalid domains and unsafe custom expressions', () => {
    expect(() => simulateFunction({ ...quad, domainMin: 3, domainMax: -3 })).toThrow();
    expect(() => simulateFunction({ ...quad, domainMin: -10, domainMax: 10 })).not.toThrow();
    expect(() => simulateFunction({ ...quad, domainMin: -10, domainMax: 31 })).toThrow();
    expect(() => simulateFunction({ ...quad, family: 'custom', expression: 'alert(1)' })).toThrow();
    expect(() => simulateFunction({ ...quad, family: 'custom', expression: 'x^2 + a', a: 2 })).not.toThrow();
  });

  const custom = (expression: string, x0 = 0, domainMin = -1, domainMax = 1) =>
    simulateFunction({ ...quad, family: 'custom', expression, x0, domainMin, domainMax });

  it('does not mistake a shifted pole or hole between sample points for a root or finite integral', () => {
    const pole = 0.12345;
    for (const expression of ['1/(x-0.12345)', '1/(x-0.12345)^2', '(x-0.12345)/(x-0.12345)', 'tan(x-0.12345+pi/2)']) {
      const r = custom(expression, 0.9);
      expect(r.roots, expression).toEqual([]);
      expect(r.data.integral, expression).toBeNull();
      expect(r.graphs[0].series[0].data.some(({ x, y }) => Math.abs(x - pole) < 1e-8 && !Number.isFinite(y)), expression).toBe(true);
    }
    expect(custom('1/(x-0.12345)', 0).data.integral).toBeCloseTo(Math.log(0.12345 / 1.12345), 6);
  });

  it('rejects a two-sided tangent at holes, corners and vertical domain edges', () => {
    for (const expression of ['x/x', 'abs(x)', 'sqrt(x)', 'asin(x+1)', '(x^2)^(1/3)']) {
      const r = custom(expression);
      expect(r.data.dfx, expression).toBeNaN();
      expect(r.data.samples.find(({ x }) => x === 0)?.df, expression).toBeNaN();
      expect(r.graphs[0].series.some(({ name }) => name.includes('Tangent')), expression).toBe(false);
    }
    expect(custom('x^2', -1).data.dfx).toBeCloseTo(-2, 8);
  });

  it('reports a stationary inflection without calling a cusp stationary', () => {
    const inflection = custom('(x-0.12345)^3');
    expect(inflection.criticalPoints).toHaveLength(1);
    expect(inflection.criticalPoints[0]).toBeCloseTo(0.12345, 6);
    const cusp = custom('abs(x)');
    expect(cusp.criticalPoints).toEqual([]);
    expect(cusp.measurements.find(({ label }) => label === 'Critical points')?.hint).toMatch(/no isolated stationary points/i);
  });

  it('does not report small nonzero values as roots or very slow growth as stationary', () => {
    expect(custom('1e-13').roots).toEqual([]);
    expect(custom('x^2+1e-8').roots).toEqual([]);
    expect(custom('1e-12*exp(x)').criticalPoints).toEqual([]);
    expect(custom('(x-0.12345)^2').roots[0]).toBeCloseTo(0.12345, 7);
  });

  it('describes the infinitely many roots and stationary points of the zero function', () => {
    const r = custom('0');
    expect(r.roots).toEqual([]);
    expect(r.measurements.find(({ label }) => label === 'Roots in view')?.value).toBe('Infinitely many');
    expect(r.measurements.find(({ label }) => label === 'Critical points')?.value).toBe('Infinitely many');
  });

  it('does not equate a finite large value or an improper endpoint with integral divergence', () => {
    expect(custom('1e8*x', 1).data.integral).toBeCloseTo(0, 6);
    const improper = custom('1/sqrt(x)', 1, 0, 1);
    expect(improper.data.integral).toBeNull();
    expect(improper.measurements.find(({ label }) => label === 'Definite integral')?.value).toBe('Unavailable');
  });

  it('keeps a large finite curve visible at its scale', () => {
    const r = custom('1e8*x');
    expect(r.data.yDomain[0]).toBeLessThanOrEqual(-1e8);
    expect(r.data.yDomain[1]).toBeGreaterThanOrEqual(1e8);
    expect(r.graphs[0].yCap).toBeGreaterThanOrEqual(1e8);
  });

  it('does not round an exponential slope to zero when its vertical offset dominates', () => {
    const r = simulateFunction({ ...quad, family: 'exponential', a: 1, b: 5, c: 5, domainMin: -10, domainMax: 1, x0: -9 });
    expect(r.criticalPoints).toEqual([]);
    expect(r.data.dfx / (5 * Math.exp(-45))).toBeCloseTo(1, 8);
  });

  it('includes a real root at a closed, off-grid domain edge', () => {
    const r = custom('sqrt(x - 0.12345)', 0.75);
    expect(r.roots).toHaveLength(1);
    expect(r.roots[0]).toBeCloseTo(0.12345, 8);
    expect(r.data.integral).toBeNull();
  });
});
