import type { ComparisonPlan, ComparisonSource, ParameterValues, ParamValue } from '../simulations/types';
import type { RegisteredSimulation } from '../simulations/registry';
import { paramsEqual, sanitizeParams, formatParamValue } from './validation';
import { canonicalValue, parseQuantities, type Quantity } from './quantity';
import { validateExpression } from '../simulations/functionExplorer/parser';

/**
 * Deterministic comparison planning.
 *
 * A comparison has two fully independent sides. Each side is sanitised on its
 * own, then computed by the deterministic engine, before a plan is produced.
 * A bad value on one side can therefore never contaminate the other side.
 */

export interface ComparisonSides {
  a: Partial<ParameterValues>;
  b: Partial<ParameterValues>;
  aLabel: string;
  bLabel: string;
  rationale?: string;
}

export interface ComparisonDraft {
  aParameters?: Partial<ParameterValues>;
  bParameters?: Partial<ParameterValues>;
  aLabel?: string;
  bLabel?: string;
  title?: string;
  rationale?: string;
}

interface Side {
  label: string;
  params: Partial<ParameterValues>;
  at?: number;
}

const short = (value: number): string => {
  const rounded = Number(value.toFixed(3));
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
};

function cleanLabel(value: string | undefined, max = 44): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function labelFor(meta: RegisteredSimulation, key: string, value: ParamValue): string {
  const spec = meta.parameters.find((p) => p.key === key);
  const numeric = typeof value === 'number' ? value : undefined;
  if (key === 'clusters' && numeric !== undefined) return `k = ${short(numeric)}`;
  if ((key === 'learningRate' || key === 'initialX') && numeric !== undefined) {
    return `${key === 'learningRate' ? 'η' : 'x₀'} = ${short(numeric)}`;
  }
  if (key === 'frequency1' || key === 'frequency2') return `${short(Number(value))} Hz`;
  if (key === 'amplitude1' || key === 'amplitude2') return `${short(Number(value))} m`;
  if (key === 'initialVelocity' && numeric !== undefined) return `v = ${short(numeric)} km/s`;
  if (key === 'initialDistance' && numeric !== undefined) return `r = ${short(numeric)} ×10⁷ m`;
  if (key === 'gravity' && numeric !== undefined) return `g = ${short(numeric)} m/s²`;
  if (key === 'length' && numeric !== undefined) return `L = ${short(numeric)} m`;
  if (key === 'initialAngle' && numeric !== undefined) return `θ = ${short(numeric)}°`;
  if (key === 'mass' && numeric !== undefined) return `m = ${short(numeric)} kg`;
  if (key === 'phaseDiff' && numeric !== undefined) return `${short(numeric)}° phase`;
  if (key === 'x0' && numeric !== undefined) return `x₀ = ${short(numeric)}`;
  if (spec && numeric !== undefined) return `${spec.label} = ${formatParamValue(spec, numeric)}${spec.unit ? ' ' + spec.unit : ''}`.slice(0, 44);
  if (spec) return `${spec.label}: ${String(value)}`.slice(0, 44);
  return `${key}: ${String(value)}`.slice(0, 44);
}

function sidesFromSingleParam(meta: RegisteredSimulation, key: string, a: ParamValue, b: ParamValue, rationale?: string): ComparisonSides {
  return { a: { [key]: a }, b: { [key]: b }, aLabel: labelFor(meta, key, a), bLabel: labelFor(meta, key, b), rationale };
}

/* ------------------------------ per-simulation detectors ------------------------------ */

function detectPendulum(meta: RegisteredSimulation, prompt: string, qs: Quantity[]): ComparisonSides | null {
  const planetValues: Record<string, { label: string; gravity: number }> = {
    earth: { label: 'Earth', gravity: 9.81 },
    moon: { label: 'Moon', gravity: 1.62 },
    mars: { label: 'Mars', gravity: 3.71 },
    jupiter: { label: 'Jupiter', gravity: 24.79 },
  };
  const planets: Array<{ at: number; key: string }> = [];
  for (const match of prompt.matchAll(/\b(earth|lunar|moon|mars|jupiter)\b/gi)) {
    const key = match[1].toLowerCase() === 'lunar' ? 'moon' : match[1].toLowerCase();
    if (!planets.some((p) => p.key === key)) planets.push({ at: match.index ?? 0, key });
  }
  if (planets.length >= 2) {
    const [first, second] = planets.sort((a, b) => a.at - b.at);
    const a = planetValues[first.key];
    const b = planetValues[second.key];
    return {
      a: { gravity: a.gravity },
      b: { gravity: b.gravity },
      aLabel: a.label,
      bLabel: b.label,
      rationale: 'Same pendulum geometry, two gravitational fields; the period scales as 1/√g.',
    };
  }

  const angleQs = qs.filter((q) => q.dimension === 'angle');
  if (angleQs.length >= 2) return sidesFromSingleParam(meta, 'initialAngle', angleQs[0].value, angleQs[1].value, 'Two release amplitudes isolate the nonlinear period correction.');

  const lengthQs = qs.filter((q) => q.dimension === 'length');
  if (lengthQs.length >= 2) {
    const a = canonicalValue(lengthQs[0])!;
    const b = canonicalValue(lengthQs[1])!;
    return sidesFromSingleParam(meta, 'length', a, b, 'T = 2π√(L/g): doubling the length multiplies the small-angle period by √2.');
  }

  const gravityQs = qs.filter((q) => q.dimension === 'acceleration');
  if (gravityQs.length >= 2) return sidesFromSingleParam(meta, 'gravity', canonicalValue(gravityQs[0])!, canonicalValue(gravityQs[1])!, 'Period scales with 1/√g.');

  const massQs = qs.filter((q) => q.dimension === 'mass');
  if (massQs.length >= 2) return sidesFromSingleParam(meta, 'mass', canonicalValue(massQs[0])!, canonicalValue(massQs[1])!, 'The ideal period is independent of bob mass.');

  const dampingQs = qs.filter((q) => q.dimension === 'rate');
  if (dampingQs.length >= 2) return sidesFromSingleParam(meta, 'damping', dampingQs[0].value, dampingQs[1].value, 'Damping drains energy (energy retained falls); at small damping the period is almost unchanged, while larger damping slightly shifts the measured period.');

  const lengthPair = /\blengths?\s*(?:of|=|:)?\s*(-?\d+(?:\.\d+)?)\s*m?\s*(?:and|vs\.?|versus|,)\s*(-?\d+(?:\.\d+)?)\b/i.exec(prompt);
  if (lengthPair) return sidesFromSingleParam(meta, 'length', Number(lengthPair[1]), Number(lengthPair[2]), 'T = 2π√(L/g).');

  const anglePair = /\bangles?\s*(?:of|=|:)?\s*(-?\d+(?:\.\d+)?)\s*°?\s*(?:and|vs\.?|versus|,)\s*(-?\d+(?:\.\d+)?)\s*°?/i.exec(prompt);
  if (anglePair) return sidesFromSingleParam(meta, 'initialAngle', Number(anglePair[1]), Number(anglePair[2]), 'Amplitude changes the exact nonlinear period.');

  const massPair = /\bmasses?\s*(?:of|=|:)?\s*(-?\d+(?:\.\d+)?)\s*kg?\s*(?:and|vs\.?|versus)\s*(-?\d+(?:\.\d+)?)\s*kg?/i.exec(prompt);
  if (massPair) return sidesFromSingleParam(meta, 'mass', Number(massPair[1]), Number(massPair[2]), 'The ideal period is independent of bob mass.');

  return null;
}

function detectWave(meta: RegisteredSimulation, prompt: string, qs: Quantity[]): ComparisonSides | null {
  const phaseDefs: Array<{ re: RegExp; value: number; label: string }> = [
    { re: /\bconstructive\b|\bin[\s-]phase\b|\breinforc\w*/gi, value: 0, label: 'Constructive (0° phase)' },
    { re: /\bdestructive\b|\bout[\s-]of[\s-]phase\b|\bcancel\w*/gi, value: 180, label: 'Destructive (180° phase)' },
    { re: /\bquadrature\b|\b90\s*°/gi, value: 90, label: 'Quadrature (90° phase)' },
  ];
  const phaseHits: Array<{ at: number; value: number; label: string }> = [];
  for (const def of phaseDefs) {
    for (const match of prompt.matchAll(def.re)) {
      if (!phaseHits.some((hit) => hit.value === def.value)) phaseHits.push({ at: match.index ?? 0, value: def.value, label: def.label });
    }
  }
  phaseHits.sort((a, b) => a.at - b.at);
  if (phaseHits.length >= 2) {
    return {
      a: { phaseDiff: phaseHits[0].value },
      b: { phaseDiff: phaseHits[1].value },
      aLabel: phaseHits[0].label,
      bLabel: phaseHits[1].label,
      rationale: 'A = √(a₁² + a₂² + 2a₁a₂ cos φ): phase alone moves the resultant from reinforcement to cancellation.',
    };
  }

  const phaseQs = qs.filter((q) => q.dimension === 'angle');
  if (phaseQs.length >= 2) return sidesFromSingleParam(meta, 'phaseDiff', phaseQs[0].value, phaseQs[1].value, 'Phase difference controls the cosine term in the resultant amplitude.');

  const freqQs = qs.filter((q) => q.dimension === 'frequency');
  // Two frequencies/amplitudes in the prompt are only two comparison sides when
  // the request is to compare them. Otherwise they describe the two interfering
  // waves inside ONE run (e.g. "beats from frequencies 1 Hz and 0.5 Hz" or
  // "destructive interference with amplitudes 3 m and 4 m").
  const wantsComparison = /\b(?:compare|comparison|contrast|versus|\bvs\.?\b|different|side[\s-]by[\s-]side)\b/i.test(prompt);
  if (wantsComparison && freqQs.length >= 2) {
    const a = canonicalValue(freqQs[0])!;
    const b = canonicalValue(freqQs[1])!;
    return {
      a: { frequency1: a, frequency2: a },
      b: { frequency1: b, frequency2: b },
      aLabel: `${short(a)} Hz`,
      bLabel: `${short(b)} Hz`,
      rationale: 'Equal frequencies inside each side settle to a steady resultant; changing the shared frequency changes the wavelength λ = v/f.',
    };
  }

  const ampQs = qs.filter((q) => q.dimension === 'length');
  if (wantsComparison && ampQs.length >= 2) {
    const a = canonicalValue(ampQs[0])!;
    const b = canonicalValue(ampQs[1])!;
    return {
      a: { amplitude1: a, amplitude2: a },
      b: { amplitude1: b, amplitude2: b },
      aLabel: `${short(a)} m amplitude`,
      bLabel: `${short(b)} m amplitude`,
      rationale: 'Equal amplitude looks at each side separately; the comparison runs two equal-amplitude cases side by side.',
    };
  }

  const speedQs = qs.filter((q) => q.dimension === 'speed');
  if (speedQs.length >= 2) return sidesFromSingleParam(meta, 'waveSpeed', canonicalValue(speedQs[0])!, canonicalValue(speedQs[1])!, 'λ = v/f with the same frequency.');

  return null;
}

function detectOrbital(meta: RegisteredSimulation, prompt: string, qs: Quantity[]): ComparisonSides | null {
  const presetDefs: Array<{ id: string; re: RegExp; label: string }> = [
    { id: 'circular', re: /\bcircular(?:\s+orbit)?\b/gi, label: 'Circular orbit' },
    { id: 'elliptical', re: /\bellipse\b|\belliptical(?:\s+orbit)?\b/gi, label: 'Elliptical orbit' },
    { id: 'escape', re: /\bescape(?:\s+(?:trajectory|orbit|velocity))?\b|\bhyperbolic\b|\bunbound\b/gi, label: 'Escape trajectory' },
    { id: 'high', re: /\bhigh(?:er)?\s+orbit\b/gi, label: 'High orbit' },
    { id: 'mars', re: /\bmars(?:-like)?\s+orbit\b/gi, label: 'Mars-like orbit' },
  ];
  const presetHits: Array<{ at: number; id: string; label: string }> = [];
  for (const def of presetDefs) {
    const match = def.re.exec(prompt);
    if (match && !presetHits.some((hit) => hit.id === def.id)) presetHits.push({ at: match.index, id: def.id, label: def.label });
  }
  presetHits.sort((a, b) => a.at - b.at);
  if (presetHits.length >= 2) {
    const valuesFor = (id: string) => ({ ...meta.defaultParams, ...(meta.presets.find((preset) => preset.id === id)?.values ?? {}) });
    return {
      a: valuesFor(presetHits[0].id),
      b: valuesFor(presetHits[1].id),
      aLabel: presetHits[0].label,
      bLabel: presetHits[1].label,
      rationale: 'The launch speed relative to the local circular speed √(GM/r) decides whether the orbit is bound or escapes.',
    };
  }

  const speedQs = qs.filter((q) => q.dimension === 'speed');
  if (speedQs.length >= 2) {
    const a = canonicalValue(speedQs[0])! / 1000;
    const b = canonicalValue(speedQs[1])! / 1000;
    return sidesFromSingleParam(meta, 'initialVelocity', Number(a.toFixed(3)), Number(b.toFixed(3)), 'Specific energy and eccentricity follow from v₀ compared with √(GM/r).');
  }

  const distQs = qs.filter((q) => q.dimension === 'length');
  if (distQs.length >= 2) {
    const a = canonicalValue(distQs[0])! / 1e7;
    const b = canonicalValue(distQs[1])! / 1e7;
    return sidesFromSingleParam(meta, 'initialDistance', Number(a.toFixed(3)), Number(b.toFixed(3)), 'Circular speed falls as 1/√r and the period rises as r^{3/2}.');
  }

  const massPair = /(?:mass(?:es)?\s*(?:of|=|:)?\s*)?(-?\d+(?:\.\d+)?)\s*(?:and|vs\.?|versus)\s*(-?\d+(?:\.\d+)?)\s*(?:earth masses?|m⊕|m_?earth)/i.exec(prompt);
  if (massPair) return sidesFromSingleParam(meta, 'centralMass', Number(massPair[1]), Number(massPair[2]), 'Circular speed scales as √M.');

  const speedPair = /\b(?:velocit(?:y|ies)|speeds?)\s*(?:of|=|:)?\s*(-?\d+(?:\.\d+)?)\s*(?:km\/s)?\s*(?:and|vs\.?|versus)\s*(-?\d+(?:\.\d+)?)/i.exec(prompt);
  if (speedPair) return sidesFromSingleParam(meta, 'initialVelocity', Number(speedPair[1]), Number(speedPair[2]), 'Bound or unbound depends on v₀ versus escape speed √2·v_circular.');

  return null;
}

function rotationValues(angleDeg: number): Partial<ParameterValues> {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    a: Number(Math.cos(rad).toFixed(3)),
    b: Number(-Math.sin(rad).toFixed(3)),
    c: Number(Math.sin(rad).toFixed(3)),
    d: Number(Math.cos(rad).toFixed(3)),
  };
}

function detectMatrix(meta: RegisteredSimulation, prompt: string, qs: Quantity[]): ComparisonSides | null {
  const items: Array<{ at: number; key: string; label: string; params: Partial<ParameterValues> }> = [];
  const push = (key: string, label: string, params: Partial<ParameterValues>, at: number) => {
    if (!items.some((item) => item.key === key)) items.push({ at, key, label, params });
  };

  // "reflection across the x-axis and y-axis": both axes named in one clause.
  if (/\breflect/i.test(prompt)) {
    const xAxis = /\bx[\s-]?axis\b/i.exec(prompt);
    const yAxis = /\by[\s-]?axis\b/i.exec(prompt);
    if (xAxis) push('refX', 'Reflection across the x-axis', { a: 1, b: 0, c: 0, d: -1 }, xAxis.index);
    if (yAxis) push('refY', 'Reflection across the y-axis', { a: -1, b: 0, c: 0, d: 1 }, yAxis.index);
  }

  let angleValues = qs.filter((q) => q.dimension === 'angle').map((q) => q.value);
  if (/\brotat(?:e|es|ing|ion|ions)\b/i.test(prompt) && angleValues.length < 2) {
    const pair = /\brotat\w*\s+by\s+(?:an?\s+angle\s+of\s+)?(-?\d+(?:\.\d+)?)\s*°?\s*(?:and|vs\.?|versus|,|to)\s*(-?\d+(?:\.\d+)?)/i.exec(prompt);
    if (pair) angleValues = [Number(pair[1]), Number(pair[2])];
  }
  if (/\brotat(?:e|es|ing|ion|ions)\b/i.test(prompt) && angleValues.length > 0) {
    const at = /\brotat(?:e|es|ing|ion|ions)\b/i.exec(prompt)?.index ?? 0;
    if (angleValues.length >= 2) {
      push(`rot:${angleValues[0]}`, `Rotation by ${short(angleValues[0])}°`, rotationValues(angleValues[0]), at);
      push(`rot:${angleValues[1]}`, `Rotation by ${short(angleValues[1])}°`, rotationValues(angleValues[1]), (at ?? 0) + 1);
    } else {
      push(`rot:${angleValues[0]}`, `Rotation by ${short(angleValues[0])}°`, rotationValues(angleValues[0]), at);
    }
  }
  if (/\b180\b/.test(prompt) && /\brotat|\bpoint reflection|\breflect\w* through\b/i.test(prompt) && !angleValues.some((value) => value === 180)) {
    push('rot180', 'Rotation by 180°', { a: -1, b: 0, c: 0, d: -1 }, prompt.search(/180/));
  }

  const named: Array<{ key: string; re: RegExp; label: string; params: Partial<ParameterValues> }> = [
    { key: 'refYX', re: /\breflection\s+(?:across|in|over)\s+(?:the\s+)?(?:line\s+)?y\s*=\s*x\b|\bswap\s+(?:the\s+)?coordinates\b/i, label: 'Reflection across y = x', params: { a: 0, b: 1, c: 1, d: 0 } },
    { key: 'shear', re: /\bshear\b/i, label: 'Area-preserving shear', params: { a: 1, b: 1, c: 0, d: 1 } },
    { key: 'singular', re: /\bsingular\b|\bprojection\b|\bcollapse\b|\brank[\s-]?1\b/i, label: 'Singular projection onto the x-axis', params: { a: 1, b: 0, c: 0, d: 0 } },
    { key: 'identity', re: /\bidentity\b/i, label: 'Identity (no change)', params: { a: 1, b: 0, c: 0, d: 1 } },
    { key: 'scale', re: /\bscal(?:e|ing)\b|\bstretch\b|\benlarg(?:e|ing)\b|\bshrink(?:ing)?\b/i, label: 'Scaling', params: { a: 1.5, b: 0, c: 0, d: 0.5 } },
    { key: 'rotation', re: /\brotat(?:e|es|ing|ion)\b/i, label: 'Rotation by 30°', params: rotationValues(30) },
  ];
  for (const def of named) {
    if (def.key === 'rotation' && items.some((item) => item.key.startsWith('rot'))) continue;
    const match = def.re.exec(prompt);
    if (match) push(def.key, def.label, def.params, match.index);
  }

  // Explicit scaling factors: "scale by 2 and 0.5".
  const scalePair = /\bscal(?:e|ing)\s*(?:by|with|factors?)?\s*(-?\d+(?:\.\d+)?)\s*(?:x|×)?\s*(?:and|vs\.?|versus)\s*(-?\d+(?:\.\d+)?)/i.exec(prompt);
  if (scalePair) {
    const a = Number(scalePair[1]);
    const b = Number(scalePair[2]);
    return {
      a: { a, b: 0, c: 0, d: 1 },
      b: { a: b, b: 0, c: 0, d: 1 },
      aLabel: `Scale x by ${short(a)}`,
      bLabel: `Scale x by ${short(b)}`,
      rationale: 'A diagonal scaling matrix changes area by the determinant sx·sy.',
    };
  }

  items.sort((a, b) => a.at - b.at);
  if (items.length >= 2) {
    const [first, second] = items;
    return { a: first.params, b: second.params, aLabel: first.label, bLabel: second.label, rationale: 'Compare the determinant, rank and eigen-directions of the two transformations.' };
  }
  return null;
}

function validCustomExpression(raw: string): string {
  const expression = raw.trim().replace(/[.;]+$/, '').slice(0, 120);
  if (!expression) return '';
  if (validateExpression(expression).valid) return expression;
  const normalised = expression
    .replace(/(\d)\s*([a-dxX(])/g, '$1*$2')
    .replace(/\)\s*([a-dxX0-9(])/g, ')*$1');
  return validateExpression(normalised).valid ? normalised : '';
}

function detectFunction(meta: RegisteredSimulation, prompt: string, qs: Quantity[]): ComparisonSides | null {
  const expressions: string[] = [];
  for (const match of prompt.matchAll(/f\s*\(\s*x\s*\)\s*=\s*([^\n,;]+?)(?=\s+(?:and|vs\.?|versus)\s+f\s*\(|\s*$|[;\n])/gi)) {
    const valid = validCustomExpression(match[1]);
    if (valid && !expressions.includes(valid)) expressions.push(valid);
  }
  const presetFor = (family: string) => ({ ...(meta.presets.find((preset) => preset.id === family)?.values ?? {}) });

  const familyDefs: Array<{ key: string; re: RegExp; label: string }> = [
    { key: 'quadratic', re: /\bquadratic\b|\bparabol(?:a|ic)\b/i, label: 'Quadratic' },
    { key: 'cubic', re: /\bcubic\b/i, label: 'Cubic' },
    { key: 'sine', re: /\bsine\b|\bsin\s*\(|\bcos(?:ine)?\s*\(|\btrig(?:onometric)?\b/i, label: 'Trigonometric' },
    { key: 'exponential', re: /\bexponential\b|\be\s*\^\s*x\b/i, label: 'Exponential' },
  ];
  const familyHits: Array<{ at: number; key: string; label: string }> = [];
  for (const def of familyDefs) {
    const match = def.re.exec(prompt);
    if (match && !familyHits.some((hit) => hit.key === def.key)) familyHits.push({ at: match.index, key: def.key, label: def.label });
  }
  familyHits.sort((a, b) => a.at - b.at);

  if (expressions.length >= 2) {
    return {
      a: { family: 'custom', expression: expressions[0] },
      b: { family: 'custom', expression: expressions[1] },
      aLabel: `f(x) = ${expressions[0]}`.slice(0, 44),
      bLabel: `f(x) = ${expressions[1]}`.slice(0, 44),
      rationale: 'Both expressions are parsed by the safe expression parser; compare their slope, roots and area.',
    };
  }
  if (expressions.length === 1 && familyHits.length >= 1) {
    return {
      a: { family: 'custom', expression: expressions[0] },
      b: presetFor(familyHits[0].key),
      aLabel: `f(x) = ${expressions[0]}`.slice(0, 44),
      bLabel: familyHits[0].label,
      rationale: 'Compare the custom expression with the named family.',
    };
  }
  if (familyHits.length >= 2) {
    return {
      a: presetFor(familyHits[0].key),
      b: presetFor(familyHits[1].key),
      aLabel: familyHits[0].label,
      bLabel: familyHits[1].label,
      rationale: 'Different function families have different slopes, roots and critical points.',
    };
  }

  const x0Pair = /\b(?:x₀|x0|at\s+x)\s*(?:=|at|of|:)?\s*(-?\d+(?:\.\d+)?)\s*(?:and|vs\.?|versus|,)\s*(?:x\s*=\s*)?(-?\d+(?:\.\d+)?)/i.exec(prompt);
  if (x0Pair) return sidesFromSingleParam(meta, 'x0', Number(x0Pair[1]), Number(x0Pair[2]), 'Sampling the same curve at two points shows how the slope and value change.');
  return null;
}

function detectGradient(meta: RegisteredSimulation, prompt: string, qs: Quantity[]): ComparisonSides | null {
  const lossDefs: Array<{ key: string; re: RegExp; label: string }> = [
    { key: 'quadratic', re: /\bquadratic\b|\bbowl\b/i, label: 'Quadratic bowl' },
    { key: 'double_well', re: /\bdouble[\s-]?well\b|\btwo minima\b|\btwo wells\b|\bnon[\s-]?convex\b/i, label: 'Double well' },
  ];
  const lossHits: Array<{ at: number; key: string; label: string }> = [];
  for (const def of lossDefs) {
    const match = def.re.exec(prompt);
    if (match && !lossHits.some((hit) => hit.key === def.key)) lossHits.push({ at: match.index, key: def.key, label: def.label });
  }
  lossHits.sort((a, b) => a.at - b.at);
  if (lossHits.length >= 2) {
    return {
      a: { lossFunction: lossHits[0].key },
      b: { lossFunction: lossHits[1].key },
      aLabel: lossHits[0].label,
      bLabel: lossHits[1].label,
      rationale: 'The quadratic bowl is stable for η < 2; the double well is locally stable only for η < 1 near its minima.',
    };
  }

  const lrMatch =
    /\b(?:learning[\s-]?rates?|step sizes?)\s*(?:of|=|:|are)?\s*(-?\d+(?:\.\d+)?)\s*(?:and|vs\.?|versus|,|to)\s*(-?\d+(?:\.\d+)?)/i.exec(prompt) ??
    /(?:\beta\b|η)\s*(?:=|of|:)?\s*(-?\d+(?:\.\d+)?)\s*(?:and|vs\.?|versus)\s*(-?\d+(?:\.\d+)?)/i.exec(prompt);
  if (lrMatch) {
    const a = Number(lrMatch[1]);
    const b = Number(lrMatch[2]);
    return sidesFromSingleParam(meta, 'learningRate', a, b, 'Compare convergence speed, overshoot and the stability limit 0 < η < 2.');
  }

  const startMatch = /\b(?:start(?:ing)?(?:\s+(?:at|from|position))?|initial(?:\s+position)?|x₀|x0)\s*(?:=|at|of|:)?\s*(-?\d+(?:\.\d+)?)\s*(?:and|vs\.?|versus)\s*(?:x\s*=?\s*)?(-?\d+(?:\.\d+)?)/i.exec(prompt);
  if (startMatch) return sidesFromSingleParam(meta, 'initialX', Number(startMatch[1]), Number(startMatch[2]), 'Different starting points can land in different minima on a non-convex loss.');

  const iterMatch = /(\d+)\s*(?:and|vs\.?|versus)\s*(\d+)\s*iterations?/i.exec(prompt);
  if (iterMatch) return sidesFromSingleParam(meta, 'maxIterations', Number(iterMatch[1]), Number(iterMatch[2]), 'Compare how far each run gets within its iteration budget.');

  return null;
}

function detectKMeans(meta: RegisteredSimulation, prompt: string, qs: Quantity[]): ComparisonSides | null {
  const kMatch =
    /\bk\s*(?:=|of|:)?\s*(\d+)\s*(?:and|vs\.?|versus)\s*k?\s*(?:=|of|:)?\s*(\d+)/i.exec(prompt) ??
    /(\d+)\s*(?:and|vs\.?|versus)\s*(\d+)\s*clusters?/i.exec(prompt);
  if (kMatch) return sidesFromSingleParam(meta, 'clusters', Number(kMatch[1]), Number(kMatch[2]), 'WCSS falls as k grows; that alone does not make a clustering more meaningful.');

  const distDefs: Array<{ key: string; re: RegExp; label: string }> = [
    { key: 'blobs', re: /\bblobs?\b|\bgaussian\b|\bthree\s+groups?\b/i, label: 'Gaussian blobs' },
    { key: 'rings', re: /\brings?\b|\bconcentric\b|\bdonut\b/i, label: 'Concentric rings' },
    { key: 'uniform', re: /\buniform\b|\bsquare\b/i, label: 'Uniform square' },
    { key: 'elongated', re: /\belongat(?:ed)?\b|\bstretch(?:ed)?\b|\banisotropic\b/i, label: 'Elongated clouds' },
  ];
  const distHits: Array<{ at: number; key: string; label: string }> = [];
  for (const def of distDefs) {
    const match = def.re.exec(prompt);
    if (match && !distHits.some((hit) => hit.key === def.key)) distHits.push({ at: match.index, key: def.key, label: def.label });
  }
  distHits.sort((a, b) => a.at - b.at);
  if (distHits.length >= 2) {
    return {
      a: { distribution: distHits[0].key },
      b: { distribution: distHits[1].key },
      aLabel: distHits[0].label,
      bLabel: distHits[1].label,
      rationale: 'Use the same seed and k so only the geometry of the data changes.',
    };
  }

  const initPlus = /\bk[\s-]?means\+\+|\bplus[\s-]plus\b/i.exec(prompt);
  const initRandom = /\brandom(?:ly)?\s*(?:init(?:ial\w*)?|seed\w*)?\b/i.exec(prompt);
  if (initPlus && initRandom && prompt.search(/\brandom/i) !== initPlus.index) {
    return {
      a: { initMethod: 'kmeans++' },
      b: { initMethod: 'random' },
      aLabel: 'k-means++ initialisation',
      bLabel: 'Random initialisation',
      rationale: 'On the same dataset, k-means++ usually needs fewer centroid updates and reaches a lower WCSS.',
    };
  }

  const seedPair = /\bseeds?\s*(?:of|=|:)?\s*(\d+)\s*(?:and|vs\.?|versus)\s*(\d+)/i.exec(prompt);
  if (seedPair) return sidesFromSingleParam(meta, 'seed', Number(seedPair[1]), Number(seedPair[2]), 'Different seeds generate different datasets from the same distribution.');

  const pointsPair = /(\d+)\s*(?:and|vs\.?|versus)\s*(\d+)\s*(?:data\s*)?points?/i.exec(prompt);
  if (pointsPair) return sidesFromSingleParam(meta, 'points', Number(pointsPair[1]), Number(pointsPair[2]), 'Compare WCSS on datasets of different sizes with the same distribution seed.');

  return null;
}

/* ------------------------------ public API ------------------------------ */

/**
 * Detects an explicit two-sided comparison in a prompt for a given simulation.
 * Returns null when the prompt does not name two independent configurations.
 */
export function detectComparison(meta: RegisteredSimulation, prompt: string, options: { anchor?: ParameterValues } = {}): ComparisonSides | null {
  const text = prompt.trim();
  if (!text || !meta.compare.enabled) return null;
  const qs = parseQuantities(text);
  let sides: ComparisonSides | null = null;
  switch (meta.id) {
    case 'simple_pendulum': sides = detectPendulum(meta, text, qs); break;
    case 'wave_interference': sides = detectWave(meta, text, qs); break;
    case 'orbital_mechanics': sides = detectOrbital(meta, text, qs); break;
    case 'matrix_transformations': sides = detectMatrix(meta, text, qs); break;
    case 'function_explorer': sides = detectFunction(meta, text, qs); break;
    case 'gradient_descent': sides = detectGradient(meta, text, qs); break;
    case 'kmeans_clustering': sides = detectKMeans(meta, text, qs); break;
    default: sides = null;
  }
  if (!sides || !options.anchor) return sides;
  return alignToAnchor(meta, sides, options.anchor);
}

/** Default fallback comparison for a simulation: the anchor vs its declared compare.defaultB. */
export function defaultComparisonSides(meta: RegisteredSimulation, anchor?: ParameterValues): ComparisonSides | null {
  if (!meta.compare.enabled) return null;
  const a = anchor ?? meta.defaultParams;
  // Side B inherits side A's context (loss function, initial point, seed …)
  // before applying the declared default contrast, so the fallback never
  // silently switches the model (e.g. double well → quadratic bowl).
  const b = { ...a, ...meta.compare.defaultB };
  return {
    a: { ...a },
    b,
    aLabel: cleanLabel(meta.compare.aLabel, 44) || 'Configuration A',
    bLabel: cleanLabel(meta.compare.bLabel, 44) || 'Configuration B',
    rationale: meta.compare.note,
  };
}

/**
 * Re-validates a persisted ComparisonPlan (loaded from browser history) against
 * the registry and the engine. Returns undefined when the stored plan is
 * unusable, so history can never reopen corrupted or half-missing sides.
 */
export function normaliseComparisonPlan(meta: RegisteredSimulation, raw: unknown): ComparisonPlan | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  if (typeof record.simulationId === 'string' && record.simulationId !== meta.id) return undefined;
  const aRaw = record.aParameters ?? record.a;
  const bRaw = record.bParameters ?? record.b;
  if (!aRaw || typeof aRaw !== 'object' || !bRaw || typeof bRaw !== 'object') return undefined;
  const asPartial = (value: object): Partial<ParameterValues> => {
    const output: Partial<ParameterValues> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (typeof entry === 'number' || typeof entry === 'string') output[key] = entry;
    }
    return output;
  };
  const plan = buildComparisonPlan(meta, {
    aParameters: asPartial(aRaw),
    bParameters: asPartial(bRaw),
    aLabel: typeof record.aLabel === 'string' ? record.aLabel : undefined,
    bLabel: typeof record.bLabel === 'string' ? record.bLabel : undefined,
    title: typeof record.title === 'string' ? record.title : undefined,
    rationale: typeof record.rationale === 'string' ? record.rationale : undefined,
  }, {
    detectedFrom:
      record.detectedFrom === 'model' || record.detectedFrom === 'merged' || record.detectedFrom === 'deterministic'
        ? record.detectedFrom
        : 'deterministic',
  });
  if (!plan) return undefined;
  const storedTitle = typeof record.title === 'string' ? cleanLabel(record.title, 120) || undefined : undefined;
  const storedRationale = typeof record.rationale === 'string' ? record.rationale.slice(0, 650) : undefined;
  const storedCaveats = Array.isArray(record.caveats)
    ? record.caveats.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 300)).slice(0, 4)
    : [];
  return {
    ...plan,
    title: storedTitle ?? plan.title,
    rationale: storedRationale ?? plan.rationale,
    caveats: [...new Set([...(storedCaveats), ...(plan.caveats ?? [])])].slice(0, 6),
  };
}

function sideDiffCount(meta: RegisteredSimulation, left: ParameterValues, right: ParameterValues): number {
  let count = 0;
  for (const spec of meta.parameters) {
    if (left[spec.key] !== right[spec.key]) count++;
  }
  return count;
}

/** Swaps A and B (and their labels) when the anchor matches the second side more closely. */
export function alignToAnchor(meta: RegisteredSimulation, sides: ComparisonSides, anchor: ParameterValues): ComparisonSides {
  const cleanA = sanitizeParams(meta, { ...meta.defaultParams, ...sides.a }).params;
  const cleanB = sanitizeParams(meta, { ...meta.defaultParams, ...sides.b }).params;
  const cleanAnchor = sanitizeParams(meta, anchor).params;
  const diffA = sideDiffCount(meta, cleanAnchor, cleanA);
  const diffB = sideDiffCount(meta, cleanAnchor, cleanB);
  if (diffB < diffA) {
    return { a: sides.b, b: sides.a, aLabel: sides.bLabel, bLabel: sides.aLabel, rationale: sides.rationale };
  }
  return sides;
}

/**
 * Validates two configurations independently and confirms the deterministic
 * engine can compute both. Returns null when comparison is impossible
 * (disabled, both sides identical, or an engine cannot run either side).
 */
export function buildComparisonPlan(
  meta: RegisteredSimulation,
  input: ComparisonDraft,
  options: { detectedFrom?: ComparisonSource; anchor?: ParameterValues } = {},
): ComparisonPlan | null {
  if (!meta.compare.enabled) return null;

  const cleanA = sanitizeParams(meta, { ...meta.defaultParams, ...(input.aParameters ?? {}) });
  const cleanB = sanitizeParams(meta, { ...meta.defaultParams, ...(input.bParameters ?? {}) });

  const engineSafe = (params: ParameterValues): ParameterValues | null => {
    try {
      meta.compute(params);
      return params;
    } catch {
      try {
        meta.compute(meta.defaultParams);
        return { ...meta.defaultParams };
      } catch {
        return null;
      }
    }
  };
  const a = engineSafe(cleanA.params);
  const b = engineSafe(cleanB.params);
  if (!a || !b) return null;
  if (paramsEqual(a, b)) return null;

  const aLabel = cleanLabel(input.aLabel, 40) || cleanLabel(meta.compare.aLabel, 40) || 'Configuration A';
  const bLabel = cleanLabel(input.bLabel, 40) || cleanLabel(meta.compare.bLabel, 40) || 'Configuration B';
  const title = cleanLabel(input.title ?? `${meta.title}: ${aLabel} vs ${bLabel}`, 120) || `${meta.title}: side by side`;
  const rationale = cleanLabel(input.rationale ?? meta.compare.note ?? '', 300) || undefined;

  const caveats: string[] = [];
  for (const caveat of cleanA.caveats.slice(0, 2)) caveats.push(`Side A: ${caveat}`);
  for (const caveat of cleanB.caveats.slice(0, 2)) caveats.push(`Side B: ${caveat}`);
  if (cleanA.repaired) caveats.push('Side A contained invalid values; its repaired values were used.');
  if (cleanB.repaired) caveats.push('Side B contained invalid values; its repaired values were used.');

  return {
    simulationId: meta.id,
    a,
    b,
    aLabel,
    bLabel,
    title,
    rationale,
    caveats: [...new Set(caveats)].slice(0, 5),
    detectedFrom: options.detectedFrom ?? 'deterministic',
  };
}

/** A short summary of the differences between the two validated sides. */
export function summariseComparisonDifference(meta: RegisteredSimulation, plan: ComparisonPlan): string[] {
  const diffs: string[] = [];
  for (const spec of meta.parameters) {
    const left = plan.a[spec.key];
    const right = plan.b[spec.key];
    if (left === right) continue;
    diffs.push(`${spec.label}: ${labelFor(meta, spec.key, left)} vs ${labelFor(meta, spec.key, right)}`);
  }
  return diffs.slice(0, 6);
}
