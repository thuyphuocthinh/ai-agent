import type { TabularFileSchemaSummary } from './tabular-manifest.interface';

export const TABULAR_PROFILER = Symbol.for('TABULAR_PROFILER');

export interface TabularProfileRequest {
  turnId: string;
  filename: string;
  maxSampleRows?: number;
  maxColumns?: number;
}

export interface ITabularProfiler {
  profileFile(
    request: TabularProfileRequest,
    signal?: AbortSignal,
  ): Promise<TabularFileSchemaSummary | null>;
}
