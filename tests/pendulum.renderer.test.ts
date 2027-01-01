import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { PendulumRenderer } from '../src/components/renderers/PendulumRenderer';
import { getSimulation } from '../src/simulations/registry';
import type { PendulumResult } from '../src/simulations/simplePendulum/engine';

const { arcs } = vi.hoisted(() => ({ arcs: vi.fn() }));
vi.mock('../src/components/renderers/canvas', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/components/renderers/canvas')>();
  const noop = () => undefined;
  const ctx = new Proxy({ arc: arcs, measureText: () => ({ width: 60 }), createRadialGradient: () => ({ addColorStop: noop }) }, {
    get: (target, name) => Reflect.get(target, name) ?? noop,
  });
  return { ...original, useCanvas: (draw: Parameters<typeof original.useCanvas>[0]) => {
    draw(ctx as unknown as CanvasRenderingContext2D, 500, 300);
    return { current: null };
  } };
});

it('draws the short angular displacement arc when the pendulum swings left', () => {
  const meta = getSimulation('simple_pendulum')!;
  const params = { ...meta.defaultParams, initialAngle: 75 };
  const result = meta.compute(params);
  const sample = (result.data as PendulumResult).samples.find((s) => s.thetaDeg < -60)!;
  renderToStaticMarkup(createElement(PendulumRenderer, { meta, params, result, time: sample.t }));
  const angularArc = arcs.mock.calls.find(([, , radius]) => radius === 45)!;
  const [, , , start, end, counterclockwise] = angularArc;
  expect(Math.abs(end - start)).toBeCloseTo(Math.abs(sample.theta), 9);
  expect(Boolean(counterclockwise)).toBe(end < start);
});
