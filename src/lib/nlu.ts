import type { Difficulty } from '../simulations/types';
import { CATEGORIES, getSimulation, simulations } from '../simulations/registry';
import { parseQuantities, type Quantity } from './quantity';

/**
 * Deterministic natural-language interpretation used by Demo Mode, as a
 * planning aid for the live model, and as a hard guard against out-of-scope
 * requests. It never executes model or user code.
 */

export interface OutOfScopeInfo {
  concept: string;
  reason: string;
  suggestions: string[];
}

export interface ConceptCandidate {
  simulationId: string;
  score: number;
  matched: string[];
}

export interface AmbiguityInfo {
  reason: 'multiple_concepts' | 'vague';
  question: string;
  candidates: ConceptCandidate[];
  options: Array<{ simulationId: string; title: string; reason: string }>;
}

export interface PromptInterpretation {
  kind: 'match' | 'ambiguous' | 'unsupported';
  prompt: string;
  candidates: ConceptCandidate[];
  top?: ConceptCandidate;
  confidence: 'low' | 'medium' | 'high';
  isComparisonRequest: boolean;
  ambiguity?: AmbiguityInfo;
  outOfScope?: OutOfScopeInfo;
  quantities: Quantity[];
}

/** Concepts the platform demonstrably cannot simulate; checked before concept matching. */
const OUT_OF_SCOPE: Array<{ concept: string; re: RegExp; reason: string; suggestions: string[] }> = [
  {
    concept: 'standing waves',
    re: /\bstanding\s+waves?\b|\bvibrating\s+string\b|\bnodes?\s+and\s+antinodes?\b/i,
    reason:
      'Standing waves in a fixed cavity are not currently simulated. The Wave Interference lab models two travelling waves in the same direction; it does not reproduce nodes of a standing-wave resonator, so it has not been substituted here.',
    suggestions: ['wave_interference'],
  },
  {
    concept: 'projectile motion',
    re: /\bprojectiles?\b|\btrajectory of (?:a |the )?(?:ball|projectile|object)\b|\bfree[\s-]?fall\b|\bkinematic(?:s| equations?)?\b|\blaunched at an angle\b/i,
    reason:
      'Projectile motion, free fall and launch-angle kinematics are not currently simulated. No substitute laboratory was loaded.',
    suggestions: ['orbital_mechanics', 'simple_pendulum'],
  },
  {
    concept: 'double pendulum',
    re: /\bdouble\s+pendulum\b|\bchaotic pendulum\b/i,
    reason:
      'The Double Pendulum (chaotic dynamics) is not currently simulated. The Simple Pendulum lab models a single idealised bob and does not reproduce chaos.',
    suggestions: ['simple_pendulum', 'wave_interference'],
  },
  {
    concept: 'chemistry',
    re: /\bchemistry\b|\bchemical reaction\b|\bacids?\b|\bbases?\b(?!\s*on\b)|\btitration\b|\bmolecules?\b|\bperiodic table\b|\bpH\b|\bstoichiometr/i,
    reason: 'Chemistry laboratories (reactions, acids and bases, molecular structure) are not implemented yet.',
    suggestions: ['function_explorer', 'wave_interference'],
  },
  {
    concept: 'optics',
    re: /\boptics?\b|\brefraction\b|\blenses?\b|\bdoppler\b|\bdiffraction grating\b|\bmirrors?\b/i,
    reason: 'Optics laboratories (refraction, lenses, Doppler effect) are not implemented yet.',
    suggestions: ['wave_interference', 'simple_pendulum'],
  },
  {
    concept: 'electricity and magnetism',
    re: /\bcircuits?\b|\bresistors?\b|\bohm'?s law\b|\bcapacitors?\b|\belectric fields?\b|\bmagnetic fields?\b|\binduction\b|\bvoltage\b|\bcurrent through\b/i,
    reason: 'Electricity and magnetism laboratories are not implemented yet.',
    suggestions: ['orbital_mechanics', 'wave_interference'],
  },
  {
    concept: 'thermodynamics',
    re: /\bthermodynamics?\b|\bentropy\b|\bheat engine\b|\bideal gas\b|\bcarnot\b|\bspecific heat\b/i,
    reason: 'Thermodynamics laboratories are not implemented yet.',
    suggestions: ['wave_interference', 'gradient_descent'],
  },
  {
    concept: 'modern physics',
    re: /\bquantum\b|\brelativity\b|\bphotoelectric\b|\bradioactive\b|\bhalf[\s-]life\b|\bnuclear\b|\bblack hole\b/i,
    reason: 'Modern physics laboratories (quantum, relativity, nuclear) are not implemented yet.',
    suggestions: ['orbital_mechanics', 'wave_interference'],
  },
  {
    concept: 'computer science algorithms',
    re: /\bsorting algorithm\b|\bbinary search\b|\bgraph algorithms?\b|\bdata structures?\b|\brecursion\b|\bcomplexity\b|\bturing\b|\bhash table\b/i,
    reason: 'Algorithm and data-structure laboratories are not implemented yet.',
    suggestions: ['gradient_descent', 'kmeans_clustering'],
  },
  {
    concept: 'biology',
    re: /\bbiolog(?:y|ical)\b|\bmitosis\b|\bDNA\b|\bprotein\b|\bphotosynthesis\b|\bevolution\b|\bgenetics?\b/i,
    reason: 'Biology laboratories are not implemented yet.',
    suggestions: ['function_explorer', 'kmeans_clustering'],
  },
];

export function detectOutOfScope(prompt: string): OutOfScopeInfo | undefined {
  for (const item of OUT_OF_SCOPE) {
    if (item.re.test(prompt)) return { concept: item.concept, reason: item.reason, suggestions: item.suggestions };
  }
  return undefined;
}

interface ConceptTerm {
  re: RegExp;
  weight: number;
  label: string;
}

/**
 * Concept lexicon scored only by explicit scientific terms. Vague or generic
 * wording (e.g. "show me something cool") scores zero and becomes a
 * clarification request instead of a random lab.
 */
const CONCEPTS: Record<string, ConceptTerm[]> = {
  simple_pendulum: [
    { re: /\bpendulums?\b/i, weight: 6, label: 'pendulum' },
    { re: /\bsimple harmonic\b|\bshm\b/i, weight: 5, label: 'simple harmonic motion' },
    { re: /\boscillat(?:e|es|ed|ing|ion|ions)\b/i, weight: 3, label: 'oscillation' },
    { re: /\bgrandfather clock\b|\bclock pendulum\b|\bswings?\b/i, weight: 3, label: 'swing' },
    { re: /\brelease angle\b|\bamplitude of (?:a )?swing\b/i, weight: 2, label: 'swing amplitude' },
  ],
  wave_interference: [
    { re: /\binterfer(?:e|es|ed|ing|ence)\b/i, weight: 6, label: 'interference' },
    { re: /\bsuperposition\b/i, weight: 5, label: 'superposition' },
    { re: /\bconstructive\b|\bdestructive\b/i, weight: 4, label: 'interference type' },
    { re: /\bbeats?\b/i, weight: 4, label: 'beats' },
    { re: /\bwavelengths?\b/i, weight: 4, label: 'wavelength' },
    { re: /\btwo (?:travelling|traveling )?waves?\b|\bsum of two waves\b/i, weight: 4, label: 'two waves' },
    { re: /\bphase difference\b|\bin phase\b|\bout of phase\b|\bquadrature\b/i, weight: 3, label: 'phase' },
    { re: /\bwaves?\b/i, weight: 3, label: 'wave' },
    { re: /\bfrequenc(?:y|ies)\b/i, weight: 2, label: 'frequency' },
  ],
  orbital_mechanics: [
    { re: /\borbit(?:s|al|ing)?\b/i, weight: 6, label: 'orbit' },
    { re: /\bsatellites?\b/i, weight: 5, label: 'satellite' },
    { re: /\bkepler\b/i, weight: 5, label: 'Kepler' },
    { re: /\bescape (?:velocity|trajectory|speed)\b|\bhyperbolic\b|\bparabolic\b/i, weight: 4, label: 'escape' },
    { re: /\bcircular speed\b|\bperiapsis\b|\bapoapsis\b|\beccentricity\b/i, weight: 4, label: 'orbital geometry' },
    { re: /\bspacecraft\b|\bgravitational slingshot\b/i, weight: 3, label: 'spacecraft' },
  ],
  matrix_transformations: [
    { re: /\bmatri(?:x|ces)\b/i, weight: 6, label: 'matrix' },
    { re: /\blinear (?:transform|transformation|map)\b/i, weight: 5, label: 'linear transformation' },
    { re: /\bdeterminant\b/i, weight: 4, label: 'determinant' },
    { re: /\beigen(?:value|vector)s?\b/i, weight: 4, label: 'eigenvalue' },
    { re: /\brotation matrix\b|\brotat(?:e|es|ing) a (?:2d|two-dimensional)|\brotat(?:e|es|ed|ing|ion|ions)\s+by\s+\d+|\breflect(?:ion|ions|ed|ing)?\s+(?:matrix|across|in|over|about)\b/i, weight: 4, label: 'geometric transform' },
    { re: /\bshear\b|\bsingular (?:matrix|projection)\b|\bbasis vectors?\b/i, weight: 3, label: 'matrix operation' },
    { re: /\breflect(?:ion|ions|ed|ing)?\b/i, weight: 3, label: 'reflection' },
  ],
  function_explorer: [
    { re: /\bf\s*\(\s*x\s*\)/i, weight: 6, label: 'f(x)' },
    { re: /\bparabol(?:a|ic)\b|\bquadratic (?:function|curve|graph)\b/i, weight: 4, label: 'parabola' },
    { re: /\bcubic\b|\bpolynomial\b/i, weight: 4, label: 'polynomial' },
    { re: /\btrig(?:onometric)?\b|\bsine\b|\bcosine\b/i, weight: 4, label: 'trigonometric function' },
    { re: /\bexponential (?:function|growth|decay|curve)\b/i, weight: 3, label: 'exponential' },
    { re: /\bderivatives?\b|\btangent (?:line|slope)\b/i, weight: 3, label: 'derivative' },
    { re: /\bintegral\b|\barea under (?:the )?curve\b/i, weight: 3, label: 'integral' },
    { re: /\bcritical points?\b|\broots? of (?:a |the )?function\b/i, weight: 3, label: 'critical point' },
    { re: /\bfunctions?\b|\bgraph(?:ing)? (?:a |the )?(?:function|curve)\b/i, weight: 2, label: 'function' },
  ],
  gradient_descent: [
    { re: /\bgradient descent\b/i, weight: 6, label: 'gradient descent' },
    { re: /\blearning[\s-]?rates?\b/i, weight: 5, label: 'learning rate' },
    { re: /\bloss function\b|\bdouble[\s-]?well\b/i, weight: 4, label: 'loss landscape' },
    { re: /\bovershoot(?:s|ing)?\b|\bstep size\b/i, weight: 3, label: 'step size' },
    { re: /\bgradient\b|\bconverg(?:e|es|ed|ence)\b|\bdiverge(?:s|d|nce)?\b|\bbackpropagation\b/i, weight: 2, label: 'optimisation' },
    { re: /\boptimi[sz](?:e|er|ation|ing)\b/i, weight: 2, label: 'optimisation' },
  ],
  kmeans_clustering: [
    { re: /\bk[\s-]?means\b/i, weight: 6, label: 'k-means' },
    { re: /\bcluster(?:s|ing|ed)?\b/i, weight: 5, label: 'clustering' },
    { re: /\bcentroids?\b/i, weight: 4, label: 'centroid' },
    { re: /\bk\s*=\s*\d+\b/i, weight: 4, label: 'k value' },
    { re: /\bunsupervised\b/i, weight: 3, label: 'unsupervised learning' },
  ],
};

const COMPARISON_RE = /\bcompare\b|\bcomparison\b|\bversus\b|\bvs\.?\b|\bside[\s-]by[\s-]side\b|\bdifference between\b|\bwhich (?:is|has|gives|produces) (?:larger|smaller|bigger|faster|slower|longer|shorter|higher|lower|more|less)\b|\bcontrast\b|\beither\b.*\bor\b/i;

/** Extra comparison cues: two named cases, or explicitly different settings. */
const COMPARISON_CUE_RE = /\b(?:two|both)\s+(?:different\s+)?(?:oscillat\w*|pendulums?|orbits?|matri(?:x|ces)|config(?:uration)?s?|settings?|cases?|scenarios?|experiments?|systems?|values?)\b|\bdifferent (?:learning[\s-]?rates?|values?|settings?|configurations?|lengths?|angles?|masses?|phases?|k values?|seeds?|distributions?)\b/i;

export function isComparisonRequest(prompt: string): boolean {
  const text = prompt.trim();
  if (!text) return false;
  if (COMPARISON_RE.test(text)) return true;
  // "different learning rates" / "two oscillating systems" express a comparison
  // only when a second side can be inferred or a "different" setting is named.
  return COMPARISON_CUE_RE.test(text);
}

function scoreConcepts(prompt: string): ConceptCandidate[] {
  const candidates: ConceptCandidate[] = [];
  for (const sim of simulations) {
    const terms = CONCEPTS[sim.id] ?? [];
    let score = 0;
    const matched: string[] = [];
    for (const term of terms) {
      if (term.re.test(prompt)) {
        score += term.weight;
        matched.push(term.label);
      }
    }
    if (score > 0) candidates.push({ simulationId: sim.id, score, matched });
  }
  return candidates.sort((a, b) => b.score - a.score || simulations.findIndex((s) => s.id === a.simulationId) - simulations.findIndex((s) => s.id === b.simulationId));
}

function optionsFor(candidates: ConceptCandidate[], subject?: string) {
  const picked: string[] = [];
  for (const candidate of candidates) {
    if (picked.length >= 3) break;
    if (!picked.includes(candidate.simulationId)) picked.push(candidate.simulationId);
  }
  const subjectValid = subject && CATEGORIES.some((category) => category.id === subject);
  if (picked.length < 3) {
    const pool = subjectValid ? simulations.filter((sim) => sim.category === subject) : simulations;
    for (const sim of [...pool, ...simulations]) {
      if (picked.length >= 3) break;
      if (!picked.includes(sim.id)) picked.push(sim.id);
    }
  }
  return picked
    .map((id) => getSimulation(id))
    .filter((sim): sim is NonNullable<typeof sim> => Boolean(sim))
    .map((sim) => ({ simulationId: sim.id, title: sim.title, reason: sim.tagline }));
}

export interface InterpretOptions {
  subject?: string;
  difficulty?: Difficulty;
}

/**
 * Interprets a prompt into one of three outcomes:
 *  - match: a single implemented laboratory is a confident, unambiguous fit;
 *  - ambiguous: several labs fit or the request is too vague → ask a question;
 *  - unsupported: the concept is outside the implemented registry.
 */
export function interpretPrompt(prompt: string, options: InterpretOptions = {}): PromptInterpretation {
  const text = prompt.trim();
  const quantities = parseQuantities(text);
  const comparison = isComparisonRequest(text);
  const base = { prompt: text, isComparisonRequest: comparison, quantities, candidates: [] as ConceptCandidate[] };

  if (text.length < 3) {
    return { ...base, kind: 'unsupported', confidence: 'low' };
  }

  const outOfScope = detectOutOfScope(text);
  if (outOfScope) {
    return { ...base, kind: 'unsupported', confidence: 'high', outOfScope };
  }

  const candidates = scoreConcepts(text);
  const top = candidates[0];
  const second = candidates[1];

  // Two strong, distinct concepts in one prompt → let the student choose.
  if (top && second && second.score >= 4 && second.score >= top.score * 0.45) {
    const ambiguity: AmbiguityInfo = {
      reason: 'multiple_concepts',
      question: 'Your request mentions more than one concept. Which laboratory should this experiment open?',
      candidates,
      options: optionsFor(candidates, options.subject),
    };
    return { ...base, kind: 'ambiguous', candidates, top, confidence: 'low', ambiguity };
  }

  // A confident match needs at least one substantive concept term.
  if (top && top.score >= 3) {
    const margin = second ? top.score - second.score : top.score;
    const confidence: PromptInterpretation['confidence'] = top.score >= 6 && margin >= 3 ? 'high' : margin >= 2 ? 'medium' : 'low';
    return { ...base, kind: 'match', candidates, top, confidence };
  }

  // Weak or absent concept words: ask which laboratory to open instead of guessing.
  const vagueSignal =
    candidates.length > 0 ||
    Boolean(options.subject && options.subject !== 'any') ||
    /\b(?:experiment|simulat(?:e|ion|ions)|lab(?:oratory)?|physics|science|demo|explore|something|anything)\b/i.test(text);
  if (vagueSignal) {
    const ambiguity: AmbiguityInfo = {
      reason: 'vague',
      question: 'That request could fit several laboratories. Which concept should the experiment focus on?',
      candidates,
      options: optionsFor(candidates, options.subject),
    };
    return { ...base, kind: 'ambiguous', candidates, top, confidence: 'low', ambiguity };
  }

  return { ...base, kind: 'unsupported', candidates, top, confidence: 'medium' };
}

/** Human-readable planning hints sent to the live model alongside the user prompt. */
export function describeInterpretation(interpretation: PromptInterpretation): string {
  const lines: string[] = [];
  lines.push(`Deterministic pre-analysis: ${interpretation.kind} (confidence ${interpretation.confidence}).`);
  lines.push(`Comparison request detected: ${interpretation.isComparisonRequest ? 'yes — return a comparison block with two independently parameterised sides if the simulation is supported' : 'no'}.`);
  if (interpretation.candidates.length > 0) {
    lines.push(`Concept scores: ${interpretation.candidates.slice(0, 4).map((c) => `${c.simulationId}=${c.score} [${c.matched.join(', ')}]`).join('; ')}.`);
  }
  if (interpretation.outOfScope) {
    lines.push(`Out-of-scope concept detected: ${interpretation.outOfScope.concept}. Return status "unsupported" with this honest explanation: ${interpretation.outOfScope.reason}`);
  }
  if (interpretation.ambiguity) {
    lines.push(`Ambiguity detected (${interpretation.ambiguity.reason}). Options: ${interpretation.ambiguity.options.map((o) => o.simulationId).join(', ')}. If you cannot resolve it confidently, return status "needs_clarification" with one or two questions and candidate suggestions.`);
  }
  if (interpretation.quantities.length > 0) {
    const list = interpretation.quantities.slice(0, 12).map((q) => `${q.raw.trim()} → ${q.value}${q.unit ? ' ' + q.unit : ''}${q.canonical !== undefined ? ` (${Number(q.canonical.toPrecision(6))} canonical)` : ''}`);
    lines.push(`Quantities found: ${list.join('; ')}.`);
  }
  return lines.join('\n');
}
