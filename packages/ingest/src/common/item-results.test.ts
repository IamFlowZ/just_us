import { describe, expect, it } from 'vitest';
import { combineItemOutcome, type ItemResult, tallyCounts } from './item-results.js';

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
const failed = (
  transport: boolean,
  error: Extract<ItemResult, { kind: 'failed' }>['error'] = { type: 'Error', message: 'x' },
): ItemResult => ({
  kind: 'failed',
  key: 'f',
  error,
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
      failedByKind: { Error: 1 },
    });
  });

  it('is all zeros for no results, without the optional keys', () => {
    const counts = tallyCounts([], { fetched: 0 });
    expect(Object.values(counts).every((value) => value === 0)).toBe(true);
    expect(counts).not.toHaveProperty('failedByKind');
    expect(counts).not.toHaveProperty('holdsExpired');
  });

  it('counts failure kinds (invariant, else code, else type) and expired holds (M1-08 S2)', () => {
    const counts = tallyCounts(
      [
        failed(false, {
          type: 'SourceDataError',
          message: 'x',
          code: 'INGEST_SOURCE_DATA',
          context: { invariant: 'tally-mismatch' },
        }),
        failed(false, {
          type: 'HttpSchemaMismatchError',
          message: 'x',
          code: 'HTTP_SCHEMA_MISMATCH',
        }),
        failed(true, {
          type: 'HttpRetryExhaustedError',
          message: 'x',
          code: 'HTTP_RETRY_EXHAUSTED',
        }),
        failed(false, {
          type: 'HttpSchemaMismatchError',
          message: 'y',
          code: 'HTTP_SCHEMA_MISMATCH',
        }),
      ],
      { fetched: 4, holdsExpired: 2 },
    );
    expect(counts.failed).toBe(4);
    expect(counts.failedByKind).toEqual({
      HTTP_RETRY_EXHAUSTED: 1,
      HTTP_SCHEMA_MISMATCH: 2,
      'tally-mismatch': 1,
    });
    expect(Object.keys(counts.failedByKind ?? {})).toEqual([
      'HTTP_RETRY_EXHAUSTED',
      'HTTP_SCHEMA_MISMATCH',
      'tally-mismatch',
    ]);
    expect(counts.holdsExpired).toBe(2);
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

describe('tallyCounts: retried keys for QA (M1-12 §12)', () => {
  it('lists the loaded items of a run that is not a full pass, never the failed or skipped ones', () => {
    const results: readonly ItemResult[] = [
      loaded({ key: '119-hr-2', outcome: 'unchanged' }),
      loaded({ key: '119-hr-1' }),
      failed(false),
      { kind: 'skipped', key: 's', reason: 'amendment' },
    ];
    expect(tallyCounts(results, { fetched: 4, fullPass: false }).retriedKeys).toEqual([
      '119-hr-1',
      '119-hr-2',
    ]);
    expect(tallyCounts([], { fetched: 0, fullPass: false }).retriedKeys).toEqual([]);
  });

  it('omits them on a full pass, and when the caller does not say', () => {
    expect(tallyCounts([loaded()], { fetched: 1, fullPass: true })).not.toHaveProperty(
      'retriedKeys',
    );
    expect(tallyCounts([loaded()], { fetched: 1 })).not.toHaveProperty('retriedKeys');
  });
});

describe('tallyCounts: listed-only items are never retried (M1-12 review)', () => {
  it('leaves out loaded results flagged fetched: false', () => {
    const counts = tallyCounts(
      [
        loaded({ key: '119-hr-5103', outcome: 'unchanged', fetched: false }),
        loaded({ key: '119-hr-1', outcome: 'unchanged' }),
      ],
      { fetched: 2, fullPass: false },
    );
    expect(counts.retriedKeys).toEqual(['119-hr-1']);
    expect(counts.unchanged).toBe(2);
  });
});

describe('tallyCounts: M2-18 optional keys', () => {
  it('writes latestActionsCorrected and rejectedUrls only when non-zero', () => {
    const clean = tallyCounts([loaded(), loaded({ rejectedUrls: 0 })], { fetched: 2 });
    expect(clean).not.toHaveProperty('latestActionsCorrected');
    expect(clean).not.toHaveProperty('rejectedUrls');

    const counted = tallyCounts(
      [
        loaded({ latestActionCorrected: true, rejectedUrls: 2 }),
        loaded({ latestActionCorrected: true }),
        loaded({ rejectedUrls: 1 }),
      ],
      { fetched: 3 },
    );
    expect(counted.latestActionsCorrected).toBe(2);
    expect(counted.rejectedUrls).toBe(3);
  });
});
