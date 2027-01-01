import { z } from 'zod';
import type {
  ComparisonPlan,
  ComparisonSource,
  Difficulty,
  ExperimentConfig,
  ImageAnalysisConfig,
  ParameterValues,
  SimulationMeta,
} from '../simulations/types';
import { getSimulation, simulations } from '../simulations/registry';
import { sanitizeParams } from './validation';
import { buildComparisonPlan, type ComparisonDraft, type ComparisonSides } from './comparison';
import { guardExperimentConfig } from './claims';
import { detectOutOfScope } from './nlu';

/**
 * Loose shape of the JSON draft returned by the AI. Every field is optional
 * except status so that partial (but useful) answers can still be repaired.
 */
export const aiDraftSchema = z
  .object({
    status: z.enum(['supported', 'unsupported', 'needs_clarification']),
    simulationId: z.string().max(64).nullable().optional(),
    title: z.string().max(200).optional(),
    description: z.string().max(900).optional(),
    parameters: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
    difficulty: z.enum(['beginner', 'intermediate', 'advanced']).optional(),
    learningObjectives: z.array(z.string().max(300)).max(6).optional(),
    predictionQuestion: z.string().max(400).optional(),
    explanation: z.string().max(1000).optional(),
    caveats: z.array(z.string().max(350)).max(6).optional(),
    notes: z.array(z.string().max(350)).max(5).optional(),
    suggestions: z
      .array(
        z.object({
          simulationId: z.string().max(64),
          title: z.string().max(120).optional(),
          reason: z.string().max(260).optional(),
        }),
      )
      .max(4)
      .optional(),
    comparison: z
      .object({
        aParameters: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
        bParameters: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
        aLabel: z.string().max(80).optional(),
        bLabel: z.string().max(80).optional(),
        title: z.string().max(160).optional(),
        rationale: z.string().max(400).optional(),
      })
      .passthrough()
      .optional(),
    clarificationQuestions: z.array(z.string().max(300)).max(4).optional(),
    concept: z.string().max(200).optional(),
    extractedInfo: z.string().max(1200).optional(),
    confidence: z.enum(['low', 'medium', 'high']).optional(),
  })
  .passthrough();

export type AiDraft = z.infer<typeof aiDraftSchema>;

function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function normaliseDifficulty(value: unknown, fallback: Difficulty): Difficulty {
  return value === 'beginner' || value === 'intermediate' || value === 'advanced' ? value : fallback;
}

/* ----------------------------------------------------------------------------
 * Structured-output repair
 * ------------------------------------------------------------------------- */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normaliseKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function keyLookup(object: Record<string, unknown>, aliases: string[]): string | undefined {
  const wanted = new Set(aliases.map(normaliseKey));
  for (const key of Object.keys(object)) {
    if (wanted.has(normaliseKey(key))) return key;
  }
  return undefined;
}

function take(object: Record<string, unknown>, aliases: string[]): unknown {
  const key = keyLookup(object, aliases);
  return key === undefined ? undefined : object[key];
}

const STATUS_MAP: Record<string, AiDraft['status']> = {
  supported: 'supported',
  support: 'supported',
  ok: 'supported',
  success: 'supported',
  available: 'supported',
  yes: 'supported',
  unsupported: 'unsupported',
  notsupported: 'unsupported',
  unavailable: 'unsupported',
  notavailable: 'unsupported',
  outofscope: 'unsupported',
  no: 'unsupported',
  impossible: 'unsupported',
  needsclarification: 'needs_clarification',
  clarify: 'needs_clarification',
  clarification: 'needs_clarification',
  ambiguous: 'needs_clarification',
  unclear: 'needs_clarification',
  uncertain: 'needs_clarification',
};

const DIFFICULTY_MAP: Record<string, Difficulty> = {
  beginner: 'beginner',
  easy: 'beginner',
  basic: 'beginner',
  simple: 'beginner',
  intro: 'beginner',
  introductory: 'beginner',
  intermediate: 'intermediate',
  medium: 'intermediate',
  moderate: 'intermediate',
  normal: 'intermediate',
  advanced: 'advanced',
  hard: 'advanced',
  expert: 'advanced',
  difficult: 'advanced',
};

function coerceStringArray(value: unknown, maxItems: number, maxLength: number): string[] {
  let items: unknown[];
  if (Array.isArray(value)) items = value;
  else if (typeof value === 'string') items = value.split(/\n|;|\r|\s*\|\s*/);
  else if (value === undefined || value === null) items = [];
  else items = [value];
  return items
    .filter((item): item is string | number => typeof item === 'string' || typeof item === 'number')
    .map((item) => String(item).replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((item) => item.slice(0, maxLength))
    .slice(0, maxItems);
}

const NUMERIC_WITH_UNIT = /^\s*([+-]?(?:\d+(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?))(?:\s*[×x*]\s*10\s*(?:\^|\*\*)?\s*([+-]?\d+))?\s*(?:°|º|deg(?:rees?)?|m\/s²|m\/s2|m\/s|km\/s|km|cm|mm|m|kg|g|ms|s|min|h|hz|khz|%|rad(?:ians?)?)?\s*$/i;

function coerceParameterValue(value: unknown): { value?: number | string; repaired?: boolean } {
  if (typeof value === 'number') return Number.isFinite(value) ? { value } : {};
  if (typeof value === 'boolean') return { repaired: true };
  if (typeof value !== 'string') return { repaired: true };
  const trimmed = value.trim();
  if (trimmed === '') return { repaired: true };
  const numeric = NUMERIC_WITH_UNIT.exec(trimmed);
  if (numeric) {
    const base = Number(numeric[1].replace(/,/g, ''));
    const exponent = numeric[2] !== undefined ? Number(numeric[2]) : 0;
    const computed = base * 10 ** exponent;
    if (Number.isFinite(computed)) return { value: computed, repaired: trimmed !== String(computed) };
  }
  return { value: trimmed.slice(0, 200) };
}

function findSimulationId(raw: unknown): string | null | undefined {
  if (raw === null) return null;
  if (isPlainObject(raw)) return findSimulationId(raw.id ?? raw.simulationId ?? raw.name);
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim();
  if (!text) return undefined;
  const exact = getSimulation(text);
  if (exact) return exact.id;
  const lower = text.toLowerCase();
  const byLoose = simulations.find((sim) => sim.id === lower.replace(/[\s-]+/g, '_'));
  if (byLoose) return byLoose.id;
  const byTitle = simulations.find((sim) => sim.title.toLowerCase() === lower || sim.shortTitle.toLowerCase() === lower);
  if (byTitle) return byTitle.id;
  const byIncludes = simulations.find((sim) => lower.includes(sim.id) || lower.includes(sim.shortTitle.toLowerCase()));
  return byIncludes ? byIncludes.id : text.slice(0, 64);
}

function repairParameters(raw: unknown, repairs: string[]): Record<string, unknown> | undefined {
  if (raw === undefined || raw === null) return undefined;
  let source: unknown = raw;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
      repairs.push('Parsed parameters from a JSON string.');
    } catch {
      return undefined;
    }
  }
  if (!isPlainObject(source)) return undefined;
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(source)) {
    const cleanKey = key.trim().slice(0, 64);
    let value: unknown = entry;
    if (isPlainObject(value) && 'value' in value) value = value.value;
    const coerced = coerceParameterValue(value);
    if (coerced.value === undefined) {
      repairs.push(`Dropped unusable parameter "${cleanKey}".`);
      continue;
    }
    if (coerced.repaired) repairs.push(`Normalised parameter "${cleanKey}" from ${JSON.stringify(entry)} to ${JSON.stringify(coerced.value)}.`);
    output[cleanKey] = coerced.value;
  }
  return output;
}

function repairSuggestions(raw: unknown, repairs: string[]): Array<{ simulationId: string; title?: string; reason?: string }> {
  if (!Array.isArray(raw)) return [];
  const output: Array<{ simulationId: string; title?: string; reason?: string }> = [];
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const id = findSimulationId(entry);
      if (id && getSimulation(id)) {
        output.push({ simulationId: id });
        repairs.push(`Mapped suggestion "${entry.slice(0, 40)}" to registry id ${id}.`);
      } else {
        repairs.push(`Dropped suggestion "${entry.slice(0, 40)}" that is not in the registry.`);
      }
      continue;
    }
    if (!isPlainObject(entry)) continue;
    const id = findSimulationId(take(entry, ['simulationid', 'simid', 'sim', 'labid', 'lab', 'id', 'name']));
    if (!id || !getSimulation(id)) continue;
    output.push({
      simulationId: id,
      title: typeof entry.title === 'string' ? entry.title.slice(0, 120) : undefined,
      reason: typeof (entry.reason ?? entry.why) === 'string' ? String(entry.reason ?? entry.why).slice(0, 260) : undefined,
    });
  }
  return output.slice(0, 4);
}

function repairComparison(raw: unknown, repairs: string[]): Record<string, unknown> | undefined {
  if (raw === undefined || raw === null) return undefined;
  let source: unknown = raw;
  if (Array.isArray(source) && source.length === 2) {
    source = { aParameters: source[0], bParameters: source[1] };
    repairs.push('Interpreted the comparison array as [side A, side B].');
  }
  if (!isPlainObject(source)) return undefined;
  const sideA = take(source, ['aparameters', 'a', 'sidea', 'configa', 'left', 'first', 'configurationsa']);
  const sideB = take(source, ['bparameters', 'b', 'sideb', 'configb', 'right', 'second', 'configurationsb']);
  const aParameters = repairParameters(sideA, []);
  const bParameters = repairParameters(sideB, []);
  if (!aParameters && !bParameters) return undefined;
  const aLabel = take(source, ['alabel', 'labela', 'aname', 'namea', 'leftlabel']);
  const bLabel = take(source, ['blabel', 'labelb', 'bname', 'nameb', 'rightlabel']);
  const title = take(source, ['title', 'name']);
  const rationale = take(source, ['rationale', 'reason', 'note', 'explanation']);
  const result: Record<string, unknown> = {};
  if (aParameters) result.aParameters = aParameters;
  if (bParameters) result.bParameters = bParameters;
  if (typeof aLabel === 'string') result.aLabel = aLabel.slice(0, 80);
  if (typeof bLabel === 'string') result.bLabel = bLabel.slice(0, 80);
  if (typeof title === 'string') result.title = title.slice(0, 160);
  if (typeof rationale === 'string') result.rationale = rationale.slice(0, 400);
  return result;
}

/**
 * Deterministic repair pass applied to an untrusted model object BEFORE Zod
 * validation. It normalises common aliases, unwraps nested objects, coerces
 * "2 m" style parameter values and records every change it made.
 */
export function repairAiDraftObject(raw: unknown): { value: Record<string, unknown>; repairs: string[] } {
  const repairs: string[] = [];
  let source: unknown = raw;
  if (Array.isArray(source) && source.length === 1 && isPlainObject(source[0])) {
    source = source[0];
    repairs.push('Unwrapped a single-element array.');
  }
  if (!isPlainObject(source)) return { value: {}, repairs };

  let object: Record<string, unknown> = { ...source };
  // Unwrap { experiment: {...} } / { config: {...} } / { plan: {...} } when it carries the draft.
  if (object.status === undefined) {
    for (const wrapper of ['experiment', 'config', 'draft', 'plan', 'proposal', 'result']) {
      const nested = object[wrapper];
      if (isPlainObject(nested) && (nested.status !== undefined || nested.simulationId !== undefined || nested.simulation_id !== undefined)) {
        object = { ...nested, ...object };
        delete object[wrapper];
        repairs.push(`Unwrapped nested "${wrapper}" object.`);
        break;
      }
    }
  }

  // Status
  const rawStatus = take(object, ['status', 'state', 'outcome', 'kind']);
  let status: AiDraft['status'] | undefined;
  if (typeof rawStatus === 'string') {
    status = STATUS_MAP[normaliseKey(rawStatus)];
    if (status) object.status = status;
  }

  // Simulation id
  const rawSimulation = take(object, ['simulationid', 'simid', 'sim', 'labid', 'lab', 'simulation', 'experimentid']);
  let simulationId: string | null | undefined;
  if (rawSimulation !== undefined) {
    simulationId = findSimulationId(rawSimulation);
    if (simulationId !== undefined) object.simulationId = simulationId;
  }

  if (status === undefined && simulationId !== undefined && simulationId !== null) {
    object.status = 'supported';
    repairs.push('Derived status "supported" from the provided simulation id.');
  } else if (status === undefined && typeof object.title === 'string' && simulationId === undefined) {
    object.status = 'unsupported';
    repairs.push('Derived status "unsupported" from a proposal without a simulation id.');
  } else if (status === undefined && rawStatus === undefined) {
    repairs.push('Model output had no recognisable status field.');
  }

  // Parameters
  const rawParameters = take(object, ['parameters', 'params', 'parametervalues', 'values', 'settings', 'inputs']);
  if (rawParameters !== undefined) {
    const repaired = repairParameters(rawParameters, repairs);
    if (repaired) object.parameters = repaired;
  }

  // Difficulty
  const rawDifficulty = take(object, ['difficulty', 'level']);
  if (typeof rawDifficulty === 'string') {
    const mapped = DIFFICULTY_MAP[normaliseKey(rawDifficulty)];
    if (mapped) {
      if (mapped !== rawDifficulty) repairs.push(`Normalised difficulty "${rawDifficulty}" to "${mapped}".`);
      object.difficulty = mapped;
    }
  }

  // Objectives / prediction / caveats / notes
  const rawObjectives = take(object, ['learningobjectives', 'objectives', 'goals', 'learninggoals']);
  if (rawObjectives !== undefined) object.learningObjectives = coerceStringArray(rawObjectives, 6, 300);

  const rawPrediction = take(object, ['predictionquestion', 'prediction', 'predictquestion', 'predict']);
  if (rawPrediction !== undefined) {
    if (typeof rawPrediction === 'string') object.predictionQuestion = rawPrediction.slice(0, 400);
    else object.predictionQuestion = cleanText((rawPrediction as { question?: string })?.question, 400);
  }

  const rawCaveats = take(object, ['caveats', 'caveat', 'warnings', 'limitations']);
  if (rawCaveats !== undefined) object.caveats = coerceStringArray(rawCaveats, 6, 350);

  const rawNotes = take(object, ['notes', 'note']);
  if (rawNotes !== undefined) object.notes = coerceStringArray(rawNotes, 5, 350);

  // Title / description
  for (const field of ['title', 'description'] as const) {
    const rawField = object[field];
    if (rawField !== undefined && typeof rawField !== 'string') {
      if (typeof rawField === 'number') object[field] = String(rawField);
      else delete object[field];
    }
  }

  // Suggestions
  const rawSuggestions = take(object, ['suggestions', 'alternatives', 'related', 'relatedsimulations']);
  if (rawSuggestions !== undefined) object.suggestions = repairSuggestions(rawSuggestions, repairs);

  // Comparison
  const rawComparison = take(object, ['comparison', 'compare', 'comparisonplan', 'comparespec', 'sides', 'configurations']);
  if (rawComparison !== undefined) {
    const comparison = repairComparison(rawComparison, repairs);
    if (comparison) object.comparison = comparison;
  }

  // Clarification
  const rawQuestions = take(object, ['clarificationquestions', 'questions', 'clarification', 'ambiguities']);
  if (rawQuestions !== undefined) object.clarificationQuestions = coerceStringArray(rawQuestions, 4, 300);

  const rawConfidence = object.confidence;
  if (typeof rawConfidence === 'string') {
    const confidence = normaliseKey(rawConfidence);
    if (confidence === 'low' || confidence === 'medium' || confidence === 'high') object.confidence = confidence;
    else delete object.confidence;
  }

  // Ensure array-shaped text fields are strings (schema requires strings).
  return { value: object, repairs: [...new Set(repairs)].slice(0, 12) };
}

export interface CoercedDraft {
  draft: AiDraft;
  repairs: string[];
}

/**
 * Repairs then validates an untrusted model object. Throws a ZodError when the
 * object cannot be salvaged into the draft schema.
 */
export function coerceAiDraft(raw: unknown): CoercedDraft {
  const { value, repairs } = repairAiDraftObject(raw);
  return { draft: aiDraftSchema.parse(value), repairs };
}

/* ----------------------------------------------------------------------------
 * Finalisation
 * ------------------------------------------------------------------------- */

function resolveSuggestions(draft: Partial<AiDraft>, minimum = 3, maximum = 4): NonNullable<ExperimentConfig['suggestions']> {
  const suggestions: NonNullable<ExperimentConfig['suggestions']> = [];
  const seen = new Set<string>();
  for (const suggestion of draft.suggestions ?? []) {
    const sim = getSimulation(suggestion.simulationId);
    if (!sim || seen.has(sim.id)) continue;
    seen.add(sim.id);
    suggestions.push({ simulationId: sim.id, title: sim.title, reason: cleanText(suggestion.reason, 200) || sim.tagline });
    if (suggestions.length >= maximum) break;
  }
  if (suggestions.length < minimum) {
    for (const sim of simulations) {
      if (seen.has(sim.id)) continue;
      seen.add(sim.id);
      suggestions.push({ simulationId: sim.id, title: sim.title, reason: sim.tagline });
      if (suggestions.length >= minimum) break;
    }
  }
  return suggestions;
}

function buildUnsupportedConfig(draft: Partial<AiDraft>, difficulty: Difficulty, reason?: string, notes?: string[]): ExperimentConfig {
  return {
    status: 'unsupported',
    simulationId: null,
    title: cleanText(draft.title, 140) || 'That simulation is not available yet',
    description:
      cleanText(draft.description, 600) ||
      reason ||
      'SimuVerse AI does not currently include an implemented simulation for that request. No substitute experiment has been loaded. Explore the available laboratories below or describe a related experiment that one of them supports.',
    parameters: {},
    difficulty,
    learningObjectives: [],
    predictionQuestion: '',
    caveats: (draft.caveats ?? []).map((c) => cleanText(c, 280)).filter(Boolean).slice(0, 4),
    suggestions: resolveSuggestions(draft, 3, 4),
    notes: notes ?? ['No unsupported experiment was simulated or silently substituted.'],
    confidence: draft.confidence,
  };
}

function buildClarificationConfig(draft: Partial<AiDraft>, difficulty: Difficulty): ExperimentConfig {
  // Keep the model's valid candidate list as-is when it offers at least two
  // labs; otherwise fill with registry entries so the student still has choices.
  const provided = (draft.suggestions ?? []).filter((suggestion) => Boolean(getSimulation(suggestion.simulationId))).length;
  const suggestions = resolveSuggestions(draft, provided >= 2 ? provided : 3, 4);
  const questions = coerceStringArray(draft.clarificationQuestions, 3, 220);
  if (questions.length === 0) questions.push('Which concept or laboratory would you like to explore?');
  return {
    status: 'needs_clarification',
    simulationId: null,
    title: cleanText(draft.title, 140) || 'A little more detail needed',
    description:
      cleanText(draft.description, 600) ||
      'The request could match more than one laboratory or is missing a detail. No experiment was loaded yet — answer the question below or pick the concept you meant.',
    parameters: {},
    difficulty,
    learningObjectives: [],
    predictionQuestion: '',
    caveats: [],
    suggestions,
    clarification: { questions, options: suggestions },
    notes: ['No laboratory was chosen automatically because the request was ambiguous.'],
    confidence: draft.confidence ?? 'low',
  };
}

export function defaultLearningObjectives(meta: SimulationMeta, limit = 4): string[] {
  return meta.learning.objectives.slice(0, limit);
}

export interface FinalizeOptions {
  /** Original user prompt; enables the deterministic out-of-scope guard. */
  prompt?: string;
  /** Deterministically detected two-sided comparison from the prompt. */
  detectedComparison?: ComparisonSides | null;
  /** Repairs applied to the raw model output, surfaced as notes. */
  repairs?: string[];
}

/**
 * Turns a validated AI draft into a safe ExperimentConfig:
 *  - only registry simulation ids are accepted;
 *  - parameters are sanitised and missing values fall back to defaults;
 *  - out-of-scope requests are converted to an honest unsupported result;
 *  - ambiguous requests become clarification configs with candidate labs;
 *  - comparison requests get two independently validated, engine-computed sides;
 *  - unsupported requests keep their explanation and only suggest real labs.
 */
export function finalizeAiDraft(draft: AiDraft, fallbackDifficulty: Difficulty = 'intermediate', options: FinalizeOptions = {}): ExperimentConfig {
  const difficulty = normaliseDifficulty(draft.difficulty, fallbackDifficulty);

  // Hard guard: concepts outside the registry can never be "supported", even
  // if the model proposed a loosely related simulation.
  const scope = options.prompt ? detectOutOfScope(options.prompt) : undefined;
  if (scope && draft.status === 'supported') {
    const related = scope.suggestions
      .map((id) => getSimulation(id))
      .filter((sim): sim is NonNullable<typeof sim> => Boolean(sim))
      .map((sim) => ({ simulationId: sim.id, title: sim.title, reason: sim.tagline }));
    return buildUnsupportedConfig(
      {
        ...draft,
        title: 'That simulation is not available yet',
        description: `${scope.reason} The requested concept is outside the implemented simulations, so no substitute laboratory was loaded.`,
        caveats: [...(draft.caveats ?? []), `Out-of-scope concept detected: ${scope.concept}.`],
        suggestions: [...related, ...(draft.suggestions ?? [])],
      },
      difficulty,
      undefined,
      ['The planner proposed a laboratory, but the requested concept is not implemented; the proposal was rejected.'],
    );
  }

  if (draft.status === 'needs_clarification') {
    return buildClarificationConfig(draft, difficulty);
  }

  if (draft.status !== 'supported') {
    return buildUnsupportedConfig(draft, difficulty);
  }
  const meta = getSimulation(draft.simulationId ?? undefined);
  if (!meta) {
    return buildUnsupportedConfig(
      {
        ...draft,
        title: 'That simulation is not available yet',
        description: `The experiment planner proposed "${cleanText(draft.simulationId ?? 'an unknown lab', 60)}", which is not one of the implemented SimuVerse laboratories. No substitute simulation was loaded.`,
      },
      difficulty,
      undefined,
    );
  }

  const sanitized = sanitizeParams(meta, draft.parameters ?? {});
  const suppliedKeys = Object.keys(draft.parameters ?? {});
  const knownKeys = new Set(meta.parameters.map((p) => p.key));
  const ignoredKeys = suppliedKeys.filter((key) => !knownKeys.has(key));

  // Comparison resolution: the model's own comparison wins when present;
  // otherwise a deterministically detected comparison is used.
  let comparison: ComparisonPlan | undefined;
  const comparisonCaveats: string[] = [];
  const modelComparison = draft.comparison;
  const detected = options.detectedComparison;
  if (meta.compare.enabled) {
    let input: ComparisonDraft | null = null;
    let source: ComparisonSource = 'deterministic';
    const cleanPartial = (record?: Record<string, string | number | boolean> | Partial<ParameterValues>): Partial<ParameterValues> => {
      const output: Partial<ParameterValues> = {};
      for (const [key, value] of Object.entries(record ?? {})) {
        if (typeof value === 'number' || typeof value === 'string') output[key] = value;
      }
      return output;
    };
    if (modelComparison && (modelComparison.aParameters || modelComparison.bParameters)) {
      const baseParams = cleanPartial(draft.parameters ?? {});
      const bFromModel = cleanPartial(modelComparison.bParameters);
      const bFromDetected = cleanPartial(detected?.b);
      // Side B inherits side A's parameters for keys it does not override, so a
      // comparison keeps the same loss function / initial point unless B says otherwise.
      input = {
        aParameters: { ...baseParams, ...cleanPartial(modelComparison.aParameters) },
        bParameters: { ...baseParams, ...(Object.keys(bFromModel).length > 0 ? bFromModel : bFromDetected) },
        aLabel: modelComparison.aLabel ?? detected?.aLabel,
        bLabel: modelComparison.bLabel ?? detected?.bLabel,
        title: modelComparison.title ?? (cleanText(draft.title, 140) || undefined),
        rationale: modelComparison.rationale ?? detected?.rationale,
      };
      source = detected ? 'merged' : 'model';
    } else if (detected) {
      input = {
        aParameters: { ...sanitized.params, ...cleanPartial(detected.a) },
        bParameters: { ...sanitized.params, ...cleanPartial(detected.b) },
        aLabel: detected.aLabel,
        bLabel: detected.bLabel,
        rationale: detected.rationale,
      };
      source = 'deterministic';
    }
    if (input) {
      const plan = buildComparisonPlan(meta, input, { detectedFrom: source });
      if (plan) {
        comparison = plan;
        comparisonCaveats.push(...(plan.caveats ?? []));
        if (!plan.caveats?.length) {
          comparisonCaveats.push(`Comparison detected: ${plan.aLabel} (A) vs ${plan.bLabel} (B). Open Compare mode to run both independently validated configurations side by side.`);
        } else {
          comparisonCaveats.unshift(`Comparison detected: ${plan.aLabel} (A) vs ${plan.bLabel} (B). Both sides were validated independently; open Compare mode to run them side by side.`);
        }
      } else {
        comparisonCaveats.push('A comparison was requested, but the two proposed sides were identical or could not be validated, so no side-by-side plan was attached.');
      }
    }
  } else if (modelComparison || detected) {
    comparisonCaveats.push(`This laboratory does not support side-by-side comparison; the single configuration was kept.`);
  }

  const caveats = [
    ...(draft.caveats ?? []).map((c) => cleanText(c, 280)).filter(Boolean),
    ...sanitized.caveats,
    ...comparisonCaveats,
  ];
  if (ignoredKeys.length > 0) {
    caveats.push(`Unrecognised parameter${ignoredKeys.length === 1 ? '' : 's'} ignored: ${ignoredKeys.slice(0, 4).join(', ')}.`);
  }
  const dedupedCaveats = [...new Set(caveats)].slice(0, 6);
  const objectives = (draft.learningObjectives ?? []).map((o) => cleanText(o, 220)).filter(Boolean).slice(0, 5);
  const title = cleanText(draft.title, 140) || meta.title;
  const description = cleanText(draft.description, 700) || meta.description;
  const predictionQuestion = cleanText(draft.predictionQuestion, 320) || meta.learning.predictionQuestion;
  const notes = (draft.notes ?? []).map((n) => cleanText(n, 280)).filter(Boolean).slice(0, 4);
  if (options.repairs && options.repairs.length > 0) {
    notes.push(`Model output normalised: ${options.repairs.slice(0, 4).join(' ')}`.slice(0, 300));
  }

  const built: ExperimentConfig = {
    status: 'supported',
    simulationId: meta.id,
    title,
    description,
    // The laboratory configuration always equals side A so launching the lab and
    // reopening the comparison from history show the same validated settings.
    parameters: comparison ? comparison.a : sanitized.params,
    difficulty,
    learningObjectives: objectives.length > 0 ? objectives : defaultLearningObjectives(meta, 3),
    predictionQuestion,
    caveats: dedupedCaveats,
    notes,
    comparison,
    confidence: draft.confidence,
  };
  // Deterministic scientific guard: qualitative claims in the generated text
  // must agree with the engine (and gradient labels/rationale are pinned to
  // the verified dynamics classification).
  const trustedPlannerText = new Set([
    meta.title, meta.description, meta.learning.predictionQuestion, ...meta.learning.objectives,
    ...sanitized.caveats, ...comparisonCaveats,
    ...notes.slice((draft.notes ?? []).map((note) => cleanText(note, 280)).filter(Boolean).slice(0, 4).length),
    ...(comparison && !modelComparison?.aLabel ? [comparison.aLabel] : []),
    ...(comparison && !modelComparison?.bLabel ? [comparison.bLabel] : []),
    ...(comparison?.rationale && !modelComparison?.rationale ? [comparison.rationale] : []),
  ]);
  return guardExperimentConfig(built, { trustedPlannerText }).config;
}

/** Finalises an image-analysis draft, preserving its concept and confidence fields. */
export function finalizeImageDraft(draft: AiDraft, fallbackDifficulty: Difficulty = 'intermediate'): ImageAnalysisConfig {
  const base = finalizeAiDraft(draft, fallbackDifficulty);
  const concept = cleanText(draft.concept, 160) || base.title;
  const extractedInfo =
    cleanText(draft.extractedInfo, 1000) ||
    'The model did not return a readable summary of the mathematical information in the image. Check the proposed experiment carefully before launching it.';
  const confidence: ImageAnalysisConfig['confidence'] =
    draft.confidence === 'low' || draft.confidence === 'medium' || draft.confidence === 'high' ? draft.confidence : 'low';
  const imageCaveats = [...(base.caveats ?? [])];
  if (confidence === 'low') {
    imageCaveats.push('Image interpretation has low confidence. Confirm or correct the extracted information and parameters before relying on the experiment.');
  }
  if (base.status === 'supported' && draft.confidence !== 'high') {
    imageCaveats.push('Check that the proposed simulation and parameter values match the diagram before launching.');
  }
  return { ...base, concept, extractedInfo, confidence, caveats: imageCaveats.slice(0, 8) };
}

/** Validate an untrusted draft object with Zod before finalisation. */
export function parseAiDraft(raw: unknown): AiDraft {
  return aiDraftSchema.parse(raw);
}

/** Summarises the implemented registry for the offline matcher and tests. */
export function supportedSimulationIds(): string[] {
  return simulations.map((sim) => sim.id);
}

export type { ParameterValues };
