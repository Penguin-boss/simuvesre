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

const post = (url: string, body: unknown) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const complete = (content: string, status = 200) =>
  status === 200
    ? Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
    : new Response(content, { status });
const lastUserMessage = (init?: RequestInit): string => {
  const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
  return body.messages[body.messages.length - 1]?.content ?? '';
};

describe('Copilot live replies: qualitative scientific guard', () => {
  const gd = getSimulation('gradient_descent')!;

  it('gives the model the verified dynamics and repairs the reported overshoot/oscillation claim for η = 0.80', async () => {
    let seenUser = '';
    const base = await start({ AI_STREAM: 'false' }, async (_url, init) => {
      seenUser = lastUserMessage(init);
      return complete('At η = 0.80 the iterates overshoot the minimum and oscillate while shrinking.\nThe run converges in 7 iterations with final loss 0.2500.');
    });
    const res = await post(`${base}/api/copilot`, {
      simulationId: 'gradient_descent',
      params: { lossFunction: 'quadratic', learningRate: 0.8, initialX: -1, maxIterations: 30 },
      action: 'explain',
      question: 'Why does a learning rate of 0.8 overshoot and oscillate?',
    });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.mode).toBe('live');
    const answer: string = payload.reply.answer;
    expect(answer).not.toMatch(/iterates overshoot the minimum/i);
    expect(answer).toContain('Engine verification');
    expect(answer).toContain('no overshoot or oscillation');
    expect(answer).toContain('monotone convergence');
    expect(answer).toContain('The run converges in 7 iterations with final loss 0.2500.');
    expect(payload.reply.uncertainty).toMatch(/Qualitative claim check/);
    expect(payload.reply.uncertainty).toMatch(/contradicts the deterministic engine/i);

    // The model prompt must already contain the deterministic classification and forbidden claims.
    expect(seenUser).toContain('"verifiedDynamics"');
    expect(seenUser).toContain('"regime":"monotone-convergence"');
    expect(seenUser).toContain('"overshoots":false');
    expect(seenUser).toContain('"oscillates":false');
    expect(seenUser).toContain('"errorFactor":0.2');
    expect(seenUser).toContain('"verifiedBrief"');
    expect(seenUser).toContain('"impossibleClaims"');
    expect(seenUser).toContain('no overshoot and no oscillation');
  });

  it('leaves a grounded answer unchanged (no false positive)', async () => {
    const params = { ...gd.defaultParams, learningRate: 0.8 };
    const result = gd.compute(params);
    const grounded = `At η = 0.80 the error contracts by |1 − η| = 0.20 each step, so the iterates approach x = 1 monotonically with no overshoot or oscillation; the run converges in 7 iterations.`;
    const base = await start({ AI_STREAM: 'false' }, async () => complete(grounded));
    const res = await post(`${base}/api/copilot`, {
      simulationId: 'gradient_descent',
      params,
      action: 'explain',
      question: 'Does η = 0.8 oscillate?',
    });
    const payload = await res.json();
    expect(payload.reply.answer).toBe(grounded);
    expect(payload.reply.uncertainty).toBeUndefined();
    expect(result.measurements[0].value).toBe('Converged'); // sanity: engine agrees
  });

  it('rejects the claim that η = 2.00 diverges (it is an undamped oscillation)', async () => {
    const base = await start({ AI_STREAM: 'false' }, async () =>
      complete('At η = 2.00 the run diverges to infinity and the loss grows without bound.'),
    );
    const res = await post(`${base}/api/copilot`, {
      simulationId: 'gradient_descent',
      params: { ...gd.defaultParams, learningRate: 2 },
      action: 'explain',
      question: 'What happens at η = 2?',
    });
    const payload = await res.json();
    expect(payload.reply.answer).not.toMatch(/run diverges to infinity/i);
    expect(payload.reply.answer).toContain('undamped oscillation');
    expect(payload.reply.answer).toMatch(/neither convergence nor divergence/);
    expect(payload.reply.uncertainty).toMatch(/Qualitative claim check/);
  });

  it('corrects a double-well answer that claims the opposite basin behaviour', async () => {
    const base = await start({ AI_STREAM: 'false' }, async () =>
      complete('From x₀ = −1.6 with η = 0.70 the run never crosses the barrier and stays in the left basin; the loss decreases monotonically.'),
    );
    const res = await post(`${base}/api/copilot`, {
      simulationId: 'gradient_descent',
      params: { lossFunction: 'double_well', learningRate: 0.7, initialX: -1.6, maxIterations: 30 },
      action: 'explain',
      question: 'Which minimum does it reach?',
    });
    const payload = await res.json();
    // η = 0.7 from −1.6 does cross the barrier and settles near x = +1.
    const check = gd.compute({ ...gd.defaultParams, lossFunction: 'double_well', learningRate: 0.7, initialX: -1.6 });
    expect(check.measurements.find((m) => m.label === 'Final position x')!.value.startsWith('1')).toBe(true);
    expect(payload.reply.answer).not.toMatch(/never crosses the barrier/i);
    expect(payload.reply.answer).toContain('crossed the barrier');
    expect(payload.reply.answer).toContain('Engine verification');
  });
});

describe('Planner live flow: verified dynamics + prevention', () => {
  const gd = getSimulation('gradient_descent')!;

  it('passes the deterministic dynamics brief and repairs false comparison claims from the model', async () => {
    let seenUser = '';
    const draft = JSON.stringify({
      status: 'supported',
      simulationId: 'gradient_descent',
      title: 'Overshooting at η = 0.80',
      description: 'Compare η = 0.01 with η = 0.80: 0.8 causes overshooting and oscillation, while 0.01 converges monotonically.',
      parameters: { lossFunction: 'quadratic', learningRate: 0.01, initialX: -1, maxIterations: 30 },
      comparison: {
        aParameters: { learningRate: 0.01 },
        bParameters: { learningRate: 0.8 },
        aLabel: 'η = 0.01',
        bLabel: 'Overshooting rate η = 0.80',
        rationale: 'The larger learning rate 0.80 overshoots and oscillates around the minimum.',
      },
      caveats: ['η = 0.80 oscillates around the minimum.'],
      predictionQuestion: 'Why does η = 0.80 overshoot the minimum?',
    });
    const base = await start({ AI_STREAM: 'false' }, async (_url, init) => {
      seenUser = lastUserMessage(init);
      return complete(draft);
    });
    const res = await post(`${base}/api/generate`, { prompt: 'Compare learning rates 0.01 and 0.8 on the quadratic bowl.' });
    expect(res.status).toBe(200);
    const payload = await res.json();
    const cfg = payload.config;

    expect(seenUser).toContain('DETERMINISTIC DYNAMICS');
    expect(seenUser).toContain('Side B');
    expect(seenUser).toContain('η = 0.800');
    expect(seenUser).toContain('monotone convergence');
    expect(seenUser).toContain('no overshoot and no oscillation');
    expect(seenUser).toContain('do NOT claim "oscillation"');
    expect(seenUser).toContain('Quadratic bowl reference');
    expect(seenUser).toContain('Double well reference');

    expect(cfg.status).toBe('supported');
    expect(cfg.comparison.a).toMatchObject({ learningRate: 0.01, lossFunction: 'quadratic' });
    expect(cfg.comparison.b).toMatchObject({ learningRate: 0.8, lossFunction: 'quadratic' });
    expect(cfg.parameters).toEqual(cfg.comparison.a);
    expect(cfg.title).not.toMatch(/Overshooting at η = 0\.80/);
    expect(cfg.description).not.toMatch(/0\.8 causes overshooting/i);
    expect(cfg.description).toContain('monotone convergence');
    expect(cfg.description).toContain('no overshoot or oscillation');
    expect(cfg.comparison.aLabel).toBe('Monotone convergence (η = 0.01)');
    expect(cfg.comparison.bLabel).toBe('Monotone convergence (η = 0.80)');
    expect(cfg.comparison.rationale).not.toMatch(/overshoots and oscillates/i);
    expect(cfg.comparison.rationale).toContain('no overshoot or oscillation');
    expect(cfg.comparison.rationale).toContain('converged in 7 iterations');
    expect(cfg.predictionQuestion).not.toMatch(/Why does η = 0\.80 overshoot/);
    expect(cfg.predictionQuestion).toContain('Monotone convergence (η = 0.80)');
    expect(cfg.caveats.join(' ')).not.toMatch(/oscillates around the minimum/);
    expect(cfg.caveats.join(' ')).toContain('no overshoot or oscillation');
    expect(cfg.notes.join(' ')).toMatch(/Scientific guard/);

    expect(() => gd.compute(cfg.comparison.a)).not.toThrow();
    expect(() => gd.compute(cfg.comparison.b)).not.toThrow();
  });

  it('keeps a correct comparison plan intact and still pins the rationale to verified dynamics', async () => {
    const draft = JSON.stringify({
      status: 'supported',
      simulationId: 'gradient_descent',
      title: 'Learning rates 0.01 vs 0.80 on the quadratic bowl',
      description: 'Both runs converge monotonically: 0.01 contracts slowly, while 0.80 contracts by 0.20 per step without overshoot.',
      parameters: { lossFunction: 'quadratic', learningRate: 0.01, initialX: -1, maxIterations: 30 },
      comparison: {
        bParameters: { learningRate: 0.8 },
        aLabel: 'Monotone convergence (η = 0.01)',
        bLabel: 'Monotone convergence (η = 0.80)',
        rationale: 'Both sides are monotone on the quadratic bowl.',
      },
      predictionQuestion: 'Predict whether each run converges monotonically, oscillates while converging, or diverges.',
    });
    const base = await start({ AI_STREAM: 'false' }, async () => complete(draft));
    const res = await post(`${base}/api/generate`, { prompt: 'Compare learning rates 0.01 and 0.8 on the quadratic bowl.' });
    const cfg = (await res.json()).config;
    expect(cfg.title).toBe('Learning rates 0.01 vs 0.80 on the quadratic bowl');
    expect(cfg.description).toContain('Both runs converge monotonically');
    expect(cfg.predictionQuestion).toContain('Predict whether each run converges monotonically');
    expect(cfg.comparison.aLabel).toBe('Monotone convergence (η = 0.01)');
    expect(cfg.comparison.bLabel).toBe('Monotone convergence (η = 0.80)');
    expect(cfg.comparison.rationale).toContain('no overshoot or oscillation');
    expect(cfg.notes.join(' ')).not.toMatch(/Replaced|Corrected/);
  });

  it('detects the comparison deterministically when the model omits it and still classifies each side', async () => {
    const draft = JSON.stringify({
      status: 'supported',
      simulationId: 'gradient_descent',
      title: 'Gradient descent comparison',
      parameters: { lossFunction: 'quadratic', learningRate: 0.01 },
      description: 'Two learning rates on the quadratic bowl.',
    });
    const base = await start({ AI_STREAM: 'false' }, async () => complete(draft));
    const res = await post(`${base}/api/generate`, { prompt: 'Compare learning rates 0.01 and 0.8 on the quadratic bowl.' });
    const cfg = (await res.json()).config;
    expect(cfg.comparison).toBeDefined();
    expect(cfg.comparison.a).toMatchObject({ learningRate: 0.01, lossFunction: 'quadratic' });
    expect(cfg.comparison.b).toMatchObject({ learningRate: 0.8, lossFunction: 'quadratic' });
    expect(cfg.comparison.bLabel).toBe('Monotone convergence (η = 0.80)');
    expect(cfg.comparison.rationale).toContain('no overshoot or oscillation');
    expect(cfg.parameters).toEqual(cfg.comparison.a);
  });

  it('serves the verified 0.01 vs 0.8 comparison in Demo Mode through the API', async () => {
    const base = await start({}, undefined, false);
    const res = await post(`${base}/api/generate`, { prompt: 'Compare learning rates 0.01 and 0.8 on the quadratic bowl.' });
    const payload = await res.json();
    expect(payload.mode).toBe('demo');
    const plan = payload.config.comparison;
    expect(plan.a).toMatchObject({ learningRate: 0.01, lossFunction: 'quadratic' });
    expect(plan.b).toMatchObject({ learningRate: 0.8, lossFunction: 'quadratic' });
    expect(plan.aLabel).toBe('Monotone convergence (η = 0.01)');
    expect(plan.bLabel).toBe('Monotone convergence (η = 0.80)');
    expect(plan.rationale).toContain('no overshoot or oscillation');
    expect(plan.rationale).not.toMatch(/(?<!no )(?<!without )overshoots?\b/i);
  });
});
