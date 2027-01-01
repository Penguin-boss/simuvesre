import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getSimulation, simulations } from '../src/simulations/registry';
import { buildAdaptiveChallenge, checkChallenge } from '../src/lib/challenges';
import { newNotebook, recordNotebookRun, recordNotebookComparison, loadNotebook, saveNotebook, notebookRoute, queryNotebook, editNotebook, duplicateNotebook, deleteNotebook } from '../src/lib/notebook';

const meta = getSimulation('simple_pendulum')!;
const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => mem.get(key) ?? null, setItem: (key: string, value: string) => mem.set(key, value) } });
});

describe('local notebook', () => {
  it.each(simulations)('takes immutable, real engine snapshots for $id', (sim) => {
    const rec = newNotebook(sim, {});
    const original = sim.compute(sim.defaultParams);
    expect(rec.snapshots[0].measurements).toEqual(original.measurements);
    expect(rec.snapshots[0].graphs.map(g => g.id)).toEqual(original.graphs.map(g => g.id));
    expect(recordNotebookRun(rec, 'current', rec.params).snapshots).toHaveLength(1);
    expect(saveNotebook(rec)).toBe(true);
    expect(loadNotebook().records[0]).toEqual(rec);
  });

  it.each(simulations)('records every built-in comparison preset for $id', sim => {
    for (const preset of sim.presets) {
      const a = sim.defaultParams;
      const b = { ...a };
      for (const [key,value] of Object.entries(preset.values)) if (value !== undefined) b[key] = value;
      const rec = newNotebook(sim, {comparison:{a,b,aLabel:'Control',bLabel:preset.label}});
      expect(rec.snapshots.map(s => s.measurements)).toEqual([sim.compute(a).measurements, sim.compute(b).measurements]);
      expect(rec.comparison!.independent).toEqual(sim.parameters.filter(p => a[p.key] !== b[p.key] && (!p.visibleWhen || p.visibleWhen(a) || p.visibleWhen(b))).map(p=>p.key));
    }
  });

  it('identifies an inactive custom expression as neither independent nor controlled', () => {
    const sim = getSimulation('function_explorer')!;
    const a = { ...sim.defaultParams, family:'quadratic', expression:'x' };
    const b = { ...a, expression:'x^2' };
    const rec = newNotebook(sim, {comparison:{a,b,aLabel:'A',bLabel:'B'}});
    expect(rec.comparison!.independent).not.toContain('expression');
    expect(rec.comparison!.controlled).not.toContain('expression');
    expect(rec.comparison!.b.expression).toBe('x^2');
  });

  it('preserves both validated comparison scenarios and measures the differences', () => {
    const a = { ...meta.defaultParams, length: 1 };
    const b = { ...meta.defaultParams, length: 4 };
    const start = newNotebook(meta, { comparison: { a, b, aLabel: 'Short', bLabel: 'Long' } });
    expect(start.comparison).toMatchObject({ a, b, aLabel: 'Short', bLabel: 'Long', independent: expect.arrayContaining(['length']) });
    expect(start.comparison!.metrics.some(m => m.label === 'Measured period' && (m.ratio ?? 0) > 1)).toBe(true);
    const edited = recordNotebookComparison(start, { a, b: { ...b, length: 3 }, aLabel: 'Short', bLabel: 'Long' });
    expect(edited.snapshots).toHaveLength(3);
    expect(start.snapshots.find(s => s.side === 'b')!.params).toEqual(b);
    expect(notebookRoute(edited)).toMatchObject({ path: '/compare/simple_pendulum', state: { a, b: { ...b, length: 3 }, aLabel: 'Short', bLabel: 'Long', notebookId: edited.id } });
    expect(() => recordNotebookComparison(start, { a, b: { ...b, length: -1 }, aLabel: 'A', bLabel: 'B' })).toThrow();
  });

  it('retains original plot samples and endpoints rather than interpolating measurements', () => {
    const rec = newNotebook(meta, {});
    const originals = meta.compute(meta.defaultParams).graphs;
    for (const [index, chart] of rec.snapshots[0].graphs.entries()) {
      for (const [seriesIndex, line] of chart.series.entries()) {
        const raw = originals[index].series[seriesIndex].data;
        expect(line.data.length).toBeLessThanOrEqual(160);
        expect(line.data[0]).toEqual(raw[0]);
        expect(line.data.at(-1)).toEqual(raw.at(-1));
        expect(line.data.every(point => raw.some(original => original.x === point.x && original.y === point.y))).toBe(true);
      }
    }
  });

  it('rejects a corrupted second scenario instead of reopening with defaults', () => {
    const a = { ...meta.defaultParams, length: 1 };
    const b = { ...meta.defaultParams, length: 4 };
    const rec = newNotebook(meta, { comparison: { a, b, aLabel: 'Short', bLabel: 'Long' } });
    expect(saveNotebook(rec)).toBe(true);
    const key = [...mem.keys()].find(k => k.includes('notebook'))!;
    const corrupted = JSON.parse(mem.get(key)!);
    delete corrupted.records[0].comparison.b.gravity;
    mem.set(key, JSON.stringify(corrupted));
    expect(loadNotebook()).toMatchObject({records:[], skipped:1});
  });

  it('migrates only valid legacy records without inventing historical measurements or editing the old key', () => {
    const legacy = { id: 'original', name:'A saved configuration', simulationId: meta.id, params:{ length: 2 }, difficulty: 'beginner', createdAt:'2025-05-05T00:00:00.000Z', updatedAt:'2025-05-06T00:00:00.000Z' };
    const old = JSON.stringify([legacy, { ...legacy, id:'invalid', params:{length:-12} }, null]);
    mem.set('simuverse:saved:v1', old);
    const found = loadNotebook();
    expect(found.records).toHaveLength(1);
    expect(found.skipped).toBe(2);
    expect(found.records[0]).toMatchObject({ id:'original', createdAt: legacy.createdAt, title: legacy.name, snapshots:[] });
    expect(saveNotebook(found.records[0])).toBe(true);
    expect(mem.get('simuverse:saved:v1')).toBe(old);
    expect(loadNotebook().records).toHaveLength(1);
    expect(deleteNotebook('original')).toBe(true);
    expect(loadNotebook().records).toHaveLength(0);
  });

  it('resumes progress, edits student fields, supports managed search and keeps copies independent', () => {
    const rec = newNotebook(meta, { title: 'Moon investigation', prompt:'Use a pendulum on the Moon' });
    rec.progress = { ...rec.progress, stage: 3, unlocked: 4, hypothesis: 'Longer period', observations: 'Observed a slower swing', baselineParams: { ...rec.params } };
    expect(saveNotebook(rec)).toBe(true);
    expect(editNotebook(rec.id, { conclusion: 'Test again', notes: 'Use controls', status:'completed' })).toBe(true);
    const copy = duplicateNotebook(rec.id)!;
    expect(copy.id).not.toBe(rec.id);
    expect(editNotebook(copy.id,{ title:'Another experiment' })).toBe(true);
    const records = loadNotebook().records;
    expect(queryNotebook(records, {query:'physics', simulationId:meta.id, status:'completed',sort:'created'})).toHaveLength(2);
    const stored = records.find(r => r.id===rec.id)!;
    expect(stored.progress).toMatchObject({ stage:3, unlocked:4, hypothesis:'Longer period', conclusion:'Test again', notes:'Use controls' });
    expect(notebookRoute(stored)).toMatchObject({state:{notebookId:rec.id,params:rec.params}});
    expect(deleteNotebook(copy.id)).toBe(true);
    expect(loadNotebook().records.map(r => r.id)).toEqual([rec.id]);
  });

  it('restores adaptive challenge criteria as well as the displayed outcome', () => {
    const rec = newNotebook(meta);
    const definition = buildAdaptiveChallenge({meta, params:rec.params, difficulty:rec.difficulty, result:meta.compute(rec.params)});
    rec.challenge = {id:definition.id,title:definition.title,instructions:definition.prompt,criteria:[definition.successCriteria],completed:false,definition};
    expect(saveNotebook(rec)).toBe(true);
    const restored = loadNotebook().records[0].challenge?.definition;
    expect(restored).toEqual({tier:definition.tier,checks:definition.checks,steps:definition.steps,hint:definition.hint,reason:definition.reason});
    expect(checkChallenge({...definition,...restored},meta,rec.params)).toEqual(checkChallenge(definition,meta,rec.params));
  });

  it('does not resurrect a deleted experiment when another tab attempts an old autosave', () => {
    const rec = newNotebook(meta, {});
    expect(saveNotebook(rec)).toBe(true);
    expect(deleteNotebook(rec.id)).toBe(true);
    expect(saveNotebook(rec)).toBe(false);
    expect(loadNotebook().records).toEqual([]);
  });

  it('cannot overwrite or delete historical snapshots through a record update', () => {
    const rec = newNotebook(meta, {});
    expect(saveNotebook(rec)).toBe(true);
    const tampered = { ...rec, snapshots: rec.snapshots.map(s => ({...s, measurements:s.measurements.map(m => ({...m, value:'99'}))})) };
    expect(saveNotebook(tampered)).toBe(false);
    expect(saveNotebook({ ...rec, snapshots:[] })).toBe(false);
    expect(loadNotebook().records[0].snapshots).toEqual(rec.snapshots);
  });

  it('revalidates cached reads after another tab changes localStorage and rejects corrupt plot points', () => {
    const rec = newNotebook(meta, { title: 'Original title' });
    expect(saveNotebook(rec)).toBe(true);
    expect(loadNotebook().records[0].title).toBe('Original title');
    const key = [...mem.keys()].find(k => k.includes('notebook'))!;
    const changed = JSON.parse(mem.get(key)!);
    changed.records[0].title = 'Other tab title';
    mem.set(key, JSON.stringify(changed));
    expect(loadNotebook().records[0].title).toBe('Other tab title');
    const corrupt = newNotebook(meta, { title: 'Bad points' });
    (corrupt.snapshots[0].graphs[0].series[0].data[0] as { x: number; y: number }).x = Number.NaN;
    expect(saveNotebook(corrupt)).toBe(false);
  });

  it('preserves prior records when storage is full, and refuses to overwrite corrupted notebook data', () => {
    const rec = newNotebook(meta, {});
    expect(saveNotebook(rec)).toBe(true);
    const key = [...mem.keys()].find(k => k.includes('notebook'))!;
    const original = mem.get(key)!;
    const priorSet = window.localStorage.setItem;
    window.localStorage.setItem = () => { throw new Error('quota'); };
    expect(saveNotebook({...rec, title:'not saved'})).toBe(false);
    expect(mem.get(key)).toBe(original);
    window.localStorage.setItem = priorSet;
    mem.set(key, '{damaged');
    expect(loadNotebook()).toMatchObject({storageError:true});
    expect(saveNotebook(rec)).toBe(false);
    expect(mem.get(key)).toBe('{damaged');
  });
});

it('keeps finite historical points and preserves a function gap through JSON', () => {
  const simulation = getSimulation('function_explorer')!;
  const record = newNotebook(simulation, { params: { ...simulation.defaultParams, family: 'custom', expression: '1/(x-0.12345)' } });
  const samples = record.snapshots[0].graphs[0].series[0].data;
  expect(samples.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
  const breakIndex = samples.findIndex((p) => p.breakBefore);
  expect(breakIndex).toBeGreaterThan(0);
  expect(samples[breakIndex - 1].x).toBeLessThan(0.12345);
  expect(samples[breakIndex].x).toBeGreaterThan(0.12345);
  expect(JSON.parse(JSON.stringify(record)).snapshots[0].graphs[0].series[0].data[breakIndex].breakBefore).toBe(true);
});
