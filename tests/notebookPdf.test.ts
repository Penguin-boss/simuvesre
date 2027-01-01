import { describe, expect, it } from 'vitest';
import type { NotebookRecord } from '../src/lib/notebook';
import { buildNotebookCsv, buildNotebookPdf, experimentPlan } from '../src/lib/notebookPdf';

const at = '2026-12-25T10:00:00.000Z';
const record: NotebookRecord = {
  version: 1, id: 'report-example', title: 'Pendulum (recorded)', prompt: 'How does length change a pendulum?',
  simulationId: 'pendulum', subject: 'physics', difficulty: 'beginner', createdAt: at, updatedAt: at,
  parameterDefinitions: { length: { label: 'Pendulum length', unit: 'm' } },
  overview: 'An experiment about a pendulum.', objectives: ['Measure a period.'], predictionQuestion: 'What will change?',
  assumptions: ['No air resistance.'], formulas: [{ label: 'Period', latex: 'T = 2\\pi\\sqrt{\\dfrac{L}{g}}' }],
  status: 'completed', kind: 'single', baseline: { length: 1 }, params: { length: 2 }, changes: [],
  progress: { stage: 3, unlocked: 3, hypothesis: 'Longer is slower.', observations: 'The second run took longer.', conclusion: 'Length matters.', notes: 'Note from the student.' },
  snapshots: [{
    id: 'old-run', at, side: 'current', params: { length: 2 }, summary: 'Captured evidence.',
    measurements: [{ label: 'Archived period', value: '98.765', unit: 's' }], graphs: [],
  }],
  explanations: [],
};

function pdfText(entry: NotebookRecord): string {
  return new TextDecoder().decode(buildNotebookPdf(entry));
}

describe('notebook PDF downloads', () => {
  it('writes a numbered A4 report using the stored measurement and student writing', () => {
    const pdf = pdfText(record);
    expect(pdf).toMatch(/^%PDF-1\.4/);
    expect(pdf).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(pdf).toContain('(Pendulum \\(recorded\\))');
    expect(pdf).toContain('(Hypothesis)');
    expect(pdf).toContain('(The second run took longer.)');
    expect(pdf).toContain('(Captured evidence.)');
    expect(pdf).toContain('(Archived period)');
    expect(pdf).toContain('(98.765)');
    expect(pdf).toContain('(Page 1 of ');
    const startxref = Number(pdf.match(/startxref\n(\d+)/)?.[1]);
    expect(pdf.slice(startxref)).toMatch(/^xref\n/);
  });

  it('plots finite saved points with axis units and a named series', () => {
    const pdf = pdfText({ ...record, snapshots: [{ ...record.snapshots[0], graphs: [graph] }] });
    expect(pdf).toContain('(Archived trajectory)');
    expect(pdf).toContain('(Time \\(s\\))');
    expect(pdf).toContain('(Angle \\(deg\\))');
    expect(pdf).toContain('(Run trace)');
    expect(pdf).toContain('(Target time: 1 s)');
    expect(pdf).toMatch(/1\.6 w .* m .* l S/);
    expect(pdf).not.toMatch(/\b(?:NaN|Infinity)\b/);
  });

  it('repeats measurement headers and numbers each page when a table spans pages', () => {
    const measurements = Array.from({ length: 25 }, (_, i) => ({ label: `Recorded metric ${i}`, value: '123', hint: 'Additional evidence for this row. '.repeat(25) }));
    const pdf = pdfText({ ...record, snapshots: [{ ...record.snapshots[0], measurements }] });
    const pageCount = Number(pdf.match(/\/Type \/Pages \/Count (\d+)/)?.[1]);
    expect(pageCount).toBeGreaterThan(2);
    expect(pdf.match(/\(Measurement\)/g)?.length).toBeGreaterThan(1);
    expect(pdf).toContain(`(Page ${pageCount} of ${pageCount})`);
    expect(pdf).toContain('(Recorded metric 24)');
  });

  it('does not fabricate historical evidence for a legacy configuration', () => {
    const pdf = pdfText({ ...record, snapshots: [] });
    expect(pdf).toContain('(No measurements or plots were recorded for this entry.)');
    expect(pdf).toContain('(Saved parameters)');
    expect(pdf).not.toContain('(Archived period)');
  });

  it('documents the method, saved parameter labels and units, and readable governing equations', () => {
    const pdf = pdfText(record);
    expect(pdf).toContain('(Method)');
    expect(pdf).toContain('(Pendulum length)');
    expect(pdf).toContain('(m)');
    expect(pdf).toContain('(T = 2 pi sqrt\\(L/g\\))');
    expect(pdf).not.toContain('dfrac');
  });

  it('rounds displayed comparison differences but preserves the exported numbers', () => {
    const ratio = 3.461234191;
    const entry: NotebookRecord = { ...record, kind: 'comparison', comparison: {
      a: { length: 1 }, b: { length: 2 }, aLabel: 'Short', bLabel: 'Long', independent: ['length'], controlled: [],
      metrics: [{ label: 'Period', unit: 's', delta: 1.23456789, ratio }], headline: 'Observed period difference.', limitations: [],
    } };
    expect(pdfText(entry)).toContain('(3.46123)');
    expect(pdfText(entry)).not.toContain(String(ratio));
    expect(buildNotebookCsv(entry)).toContain(String(ratio));
  });

  it('exports historical measurement and graph points to CSV without evaluating spreadsheet formulas', () => {
    const snapshot = { ...record.snapshots[0], graphs: [graph], measurements: [{ label: 'Elapsed, measured', value: '-1.25', unit: 's', hint: '=SUM(1,2)' }] };
    const csv = buildNotebookCsv({ ...record, snapshots: [snapshot] });
    expect(csv).toContain('old-run,current');
    expect(csv).toContain('length,2,m,Pendulum length');
    expect(csv).toContain('"Elapsed, measured",-1.25,s,"\'=SUM(1,2)"');
    expect(csv).toContain('Archived trajectory,Run trace,2,75,Time,s,Angle,deg');
    expect(csv).not.toContain('98.765');
  });
});

describe('production report polish', () => {
  it('builds the overview, objectives and prediction from the saved configuration', () => {
    const plan = experimentPlan(record);
    expect(plan.overview).toContain('Pendulum length = 2 m');
    expect(plan.overview).not.toBe(record.overview);
    expect(plan.objectives[0]).toContain('Pendulum length = 2 m');
    expect(plan.objectives[0]).toContain('Archived period');
    expect(plan.predictionQuestion).toContain('Pendulum length = 2 m');
    const pdf = pdfText(record);
    expect(pdf).toContain('(Results summary)');
    expect(pdf.indexOf('(Results summary)')).toBeLessThan(pdf.indexOf('(Experiment plan)'));
    expect(pdf.indexOf('(Results summary)')).toBeLessThan(pdf.indexOf('(Recorded evidence)'));
    expect(pdf).toContain('(Run 1 \\(Current run\\): Archived period = 98.765 s.)');
  });

  it('keeps the saved comparison context and build comparison objectives from both sides', () => {
    const entry: NotebookRecord = { ...record, kind: 'comparison', comparison: {
      a: { length: 1 }, b: { length: 4 }, aLabel: 'Short', bLabel: 'Long', independent: ['length'], controlled: [],
      metrics: [{ label: 'Archived period', unit: 's', delta: 1.2, ratio: 2, percent: 100 }],
      headline: 'Longer pendulum.', limitations: ['Only one input changed.'],
    }, snapshots: [record.snapshots[0], { ...record.snapshots[0], id: 'run-b', side: 'b', params: { length: 4 } }] };
    const plan = experimentPlan(entry);
    expect(plan.overview).toContain('A (Short)');
    expect(plan.overview).toContain('B (Long)');
    expect(plan.objectives[0]).toContain('Pendulum length from 1');
    expect(plan.predictionQuestion).toContain('for Short');
    expect(plan.predictionQuestion).toContain('for Long');
  });

  it('renders scientific notation and removes broken Unicode fallback question marks', () => {
    const entry: NotebookRecord = {
      ...record,
      overview: 'Saved note.',
      formulas: [
        { label: 'Phase', latex: 'y = A\\cos\\phi' },
        { label: 'Update', latex: 'x_{k+1} = x_k - \\eta f\'(x_k)' },
        { label: 'Period', latex: 'T = 2\\pi\\sqrt{\\dfrac{L}{g}}' },
        { label: 'Matrix', latex: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}' },
      ],
      objectives: ['Measure the angle \u03b8 and coefficient \u03b7; compare \u2265 0.9.'],
    };
    const pdf = pdfText(entry);
    expect(pdf).toContain('(y = A cos phi)');
    expect(pdf).not.toContain('cos ?');
    expect(pdf).not.toContain('? = 0.9');
    expect(pdf).toContain('(x_{k+1} = x_k - eta');
    expect(pdf).toContain('(T = 2 pi sqrt\\(L/g\\))');
    expect(pdf).toContain('([a, b; c, d])');
    expect(pdf).not.toContain('LaTeX:');
    expect(pdf).toContain('angle theta and coefficient eta');
    expect(pdf).toContain('>= 0.9');
  });

  it('overlays compatible A/B graphs on shared axes and skips incompatible ones', () => {
    const aSnapshot = { ...record.snapshots[0], id: 'a-run', side: 'a' as const, params: { length: 1 }, graphs: [graph] };
    const bSnapshot = {
      ...record.snapshots[0], id: 'b-run', side: 'b' as const, params: { length: 4 },
      graphs: [{ ...graph, series: [{ ...graph.series[0], data: graph.series[0].data.map((point) => ({ x: point.x, y: point.y * 2 })) }] }],
    };
    const comparison = {
      a: { length: 1 }, b: { length: 4 }, aLabel: 'Short', bLabel: 'Long', independent: ['length'], controlled: [],
      metrics: [], headline: 'Observed period difference.', limitations: [],
    };
    const compatible = pdfText({ ...record, kind: 'comparison', comparison, snapshots: [aSnapshot, bSnapshot] });
    expect(compatible).toContain('(Combined A/B comparison graphs)');
    expect(compatible).toContain('(Combined A/B: Archived trajectory)');
    expect(compatible).toContain('(A \\(Short\\): Run trace)');
    expect(compatible).toContain('(B \\(Long\\): Run trace)');
    expect(compatible).toContain('plotted on one shared scale');
    const incompatible = pdfText({
      ...record, kind: 'comparison', comparison,
      snapshots: [aSnapshot, { ...bSnapshot, graphs: [{ ...bSnapshot.graphs[0], yUnit: 'rad' }] }],
    });
    expect(incompatible).not.toContain('(Combined A/B: Archived trajectory)');
  });

  it('uses consistent tick precision and scientific notation for extreme graph ranges', () => {
    const unitGraph = { ...graph, id: 'unit', series: [{ name: 'Unit', color: '#38f', data: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }] };
    const pdf = pdfText({ ...record, snapshots: [{ ...record.snapshots[0], graphs: [unitGraph] }] });
    expect(pdf).toContain('(0.25)');
    expect(pdf).toContain('(0.75)');
    const tinyGraph = { ...graph, id: 'tiny', series: [{ name: 'Tiny', color: '#38f', data: [{ x: 0, y: 0 }, { x: 1e-5, y: 2e-5 }] }] };
    const tiny = pdfText({ ...record, snapshots: [{ ...record.snapshots[0], graphs: [tinyGraph] }] });
    expect(tiny).toMatch(/\([0-9]\.[0-9]+e-\d+\)/);
    expect(tiny).not.toMatch(/\b(?:NaN|Infinity)\b/);
  });

  it('states that no results exist for configuration-only entries and preserves limitations', () => {
    const pdf = pdfText({ ...record, snapshots: [], assumptions: ['No air resistance.'], comparison: undefined, kind: 'single' });
    expect(pdf).toContain('(Results summary)');
    expect(pdf).toContain('(No runs or measurements were saved for this entry.');
    expect(pdf).toContain('(Scientific limitations)');
    expect(pdf).toContain('(No measurements or plots were recorded for this entry.)');
    expect(pdf).toContain('deterministic model outputs from the saved snapshots');
  });
});

const graph = {
  id: 'archived-trajectory', title: 'Archived trajectory', xLabel: 'Time', yLabel: 'Angle', xUnit: 's', yUnit: 'deg',
  referenceX: 1, referenceLabel: 'Target time',
  series: [{ name: 'Run trace', color: '#38f', data: [{ x: 0, y: 25 }, { x: 1, y: 50 }, { x: 2, y: 75 }] }],
};
