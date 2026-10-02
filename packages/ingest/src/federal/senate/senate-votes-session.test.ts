import type { HttpResponseMeta } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { describeErrorForRun, MAX_RUN_ERROR_LENGTH, SourceDataError } from '../../common/errors.js';
import {
  menuIfModifiedSince,
  menuLastModified,
  menuServerTimestamps,
  REFRESH_INTERVAL_DAYS,
  type SenateVoteItem,
  senateVotesScope,
  shouldRunFullPass,
  tallySenateVoteCounts,
  watermarkHolds,
} from './senate-votes-session.js';

const DAY_MS = 86_400_000;
const NOW = new Date('2026-09-27T12:00:00Z');

function meta(headers: HttpResponseMeta['headers']): HttpResponseMeta {
  return {
    endpoint: 'GET https://www.senate.gov/menu.xml',
    status: 200,
    headers,
    fetchedAt: NOW.toISOString(),
    bodySha256: null,
    bodyBytes: 0,
    attempts: 1,
    totalDurationMs: 1,
  };
}

const NO_POSITIONS = { inserted: 0, updated: 0, unchanged: 0, restored: 0, removed: 0 };

function loaded(
  voteNumber: number,
  votedOn: string,
  overrides: Partial<Extract<SenateVoteItem['result'], { kind: 'loaded' }>> = {},
): SenateVoteItem {
  return {
    planned: { voteNumber, votedOn, reason: 'new' },
    result: {
      kind: 'loaded',
      key: `119-2-${voteNumber}`,
      outcome: 'inserted',
      billsCreated: 0,
      unresolved: [],
      positions: NO_POSITIONS,
      ...overrides,
    },
  };
}

describe('senateVotesScope', () => {
  it('is senate:votes:{congress}-{session}', () => {
    expect(senateVotesScope(119, 2)).toBe('senate:votes:119-2');
  });
});

describe('shouldRunFullPass', () => {
  const base = {
    refresh: false,
    previousWatermark: new Date('2026-09-24T19:16:59Z'),
    lastFullPass: new Date(NOW.getTime() - DAY_MS),
    isLatestSession: true,
    now: NOW,
  };

  it('runs a full pass on the first run of a scope and on refresh', () => {
    expect(shouldRunFullPass({ ...base, previousWatermark: null })).toBe(true);
    expect(shouldRunFullPass({ ...base, refresh: true })).toBe(true);
    expect(shouldRunFullPass({ ...base, refresh: true, isLatestSession: false })).toBe(true);
  });

  it('repeats the full pass of the latest session every seven days', () => {
    expect(REFRESH_INTERVAL_DAYS).toBe(7);
    expect(shouldRunFullPass(base)).toBe(false);
    expect(
      shouldRunFullPass({ ...base, lastFullPass: new Date(NOW.getTime() - 7 * DAY_MS + 1) }),
    ).toBe(false);
    expect(shouldRunFullPass({ ...base, lastFullPass: new Date(NOW.getTime() - 7 * DAY_MS) })).toBe(
      true,
    );
    expect(shouldRunFullPass({ ...base, lastFullPass: null })).toBe(true);
  });

  it('never schedules a full pass for an earlier session', () => {
    expect(shouldRunFullPass({ ...base, isLatestSession: false, lastFullPass: null })).toBe(false);
  });
});

describe('menuIfModifiedSince (an explicit --since must see every menu entry, P1)', () => {
  const previousWatermark = new Date('2026-09-24T19:16:59Z');
  const explicitSince = new Date('2026-09-20T00:00:00Z');
  const incremental = { kind: 'incremental', sinceDate: '2026-09-23' } as const;
  const fullPass = { kind: 'full-pass' } as const;

  it('sends the last watermark on a routine incremental run', () => {
    expect(
      menuIfModifiedSince({ mode: incremental, explicitSince: undefined, previousWatermark }),
    ).toEqual(previousWatermark);
  });

  it('is unconditional on an explicit --since, so a vote never stored is planned as new', () => {
    expect(menuIfModifiedSince({ mode: incremental, explicitSince, previousWatermark })).toBeNull();
  });

  it('is unconditional on a full pass, with or without an explicit --since', () => {
    expect(
      menuIfModifiedSince({ mode: fullPass, explicitSince: undefined, previousWatermark }),
    ).toBeNull();
    expect(menuIfModifiedSince({ mode: fullPass, explicitSince, previousWatermark })).toBeNull();
  });

  it('is unconditional when there is no watermark to send', () => {
    expect(
      menuIfModifiedSince({ mode: incremental, explicitSince: undefined, previousWatermark: null }),
    ).toBeNull();
  });
});

describe('menuServerTimestamps', () => {
  it('prefers Last-Modified, falls back to Date, and ignores junk', () => {
    expect(
      menuServerTimestamps(
        meta({
          'last-modified': 'Thu, 24 Sep 2026 19:16:59 GMT',
          date: 'Sun, 27 Sep 2026 23:24:49 GMT',
        }),
      ),
    ).toEqual([new Date('2026-09-24T19:16:59Z')]);
    expect(menuServerTimestamps(meta({ date: 'Sun, 27 Sep 2026 23:24:49 GMT' }))).toEqual([
      new Date('2026-09-27T23:24:49Z'),
    ]);
    expect(menuServerTimestamps(meta({ 'last-modified': 'soon' }))).toEqual([]);
    expect(menuServerTimestamps(meta({}))).toEqual([]);
  });
});

describe('menuLastModified (the guard and source_modified_at read only this header)', () => {
  it('reads Last-Modified and never falls back to the Date header', () => {
    expect(
      menuLastModified(
        meta({
          'last-modified': 'Thu, 24 Sep 2026 19:16:59 GMT',
          date: 'Sun, 27 Sep 2026 23:24:49 GMT',
        }),
      ),
    ).toEqual(new Date('2026-09-24T19:16:59Z'));
    expect(menuLastModified(meta({ date: 'Sun, 27 Sep 2026 23:24:49 GMT' }))).toBeNull();
    expect(menuLastModified(meta({ 'last-modified': 'soon' }))).toBeNull();
  });
});

describe('watermarkHolds', () => {
  it('holds at Eastern midnight of failed and unpublished votes only', () => {
    const items: SenateVoteItem[] = [
      loaded(1, '2026-01-06'),
      {
        planned: { voteNumber: 9, votedOn: '2026-01-14', reason: 'new' },
        result: {
          kind: 'failed',
          key: '119-2-50',
          error: { type: 'Error', message: 'x' },
          transport: true,
          cause: null,
        },
      },
      {
        planned: { voteNumber: 244, votedOn: '2026-09-24', reason: 'new' },
        result: { kind: 'skipped', key: '119-2-244', reason: 'not-published' },
      },
    ];
    // EST in January (05:00Z), EDT in September (04:00Z); keyed for the hold-cap log.
    expect(watermarkHolds(items)).toEqual([
      { key: '119-2-50', at: new Date('2026-01-14T05:00:00Z') },
      { key: '119-2-244', at: new Date('2026-09-24T04:00:00Z') },
    ]);
  });
});

describe('tallySenateVoteCounts', () => {
  it('folds vote outcomes, soft-delete transitions (vanished votes included), skips and Senate extras', () => {
    const items: SenateVoteItem[] = [
      loaded(1, '2026-01-01', { billsCreated: 1, positions: { ...NO_POSITIONS, inserted: 2 } }),
      loaded(2, '2026-01-02', {
        outcome: 'updated',
        positions: { ...NO_POSITIONS, unchanged: 1, removed: 1 },
      }),
      loaded(3, '2026-01-03', { outcome: 'unchanged' }),
      loaded(4, '2026-01-04', {
        outcome: 'restored',
        positions: { ...NO_POSITIONS, restored: 2 },
        unresolved: [{ lisMemberId: 'S429', memberFull: 'Banks (R-IN)' }],
      }),
      {
        planned: { voteNumber: 5, votedOn: '2026-01-05', reason: 'new' },
        result: { kind: 'skipped', key: '119-2-5', reason: 'not-published' },
      },
      {
        planned: { voteNumber: 6, votedOn: '2026-01-06', reason: 'new' },
        result: {
          kind: 'failed',
          key: '119-2-6',
          error: { type: 'Error', message: 'x' },
          transport: false,
          cause: null,
        },
      },
    ];
    expect(
      tallySenateVoteCounts({
        items,
        fetched: 5,
        plan: { skippedKnown: 10, unavailable: [216] },
        removedVotes: 2,
        relinked: 3,
      }),
    ).toEqual({
      fetched: 5,
      inserted: 1,
      updated: 1,
      unchanged: 1,
      restored: 3,
      // 1 position (vote 2) + 2 votes a full-pass menu no longer lists.
      removed: 3,
      skipped: 12,
      failed: 1,
      unresolved: 1,
      billsCreated: 1,
      relinked: 3,
      failedByKind: { Error: 1 },
    });
  });

  it('counts a refused menu as one more failed item of kind menu-lost-votes, and expired holds (M1-08)', () => {
    const counts = tallySenateVoteCounts({
      items: [
        {
          planned: { voteNumber: 6, votedOn: '2026-01-06', reason: 'new' },
          result: {
            kind: 'failed',
            key: '119-2-6',
            error: {
              type: 'SourceDataError',
              message: 'x',
              code: 'INGEST_SOURCE_DATA',
              context: { invariant: 'tally-mismatch' },
            },
            transport: false,
            cause: null,
          },
        },
      ],
      fetched: 1,
      plan: { skippedKnown: 0, unavailable: [] },
      removedVotes: 0,
      relinked: 0,
      menuRefused: true,
      holdsExpired: 1,
    });
    expect(counts).toMatchObject({
      failed: 2,
      failedByKind: { 'menu-lost-votes': 1, 'tally-mismatch': 1 },
      holdsExpired: 1,
    });
  });

  it('is all zeros before a plan exists', () => {
    const counts = tallySenateVoteCounts({
      items: [],
      fetched: 0,
      plan: null,
      removedVotes: 0,
      relinked: 0,
    });
    expect(counts.skipped).toBe(0);
    expect(counts.removed).toBe(0);
    expect(counts).not.toHaveProperty('failedByKind');
    expect(counts).not.toHaveProperty('holdsExpired');
  });
});

describe('describeErrorForRun on Senate errors (formatRunError merged into it by M1-08)', () => {
  it('prefixes the stable code, or the error name without one', () => {
    const error = new SourceDataError({
      source: 'senate.gov',
      entity: 'senate-vote-menu',
      key: 'menu 119-2',
      invariant: 'congress-year-mismatch',
      problem: 'congress_year 2025 ≠ 2026',
    });
    expect(describeErrorForRun(error)).toBe(
      'INGEST_SOURCE_DATA: senate.gov senate-vote-menu menu 119-2: congress-year-mismatch: congress_year 2025 ≠ 2026',
    );
    expect(describeErrorForRun(new TypeError('bug'))).toBe('TypeError: bug');
    expect(describeErrorForRun('oops')).toBe('non-error: oops');
  });

  it('bounds the stored text', () => {
    const text = describeErrorForRun(new Error('x'.repeat(10_000)));
    expect(text).toHaveLength(MAX_RUN_ERROR_LENGTH);
    expect(text.endsWith('…')).toBe(true);
  });
});
