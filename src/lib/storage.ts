import type { Difficulty, ExperimentConfig, ParameterValues } from '../simulations/types';
import { getSimulation, simulations } from '../simulations/registry';
import { categoryLabel } from '../simulations/registry';
import { formatParamValue, paramsEqual, sanitizeParams } from './validation';
import { normaliseComparisonPlan } from './comparison';
import type { RegisteredSimulation } from '../simulations/registry';
import type { SimulationResult } from '../simulations/types';

const SAVED_KEY = 'simuverse:saved:v1';
const RECENT_KEY = 'simuverse:recent:v1';

export interface SavedExperiment {
  id: string;
  name: string;
  simulationId: string;
  params: ParameterValues;
  difficulty: Difficulty;
  createdAt: string;
  updatedAt: string;
  predictionQuestion?: string;
}

export interface RecentGeneration {
  id: string;
  prompt: string;
  config: ExperimentConfig;
  mode: 'live' | 'demo';
  createdAt: string;
}

function hasStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    // ignore
  }
  return `exp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function readArray(key: string): unknown[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeArray(key: string, value: unknown[]): boolean {
  if (!hasStorage()) return false;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function isDifficulty(value: unknown): value is Difficulty {
  return value === 'beginner' || value === 'intermediate' || value === 'advanced';
}

function normaliseSaved(raw: unknown): SavedExperiment | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.name !== 'string' || typeof r.simulationId !== 'string') return null;
  if (!getSimulation(r.simulationId)) return null;
  if (!r.params || typeof r.params !== 'object' || Array.isArray(r.params)) return null;
  const params: ParameterValues = {};
  for (const [key, value] of Object.entries(r.params as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value)) params[key] = value;
    else if (typeof value === 'string') params[key] = value;
  }
  const now = new Date().toISOString();
  return {
    id: r.id,
    name: r.name.slice(0, 80) || 'Untitled experiment',
    simulationId: r.simulationId,
    params,
    difficulty: isDifficulty(r.difficulty) ? r.difficulty : getSimulation(r.simulationId)!.difficulty,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : now,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : now,
    predictionQuestion: typeof r.predictionQuestion === 'string' ? r.predictionQuestion.slice(0, 400) : undefined,
  };
}

export function loadSavedExperiments(): SavedExperiment[] {
  return readArray(SAVED_KEY)
    .map(normaliseSaved)
    .filter((e): e is SavedExperiment => Boolean(e))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

function persistSaved(list: SavedExperiment[]): void {
  writeArray(SAVED_KEY, list);
}

export function createSavedExperiment(input: {
  name: string;
  simulationId: string;
  params: ParameterValues;
  difficulty: Difficulty;
  predictionQuestion?: string;
}): SavedExperiment {
  const now = new Date().toISOString();
  const experiment: SavedExperiment = {
    id: newId(),
    name: input.name.trim().slice(0, 80) || 'Untitled experiment',
    simulationId: input.simulationId,
    params: { ...input.params },
    difficulty: input.difficulty,
    createdAt: now,
    updatedAt: now,
    predictionQuestion: input.predictionQuestion?.slice(0, 400),
  };
  const list = [experiment, ...loadSavedExperiments().filter((e) => e.id !== experiment.id)];
  persistSaved(list);
  return experiment;
}

export function updateSavedExperiment(id: string, patch: Partial<Pick<SavedExperiment, 'name' | 'params' | 'difficulty' | 'predictionQuestion'>>): SavedExperiment | null {
  const list = loadSavedExperiments();
  const index = list.findIndex((e) => e.id === id);
  if (index < 0) return null;
  const updated: SavedExperiment = {
    ...list[index],
    ...patch,
    name: patch.name !== undefined ? patch.name.trim().slice(0, 80) || list[index].name : list[index].name,
    updatedAt: new Date().toISOString(),
  };
  list[index] = updated;
  persistSaved(list);
  return updated;
}

export function deleteSavedExperiment(id: string): void {
  persistSaved(loadSavedExperiments().filter((e) => e.id !== id));
}

export function duplicateSavedExperiment(id: string): SavedExperiment | null {
  const source = loadSavedExperiments().find((e) => e.id === id);
  if (!source) return null;
  const now = new Date().toISOString();
  const copy: SavedExperiment = {
    ...source,
    id: newId(),
    name: `${source.name} (copy)`.slice(0, 80),
    params: { ...source.params },
    createdAt: now,
    updatedAt: now,
  };
  persistSaved([copy, ...loadSavedExperiments()]);
  return copy;
}

/**
 * Rebuilds a stored recent generation through the same validation the live
 * generator uses. Both sides of a comparison are preserved (and re-validated
 * against the engine), so reopening a comparison from history always restores
 * side A and side B exactly.
 */
function normaliseRecentConfig(raw: unknown): RecentGeneration | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== 'string' || typeof record.prompt !== 'string' || (record.mode !== 'live' && record.mode !== 'demo')) return null;
  const cfgRaw = record.config;
  if (!cfgRaw || typeof cfgRaw !== 'object') return null;
  const cfg = cfgRaw as Record<string, unknown>;
  if (cfg.status !== 'supported' || typeof cfg.simulationId !== 'string') return null;
  const meta = getSimulation(cfg.simulationId);
  if (!meta) return null;

  const rawParams = cfg.parameters && typeof cfg.parameters === 'object' ? (cfg.parameters as Record<string, unknown>) : {};
  const cleanedParams: ParameterValues = {};
  for (const [key, value] of Object.entries(rawParams)) if (typeof value === 'number' || typeof value === 'string') cleanedParams[key] = value;
  const sanitized = sanitizeParams(meta, cleanedParams);
  const comparison = normaliseComparisonPlan(meta, cfg.comparison);

  const objectives = Array.isArray(cfg.learningObjectives)
    ? cfg.learningObjectives.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 220)).slice(0, 5)
    : [];
  const caveats = Array.isArray(cfg.caveats)
    ? cfg.caveats.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 300)).slice(0, 6)
    : [];
  const notes = Array.isArray(cfg.notes)
    ? cfg.notes.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 320)).slice(0, 5)
    : [];

  const config: ExperimentConfig = {
    status: 'supported',
    simulationId: meta.id,
    title: typeof cfg.title === 'string' && cfg.title.trim() ? cfg.title.slice(0, 140) : meta.title,
    description: typeof cfg.description === 'string' && cfg.description.trim() ? cfg.description.slice(0, 700) : meta.description,
    parameters: comparison ? comparison.a : sanitized.params,
    difficulty: isDifficulty(cfg.difficulty) ? cfg.difficulty : meta.difficulty,
    learningObjectives: objectives.length > 0 ? objectives : meta.learning.objectives.slice(0, 3),
    predictionQuestion: typeof cfg.predictionQuestion === 'string' && cfg.predictionQuestion.trim() ? cfg.predictionQuestion.slice(0, 320) : meta.learning.predictionQuestion,
    caveats: caveats.length > 0 ? caveats : undefined,
    notes,
    comparison,
    confidence: cfg.confidence === 'low' || cfg.confidence === 'medium' || cfg.confidence === 'high' ? cfg.confidence : undefined,
  };
  return {
    id: record.id,
    prompt: record.prompt.slice(0, 240),
    config,
    mode: record.mode,
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : new Date().toISOString(),
  };
}

export function loadRecentGenerations(): RecentGeneration[] {
  const items = readArray(RECENT_KEY)
    .map(normaliseRecentConfig)
    .filter((item): item is RecentGeneration => item !== null);
  return items.slice(0, 8);
}

export function addRecentGeneration(prompt: string, config: ExperimentConfig, mode: 'live' | 'demo'): RecentGeneration | null {
  if (config.status !== 'supported' || !config.simulationId) return null;
  const entry: RecentGeneration = {
    id: newId(),
    prompt: prompt.slice(0, 240),
    config,
    mode,
    createdAt: new Date().toISOString(),
  };
  const list = [entry, ...loadRecentGenerations()].slice(0, 8);
  writeArray(RECENT_KEY, list);
  return entry;
}

export function clearRecentGenerations(): void {
  writeArray(RECENT_KEY, []);
}

/* ------------------------------ export helpers ----------------------------- */

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function triggerDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFileStem(name: string): string {
  return name
    .trim()
    .replace(/[^a-zA-Z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'simuverse-experiment';
}

export function exportExperimentJson(saved: SavedExperiment): void {
  const meta = getSimulation(saved.simulationId);
  if (!meta) return;
  let result: SimulationResult | null = null;
  try {
    result = meta.compute(saved.params);
  } catch {
    result = null;
  }
  const payload = {
    application: 'SimuVerse AI',
    exportVersion: 1,
    exportedAt: new Date().toISOString(),
    experiment: {
      name: saved.name,
      simulationId: saved.simulationId,
      simulationTitle: meta.title,
      category: categoryLabel(meta.category),
      difficulty: saved.difficulty,
      parameters: saved.params,
      createdAt: saved.createdAt,
      updatedAt: saved.updatedAt,
    },
    model: {
      assumptions: meta.learning.assumptions,
      formulas: meta.learning.formulas,
    },
    results: result
      ? {
          summary: result.summary,
          measurements: result.measurements.map((m) => ({ label: m.label, value: m.value, unit: m.unit ?? '', hint: m.hint ?? '' })),
          graphs: result.graphs.map((g) => ({ id: g.id, title: g.title, series: g.series.map((s) => s.name) })),
        }
      : { note: 'The engine could not compute results for the stored parameters.' },
  };
  triggerDownload(`${safeFileStem(saved.name)}.json`, JSON.stringify(payload, null, 2), 'application/json');
}

export function exportExperimentCsv(saved: SavedExperiment): void {
  const meta = getSimulation(saved.simulationId);
  if (!meta) return;
  const rows: Array<Array<string | number>> = [];
  rows.push(['section', 'key', 'value', 'unit', 'detail']);
  rows.push(['experiment', 'name', saved.name, '', '']);
  rows.push(['experiment', 'simulation', meta.title, '', saved.simulationId]);
  rows.push(['experiment', 'difficulty', saved.difficulty, '', '']);
  rows.push(['experiment', 'updatedAt', saved.updatedAt, '', '']);
  for (const spec of meta.parameters) {
    const value = saved.params[spec.key];
    if (value === undefined) continue;
    rows.push(['parameter', spec.key, formatParamValue(spec, value), spec.unit ?? '', spec.label]);
  }
  try {
    const result = meta.compute(saved.params);
    rows.push(['summary', 'summary', result.summary, '', '']);
    for (const m of result.measurements) {
      rows.push(['measurement', m.label, m.value, m.unit ?? '', m.hint ?? '']);
    }
  } catch {
    rows.push(['error', 'compute', 'The engine could not compute results for these parameters.', '', '']);
  }
  const csv = rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  triggerDownload(`${safeFileStem(saved.name)}.csv`, csv, 'text/csv;charset=utf-8');
}

export function sameParams(a: ParameterValues, b: ParameterValues): boolean {
  return paramsEqual(a, b);
}

export function simulationCount(): number {
  return simulations.length;
}

export type { RegisteredSimulation };
