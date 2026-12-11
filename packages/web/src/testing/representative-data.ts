/**
 * Representative view models for template tests: both freshness states, in the shape
 * readDataFreshness returns (data-freshness.integration.test.ts reads them from Postgres).
 */
import type { DataFreshness } from '../server/data-freshness.js';

export const NEVER_LOADED: DataFreshness = { kind: 'never-loaded' };

export const LOADED: DataFreshness = {
  kind: 'loaded',
  lastSuccessfulRunFinishedAt: new Date('2026-11-15T14:30:00.000Z'),
};

export const FRESHNESS_STATES = [
  ['never loaded', NEVER_LOADED],
  ['loaded', LOADED],
] as const;
