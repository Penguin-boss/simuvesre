import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCopilotLearnerContext, requestCopilot } from '../src/lib/api';
import { simulations } from '../src/simulations/registry';
import type { SimulationResult } from '../src/simulations/types';
import { emptyLearnerProfile, profileFromContext } from '../src/lib/learner';

const pendulum = simulations[0];
const result = pendulum.compute(pendulum.defaultParams);
const reply = { mode: 'live', reply: { answer: 'Grounded answer', followUpQuestions: ['Next?'] } };
const payload = {
  meta: pendulum,
  params: { ...pendulum.defaultParams },
  result: result as SimulationResult,
  question: 'Give me a challenge.',
  action: 'challenge',
  difficulty: 'advanced' as const,
};
const mockFetch = (impl: typeof fetch) => vi.stubGlobal('fetch', vi.fn(impl));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Copilot learner and prediction context transport', () => {
  it('sends learner and prediction context in the request body', async () => {
    let body: Record<string, unknown> = {};
    mockFetch(async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json(reply);
    });
    const learner = {
      level: 'developing' as const,
      accuracy: 0.5,
      attempts: 2,
      activeMisconceptions: ['A heavier bob swings with a longer period.'],
      recommendation: 'simplify' as const,
      lastPrediction: { text: 'A heavier bob swings slower', baselineParams: { mass: 1 } },
    };
    const prediction = { text: 'A heavier bob swings slower', baselineParams: { mass: 1 } };
    await expect(requestCopilot({ ...payload, learner, prediction })).resolves.toEqual(reply);
    expect(body).toMatchObject({
      simulationId: 'simple_pendulum',
      action: 'challenge',
      difficulty: 'advanced',
      learner,
      prediction,
    });
    expect(body.history).toBeUndefined();
  });

  it('mirrors the server extras in the offline fallback (challenge, learner note, misconception)', async () => {
    mockFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    const challenge = await requestCopilot(payload);
    expect(challenge.mode).toBe('demo');
    expect(challenge.reply.answer).toContain('Adaptive challenge');
    expect(challenge.reply.answer).toContain('Move the pendulum to the Moon');
    expect(challenge.warning).toMatch(/offline deterministic Demo Mode/);

    const learner = {
      level: 'novice' as const,
      accuracy: 0,
      attempts: 1,
      activeMisconceptions: ['A heavier bob swings with a longer period.'],
      recommendation: 'simplify' as const,
    };
    const personalised = await requestCopilot({
      ...payload,
      // Force a real parameter change so the prediction can be compared with the engine.
      params: { ...pendulum.defaultParams, mass: 3 },
      action: 'misconceptions',
      learner,
      prediction: { text: 'A heavier bob swings slower, so the period will increase.', baselineParams: {} },
    });
    expect(personalised.mode).toBe('demo');
    expect(personalised.reply.answer).toContain('Your last prediction check');
    expect(personalised.reply.answer).toContain('A heavier bob swings with a longer period.');
  });

  it('builds learner context lazily from the local profile (empty without storage)', () => {
    expect(buildCopilotLearnerContext(pendulum)).toEqual({ learner: undefined, prediction: undefined });
    const empty = emptyLearnerProfile();
    expect(profileFromContext(pendulum, undefined)).toEqual(empty);
  });
});
