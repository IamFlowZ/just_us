import { describe, expect, it } from 'vitest';
import {
  CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT,
  combineItemOutcome,
  type ItemResult,
  tallyCounts,
  trailingTransportFailures,
} from './item-results.js';

const loaded = (overrides: Partial<Extract<ItemResult, { kind: 'loaded' }>> = {}): ItemResult => ({
  kind: 'loaded',
  key: 'k',
  outcome: 'inserted',
  tags: [],
  unresolved: 0,
  deferredSummaries: 0,
  seenUpdate: null,
  removed: 0,
  restored: 0,
  ...overrides,
});
const failed = (transport: boolean): ItemResult => ({
  kind: 'failed',
  key: 'f',
  error: { type: 'Error', message: 'x' },
  transport,
  holdWatermarkAt: null,
});

describe('tallyCounts', () => {
  it('counts outcomes, tags, skips, failures and soft-delete transitions', () => {
    const counts = tallyCounts(
      [
        loaded({ outcome: 'inserted', tags: ['hydrated', 'bill-created'], unresolved: 2 }),
        loaded({
          outcome: 'updated',
          tags: ['refreshed'],
          removed: 3,
          restored: 1,
          deferredSummaries: 1,
        }),
        loaded({ outcome: 'unchanged' }),
        loaded({ outcome: 'restored', tags: ['fallback'] }),
        { kind: 'skipped', key: 's', reason: 'amendment' },
        failed(true),
      ],
      { fetched: 9, deactivated: 1 },
    );
    expect(counts).toEqual({
      fetched: 9,
      inserted: 1,
      updated: 1,
      unchanged: 1,
      restored: 2,
      removed: 3,
      skipped: 1,
      failed: 1,
      unresolved: 2,
      hydrated: 1,
      refreshed: 1,
      fallback: 1,
      billsCreated: 1,
      deactivated: 1,
      summariesDeferred: 1,
    });
  });

  it('is all zeros for no results', () => {
    expect(Object.values(tallyCounts([], { fetched: 0 })).every((value) => value === 0)).toBe(true);
  });
});

describe('trailingTransportFailures', () => {
  it('counts only the trailing run of transport failures', () => {
    expect(CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT).toBe(5);
    expect(trailingTransportFailures([])).toBe(0);
    expect(trailingTransportFailures([failed(true), loaded(), failed(true), failed(true)])).toBe(2);
    expect(trailingTransportFailures([failed(true), failed(false)])).toBe(0);
  });
});

describe('combineItemOutcome', () => {
  const unchangedChildren = { rows: [{ outcome: 'unchanged' as const }], removedCount: 0 };
  it('reports the root when it changed', () => {
    expect(combineItemOutcome('inserted', [unchangedChildren])).toBe('inserted');
    expect(combineItemOutcome('restored', [unchangedChildren])).toBe('restored');
  });
  it('reports updated when only children changed', () => {
    expect(
      combineItemOutcome('unchanged', [{ rows: [{ outcome: 'inserted' }], removedCount: 0 }]),
    ).toBe('updated');
    expect(combineItemOutcome('unchanged', [{ rows: [], removedCount: 1 }])).toBe('updated');
  });
  it('reports unchanged when nothing changed', () => {
    expect(combineItemOutcome('unchanged', [unchangedChildren])).toBe('unchanged');
  });
});
