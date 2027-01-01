import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { GradientRenderer } from '../src/components/renderers/GradientRenderer';
import { getSimulation } from '../src/simulations/registry';
import type { GradientResult } from '../src/simulations/gradientDescent/engine';

it('reports actual discrete iterates at intermediate and final playback times', () => {
  const meta = getSimulation('gradient_descent')!;
  const params = meta.defaultParams;
  const result = meta.compute(params) as GradientResult;
  const stepDuration = result.duration / result.run.steps;
  const html = (time: number) => renderToStaticMarkup(createElement(GradientRenderer, { meta, params, result, time }));
  expect(html(stepDuration / 2)).toContain('Iteration 0, position -1.0000, loss 2.2500.');
  expect(html(stepDuration * 1.5)).toContain('Iteration 1, position -0.4000, loss 1.2300.');
  expect(html(result.duration)).toContain(`Iteration ${result.run.steps}, position ${result.run.finalX.toFixed(4)}, loss 0.2500.`);
});
