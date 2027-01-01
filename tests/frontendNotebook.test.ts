import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Route, Routes, StaticRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LearningCycle, type LearningCycleProps } from '../src/components/LearningCycle';
import { newNotebook, saveNotebook, type NotebookRecord } from '../src/lib/notebook';
import Lab from '../src/pages/Lab';
import Compare from '../src/pages/Compare';
import { createStudioNotebook } from '../src/pages/Studio';
import { generateDemoExperiment } from '../src/lib/demoAi';
import { getSimulation } from '../src/simulations/registry';

const meta = getSimulation('simple_pendulum')!;

const renderCycle = (notebook: LearningCycleProps['notebook']) => {
  const props = {
    meta,
    params: meta.defaultParams,
    result: meta.compute(meta.defaultParams),
    learningObjectives: meta.learning.objectives,
    predictionQuestion: meta.learning.predictionQuestion,
    onRun: () => {},
    notebook,
  };
  return renderToStaticMarkup(createElement(LearningCycle, props));
};

function browserStorage() {
  const values = new Map<string, string>();
  vi.stubGlobal('window', {
    localStorage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) },
  });
}

afterEach(() => vi.unstubAllGlobals());

function renderRoute(path: string, Page: typeof Lab | typeof Compare, id: string) {
  return renderToStaticMarkup(createElement(StaticRouter, { location: `/${path}/${meta.id}?notebook=${id}` },
    createElement(Routes, null, createElement(Route, { path: `/${path}/:simulationId`, element: createElement(Page) }))));
}

describe('notebook route reopening without transient navigation state', () => {
  it.each([['lab', Lab], ['compare', Compare]] as const)('shows a missing %s notebook instead of a default run', (path, Page) => {
    browserStorage();
    const html = renderRoute(path, Page, 'missing-record');
    expect(html.includes('Notebook unavailable')).toBe(true);
    expect(html.includes('Verified calculation')).toBe(false);
    expect(html.includes('From calculated values')).toBe(false);
  });
  it('restores the Lab title and prediction from browser storage', () => {
    browserStorage();
    const record = newNotebook(meta, { title: 'Pendulum research notebook' });
    record.progress.hypothesis = 'A longer string increases the period.';
    expect(saveNotebook(record)).toBe(true);
    const html = renderRoute('lab', Lab, record.id);
    expect(html).toContain('Pendulum research notebook');
    expect(html).toContain(record.progress.hypothesis);
  });

  it('restores both saved scenarios and a completed Compare conclusion', () => {
    browserStorage();
    const record = newNotebook(meta, {
      title: 'Pendulum results notebook',
      comparison: { a: meta.defaultParams, b: { ...meta.defaultParams, length: 3 }, aLabel: 'Control pendulum', bLabel: 'Longer pendulum' },
    });
    record.status = 'completed';
    record.progress.conclusion = 'The longer pendulum swung more slowly.';
    expect(saveNotebook(record)).toBe(true);
    const html = renderRoute('compare', Compare, record.id);
    expect(html).toContain('Control pendulum');
    expect(html).toContain('Longer pendulum');
    expect(html).toContain(record.progress.conclusion);
    expect(html).toContain('Comparison complete');
  });
});

it('prepares the exact generated Studio comparison and originating prompt for its notebook', () => {
  const prompt = 'Compare pendulums with lengths 1 m and 4 m.';
  const config = generateDemoExperiment({ prompt });
  const record = createStudioNotebook(config, prompt);
  expect(record).toMatchObject({ prompt, kind: 'comparison', comparison: { a: config.comparison!.a, b: config.comparison!.b } });
  expect(record?.snapshots.map((snapshot) => snapshot.side)).toEqual(['a', 'b']);
});

describe('learning cycle notebook reopening', () => {
  it('checks the same saved adaptive target after reopening rather than choosing a new target', () => {
    browserStorage();
    const record = newNotebook(meta, { params: { ...meta.defaultParams, mass: 3 } });
    const id = 'simple_pendulum:foundation:mass';
    const assigned: NotebookRecord = {
      ...record,
      progress: { ...record.progress, stage: 4, unlocked: 4 },
      challenge: {
        id, title: 'Recorded mass target', instructions: 'Raise the mass.',
        criteria: ['Mass of at least 3 kg'], completed: false,
        definition: {
          tier: 'foundation', steps: ['Set mass to 3 kg.'], hint: 'Increase mass only.', reason: 'Frozen target.',
          checks: [{ kind: 'parameter', key: 'mass', comparator: 'atLeast', value: 3 }],
        },
      },
    };
    expect(saveNotebook(assigned)).toBe(true);
    const html = renderRoute('lab', Lab, assigned.id);
    expect(html.includes('Recorded mass target')).toBe(true);
    expect(html.includes('Criteria met')).toBe(true);
  });

  it('shows the completed reflection instead of starting a new prediction', () => {
    const html = renderCycle({
      status: 'completed',
      progress: { stage: 4, unlocked: 4, hypothesis: 'Period gets longer.', observations: 'Period increased.', conclusion: 'The longer string took more time.', notes: '', baselineParams: meta.defaultParams },
    });
    expect(html).toContain('Cycle complete');
    expect(html).toContain('The longer string took more time.');
    expect(html).not.toContain('Lock prediction');
  });
});

it('isolates single-side Studio notebooks from comparison instructions and notes', () => {
  const prompt = 'Compare pendulums with lengths 1 m and 4 m.';
  const config = generateDemoExperiment({ prompt });
  const record = createStudioNotebook({ ...config, notes: ['Compare both configurations.'], caveats: ['Run B uses a different length.'] }, prompt, true)!;
  expect(record.kind).toBe('single');
  expect(record.comparison).toBeUndefined();
  expect(record.prompt).toBe(prompt);
  expect(record.assumptions.join(' ')).not.toMatch(/Compare both|Run B/);
  expect(record.predictionQuestion).toBe(meta.learning.predictionQuestion);
  expect(record.params).toEqual(config.comparison!.a);
  expect(record.snapshots.map((snapshot) => snapshot.side)).toEqual(['baseline']);
});
