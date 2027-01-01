import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { readConfig } from '../server/config';
import { getSimulation } from '../src/simulations/registry';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); })));
});

const env = {
  OPENAI_API_KEY: 'test-key',
  OPENAI_MODEL: 'deepseek/deepseek-v4.1-flash-1214-free',
  OPENAI_BASE_URL: 'https://api.tokenrouter.com/v1',
};

async function start(overrides: Record<string, string> = {}, fetcher?: typeof fetch, live = true) {
  const server = createServer(
    createApp(
      readConfig({ ...(live ? env : {}), NODE_ENV: 'test', LOG_LEVEL: 'silent', RATE_LIMIT_ENABLED: 'false', ...overrides }),
      fetcher,
    ),
  );
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return `http://127.0.0.1:${port}`;
}

const post = (url: string, body: unknown, headers?: Record<string, string>) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const complete = (content: string, status = 200) =>
  status === 200
    ? Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
    : new Response(content, { status });
const lastUserMessage = (init?: RequestInit): string => {
  const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
  return body.messages[body.messages.length - 1]?.content ?? '';
};

const validPendulumDraft = JSON.stringify({
  status: 'supported',
  simulationId: 'simple_pendulum',
  title: 'Pendulum comparison',
  parameters: { gravity: 1.62 },
});

describe('planner: comparison detection and structured-output recovery', () => {
  it('passes deterministic pre-analysis to the model and auto-attaches a validated comparison', async () => {
    let seenUser = '';
    const base = await start({ AI_STREAM: 'false' }, async (_url, init) => {
      seenUser = lastUserMessage(init);
      return complete(validPendulumDraft);
    });
    const res = await post(`${base}/api/generate`, { prompt: 'Compare a pendulum on Earth and the Moon.' });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.mode).toBe('live');
    expect(payload.config.status).toBe('supported');
    expect(payload.config.parameters.gravity).toBe(1.62);

    expect(seenUser).toContain('DETERMINISTIC PRE-ANALYSIS');
    expect(seenUser).toContain('Comparison request detected: yes');
    expect(seenUser).toContain('simple_pendulum=6');

    const plan = payload.config.comparison;
    expect(plan).toBeDefined();
    // Side A is aligned to the laboratory's own validated parameters; side B is the Moon/Earth counterpart.
    expect(plan.a.gravity).toBe(1.62);
    expect(plan.b.gravity).toBe(9.81);
    expect(plan.aLabel).toBe('Moon');
    expect(plan.bLabel).toBe('Earth');
    expect(plan.detectedFrom).toBe('deterministic');
    expect(payload.config.caveats.join(' ')).toMatch(/Compare/i);
    const meta = getSimulation('simple_pendulum')!;
    expect(() => meta.compute(plan.a)).not.toThrow();
    expect(() => meta.compute(plan.b)).not.toThrow();
  });

  it('merges a model comparison with deterministic detection and validates each side independently', async () => {
    const draft = JSON.stringify({
      status: 'supported',
      simulationId: 'simple_pendulum',
      title: 'Gravity comparison',
      parameters: { length: 2 },
      comparison: {
        aParameters: { gravity: 9.81 },
        bParameters: { gravity: 1.62, length: 999 },
        aLabel: 'Earth',
        bLabel: 'Moon',
      },
    });
    const base = await start({ AI_STREAM: 'false' }, async () => complete(draft));
    const res = await post(`${base}/api/generate`, { prompt: 'Compare a pendulum with gravity 9.81 m/s² and 1.62 m/s².' });
    const payload = await res.json();
    expect(payload.config.status).toBe('supported');
    const plan = payload.config.comparison;
    expect(plan).toBeDefined();
    expect(plan.detectedFrom).toBe('merged');
    expect(plan.a).toMatchObject({ gravity: 9.81, length: 2 });
    expect(plan.b).toMatchObject({ gravity: 1.62, length: 2 }); // invalid B length 999 repaired, A unaffected
    expect(plan.caveats?.join(' ')).toMatch(/Side B/);
    expect(plan.caveats?.join(' ')).toMatch(/Length/);
    expect(plan.caveats?.join(' ')).not.toMatch(/Side A/);
    expect(payload.config.caveats.join(' ')).toMatch(/Earth \(A\) vs Moon \(B\)/);
  });

  it('removes model-written results from planner prose, including a swapped side label', async () => {
    const base = await start({ AI_STREAM: 'false' }, async () => complete(JSON.stringify({
      status: 'supported', simulationId: 'simple_pendulum', title: 'Pendulum with 99 second period',
      parameters: { length: 2, initialAngle: 75 },
      description: 'Compare the pendulums. The amplitude correction is 6.5%.',
      learningObjectives: ['Observe the readouts.', 'Explain why the amplitude correction is 6.5%.'],
      predictionQuestion: 'Why is the measured period 99 s?', caveats: ['Energy retained is 777 percent.'],
      notes: ['The measured period is 123.'],
      comparison: { aParameters: { length: 2 }, bParameters: { length: 4 }, aLabel: 'Length = 4 m', bLabel: 'Length = 4 m', rationale: 'The measured period is 99 s.' },
    })));
    const res = await post(`${base}/api/generate`, { prompt: 'Compare pendulums with lengths 2 m and 4 m released from 75 degrees.' });
    const { config, mode } = await res.json();
    expect(mode).toBe('live');
    expect(config.status).toBe('supported');
    expect(config.comparison.a).toEqual(config.parameters);
    expect(config.comparison.a.length).toBe(2);
    expect(config.comparison.b.length).toBe(4);
    expect(config.comparison.aLabel).not.toBe('Length = 4 m');
    expect(config.comparison.bLabel).toBe('Length = 4 m');
    expect(JSON.stringify(config)).not.toMatch(/99 s|6\.5%|777 percent|is 123/);
    expect(config.learningObjectives).toEqual(['Observe the readouts.']);
    expect(config.description).toContain('Compare the pendulums.');
    expect(config.notes.join(' ')).toMatch(/Scientific guard/);
  });

  it('repairs one malformed model reply and retries with a correction request', async () => {
    let calls = 0;
    let secondUser = '';
    const base = await start({ AI_STREAM: 'false' }, async (_url, init) => {
      calls++;
      if (calls === 1) return complete('Here is the experiment you asked for — sorry, no JSON today.');
      secondUser = lastUserMessage(init);
      return complete('{"simulation_id":"simple_pendulum","params":{"length":"2.5 m"},"status":"ok"}');
    });
    const res = await post(`${base}/api/generate`, { prompt: 'A pendulum of length 2.5 m.' });
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
    expect(secondUser).toContain('CORRECTION REQUEST');
    expect(secondUser).toContain('could not be validated');
    const payload = await res.json();
    expect(payload.config.status).toBe('supported');
    expect(payload.config.simulationId).toBe('simple_pendulum');
    expect(payload.config.parameters.length).toBe(2.5);
    expect(payload.config.notes?.join(' ')).toMatch(/Model output normalised/);
  });

  it('returns AI_INVALID_OUTPUT after exhausting the single recovery attempt', async () => {
    let calls = 0;
    const base = await start({ AI_STREAM: 'false' }, async () => {
      calls++;
      return complete('{"status":"supported","simulationId":"not-a-real-lab","parameters":"nonsense"');
    });
    const res = await post(`${base}/api/generate`, { prompt: 'A pendulum experiment.' });
    expect(res.status).toBe(502);
    expect(calls).toBe(2);
    expect(await res.json()).toMatchObject({ code: 'AI_INVALID_OUTPUT' });
  });

  it('rejects a model-proposed lab when the prompt is out of scope', async () => {
    const draft = JSON.stringify({ status: 'supported', simulationId: 'orbital_mechanics', title: 'Projectile', parameters: { initialVelocity: 7 } });
    const base = await start({ AI_STREAM: 'false' }, async () => complete(draft));
    const res = await post(`${base}/api/generate`, { prompt: 'Simulate projectile motion with air resistance.' });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.config.status).toBe('unsupported');
    expect(payload.config.simulationId).toBeNull();
    expect(payload.config.parameters).toEqual({});
    expect(payload.config.description).toMatch(/Projectile motion/i);
    expect(payload.config.suggestions.map((s: { simulationId: string }) => s.simulationId)).toContain('orbital_mechanics');
    expect(payload.config.suggestions.map((s: { simulationId: string }) => s.simulationId)).toContain('simple_pendulum');
    for (const suggestion of payload.config.suggestions) expect(getSimulation(suggestion.simulationId)).toBeDefined();
  });

  it('passes a model clarification request through with validated candidate labs', async () => {
    const draft = JSON.stringify({
      status: 'needs_clarification',
      title: 'Which laboratory?',
      description: 'Pendulum or waves?',
      clarificationQuestions: ['Did you mean wave interference or a pendulum?'],
      suggestions: [{ simulationId: 'wave_interference' }, { simulationId: 'simple_pendulum' }, { simulationId: 'ghost' }],
    });
    const base = await start({ AI_STREAM: 'false' }, async () => complete(draft));
    const res = await post(`${base}/api/generate`, { prompt: 'Show me interesting physics.' });
    const payload = await res.json();
    expect(payload.config.status).toBe('needs_clarification');
    expect(payload.config.simulationId).toBeNull();
    expect(payload.config.clarification.questions).toEqual(['Did you mean wave interference or a pendulum?']);
    expect(payload.config.clarification.options.map((o: { simulationId: string }) => o.simulationId)).toEqual(['wave_interference', 'simple_pendulum']);
  });

  it('serves comparison plans and clarifications in Demo Mode without any API key', async () => {
    const base = await start({}, undefined, false);
    const compare = await (await post(`${base}/api/generate`, { prompt: 'Compare pendulums with lengths 1 m and 4 m.' })).json();
    expect(compare.mode).toBe('demo');
    expect(compare.config.comparison).toMatchObject({ aLabel: 'L = 1 m', bLabel: 'L = 4 m' });
    expect(compare.config.comparison.a.length).toBe(1);
    expect(compare.config.comparison.b.length).toBe(4);

    const ambiguous = await (await post(`${base}/api/generate`, { prompt: 'Simulate a pendulum and also show wave interference.' })).json();
    expect(ambiguous.config.status).toBe('needs_clarification');
    expect(ambiguous.config.clarification.options.map((o: { simulationId: string }) => o.simulationId)).toEqual(expect.arrayContaining(['wave_interference', 'simple_pendulum']));
  });
});

describe('Copilot: grounding audit, challenge action and learner context', () => {
  const question = { simulationId: 'simple_pendulum', question: 'What is the measured period?' };

  it('gives the model deterministic deltas and removes invented measurements from the JSON reply', async () => {
    let seenUser = '';
    const base = await start({ AI_STREAM: 'false' }, async (_url, init) => {
      seenUser = lastUserMessage(init);
      return complete('The measured period is 9.99 s at these settings.\n<<<SIMUVERSE_META>>>\n{"uncertainty":"The run retained 999% of energy.","followUpQuestions":["Why is the measured period 9.99 s?","How does mass affect the swing?"]}');
    });
    const res = await post(`${base}/api/copilot`, { ...question, params: { gravity: 1.62 } });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.mode).toBe('live');
    expect(JSON.stringify(payload)).not.toMatch(/9\.99|999/);
    const meta = getSimulation('simple_pendulum')!;
    expect(payload.reply.answer).toContain(meta.compute({ ...meta.defaultParams, gravity: 1.62 }).measurements[0].value);
    expect(payload.reply.uncertainty).toMatch(/could not be verified/);
    expect(payload.reply.followUpQuestions).toEqual(['How does mass affect the swing?']);

    expect(seenUser).toContain('computedMeasurements');
    expect(seenUser).toContain('baselineAnalysis');
    expect(seenUser).toContain('verifiedNumberLedger');
    expect(seenUser).toContain('"direction":"increase"');
  });

  it('never emits an unchecked period in an SSE delta, even when split across provider chunks', async () => {
    const frame = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`;
    const base = await start({ AI_STREAM: 'true' }, async () => new Response(
      frame('The measured period is 9.') + frame('99 s. The model is idealised.') + 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } },
    ));
    const res = await post(`${base}/api/copilot`, question, { Accept: 'text/event-stream' });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const raw = await res.text();
    expect(raw).not.toContain('9.99');
    expect(raw).not.toContain('period is 9.');
    const events = raw.trim().split('\n\n').map((line) => JSON.parse(line.slice(6)));
    expect(events[0]).toMatchObject({ type: 'delta', text: expect.stringContaining('The model is idealised.') });
    expect(events.at(-1)).toMatchObject({ type: 'done', result: { mode: 'live', reply: { answer: events[0].text } } });
  });

  it.each([true, false])('reports the configured undamped correction separately from the displayed period (live=%s)', async (live) => {
    let seenUser = '';
    const base = await start({ AI_STREAM: 'false' }, async (_url, init) => {
      seenUser = lastUserMessage(init);
      return complete('The amplitude correction for this run is 6.5%. The small-angle approximation is an approximation.');
    }, live);
    const meta = getSimulation('simple_pendulum')!;
    const params = { ...meta.defaultParams, initialAngle: 75, damping: 0.2 };
    const result = meta.compute(params);
    const reply = await (await post(`${base}/api/copilot`, { ...question, params, question: 'What is the actual amplitude correction at this release angle?' })).json();
    const correction = result.measurements.find((m) => m.label === 'Amplitude correction')!.value;
    expect(reply.mode).toBe(live ? 'live' : 'demo');
    expect(reply.reply.answer).toContain(`${correction}%`);
    expect(reply.reply.answer).toContain('exact **undamped** nonlinear model');
    expect(reply.reply.answer).toContain('small-angle approximation');
    expect(reply.reply.answer).toContain(`“Measured period” readout is ${result.measurements[0].value} s`);
    expect(reply.reply.answer).not.toContain('6.5%');
    if (live) expect(seenUser).toContain('undamped amplitude correction');
  });

  it('does not present a theoretical period as measured when no crossings were measured', async () => {
    const meta = getSimulation('simple_pendulum')!;
    const params = { ...meta.defaultParams, length: 5, gravity: 0.5, damping: 0.8 };
    const result = meta.compute(params);
    const theoretical = result.measurements.find((m) => m.label === 'Undamped nonlinear period')!.value;
    expect(result.measurements[0].unit).toBeUndefined();
    const base = await start({ AI_STREAM: 'false' }, async () => complete(`The measured period is ${theoretical} s. The amplitude correction is due to damping.`));
    const { reply } = await (await post(`${base}/api/copilot`, { ...question, params, question: 'What is the exact period and amplitude correction?' })).json();
    expect(reply.answer).not.toContain(`measured period is ${theoretical}`);
    expect(reply.answer).not.toContain('amplitude correction is due to damping');
    expect(reply.answer).toContain('no measured period');
    expect(reply.answer).toContain(`gives ${theoretical} s`);
  });

  it('accepts figures copied from computed measurements and passes learner context into the prompt', async () => {
    let seenUser = '';
    const base = await start({ AI_STREAM: 'false' }, async (_url, init) => {
      seenUser = lastUserMessage(init);
      return complete('The measured period is 2.849 s on Earth.');
    });
    const learner = {
      level: 'developing',
      accuracy: 0.5,
      attempts: 2,
      activeMisconceptions: ['A heavier bob swings with a longer period.'],
      recommendation: 'simplify',
      lastPrediction: { text: 'A heavier bob swings slower', baselineParams: { mass: 1 } },
    };
    const res = await post(`${base}/api/copilot`, { ...question, params: { mass: 3 }, learner });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.reply.answer).toBe('The measured period is 2.849 s on Earth.');
    expect(payload.reply.uncertainty).toBeUndefined();
    expect(seenUser).toContain('"learnerContext"');
    expect(seenUser).toContain('"activeMisconceptions":["A heavier bob swings with a longer period."]');
    expect(seenUser).toContain('baselineAnalysis');
  });

  it('evaluates a supplied prediction deterministically and gives the report to the model', async () => {
    let seenUser = '';
    const base = await start({ AI_STREAM: 'false' }, async (_url, init) => {
      seenUser = lastUserMessage(init);
      return complete('Your prediction disagreed with the verified period.');
    });
    const res = await post(`${base}/api/copilot`, {
      simulationId: 'simple_pendulum',
      params: { mass: 3 },
      action: 'misconceptions',
      prediction: { text: 'A heavier bob swings slower, so the period will increase.', baselineParams: {} },
    });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(seenUser).toContain('"predictionEvaluation"');
    expect(seenUser).toContain('"verdict":"contradicted"');
    expect(seenUser).toContain('A heavier bob swings with a longer period.');
    expect(seenUser).toContain('"observedDirection":"unchanged"');
    expect(payload.reply.answer).toContain('disagreed');
  });

  it('injects the deterministic adaptive challenge for the challenge action', async () => {
    let seenUser = '';
    const base = await start({ AI_STREAM: 'false' }, async (_url, init) => {
      seenUser = lastUserMessage(init);
      return complete('Try the challenge below.');
    });
    const res = await post(`${base}/api/copilot`, { simulationId: 'simple_pendulum', action: 'challenge', difficulty: 'advanced' });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.reply.answer).toBe('Try the challenge below.');
    expect(seenUser).toContain('"adaptiveChallenge"');
    expect(seenUser).toContain('simple_pendulum:transfer:moon-gravity');
    expect(seenUser).toContain('deterministicChecks');
    expect(seenUser).toContain('do not invent');
  });

  it('rejects invalid learner, prediction and baseline payloads strictly', async () => {
    const base = await start({ AI_STREAM: 'false' }, async () => complete('ok'));
    const badLearner = await post(`${base}/api/copilot`, {
      ...question,
      learner: { level: 'guru', accuracy: 2, attempts: -1, activeMisconceptions: [], recommendation: 'maintain', injected: 'x' },
    });
    expect(badLearner.status).toBe(400);
    expect(await badLearner.json()).toMatchObject({ code: 'INVALID_REQUEST' });

    const badPrediction = await post(`${base}/api/copilot`, {
      ...question,
      prediction: { text: 'x', baselineParams: {} },
    });
    expect(badPrediction.status).toBe(400);

    const badBaseline = await post(`${base}/api/copilot`, {
      ...question,
      prediction: { text: 'The period will increase.', baselineParams: { gravity: 999 } },
    });
    expect(badBaseline.status).toBe(400);
    expect(await badBaseline.json()).toMatchObject({ code: 'INVALID_PARAMETERS' });
  });

  it('serves deterministic challenges and personalised misconception feedback in Demo Mode', async () => {
    const base = await start({}, undefined, false);
    const challenge = await (await post(`${base}/api/copilot`, { simulationId: 'simple_pendulum', action: 'challenge', difficulty: 'advanced' })).json();
    expect(challenge.mode).toBe('demo');
    expect(challenge.reply.answer).toContain('Adaptive challenge');
    expect(challenge.reply.answer).toContain('Move the pendulum to the Moon');
    expect(challenge.reply.answer).toContain('Success criteria');
    expect(challenge.reply.uncertainty).toMatch(/deterministic/i);

    const personalised = await (await post(`${base}/api/copilot`, {
      simulationId: 'simple_pendulum',
      params: { mass: 3 },
      action: 'misconceptions',
      prediction: { text: 'A heavier bob swings slower, so the period will increase.', baselineParams: {} },
    })).json();
    expect(personalised.mode).toBe('demo');
    expect(personalised.reply.answer).toContain('Your last prediction check');
    expect(personalised.reply.answer).toContain('A heavier bob swings with a longer period.');
    expect(personalised.reply.answer).toContain('Bob mass');

    const targeted = await (await post(`${base}/api/copilot`, {
      simulationId: 'simple_pendulum',
      params: { mass: 3 },
      action: 'challenge',
      learner: { level: 'novice', accuracy: 0, attempts: 1, activeMisconceptions: ['A heavier bob swings with a longer period.'], recommendation: 'simplify' },
    })).json();
    expect(targeted.reply.answer).toContain('Does a heavier bob swing slower?');
    expect(targeted.reply.answer).toContain('Targets a misconception from your prediction history');

    const explain = await (await post(`${base}/api/copilot`, {
      ...question,
      params: { mass: 3 },
      learner: { level: 'developing', accuracy: 0.5, attempts: 2, activeMisconceptions: ['A heavier bob swings with a longer period.'], recommendation: 'simplify' },
    })).json();
    expect(explain.reply.answer).toContain('Personalised note');
    expect(explain.reply.answer).toContain('A heavier bob swings with a longer period.');
  });
});
