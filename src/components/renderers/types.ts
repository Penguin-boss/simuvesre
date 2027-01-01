import type { ComponentType } from 'react';
import type { ParameterValues, SimulationResult } from '../../simulations/types';
import type { RegisteredSimulation } from '../../simulations/registry';

export interface RendererProps {
  meta: RegisteredSimulation;
  params: ParameterValues;
  result: SimulationResult;
  /** Local frame time supplied by the playback or comparison clock. */
  time: number;
  /** Manual K-means frame index when step mode is active. */
  frameOverride?: number | null;
  compact?: boolean;
}

export type SimulationRenderer = ComponentType<RendererProps>;

export function localTime(result: SimulationResult, time: number): number {
  const duration = result.duration > 0 ? result.duration : 1;
  return Math.min(duration, Math.max(0, time));
}
