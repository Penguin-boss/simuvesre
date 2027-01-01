import type { ExperimentConfig, ParameterValues, SimulationResult } from '../simulations/types';
import type { RegisteredSimulation } from '../simulations/registry';
import { getSimulation } from '../simulations/registry';
import { hasUnsupportedNumbers, removeUnsupportedNumericProse, verifiedRunNumbers } from './grounding';
import { parseMeasurementValue } from './quantity';
import { sanitizeParams } from './validation';
import {
  buildVerifiedFacts,
  classifyGradientDynamics,
  gradientDynamicsLabel,
  type GradientDynamics,
} from './dynamics';

/**
 * Qualitative scientific claim audit.
 *
 * Numeric grounding answers "is this number computed?". This module answers
 * "does this qualitative statement match what the engine actually did?".
 * Gradient-descent dynamics come from the deterministic classification in
 * dynamics.ts; the other models use engine-derived state (measurements) plus
 * the documented model assumptions.
 */

export interface QualitativeAudit {
  ok: boolean;
  checked: number;
  contradictions: string[];
  tags: string[];
}

export interface AuditRule {
  tag: string;
  re: RegExp;
  message: string;
  allowNegated?: boolean;
  exempt?: RegExp;
  /** Extra applicability condition evaluated on the clause (e.g. must refer to the sampled point). */
  applies?: (clause: string) => boolean;
}

export interface ClaimContext {
  key: 'a' | 'b' | 'current';
  label?: string;
  params: ParameterValues;
  result: SimulationResult;
  rules: AuditRule[];
  gradient?: GradientDynamics;
  eta?: number;
  verifiedSummary: string;
}

const fmt = (value: number, digits = 2): string => value.toFixed(digits);
const finiteOr = (value: unknown, fallback: number): number => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
};
function measurement(result: SimulationResult, label: string): { value: string; unit?: string } | undefined {
  const found = result.measurements.find((m) => m.label === label);
  return found ? { value: found.value, unit: found.unit } : undefined;
}
const measured = (result: SimulationResult, label: string): string | undefined => measurement(result, label)?.value;
const measuredNumber = (result: SimulationResult, label: string): number | null => {
  const value = measured(result, label);
  return value === undefined ? null : parseMeasurementValue(value);
};

/* ----------------------------------------------------------------------------
 * Clauses, negation and general-statement detection
 * ------------------------------------------------------------------------- */

export function splitClaimClauses(text: string): string[] {
  return text
    .split(/\n+|;\s*|(?<=[.!?])\s+|\bbut\b|\bwhereas\b|\bwhile\b|\bhowever\b|,(?!\d)/i)
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0);
}

const NEGATION_WINDOW = /\b(?:not|no|never|without|neither|nor|cannot|can't|doesn't|does not|did not|didn't|won't|will not|isn't|is not|aren't|are not|wouldn't|hasn't|haven't)\b[^.\n]{0,60}$/i;

function isNegated(clause: string, matchIndex: number): boolean {
  const rawBefore = clause.slice(Math.max(0, matchIndex - 75), matchIndex);
  // Scope negation to the coordinated clause that contains the claim, so
  // "never crosses the barrier and stays in the left basin" does not negate
  // the second verb phrase.
  const boundary = Math.max(rawBefore.lastIndexOf(' and '), rawBefore.lastIndexOf(' but '), rawBefore.lastIndexOf(','));
  const before = boundary >= 0 ? rawBefore.slice(boundary) : rawBefore;
  return NEGATION_WINDOW.test(before) || /\b(?:no|not|never)\s+$/i.test(before);
}

const GENERAL_CONDITION = /(?:[<>≤≥]|between\s+[\d.]+|\b(?:just\s+)?(?:above|below|under|over)\s+[\d.]|for\s+(?:the\s+|any\s+|a\s+)?(?:quadratic\s+)?(?:bowl|landscape|loss)|f″|curvature|1\s*\/\s*f|2\s*\/\s*f|in\s+general|typically|usually)/i;

/* ----------------------------------------------------------------------------
 * Gradient-descent claim rules (driven by the verified classification)
 * ------------------------------------------------------------------------- */

interface GradientPattern {
  tag: string;
  re: RegExp;
  claim: string;
}

const GRADIENT_PATTERNS: GradientPattern[] = [
  { tag: 'oscillation', re: /\boscillat(?:e|es|ed|ing|ion|ions|ory)\b|\bzig[\s-]?zags?(?:ing)?\b/i, claim: 'oscillation' },
  { tag: 'overshoot', re: /\bovershoot(?:s|ing|ed)?\b/i, claim: 'overshoot' },
  { tag: 'divergence', re: /\bdiverg(?:e|es|ed|ing|ence|ent)\b|\bexplod(?:e|es|ed|ing)\b|\bgrows? (?:without bound|unbounded)\b|\bunbounded\b|\bblows? up\b/i, claim: 'divergence' },
  { tag: 'sign-flip', re: /\balternat(?:e|es|ing|ion)\b[^.\n]{0,40}\b(?:sign|direction|side|around)\b|\bsign[\s-]?(?:flips?|changes?|alternat\w*)\b|\bdirection reversals?\b/i, claim: 'alternating signs / direction reversals' },
  { tag: 'monotone-convergence', re: /\bmonoton(?:e|ic|ically)\b[^.\n]{0,40}\b(?:converg\w*|approach\w*|decreas\w*|descent)|\b(?:converg\w*|approach\w*)\b[^.\n]{0,40}\bmonoton(?:e|ic|ically)\b/i, claim: 'monotone convergence' },
  { tag: 'loss-increase', re: /\bloss\b[^.\n]{0,30}\b(?:increas(?:e|es|ed|ing)|ris(?:e|es|ing)|grow(?:s|ing)?)\b|\b(?:increas(?:e|es|ing)|rising|growing)\b[^.\n]{0,25}\bloss\b/i, claim: 'a rising loss' },
  { tag: 'convergence', re: /\bconverg(?:e|es|ed|ing|ence)\b/i, claim: 'convergence' },
  { tag: 'settled-within-budget', re: /\b(?:settled|settles|reached?\s+the\s+(?:minimum|tolerance)|meets?\s+the\s+convergence\s+tolerance|converged|converges?\s+(?:in|after)\s+\d+\s+(?:iterations?|steps?))\b/i, claim: 'settling within the iteration budget' },
  { tag: 'basin-switch', re: /\b(?:cross(?:es|ed|ing)?|jump(?:s|ed|ing)?(?:\s+across)?|vault(?:s|ed|ing)?)\b[^.\n]{0,40}\b(?:the\s+)?(?:barrier|other (?:well|basin|minimum))\b|\bswitch(?:es|ed|ing)?\s+(?:to|into)\s+(?:the\s+)?(?:other|right|second)\s+(?:basin|well|minimum)\b/i, claim: 'crossing the barrier into the other basin' },
  { tag: 'stays-in-same-basin', re: /\b(?:stays?|remains?|stayed|remained)\s+in\s+(?:the\s+)?(?:same|left|starting|original)\s+(?:basin|minimum|well)\b|\b(?:cannot|can't|does not|doesn't|never|will not|won't|fails? to)\s+(?:cross|jump|escape|switch)\b[^.\n]{0,30}\b(?:barrier|basin|well|minimum)\b/i, claim: 'staying in the starting basin' },
];

function buildGradientRules(c: GradientDynamics): AuditRule[] {
  const forbidden = new Set(c.impossibleClaims);
  const rules: AuditRule[] = [];
  for (const pattern of GRADIENT_PATTERNS) {
    if (!forbidden.has(pattern.tag)) continue;
    rules.push({
      tag: pattern.tag,
      re: pattern.re,
      allowNegated: true,
      message: `claims ${pattern.claim} although the verified run is ${c.label} (${c.statement})`,
    });
  }
  return rules;
}

/* ----------------------------------------------------------------------------
 * Per-simulation rule builders (engine-derived conditions and values)
 * ------------------------------------------------------------------------- */

function buildRules(meta: RegisteredSimulation, params: ParameterValues, result: SimulationResult): AuditRule[] {
  const rules: AuditRule[] = [];

  if (meta.id === 'gradient_descent') {
    return buildGradientRules(classifyGradientDynamics(params));
  }

  if (meta.id === 'simple_pendulum') {
    const mass = finiteOr(params.mass, 1);
    const angle = finiteOr(params.initialAngle, 15);
    const period = measured(result, 'Measured period') ?? '—';
    const correction = measured(result, 'Amplitude correction') ?? '—';
    const retained = measured(result, 'Energy retained') ?? '—';
    rules.push({
      tag: 'pendulum-mass',
      allowNegated: true,
      exempt: /(?:does\s+not|doesn't|do\s+not|not|never)\s+(?:affect|change|alter|depend|depend\s+on)|independent|unchanged|same\s+(?:period|rate|frequency)|cancels?|regardless/i,
      re: /(?:(?:heavier|lighter|more\s+massive|massive|increased?|larger|greater|more)\s+(?:bob\s+)?(?:mass|weight|bob)|(?:bob\s+)?mass[^.\n]{0,25}(?:increases?|changes?|affects?|alters?))[^.\n]{0,45}\b(?:period|longer\s+period|shorter\s+period|slower|faster|swings?\s+(?:slower|faster)|longer|shorter)\b|\bperiod\b[^.\n]{0,35}\b(?:increases?|decreases?|longer|shorter|slower|faster|depends?|changes?)\b[^.\n]{0,35}\b(?:mass|weight|bob)\b/i,
      message: `suggests the period depends on the bob mass, but mass cancels from both the restoring and linear damping terms: the current period readout at m = ${fmt(mass, 1)} kg is ${period}`,
    });
    rules.push({
      tag: 'pendulum-small-angle',
      allowNegated: true,
      exempt: /not|only|fails?|breaks?|approximation|assumes|accurate\s+for\s+small|small[\s-]?angles?\b[^.]{0,20}(?:only|≪|<<)/i,
      re: /\b(?:small[\s-]?angle|2π√\(?L\/g\)?|simple\s+harmonic)\b[^.\n]{0,45}\b(?:any|every|all|large|large[\s-]?angle|wide)\b|\b(?:works?|valid|holds?|accurate)\b[^.\n]{0,25}\b(?:for\s+)?(?:any|every|all)\s+(?:release\s+)?angles?\b/i,
      message: `claims the small-angle formula applies to any angle, but at θ₀ = ${fmt(angle, 0)}° the engine reports an amplitude correction of ${correction} % relative to T₀ = 2π√(L/g)`,
    });
    if (finiteOr(params.damping, 0) > 0) {
      rules.push({
        tag: 'pendulum-damping-energy',
        allowNegated: true,
        re: /\bdamping\b[^.\n]{0,40}\b(?:does\s+not|doesn't|never|no)\s+(?:remove|dissipate|drain|reduce|lose)\b[^.\n]{0,20}\benergy\b|\bdamping\b[^.\n]{0,30}\b(?:has\s+no|no)\s+effect\s+on\s+energy\b/i,
        message: `claims damping does not remove energy, but the engine reports ${retained} % of the initial energy retained at the end of the run with linear damping`,
      });
    }
    rules.push({
      tag: 'pendulum-correction-source',
      allowNegated: true,
      exempt: /\b(?:not|never|rather than|independent)\b/i,
      re: /\b(?:amplitude|nonlinear)\s+correction\b[^.!?\n]{0,35}\b(?:due to|caused by|comes from|measures?|is a correction for)\s+(?:the\s+)?damping\b|\bdamping\b[^.!?\n]{0,25}\b(?:causes|produces|accounts for)\s+(?:the\s+)?(?:amplitude|nonlinear)\s+correction\b/i,
      message: 'attributes the amplitude correction to damping, but it compares the exact undamped nonlinear period with the small-angle approximation at the configured release angle',
    });
    rules.push({
      tag: 'pendulum-moon-gravity',
      re: /\bmoon\b[^.\n]{0,30}\b(?:has\s+)?(?:no|zero)\s+gravity\b|\bno\s+gravity\b[^.\n]{0,25}\b(?:on\s+the\s+)?moon\b|\bmoon\b[^.\n]{0,30}\bwould\s+not\s+swing\b/i,
      exempt: /not|about|approximately|1\.62/i,
      message: 'claims the Moon has no gravity, but lunar surface gravity is 1.62 m/s² (about 1/6 of Earth’s): the pendulum still swings, with a longer period',
    });
    return rules;
  }

  if (meta.id === 'wave_interference') {
    const a1 = finiteOr(params.amplitude1, 2);
    const a2 = finiteOr(params.amplitude2, 2);
    const f1 = finiteOr(params.frequency1, 0.8);
    const f2 = finiteOr(params.frequency2, 0.8);
    const unequal = Math.abs(a1 - a2) > 1e-9;
    const differentFreq = Math.abs(f1 - f2) > 1e-9;
    const speed = measured(result, 'Wave speed') ?? '—';
    const beat = measured(result, 'Beat frequency') ?? '—';
    const phase = finiteOr(params.phaseDiff, 0);

    rules.push({
      tag: 'wave-energy-destroyed',
      allowNegated: true,
      exempt: /not|conserv|never\s+destroyed|no\s+energy\s+is\s+(?:destroyed|lost)/i,
      re: /\bdestructive\b[^.\n]{0,45}\b(?:destroys?|removes?|eliminates?|annihilates?|cancels?\s+out)\b[^.\n]{0,25}\benergy\b|\benergy\b[^.\n]{0,30}\b(?:is\s+|gets?\s+)?(?:destroyed|removed|eliminated|gone|lost)\b[^.\n]{0,25}\bdestructive\b/i,
      message: 'claims destructive interference destroys wave energy, but superposition conserves energy: at cancellation points the medium is momentarily undisturbed while energy sits in the reinforcing regions',
    });
    rules.push({
      tag: 'wave-different-speeds',
      allowNegated: true,
      exempt: /not|same\s+speed|shared\s+speed|\bv\s*=\s*[\d.]+\s*m\/s/i,
      re: /\b(?:two\s+waves?|the\s+waves?|one\s+wave|second\s+wave)\b[^.\n]{0,40}\b(?:travel|move|propagate)s?\s+at\s+different\s+speeds?\b|\b(?:second|one|other)\s+wave\b[^.\n]{0,25}\b(?:travels?|moves?)\s+(?:faster|slower)\b/i,
      message: `claims the waves travel at different speeds, but both waves share the medium wave speed v = ${speed} m/s (frequency sets wavelength via λ = v/f)`,
    });
    rules.push({
      tag: 'wave-independent-lambda-f',
      allowNegated: true,
      exempt: /not|linked|λ\s*=\s*v\s*\/\s*f|v\s*\/\s*f|derived|fixes/i,
      re: /wavelength\s+and\s+frequency[^.\n]{0,35}\b(?:independen\w*|separately|freely|any\s+value)\b|\b(?:choose|set|pick)\s+(?:the\s+)?(?:wavelength|frequency)[^.\n]{0,35}\bindependen\w*\b/i,
      message: 'claims wavelength and frequency are independent, but the engine derives λ = v/f from the shared wave speed',
    });
    if (unequal) {
      rules.push({
        tag: 'wave-unequal-cancel',
        allowNegated: true,
        exempt: /partial|only\s+if|requires?\s+equal|equal\s+amplitudes?|would\s+need|if\s+the\s+amplitudes?\s+were/i,
        re: /(?:180\s*°|out[\s-]of[\s-]phase|destructive)[^.\n]{0,45}\b(?:complete|perfect|full|total|exact)\s*(?:cancellation|cancel\w*)\b|\b(?:cancel\w*\s+(?:completely|exactly|fully|perfectly)|zero\s+resultant)\b/i,
        message: `claims complete cancellation, but with unequal amplitudes ${fmt(a1, 2)} m and ${fmt(a2, 2)} m the engine gives |a₁ − a₂| = ${fmt(Math.abs(a1 - a2), 2)} m at 180° (partial cancellation); complete cancellation requires equal amplitudes`,
      });
    }
    if (differentFreq) {
      rules.push({
        tag: 'wave-steady-beats',
        allowNegated: true,
        exempt: /not|no\s+(?:single\s+)?steady|not\s+steady|varies|vary|varies\s+in\s+time|beats?|envelope/i,
        re: /\b(?:steady|constant|fixed)\s+(?:resultant|combined|total)\s*amplitude\b|\bresultant\s+amplitude\s+(?:is|stays?|remains?)\s+(?:constant|steady|fixed)\b/i,
        message: `describes a steady resultant amplitude, but f₁ = ${fmt(f1, 2)} Hz ≠ f₂ = ${fmt(f2, 2)} Hz gives beat frequency ${beat} Hz and a resultant amplitude that varies with time`,
      });
    }
    if (phase > 0 && unequal) {
      rules.push({
        tag: 'wave-zero-resultant',
        allowNegated: true,
        exempt: /if|would|were\s+equal|only\s+when\s+(?:the\s+)?amplitudes?\s+(?:are\s+)?equal|requires?/i,
        re: /\bresultant\s+amplitude\s+(?:is|equals?|becomes?|drops?\s+to|reaches?)\s+(?:exactly\s+)?zero\b|\bcomplete(?:ly)?\s+cancels?\b/i,
        message: `claims the resultant amplitude is zero, but the engine reports ${measured(result, 'Resultant amplitude') ?? '—'} m for amplitudes ${fmt(a1, 2)} m and ${fmt(a2, 2)} m at ${fmt(phase, 0)}°`,
      });
    }
    return rules;
  }

  if (meta.id === 'orbital_mechanics') {
    const orbitClass = measured(result, 'Orbit class') ?? '—';
    const energy = measuredNumber(result, 'Specific energy');
    const energyText = measured(result, 'Specific energy') ?? '—';
    const ecc = measured(result, 'Eccentricity') ?? '—';
    const bound = energy !== null ? energy < 0 : undefined;
    rules.push({
      tag: 'orbit-higher-faster',
      allowNegated: true,
      exempt: /not|slower|decrease|decreases|v_c\s*=\s*√|less\s+speed|longer\s+period/i,
      re: /\b(?:higher|larger|greater|more\s+distant)\s+(?:circular\s+)?(?:orbit|altitude|radius)\b[^.\n]{0,45}\b(?:needs?|requires?|moves?|travels?|orbits?)\b[^.\n]{0,20}\b(?:faster|more\s+speed|higher\s+speed|a\s+faster\s+speed)\b|\b(?:needs?|requires?)\s+a\s+(?:faster|higher)\s+speed\b[^.\n]{0,25}\bhigher\b|\b(?:at|in)\s+a\s+higher\s+(?:circular\s+)?orbit\b[^.\n]{0,25}\bfaster\b/i,
      message: 'claims a higher circular orbit needs a faster speed, but v_c = √(μ/r) decreases with radius: once on a higher circular orbit the satellite moves more slowly and has a longer period',
    });
    rules.push({
      tag: 'orbit-mass-period',
      allowNegated: true,
      exempt: /not|independent|cancels|does\s+not/i,
      re: /\b(?:period|orbit|speed)\b[^.\n]{0,40}\bdepends?\s+on\s+(?:the\s+)?satellite(?:'s|’s)?\s+mass\b|\bsatellite(?:'s|’s)?\s+mass\b[^.\n]{0,40}\b(?:changes?|affects?|alters?|determines?|sets?)\s+the\s+(?:period|orbit|speed)\b/i,
      message: 'claims the satellite mass changes the period/orbit, but the satellite mass cancels from the two-body acceleration; the period depends on the central mass and the semi-major axis',
    });
    rules.push({
      tag: 'orbit-engines',
      allowNegated: true,
      re: /\b(?:satellites?|spacecraft|orbit)\b[^.\n]{0,40}\b(?:stays?|stay|remains?|remained)\s+up\b[^.\n]{0,35}\b(?:engines?|thrust|propulsion)\b|\bengines?\b[^.\n]{0,35}\bkeeps?\s+(?:it|the\s+(?:satellite|spacecraft))\s+up\b/i,
      message: 'claims engines are needed to stay in orbit, but an orbiting satellite is in continuous free fall: tangential speed, not thrust, keeps it up',
    });
    rules.push({
      tag: 'orbit-no-gravity',
      allowNegated: true,
      exempt: /not|apparent|feels?|microgravity|sens(?:e|ation)\s+of/i,
      re: /\b(?:in\s+orbit|orbit\s+is|orbiting)\b[^.\n]{0,30}\b(?:no|zero)\s+gravity\b|\b(?:no|zero)\s+gravity\b[^.\n]{0,25}\b(?:in\s+orbit|in\s+space|on\s+a\s+satellite)\b/i,
      message: 'claims there is no gravity in orbit, but gravity still provides the centripetal acceleration a = GM/r²; astronauts float because they and the station fall together',
    });
    if (bound === true) {
      rules.push({
        tag: 'orbit-bound-escape',
        allowNegated: true,
        exempt: /not|no\b|never|escape\s+(?:speed|velocity)|requires?|would\s+need|if\s+v|unless|threshold/i,
        re: /\b(?:will|does|must|would)\s+(?:escape|fly\s+off|leave\s+the\s+(?:body|planet|system))\b|\b(?:orbit|trajectory)\s+(?:is|becomes?)\s+(?:unbound|open)\b|\bunbound\s+(?:orbit|trajectory)\b/i,
        message: `claims the orbit is unbound/escapes, but the engine reports ${orbitClass} with eccentricity ${ecc} and specific energy ${energyText} MJ/kg (negative → bound)`,
      });
    }
    if (bound === false) {
      rules.push({
        tag: 'orbit-unbound-bound',
        allowNegated: true,
        exempt: /not|unbound|no\s+closed|escape\s+(?:speed|velocity)|if\s+v|for\s+v\s*[<≤]|slower\s+than/i,
        re: /\b(?:bound|closed)\s+(?:orbit|trajectory)\b|\b(?:orbit|trajectory)\s+(?:is|remains?|stays?)\s+(?:a\s+)?(?:bound|closed|elliptical|circular)\b|\b(?:will\s+return|stays?\s+in\s+(?:a\s+)?closed\s+orbit)\b/i,
        message: `describes a bound/closed orbit, but the engine reports ${orbitClass} with eccentricity ${ecc} and specific energy ${energyText} MJ/kg (non-negative → unbound)`,
      });
    }
    return rules;
  }

  if (meta.id === 'matrix_transformations') {
    const det = measuredNumber(result, 'Determinant');
    const detText = measured(result, 'Determinant') ?? '—';
    const areaText = measured(result, 'Area scale') ?? '—';
    const rankText = measured(result, 'Rank') ?? '—';
    rules.push({
      tag: 'matrix-det-size',
      allowNegated: true,
      exempt: /not|area|scale\s+factor|\|\s*det\s*\|/i,
      re: /determinant[^.\n]{0,35}\b(?:is|equals?|gives?|measures?)\s+(?:the\s+)?(?:size|length|width|perimeter)\b|\bdeterminant[^.\n]{0,25}(?:size|length|width)\s+of\s+the\s+(?:shape|object)\b/i,
      message: `claims the determinant measures the shape's size/length, but |det| is the area scale factor (here |det| = ${areaText}×); det = 0 means zero area`,
    });
    rules.push({
      tag: 'matrix-neg-det',
      allowNegated: true,
      exempt: /not|orientation|flip|reverses?|same\s+area|area\s+scale|\|\s*det\s*\|/i,
      re: /negative\s+determinant[^.\n]{0,40}\b(?:makes?\s+(?:the\s+)?(?:shape|object|area)\s+smaller|smaller\s+shape|shrinks?\s+(?:the\s+)?(?:shape|area)|reduces?\s+(?:the\s+)?area)\b/i,
      message: 'claims a negative determinant makes the shape smaller, but a negative determinant reverses orientation while the area factor |det| is unchanged',
    });
    rules.push({
      tag: 'matrix-rotation-area',
      allowNegated: true,
      exempt: /not|preserv|same\s+area|unchanged|\|\s*det\s*\|/i,
      re: /\brotat(?:e|ed|ing|ion)\b[^.\n]{0,40}\b(?:changes?|alters?|affects?|modifies?)\s+(?:the\s+)?area\b|\barea\b[^.\n]{0,30}\b(?:changes?|is\s+(?:modified|altered))\b[^.\n]{0,30}\brotat/i,
      message: 'claims rotation changes the area, but a rotation matrix has determinant 1, so |det| = 1 and area is preserved',
    });
    rules.push({
      tag: 'matrix-eigen-point',
      allowNegated: true,
      exempt: /direction|line|scaled|stretch|revers|not\s+a\s+fixed/i,
      re: /eigenvector[^.\n]{0,40}\b(?:does\s+not|doesn't|never|won't)\s+(?:move|change)\b|\beigenvector[^.\n]{0,30}\bfixed\s+point\b/i,
      message: 'claims an eigenvector does not move, but an eigenvector is only a fixed direction (line through the origin): the vector is scaled or reversed by λ, not left as a fixed point',
    });
    rules.push({
      tag: 'matrix-rows-basis',
      allowNegated: true,
      exempt: /not|columns?/i,
      re: /\brows?\b[^.\n]{0,35}\b(?:are|give|form|represent|transform)\b[^.\n]{0,25}\b(?:the\s+)?(?:basis\s+vectors?|images?\s+of\s+e[₁1₂2])\b/i,
      message: 'claims the rows are the images of the basis vectors, but the columns of M are where e₁ = (1, 0) and e₂ = (0, 1) land',
    });
    if (det !== null && Math.abs(det) > 1e-9) {
      rules.push({
        tag: 'matrix-invertible',
        allowNegated: true,
        exempt: /if|would|when|to\s+make|becomes?\s+singular|singular\s+when|for\s+a\s+singular|det\s*=\s*0|determinant\s+(?:is\s+|=\s*)?0/i,
        re: /\b(?:this\s+|the\s+)?(?:matrix|transformation|map)\s+is\s+(?:not\s+invertible|non[\s-]?invertible|singular)\b|\b(?:not\s+invertible|non[\s-]?invertible|singular\s+(?:matrix|transformation|map))\b|\brank\s+(?:is\s+)?1\b|\bzero\s+area\b/i,
        message: `claims the transformation is singular/non-invertible, but the engine reports determinant ${detText} and rank ${rankText}`,
      });
    } else if (det !== null) {
      rules.push({
        tag: 'matrix-invertible',
        allowNegated: true,
        exempt: /if|would|when|were\s+invertible|non[\s-]?singular\s+case/i,
        re: /\b(?:this\s+|the\s+)?(?:matrix|transformation|map)\s+is\s+(?:invertible|non[\s-]?singular|full[\s-]?rank)\b|\b(?:invertible|full[\s-]?rank)\b[^.\n]{0,20}\brank\s+(?:is\s+)?2\b|\brank\s+(?:is\s+)?2\b/i,
        message: `claims the transformation is invertible / has rank 2, but the engine reports determinant ${detText} (zero → singular) and rank ${rankText}: it collapses the plane onto a line and is not invertible`,
      });
    }
    if (det !== null && det < 0) {
      rules.push({
        tag: 'matrix-orientation',
        allowNegated: true,
        exempt: /negative\s+determinant|if|would|when/i,
        re: /\bpreserves?\s+(?:the\s+)?orientation\b|\borientation\s+is\s+preserved\b/i,
        message: `claims orientation is preserved, but determinant ${detText} is negative: the map reverses orientation while |det| = ${areaText}× fixes the area scale`,
      });
    } else if (det !== null && det > 0) {
      rules.push({
        tag: 'matrix-orientation',
        allowNegated: true,
        exempt: /negative\s+determinant|if|would|when|reflection/i,
        re: /\b(?:reverses?|flips?|changes?)\s+(?:the\s+)?orientation\b|\borientation\s+is\s+reversed\b/i,
        message: `claims orientation is reversed, but determinant ${detText} is positive: the map preserves orientation (only a negative determinant reverses it)`,
      });
    }
    return rules;
  }

  if (meta.id === 'function_explorer') {
    const slope = measuredNumber(result, 'Slope f′(x₀)');
    const fx = measuredNumber(result, 'f(x₀)');
    const x0 = finiteOr(params.x0, 1);
    const slopeText = measured(result, 'Slope f′(x₀)') ?? '—';
    const fxText = measured(result, 'f(x₀)') ?? '—';
    const pointRef = (clause: string) => /(?:x\s*₀|x0\b|x\s*=\s*-?\d|at\s+(?:the\s+|this\s+)?point\b|at\s+this\s+point\b|here\b|current\s+point|sampled\s+point)/i.test(clause);
    rules.push({
      tag: 'fn-positive-increasing',
      allowNegated: true,
      exempt: /not|slope|derivative|f′|f'\s*\(/i,
      re: /\b(?:positive|above\s+(?:the\s+)?(?:x[\s-]?)?axis)\b[^.\n]{0,60}\b(?:always\s+)?increas\w*|\bincreas(?:es|ing)\b[^.\n]{0,40}\b(?:when|if|whenever)\b[^.\n]{0,35}\bpositive\b/i,
      message: `claims f(x) > 0 implies the function is increasing, but increasing is decided by the slope: at x₀ = ${fmt(x0, 3)} the engine reports f(x₀) = ${fxText} and slope = ${slopeText}`,
    });
    rules.push({
      tag: 'fn-derivative-value',
      allowNegated: true,
      exempt: /not|slope|rate|steepness/i,
      re: /\bderivative\b[^.\n]{0,25}\b(?:is|equals?|is\s+equal\s+to)\b[^.\n]{0,15}\b(?:the\s+)?(?:value|height|f\s*\(\s*x\s*\))(?!\w)/i,
      message: `claims the derivative equals f(x), but the derivative is the slope f′(x): at x₀ = ${fmt(x0, 3)} the engine reports slope ${slopeText} versus f(x₀) = ${fxText}`,
    });
    rules.push({
      tag: 'fn-integral-area',
      allowNegated: true,
      exempt: /not|signed|negative|net\s+area|above\s+and\s+below|only\s+(?:if|when)|unless/i,
      re: /\bintegral\b[^.\n]{0,35}\b(?:always\s+)?(?:equals?|is)\b[^.\n]{0,20}\b(?:the\s+)?(?:geometric\s+)?area\b|\bintegral\b[^.\n]{0,25}\bgeometric\s+area\b/i,
      message: 'claims the definite integral is always the geometric area, but the engine computes signed area (composite Simpson’s rule): regions below the x-axis contribute negatively',
    });
    rules.push({
      tag: 'fn-extremum',
      allowNegated: true,
      exempt: /not|may\s+be|can\s+be|inflection|saddle|horizontal|stationary/i,
      re: /\b(?:every|any|all)\s+(?:point\s+with\s+)?(?:zero|0)\s+(?:slope|derivative|gradient)\b[^.\n]{0,30}\b(?:is|must\s+be)\s+(?:a\s+)?(?:max|min|maximum|minimum)\b|\b(?:every|any|all)\s+(?:maximum|minimum|max|min)\b[^.\n]{0,30}\b(?:has|have|requires?)\s+(?:a\s+)?(?:zero|0)\s+(?:slope|gradient)\b|\b(?:f'|f′|slope)\s*=\s*0\s+[^.\n]{0,20}\b(?:always\s+means|must\s+be)\b[^.\n]{0,15}\b(?:max|min|maximum|minimum)\b/i,
      message: 'claims a zero slope always identifies a maximum/minimum, but f′(x) = 0 only marks a stationary point (it can be an inflection point, e.g. f(x) = x³ at x = 0)',
    });
    const pointApplies = (clause: string) => pointRef(clause);
    if (slope !== null && slope > 0.0005) {
      rules.push({
        tag: 'fn-direction-decreasing',
        allowNegated: true,
        exempt: /not|increas/i,
        applies: pointApplies,
        re: /\b(?:decreas(?:es|ing)|is\s+decreasing|falling|downward\s+slope|negative\s+slope)\b/i,
        message: `describes the function as decreasing/negative-slope at the sampled point, but the engine measures slope f′(x₀) = ${slopeText} (positive → increasing) at x₀ = ${fmt(x0, 3)}`,
      });
    } else if (slope !== null && slope < -0.0005) {
      rules.push({
        tag: 'fn-direction-increasing',
        allowNegated: true,
        exempt: /not|decreas/i,
        applies: pointApplies,
        re: /\b(?:increas(?:es|ing)|is\s+increasing|rising|upward\s+slope|positive\s+slope)\b/i,
        message: `describes the function as increasing/positive-slope at the sampled point, but the engine measures slope f′(x₀) = ${slopeText} (negative → decreasing) at x₀ = ${fmt(x0, 3)}`,
      });
    }
    if (fx !== null && fx > 0.0005) {
      rules.push({
        tag: 'fn-sign',
        allowNegated: true,
        exempt: /not|can\s+be|may\s+be|if|when|where/i,
        re: /(?:below|under)\s+the\s+(?:x[\s-]?)?axis(?:\s+at\s+(?:x\s*₀|this\s+point|the\s+sampled\s+point)|[^.\n]{0,20}\bhere\b|[^.\n]{0,15}f\s*\(\s*x\s*₀\s*\))|f\s*\(\s*x\s*₀\s*\)\s+is\s+negative(?!\w)|f\s*\(\s*x\s*₀\s*\)[^.\n]{0,20}(?:lies?\s+)?below\s+the\s+(?:x[\s-]?)?axis/i,
        message: `places the sampled point below the x-axis, but the engine measures f(x₀) = ${fxText} (> 0, above the axis) at x₀ = ${fmt(x0, 3)}`,
      });
    } else if (fx !== null && fx < -0.0005) {
      rules.push({
        tag: 'fn-sign',
        allowNegated: true,
        exempt: /not|can\s+be|may\s+be|if|when|where/i,
        re: /(?:above)\s+the\s+(?:x[\s-]?)?axis(?:\s+at\s+(?:x\s*₀|this\s+point|the\s+sampled\s+point)|[^.\n]{0,20}\bhere\b|[^.\n]{0,15}f\s*\(\s*x\s*₀\s*\))|f\s*\(\s*x\s*₀\s*\)\s+is\s+positive(?!\w)|f\s*\(\s*x\s*₀\s*\)[^.\n]{0,20}(?:lies?\s+)?above\s+the\s+(?:x[\s-]?)?axis/i,
        message: `places the sampled point above the x-axis, but the engine measures f(x₀) = ${fxText} (< 0, below the axis) at x₀ = ${fmt(x0, 3)}`,
      });
    }
    return rules;
  }

  if (meta.id === 'kmeans_clustering') {
    const convergedText = measured(result, 'Converged') ?? '—';
    const updates = measured(result, 'Centroid updates') ?? '—';
    const wcss = measured(result, 'Final WCSS') ?? '—';
    const reduction = measured(result, 'WCSS reduction') ?? '—';
    const distribution = String(params.distribution ?? 'blobs');
    const converged = convergedText.toLowerCase().startsWith('yes');
    rules.push({
      tag: 'km-auto-k',
      allowNegated: true,
      exempt: /not|never|needs?|must\s+be\s+told|cannot|require\s+k/i,
      re: /\bautomatic(?:ally)?\s+(?:discovers?|finds?|chooses?|selects?|determines?|infers?)\b|\balways\s+(?:finds?|discovers?|chooses?)\s+(?:the\s+)?(?:correct|right|optimal|true|best)\s+(?:number\s+of\s+)?(?:clusters?|k\b)/i,
      message: 'claims k-means chooses the number of clusters automatically, but k is a required input and the engine never infers it',
    });
    rules.push({
      tag: 'km-global',
      allowNegated: true,
      exempt: /not|never|local|no\s+guarantee|need\s+not/i,
      re: /\bglobal(?:ly)?\s+optim(?:al|um|um\s+clustering)\b|\bguarantee[sd]?\s+(?:the\s+)?global\b|\balways\s+finds?\s+(?:the\s+)?(?:best|lowest|global)\b/i,
      message: 'claims k-means reaches the globally optimal clustering, but Lloyd’s algorithm stops at a local minimum that depends on initialisation',
    });
    rules.push({
      tag: 'km-rings',
      allowNegated: true,
      exempt: /not|cannot|can't|never|fails?|cut|wedge|straight\s+(?:line|boundar)|voronoi/i,
      re: /(?:find|separate|recover|detect|cluster|identify|discover)[^.\n]{0,30}\b(?:the\s+)?(?:two\s+)?(?:concentric\s+)?rings?\b/i,
      message: distribution === 'rings'
        ? `claims k-means separates concentric rings, but its straight Voronoi boundaries cut rings into wedges (current run: k = ${String(params.clusters)}, final WCSS ${wcss})`
        : 'claims k-means can separate concentric rings, but distance-to-centroid boundaries are straight lines, so rings cannot be recovered at any k',
    });
    rules.push({
      tag: 'km-centroid-point',
      allowNegated: true,
      exempt: /not|need\s+not|usually\s+lies|mean\s+of|k-medoids/i,
      re: /\bcentroids?\b[^.\n]{0,40}\b(?:must\s+be|has\s+to\s+be|have\s+to\s+be|is\s+always|are\s+always)\b[^.\n]{0,20}\b(?:a\s+)?(?:data\s*)?points?\b|\bcentroid\s+must\s+be\s+(?:one\s+of\s+the\s+)?data\s*points?\b/i,
      message: 'claims a centroid must be a data point, but a centroid is the mean of its cluster and usually lies between points',
    });
    rules.push({
      tag: 'km-scaling',
      allowNegated: true,
      exempt: /not\s+irrelevant|matters/i,
      re: /\b(?:feature\s+)?(?:scaling|normalis\w*|normaliz\w*|units?)\b[^.\n]{0,30}\b(?:does\s+not|doesn't|do\s+not|don't|not|never)\s+matter\b|\bdoes\s+not\s+matter\s+for\s+k[\s-]?means\b/i,
      message: 'claims feature scaling does not matter, but k-means uses Euclidean distance, where an unscaled large-range feature dominates',
    });
    rules.push({
      tag: 'km-wcss-monotone',
      allowNegated: true,
      exempt: /within\s+(?:a\s+single|one)|during\s+one|at\s+every\s+(?:step|iteration)|every\s+assignment|not\s+guarantee|need\s+not|can\s+rise/i,
      re: /(?:adding|more|higher|increasing)\s+(?:clusters?|k)\s+(?:always|will\s+always|is\s+guaranteed\s+to|guaranteed\s+to)\s+(?:lowers?|reduces?|decreases?|makes?\s+lower)\b[^.\n]{0,25}\bwcss\b|\bwcss\s+(?:always|never\s+fails\s+to|is\s+guaranteed\s+to)\s+(?:falls?|fall|decreases?|decrease|drops?|drop)\b[^.\n]{0,20}\bas\s+k\b|\bwcss\s+(?:always|automatically|guaranteed\s+to)\s+(?:lowers?|falls?|decreases?)\b/i,
      message: 'claims WCSS always falls when more clusters are used, but each k restarts from new centroids and can land in a different local minimum: this engine shows WCSS rising from k to k+1 for some seeds and datasets',
    });
    if (converged) {
      rules.push({
        tag: 'km-convergence',
        allowNegated: true,
        re: /\b(?:did\s+not|didn't|failed\s+to|never)\s+converge\b|\bnot\s+converged\b|\bassignments?\s+(?:were\s+)?still\s+changing\b/i,
        message: `claims the run did not converge, but the engine reports Converged = ${convergedText} after ${updates} centroid update${updates === '1' ? '' : 's'} (final WCSS ${wcss}, reduction ${reduction} %)`,
      });
    } else {
      rules.push({
        tag: 'km-convergence',
        allowNegated: true,
        re: /\bconverged\b|\bconverges\b|\bsettled\s+into\s+a\s+stable\s+partition\b/i,
        message: `claims the run converged, but the engine reports Converged = ${convergedText} (centroid updates: ${updates})`,
      });
    }
    return rules;
  }

  return rules;
}

/* ----------------------------------------------------------------------------
 * Contexts and auditing
 * ------------------------------------------------------------------------- */

export function buildClaimContext(
  meta: RegisteredSimulation,
  params: ParameterValues,
  result: SimulationResult,
  options: { key?: ClaimContext['key']; label?: string } = {},
): ClaimContext {
  const gradient = meta.id === 'gradient_descent' ? classifyGradientDynamics(params) : undefined;
  const facts = buildVerifiedFacts(meta, params, result);
  const summary = gradient ? gradient.brief : facts.slice(0, 2).join(' ');
  return {
    key: options.key ?? 'current',
    label: options.label,
    params,
    result,
    rules: buildRules(meta, params, result),
    gradient,
    eta: gradient?.learningRate,
    verifiedSummary: summary,
  };
}

function etaMentions(clause: string): number[] {
  const matches = clause.match(/-?\d+(?:\.\d+)?/g) ?? [];
  return matches.map(Number).filter((value) => Number.isFinite(value));
}

function keywordEtaValues(clause: string): number[] {
  const values: number[] = [];
  for (const match of clause.matchAll(/(?:η|eta|learning[\s-]?rates?|step[\s-]?sizes?|lr)\s*(?:=|≈|:|is|of|to|at)?\s*(-?\d+(?:\.\d+)?)/gi)) {
    values.push(Number(match[1]));
  }
  return values;
}

function referencesCurrentRate(clause: string): boolean {
  return /\b(?:this|your|current)\s+(?:learning[\s-]?rate|step[\s-]?size|rate|run|configuration|setting)\b|\bin this run\b|\bat these settings\b|\bhere\b|\bthe run\b|\bthe iterates?\b|\bthe update\b|\bthe algorithm\b/i.test(clause);
}

function gradientSingleApplies(clause: string, ctx: ClaimContext): boolean {
  const c = ctx.gradient!;
  const eta = c.learningRate;
  const keywordValues = keywordEtaValues(clause);
  const keywordMatch = keywordValues.some((value) => Math.abs(value - eta) < 0.0051);
  const bareMatch = etaMentions(clause).some((value) => Math.abs(value - eta) < 0.0051);
  const general = GENERAL_CONDITION.test(clause);
  if (general && !keywordMatch) return false;
  return keywordMatch || bareMatch || referencesCurrentRate(clause);
}

type SideKey = 'a' | 'b';

function resolveGradientSides(clause: string, contexts: ClaimContext[]): { sides: ClaimContext[]; universal: boolean } {
  const sides = new Map<string, ClaimContext>();
  const add = (ctx: ClaimContext) => sides.set(ctx.key, ctx);
  const etaContexts = contexts.filter((ctx) => ctx.eta !== undefined);
  const general = GENERAL_CONDITION.test(clause);
  const universal = /\b(?:both|all|each|every|these|the\s+two)\b[^.\n]{0,25}\b(?:rates?|configurations?|runs?|sides?|settings?)\b|\b(?:both|all)\s+(?:of\s+them|rates?|configurations?)\b/i.test(clause);

  const keywordValues = keywordEtaValues(clause);
  if (keywordValues.length > 0) {
    for (const ctx of etaContexts) if (keywordValues.some((value) => Math.abs(value - ctx.eta!) < 0.0051)) add(ctx);
  } else if (!general) {
    const numbers = etaMentions(clause);
    for (const ctx of etaContexts) if (numbers.some((value) => Math.abs(value - ctx.eta!) < 0.0051)) add(ctx);
  } else if (universal) {
    for (const ctx of etaContexts) add(ctx);
  }

  if (/\b(?:side|configuration|config)\s*b\b|\bsecond\s+(?:configuration|side|rate|run|setting)\b/i.test(clause)) {
    const b = contexts.find((ctx) => ctx.key === 'b');
    if (b) add(b);
  }
  if (/\b(?:side|configuration|config)\s*a\b|\bfirst\s+(?:configuration|side|rate|run|setting)\b/i.test(clause)) {
    const a = contexts.find((ctx) => ctx.key === 'a');
    if (a) add(a);
  }
  for (const ctx of contexts) {
    if (ctx.label && ctx.label.length > 2 && !/^configuration\s+[ab]$/i.test(ctx.label) && clause.toLowerCase().includes(ctx.label.toLowerCase())) add(ctx);
  }
  if (/\b(?:larger|higher|bigger|fastest|largest|highest)\b/i.test(clause) && etaContexts.length > 1) {
    const max = etaContexts.reduce((best, ctx) => (ctx.eta! > best.eta! ? ctx : best), etaContexts[0]);
    add(max);
  }
  if (/\b(?:smaller|lower|slowest|smallest|lowest)\b/i.test(clause) && etaContexts.length > 1) {
    const min = etaContexts.reduce((best, ctx) => (ctx.eta! < best.eta! ? ctx : best), etaContexts[0]);
    add(min);
  }
  if (universal) for (const ctx of contexts) add(ctx);
  return { sides: [...sides.values()], universal };
}

function resolveStateSides(clause: string, contexts: ClaimContext[]): ClaimContext[] {
  const sides = new Map<string, ClaimContext>();
  if (/\b(?:side|configuration|config)\s*b\b|\bsecond\s+(?:configuration|side|case|run|setting)\b/i.test(clause)) {
    const b = contexts.find((ctx) => ctx.key === 'b');
    if (b) sides.set('b', b);
  }
  if (/\b(?:side|configuration|config)\s*a\b|\bfirst\s+(?:configuration|side|case|run|setting)\b/i.test(clause)) {
    const a = contexts.find((ctx) => ctx.key === 'a');
    if (a) sides.set('a', a);
  }
  for (const ctx of contexts) {
    if (ctx.label && ctx.label.length > 2 && !/^configuration\s+[ab]$/i.test(ctx.label) && clause.toLowerCase().includes(ctx.label.toLowerCase())) {
      sides.set(ctx.key, ctx);
    }
  }
  return [...sides.values()];
}

const MYTH_CONTEXT = /^\s*(?:[-•*]\s*)?\b(?:myth|misconception|common\s+misconception|false\s+claim|matched\s+misconception|a\s+classmate\s+says|a\s+student\s+(?:might|may|could)\s+(?:say|claim|think|believe)|some(?:one|\s+students?)\s+(?:might|may)\s+(?:think|say|claim))\b[^.\n]{0,40}?[:\-—]/i;

/**
 * Questions, quoted claims and "Myth:" / "Matched misconception:" lines report
 * or ask about a belief rather than assert it, so they are not treated as the
 * answer's own scientific claim.
 */
function isQuotedOrReportedBelief(clause: string): boolean {
  if (/\?/.test(clause)) return true;
  if (MYTH_CONTEXT.test(clause)) return true;
  if (/\b(?:misconception|myth|wrong\s+with\s+(?:that|this|the)\s+claim|claim\s+fails?|commonly\s+(?:believed|thought|said)|students?\s+often)\b/i.test(clause)) return true;
  return false;
}

function isInsideQuotedSpan(clause: string, index: number): boolean {
  const re = /[“"‘][^”"’]*[”"’]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(clause)) !== null) {
    if (index >= match.index && index <= match.index + match[0].length) return true;
  }
  return false;
}

function runRule(clause: string, rule: AuditRule): number | null {
  const match = rule.re.exec(clause);
  if (!match) return null;
  if (rule.exempt && rule.exempt.test(clause)) return null;
  if (rule.applies && !rule.applies(clause)) return null;
  if (rule.allowNegated && isNegated(clause, match.index)) return null;
  // A claim quoted inside the sentence (e.g. reporting a student's prediction
  // or a misconception) is not the answer's own assertion.
  if (isInsideQuotedSpan(clause, match.index)) return null;
  return match.index;
}

/** Audits text against a single simulation context (Copilot answers, demo replies, single-experiment plans). */
export function auditQualitativeClaims(
  text: string,
  input: { meta: RegisteredSimulation; params: ParameterValues; result: SimulationResult },
): QualitativeAudit {
  const context = buildClaimContext(input.meta, input.params, input.result);
  return auditWithContexts(text, [context], input.meta);
}

function auditWithContexts(text: string, contexts: ClaimContext[], meta: RegisteredSimulation): QualitativeAudit {
  if (!text.trim()) return { ok: true, checked: 0, contradictions: [], tags: [] };
  const isGradient = meta.id === 'gradient_descent';
  let checked = 0;
  const contradictions: string[] = [];
  const tags: string[] = [];
  const record = (rule: AuditRule) => {
    checked++;
    if (!tags.includes(rule.tag)) tags.push(rule.tag);
    if (!contradictions.includes(rule.message)) contradictions.push(rule.message);
  };

  for (const clause of splitClaimClauses(text)) {
    if (!clause) continue;
    if (isQuotedOrReportedBelief(clause)) continue;
    if (contexts.length === 1) {
      const ctx = contexts[0];
      if (isGradient && !gradientSingleApplies(clause, ctx)) continue;
      for (const rule of ctx.rules) {
        if (runRule(clause, rule) !== null) record(rule);
      }
      continue;
    }
    if (isGradient) {
      const { sides, universal } = resolveGradientSides(clause, contexts);
      if (sides.length === 0) continue;
      if (sides.length === 1 || universal) {
        for (const ctx of sides) {
          for (const rule of ctx.rules) if (runRule(clause, rule) !== null) record(rule);
          if (universal && sides.length > 1) {
            // "both rates overshoot": the claim is false if any named side forbids it.
            break;
          }
        }
      } else {
        // A clause naming several rates without plural language: only flag when
        // every named side forbids the same claim.
        for (const rule of sides[0].rules) {
          if (!sides.every((ctx) => ctx.rules.some((r) => r.tag === rule.tag))) continue;
          if (runRule(clause, rule) !== null) record(rule);
        }
      }
      continue;
    }
    const resolved = resolveStateSides(clause, contexts);
    if (resolved.length > 0) {
      for (const ctx of resolved) for (const rule of ctx.rules) if (runRule(clause, rule) !== null) record(rule);
      continue;
    }
    // No explicit side reference: apply only rules that hold for every side.
    for (const rule of contexts[0].rules) {
      if (!contexts.every((ctx) => ctx.rules.some((r) => r.tag === rule.tag))) continue;
      if (runRule(clause, rule) !== null) record(rule);
    }
  }
  return { ok: contradictions.length === 0, checked, contradictions, tags };
}

export function formatQualitativeWarning(audit: QualitativeAudit): string | undefined {
  if (audit.ok || audit.contradictions.length === 0) return undefined;
  return `Qualitative claim check: the reply repeated a claim that contradicts the deterministic engine (${audit.contradictions.slice(0, 2).join('; ')}). The engine-verified statement replaces it.`;
}

/** True when text contains a claim tag that is impossible for the given gradient classification. */
export function textClaimsForbiddenTag(text: string, gradient: GradientDynamics): string[] {
  const forbidden = new Set(gradient.impossibleClaims);
  const hits: string[] = [];
  for (const pattern of GRADIENT_PATTERNS) {
    if (!forbidden.has(pattern.tag)) continue;
    if (pattern.re.test(text)) hits.push(pattern.tag);
  }
  return hits;
}

/* ----------------------------------------------------------------------------
 * Repair + configuration guard
 * ------------------------------------------------------------------------- */

function clipAtSentence(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const clip = text.slice(0, maxLength);
  const lastSentence = Math.max(clip.lastIndexOf('. '), clip.lastIndexOf('.\n'), clip.lastIndexOf('."'));
  if (lastSentence > 40) return clip.slice(0, lastSentence + 1);
  // No sentence boundary: prefer a word boundary over cutting through a word.
  const lastSpace = clip.lastIndexOf(' ');
  return lastSpace > 40 ? clip.slice(0, lastSpace).trimEnd() : clip;
}

function splitSentencesPreservingLines(text: string): string[][] {
  return text.split('\n').map((line) => line.split(/(?<=[.!?])\s+/).filter((part) => part.trim().length > 0));
}

/** Removes sentences containing contradictory qualitative claims and appends engine-verified facts. */
export function repairQualitativeClaims(
  text: string,
  input: { meta: RegisteredSimulation; params: ParameterValues; result: SimulationResult },
): { text: string; audit: QualitativeAudit; repaired: boolean } {
  const context = buildClaimContext(input.meta, input.params, input.result);
  return repairWithContexts(text, [context], input.meta).result;
}

function repairWithContexts(
  text: string,
  contexts: ClaimContext[],
  meta: RegisteredSimulation,
  limits: { maxLength?: number; correctionLimit?: number } = {},
): { result: { text: string; audit: QualitativeAudit; repaired: boolean }; dropped: number } {
  const fullAudit = auditWithContexts(text, contexts, meta);
  if (fullAudit.ok) return { result: { text, audit: fullAudit, repaired: false }, dropped: 0 };

  const lines = splitSentencesPreservingLines(text);
  const outLines: string[] = [];
  let dropped = 0;
  const residualContradictions: string[] = [];
  const residualTags: string[] = [];
  let checked = fullAudit.checked;

  for (const sentences of lines) {
    if (sentences.length === 0) { outLines.push(''); continue; }
    const kept: string[] = [];
    for (const sentence of sentences) {
      const audit = auditWithContexts(sentence, contexts, meta);
      if (audit.ok) kept.push(sentence);
      else {
        dropped += 1;
        checked = Math.max(checked, audit.checked);
        for (const tag of audit.tags) if (!residualTags.includes(tag)) residualTags.push(tag);
        for (const message of audit.contradictions) if (!residualContradictions.includes(message)) residualContradictions.push(message);
      }
    }
    if (kept.length > 0) outLines.push(kept.join(' '));
  }
  let cleaned = outLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  let correction = contexts
    .map((ctx) => ctx.verifiedSummary)
    .filter(Boolean)
    .join(' ');
  if (limits.correctionLimit) correction = clipAtSentence(correction, limits.correctionLimit);
  cleaned = cleaned.length > 0 ? `${cleaned}\n\nEngine verification: ${correction}` : `Engine verification: ${correction}`;
  if (limits.maxLength && cleaned.length > limits.maxLength) cleaned = clipAtSentence(cleaned, limits.maxLength);

  const audit: QualitativeAudit = {
    ok: false,
    checked,
    contradictions: residualContradictions.length > 0 ? residualContradictions : fullAudit.contradictions,
    tags: residualTags.length > 0 ? residualTags : fullAudit.tags,
  };
  return { result: { text: cleaned, audit, repaired: true }, dropped };
}

export interface GuardedExperiment {
  config: ExperimentConfig;
  repairs: string[];
}

function forbiddenTagsEverywhere(text: string, contexts: ClaimContext[]): string[] {
  let common: string[] | null = null;
  for (const ctx of contexts) {
    if (!ctx.gradient) return [];
    const tags = textClaimsForbiddenTag(text, ctx.gradient);
    common = common === null ? tags : common.filter((tag) => tags.includes(tag));
  }
  return common ?? [];
}

/**
 * A prediction question may legitimately ask "will it overshoot?" or list the
 * possible regimes. It is only replaced when it presupposes a false outcome:
 * a declarative sentence that contradicts the engine, or a why/how/which/what
 * question whose embedded claim is impossible for every compared run.
 */
function gradientPredictionHasFalsePremise(question: string, contexts: ClaimContext[], meta: RegisteredSimulation): boolean {
  const neutralList = /\b(?:predict|whether|compare)\b/i.test(question) && /\bor\b|regime/i.test(question);
  const sentences = question.split(/(?<=[.!?])\s+|\n+/).map((part) => part.trim()).filter(Boolean);
  for (const sentence of sentences) {
    const isQuestion = /\?$/.test(sentence);
    if (isQuestion) {
      const presupposes = /^(?:why|how|which|what)\b/i.test(sentence) && !/\b(?:or|whether|regime|predict)\b/i.test(sentence);
      if (presupposes && forbiddenTagsEverywhere(sentence, contexts).length > 0) return true;
      continue;
    }
    if (!neutralList && !auditWithContexts(sentence, contexts, meta).ok) return true;
  }
  return false;
}

/**
 * Audits and repairs the generated explanatory text of an ExperimentConfig,
 * including both sides of a comparison, so it cannot contradict deterministic
 * engine results. For gradient-descent comparisons the labels and rationale are
 * pinned to the verified dynamics classification.
 */
export function guardExperimentConfig(config: ExperimentConfig, options: { trustedPlannerText?: ReadonlySet<string> } = {}): GuardedExperiment {
  if (config.status !== 'supported' || !config.simulationId) return { config, repairs: [] };
  const meta = getSimulation(config.simulationId);
  if (!meta) return { config, repairs: [] };

  const cleanA = sanitizeParams(meta, config.parameters).params;
  let resultA: SimulationResult;
  try {
    resultA = meta.compute(cleanA);
  } catch {
    return { config, repairs: [] };
  }

  const repairs: string[] = [];
  const isGradient = meta.id === 'gradient_descent';
  const ctxA = buildClaimContext(meta, cleanA, resultA, { key: config.comparison ? 'a' : 'current', label: config.comparison?.aLabel });
  let ctxB: ClaimContext | undefined;
  let evidenceB: ReturnType<typeof verifiedRunNumbers> | undefined;
  if (config.comparison) {
    const cleanB = sanitizeParams(meta, config.comparison.b).params;
    let resultB: SimulationResult | null = null;
    try { resultB = meta.compute(cleanB); } catch { resultB = null; }
    if (resultB) {
      ctxB = buildClaimContext(meta, cleanB, resultB, { key: 'b', label: config.comparison.bLabel });
      if (options.trustedPlannerText) evidenceB = verifiedRunNumbers(meta, cleanB, resultB);
    }
  }
  const contexts = ctxB ? [ctxA, ctxB] : [ctxA];

  const repairedConfig: ExperimentConfig = { ...config, caveats: config.caveats ? [...config.caveats] : undefined, comparison: config.comparison ? { ...config.comparison } : undefined };
  const auditText = (text: string) => auditWithContexts(text, contexts, meta);
  if (options.trustedPlannerText) {
    const trusted = options.trustedPlannerText;
    const a = verifiedRunNumbers(meta, cleanA, resultA);
    const bad = (text: string, evidence = a, comparisonB?: typeof a) => !trusted.has(text)
      && hasUnsupportedNumbers(text, evidence, { comparisonB, settingsOnly: true });
    const badShared = (text: string) => bad(text, a, evidenceB);
    let changed = false;
    const repair = (text: string, fallback: string) => {
      if (!badShared(text)) return text;
      changed = true;
      const preserved = removeUnsupportedNumericProse(text, badShared);
      if (!auditText(text).ok) {
        const verification = contexts.map((ctx) => ctx.verifiedSummary).join(' ');
        return clipAtSentence([preserved, `Engine verification: ${verification}`].filter(Boolean).join('\n\n'), 700);
      }
      return preserved || fallback;
    };
    if (badShared(repairedConfig.title)) {
      repairedConfig.title = meta.title;
      changed = true;
    }
    repairedConfig.description = repair(repairedConfig.description, meta.description);
    if (repairedConfig.predictionQuestion && badShared(repairedConfig.predictionQuestion)) {
      repairedConfig.predictionQuestion = 'What do you predict will change in the engine readouts, and how can you test that prediction?';
      changed = true;
    }
    const filter = (items: string[]) => items.filter((item) => {
      if (!badShared(item)) return true;
      changed = true;
      return false;
    });
    const plan = repairedConfig.comparison;
    if (plan && evidenceB) {
      if (bad(plan.aLabel) || bad(plan.bLabel, evidenceB)) {
        if (bad(plan.aLabel)) plan.aLabel = 'Configuration A';
        if (bad(plan.bLabel, evidenceB)) plan.bLabel = 'Configuration B';
        repairedConfig.caveats = repairedConfig.caveats?.map((text) => /^Comparison detected:/i.test(text)
          ? 'Comparison detected. Open Compare mode to run both validated configurations side by side.' : text);
        changed = true;
      }
      if (plan.title) plan.title = repair(plan.title, `${meta.title}: Compare configurations`);
      if (plan.rationale) plan.rationale = repair(plan.rationale, 'Compare the engine readouts for each validated configuration.');
    }
    const objectives = filter(repairedConfig.learningObjectives);
    repairedConfig.learningObjectives = objectives.length ? objectives : meta.learning.objectives.slice(0, 3);
    if (repairedConfig.caveats) repairedConfig.caveats = repairedConfig.caveats.map((text) => repair(text, '')).filter(Boolean);
    if (repairedConfig.notes) repairedConfig.notes = filter(repairedConfig.notes);
    if (changed) repairs.push('Removed unsupported numerical claims from the proposed experiment text.');
  }
  const titleContradicts = Boolean(config.title && !auditText(config.title).ok);

  // --- Free-text fields --------------------------------------------------------
  const repairField = (field: 'description' | 'predictionQuestion', maxLength: number, label: string) => {
    const value = repairedConfig[field];
    if (!value || auditText(value).ok) return;
    const { result } = repairWithContexts(value, contexts, meta, { maxLength });
    repairedConfig[field] = result.text;
    repairs.push(`Replaced contradictory scientific wording in the ${label}.`);
  };
  repairField('description', 700, 'description');
  repairField('predictionQuestion', 320, 'prediction question');

  if (repairedConfig.caveats) {
    let caveatChanged = false;
    repairedConfig.caveats = repairedConfig.caveats.map((caveat) => {
      if (auditText(caveat).ok) return caveat;
      const { result } = repairWithContexts(caveat, contexts, meta, { maxLength: 420, correctionLimit: 360 });
      caveatChanged = true;
      return result.text;
    });
    if (caveatChanged) repairs.push('Corrected a caveat that contradicted the engine.');
  }

  // --- Comparison labels + rationale ------------------------------------------
  if (repairedConfig.comparison && ctxB) {
    const plan = repairedConfig.comparison;
    // Labels are audited against their own side only. For gradient descent the
    // labels are always pinned to the verified classification so the planner,
    // Compare mode and history cannot show a regime word the engine contradicts.
    const aAudit = auditWithContexts(plan.aLabel, [ctxA], meta);
    const pinnedA = isGradient && ctxA.gradient ? gradientDynamicsLabel(ctxA.gradient) : undefined;
    if (pinnedA) {
      if (plan.aLabel !== pinnedA) {
        if (!aAudit.ok) repairs.push('Replaced a side-A label that contradicted the engine.');
        plan.aLabel = pinnedA;
      }
    } else if (!aAudit.ok) {
      plan.aLabel = 'Configuration A';
      repairs.push('Replaced a side-A label that contradicted the engine.');
    }
    const bAudit = auditWithContexts(plan.bLabel, [ctxB], meta);
    const pinnedB = isGradient && ctxB.gradient ? gradientDynamicsLabel(ctxB.gradient) : undefined;
    if (pinnedB) {
      if (plan.bLabel !== pinnedB) {
        if (!bAudit.ok) repairs.push('Replaced a side-B label that contradicted the engine.');
        plan.bLabel = pinnedB;
      }
    } else if (!bAudit.ok) {
      plan.bLabel = 'Configuration B';
      repairs.push('Replaced a side-B label that contradicted the engine.');
    }
    if (isGradient && ctxA.gradient && ctxB.gradient) {
      const rationale = `${ctxA.gradient.brief} ${ctxB.gradient.brief}`.slice(0, 600);
      if (plan.rationale !== rationale) {
        plan.rationale = rationale;
        repairs.push('Pinned the comparison rationale to the engine-verified dynamics classification.');
      }
    } else if (plan.rationale && !auditText(plan.rationale).ok) {
      const { result } = repairWithContexts(plan.rationale, contexts, meta, { maxLength: 650 });
      plan.rationale = result.text;
      repairs.push('Replaced contradictory scientific wording in the comparison rationale.');
    }
    if (plan.title && !auditText(plan.title).ok) {
      plan.title = `${meta.title}: ${plan.aLabel} vs ${plan.bLabel}`.slice(0, 120);
      repairs.push('Replaced a comparison title that contradicted the engine.');
    }
  }

  // --- Gradient-descent prediction questions: a false premise is replaced ---
  if (isGradient && repairedConfig.predictionQuestion && gradientPredictionHasFalsePremise(repairedConfig.predictionQuestion, contexts, meta)) {
    if (ctxB) {
      repairedConfig.predictionQuestion = `Compare run A (${repairedConfig.comparison?.aLabel}) with run B (${repairedConfig.comparison?.bLabel}): predict the regime each run follows and explain which quantity controls it.`.slice(0, 320);
    } else {
      repairedConfig.predictionQuestion = 'Predict whether this run converges monotonically, oscillates while converging, oscillates without settling, or diverges — then explain why using the loss landscape and η.';
    }
    repairs.push('Replaced a prediction question whose premise contradicted the verified dynamics.');
  }

  // --- Title fallback (after labels are fixed so the fallback is accurate) ----
  if (titleContradicts) {
    const fallback = repairedConfig.comparison
      ? `${meta.title}: ${repairedConfig.comparison.aLabel} vs ${repairedConfig.comparison.bLabel}`
      : meta.title;
    repairedConfig.title = fallback.slice(0, 140);
    repairs.push('Replaced a title that contradicted the engine with a verified description.');
  }

  if (repairs.length > 0) {
    const existing = repairedConfig.notes ?? [];
    const added = [...new Set(repairs)].slice(0, 2).map((item) => `Scientific guard: ${item}`);
    repairedConfig.notes = [...existing, ...added].slice(-5);
  }
  return { config: repairedConfig, repairs: [...new Set(repairs)] };
}
