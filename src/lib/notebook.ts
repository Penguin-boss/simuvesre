import { z } from 'zod';
import { categoryLabel, getSimulation, type RegisteredSimulation } from '../simulations/registry';
import type { GraphSpec, ParameterValues, SeriesPoint, SimulationResult } from '../simulations/types';
import { paramsEqual, validateParams } from './validation';

const KEY = 'simuverse:notebook:v1';
const LEGACY = 'simuverse:saved:v1';
const MAX_POINTS = 160;
const MAX_SNAPSHOTS = 32;
const MAX_CHANGES = 80;
const str = (max: number) => z.string().max(max);
const date = z.iso.datetime({ offset: true });
const idSchema = str(120).min(1).regex(/^[a-zA-Z0-9_-]+$/);
const paramsSchema = z.record(str(64), z.union([z.number(), str(400)]));
const difficultySchema = z.enum(['beginner', 'intermediate', 'advanced']);
const measure = z.object({ label: str(220), value: str(300), unit: str(80).optional(), hint: str(1000).optional(), tone: z.enum(['accent', 'violet', 'success', 'warning', 'neutral']).optional() });
const pointListSchema = z.array(z.unknown()).max(MAX_POINTS).transform((items, ctx) => {
  const points: SeriesPoint[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const point = items[index];
    if (!point || typeof point !== 'object' || Array.isArray(point)) {
      ctx.addIssue({ code: 'custom', message: 'Expected a point object.', path: [index] });
      return [];
    }
    const { x, y } = point as { x?: unknown; y?: unknown };
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
      ctx.addIssue({ code: 'custom', message: 'Expected finite coordinates.', path: [index] });
      return [];
    }
    points.push({ x, y, ...((point as { breakBefore?: unknown }).breakBefore === true ? { breakBefore: true } : {}) });
  }
  return points;
});
const graph = z.object({
  id: str(100), title: str(240), description: str(1600).optional(), xLabel: str(160), yLabel: str(160), xUnit: str(80).optional(), yUnit: str(80).optional(),
  referenceX: z.number().optional(), referenceLabel: str(120).optional(), yCap: z.number().optional(),
  series: z.array(z.object({ name: str(150), color: str(64), dashed: z.boolean().optional(), data: pointListSchema })).max(24),
});
const sideSchema = z.enum(['baseline', 'current', 'a', 'b']);
const snapshotSchema = z.object({ id: idSchema, at: date, side: sideSchema, params: paramsSchema, measurements: z.array(measure).max(40), graphs: z.array(graph).max(20), summary: str(6000) });
const comparisonSchema = z.object({
  a: paramsSchema, b: paramsSchema, aLabel: str(100), bLabel: str(100), independent: z.array(str(64)).max(40), controlled: z.array(str(64)).max(40),
  metrics: z.array(z.object({ label: str(220), unit: str(80).optional(), delta: z.number().optional(), ratio: z.number().optional(), percent: z.number().optional() })).max(40),
  headline: str(3500), limitations: z.array(str(1600)).max(16),
});
const ordered = z.enum(['approx', 'atLeast', 'atMost']);
const tolerance = z.number().nonnegative().optional();
const challengeDefinition = z.object({
  tier: z.enum(['foundation', 'targeted', 'transfer']),
  steps: z.array(str(1200)).max(20), hint: str(3000), reason: str(2000),
  checks: z.array(z.discriminatedUnion('kind', [
    z.object({kind:z.literal('measurement'),label:str(220),comparator:ordered,target:z.number(),tolerance,unit:str(80).optional()}),
    z.object({kind:z.literal('parameter'),key:str(64),comparator:z.enum(['equals','approx','atLeast','atMost']),value:z.union([str(400),z.number()]),tolerance}),
    z.object({kind:z.literal('measurementText'),label:str(220),includes:str(300)}),
    z.object({kind:z.literal('dynamics'),regime:z.enum(['stationary-nonminimum','converged-at-start','one-step-convergence','monotone-convergence','oscillatory-convergence','undamped-oscillation','growing-oscillation','divergence']),lossFunction:z.enum(['quadratic','double_well']).optional()}),
  ])).max(20),
});
const recordSchema = z.object({
  version: z.literal(1), id: idSchema, title: str(160).min(1), prompt: str(2000), simulationId: str(64),
  subject: z.enum(['physics', 'mathematics', 'artificial-intelligence', 'computer-science', 'chemistry']), difficulty: difficultySchema,
  createdAt: date, updatedAt: date, overview: str(2000), objectives: z.array(str(350)).max(10), predictionQuestion: str(500), assumptions: z.array(str(1200)).max(20),
  formulas: z.array(z.object({ label: str(220), latex: str(1000), note: str(1200).optional() })).max(20),
  parameterDefinitions: z.record(str(64), z.object({ label:str(160), unit:str(80).optional() })).optional(),
  status: z.enum(['in-progress', 'completed']), kind: z.enum(['single', 'comparison']), baseline: paramsSchema, params: paramsSchema,
  changes: z.array(z.object({ at: date, params: paramsSchema, side: z.enum(['a', 'b']).optional() })).max(MAX_CHANGES),
  progress: z.object({ stage: z.number().int().min(0).max(4), unlocked: z.number().int().min(0).max(4), hypothesis: str(2000), observations: str(7000), conclusion: str(7000), notes: str(7000), baselineParams: paramsSchema.optional() }),
  snapshots: z.array(snapshotSchema).max(MAX_SNAPSHOTS), comparison: comparisonSchema.optional(),
  evaluation: z.object({ verdict: str(120), summary: str(4000), misconceptions: z.array(str(1200)).max(20) }).optional(),
  challenge: z.object({ id: str(220), title: str(350), instructions: str(5000), criteria: z.array(str(1200)).max(20), outcome: str(3000).optional(), completed: z.boolean(), definition:challengeDefinition.optional() }).optional(),
  explanations: z.array(z.object({ at: date, question: str(1200), answer: str(8000), mode: z.enum(['live', 'demo']), snapshotId: idSchema.optional() })).max(40),
});
export type NotebookRecord = z.infer<typeof recordSchema>;
export type NotebookSnapshot = z.infer<typeof snapshotSchema>;
type Side = NotebookSnapshot['side'];
const recordBaseSchema = recordSchema.omit({ snapshots: true });
const snapshotCache = new WeakMap<object, NotebookSnapshot | null>();

function parseSnapshot(raw: unknown): NotebookSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (snapshotCache.has(raw)) return snapshotCache.get(raw) ?? null;
  const parsed = snapshotSchema.safeParse(raw);
  const value = parsed.success ? parsed.data : null;
  snapshotCache.set(raw, value);
  return value;
}
type Pair = Pick<NonNullable<NotebookRecord['comparison']>, 'a' | 'b' | 'aLabel' | 'bLabel'>;
interface NotebookInit {
  id?: string; title?: string; prompt?: string; overview?: string; difficulty?: NotebookRecord['difficulty'];
  objectives?: string[]; predictionQuestion?: string; params?: ParameterValues; comparison?: Pair;
}

const now = () => new Date().toISOString();
const id = () => globalThis.crypto?.randomUUID?.() ?? `exp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

// Legacy records can omit values (historical defaults). Current records cannot:
// re-opening a saved comparison must not retrofit a different configuration.
function validated(meta: RegisteredSimulation, input: ParameterValues, allowMissing = false): ParameterValues {
  const names = new Set(meta.parameters.map(spec => spec.key));
  if (Object.keys(input).some(key => !names.has(key)) || !allowMissing && [...names].some(key => !Object.hasOwn(input, key))) {
    throw new Error('The saved configuration does not match the simulation parameters.');
  }
  const parsed = validateParams(meta, input);
  if (!parsed.success) throw new Error('The simulation parameters are invalid.');
  if (Object.entries(input).some(([key, value]) => value !== parsed.data[key])) throw new Error('The saved configuration is not canonical.');
  return parsed.data;
}

function sampledGraph(g: GraphSpec): GraphSpec {
  return {
    ...g,
    series: g.series.map((series) => {
      let breakBefore = false;
      const data = series.data.flatMap((point) => {
        if (!Number.isFinite(point.x)) throw new Error('The simulation graph contains an invalid domain coordinate.');
        if (!Number.isFinite(point.y)) {
          // Only Function Explorer intentionally supplies undefined samples.
          if (g.id !== 'function-graph') throw new Error('The simulation graph contains non-finite points.');
          breakBefore = true;
          return [];
        }
        const next = { ...point, ...((breakBefore || point.breakBefore) && { breakBefore: true }) };
        breakBefore = false;
        return [next];
      });
      if (data.length <= MAX_POINTS) return { ...series, data: data.map(p => ({ ...p })) };
      // Keep true engine samples, selecting each bucket's extrema in original order.
      const buckets = (MAX_POINTS - 2) / 2;
      const indices = [0];
      for (let i = 0; i < buckets; i++) {
        const first = 1 + Math.floor(i * (data.length - 2) / buckets);
        const end = 1 + Math.floor((i + 1) * (data.length - 2) / buckets);
        let low = first;
        let high = first;
        for (let j = first + 1; j < end; j++) {
          if (data[j].y < data[low].y) low = j;
          if (data[j].y > data[high].y) high = j;
        }
        indices.push(Math.min(low, high));
        if (low !== high) indices.push(Math.max(low, high));
      }
      indices.push(data.length - 1);
      return { ...series, data: indices.map((i, j) => ({
        ...data[i],
        ...(j > 0 && data.slice(indices[j - 1] + 1, i + 1).some((pt) => pt.breakBefore) && { breakBefore: true }),
      })) };
    }),
  };
}

function model(record: NotebookRecord) {
  const meta = getSimulation(record.simulationId);
  if (!meta) throw new Error('This simulation is not available.');
  return meta;
}
function capture(meta: RegisteredSimulation, side: Side, params: ParameterValues): { snapshot: NotebookSnapshot; result: SimulationResult } {
  const result = meta.compute(params);
  if (!result.valid) throw new Error('The simulation did not produce a valid result.');
  const snapshot = snapshotSchema.parse({ id: id(), at: now(), side, params, measurements: result.measurements, graphs: result.graphs.map(sampledGraph), summary: result.summary });
  return { snapshot, result };
}

function baseRecord(meta: RegisteredSimulation, input: NotebookInit): NotebookRecord {
  const at = now();
  const params = validated(meta, input.params ?? input.comparison?.a ?? meta.defaultParams, true);
  return {
    version: 1, id: input.id ?? id(), title: (input.title?.trim() || meta.title).slice(0,160), prompt: (input.prompt ?? '').slice(0,2000),
    simulationId: meta.id, subject: meta.category, difficulty: input.difficulty ?? meta.difficulty, createdAt: at, updatedAt: at,
    overview: (input.overview || meta.description).slice(0,2000), objectives: [...(input.objectives ?? meta.learning.objectives)],
    predictionQuestion: (input.predictionQuestion ?? meta.learning.predictionQuestion).slice(0,500),
    assumptions: [...meta.learning.assumptions], formulas: meta.learning.formulas.map(f => ({ ...f })),
    parameterDefinitions: Object.fromEntries(meta.parameters.map(spec => [spec.key, { label:spec.label, unit:spec.unit }])),
    status: 'in-progress', kind: 'single', baseline: { ...params }, params,
    changes: [], progress: {stage:0,unlocked:0,hypothesis:'',observations:'',conclusion:'',notes:''}, snapshots: [], explanations: [],
  };
}

export function newNotebook(meta: RegisteredSimulation, input: NotebookInit = {}): NotebookRecord {
  const record = baseRecord(meta, input);
  if (input.comparison) return recordNotebookComparison(record, input.comparison);
  return recordNotebookRun(record, 'baseline', record.baseline);
}

function latest(record: NotebookRecord, side: Side) {
  return [...record.snapshots].reverse().find(s => s.side === side);
}

// Historical evidence is append-only. A full record must be exported or a new
// record started; otherwise student conclusions could silently lose evidence.
function appendSnapshots(record: NotebookRecord, extras: NotebookSnapshot[]): NotebookSnapshot[] {
  const all = [...record.snapshots, ...extras];
  if (all.length > MAX_SNAPSHOTS) throw new Error('This experiment has reached its historical snapshot limit. Start a new record to save another run.');
  return all;
}

export function recordNotebookRun(record: NotebookRecord, side: Side, input: ParameterValues): NotebookRecord {
  if (record.kind !== 'single' || side === 'a' || side === 'b') throw new Error('Use comparison recording for A/B scenarios.');
  const meta = model(record);
  const params = validated(meta, input);
  const prev = latest(record, side) ?? (side === 'current' ? latest(record, 'baseline') : undefined);
  if (prev && paramsEqual(prev.params, params)) return record;
  const { snapshot } = capture(meta, side, params);
  return {
    ...record, baseline: side === 'baseline' ? {...params} : record.baseline, params,
    snapshots: appendSnapshots(record, [snapshot]), updatedAt: snapshot.at,
    changes: side === 'baseline' ? record.changes : [...record.changes, { at: snapshot.at, params }].slice(-MAX_CHANGES),
  };
}

function numberFromMeasurement(value: string): number | undefined {
  const s = value.trim().replace(/\u2212/g, '-').replace(/^(?:([+-]?\d{1,3})(,\d{3})+)(?=\.|$)/, m => m.replace(/,/g,''));
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

export function recordNotebookComparison(record: NotebookRecord, pair: Pair): NotebookRecord {
  const meta = model(record);
  if (!meta.compare.enabled) throw new Error('This simulation does not support comparison.');
  const a = validated(meta, pair.a);
  const b = validated(meta, pair.b);
  const aLabel = pair.aLabel.trim().slice(0,100) || 'Scenario A';
  const bLabel = pair.bLabel.trim().slice(0,100) || 'Scenario B';
  const priorA = latest(record, 'a');
  const priorB = latest(record, 'b');
  const freshA = priorA && paramsEqual(priorA.params, a) ? undefined : capture(meta, 'a', a);
  const freshB = priorB && paramsEqual(priorB.params, b) ? undefined : capture(meta, 'b', b);
  if (!freshA && !freshB && aLabel === record.comparison?.aLabel && bLabel === record.comparison.bLabel) return record;
  const snapA = freshA?.snapshot ?? priorA!;
  const snapB = freshB?.snapshot ?? priorB!;
  const available = meta.parameters.filter(p => !p.visibleWhen || p.visibleWhen(a) || p.visibleWhen(b));
  const independent = available.filter(p => a[p.key] !== b[p.key]).map(p => p.key);
  const controlled = available.filter(p => a[p.key] === b[p.key] && (!p.visibleWhen || p.visibleWhen(a) && p.visibleWhen(b))).map(p => p.key);
  const metrics: NonNullable<NotebookRecord['comparison']>['metrics'] = [];
  const labels = new Set<string>();
  for (const before of snapA.measurements) {
    const label = before.label;
    if (labels.has(label)) continue;
    labels.add(label);
    const after = snapB.measurements.find(m => m.label === label && m.unit === before.unit);
    if (!after) continue;
    const x = numberFromMeasurement(before.value);
    const y = numberFromMeasurement(after.value);
    if (x === undefined || y === undefined || !Number.isFinite(y - x)) continue;
    // Avoid ratios and relative percent for signed, zero-reference or percentage readings.
    const ratio = x > 0 && y >= 0 && before.unit !== '%' && !/%|°|rad/i.test(before.unit ?? '') ? y / x : NaN;
    const percent = (ratio - 1) * 100;
    metrics.push({ label, unit: before.unit, delta: y - x, ratio: Number.isFinite(ratio) ? ratio : undefined, percent: Number.isFinite(percent) ? percent : undefined });
  }
  const limitations = [
    ...(independent.length > 1 ? ['Several inputs differ; the comparison cannot isolate the effect of any one input.'] : []),
    ...(independent.length === 0 ? ['No active input differs. This is a repeatability check, not a test of a variable.'] : []),
    'Differences use displayed engine precision. Ratios and relative changes are omitted for ineligible readings.',
  ];
  const extra = [freshA?.snapshot, freshB?.snapshot].filter((s): s is NotebookSnapshot => Boolean(s));
  return {
    ...record, kind: 'comparison', params: { ...a }, baseline: record.kind === 'comparison' ? record.baseline : { ...a },
    comparison: { a, b, aLabel, bLabel, independent, controlled, metrics, headline: independent.length === 1
      ? `Only ${meta.parameters.find(spec => spec.key === independent[0])!.label} changed between ${aLabel} and ${bLabel}.`
      : `Compare saved engine readings — ${aLabel} and ${bLabel}.`, limitations },
    updatedAt: now(), snapshots: appendSnapshots(record, extra),
    changes: [...record.changes, ...extra.filter(s => s.side === 'a' ? Boolean(priorA) : Boolean(priorB)).map(s => ({ at: s.at, params: s.params, side: s.side as 'a' | 'b' }))].slice(-MAX_CHANGES),
  };
}

function validateRecord(raw: unknown): NotebookRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawSnapshots = (raw as { snapshots?: unknown }).snapshots;
  if (!Array.isArray(rawSnapshots) || rawSnapshots.length > MAX_SNAPSHOTS) return null;
  const snapshots: NotebookSnapshot[] = [];
  for (const item of rawSnapshots) {
    const snapshot = parseSnapshot(item);
    if (!snapshot) return null;
    snapshots.push(snapshot);
  }
  const parsed = recordBaseSchema.safeParse(raw);
  if (!parsed.success) return null;
  const r: NotebookRecord = { ...parsed.data, snapshots };
  try {
    const meta = model(r);
    if (r.subject !== meta.category || r.progress.stage > r.progress.unlocked || (r.kind === 'comparison') !== Boolean(r.comparison)) return null;
    validated(meta, r.baseline); validated(meta, r.params);
    if (r.progress.baselineParams) validated(meta, r.progress.baselineParams);
    for (const s of [...r.snapshots, ...r.changes]) validated(meta,s.params);
    if (new Set(r.snapshots.map(s => s.id)).size !== r.snapshots.length) return null;
    const definition = r.challenge?.definition;
    if (definition?.checks.some(check => check.kind === 'parameter' && !meta.parameters.some(p => p.key === check.key))) return null;
    if (r.explanations.some(e => e.snapshotId && !r.snapshots.some(s => s.id === e.snapshotId))) return null;
    if (r.comparison) {
      if (!meta.compare.enabled) return null;
      validated(meta, r.comparison.a); validated(meta, r.comparison.b);
      const a = latest(r,'a'), b = latest(r,'b');
      if (!a || !b || !paramsEqual(a.params,r.comparison.a) || !paramsEqual(b.params,r.comparison.b) || !paramsEqual(r.params,r.comparison.a)) return null;
    } else if (r.snapshots.some(s => s.side === 'a' || s.side === 'b')) return null;
    return r;
  } catch { return null; }
}

const legacySchema = z.object({ id: idSchema, name: str(160).min(1), simulationId: str(64), params: paramsSchema, difficulty: difficultySchema, createdAt: date, updatedAt: date, predictionQuestion: str(500).optional() });
function migrate(raw: unknown): NotebookRecord | null {
  const legacy = legacySchema.safeParse(raw);
  if (!legacy.success) return null;
  const item = legacy.data;
  const meta = getSimulation(item.simulationId);
  if (!meta) return null;
  try {
    return { ...baseRecord(meta, { ...item, title: item.name }), createdAt: item.createdAt, updatedAt: item.updatedAt };
  } catch { return null; }
}

type Envelope = { version:1; records: unknown[]; deletedLegacy: string[] };
const envelopeSchema = z.object({ version:z.literal(1), records:z.array(z.unknown()), deletedLegacy:z.array(idSchema) });
type LoadResult = { records:NotebookRecord[]; skipped:number; storageError:boolean };
interface StoreState { storage: Storage; raw: string | null; rawError: boolean; legacyRaw: string | null; legacyError: boolean }
interface LoadCache extends StoreState { value: LoadResult }
let loadCache: LoadCache | null = null;

function store(): Storage { return window.localStorage; }
function parseEnvelope(raw: string | null): Envelope {
  return raw === null ? { version:1, records:[], deletedLegacy:[] } : envelopeSchema.parse(JSON.parse(raw));
}
function readStoreState(): StoreState {
  const storage = store();
  let raw: string | null = null;
  let rawError = false;
  try { raw = storage.getItem(KEY); } catch { rawError = true; }
  let legacyRaw: string | null = null;
  let legacyError = false;
  try { legacyRaw = storage.getItem(LEGACY); } catch { legacyError = true; }
  return { storage, raw, rawError, legacyRaw, legacyError };
}
function stateMatches(state: StoreState): state is LoadCache {
  return Boolean(loadCache)
    && loadCache!.storage === state.storage && loadCache!.raw === state.raw && loadCache!.rawError === state.rawError
    && loadCache!.legacyRaw === state.legacyRaw && loadCache!.legacyError === state.legacyError;
}
function rawId(value: unknown) { return value && typeof value === 'object' && 'id' in value ? value.id : undefined; }

function computeLoad(state: StoreState): LoadResult {
  const records: NotebookRecord[] = [];
  let skipped = 0;
  let storageError = state.rawError;
  const seen = new Set<string>();
  if (!state.rawError) {
    try {
      const stored = parseEnvelope(state.raw);
      for (const value of stored.records) {
        const r = validateRecord(value);
        if (!r || seen.has(r.id)) { skipped++; continue; }
        seen.add(r.id); records.push(r);
      }
      for (const deleted of stored.deletedLegacy) seen.add(deleted);
    } catch { storageError = true; }
  }
  if (state.legacyError) skipped++;
  else if (state.legacyRaw !== null) {
    try {
      const entries: unknown = JSON.parse(state.legacyRaw);
      if (!Array.isArray(entries)) throw new Error('Invalid legacy store');
      for (const value of entries) {
        const r = migrate(value);
        if (!r) { skipped++; continue; }
        if (seen.has(r.id)) continue;
        seen.add(r.id); records.push(r);
      }
    } catch { skipped++; }
  }
  return { records, skipped, storageError };
}

export function loadNotebook(): LoadResult {
  const state = readStoreState();
  if (stateMatches(state)) return loadCache!.value;
  const value = computeLoad(state);
  loadCache = { ...state, value };
  return value;
}

export function loadNotebookRecord(id: string): NotebookRecord | null {
  return loadNotebook().records.find(r => r.id === id) ?? null;
}

// After a successful write, keep the validated in-memory view in sync so the
// next read does not re-validate every historical snapshot. Fall back to a
// fresh read whenever the stored envelope contains anything unvalidated.
function cacheAfterWrite(state: StoreState, serialized: string, envelope: Envelope, replacements: NotebookRecord[] = []): void {
  if (!stateMatches(state) || state.rawError || loadCache!.value.storageError) { loadCache = null; return; }
  const previous = new Map(loadCache!.value.records.map(record => [record.id, record]));
  const updated = new Map(replacements.map(record => [record.id, record]));
  const seen = new Set<string>();
  const records: NotebookRecord[] = [];
  for (const entry of envelope.records) {
    const id = rawId(entry);
    if (typeof id !== 'string' || seen.has(id)) { loadCache = null; return; }
    const validated = updated.get(id) ?? previous.get(id);
    if (!validated) { loadCache = null; return; }
    seen.add(id); records.push(validated);
  }
  loadCache = {
    ...state, raw: serialized,
    value: { records, skipped: loadCache!.value.skipped, storageError: false },
  };
}

export function saveNotebook(value: NotebookRecord): boolean {
  const record = validateRecord(value);
  if (!record) return false;
  try {
    const state = readStoreState();
    if (state.rawError) return false;
    const stored = parseEnvelope(state.raw);
    // Never overwrite a corrupt record with a matching ID.
    const raw = stored.records.find(r => rawId(r) === record.id);
    if (stored.deletedLegacy.includes(record.id)) return false;
    if (raw !== undefined) {
      const cached = stateMatches(state) ? loadCache!.value.records.find(r => r.id === record.id) : undefined;
      const previous = cached ?? validateRecord(raw);
      if (!previous || previous.simulationId !== record.simulationId || previous.kind !== record.kind ||
          previous.snapshots.some((snapshot, index) => JSON.stringify(snapshot) !== JSON.stringify(record.snapshots[index]))) return false;
    }
    stored.records = [record, ...stored.records.filter(r => rawId(r) !== record.id)];
    const serialized = JSON.stringify(stored);
    state.storage.setItem(KEY, serialized);
    cacheAfterWrite(state, serialized, stored, [record]);
    return true;
  } catch { return false; }
}

export function deleteNotebook(id: string): boolean {
  if (!loadNotebookRecord(id)) return false;
  try {
    const state = readStoreState();
    if (state.rawError) return false;
    const stored = parseEnvelope(state.raw);
    // Also block stale writes from another tab after a non-legacy deletion.
    if (!stored.deletedLegacy.includes(id)) stored.deletedLegacy.push(id);
    stored.records = stored.records.filter(r => rawId(r) !== id);
    const serialized = JSON.stringify(stored);
    state.storage.setItem(KEY, serialized);
    cacheAfterWrite(state, serialized, stored);
    return true;
  } catch { return false; }
}

export function duplicateNotebook(sourceId: string): NotebookRecord | null {
  const source = loadNotebookRecord(sourceId);
  if (!source) return null;
  const date = now();
  const copy = {...source, id:id(), title:`${source.title.slice(0,153)} (copy)`, createdAt:date, updatedAt:date};
  return saveNotebook(copy) ? copy : null;
}

export function editNotebook(id: string, patch: Partial<Pick<NotebookRecord,'title'|'status'>> & Partial<Pick<NotebookRecord['progress'],'observations'|'notes'|'conclusion'>>): boolean {
  const r = loadNotebookRecord(id);
  if (!r) return false;
  const { title, status, observations, notes, conclusion } = patch;
  return saveNotebook({ ...r, title: title?.trim() || r.title, status:status ?? r.status, updatedAt:now(),
    progress:{...r.progress, observations:observations ?? r.progress.observations, notes:notes ?? r.progress.notes, conclusion:conclusion ?? r.progress.conclusion} });
}

export function notebookRoute(record: NotebookRecord): { path:string; state:Record<string,unknown> } | null {
  const r = validateRecord(record);
  if (!r) return null;
  const state = { notebookId:r.id, title:r.title, difficulty:r.difficulty, params:r.params, description:r.overview, predictionQuestion:r.predictionQuestion, learningObjectives:r.objectives, prompt:r.prompt };
  return r.comparison
    ? { path:`/compare/${r.simulationId}`, state:{...state, a:r.comparison.a, b:r.comparison.b,aLabel:r.comparison.aLabel,bLabel:r.comparison.bLabel} }
    : { path:`/lab/${r.simulationId}`,state };
}

export function queryNotebook(records:readonly NotebookRecord[], options:{query?:string;simulationId?:string;subject?:string;status?:string;sort?:'created'|'updated'}={}) {
  const terms = options.query?.toLowerCase().trim().split(/\s+/).filter(Boolean) ?? [];
  return records.filter(r => {
    if (options.simulationId && r.simulationId !== options.simulationId || options.subject && r.subject !== options.subject || options.status && r.status !== options.status) return false;
    const m = getSimulation(r.simulationId);
    const text = [r.title,r.subject,categoryLabel(r.subject),r.prompt,r.overview,m?.title,...(m?.tags ?? [])].join(' ').toLowerCase();
    return terms.every(t => text.includes(t));
  }).sort((a,b) => (options.sort === 'created' ? b.createdAt.localeCompare(a.createdAt) : b.updatedAt.localeCompare(a.updatedAt)) || a.id.localeCompare(b.id));
}
