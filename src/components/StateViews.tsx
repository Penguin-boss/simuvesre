import { Component, type ReactNode } from 'react';
import { LoaderCircle, RotateCcw, TriangleAlert } from 'lucide-react';

export function RouteFallback({ label = 'Loading workspace…' }: { label?: string }) {
  return (
    <div className="flex min-h-[52vh] flex-col items-center justify-center gap-3 px-4 py-16 text-center" role="status" aria-live="polite">
      <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-[color:rgb(var(--ui-accent)/0.25)] bg-[color:rgb(var(--ui-accent)/0.1)] text-[color:rgb(var(--ui-accent))]">
        <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />
      </span>
      <p className="text-sm font-medium text-[color:rgb(var(--ui-copy))]">{label}</p>
    </div>
  );
}

interface BoundaryProps { children: ReactNode }
interface BoundaryState { failed: boolean }

/** Keeps a failed lazy route chunk from blanking the whole application. */
export class AppErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error): void {
    console.error('Route render failed:', error.message);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="mx-auto flex min-h-[52vh] max-w-xl flex-col items-center justify-center px-4 py-16 text-center" role="alert">
        <span className="flex h-11 w-11 items-center justify-center rounded-lg border border-[color:rgb(var(--ui-warn)/0.25)] bg-[color:rgb(var(--ui-warn)/0.1)] text-[color:rgb(var(--ui-warn))]">
          <TriangleAlert className="h-5 w-5" aria-hidden="true" />
        </span>
        <h1 className="mt-4 font-display text-xl font-semibold text-[color:rgb(var(--ui-ink))]">This workspace could not be loaded</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-[color:rgb(var(--ui-muted))]">
          A page module failed to load. Check your connection and reload; your saved notebook stays in this browser.
        </p>
        <button type="button" className="btn-primary mt-5" onClick={() => window.location.reload()}>
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          Reload page
        </button>
      </div>
    );
  }
}
