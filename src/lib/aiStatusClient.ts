import type { AiMode } from '../simulations/types';

export interface AiStatus {
  mode: AiMode;
  configured: boolean;
  reachable: boolean;
  model: string | null;
  imageAnalysis: boolean;
  timeoutMs?: number;
  historyLimit?: number;
  simulationCount?: number;
  reason?: string;
}

/**
 * Lightweight status probe kept separate from the AI client so the shell and
 * mode badge never pull the offline Copilot/planner engines into the initial chunk.
 */
export async function fetchAiStatus(): Promise<AiStatus> {
  try {
    const timeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(6000)
      : undefined;
    const response = await fetch('/api/status', { method: 'GET', signal: timeout });
    if (!response.ok) throw new Error(`Status HTTP ${response.status}`);
    const status = await response.json();
    if (!status || typeof status !== 'object') throw new Error('Unexpected status response');
    return { ...(status as AiStatus), reachable: true };
  } catch (error) {
    const timedOut = error && typeof error === 'object' && 'name' in error && (error as { name?: string }).name === 'TimeoutError';
    return {
      mode: 'demo',
      configured: false,
      reachable: false,
      model: null,
      imageAnalysis: false,
      reason: timedOut
        ? 'The API server did not respond in time.'
        : 'The API server is not reachable, so SimuVerse AI is running in in-browser offline Demo Mode.',
    };
  }
}
