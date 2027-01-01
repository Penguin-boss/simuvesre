import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, BookOpen, Clock, Copy, FlaskConical, Pencil, Search, Sparkles, Trash2 } from 'lucide-react';
import { SimIcon } from '../components/icons';
import { RouteFallback } from '../components/StateViews';
import { cn, formatDateTime, truncate } from '../lib/format';
import { deleteNotebook, duplicateNotebook, loadNotebook, notebookRoute, queryNotebook, type NotebookRecord } from '../lib/notebook';
import { categoryLabel, DIFFICULTY_LABELS, getSimulation } from '../simulations/registry';

const FILTER_DEFAULTS = { query: '', simulationId: '', subject: '', status: '', sort: 'updated' as 'created' | 'updated' };
const NotebookDetails = lazy(() => import('../components/NotebookDetails'));

const accent = 'text-[color:rgb(var(--ui-accent))]';
const ink = 'text-[color:rgb(var(--ui-ink))]';
const muted = 'text-[color:rgb(var(--ui-muted))]';
const field = 'field mt-1 h-10 w-full py-2 text-[13px]';

export default function MyExperiments() {
  const navigate = useNavigate();
  const [store, setStore] = useState(loadNotebook);
  const [filters, setFilters] = useState(FILTER_DEFAULTS);
  const [selection, setSelection] = useState<{ id: string; focusTitle: boolean } | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const { records, skipped, storageError } = store;
  const selected = records.find((entry) => entry.id === selection?.id);

  const filtered = useMemo(() => queryNotebook(records, filters), [records, filters]);
  const simulations = useMemo(() => [...new Set(records.map(({ simulationId }) => simulationId))]
    .map((id) => ({ id, label: getSimulation(id)?.title ?? id })).sort((a, b) => a.label.localeCompare(b.label)), [records]);
  const subjects = useMemo(() => [...new Set(records.map(({ subject }) => subject))]
    .map((id) => ({ id, label: categoryLabel(id) })).sort((a, b) => a.label.localeCompare(b.label)), [records]);

  useEffect(() => {
    if (!message) return;
    const timeout = window.setTimeout(() => setMessage(null), message.error ? 7000 : 3200);
    return () => window.clearTimeout(timeout);
  }, [message]);

  const refresh = () => setStore(loadNotebook());
  const resume = (record: NotebookRecord) => {
    const route = notebookRoute(record);
    if (!route) { setMessage({ text: 'This notebook entry could not be reopened.', error: true }); return; }
    navigate(route.path, { state: route.state });
  };
  const duplicate = (record: NotebookRecord) => {
    const copy = duplicateNotebook(record.id);
    refresh();
    if (!copy) { setMessage({ text: 'The notebook entry could not be duplicated.', error: true }); return; }
    setMessage({ text: `Duplicated as “${copy.title}”.` });
  };
  const remove = (record: NotebookRecord) => {
    if (!window.confirm(`Delete “${record.title}” and its saved measurements and writing from this browser? This cannot be undone.`)) return;
    const success = deleteNotebook(record.id);
    refresh();
    setMessage(success ? { text: 'Notebook entry deleted.' } : { text: 'The notebook entry could not be deleted.', error: true });
  };
  const updateFilter = <Key extends keyof typeof FILTER_DEFAULTS>(key: Key, value: (typeof FILTER_DEFAULTS)[Key]) =>
    setFilters((current) => ({ ...current, [key]: value }));
  const isFiltered = Boolean(filters.query.trim() || filters.simulationId || filters.subject || filters.status);

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-10 sm:px-6 lg:px-8 lg:py-14">
      <header className="flex flex-col justify-between gap-5 lg:flex-row lg:items-end">
        <div className="min-w-0">
          <p className="eyebrow">My Experiments</p>
          <h1 className={`ui-heading mt-2 break-words font-display font-semibold tracking-tight ${ink}`}>Lab notebook</h1>
          <p className={`mt-3 max-w-xl text-sm leading-relaxed ${muted}`}>Resume an experiment, revisit your evidence, or download a lab report. Your notebook is stored in this browser.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/studio" className="btn-primary px-4 py-2.5 text-[13px]"><Sparkles className="h-4 w-4" aria-hidden="true" /> Launch AI Studio</Link>
          <Link to="/library" className="btn-secondary px-4 py-2.5 text-[13px]">Browse simulations</Link>
        </div>
      </header>

      {(storageError || skipped > 0) && <div role="alert" className={`mt-5 rounded-lg border border-[color:rgb(var(--ui-warn)/0.35)] bg-[color:rgb(var(--ui-warn)/0.07)] px-4 py-3 text-sm ${ink}`}>
        {storageError && <p>Notebook storage could not be read. Browser storage may be disabled or damaged.</p>}
        {skipped > 0 && <p>{skipped} unreadable saved {skipped === 1 ? 'entry was' : 'entries were'} skipped.</p>}
      </div>}

      {records.length > 0 && <section aria-label="Find notebook entries" className="glass mt-8 p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-[minmax(15rem,1.5fr)_repeat(4,minmax(0,1fr))]">
          <label className={`block min-w-0 text-xs ${muted}`}>Search
            <span className="relative block"><Search className="pointer-events-none absolute left-3 top-[calc(50%+2px)] h-4 w-4 -translate-y-1/2" aria-hidden="true" />
              <input type="search" value={filters.query} onChange={(event) => updateFilter('query', event.target.value)} placeholder="Search title, subject, or concept" className={`${field} pl-9`} />
            </span>
          </label>
          <label className={`block min-w-0 text-xs ${muted}`}>Simulation
            <select className={field} value={filters.simulationId} onChange={(event) => updateFilter('simulationId', event.target.value)}><option value="">All simulations</option>{simulations.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select>
          </label>
          <label className={`block min-w-0 text-xs ${muted}`}>Subject
            <select className={field} value={filters.subject} onChange={(event) => updateFilter('subject', event.target.value)}><option value="">All subjects</option>{subjects.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select>
          </label>
          <label className={`block min-w-0 text-xs ${muted}`}>Status
            <select className={field} value={filters.status} onChange={(event) => updateFilter('status', event.target.value)}><option value="">All statuses</option><option value="in-progress">In progress</option><option value="completed">Completed</option></select>
          </label>
          <label className={`block min-w-0 text-xs ${muted}`}>Sort by
            <select className={field} value={filters.sort} onChange={(event) => updateFilter('sort', event.target.value === 'created' ? 'created' : 'updated')}><option value="updated">Recently modified</option><option value="created">Recently created</option></select>
          </label>
        </div>
        <div className={`mt-3 flex flex-wrap items-center justify-between gap-2 text-xs ${muted}`}>
          <p aria-live="polite">Showing {filtered.length} of {records.length} notebook {records.length === 1 ? 'entry' : 'entries'}</p>
          {isFiltered && <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => setFilters({ ...FILTER_DEFAULTS, sort: filters.sort })}>Clear filters</button>}
        </div>
      </section>}

      {records.length === 0 ? (
        <section className="glass mt-8 flex flex-col items-center px-6 py-14 text-center">
          <span className={`flex h-12 w-12 items-center justify-center rounded-lg bg-[color:rgb(var(--ui-accent)/0.09)] ${accent}`}><FlaskConical className="h-6 w-6" aria-hidden="true" /></span>
          <h2 className={`mt-4 font-display text-2xl font-semibold ${ink}`}>{storageError ? 'Notebook unavailable' : 'No notebook entries yet'}</h2>
          {!storageError && <p className={`mt-2 max-w-md text-sm ${muted}`}>Save an experiment from the lab or AI Studio to start collecting measurements and writing observations.</p>}
          <Link to="/library" className="btn-primary mt-5 px-4 py-2.5 text-[13px]">Choose a simulation <ArrowRight className="h-4 w-4" aria-hidden="true" /></Link>
        </section>
      ) : filtered.length === 0 ? (
        <section className="glass mt-5 p-8 text-center">
          <h2 className={`font-display text-xl font-semibold ${ink}`}>No matching notebook entries</h2>
          <p className={`mt-2 text-sm ${muted}`}>Try another search or clear a filter.</p>
        </section>
      ) : (
        <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((record) => {
            const meta = getSimulation(record.simulationId);
            const completed = record.status === 'completed';
            return <article key={record.id} className="flex min-w-0 flex-col gap-3 rounded-lg border border-[color:rgb(var(--ui-line)/0.65)] bg-[color:rgb(var(--ui-panel))] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={`inline-flex min-w-0 items-center gap-2 text-xs font-semibold ${accent}`}>
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[color:rgb(var(--ui-accent)/0.1)]">{meta ? <SimIcon name={meta.icon} className="h-3.5 w-3.5" /> : <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />}</span>
                  {meta?.title ?? record.simulationId}
                </span>
                <span className={cn('rounded-full border px-2 py-0.5 text-xs', completed ? 'border-[color:rgb(var(--ui-success)/0.3)] text-[color:rgb(var(--ui-success))]' : 'border-[color:rgb(var(--ui-line))] ' + muted)}>{completed ? 'Completed' : 'In progress'}</span>
              </div>
              <div>
                <h2 className={`break-words font-display text-lg font-semibold ${ink}`}>{record.title}</h2>
                <p className={`mt-1 flex flex-wrap gap-x-3 text-xs ${muted}`}><span>{categoryLabel(record.subject)}</span><span>{DIFFICULTY_LABELS[record.difficulty]}</span><span>{record.kind === 'comparison' ? 'A/B comparison' : 'Single experiment'}</span></p>
              </div>
              {(record.prompt || record.overview) && <p className={`break-words text-sm leading-relaxed ${muted}`}>{truncate(record.prompt || record.overview, 155)}</p>}
              <div className={`mt-auto flex flex-wrap gap-x-3 gap-y-1 text-xs ${muted}`}>
                <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" aria-hidden="true" /> {filters.sort === 'created' ? `Created ${formatDateTime(record.createdAt)}` : `Updated ${formatDateTime(record.updatedAt)}`}</span>
                <span>{record.snapshots.length ? `${record.snapshots.length} saved ${record.snapshots.length === 1 ? 'run' : 'runs'}` : 'Configuration only'}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 border-t border-[color:rgb(var(--ui-line)/0.55)] pt-3">
                <button type="button" className="btn-primary px-3 py-2 text-[13px]" onClick={() => resume(record)}>{completed ? 'Reopen experiment' : 'Resume experiment'}<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" /></button>
                <button type="button" className="btn-secondary px-3 py-2 text-[13px]" aria-haspopup="dialog" onClick={() => setSelection({ id: record.id, focusTitle: false })}><BookOpen className="h-3.5 w-3.5" aria-hidden="true" /> Open notebook</button>
                <button type="button" className="btn-icon h-9 w-9" aria-haspopup="dialog" onClick={() => setSelection({ id: record.id, focusTitle: true })} aria-label={`Rename ${record.title}`} title="Rename"><Pencil className="h-3.5 w-3.5" aria-hidden="true" /></button>
                <button type="button" className="btn-icon h-9 w-9" onClick={() => duplicate(record)} aria-label={`Duplicate ${record.title}`} title="Duplicate"><Copy className="h-3.5 w-3.5" aria-hidden="true" /></button>
                <button type="button" className="btn-icon h-9 w-9 text-[color:rgb(var(--ui-danger))] hover:bg-[color:rgb(var(--ui-danger)/0.1)]" onClick={() => remove(record)} aria-label={`Delete ${record.title}`} title="Delete"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></button>
              </div>
            </article>;
          })}
        </div>
      )}

      {selected && (
        <Suspense fallback={<div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60"><div className="panel px-5 py-4"><RouteFallback label="Loading notebook…" /></div></div>}>
          <NotebookDetails key={selected.id} record={selected} focusTitle={selection?.focusTitle} onSaved={refresh} onClose={() => setSelection(null)} onResume={() => resume(selected)} />
        </Suspense>
      )}
      {message && <div role={message.error ? 'alert' : 'status'} className={`fixed bottom-5 left-1/2 z-[110] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 rounded-lg border border-[color:rgb(var(--ui-line))] bg-[color:rgb(var(--ui-panel))] px-4 py-3 text-center text-sm ${ink}`}>{message.text}</div>}
    </div>
  );
}
