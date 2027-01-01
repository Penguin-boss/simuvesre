import type {
  AiMode,
  CopilotReply,
  Difficulty,
  ExperimentConfig,
  ParameterValues,
  SimulationResult,
} from '../simulations/types';
import type { RegisteredSimulation } from '../simulations/registry';
import { demoCopilot, generateDemoExperiment, type DemoCopilotExtras } from './demoAi';
import { buildAdaptiveChallenge } from './challenges';
import { detectMisconceptions } from './misconceptions';
import { loadLearnerProfile, profileFromContext, toLearnerContext, type LearnerContextPayload } from './learner';

export type { AiStatus } from './aiStatusClient';
export { fetchAiStatus } from './aiStatusClient';

export interface GenerateResult {
  mode: AiMode;
  config: ExperimentConfig;
  warning?: string;
}

export interface CopilotResult {
  mode: AiMode;
  reply: CopilotReply;
  warning?: string;
}

export interface CopilotHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface CopilotPredictionPayload {
  text: string;
  baselineParams?: ParameterValues;
}

export interface CopilotPayload {
  meta: RegisteredSimulation;
  params: ParameterValues;
  result: SimulationResult;
  question: string;
  action?: string;
  difficulty: Difficulty;
  history?: CopilotHistoryMessage[];
  learner?: LearnerContextPayload;
  prediction?: CopilotPredictionPayload;
}

interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Client safety ceiling for POST requests; the server's own deadline is shorter by default. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 135_000;

export class ApiError extends Error {
  code: string;
  status: number;
  retryAfterMs?: number;
  constructor(message: string, code = 'API_ERROR', status = 0, retryAfterMs?: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const OFFLINE_WARNING =
  'The API server could not be reached, so this result was produced entirely in your browser by the offline deterministic Demo Mode.';

function isOffline(error: unknown): boolean {
  return error instanceof ApiError && (error.code === 'NETWORK' || error.status === 503 && error.code === 'DEV_API_OFFLINE');
}

function requestSignal({ signal, timeoutMs }: RequestOptions): AbortSignal | undefined {
  if (timeoutMs === undefined) return signal;
  const deadline = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

function cancellationError(signal: AbortSignal | undefined): ApiError | undefined {
  if (!signal?.aborted) return;
  return signal.reason?.name === 'TimeoutError'
    ? new ApiError('The server took too long to respond. Please try again.', 'TIMEOUT')
    : new ApiError('Request cancelled.', 'CANCELLED');
}

async function startRequest(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set('Content-Type', 'application/json');
  let response: Response;
  try {
    signal?.throwIfAborted();
    response = await fetch(path, { ...init, headers, signal });
  } catch (error) {
    const cancelled = cancellationError(signal);
    if (cancelled) throw cancelled;
    // Fetch rejects with TypeError for transport failures before a response is available.
    if (error instanceof TypeError) throw new ApiError('Could not reach the SimuVerse API server.', 'NETWORK');
    throw error;
  }
  const cancelled = cancellationError(signal);
  if (cancelled) throw cancelled;
  return response;
}

function retryAfterMs(header: string | null): number | undefined {
  if (header === null) return undefined;
  const numeric = Number(header);
  const ms = Number.isFinite(numeric) ? numeric * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

async function readJson<T>(response: Response, signal?: AbortSignal): Promise<T> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    const cancelled = cancellationError(signal);
    if (cancelled) throw cancelled;
    if (response.ok) throw new ApiError('The server returned an unreadable response.', 'INVALID_RESPONSE', response.status);
  }
  const cancelled = cancellationError(signal);
  if (cancelled) throw cancelled;
  if (!response.ok) {
    const obj = (payload ?? {}) as { error?: string; code?: string };
    const retryAfter = retryAfterMs(response.headers.get('Retry-After'));
    let message = obj.error || `Request failed with HTTP ${response.status}.`;
    if (response.status === 429 && retryAfter !== undefined && retryAfter > 0 && !/try again in/i.test(message)) {
      message = `${message} Try again in ${Math.ceil(retryAfter / 1000)} s.`;
    }
    throw new ApiError(message, obj.code || 'HTTP_ERROR', response.status, retryAfter);
  }
  if (!payload || typeof payload !== 'object') {
    throw new ApiError('The server returned an unexpected response.', 'INVALID_RESPONSE', response.status);
  }
  return payload as T;
}

function isCopilotResult(value: unknown): value is CopilotResult {
  if (!value || typeof value !== 'object') return false;
  const { mode, reply, warning } = value as Partial<CopilotResult>;
  return (mode === 'live' || mode === 'demo') && !!reply && typeof reply.answer === 'string'
    && Array.isArray(reply.followUpQuestions) && reply.followUpQuestions.every((item) => typeof item === 'string')
    && (reply.uncertainty === undefined || typeof reply.uncertainty === 'string')
    && (warning === undefined || typeof warning === 'string');
}

async function readCopilotStream(response: Response, signal?: AbortSignal, onDelta?: (text: string) => void): Promise<CopilotResult> {
  const interrupted = () => new ApiError('The Copilot reply was interrupted before it finished. Please try again.', 'STREAM_INTERRUPTED');
  const reader = response.body?.getReader();
  if (!reader) throw interrupted();
  const decoder = new TextDecoder();
  let buffer = '';
  const cancelRead = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', cancelRead, { once: true });
  try {
    for (;;) {
      const cancelled = cancellationError(signal);
      if (cancelled) throw cancelled;
      const chunk = await reader.read();
      if (signal?.aborted) throw cancellationError(signal);
      if (chunk.done) throw interrupted();
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n');
        if (!data) continue;
        const event = JSON.parse(data) as { type?: string; text?: string; error?: string; code?: string; result?: unknown } | null;
        if (event?.type === 'delta' && typeof event.text === 'string') onDelta?.(event.text);
        else if (event?.type === 'done' && isCopilotResult(event.result) && event.result.mode === 'live') return event.result;
        else if (event?.type === 'error' && typeof event.error === 'string') {
          throw new ApiError(event.error, typeof event.code === 'string' ? event.code : 'STREAM_ERROR');
        } else throw interrupted();
        if (signal?.aborted) throw cancellationError(signal);
      }
    }
  } catch (error) {
    throw cancellationError(signal) ?? (error instanceof ApiError ? error : interrupted());
  } finally {
    signal?.removeEventListener('abort', cancelRead);
    cancelRead();
    reader.releaseLock();
  }
}

// POST requests use the server's configured deadline, plus a client-side
// safety ceiling so a stalled server can never leave a request hanging.
export async function generateExperiment(payload: {
  prompt: string;
  subject?: string;
  difficulty?: Difficulty;
}, options: RequestOptions = {}): Promise<GenerateResult> {
  const signal = requestSignal({ signal: options.signal, timeoutMs: options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS });
  try {
    const response = await startRequest('/api/generate', { method: 'POST', body: JSON.stringify(payload) }, signal);
    return await readJson<GenerateResult>(response, signal);
  } catch (error) {
    if (isOffline(error)) {
      return { mode: 'demo', config: generateDemoExperiment(payload), warning: OFFLINE_WARNING };
    }
    throw error;
  }
}

export async function requestCopilot(
  payload: CopilotPayload,
  options: RequestOptions & { onDelta?: (text: string) => void } = {},
): Promise<CopilotResult> {
  const { meta, params, result, question, action, difficulty, history, learner, prediction } = payload;
  const signal = requestSignal({ signal: options.signal, timeoutMs: options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS });
  try {
    const response = await startRequest('/api/copilot', {
      method: 'POST',
      headers: { Accept: 'text/event-stream' },
      body: JSON.stringify({ simulationId: meta.id, params, question, action, difficulty, history, learner, prediction }),
    }, signal);
    if (response.ok && /^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
      return readCopilotStream(response, signal, options.onDelta);
    }
    const json = await readJson<unknown>(response, signal);
    if (!isCopilotResult(json)) throw new ApiError('The server returned an unexpected Copilot reply.', 'INVALID_RESPONSE', response.status);
    return json;
  } catch (error) {
    if (isOffline(error)) {
      // Offline Demo Mode mirrors the server's deterministic extras locally.
      const profile = profileFromContext(meta, learner);
      const extras: DemoCopilotExtras = {
        learner,
        challenge: action === 'challenge' ? buildAdaptiveChallenge({ meta, params, result, difficulty, profile }) : undefined,
        misconception: prediction
          ? detectMisconceptions(meta, {
              prediction: prediction.text,
              baselineParams: prediction.baselineParams ?? meta.defaultParams,
              currentParams: params,
              currentResult: result,
            })
          : undefined,
      };
      return { mode: 'demo', reply: demoCopilot(meta, params, result, difficulty, action, question, extras), warning: OFFLINE_WARNING };
    }
    throw error;
  }
}

/**
 * Builds the learner + prediction context for a Copilot request from the
 * local learner profile. Reads localStorage at call time so the latest locked
 * prediction and evaluation are included.
 */
export function buildCopilotLearnerContext(meta: RegisteredSimulation): {
  learner?: LearnerContextPayload;
  prediction?: CopilotPredictionPayload;
} {
  const profile = loadLearnerProfile();
  const learner = toLearnerContext(profile, meta.id);
  const hasEvidence = learner.attempts > 0 || learner.activeMisconceptions.length > 0 || Boolean(learner.lastPrediction);
  const last = profile.lastPredictions[meta.id];
  const prediction = last && last.baselineParams
    ? { text: last.text.slice(0, 600), baselineParams: last.baselineParams }
    : last
      ? { text: last.text.slice(0, 600) }
      : undefined;
  return { learner: hasEvidence ? learner : undefined, prediction: prediction && Object.keys(prediction.baselineParams ?? {}).length > 0 ? prediction : undefined };
}

