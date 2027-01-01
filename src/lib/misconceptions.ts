import type { ParameterValues, SimulationResult } from '../simulations/types';
import type { RegisteredSimulation } from '../simulations/registry';
import type { Direction } from './grounding';
import { formatParamValue, paramsEqual, sanitizeParams } from './validation';
import { parseMeasurementValue } from './quantity';

/**
 * Personalized misconception detection.
 *
 * The student's prediction is parsed into a claim (target measurement +
 * expected direction) and compared with the deterministic change actually
 * computed by the engine between the locked prediction parameters and the
 * current parameters. Nothing here calls a language model.
 */

export interface MisconceptionHit {
  id: string;
  myth: string;
  correction: string;
  evidence: string;
  confidence: 'low' | 'medium' | 'high';
}

export interface MisconceptionReport {
  verdict: 'consistent' | 'contradicted' | 'inconclusive';
  targetLabel?: string;
  predictedDirection?: Direction;
  observedDirection?: Direction;
  baselineValue?: string;
  currentValue?: string;
  evidence: string;
  hits: MisconceptionHit[];
  feedback: string;
  nextStep: string;
  signature: string;
  changedParameters: string[];
  confidence: 'low' | 'medium' | 'high';
}

export interface MisconceptionInput {
  prediction: string;
  /** Parameters at the moment the prediction was locked. */
  baselineParams: ParameterValues;
  /** Current parameters whose result is being compared with the prediction. */
  currentParams: ParameterValues;
  baselineResult?: SimulationResult;
  currentResult?: SimulationResult;
}

interface AliasDef {
  re: RegExp;
  label: string;
}

/** Measurement aliases per simulation, ordered most-specific first. */
const ALIASES: Record<string, AliasDef[]> = {
  simple_pendulum: [
    { re: /small[\s-]?angle(?:\s+period|\s+formula)?/i, label: 'Small-angle period' },
    { re: /\bperiod\b|swing\s+time|time\s+(?:for|of)\s+(?:one|a)\s+swing/i, label: 'Measured period' },
    { re: /\bfrequency\b|\bhz\b/i, label: 'Frequency' },
    { re: /amplitude correction|nonlinear(?:ity)?\s+(?:period|effect|correction)/i, label: 'Amplitude correction' },
    { re: /energy retained|energy left|remaining energy|loses?\s+energy/i, label: 'Energy retained' },
    { re: /initial energy|total energy|starting energy/i, label: 'Initial energy' },
  ],
  wave_interference: [
    { re: /resultant|combined amplitude|total amplitude|net amplitude|interference amplitude|amplitude of (?:the )?(?:resultant|sum)/i, label: 'Resultant amplitude' },
    { re: /\bphase\b/i, label: 'Phase difference' },
    { re: /wavelength/i, label: 'Wavelength 1' },
    { re: /beat|envelope/i, label: 'Beat frequency' },
    { re: /wave speed|\bspeed\b/i, label: 'Wave speed' },
  ],
  orbital_mechanics: [
    { re: /eccentric/i, label: 'Eccentricity' },
    { re: /specific energy|orbital energy|\benergy\b/i, label: 'Specific energy' },
    { re: /orbital period|\bperiod\b/i, label: 'Orbital period' },
    { re: /semi[\s-]?major|size of (?:the )?orbit/i, label: 'Semi-major axis' },
    { re: /angular momentum/i, label: 'Angular momentum' },
    { re: /orbit class|type of orbit/i, label: 'Orbit class' },
  ],
  matrix_transformations: [
    { re: /determinant|\bdet\b/i, label: 'Determinant' },
    { re: /\barea\b|area scale/i, label: 'Area scale' },
    { re: /\btrace\b/i, label: 'Trace' },
    { re: /eigen/i, label: 'Eigenvalues' },
    { re: /\brank\b|invertib/i, label: 'Rank' },
  ],
  function_explorer: [
    { re: /slope|derivative|tangent|steep/i, label: 'Slope f′(x₀)' },
    { re: /integral|area under/i, label: 'Definite integral' },
    { re: /\broots?\b|zero(?:es)?|x[\s-]?intercept/i, label: 'Roots in view' },
    { re: /critical|turning point|extrema|minima|maxima/i, label: 'Critical points' },
    { re: /\bvalue\b|f\s*\(\s*x/i, label: 'f(x₀)' },
  ],
  gradient_descent: [
    { re: /final loss|\bloss\b|\bcost\b/i, label: 'Final loss f(x)' },
    { re: /diverg|converg|outcome|oscillat|overshoot|stabiliz/i, label: 'Outcome' },
    { re: /iterations?|\bsteps?\b/i, label: 'Iterations run' },
    { re: /position|final x|ends?\s+(?:at|up)/i, label: 'Final position x' },
    { re: /gradient/i, label: 'Final gradient f′(x)' },
  ],
  kmeans_clustering: [
    { re: /wcss|within[\s-]cluster|inertia/i, label: 'Final WCSS' },
    { re: /\bupdates?\b|iterations?/i, label: 'Centroid updates' },
    { re: /converg/i, label: 'Converged' },
    { re: /centroids?|number of clusters|\bk\b/i, label: 'Clusters k' },
    { re: /dataset|points|size/i, label: 'Dataset size' },
  ],
};

const UNCHANGED_RE = /\b(?:unchanged|stay(?:s|ing)?\s+(?:the\s+)?same|same|remain(?:s|ing)?\s+(?:the\s+)?same|remains?\s+constant|no\s+change|does\s+not\s+change|doesn't\s+change|will\s+not\s+change|independent|unaffected|identical|constant)\b/i;
const INCREASE_RE = /\b(?:increase[sd]?|increasing|larger|bigger|higher|longer|greater|more|grow(?:s|ing)?|rise[s]?|rising|double[sd]?|doubling|triple[sd]?|quadruple[sd]?|faster|quicker|steeper|expands?|stronger)\b/i;
const DECREASE_RE = /\b(?:decrease[sd]?|decreasing|smaller|lower|shorter|less|reduc(?:e|es|ed|ing)|shrink(?:s|ing)?|halve[sd]?|halving|drops?|fall(?:s|ing)?|slower|weaker|flatter|vanish(?:es)?|disappear(?:s)?|cancels?|zero)\b/i;

interface PolarityHit {
  direction: Direction;
  index: number;
  word: string;
}

function findPolarity(clause: string): PolarityHit | null {
  if (UNCHANGED_RE.test(clause)) {
    const match = UNCHANGED_RE.exec(clause)!;
    return { direction: 'unchanged', index: match.index, word: match[0] };
  }
  const inc = INCREASE_RE.exec(clause);
  const dec = DECREASE_RE.exec(clause);
  if (inc && dec) return inc.index <= dec.index ? { direction: 'increase', index: inc.index, word: inc[0] } : { direction: 'decrease', index: dec.index, word: dec[0] };
  if (inc) return { direction: 'increase', index: inc.index, word: inc[0] };
  if (dec) return { direction: 'decrease', index: dec.index, word: dec[0] };
  return null;
}

interface Claim {
  targetLabel?: string;
  direction?: Direction;
  polarityIndex?: number;
  clause: string;
  inferredTarget: boolean;
}

const CLAUSE_SPLIT = /[.!?\n;]+|\b(?:but|whereas|while|although)\b/i;

function findTarget(meta: RegisteredSimulation, clause: string): { label: string; index: number } | null {
  const aliases = ALIASES[meta.id] ?? [];
  let best: { label: string; index: number } | null = null;
  for (const alias of aliases) {
    const match = alias.re.exec(clause);
    if (!match) continue;
    if (!best || match.index < best.index) best = { label: alias.label, index: match.index };
  }
  return best;
}

function extractClaim(meta: RegisteredSimulation, prediction: string, changedLabels: string[]): Claim | null {
  const clauses = prediction.split(CLAUSE_SPLIT).map((c) => c.trim()).filter(Boolean);
  const partial: Claim[] = [];
  for (const clause of clauses) {
    const target = findTarget(meta, clause);
    const polarity = findPolarity(clause);
    if (!polarity) continue;
    let direction = polarity.direction;
    // "faster" / "slower" invert for quantities where smaller means faster.
    if (/faster|quicker/i.test(polarity.word) && target && /period|iterations/i.test(target.label)) direction = 'decrease';
    if (/slower/i.test(polarity.word) && target && /period|iterations/i.test(target.label)) direction = 'increase';
    partial.push({ targetLabel: target?.label, direction, polarityIndex: polarity.index, clause, inferredTarget: false });
  }
  const withTarget = partial.find((claim) => claim.targetLabel);
  if (withTarget) return withTarget;
  // A direction was stated without naming a quantity: infer the primary
  // changed measurement (low confidence in the report makes this explicit).
  if (partial.length > 0 && changedLabels.length > 0) {
    return { ...partial[0], targetLabel: changedLabels[0], inferredTarget: true };
  }
  if (partial.length > 0) return partial[0];
  const targetOnly = clauses.map((clause) => ({ clause, target: findTarget(meta, clause) })).find((item) => item.target);
  if (targetOnly?.target) return { targetLabel: targetOnly.target.label, clause: targetOnly.clause, inferredTarget: false };
  return null;
}

/** Per-simulation misconception triggers keyed to the index in meta.learning.misconceptions. */
const TRIGGERS: Record<string, Array<{ index: number; re: RegExp }>> = {
  simple_pendulum: [
    { index: 0, re: /\b(?:heavier|lighter|mass|weight)\b[^.]*\b(?:period|slower|faster|longer|shorter)\b|\b(?:period|slower|faster|longer|shorter)\b[^.]*\b(?:heavier|lighter|mass|weight)\b|\bperiod\b[^.]*\bdepends?\b[^.]*\bmass\b/i },
    { index: 1, re: /small[\s-]?angle[^.]*\bany\b|\bany\s+(?:release\s+)?angle\b|always\s+works\s+for\s+any\s+angle/i },
    { index: 2, re: /(?:no|zero)\s+gravity[^.]*moon|moon[^.]*(?:no|zero)\s+gravity|moon[^.]*not\s+swing/i },
    { index: 3, re: /period[^.]*depends?\s+on\s+(?:the\s+)?amplitude|amplitude[^.]*always[^.]*period|every\s+pendulum[^.]*amplitude/i },
  ],
  wave_interference: [
    { index: 0, re: /destructive[^.]*energy|energy[^.]*(?:destroyed|destroy|gone|disappear|lost)[^.]*destructive|no\s+energy/i },
    { index: 1, re: /(?:unequal|different)[^.]*amplitud[^.]*cancel|cancel[^.]*(?:completely|exactly|zero)/i },
    { index: 2, re: /phase[^.]*(?:changes?|affects?|alters?|shifts?)[^.]*(?:speed|wavelength)/i },
    { index: 3, re: /different\s+frequenc[^.]*(?:steady|larger|bigger|constant)\s+wave|steady\s+wave[^.]*different\s+frequenc/i },
    { index: 4, re: /(?:wavelength|frequency)[^.]*(?:independent|separately|any\s+value)|choose[^.]*(?:wavelength|frequency)[^.]*(?:independently|separately)/i },
  ],
  orbital_mechanics: [
    { index: 0, re: /(?:no|zero)\s+gravity|float(?:s|ing)?[^.]*no\s+gravity/i },
    { index: 1, re: /\bengines?\b|\bthrust\b|\bkeeps?\s+firing\b|\bpropulsion\b/i },
    { index: 2, re: /higher[^.]*(?:orbit|altitude)[^.]*(?:faster|more\s+speed|faster\s+speed)|faster[^.]*higher[^.]*orbit/i },
    { index: 3, re: /(?:above|more\s+than|greater\s+than)[^.]*circular[^.]*(?:escape|fly\s+off)|circular[^.]*(?:above|exceed)[^.]*escape/i },
    { index: 4, re: /(?:satellite|spacecraft|probe)[^.]*mass|mass[^.]*(?:satellite|spacecraft|probe)/i },
  ],
  matrix_transformations: [
    { index: 0, re: /determinant[^.]*(?:is|equals?)[^.]*(?:size|length|width|bigger\s+shape)|determinant[^.]*size\s+of\s+the\s+(?:shape|object)/i },
    { index: 1, re: /rotation[^.]*(?:changes?|alters?|affects?)[^.]*area|area[^.]*changes?[^.]*rotation/i },
    { index: 2, re: /eigenvector[^.]*(?:does\s+not|doesn't|never|not|won't)\s+move|eigenvector[^.]*fixed\s+point/i },
    { index: 3, re: /negative\s+determinant[^.]*(?:smaller|shrink|smaller\s+shape)/i },
    { index: 4, re: /\brows?\b[^.]*(?:transform|basis)/i },
  ],
  function_explorer: [
    { index: 0, re: /(?:positive|above\s+(?:the\s+)?(?:x[\s-]?)?axis)[^.]*(?:increasing|increases|rising)|increasing[^.]*(?:when|if|whenever)[^.]*positive/i },
    { index: 1, re: /derivative[^.]*(?:is|equals?|same\s+as)[^.]*(?:value|height|f\s*\(x\))/i },
    { index: 2, re: /integral[^.]*(?:always|equals?|exactly)[^.]*area|integral[^.]*(?:is|equals?)[^.]*geometric\s+area/i },
    { index: 3, re: /(?:every|any)[^.]*(?:maximum|minimum|max|min)[^.]*(?:zero|0)|(?:slope|derivative|gradient)[^.]*(?:zero|0|f'[^=]*=)[^.]*(?:always|must|every)[^.]*(?:maximum|minimum|max|min)/i },
  ],
  gradient_descent: [
    { index: 0, re: /(?:larger|bigger|higher|big)[^.]*(?:learning[\s-]?rate|step\s+size|eta|η)[^.]*(?:faster|quicker|always|better|reaches?)[^.]*(?:faster|quicker|minimum|always)?|(?:faster|quicker)[^.]*(?:larger|bigger|higher)[^.]*(?:learning[\s-]?rate|eta|η)/i },
    { index: 1, re: /(?:zero|0)[^.]*gradient[^.]*(?:global|lowest|minimum\s+of\s+the\s+whole)|gradient[^.]*(?:zero|0)[^.]*(?:global|minimum)/i },
    { index: 2, re: /diverg[^.]*(?:loss|function)[^.]*(?:wrong|broken|bad)/i },
    { index: 3, re: /(?:same|one)[^.]*learning[\s-]?rate[^.]*(?:every|all|any|everywhere)|learning[\s-]?rate[^.]*(?:works?|same)[^.]*(?:every|all)/i },
    { index: 4, re: /(?:non[\s-]?convex|double[\s-]?well)[^.]*(?:always|guarantee|finds?\s+(?:the\s+)?(?:global|lowest))|always[^.]*(?:global|lowest)[^.]*(?:non[\s-]?convex|double[\s-]?well)/i },
  ],
  kmeans_clustering: [
    { index: 0, re: /(?:automatically|always|finds?|discovers?)[^.]*(?:correct|right|optimal|true)[^.]*(?:number\s+of\s+)?(?:clusters?|k\b)/i },
    { index: 1, re: /global(?:ly)?\s+optim/i },
    { index: 2, re: /(?:find|separate|cluster|detect|identify)[^.]*(?:concentric|rings?)/i },
    { index: 3, re: /centroid[^.]*(?:must|has\s+to|should|always)[^.]*(?:data\s*point|one\s+of\s+the\s+(?:data|points))|centroid[^.]*is\s+always\s+a\s+(?:data\s+)?point/i },
    { index: 4, re: /(?:scaling|normalis\w*|normaliz\w*|units?)[^.]*(?:does\s+not|doesn't|not|never)[^.]*matter/i },
  ],
};

function changedParameterText(meta: RegisteredSimulation, baseline: ParameterValues, current: ParameterValues): string[] {
  const parts: string[] = [];
  for (const spec of meta.parameters) {
    if (baseline[spec.key] === current[spec.key]) continue;
    const before = typeof baseline[spec.key] === 'number' ? formatParamValue(spec, baseline[spec.key] as number) : String(baseline[spec.key]);
    const after = typeof current[spec.key] === 'number' ? formatParamValue(spec, current[spec.key] as number) : String(current[spec.key]);
    parts.push(`${spec.label} ${before}${spec.unit ? ' ' + spec.unit : ''} → ${after}${spec.unit ? ' ' + spec.unit : ''}`);
  }
  return parts;
}

function emptyReport(signature: string, feedback: string, nextStep: string, changedParameters: string[] = []): MisconceptionReport {
  return {
    verdict: 'inconclusive',
    evidence: 'No comparison between a prediction and a computed change could be made yet.',
    hits: [],
    feedback,
    nextStep,
    signature,
    changedParameters,
    confidence: 'low',
  };
}

/**
 * Evaluates a student's prediction against the deterministic engine.
 */
export function detectMisconceptions(meta: RegisteredSimulation, input: MisconceptionInput): MisconceptionReport {
  const prediction = input.prediction.trim().slice(0, 1200);
  if (prediction.length < 3) {
    return emptyReport(`${meta.id}:inconclusive:empty`, 'Write a prediction that names a quantity and says whether it will increase, decrease or stay the same.', 'Type a prediction such as “the period will increase because…”, then lock it and run.');
  }

  const baseline = sanitizeParams(meta, input.baselineParams).params;
  const current = sanitizeParams(meta, input.currentParams).params;
  if (paramsEqual(baseline, current)) {
    return emptyReport(
      `${meta.id}:inconclusive:no-change`,
      'No parameter has changed since you locked the prediction. The engine has nothing new to compare your prediction with yet.',
      'Go back to the Experiment stage, change one parameter, then return to Observed measurements and Explain.',
    );
  }

  let baselineResult = input.baselineResult;
  let currentResult = input.currentResult;
  try {
    if (!baselineResult) baselineResult = meta.compute(baseline);
    if (!currentResult) currentResult = meta.compute(current);
  } catch {
    return emptyReport(`${meta.id}:inconclusive:engine`, 'The engine could not compute both configurations, so your prediction could not be compared.', 'Restore the default parameters and try a different single-parameter change.');
  }

  const changed = changedParameterText(meta, baseline, current);
  const changedLabels: string[] = [];
  for (const baseMeasurement of baselineResult.measurements) {
    const now = currentResult.measurements.find((m) => m.label === baseMeasurement.label);
    if (!now) continue;
    if (baseMeasurement.value !== now.value) changedLabels.push(baseMeasurement.label);
  }

  const claim = extractClaim(meta, prediction, changedLabels);
  if (!claim) {
    return emptyReport(
      `${meta.id}:inconclusive:no-claim`,
      'I could not find a measurable claim in that prediction. Name a quantity shown under “Live measurements” and say whether it will increase, decrease or stay the same.',
      'For example: “The measured period will increase because gravity is weaker.”',
      changed,
    );
  }

  if (!claim.targetLabel) {
    return emptyReport(
      `${meta.id}:inconclusive:no-target`,
      'Your prediction states a direction but does not name which measurement it is about, and more than one measurement changed.',
      'Name the measurement you mean — for example, “the measured period will increase” — then check your explanation.',
      changed,
    );
  }

  const targetLabel = claim.targetLabel;
  const baseMeasurement = baselineResult.measurements.find((m) => m.label === targetLabel);
  const currentMeasurement = currentResult.measurements.find((m) => m.label === targetLabel);
  if (!baseMeasurement || !currentMeasurement) {
    return emptyReport(`${meta.id}:inconclusive:unknown-target:${targetLabel}`, `“${targetLabel}” is not a measurement reported by this laboratory.`, 'Use one of the labels listed under “Live measurements”.', changed);
  }

  if (!claim.direction) {
    const baseValue = parseMeasurementValue(baseMeasurement.value);
    const currentValue = parseMeasurementValue(currentMeasurement.value);
    const observed: Direction | undefined =
      baseValue !== null && currentValue !== null
        ? Math.abs(currentValue - baseValue) <= Math.max(1e-9, Math.abs(baseValue) * 5e-4)
          ? 'unchanged'
          : currentValue > baseValue
            ? 'increase'
            : 'decrease'
        : undefined;
    const signature = `${meta.id}:inconclusive:no-direction:${targetLabel}:${observed ?? 'na'}`;
    return {
      verdict: 'inconclusive',
      targetLabel,
      observedDirection: observed,
      baselineValue: `${baseMeasurement.value}${baseMeasurement.unit ? ' ' + baseMeasurement.unit : ''}`,
      currentValue: `${currentMeasurement.value}${currentMeasurement.unit ? ' ' + currentMeasurement.unit : ''}`,
      evidence: `Measured ${targetLabel}: ${baseMeasurement.value}${baseMeasurement.unit ? ' ' + baseMeasurement.unit : ''} → ${currentMeasurement.value}${currentMeasurement.unit ? ' ' + currentMeasurement.unit : ''}.`,
      hits: [],
      feedback: 'Your prediction mentions a quantity but does not say whether it will increase, decrease or stay the same.',
      nextStep: `Add a direction: “${targetLabel} will increase / decrease / stay the same because…”`,
      signature,
      changedParameters: changed,
      confidence: 'low',
    };
  }

  const baseNumeric = parseMeasurementValue(baseMeasurement.value);
  const currentNumeric = parseMeasurementValue(currentMeasurement.value);
  let observedDirection: Direction | undefined;
  if (baseNumeric !== null && currentNumeric !== null) {
    const epsilon = Math.max(1e-9, Math.abs(baseNumeric) * 5e-4);
    if (baseMeasurement.value === currentMeasurement.value || Math.abs(currentNumeric - baseNumeric) <= epsilon) observedDirection = 'unchanged';
    else observedDirection = currentNumeric > baseNumeric ? 'increase' : 'decrease';
  } else {
    observedDirection = baseMeasurement.value === currentMeasurement.value ? 'unchanged' : undefined;
  }

  const unitSuffix = baseMeasurement.unit ? ` ${baseMeasurement.unit}` : '';
  const valueText = `${baseMeasurement.value}${unitSuffix} → ${currentMeasurement.value}${unitSuffix}`;
  const changeText = changed.length > 0 ? changed.join('; ') : 'no parameter';
  const evidence = `Changed ${changeText}. The engine measured ${targetLabel} at ${baseMeasurement.value}${unitSuffix} and then ${currentMeasurement.value}${unitSuffix} (${observedDirection ?? 'changed'}).`;

  if (!observedDirection) {
    return {
      verdict: 'inconclusive',
      targetLabel,
      predictedDirection: claim.direction,
      baselineValue: `${baseMeasurement.value}${unitSuffix}`,
      currentValue: `${currentMeasurement.value}${unitSuffix}`,
      evidence,
      hits: [],
      feedback: `${targetLabel} is qualitative (${valueText}), so a direction cannot be scored automatically. Read its displayed value before and after your change.`,
      nextStep: 'Describe the change in words in your observation, then test a numeric measurement such as a period, loss or WCSS.',
      signature: `${meta.id}:inconclusive:qualitative:${targetLabel}:${claim.direction}`,
      changedParameters: changed,
      confidence: 'low',
    };
  }

  const verdict = claim.direction === observedDirection ? 'consistent' : 'contradicted';
  const matches = TRIGGERS[meta.id] ?? [];
  const hits: MisconceptionHit[] = [];
  if (verdict === 'contradicted') {
    for (const trigger of matches) {
      if (!trigger.re.test(prediction)) continue;
      const misconception = meta.learning.misconceptions[trigger.index];
      if (!misconception) continue;
      const relatedToChange = /mass|weight/i.test(misconception.myth)
        ? changed.some((c) => /mass/i.test(c))
        : true;
      hits.push({
        id: `${meta.id}:${trigger.index}`,
        myth: misconception.myth,
        correction: misconception.truth,
        evidence,
        confidence: observedDirection === 'unchanged' && relatedToChange ? 'high' : 'medium',
      });
      break;
    }
  }

  const predictedText = claim.direction === 'unchanged' ? 'stay the same' : `to ${claim.direction}`;
  const observedText = observedDirection === 'unchanged' ? 'stayed the same' : `${observedDirection === 'increase' ? 'increased' : 'decreased'}`;

  let feedback: string;
  if (verdict === 'consistent') {
    feedback = `Your prediction matched the engine: you expected ${targetLabel} ${predictedText}, and it ${observedText} (${valueText}).`;
  } else if (hits.length > 0) {
    feedback = `Your prediction disagreed with the computed result: you expected ${targetLabel} ${predictedText}, but it ${observedText}. This matches a known misconception: “${hits[0].myth}” — ${hits[0].correction}`;
  } else {
    feedback = `Your prediction disagreed with the computed result: you expected ${targetLabel} ${predictedText}, but it ${observedText} (${valueText}).`;
  }

  const nextStep =
    verdict === 'consistent'
      ? `Test a related idea: predict ${targetLabel} when you change a different parameter, then run again.`
      : hits.length > 0
        ? `Test the rule directly: keep everything else fixed and change ${/mass/i.test(hits[0].myth) ? 'only Bob mass' : 'the parameter named in your prediction'} again, predicting ${targetLabel} first.`
        : `Try the same change again and write down the relation between the parameter you changed and ${targetLabel}.`;

  const signature = `${meta.id}:${verdict}:${claim.direction}:${observedDirection}:${targetLabel}:${hits[0]?.id ?? 'none'}`;
  return {
    verdict,
    targetLabel,
    predictedDirection: claim.direction,
    observedDirection,
    baselineValue: `${baseMeasurement.value}${unitSuffix}`,
    currentValue: `${currentMeasurement.value}${unitSuffix}`,
    evidence,
    hits,
    feedback,
    nextStep,
    signature,
    changedParameters: changed,
    confidence: claim.inferredTarget ? 'low' : 'high',
  };
}

/** Reviews the misconception catalogue of a simulation, ordered by relevance to a learner's recorded history. */
export function prioritisedMisconceptions(meta: RegisteredSimulation, activeIds: string[] = []): Array<{ myth: string; truth: string; active: boolean }> {
  const active = new Set(activeIds);
  return meta.learning.misconceptions
    .map((m, index) => ({ myth: m.myth, truth: m.truth, active: active.has(`${meta.id}:${index}`) }))
    .sort((a, b) => Number(b.active) - Number(a.active));
}
