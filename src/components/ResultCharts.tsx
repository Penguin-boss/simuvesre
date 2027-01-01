import { memo, useMemo } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { GraphSpec } from '../simulations/types';
import { cn } from '../lib/format';
import { COLORS } from './renderers/canvas';

// Map the existing series families at render time; historical notebook data
// and exported colors remain intact.
const seriesPalette: Readonly<Record<string, string>> = {
  '#22d3ee': COLORS.accent,
  '#8b5cf6': COLORS.violet,
  '#34d399': COLORS.success,
  '#f59e0b': COLORS.warning,
};
const colorFor = (series: GraphSpec['series'][number]) => seriesPalette[series.color.toLowerCase()] ?? series.color;
const isDashed = (series: GraphSpec['series'][number]) => series.dashed || series.color.toLowerCase() === '#8b5cf6';

type Row = Record<string, number | null>;

function chartRows(graph: GraphSpec, series: GraphSpec['series'][number]): Row[] {
  const rows: Row[] = [];
  for (const pt of series.data) {
    if (!Number.isFinite(pt.x)) continue;
    if (pt.breakBefore) rows.push({ x: pt.x, [series.name]: null });
    rows.push({ x: pt.x, [series.name]: Number.isFinite(pt.y) && (graph.yCap === undefined || Math.abs(pt.y) <= graph.yCap) ? pt.y : null });
  }
  return rows;
}

function mergeSeries(graph: GraphSpec): Row[] {
  const rows = new Map<number, Row>();
  for (const series of graph.series) {
    for (const pt of series.data) {
      if (!Number.isFinite(pt.x)) continue;
      let row = rows.get(pt.x);
      if (!row) {
        row = { x: pt.x };
        rows.set(pt.x, row);
      }
      row[series.name] = Number.isFinite(pt.y) && (graph.yCap === undefined || Math.abs(pt.y) <= graph.yCap) ? pt.y : null;
    }
  }
  return [...rows.values()].sort((a, b) => (a.x as number) - (b.x as number));
}

function tickFormat(value: number): string {
  const abs = Math.abs(value);
  if (abs === 0) return '0';
  if (abs >= 100000) return value.toExponential(1).replace('e+', 'e');
  if (abs >= 10000) return `${(value / 1000).toFixed(0)}k`;
  if (abs >= 100) return value.toFixed(0);
  if (abs >= 10) return value.toFixed(1).replace(/\.0$/, '');
  if (abs >= 1) return value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return value.toPrecision(2);
}

function tooltipFormat(value: number | string): string {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return String(value);
  const abs = Math.abs(n);
  if (abs !== 0 && (abs < 0.001 || abs >= 100000)) return n.toExponential(3);
  return n.toFixed(abs >= 100 ? 1 : 3).replace(/\.?0+$/, '') || '0';
}

const GraphCard = memo(function GraphCard({ graph, height, single }: { graph: GraphSpec; height: number; single: boolean }) {
  const data = useMemo(() => mergeSeries(graph), [graph]);
  const lines = useMemo(() => graph.series.map((series) => chartRows(graph, series)), [graph]);
  const hasSeries = data.some((row) => graph.series.some((series) => typeof row[series.name] === 'number'));
  return (
    <figure className="ui-result-graph min-w-0 border-t border-[color:rgb(var(--ui-line)/0.68)] px-2 py-3 sm:px-3">
      <figcaption className="mb-2 min-w-0">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h3 className="font-display text-sm font-semibold text-[color:rgb(var(--ui-ink))]">{graph.title}</h3>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {graph.series.map((s) => (
              <span key={s.name} className="inline-flex items-center gap-1.5 text-xs font-medium text-[color:rgb(var(--ui-muted))]">
                <span
                  className="inline-block h-[2px] w-4 rounded-full"
                  style={{
                    background: isDashed(s) ? `repeating-linear-gradient(90deg, ${colorFor(s)} 0 4px, transparent 4px 7px)` : colorFor(s),
                  }}
                  aria-hidden="true"
                />
                {s.name}
              </span>
            ))}
          </div>
        </div>
        {graph.description ? <p className="mt-1.5 text-[13px] leading-relaxed text-[color:rgb(var(--ui-muted))]">{graph.description}</p> : null}
      </figcaption>
      {hasSeries ? (
        <div style={{ width: '100%', height }} role="group" aria-label={`${graph.title}. ${graph.description ?? ''} Series: ${graph.series.map((s) => s.name).join(', ')}.`} className="rounded-lg focus-within:ring-2 focus-within:ring-[color:rgb(var(--ui-accent)/0.7)]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart accessibilityLayer data={data} margin={{ top: 8, right: 10, bottom: 4, left: single ? -6 : -10 }}>
              <CartesianGrid stroke="rgb(var(--ui-muted) / .13)" strokeDasharray="3 5" vertical={false} />
              <XAxis
                dataKey="x"
                type="number"
                domain={['dataMin', 'dataMax']}
                tickCount={single ? 6 : 5}
                tick={{ fill: 'rgb(var(--ui-muted))', fontSize: 10, fontFamily: 'JetBrains Mono Variable, monospace' }}
                tickLine={false}
                axisLine={{ stroke: 'rgb(var(--ui-muted) / .3)' }}
                tickFormatter={tickFormat}
                height={24}
                allowDecimals
              />
              <YAxis
                tick={{ fill: 'rgb(var(--ui-muted))', fontSize: 10, fontFamily: 'JetBrains Mono Variable, monospace' }}
                tickLine={false}
                axisLine={false}
                width={44}
                tickFormatter={tickFormat}
                domain={['auto', 'auto']}
              />
              <Tooltip
                cursor={{ stroke: 'rgb(var(--ui-accent) / .5)', strokeWidth: 1, strokeDasharray: '3 4' }}
                contentStyle={{
                  background: 'rgb(var(--ui-recess))',
                  border: '1px solid rgb(var(--ui-line))',
                  borderRadius: 'var(--ui-radius-control)',
                  fontSize: 11,
                  fontFamily: 'JetBrains Mono Variable, monospace',
                  color: 'rgb(var(--ui-ink))',
                }}
                labelStyle={{ color: 'rgb(var(--ui-muted))', marginBottom: 3 }}
                labelFormatter={(value) => `${graph.xLabel}: ${tooltipFormat(value as number)}`}
                formatter={(value, name) => [tooltipFormat(value as number), String(name)]}
              />
              {graph.referenceX !== undefined && Number.isFinite(graph.referenceX) ? (
                <ReferenceLine
                  x={graph.referenceX}
                  stroke="rgb(var(--ui-warn) / .72)"
                  strokeDasharray="4 4"
                  label={{ value: graph.referenceLabel ?? '', position: 'insideTopRight', fill: 'rgb(var(--ui-warn))', fontSize: 10 }}
                />
              ) : null}
              {graph.series.map((s, i) => (
                <Line
                  key={s.name}
                  type="linear"
                  data={lines[i]}
                  dataKey={s.name}
                  stroke={colorFor(s)}
                  strokeWidth={2}
                  strokeDasharray={isDashed(s) ? '5 4' : undefined}
                  dot={false}
                  activeDot={{ r: 3.5, strokeWidth: 0, fill: colorFor(s) }}
                  connectNulls={false}
                  isAnimationActive={false}
                  strokeLinecap="round"
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="flex h-32 items-center justify-center text-xs text-[color:rgb(var(--ui-muted))]">No plottable data in the current view.</div>
      )}
      <div className="mt-1 flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-[color:rgb(var(--ui-muted))]">
        <span>x: {graph.xLabel}</span>
        <span>y: {graph.yLabel}</span>
      </div>
    </figure>
  );
});

export const ResultCharts = memo(function ResultCharts({ graphs, compact = false, className }: { graphs: GraphSpec[]; compact?: boolean; className?: string }) {
  if (graphs.length === 0) return null;
  const twoColumns = graphs.length > 1 && !compact;
  return (
    <div className={cn('grid min-w-0 grid-cols-1 gap-4', twoColumns && 'lg:grid-cols-2', className)}>
      {graphs.map((graph) => (
        <GraphCard key={graph.id} graph={graph} height={compact ? 170 : twoColumns ? 220 : 250} single={compact || !twoColumns} />
      ))}
    </div>
  );
});
