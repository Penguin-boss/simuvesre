import type { SimulationMeta } from '../types';
import { simulateFunction, type FunctionFamily } from './engine';
import { validateExpression } from './parser';

export const functionMeta: SimulationMeta = {
  id: 'function_explorer',
  title: 'Function Explorer',
  shortTitle: 'Functions',
  tagline: 'See a function, its slope and its accumulated area together.',
  description:
    'Plot quadratics, cubics, trigonometric and exponential functions. Adjust coefficients, then explore the tangent, derivative, roots and signed area.',
  category: 'mathematics',
  difficulty: 'beginner',
  tags: ['Calculus', 'Derivatives', 'Integrals', 'Functions'],
  icon: 'LineChart',
  playbackMode: 'static',
  previewAt: 0.5,
  parameters: [
    {
      key: 'family',
      label: 'Function family',
      description: 'Choose a preset family or write your own expression using x, a, b, c, d and the allowed functions.',
      kind: 'select',
      default: 'sine',
      options: [
        { label: 'Trigonometric: a·sin(bx + c) + d', value: 'sine' },
        { label: 'Quadratic: ax² + bx + c', value: 'quadratic' },
        { label: 'Cubic: ax³ + bx² + cx + d', value: 'cubic' },
        { label: 'Exponential: a·e^(bx) + c', value: 'exponential' },
        { label: 'Custom safe expression', value: 'custom' },
      ],
      derived: (p) => {
        const f = String(p.family);
        if (f === 'quadratic') return `f(x) = ${Number(p.a)}x² + ${Number(p.b)}x + ${Number(p.c)}`;
        if (f === 'cubic') return `f(x) = ${Number(p.a)}x³ + ${Number(p.b)}x² + ${Number(p.c)}x + ${Number(p.d)}`;
        if (f === 'sine') return `f(x) = ${Number(p.a)}·sin(${Number(p.b)}x + ${Number(p.c)}) + ${Number(p.d)}`;
        if (f === 'exponential') return `f(x) = ${Number(p.a)}·e^(${Number(p.b)}x) + ${Number(p.c)}`;
        return `f(x) = ${String(p.expression)}`;
      },
    },
    {
      key: 'expression',
      label: 'Custom expression f(x)',
      description: 'Use numbers, x, a, b, c, d, pi, e, + - * / ^, parentheses and sin, cos, tan, asin, acos, atan, sinh, cosh, tanh, exp, ln, log, sqrt, abs. Angles are in radians; ln is natural log, log is base 10. Write multiplication explicitly (2*x).',
      kind: 'text',
      default: 'a*x^2 + b*x + c',
      maxLength: 200,
      visibleWhen: (p) => p.family === 'custom',
    },
    {
      key: 'a',
      label: 'Coefficient a',
      description: 'Leading coefficient for polynomials and scale for sine and exponential. Sine amplitude is |a|; a negative a flips the oscillation about its midline.',
      kind: 'slider',
      min: -5,
      max: 5,
      step: 0.1,
      default: 1.5,
      precision: 2,
    },
    {
      key: 'b',
      label: 'Coefficient b',
      description: 'Sine uses angular frequency |b|; b is the exponential rate and the x or x² coefficient for quadratic or cubic, respectively.',
      kind: 'slider',
      min: -5,
      max: 5,
      step: 0.1,
      default: 1,
      precision: 2,
    },
    {
      key: 'c',
      label: 'Coefficient c',
      description: 'Sine phase angle in radians, cubic linear coefficient, or vertical offset for quadratic and exponential.',
      kind: 'slider',
      min: -5,
      max: 5,
      step: 0.1,
      default: 0,
      precision: 2,
    },
    {
      key: 'd',
      label: 'Coefficient d',
      description: 'Vertical offset for sine and cubic; unused by quadratic and exponential.',
      kind: 'slider',
      min: -5,
      max: 5,
      step: 0.1,
      default: 0.5,
      precision: 2,
    },
    {
      key: 'domainMin',
      label: 'Domain minimum',
      description: 'Left edge of the plotted x-interval. Must be smaller than the domain maximum.',
      kind: 'slider',
      min: -10,
      max: 10,
      step: 0.5,
      default: -6,
      precision: 1,
    },
    {
      key: 'domainMax',
      label: 'Domain maximum',
      description: 'Right edge of the plotted x-interval. Keep the width at most 40 for a readable sampling.',
      kind: 'slider',
      min: -10,
      max: 10,
      step: 0.5,
      default: 6,
      precision: 1,
    },
    {
      key: 'x0',
      label: 'Point of interest x₀',
      description: 'The tangent point and upper limit of the shaded integral. If x₀ falls outside the domain it is clamped for the calculation.',
      kind: 'slider',
      min: -10,
      max: 10,
      step: 0.1,
      default: 1,
      precision: 1,
    },
  ],
  presets: [
    { id: 'quadratic', label: 'Quadratic', description: 'f(x) = x² − 2x: roots at 0 and 2, vertex at x = 1.', values: { family: 'quadratic', a: 1, b: -2, c: 0, d: 0.5, domainMin: -3, domainMax: 5, x0: 1 } },
    { id: 'cubic', label: 'Cubic', description: 'f(x) = 0.2x³ − x: two turning points and three real roots.', values: { family: 'cubic', a: 0.2, b: 0, c: -1, d: 0, domainMin: -4, domainMax: 4, x0: 1.5 } },
    { id: 'sine', label: 'Sine wave', description: 'f(x) = 1.5 sin(x) + 0.5.', values: { family: 'sine', a: 1.5, b: 1, c: 0, d: 0.5, domainMin: -6, domainMax: 6, x0: 1 } },
    { id: 'exponential', label: 'Exponential growth', description: 'f(x) = e^(0.5x): slope proportional to value.', values: { family: 'exponential', a: 1, b: 0.5, c: 0, d: 0.5, domainMin: -4, domainMax: 4, x0: 1 } },
    { id: 'damped', label: 'Damped oscillation', description: 'A custom safe expression: 1.2 e^(−0.2x) sin(2x).', values: { family: 'custom', expression: 'a*exp(b*x)*sin(c*x)', a: 1.2, b: -0.2, c: 2, d: 0, domainMin: -1, domainMax: 8, x0: 2 } },
  ],
  defaultParams: { family: 'sine', expression: 'a*x^2 + b*x + c', a: 1.5, b: 1, c: 0, d: 0.5, domainMin: -6, domainMax: 6, x0: 1 },
  postValidate: (p) => {
    const errors: string[] = [];
    const xMin = Number(p.domainMin);
    const xMax = Number(p.domainMax);
    if (Number.isFinite(xMin) && Number.isFinite(xMax)) {
      if (xMax - xMin < 0.05) errors.push('Domain minimum must be smaller than domain maximum (minimum width 0.05).');
      if (xMax - xMin > 40) errors.push('Domain width must not exceed 40 units.');
    }
    if (p.family === 'custom') {
      const check = validateExpression(String(p.expression ?? ''));
      if (!check.valid) errors.push(`Invalid custom expression: ${check.error}`);
    }
    return errors;
  },
  compare: {
    enabled: true,
    aLabel: 'Configuration A',
    bLabel: 'Configuration B',
    defaultB: { family: 'quadratic', a: 1, b: -2, c: 0, d: 0.5, domainMin: -3, domainMax: 5, x0: 1 },
    note: 'Compare different functions or the same function with different coefficients and tangent points.',
  },
  learning: {
    overview:
      'A real function assigns each input in its domain one output. The derivative measures instantaneous slope, and the definite integral adds up signed area. Where the function is continuous, differentiating the accumulated integral recovers the function. This explorer uses refined two-sided differences, a numerical scan for roots and stationary points, and composite Simpson’s rule for the integral. Custom expressions use a restricted parser, not JavaScript.',
    objectives: [
      'Connect changes in a coefficient to the shape, position and steepness of a graph.',
      'Interpret f′(x₀) as the slope of the tangent line and estimate it from the graph.',
      'Use the definite integral as signed area and distinguish area above and below the x-axis.',
      'Relate roots, critical points and the sign of the derivative to the behaviour of the function.',
    ],
    assumptions: [
      'The slope uses refined central differences starting at 10⁻⁵·max(1, |x|). A detected hole, corner, or real-domain edge may prevent a reliable two-sided estimate.',
      'The numerical scan looks for isolated roots and stationary points on a 500-interval grid, with extra checks for domain breaks. Narrow or closely spaced features can be missed; this is not symbolic analysis.',
      'The definite integral runs from domainMin to x₀. If numerical sampling detects an undefined value or break, the estimate is unavailable; the explorer does not classify convergence of improper integrals.',
      'Custom expressions use real floating-point arithmetic. Negative bases require integer exponents here, 0^0 is undefined, and multiplication must be explicit.',
      'The plotted vertical window and chart clip extreme values so the important shape stays readable; the numerical measurements use the unclipped function values.',
    ],
    formulas: [
      {
        label: 'Derivative (definition)',
        latex: "f'(x) = \\lim_{h\\to 0}\\dfrac{f(x+h)-f(x-h)}{2h}",
        note: 'The explorer compares central differences at two step sizes, reducing h near a detected domain edge and withholding tangents when the two sides do not agree.',
      },
      {
        label: 'Tangent line',
        latex: 'y = f(x_0) + f\'(x_0)(x - x_0)',
        note: 'The orange line passes through (x₀, f(x₀)) and has the estimated instantaneous slope, when available.',
      },
      {
        label: 'Definite integral',
        latex: '\\int_{x_{\\min}}^{x_0} f(x)\\,dx \\approx \\dfrac{h}{3}\\left[f_0 + f_n + 4\\sum_{\\text{odd}}f_i + 2\\sum_{\\text{even}}f_i\\right]',
        note: 'Composite Simpson’s rule with 2000 subintervals; area below the x-axis counts as negative.',
      },
      {
        label: 'Fundamental Theorem of Calculus',
        latex: '\\dfrac{d}{dx}\\int_a^x f(t)\\,dt = f(x)',
        note: 'The slope of the accumulated-area curve at x is the height of the original function there.',
      },
      {
        label: 'Critical points',
        latex: "f'(x) = 0 \\quad\\text{or}\\quad f'(x)\\ \\text{undefined}",
        note: 'These conditions apply at points where f is defined. This scan only lists stationary points (f′(x) = 0), not all critical points or extrema.',
      },
    ],
    misconceptions: [
      { myth: 'A function is increasing whenever f(x) is positive.', truth: 'Increasing is about the slope f′(x), not the height f(x). A function can be positive and decreasing, or negative and increasing.' },
      { myth: 'The derivative at a point is the same as the value of the function there.', truth: 'f(x₀) is a height; f′(x₀) is a slope. For f(x) = x² at x = 1 the height is 1 and the slope is 2.' },
      { myth: 'The definite integral always equals the geometric area.', truth: 'The definite integral is signed area. Regions below the x-axis contribute negatively; for f(x) = x on [−1, 1] the integral is 0 although the geometric area between the curve and the axis is 1.' },
      { myth: 'Every point where f′(x) = 0 is a maximum or minimum.', truth: 'A zero derivative is only a candidate. For f(x) = x³, f′(0) = 0 but the function keeps increasing through the horizontal inflection; the first-derivative sign change is what identifies an extremum.' },
      { myth: 'Any string can be used as a formula in a graphing tool.', truth: 'Expressions here are parsed by a whitelist grammar; arbitrary JavaScript, unknown names and code execution are rejected. Multiplication must be explicit: 2*x, not 2x.' },
    ],
    realWorld: [
      'Engineers use derivatives to find maximum stress, minimum material cost and optimal control settings.',
      'Physicists obtain velocity and acceleration as derivatives of position; work is the integral of force over displacement.',
      'Economists compare marginal cost (a derivative) with total cost (an accumulated integral) when choosing production levels.',
      'Machine-learning training minimises a loss function by following its negative gradient — the same slope idea shown here in one dimension.',
    ],
    challenge:
      'Load the Quadratic preset (x² − 2x). Predict the x-coordinate of its lowest point. Then drag x₀ from 0 to 2: the accumulated integral falls by 4/3 because this part of the curve is below the axis. Why is the integral still positive at x₀ = 2?',
    predictionQuestion:
      'Pick a point x₀ on the curve and imagine nudging it slightly to the right. Will the tangent line tilt upward or downward — and how can the derivative curve tell you before you move the slider?',
  },
  compute: (params) =>
    simulateFunction({
      family: String(params.family) as FunctionFamily,
      expression: String(params.expression),
      a: Number(params.a),
      b: Number(params.b),
      c: Number(params.c),
      d: Number(params.d),
      domainMin: Number(params.domainMin),
      domainMax: Number(params.domainMax),
      x0: Number(params.x0),
    }),
};
