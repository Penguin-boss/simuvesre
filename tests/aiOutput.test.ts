import { describe, expect, it } from 'vitest';
import { getSimulation } from '../src/simulations/registry';
import { aiDraftSchema, coerceAiDraft, finalizeAiDraft, parseAiDraft, repairAiDraftObject } from '../src/lib/aiConfig';
import { parseJsonObject } from '../server/tokenrouter';

const pendulum = getSimulation('simple_pendulum')!;

describe('structured-output repair for model drafts', () => {
  it('normalises aliases, nested objects, units in parameters and difficulty synonyms', () => {
    const { value, repairs } = repairAiDraftObject({
      experiment: {
        simulation_id: 'Simple Pendulum',
        params: { length: '2 m', mass: '3 kg', bogus: true },
        level: 'easy',
        learning_objectives: 'Relate period to gravity\nCompare the Moon with Earth',
        prediction_question: 'What happens to the period on the Moon?',
        caveats: 'One caveat; another caveat',
        comparison: { a: { gravity: 9.81 }, b: { gravity: 1.62 }, labelA: 'Earth', labelB: 'Moon' },
      },
    });
    expect(value.status).toBe('supported');
    expect(value.simulationId).toBe('simple_pendulum');
    expect(value.parameters).toEqual({ length: 2, mass: 3 });
    expect(value.difficulty).toBe('beginner');
    expect(value.learningObjectives).toEqual(['Relate period to gravity', 'Compare the Moon with Earth']);
    expect(value.predictionQuestion).toMatch(/Moon/);
    expect(value.caveats).toEqual(['One caveat', 'another caveat']);
    expect(value.comparison).toMatchObject({ aParameters: { gravity: 9.81 }, bParameters: { gravity: 1.62 }, aLabel: 'Earth', bLabel: 'Moon' });
    expect(repairs.join(' ')).toMatch(/Unwrapped nested "experiment"/);
    expect(repairs.join(' ')).toMatch(/Normalised parameter "length"/);
    expect(repairs.join(' ')).toMatch(/Normalised difficulty/);

    const draft = coerceAiDraft({
      experiment: {
        simulation_id: 'simple_pendulum',
        params: { length: '2 m' },
        level: 'easy',
      },
    }).draft;
    expect(draft.status).toBe('supported');
    expect(draft.parameters).toEqual({ length: 2 });
  });

  it('repairs status synonyms, single-element arrays, JSON-string parameters and suggestion strings', () => {
    const clarify = coerceAiDraft({
      status: 'ambiguous',
      title: 'Which lab?',
      questions: 'Waves or a pendulum?',
      suggestions: ['wave_interference', 'not a real lab', 'Pendulum'],
    });
    expect(clarify.draft.status).toBe('needs_clarification');
    expect(clarify.draft.clarificationQuestions).toEqual(['Waves or a pendulum?']);
    expect(clarify.draft.suggestions?.map((s) => s.simulationId)).toEqual(['wave_interference', 'simple_pendulum']);
    expect(clarify.repairs.join(' ')).toMatch(/Dropped suggestion/);

    const wrapped = coerceAiDraft([
      {
        status: 'not supported',
        simulationId: null,
        title: 'Optics',
        description: 'No optics lab yet.',
        suggestions: [{ sim: 'wave_interference', why: 'Related wave lab' }],
      },
    ]);
    expect(wrapped.draft.status).toBe('unsupported');
    expect(wrapped.repairs.join(' ')).toMatch(/Unwrapped a single-element array/);
    expect(wrapped.draft.suggestions?.[0]).toMatchObject({ simulationId: 'wave_interference', reason: 'Related wave lab' });

    const paramsFromString = coerceAiDraft({
      status: 'ok',
      simulationId: 'simple_pendulum',
      parameters: '{"length": "3.5 m", "initialAngle": "40 degrees"}',
    });
    expect(paramsFromString.draft.parameters).toEqual({ length: 3.5, initialAngle: 40 });

    const marked = parseJsonObject('```json\n{"status":"supported","simulationId":"simple_pendulum"}\n```');
    expect(coerceAiDraft(marked).draft.simulationId).toBe('simple_pendulum');
  });

  it('rejects output that cannot be repaired into the schema', () => {
    expect(() => coerceAiDraft({ status: 'maybe' })).toThrow();
    expect(() => coerceAiDraft('not json at all')).toThrow();
    expect(() => coerceAiDraft({ simulationId: null, title: 42 })).toThrow();
    expect(() => parseAiDraft({ status: 'supported', simulationId: 'simple_pendulum', parameters: 'nope' })).toThrow();
    // Strict schema still validates the field fixed by repair.
    expect(aiDraftSchema.parse({ status: 'needs_clarification', clarificationQuestions: ['Which lab?'] }).status).toBe('needs_clarification');
  });
});

describe('finalisation guards', () => {
  it('converts an out-of-scope request into an honest unsupported result even if the model said supported', () => {
    const config = finalizeAiDraft(
      {
        status: 'supported',
        simulationId: 'orbital_mechanics',
        title: 'Projectile motion',
        parameters: { initialVelocity: 7 },
        suggestions: [{ simulationId: 'simple_pendulum', reason: 'related' }],
      },
      'intermediate',
      { prompt: 'Simulate projectile motion with air resistance.' },
    );
    expect(config.status).toBe('unsupported');
    expect(config.simulationId).toBeNull();
    expect(config.parameters).toEqual({});
    expect(config.description).toMatch(/Projectile motion/i);
    expect(config.notes?.join(' ')).toMatch(/not implemented|rejected/i);
    expect(config.suggestions?.map((s) => s.simulationId)).toEqual(expect.arrayContaining(['orbital_mechanics', 'simple_pendulum']));
    for (const suggestion of config.suggestions ?? []) expect(getSimulation(suggestion.simulationId)).toBeDefined();
  });

  it('builds a clarification configuration with questions and candidate labs', () => {
    const config = finalizeAiDraft(
      {
        status: 'needs_clarification',
        title: 'Which one?',
        description: 'Two concepts were mentioned.',
        clarificationQuestions: ['Did you mean waves or a pendulum?'],
        suggestions: [{ simulationId: 'wave_interference', reason: 'wave interference' }, { simulationId: 'ghost_lab' }],
        confidence: 'low',
      },
      'advanced',
    );
    expect(config.status).toBe('needs_clarification');
    expect(config.simulationId).toBeNull();
    expect(config.parameters).toEqual({});
    expect(config.difficulty).toBe('advanced');
    expect(config.clarification?.questions).toEqual(['Did you mean waves or a pendulum?']);
    expect(config.clarification?.options.map((o) => o.simulationId)).toContain('wave_interference');
    expect(config.suggestions?.every((s) => Boolean(getSimulation(s.simulationId)))).toBe(true);
    expect(config.confidence).toBe('low');
  });

  it('validates a model-provided comparison independently and surfaces repairs', () => {
    const config = finalizeAiDraft(
      {
        status: 'supported',
        simulationId: 'simple_pendulum',
        title: 'Pendulum comparison',
        parameters: { length: 2 },
        comparison: {
          aParameters: { gravity: 9.81, length: 2 },
          bParameters: { gravity: 1.62, length: 500 }, // invalid B length must be repaired, not leak into A
          aLabel: 'Earth',
          bLabel: 'Moon',
          rationale: 'Period scales with 1/√g.',
        },
        confidence: 'high',
      },
      'intermediate',
      { repairs: ['Normalised parameter "length".'] },
    );
    expect(config.status).toBe('supported');
    expect(config.comparison).toBeDefined();
    expect(config.comparison?.a).toMatchObject({ gravity: 9.81, length: 2 });
    expect(config.comparison?.b).toMatchObject({ gravity: 1.62, length: 2 });
    expect(config.comparison?.aLabel).toBe('Earth');
    expect(config.comparison?.bLabel).toBe('Moon');
    expect(config.comparison?.detectedFrom).toBe('model');
    expect(config.comparison?.caveats?.join(' ')).toMatch(/Side B/);
    expect(config.caveats?.join(' ')).toMatch(/Comparison detected: Earth \(A\) vs Moon \(B\)/);
    expect(config.notes?.join(' ')).toMatch(/Model output normalised/);
    expect(config.confidence).toBe('high');
    expect(() => pendulum.compute(config.comparison!.a)).not.toThrow();
    expect(() => pendulum.compute(config.comparison!.b)).not.toThrow();
  });

  it('merges model comparison with deterministic detection and refuses identical sides', () => {
    const merged = finalizeAiDraft(
      {
        status: 'supported',
        simulationId: 'simple_pendulum',
        title: 'Moon vs Earth',
        parameters: { gravity: 1.62 },
        comparison: { bParameters: { gravity: 9.81 }, aLabel: 'Moon', bLabel: 'Earth' },
      },
      'intermediate',
      { detectedComparison: { a: { gravity: 1.62 }, b: { gravity: 9.81 }, aLabel: 'Earth', bLabel: 'Moon' } },
    );
    expect(merged.comparison?.detectedFrom).toBe('merged');
    expect(merged.comparison?.a.gravity).toBe(1.62);
    expect(merged.comparison?.b.gravity).toBe(9.81);

    const identical = finalizeAiDraft(
      {
        status: 'supported',
        simulationId: 'simple_pendulum',
        parameters: { gravity: 9.81 },
        comparison: { bParameters: { gravity: 9.81 } },
      },
    );
    expect(identical.comparison).toBeUndefined();
    expect(identical.caveats?.join(' ')).toMatch(/identical or could not be validated/i);

    // A run without any comparison info stays exactly as before.
    const plain = finalizeAiDraft({ status: 'supported', simulationId: 'simple_pendulum', parameters: { length: 3 } });
    expect(plain.comparison).toBeUndefined();
    expect(plain.parameters.length).toBe(3);
  });
});
