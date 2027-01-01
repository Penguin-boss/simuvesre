import { describe, expect, it } from 'vitest';
import { getSimulation } from '../src/simulations/registry';
import { buildSimulationDigest } from '../src/lib/grounding';
import { buildAdaptiveChallenge } from '../src/lib/challenges';
import { buildCopilotUserPrompt, buildGenerateSystemPrompt } from '../server/prompts';

const meta = getSimulation('simple_pendulum')!;
const params = meta.defaultParams;
const result = meta.compute(params);
const digest = buildSimulationDigest(meta, params, result);
const build = (action?: string) => buildCopilotUserPrompt({
  meta, params, result, difficulty: 'intermediate', question: 'Explain this run.', action, digest,
});

describe('token-efficient grounded prompts', () => {
  it('keeps measurements, summary, ledger and verified dynamics in every action', () => {
    for (const action of [undefined, 'explain', 'math', 'predict', 'graph', 'suggest', 'quiz', 'misconceptions', 'real-world', 'challenge']) {
      const prompt = build(action);
      expect(prompt).toContain('"computedMeasurements"');
      expect(prompt).toContain('"engineSummary"');
      expect(prompt).toContain('"baselineAnalysis"');
      expect(prompt).toContain('"verifiedNumberLedger"');
      expect(prompt).toContain('"verifiedDynamics"');
      expect(prompt).toContain(result.measurements[0].label);
      expect(prompt).toContain(result.measurements[0].value);
    }
  });

  it('sends only the reference material relevant to the requested action', () => {
    const full = build('explain');
    const realWorld = build('real-world');
    const misconceptions = build('misconceptions');
    const challenge = buildCopilotUserPrompt({
      meta, params, result, difficulty: 'intermediate', question: 'Challenge me.', action: 'challenge', digest,
      challenge: buildAdaptiveChallenge({ meta, params, result, difficulty: 'intermediate' }),
    });
    expect(realWorld.length).toBeLessThan(full.length * 0.75);
    expect(realWorld).toContain('"realWorld"');
    expect(realWorld).not.toContain('"formulas"');
    expect(realWorld).not.toContain('"misconceptions"');
    expect(misconceptions).toContain('"misconceptions"');
    expect(misconceptions).not.toContain('"realWorld"');
    expect(challenge).toContain('"adaptiveChallenge"');
    expect(challenge.length).toBeLessThan(full.length * 0.8);
  });

  it('omits preset labels from the planner registry guide without dropping simulation parameters', () => {
    const system = buildGenerateSystemPrompt();
    expect(system).toContain('id: simple_pendulum');
    expect(system).toContain('length [number m;');
    expect(system).not.toContain('presets:');
    expect(system).toContain('comparison supported:');
  });
});
