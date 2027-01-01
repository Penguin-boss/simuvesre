import { expect, it } from 'vitest';
import { coerceControlValue } from '../src/lib/validation';
import type { ParamSpec } from '../src/simulations/types';

const length: ParamSpec = { key: 'length', label: 'Length', description: 'Pendulum length', kind: 'slider', default: 2, min: 0.3, max: 5 };
const clusters: ParamSpec = { key: 'clusters', label: 'Clusters', description: 'Number of clusters', kind: 'slider', default: 3, min: 2, max: 8, integer: true };

it('rejects typed numeric values outside control bounds instead of clamping them', () => {
  expect(coerceControlValue(length, '999')).toBeNull();
  expect(coerceControlValue(length, '1.2345')).toBe(1.2345);
});

it('rejects fractional drafts for an integer control instead of rounding them', () => {
  expect(coerceControlValue(clusters, '2.5')).toBeNull();
  expect(coerceControlValue(clusters, '3')).toBe(3);
});
