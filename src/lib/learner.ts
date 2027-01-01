import type { ParameterValues } from '../simulations/types';
import type { RegisteredSimulation } from '../simulations/registry';
import type { MisconceptionReport } from './misconceptions';

/**
 * A compact, local-only learner model. It stores prediction outcomes and
 * detected misconceptions per simulation so that Copilot answers and adaptive
 * challenges can respond to what this student has actually demonstrated.
 */

export type LearnerLevel = 'novice' | 'developing' | 'proficient';

export interface LearnerRecord {
  simulationId: string;
  at: string;
  verdict: 'consistent' | 'contradicted' | 'inconclusive';
  signature: string;
  misconceptionId?: string;
}

export interface LearnerMisconception {
  id: string;
  simulationId: string;
  myth: string;
  correction: string;
  count: number;
  lastSeen: string;
  resolved: boolean;
}

export interface LearnerChallengeRecord {
  id: string;
  simulationId: string;
  startedAt: string;
  completedAt?: string;
}

export interface LearnerProfile {
  version: 1;
  records: LearnerRecord[];
  misconceptions: LearnerMisconception[];
  lastPredictions: Record<string, { text: string; baselineParams: ParameterValues; at: string }>;
  challenges: LearnerChallengeRecord[];
}

export interface ActiveMisconception {
  id: string;
  myth: string;
  correction: string;
  count: number;
}

export interface UnderstandingSummary {
  level: LearnerLevel;
  /** consistent / (consistent + contradicted), or null with no evidence yet. */
  accuracy: number | null;
  attempts: number;
  activeMisconceptions: ActiveMisconception[];
  lastPrediction?: { text: string; baselineParams: ParameterValues; at: string };
  recommendation: 'simplify' | 'maintain' | 'stretch';
}

/** Compact payload sent to the Copilot (validated on the server). */
export interface LearnerContextPayload {
  level: LearnerLevel;
  accuracy: number | null;
  attempts: number;
  activeMisconceptions: string[];
  recommendation: 'simplify' | 'maintain' | 'stretch';
  lastPrediction?: { text: string; baselineParams: ParameterValues };
}

const STORAGE_KEY = 'simuverse:learner:v1';

export function emptyLearnerProfile(): LearnerProfile {
  return { version: 1, records: [], misconceptions: [], lastPredictions: {}, challenges: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanParams(raw: unknown): ParameterValues {
  const out: ParameterValues = {};
  if (!isRecord(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (key.length > 64) continue;
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'string') out[key] = value.slice(0, 200);
  }
  return out;
}

/** Validates an untrusted (localStorage or client-sent) learner profile. */
export function normaliseLearnerProfile(raw: unknown): LearnerProfile {
  const empty = emptyLearnerProfile();
  if (!isRecord(raw)) return empty;
  const records: LearnerRecord[] = [];
  if (Array.isArray(raw.records)) {
    for (const item of raw.records.slice(-100)) {
      if (!isRecord(item) || typeof item.simulationId !== 'string' || typeof item.signature !== 'string') continue;
      if (item.verdict !== 'consistent' && item.verdict !== 'contradicted' && item.verdict !== 'inconclusive') continue;
      records.push({
        simulationId: item.simulationId.slice(0, 64),
        at: typeof item.at === 'string' ? item.at.slice(0, 40) : new Date(0).toISOString(),
        verdict: item.verdict,
        signature: item.signature.slice(0, 200),
        misconceptionId: typeof item.misconceptionId === 'string' ? item.misconceptionId.slice(0, 80) : undefined,
      });
    }
  }
  const misconceptions: LearnerMisconception[] = [];
  if (Array.isArray(raw.misconceptions)) {
    for (const item of raw.misconceptions.slice(-40)) {
      if (!isRecord(item) || typeof item.id !== 'string' || typeof item.simulationId !== 'string') continue;
      misconceptions.push({
        id: item.id.slice(0, 80),
        simulationId: item.simulationId.slice(0, 64),
        myth: typeof item.myth === 'string' ? item.myth.slice(0, 300) : '',
        correction: typeof item.correction === 'string' ? item.correction.slice(0, 400) : '',
        count: typeof item.count === 'number' && Number.isFinite(item.count) ? Math.max(1, Math.min(99, Math.round(item.count))) : 1,
        lastSeen: typeof item.lastSeen === 'string' ? item.lastSeen.slice(0, 40) : new Date(0).toISOString(),
        resolved: item.resolved === true,
      });
    }
  }
  const lastPredictions: LearnerProfile['lastPredictions'] = {};
  if (isRecord(raw.lastPredictions)) {
    for (const [simId, entry] of Object.entries(raw.lastPredictions).slice(0, 12)) {
      if (!isRecord(entry) || typeof entry.text !== 'string' || simId.length > 64) continue;
      lastPredictions[simId] = {
        text: entry.text.slice(0, 1200),
        baselineParams: cleanParams(entry.baselineParams),
        at: typeof entry.at === 'string' ? entry.at.slice(0, 40) : new Date(0).toISOString(),
      };
    }
  }
  const challenges: LearnerChallengeRecord[] = [];
  if (Array.isArray(raw.challenges)) {
    for (const item of raw.challenges.slice(-20)) {
      if (!isRecord(item) || typeof item.id !== 'string' || typeof item.simulationId !== 'string') continue;
      challenges.push({
        id: item.id.slice(0, 80),
        simulationId: item.simulationId.slice(0, 64),
        startedAt: typeof item.startedAt === 'string' ? item.startedAt.slice(0, 40) : new Date(0).toISOString(),
        completedAt: typeof item.completedAt === 'string' ? item.completedAt.slice(0, 40) : undefined,
      });
    }
  }
  return { version: 1, records, misconceptions, lastPredictions, challenges };
}

/** Remembers the latest locked prediction for a simulation so Copilot can discuss it. */
export function recordPrediction(profile: LearnerProfile, simulationId: string, text: string, baselineParams: ParameterValues): LearnerProfile {
  const clean = text.trim().slice(0, 1200);
  if (!clean) return profile;
  return {
    ...profile,
    lastPredictions: {
      ...profile.lastPredictions,
      [simulationId]: { text: clean, baselineParams: { ...baselineParams }, at: new Date().toISOString() },
    },
  };
}

/** Folds a deterministic prediction evaluation into the learner profile. */
export function recordEvaluation(profile: LearnerProfile, simulationId: string, report: MisconceptionReport): LearnerProfile {
  const at = new Date().toISOString();
  const record: LearnerRecord = {
    simulationId,
    at,
    verdict: report.verdict,
    signature: report.signature,
    misconceptionId: report.hits[0]?.id,
  };
  const records = [...profile.records, record].slice(-100);

  let misconceptions = [...profile.misconceptions];
  const hit = report.hits[0];
  if (report.verdict === 'contradicted' && hit) {
    const existing = misconceptions.find((item) => item.id === hit.id);
    if (existing) {
      misconceptions = misconceptions.map((item) =>
        item.id === hit.id ? { ...item, count: Math.min(99, item.count + 1), lastSeen: at, resolved: false, myth: hit.myth, correction: hit.correction } : item,
      );
    } else {
      misconceptions.push({ id: hit.id, simulationId, myth: hit.myth, correction: hit.correction, count: 1, lastSeen: at, resolved: false });
    }
    misconceptions = misconceptions.slice(-40);
  } else if (report.verdict === 'consistent') {
    misconceptions = misconceptions.map((item) => (item.simulationId === simulationId && !item.resolved ? { ...item, resolved: true, lastSeen: at } : item));
  }

  return { ...profile, records, misconceptions };
}

export function recordChallengeStarted(profile: LearnerProfile, id: string, simulationId: string): LearnerProfile {
  if (profile.challenges.some((item) => item.id === id)) return profile;
  return {
    ...profile,
    challenges: [...profile.challenges, { id, simulationId, startedAt: new Date().toISOString() }].slice(-20),
  };
}

export function recordChallengeCompleted(profile: LearnerProfile, id: string, simulationId: string): LearnerProfile {
  const at = new Date().toISOString();
  const existing = profile.challenges.find((item) => item.id === id);
  const challenges = existing
    ? profile.challenges.map((item) => (item.id === id ? { ...item, completedAt: item.completedAt ?? at } : item))
    : [...profile.challenges, { id, simulationId, startedAt: at, completedAt: at }].slice(-20);
  return { ...profile, challenges };
}

/** Summarises what the record says about this student for one simulation. */
export function assessUnderstanding(profile: LearnerProfile, simulationId: string): UnderstandingSummary {
  const records = profile.records.filter((record) => record.simulationId === simulationId);
  const scored = records.filter((record) => record.verdict === 'consistent' || record.verdict === 'contradicted');
  const consistent = scored.filter((record) => record.verdict === 'consistent').length;
  const attempts = scored.length;
  const accuracy = attempts > 0 ? consistent / attempts : null;

  let level: LearnerLevel;
  if (attempts === 0 || (accuracy !== null && accuracy < 0.4)) level = 'novice';
  else if (attempts < 2 || (accuracy !== null && accuracy < 0.75)) level = 'developing';
  else level = 'proficient';

  const activeMisconceptions = profile.misconceptions
    .filter((item) => item.simulationId === simulationId && !item.resolved)
    .sort((a, b) => b.count - a.count || (a.lastSeen < b.lastSeen ? 1 : -1))
    .map((item) => ({ id: item.id, myth: item.myth, correction: item.correction, count: item.count }));

  const recommendation: UnderstandingSummary['recommendation'] =
    activeMisconceptions.length > 0 || (accuracy !== null && accuracy < 0.4)
      ? 'simplify'
      : accuracy !== null && accuracy >= 0.75 && attempts >= 3
        ? 'stretch'
        : 'maintain';

  return {
    level,
    accuracy,
    attempts,
    activeMisconceptions,
    lastPrediction: profile.lastPredictions[simulationId],
    recommendation,
  };
}

/** Compact, bounded context for the Copilot request. */
export function toLearnerContext(profile: LearnerProfile, simulationId: string): LearnerContextPayload {
  const summary = assessUnderstanding(profile, simulationId);
  return {
    level: summary.level,
    accuracy: summary.accuracy,
    attempts: summary.attempts,
    activeMisconceptions: summary.activeMisconceptions.slice(0, 4).map((item) => item.myth),
    recommendation: summary.recommendation,
    lastPrediction: summary.lastPrediction
      ? { text: summary.lastPrediction.text.slice(0, 600), baselineParams: summary.lastPrediction.baselineParams }
      : undefined,
  };
}

/**
 * Reconstructs a minimal learner profile from the compact context a browser
 * sends to the Copilot. Misconceptions are matched back to the simulation's
 * catalogue so challenge selection can target them by id.
 */
export function profileFromContext(meta: RegisteredSimulation, context: LearnerContextPayload | undefined): LearnerProfile {
  const profile = emptyLearnerProfile();
  if (!context) return profile;

  const misconceptions: LearnerMisconception[] = [];
  for (const myth of context.activeMisconceptions.slice(0, 5)) {
    const index = meta.learning.misconceptions.findIndex((item) => item.myth === myth);
    if (index < 0) continue;
    misconceptions.push({
      id: `${meta.id}:${index}`,
      simulationId: meta.id,
      myth: meta.learning.misconceptions[index].myth,
      correction: meta.learning.misconceptions[index].truth,
      count: 1,
      lastSeen: new Date(0).toISOString(),
      resolved: false,
    });
  }

  const records: LearnerRecord[] = [];
  if (context.accuracy !== null && context.attempts > 0) {
    const consistent = Math.round(context.accuracy * context.attempts);
    for (let i = 0; i < context.attempts && i < 100; i++) {
      records.push({
        simulationId: meta.id,
        at: new Date(0).toISOString(),
        verdict: i < consistent ? 'consistent' : 'contradicted',
        signature: `context:${meta.id}:${i}`,
      });
    }
  }

  const lastPredictions: LearnerProfile['lastPredictions'] = {};
  if (context.lastPrediction) {
    lastPredictions[meta.id] = {
      text: context.lastPrediction.text,
      baselineParams: { ...(context.lastPrediction.baselineParams ?? {}) },
      at: new Date(0).toISOString(),
    };
  }

  return { ...profile, records, misconceptions, lastPredictions };
}

function hasStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function loadLearnerProfile(): LearnerProfile {
  if (!hasStorage()) return emptyLearnerProfile();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyLearnerProfile();
    return normaliseLearnerProfile(JSON.parse(raw));
  } catch {
    return emptyLearnerProfile();
  }
}

export function saveLearnerProfile(profile: LearnerProfile): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // A full or blocked localStorage leaves the in-memory profile intact.
  }
}

export function resetLearnerProfile(): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
