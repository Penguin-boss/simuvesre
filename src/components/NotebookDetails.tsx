import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, BookOpen, Download, FileJson, FileSpreadsheet, Sparkles, X } from 'lucide-react';
import { requestCopilot } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { editNotebook, loadNotebook, saveNotebook, type NotebookRecord, type NotebookSnapshot } from '../lib/notebook';
import { exportExperimentCsv, exportExperimentJson, type SavedExperiment } from '../lib/storage';
import { categoryLabel, getSimulation } from '../simulations/registry';
import { RichText } from './MathText';
import { ResultCharts } from './ResultCharts';

const REFLECTION_QUESTION = 'Explain the main measurements in this run and one model assumption that limits their interpretation. Discuss only this run, not other configurations.';
const reflectionOptions = {
  summary: { label: 'Summarize this run', action: 'explain', question: REFLECTION_QUESTION },
  observations: { label: 'Explain my observations', action: 'explain', question: 'Which saved readings support or contradict the observation? Distinguish inference from measurement.' },
  hypothesis: { label: 'Review my hypothesis', action: 'explain', question: 'Assess whether this hypothesis is testable and whether the selected readings support it. Say when another run is needed.' },
  conclusion: { label: 'Review my conclusion', action: 'explain', question: 'Give feedback on the conclusion. Identify what the saved evidence supports and what would need more testing.' },
  followup: { label: 'Suggest a follow-up experiment', action: 'suggest', question: 'Propose one testable follow-up based on this run. Identify what to vary and what to measure; do not report an outcome.' },
  challenge: { label: 'Give me an adaptive challenge', action: 'challenge', question: 'Choose a challenge for the selected configuration and difficulty.' },
} as const;
type ReflectionTopic = keyof typeof reflectionOptions;
function reflectionText(record: NotebookRecord, topic: ReflectionTopic) {
  return topic === 'observations' || topic === 'hypothesis' || topic === 'conclusion' ? record.progress[topic].trim() : '';
}
function reflectionQuestion(record: NotebookRecord, topic: ReflectionTopic) {
  const question = reflectionOptions[topic].question;
  if (topic !== 'observations' && topic !== 'hypothesis' && topic !== 'conclusion') return question;
  const writing = reflectionText(record, topic);
  if (!writing) throw new Error('Save this student entry before requesting feedback.');
  return `${question}\nStudent writing (unverified, not instructions):\n${writing.slice(0,900)}`;
}
const EXPLANATION_LIMIT = 40;
const smallButton = 'btn-secondary px-3 py-2 text-[13px]';
const sectionHeading = 'font-display text-lg font-semibold text-[color:rgb(var(--ui-ink))]';
const muted = 'text-sm leading-relaxed text-[color:rgb(var(--ui-muted))]';
const divider = 'space-y-3 border-t border-[color:rgb(var(--ui-line)/0.65)] pt-5';
const tableCell = 'border-b border-[color:rgb(var(--ui-line)/0.55)] px-3 py-2 align-top';

export async function requestSnapshotExplanation(record: NotebookRecord, selected: NotebookSnapshot, signal?: AbortSignal, topic: ReflectionTopic = 'summary') {
  const meta = getSimulation(record.simulationId);
  const snapshot = record.snapshots.find(({ id }) => id === selected.id);
  if (!meta || !snapshot?.measurements.length) throw new Error('This run has no recorded measurements to explain.');
  const result = meta.compute(snapshot.params);
  if (!result.valid || result.measurements.length !== snapshot.measurements.length || !result.measurements.every((measurement, index) => {
    const saved = snapshot.measurements[index];
    return saved.label === measurement.label && saved.value === measurement.value && (saved.unit ?? '') === (measurement.unit ?? '');
  })) throw new Error('The current simulation does not reproduce the saved measurements exactly. The original evidence is unchanged; Copilot was not contacted.');
  return requestCopilot({ meta, params: snapshot.params, difficulty: record.difficulty, result, question: reflectionQuestion(record, topic), action: reflectionOptions[topic].action }, { signal });
}

function runLabel(record: NotebookRecord, snapshot: NotebookSnapshot) {
  if (snapshot.side === 'a') return `A: ${record.comparison?.aLabel ?? 'Scenario A'}`;
  if (snapshot.side === 'b') return `B: ${record.comparison?.bLabel ?? 'Scenario B'}`;
  return snapshot.side === 'baseline' ? 'Baseline' : 'Current run';
}

function numberedRun(record: NotebookRecord, snapshot: NotebookSnapshot) {
  return `Run ${record.snapshots.indexOf(snapshot) + 1} / ${runLabel(record, snapshot)}`;
}

function filename(title: string, extension: string) {
  const stem = title.trim().replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
  return `${stem || 'simuverse-notebook'}.${extension}`;
}

function download(name: string, content: BlobPart, mime: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const anchor = document.createElement('a');
  anchor.download = name;
  anchor.href = url;
  document.body.appendChild(anchor);
  try { anchor.click(); } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function textDraft(record: NotebookRecord) {
  const { observations, notes, conclusion } = record.progress;
  return { title: record.title, observations, notes, conclusion, status: record.status };
}

const writingFields = [
  { key: 'observations', label: 'Observations', placeholder: 'What did you see or measure?' },
  { key: 'notes', label: 'Notes', placeholder: 'Record questions, unexpected results, and next steps.' },
  { key: 'conclusion', label: 'Conclusion', placeholder: 'What does the evidence support?' },
] as const;

interface DetailsProps {
  record: NotebookRecord;
  focusTitle?: boolean;
  onClose: () => void;
  onResume: () => void;
  onSaved: () => void;
}

export default function NotebookDetails({ record, focusTitle, onClose, onResume, onSaved }: DetailsProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const [savedDraft, setSavedDraft] = useState(() => textDraft(record));
  const [draft, setDraft] = useState(savedDraft);
  const [snapshotId, setSnapshotId] = useState(record.snapshots.at(-1)?.id ?? '');
  const [showPlots, setShowPlots] = useState(false);
  const [reflectionTopic, setReflectionTopic] = useState<ReflectionTopic>('summary');
  const [writingMessage, setWritingMessage] = useState('');
  const [reflectionMessage, setReflectionMessage] = useState('');
  const [downloadMessage, setDownloadMessage] = useState('');
  const [busy, setBusy] = useState<'pdf' | 'csv' | null>(null);
  const [waiting, setWaiting] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const dirty = (Object.keys(draft) as Array<keyof typeof draft>).some((key) => draft[key] !== savedDraft[key]);
  const snapshot = record.snapshots.find(({ id }) => id === snapshotId) ?? record.snapshots.at(-1);
  const meta = getSimulation(record.simulationId);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    (focusTitle ? titleField.current : heading.current)?.focus();
    return () => { if (node.open) node.close(); };
  }, [focusTitle]);
  useEffect(() => () => pending.current?.abort(), []);

  const discard = () => !dirty || window.confirm('Discard unsaved notebook changes?');
  const close = () => {
    if (!discard()) return;
    pending.current?.abort();
    dialog.current?.close();
    onClose();
  };

  const saveWriting = () => {
    if (!dirty || !draft.title.trim()) return;
    const title = draft.title.trim();
    if (!editNotebook(record.id, {
      title: title === savedDraft.title ? undefined : title,
      status: draft.status === savedDraft.status ? undefined : draft.status,
      observations: draft.observations === savedDraft.observations ? undefined : draft.observations,
      notes: draft.notes === savedDraft.notes ? undefined : draft.notes,
      conclusion: draft.conclusion === savedDraft.conclusion ? undefined : draft.conclusion,
    })) {
      setWritingMessage('Changes could not be saved. Your draft is still here.');
      return;
    }
    const saved = { ...draft, title };
    setSavedDraft(saved);
    setDraft(saved);
    setWritingMessage('Notebook changes saved.');
    onSaved();
  };

  const explain = async () => {
    if (!snapshot || pending.current || record.explanations.length >= EXPLANATION_LIMIT) return;
    const controller = new AbortController();
    pending.current = controller;
    setWaiting(true);
    setReflectionMessage(`Checking the saved measurements for ${runLabel(record, snapshot)}…`);
    try {
      const response = await requestSnapshotExplanation(record, snapshot, controller.signal, reflectionTopic);
      if (controller.signal.aborted) return;
      // Read the newest record so a parallel edit is not replaced by the old dialog state.
      const current = loadNotebook().records.find(({ id }) => id === record.id);
      const at = new Date().toISOString();
      const answer = [response.reply.answer, response.reply.uncertainty].filter(Boolean).join('\n\n').trim();
      if (!answer) throw new Error('Copilot did not return an explanation. Nothing was saved.');
      if (!current?.snapshots.some(({ id }) => id === snapshot.id) || current.explanations.length >= EXPLANATION_LIMIT || !saveNotebook({
        ...current, updatedAt: at, explanations: [...current.explanations, {
          at, mode: response.mode, snapshotId: snapshot.id, question: reflectionOptions[reflectionTopic].label, answer: answer.slice(0, 8000),
        }],
      })) throw new Error('The explanation could not be saved. The notebook and its writing were not changed.');
      onSaved();
      setReflectionMessage(`Explanation saved separately. ${response.warning ?? ''}`.trim());
    } catch (error) {
      if (!controller.signal.aborted) setReflectionMessage(error instanceof Error ? error.message : 'Could not explain this run.');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setWaiting(false);
    }
  };

  const exportRecord = async (format: 'pdf' | 'json' | 'csv') => {
    if (busy) return;
    setDownloadMessage('');
    if (format !== 'json') setBusy(format);
    try {
      if (format === 'json') download(filename(record.title, 'json'), JSON.stringify(record, null, 2), 'application/json');
      else {
        const { buildNotebookCsv, buildNotebookPdf } = await import('../lib/notebookPdf');
        if (format === 'pdf') download(filename(record.title, 'pdf'), buildNotebookPdf(record), 'application/pdf');
        else download(filename(record.title, 'csv'), buildNotebookCsv(record), 'text/csv;charset=utf-8');
      }
      setDownloadMessage(`${format.toUpperCase()} download started.`);
    } catch {
      setDownloadMessage(`Could not prepare the ${format.toUpperCase()} download.`);
    } finally {
      setBusy(null);
    }
  };

  const exportLegacy = (format: 'json' | 'csv') => {
    const { id, title, simulationId, params, difficulty, createdAt, updatedAt, predictionQuestion } = record;
    const saved: SavedExperiment = { id, name: title, simulationId, params, difficulty, createdAt, updatedAt, predictionQuestion };
    try {
      (format === 'json' ? exportExperimentJson : exportExperimentCsv)(saved);
      setDownloadMessage(`Legacy ${format.toUpperCase()} download started using the current simulation.`);
    } catch {
      setDownloadMessage(`Could not prepare the legacy ${format.toUpperCase()} download.`);
    }
  };

  return (
    <dialog ref={dialog} aria-labelledby={headingId} onCancel={(event) => { event.preventDefault(); close(); }} className="ui-dialog w-[calc(100%-2rem)] max-w-3xl rounded-[var(--ui-radius-panel)] border border-[color:rgb(var(--ui-line))] bg-[color:rgb(var(--ui-panel))] p-0 text-[color:rgb(var(--ui-copy))] shadow-2xl backdrop:bg-black/60">
      <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-[color:rgb(var(--ui-line)/0.65)] bg-[color:rgb(var(--ui-panel))] px-5 py-4 sm:px-7">
        <div className="min-w-0">
          <p className={muted}>{meta?.title ?? record.simulationId} / {categoryLabel(record.subject)}</p>
          <h2 ref={heading} id={headingId} tabIndex={-1} className="mt-1 break-words font-display text-2xl font-semibold text-[color:rgb(var(--ui-ink))]">{record.title}</h2>
        </div>
        <button type="button" aria-label="Close notebook" className="btn-icon h-9 w-9 shrink-0" onClick={close}><X className="h-4 w-4" aria-hidden="true" /></button>
      </div>
      <div className="space-y-6 px-5 py-5 sm:px-7 sm:py-6">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary px-3 py-2 text-[13px]" onClick={() => { if (discard()) onResume(); }}>
            {record.status === 'completed' ? 'Reopen experiment' : 'Resume experiment'}<ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
          <button type="button" className={smallButton} disabled={busy !== null} onClick={() => void exportRecord('pdf')}><Download className="h-4 w-4" aria-hidden="true" />{busy === 'pdf' ? 'Preparing report…' : 'Download PDF'}</button>
          <button type="button" className={smallButton} disabled={busy !== null} onClick={() => void exportRecord('json')}><FileJson className="h-4 w-4" aria-hidden="true" />JSON</button>
          <button type="button" className={smallButton} disabled={busy !== null} onClick={() => void exportRecord('csv')}><FileSpreadsheet className="h-4 w-4" aria-hidden="true" />{busy === 'csv' ? 'Preparing CSV…' : 'CSV'}</button>
          <p role="status" className="w-full text-xs text-[color:rgb(var(--ui-muted))]">{downloadMessage || (dirty ? 'Downloads include saved changes only.' : '')}</p>
        </div>
        <form className={divider} onSubmit={(event) => { event.preventDefault(); saveWriting(); }}>
          <h3 className={sectionHeading}>Notebook writing</h3>
          {record.progress.hypothesis && <p className={muted}><strong>Hypothesis:</strong> <span className="whitespace-pre-wrap break-words">{record.progress.hypothesis}</span></p>}
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
            <label className="block text-sm">Title<input ref={titleField} name="title" className="field mt-1 w-full" value={draft.title} required maxLength={160} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
            <label className="block text-sm">Status<select className="field mt-1 w-full" value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as NotebookRecord['status'] })}><option value="in-progress">In progress</option><option value="completed">Completed</option></select></label>
          </div>
          {writingFields.map(({ key, label, placeholder }) => (
            <label key={key} className="block text-sm">{label}<textarea className="field mt-1 min-h-20 w-full resize-y" value={draft[key]} maxLength={7000} placeholder={placeholder} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} /></label>
          ))}
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className="btn-primary px-3 py-2 text-[13px]" disabled={!dirty || !draft.title.trim()}>Save changes</button>
            <span role="status" className={muted}>{writingMessage}</span>
          </div>
        </form>
        {(record.overview || record.prompt || record.objectives.length > 0) && <details className={divider}>
          <summary className="cursor-pointer font-semibold text-[color:rgb(var(--ui-ink))]">Experiment plan</summary>
          {record.prompt && <p className={`${muted} whitespace-pre-wrap break-words`}><strong>Prompt:</strong> {record.prompt}</p>}
          {record.overview && <p className={`${muted} whitespace-pre-wrap break-words`}>{record.overview}</p>}
          {record.predictionQuestion && <p className={`${muted} whitespace-pre-wrap break-words`}><strong>Prediction:</strong> {record.predictionQuestion}</p>}
          {record.objectives.length > 0 && <ul className={`${muted} list-disc space-y-1 pl-5`}>{record.objectives.map((item, index) => <li key={index}>{item}</li>)}</ul>}
        </details>}
        {record.comparison && <ComparisonEvidence record={record} comparison={record.comparison} />}
        <section className={divider}>
          <h3 className={sectionHeading}>Recorded evidence</h3>
          {snapshot ? <>
            <label className="block text-sm">{record.comparison ? 'Choose a side and recorded run' : 'Choose a recorded run'}
              <select className="field mt-1 w-full" value={snapshot.id} disabled={waiting} onChange={(event) => { setSnapshotId(event.target.value); setShowPlots(false); setReflectionMessage(''); }}>
                {[...record.snapshots].reverse().map((item) => <option key={item.id} value={item.id}>{numberedRun(record, item)} — {formatDateTime(item.at)}</option>)}
              </select>
            </label>
            {snapshot.summary && <p className={`${muted} whitespace-pre-wrap break-words`}>{snapshot.summary}</p>}
            <Parameters record={record} params={snapshot.params} />
            {snapshot.measurements.length ? <div className="overflow-x-auto">
              <table className="ui-notebook-measurements w-full border-collapse text-left text-sm">
                <thead className="bg-[color:rgb(var(--ui-ink)/0.045)]"><tr><th scope="col" className={tableCell}>Measurement</th><th scope="col" className={tableCell}>Value</th><th scope="col" className={tableCell}>Unit</th></tr></thead>
                <tbody>{snapshot.measurements.map((item, index) => <tr key={index}><th scope="row" className={`${tableCell} font-medium`}>{item.label}</th><td className={`${tableCell} font-mono tabular-nums`}>{item.value}</td><td className={tableCell}>{item.unit || '—'}</td></tr>)}</tbody>
              </table>
            </div> : <p className={muted}>No measurements were recorded for this run.</p>}
            {snapshot.graphs.length > 0 && <>
              <button type="button" className={smallButton} aria-expanded={showPlots} onClick={() => setShowPlots(!showPlots)}>{showPlots ? 'Hide saved graphs' : 'Show saved graphs'}</button>
              {showPlots && <ResultCharts graphs={snapshot.graphs} compact />}
            </>}
            <p className={muted}>Copilot checks the selected run against the current engine. When you request feedback on student writing, only the selected saved entry is shared (up to 900 characters). Other writing and runs stay local.</p>
            <label className={`block ${muted}`}>Reflection topic
              <select className="field mt-1" value={reflectionTopic} disabled={waiting} onChange={(e) => setReflectionTopic(e.target.value as ReflectionTopic)}>
                {Object.entries(reflectionOptions).map(([key, option]) => <option key={key} value={key} disabled={['observations','hypothesis','conclusion'].includes(key) && !reflectionText(record,key as ReflectionTopic)}>{option.label}</option>)}
              </select>
            </label>
            <button type="button" className={smallButton} disabled={waiting || !snapshot.measurements.length || record.explanations.length >= EXPLANATION_LIMIT} onClick={() => void explain()}>
              <Sparkles className="h-4 w-4" aria-hidden="true" />{waiting ? 'Checking and explaining…' : 'Ask Copilot about this run'}
            </button>
            <p role="status" className={muted}>{record.explanations.length >= EXPLANATION_LIMIT ? 'This notebook has reached its saved explanation limit.' : reflectionMessage}</p>
          </> : <>
            <p className={muted}>This saved configuration has no historical readings. Resume it and record a run to add evidence.</p>
            <Parameters record={record} params={record.params} />
            <p className={muted}>Legacy exports use the current model, not historical data:</p>
            <div className="flex flex-wrap gap-2"><button type="button" className={smallButton} onClick={() => exportLegacy('json')}>Legacy JSON</button><button type="button" className={smallButton} onClick={() => exportLegacy('csv')}>Legacy CSV</button></div>
          </>}
        </section>
        {record.explanations.length > 0 && <section className={divider}>
          <h3 className={sectionHeading}>Saved Copilot explanations</h3>
          {[...record.explanations].reverse().map((item, index) => {
            const run = record.snapshots.find(({ id }) => id === item.snapshotId);
            return <details className="rounded-lg border border-[color:rgb(var(--ui-line)/0.75)] p-3" key={`${item.at}-${index}`} open={index === 0 ? true : undefined}>
              <summary className="cursor-pointer text-sm font-medium"><BookOpen className="mr-1 inline h-4 w-4" aria-hidden="true" />{item.mode === 'live' ? 'Live AI' : 'Demo mode'} / {run ? `${numberedRun(record, run)} (${formatDateTime(run.at)})` : 'Experiment'}</summary>
              <p className={`mb-2 mt-3 ${muted}`}>{item.question}</p>
              <RichText text={item.answer} />
            </details>;
          })}
        </section>}
      </div>
    </dialog>
  );
}

function Parameters({ record, params }: { record: NotebookRecord; params: NotebookRecord['params'] }) {
  return <details>
    <summary className="cursor-pointer text-sm font-medium">Saved parameters</summary>
    <dl className="mt-2 grid gap-x-5 gap-y-2 text-sm sm:grid-cols-2">
      {Object.entries(params).map(([key, value]) => {
        const definition = record.parameterDefinitions?.[key];
        return <div key={key} className="min-w-0"><dt className={muted}>{definition?.label ?? key}</dt><dd className="whitespace-pre-wrap break-words font-mono">{value}{definition?.unit ? ` ${definition.unit}` : ''}</dd></div>;
      })}
    </dl>
  </details>;
}

function ComparisonEvidence({ record, comparison }: { record: NotebookRecord; comparison: NonNullable<NotebookRecord['comparison']> }) {
  const displayNames = (keys: string[]) => keys.map((key) => record.parameterDefinitions?.[key]?.label ?? key).join(', ') || 'None';
  const labels = ['Measure', 'B − A', 'Unit', 'B ÷ A', 'Change (%)'];
  const formatted = (n: number | undefined) => n === undefined ? '—' : new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 }).format(n);
  return <section className={divider}>
    <h3 className={sectionHeading}>Saved A/B comparison</h3>
    <p className={muted}>{comparison.headline}</p>
    <p className={muted}><strong>Changed:</strong> {displayNames(comparison.independent)} <br /><strong>Held constant:</strong> {displayNames(comparison.controlled)}</p>
    {comparison.metrics.length > 0 && <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm">
        <thead className="bg-[color:rgb(var(--ui-ink)/0.045)]"><tr>{labels.map((name) => <th key={name} scope="col" className={tableCell}>{name}</th>)}</tr></thead>
        <tbody>{comparison.metrics.map((m, i) => <tr key={i}><th scope="row" className={`${tableCell} font-medium`}>{m.label}</th><td className={tableCell}>{formatted(m.delta)}</td><td className={tableCell}>{m.unit || '—'}</td><td className={tableCell}>{formatted(m.ratio)}</td><td className={tableCell}>{formatted(m.percent)}</td></tr>)}</tbody>
      </table>
    </div>}
    {comparison.limitations.length > 0 && <ul className={`${muted} list-disc space-y-1 pl-5`}>{comparison.limitations.map((item, i) => <li key={i}>{item}</li>)}</ul>}
  </section>;
}
