import { useCallback, useEffect, useRef, useState } from 'react';
import { loadNotebookRecord, saveNotebook, type NotebookRecord } from './notebook';

export const NOTEBOOK_SAVE_DELAY = 400;
type Edit = (record: NotebookRecord | null) => NotebookRecord | null;
type SaveStatus = 'idle' | 'pending' | 'saved' | 'error';

export function notebookSearch(search: string, id: string): string {
  const query = new URLSearchParams(search);
  query.set('notebook', id);
  return `?${query.toString()}`;
}

export function routeNotebookId(search: string, stateId: string | undefined) {
  return new URLSearchParams(search).get('notebook') ?? stateId ?? null;
}

export function readRouteNotebook(id: string | null, simulationId: string, kind: NotebookRecord['kind']) {
  const record = id ? loadNotebookRecord(id) : null;
  return record?.simulationId === simulationId && record.kind === kind ? record : null;
}

/** Coalesces slider drags into a stable run; text edits update in memory immediately. */
export function useNotebookAutosave(initial: NotebookRecord | null, pathname: string) {
  const [record, setRecord] = useState(initial);
  const [status, setStatus] = useState<SaveStatus>(initial ? 'saved' : 'idle');
  const current = useRef(initial);
  const pending = useRef<Edit | null>(null);
  const dirty = useRef(false);
  const mounted = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const browserKey = useRef(typeof window === 'undefined' ? undefined : window.history?.state?.key);
  const attach = useCallback((id: string) => {
    // Preserve the active workspace and Router history state when attaching
    // a durable ID. Regular route navigation still mounts a new session.
    if (window.location.pathname !== pathname || window.history.state?.key !== browserKey.current) return;
    const search = notebookSearch(window.location.search, id);
    if (search !== window.location.search) window.history.replaceState(window.history.state, '', `${pathname}${search}${window.location.hash}`);
  }, [pathname]);

  const apply = useCallback((edit: Edit, repaint = true) => {
    try {
      const before = current.current;
      const after = edit(before);
      if (after && after !== before) {
        current.current = { ...after, updatedAt: new Date().toISOString() };
        dirty.current = true;
        if (repaint) {
          setRecord(current.current);
          setStatus('pending');
        }
      }
      return true;
    } catch {
      if (repaint) setStatus('error');
      return false;
    }
  }, []);

  const settle = useCallback((repaint = true) => {
    const edit = pending.current;
    pending.current = null;
    return !edit || apply(edit, repaint);
  }, [apply]);

  const flush = useCallback((repaint = true, updateUrl = true) => {
    clearTimeout(timer.current);
    const valid = settle(repaint);
    const next = current.current;
    if (!next || !dirty.current) {
      if (valid && repaint) setStatus(next ? 'saved' : 'idle');
      return valid;
    }
    const saved = saveNotebook(next);
    if (saved) {
      dirty.current = false;
      if (updateUrl) attach(next.id);
    }
    if (repaint) setStatus(saved && valid ? 'saved' : 'error');
    return saved && valid;
  }, [attach, settle]);

  const schedule = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush(), NOTEBOOK_SAVE_DELAY);
  }, [flush]);

  const queueRun = useCallback((edit: Edit) => {
    pending.current = edit;
    setStatus('pending');
    schedule();
  }, [schedule]);

  const update = useCallback((edit: Edit, immediate = false) => {
    if (!apply(edit)) return false;
    if (immediate) return flush();
    if (dirty.current) schedule();
    return true;
  }, [apply, flush, schedule]);

  useEffect(() => {
    mounted.current = true;
    if (initial) attach(initial.id);
    const onPageHide = () => { flush(false); };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      mounted.current = false;
      window.removeEventListener('pagehide', onPageHide);
      // Strict Mode replays effects on the same live workspace. Don't mark
      // its pending save as flushed without a URL or indicator in that replay.
      queueMicrotask(() => { if (!mounted.current) flush(false, false); });
    };
  }, [attach, flush, initial]);

  return { record, status, current, queueRun, settle, flush, update };
}
