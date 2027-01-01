import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { OrbitalRenderer } from '../src/components/renderers/OrbitalRenderer';
import { getSimulation } from '../src/simulations/registry';
import { simulateOrbit } from '../src/simulations/orbitalMechanics/engine';

it('uses sample timestamps rather than array position to display a nonuniform trajectory', () => {
  const meta = getSimulation('orbital_mechanics')!;
  const params = { centralMass: 1, initialDistance: 2, initialVelocity: 3.3 };
  const overall = simulateOrbit(params);
  const first = overall.samples[0];
  const chosen = overall.samples[Math.floor(overall.samples.length * 0.12)];
  const last = overall.samples.at(-1)!;
  const result = { ...overall, samples: [first, chosen, last] };
  const html = renderToStaticMarkup(createElement(OrbitalRenderer, { meta, params, result, time: chosen.t }));
  expect(html).toContain(`Current distance ${(chosen.r / 1e7).toFixed(2)} times ten to the seventh metres, speed ${(chosen.speed / 1000).toFixed(2)} kilometres per second.`);
});
