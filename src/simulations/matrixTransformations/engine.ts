import type { GraphSpec, Measurement, SimulationResult } from '../types';

export interface MatrixParams {
  a: number;
  b: number;
  c: number;
  d: number;
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface ComplexEigenvalue {
  real: number;
  imag: number;
}

export interface Eigenvector {
  eigenvalue: number;
  /** Unit eigenvector, defined up to sign. */
  x: number;
  y: number;
}

export interface MatrixData {
  params: MatrixParams;
  determinant: number;
  trace: number;
  rank: 0 | 1 | 2;
  scalar: boolean;
  eigenvalues: ComplexEigenvalue[];
  eigenvectors: Eigenvector[];
  /** Image of the basis vectors (columns of the matrix). */
  basisImages: { e1: Vec2; e2: Vec2 };
  /** Images of the counter-clockwise input vertices, starting at the origin. */
  unitSquare: Vec2[];
  classification: string;
  orientation: 'preserved' | 'reversed' | 'collapsed';
}

export interface MatrixResult extends SimulationResult {
  data: MatrixData;
  determinant: number;
  trace: number;
  classification: string;
}

export function applyMatrix(m: MatrixParams, v: Vec2): Vec2 {
  return { x: m.a * v.x + m.b * v.y, y: m.c * v.x + m.d * v.y };
}

function formatNum(value: number, digits = 3): string {
  return formatMatrixValue(value, digits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

export function formatMatrixValue(value: number, digits = 3): string {
  const magnitude = Math.abs(value);
  return magnitude > 0 && (magnitude < 10 ** -digits || magnitude >= 1000) ? value.toExponential(2) : value.toFixed(digits);
}

/**
 * Eigenvalues and real eigenvectors of a 2×2 real matrix.
 * Characteristic equation: λ² − tr(M)λ + det(M) = 0.
 */
export function eigenDecomposition(m: MatrixParams): {
  eigenvalues: ComplexEigenvalue[];
  eigenvectors: Eigenvector[];
  repeated: boolean;
  scalar: boolean;
  discriminant: number;
} {
  const trace = m.a + m.d;
  const det = m.a * m.d - m.b * m.c;
  // Equivalent to tr² − 4 det, without subtracting large diagonal terms for nearly scalar matrices.
  const discriminant = (m.a - m.d) ** 2 + 4 * m.b * m.c;
  const scalar = m.b === 0 && m.c === 0 && m.a === m.d;
  if (discriminant < 0) {
    return {
      eigenvalues: [
        { real: trace / 2, imag: Math.sqrt(-discriminant) / 2 },
        { real: trace / 2, imag: -Math.sqrt(-discriminant) / 2 },
      ],
      eigenvectors: [],
      repeated: false,
      scalar,
      discriminant,
    };
  }
  const root = Math.sqrt(discriminant);
  const repeated = discriminant === 0;
  // Recover the smaller-magnitude root from λ₁λ₂ = det instead of subtracting nearly equal numbers.
  const larger = (trace + (trace >= 0 ? root : -root)) / 2;
  const smaller = repeated ? larger : det / larger;
  const [lambda1, lambda2] = trace >= 0 ? [larger, smaller] : [smaller, larger];
  const eigenvalues: ComplexEigenvalue[] = repeated
    ? [{ real: lambda1, imag: 0 }]
    : [
        { real: lambda1, imag: 0 },
        { real: lambda2, imag: 0 },
      ];
  const eigenvectors: Eigenvector[] = [];
  const lambdas = repeated ? [lambda1] : [lambda1, lambda2];
  for (const lambda of lambdas) {
    let x: number;
    let y: number;
    if (scalar) {
      // Every non-zero vector is an eigenvector: show the horizontal one as a representative.
      x = 1;
      y = 0;
    } else {
      // Pick the row of (M − λI) with the larger norm to avoid dividing by a tiny pivot.
      const r1 = Math.hypot(m.a - lambda, m.b);
      const r2 = Math.hypot(m.c, m.d - lambda);
      if (r1 >= r2) {
        x = m.b;
        y = -(m.a - lambda);
      } else {
        x = -(m.d - lambda);
        y = m.c;
      }
      const len = Math.hypot(x, y);
      if (len === 0) {
        // λI-type matrix fallback.
        x = 1;
        y = 0;
      } else {
        x /= len;
        y /= len;
      }
    }
    // Normalise the sign so the rendered direction is deterministic.
    if (x < 0 || (x === 0 && y < 0)) {
      x = -x;
      y = -y;
    }
    eigenvectors.push({ eigenvalue: lambda, x: x || 0, y: y || 0 });
  }
  return { eigenvalues, eigenvectors, repeated, scalar, discriminant };
}

export function classifyMatrix(m: MatrixParams, det: number, trace: number, scalar: boolean, complex: boolean): string {
  const eps = 16 * Number.EPSILON;
  if (scalar && m.a === 0) return 'Zero transformation';
  if (det === 0) return Math.abs(trace - 1) <= eps ? 'Singular projection' : 'Rank-one collapse onto a line';
  if (scalar) {
    if (m.a === 1) return 'Identity';
    return m.a > 1 ? 'Uniform scaling (enlargement)' : m.a > 0 ? 'Uniform scaling (contraction)' : 'Uniform scaling with 180° rotation';
  }
  if (complex) {
    // In the displayed coordinates a rotation times a uniform scale has this specific structure.
    if (m.a !== m.d || m.b !== -m.c) return 'Complex eigenvalues · distorts lengths';
    return Math.abs(det - 1) <= eps ? `Rotation (${formatNum((Math.atan2(m.c, m.a) * 180) / Math.PI, 1)}°)` : 'Rotation–scaling';
  }
  if (Math.abs(det + 1) <= eps && Math.abs(trace) <= eps) return m.b === m.c ? 'Reflection' : 'Oblique reflection';
  if ((m.a - m.d) ** 2 + 4 * m.b * m.c === 0) return 'Shear–scaling';
  if (det > 0) return 'Scaling along two eigen-directions';
  return 'Reflection–scaling';
}

export function simulateMatrix(params: MatrixParams): MatrixResult {
  const m: MatrixParams = {
    a: Number(params.a),
    b: Number(params.b),
    c: Number(params.c),
    d: Number(params.d),
  };
  if (![m.a, m.b, m.c, m.d].every(Number.isFinite)) {
    throw new RangeError('Matrix entries must all be finite numbers.');
  }
  const trace = m.a + m.d;
  const determinant = m.a * m.d - m.b * m.c;
  const eigen = eigenDecomposition(m);
  const rank: 0 | 1 | 2 = determinant !== 0 ? 2 : eigen.scalar && m.a === 0 ? 0 : 1;
  const complex = eigen.discriminant < 0;
  const classification = classifyMatrix(m, determinant, trace, eigen.scalar, complex);
  const orientation: MatrixData['orientation'] =
    rank < 2 ? 'collapsed' : determinant < 0 ? 'reversed' : 'preserved';
  const basisImages = {
    e1: applyMatrix(m, { x: 1, y: 0 }),
    e2: applyMatrix(m, { x: 0, y: 1 }),
  };
  const unitSquare = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ].map((v) => applyMatrix(m, v));

  const data: MatrixData = {
    params: m,
    determinant,
    trace,
    rank,
    scalar: eigen.scalar,
    eigenvalues: eigen.eigenvalues,
    eigenvectors: eigen.eigenvectors,
    basisImages,
    unitSquare,
    classification,
    orientation,
  };

  const eigenvalueText = complex
    ? (() => {
        const e = eigen.eigenvalues[0];
        const a = formatMatrixValue(e.real);
        const b = formatMatrixValue(Math.abs(e.imag));
        return `${a} ± ${b}i`;
      })()
    : eigen.eigenvalues.map((e, i) => `λ${i + 1} = ${formatMatrixValue(e.real)}${eigen.repeated ? ' (repeated)' : ''}`).join(', ');

  const measurements: Measurement[] = [
    {
      label: 'Determinant',
      value: formatMatrixValue(determinant),
      hint: 'Signed area scale factor. Negative values reverse orientation.',
      tone: determinant <= 0 ? 'warning' : 'success',
    },
    {
      label: 'Trace',
      value: formatMatrixValue(trace),
      hint: 'Sum of the diagonal entries; also the sum of the eigenvalues.',
      tone: 'neutral',
    },
    {
      label: 'Eigenvalues',
      value: eigenvalueText,
      hint: complex ? 'Complex conjugates: no real eigen-directions. This need not be a Euclidean rotation.' : 'Real roots of λ² − tr(M)λ + det(M) = 0.',
      tone: 'violet',
    },
    {
      label: 'Real eigenvectors',
      value: complex ? 'None' : eigen.scalar ? 'All directions' : `${eigen.eigenvectors.length} direction${eigen.eigenvectors.length === 1 ? '' : 's'}`,
      hint: eigen.scalar ? 'Scalar matrix: every non-zero vector is an eigenvector; one representative is shown.' : 'Nonzero vectors satisfying Mv = λv, grouped by line.',
      tone: 'accent',
    },
    {
      label: 'Area scale',
      value: formatMatrixValue(Math.abs(determinant)),
      unit: '×',
      hint: 'Area of the transformed unit square.',
      tone: 'success',
    },
    {
      label: 'Rank',
      value: String(rank),
      hint: rank === 2 ? 'Full rank; the transformation is invertible.' : rank === 1 ? 'Rank 1; the plane collapses onto a line.' : 'Rank 0; every vector maps to the origin.',
      tone: rank === 2 ? 'success' : 'warning',
    },
  ];

  const orientationText =
    orientation === 'preserved' ? 'preserves orientation' : orientation === 'reversed' ? 'reverses orientation' : 'collapses area to zero';
  const summary = `For M = [[${formatNum(m.a)}, ${formatNum(m.b)}], [${formatNum(m.c)}, ${formatNum(m.d)}]], the classification is ${classification}. Its determinant is ${formatMatrixValue(determinant)}, so it scales areas by ${formatMatrixValue(Math.abs(determinant))}× and ${orientationText}. ${complex ? `The eigenvalues ${eigenvalueText} are complex, so there are no real eigen-directions.` : `The real eigenvalues are ${eigenvalueText}. ${eigen.scalar ? 'Every nonzero vector is an eigenvector; one direction is shown.' : `${eigen.eigenvectors.length === 1 ? 'One eigen-direction is' : 'Two eigen-directions are'} shown on the grid.`}`}`;

  return {
    measurements,
    graphs: [] as GraphSpec[],
    summary,
    valid: true,
    duration: 1,
    data,
    determinant,
    trace,
    classification,
  };
}
