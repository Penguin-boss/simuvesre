import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MyExperiments from '../src/pages/MyExperiments';
import { requestSnapshotExplanation } from '../src/components/NotebookDetails';
import { newNotebook, saveNotebook } from '../src/lib/notebook';
import { simulations } from '../src/simulations/registry';

const render = () => renderToStaticMarkup(createElement(StaticRouter, { location: '/experiments' }, createElement(MyExperiments)));

function withStorage() {
  const entries = new Map<string, string>();
  vi.stubGlobal('window', { localStorage: {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
  } });
  return entries;
}

afterEach(() => vi.unstubAllGlobals());

describe('notebook workspace', () => {
  it('offers a starting path when there are no records', () => {
    withStorage();
    expect(render()).toContain('No notebook entries yet');
  });

  it('shows management, filters, and resume controls for notebook records', () => {
    withStorage();
    expect(saveNotebook(newNotebook(simulations[0], { title: 'My baseline notebook' }))).toBe(true);
    const html = render();
    for (const text of ['My baseline notebook', 'Search title, subject, or concept', 'All simulations', 'All subjects', 'All statuses', 'Recently modified', 'Recently created', 'Resume experiment', 'Open notebook', 'Duplicate My baseline notebook', 'Delete My baseline notebook']) {
      expect(html).toContain(text);
    }
  });

  it('warns instead of hiding a storage read failure with a defined warning token', () => {
    const storage = withStorage();
    storage.set('simuverse:notebook:v1', 'invalid JSON');
    const html = render();
    expect(html).toContain('Notebook storage could not be read');
    expect(html).toContain('--ui-warn');
    expect(html).not.toContain('--ui-warning');
  });
});

describe('snapshot reflection scope', () => {
  it('does not contact Copilot when current readings disagree with the recorded run', async () => {
    const entry = newNotebook(simulations[0]);
    const snapshot = entry.snapshots[0];
    snapshot.measurements[0].value = 'an older engine reading';
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(requestSnapshotExplanation(entry, snapshot)).rejects.toThrow('does not reproduce');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shares only the student text selected for reflection and preserves the rest locally', async () => {
    const entry = newNotebook(simulations[0]);
    entry.progress.conclusion = 'The period changed in this model.';
    entry.progress.observations = 'Private observations.';
    entry.progress.notes = 'Private notes.';
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify({
      mode: 'demo', reply: { answer: 'Check which parameter changed.', followUpQuestions: [] },
    })));
    vi.stubGlobal('fetch', fetch);
    await requestSnapshotExplanation(entry, entry.snapshots[0], undefined, 'conclusion');
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body.question).toContain(entry.progress.conclusion);
    expect(body.question).not.toContain(entry.progress.observations);
    expect(body.question).not.toContain(entry.progress.notes);
    expect(body.params).toEqual(entry.snapshots[0].params);
  });

  it('sends only the selected run parameters and a fixed question when the readings match', async () => {
    const entry = newNotebook(simulations[0]);
    entry.progress.notes = 'private notebook writing';
    entry.prompt = 'private experiment prompt';
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify({
      mode: 'demo', reply: { answer: 'Recorded explanation', followUpQuestions: [] },
    })));
    vi.stubGlobal('fetch', fetch);
    const result = await requestSnapshotExplanation(entry, entry.snapshots[0]);
    expect(result.mode).toBe('demo');
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body.params).toEqual(entry.snapshots[0].params);
    expect(Object.keys(body).sort()).toEqual(['action', 'difficulty', 'params', 'question', 'simulationId']);
  });
});
