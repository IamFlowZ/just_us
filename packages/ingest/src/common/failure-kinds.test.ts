import { describe, expect, it } from 'vitest';
import {
  countFailureKinds,
  failureKindOf,
  optionalRunCounts,
  RECORDED_FAILURE_KINDS,
} from './failure-kinds.js';

describe('failureKindOf', () => {
  it('prefers a string invariant, then the code, then the type', () => {
    expect(
      failureKindOf({
        type: 'SourceDataError',
        message: 'm',
        code: 'INGEST_SOURCE_DATA',
        context: { invariant: 'tally-mismatch' },
      }),
    ).toBe('tally-mismatch');
    expect(
      failureKindOf({
        type: 'HttpSchemaMismatchError',
        message: 'm',
        code: 'HTTP_SCHEMA_MISMATCH',
      }),
    ).toBe('HTTP_SCHEMA_MISMATCH');
    expect(failureKindOf({ type: 'TypeError', message: 'm' })).toBe('TypeError');
    expect(failureKindOf({ type: 'non-error', message: 'boom' })).toBe('non-error');
  });

  it('ignores an invariant that is not a non-empty string', () => {
    expect(failureKindOf({ type: 'E', message: 'm', code: 'C', context: { invariant: 7 } })).toBe(
      'C',
    );
    expect(failureKindOf({ type: 'E', message: 'm', code: 'C', context: { invariant: '' } })).toBe(
      'C',
    );
  });
});

describe('countFailureKinds', () => {
  it('is undefined for no kinds, so the counts key is omitted', () => {
    expect(countFailureKinds([])).toBeUndefined();
  });

  it('counts each kind with the keys in code-unit order', () => {
    const counts = countFailureKinds(['load-conflict', 'HTTP_X', 'load-conflict', 'B']);
    expect(counts).toEqual({ B: 1, HTTP_X: 1, 'load-conflict': 2 });
    expect(Object.keys(counts ?? {})).toEqual(['B', 'HTTP_X', 'load-conflict']);
  });
});

describe('optionalRunCounts', () => {
  it('writes each key only when it is non-zero', () => {
    expect(optionalRunCounts({})).toEqual({});
    expect(optionalRunCounts({ failureKinds: [], holdsExpired: 0, votesMoved: 0 })).toEqual({});
    expect(
      optionalRunCounts({
        failureKinds: [RECORDED_FAILURE_KINDS.menuLostVotes],
        holdsExpired: 2,
        votesMoved: 1,
      }),
    ).toEqual({ failedByKind: { 'menu-lost-votes': 1 }, holdsExpired: 2, votesMoved: 1 });
  });

  it('names the two kinds steps record themselves', () => {
    expect(RECORDED_FAILURE_KINDS).toEqual({
      menuLostVotes: 'menu-lost-votes',
      identifierConflict: 'identifier-conflict',
    });
  });
});

describe('optionalRunCounts: holdsExpiredOldestAt (M1-12)', () => {
  const oldest = new Date('2026-09-20T04:00:00.000Z');

  it('is written as ISO exactly beside holdsExpired', () => {
    expect(optionalRunCounts({ holdsExpired: 2, holdsExpiredOldestAt: oldest })).toEqual({
      holdsExpired: 2,
      holdsExpiredOldestAt: '2026-09-20T04:00:00.000Z',
    });
  });

  it('is omitted without expired holds, and when the instant is unknown', () => {
    expect(optionalRunCounts({ holdsExpired: 0, holdsExpiredOldestAt: oldest })).toEqual({});
    expect(optionalRunCounts({ holdsExpiredOldestAt: oldest })).toEqual({});
    expect(optionalRunCounts({ holdsExpired: 1, holdsExpiredOldestAt: null })).toEqual({
      holdsExpired: 1,
    });
  });
});

describe('optionalRunCounts: the §12 record keys (M1-12 fix)', () => {
  const at = new Date('2026-09-20T04:00:00.000Z');

  it('writes the expired holds by key beside holdsExpired, and only then', () => {
    expect(
      optionalRunCounts({ holdsExpired: 1, expiredHolds: [{ key: '119-2-00244', at }] }),
    ).toEqual({
      holdsExpired: 1,
      expiredHolds: [{ key: '119-2-00244', at: '2026-09-20T04:00:00.000Z' }],
    });
    expect(optionalRunCounts({ expiredHolds: [{ key: 'k', at }] })).toEqual({});
  });

  it('writes retriedKeys sorted and unique whenever given, even empty; omits them on a full pass', () => {
    expect(optionalRunCounts({ retriedKeys: ['b', 'a', 'b'] })).toEqual({
      retriedKeys: ['a', 'b'],
    });
    expect(optionalRunCounts({ retriedKeys: [] })).toEqual({ retriedKeys: [] });
    expect(optionalRunCounts({})).toEqual({});
  });
});

describe('optionalRunCounts: M2-18 keys', () => {
  it('writes latestActionsCorrected and rejectedUrls only when positive', () => {
    expect(optionalRunCounts({ latestActionsCorrected: 0, rejectedUrls: 0 })).toEqual({});
    expect(optionalRunCounts({ latestActionsCorrected: 2, rejectedUrls: 1 })).toEqual({
      latestActionsCorrected: 2,
      rejectedUrls: 1,
    });
  });
});
