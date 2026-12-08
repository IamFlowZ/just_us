import { describe, expect, it } from 'vitest';
import { type ExpiredHoldRun, unresolvedExpiredHolds } from './unresolved-expired-holds.js';

/** One path's held item: its key as the step writes it, and its held instant. */
interface PathCase {
  readonly path: string;
  readonly key: string;
  readonly otherKey: string;
  readonly at: string;
}

const PATHS: readonly PathCase[] = [
  {
    path: 'Senate votes',
    key: '119-2-00244',
    otherKey: '119-2-00242',
    at: '2026-09-24T04:00:00.000Z',
  },
  {
    path: 'federal bills',
    key: '119-hr-5103',
    otherKey: '119-s-12',
    at: '2026-09-20T13:04:00.000Z',
  },
  {
    path: 'Indiana bills',
    key: 'ocd-bill/7b4e1a8c-0000-4000-8000-000000000067',
    otherKey: 'ocd-bill/7b4e1a8c-0000-4000-8000-000000000246',
    at: '2026-01-14T15:30:00.000Z',
  },
];

function run(
  overrides: Partial<ExpiredHoldRun> & Pick<ExpiredHoldRun, 'startedAt'>,
): ExpiredHoldRun {
  return {
    status: 'succeeded',
    since: '2026-09-30T00:00:00.000Z',
    holdsExpired: 0,
    holdsExpiredOldestAt: null,
    retriedKeys: [],
    ...overrides,
  };
}

function expiryOf({ key, at }: PathCase): ExpiredHoldRun {
  return run({
    startedAt: '2026-10-01T04:00:00.000Z',
    holdsExpired: 1,
    holdsExpiredOldestAt: at,
    expiredHolds: [{ key, at }],
    retriedKeys: [],
  });
}

const LATER = '2026-10-01T05:00:00.000Z';

describe.each(PATHS)('unresolvedExpiredHolds, design §12 — $path', (pathCase) => {
  const expiry = expiryOf(pathCase);
  const onRecord = { count: 1, oldestAt: pathCase.at };

  it('a later run that fetched nothing (304 menu, empty window) keeps it on record', () => {
    // The window reaches back before the held instant, yet nothing was retried.
    const nothing = run({ startedAt: LATER, since: '2026-01-01T00:00:00.000Z', retriedKeys: [] });
    expect(unresolvedExpiredHolds([expiry, nothing])).toEqual(onRecord);
  });

  it('a later window that did not include the item keeps it on record', () => {
    const others = run({ startedAt: LATER, retriedKeys: [pathCase.otherKey] });
    expect(unresolvedExpiredHolds([expiry, others])).toEqual(onRecord);
  });

  it('a later failed run keeps it on record, even one that listed the item or had no window', () => {
    const failedRetry = run({ startedAt: LATER, status: 'failed', retriedKeys: [pathCase.key] });
    const failedFullPass = run({
      startedAt: LATER,
      status: 'failed',
      since: null,
      retriedKeys: null,
    });
    expect(unresolvedExpiredHolds([expiry, failedRetry, failedFullPass])).toEqual(onRecord);
  });

  it('a later succeeded run that retried the item resolves it', () => {
    const retried = run({ startedAt: LATER, retriedKeys: [pathCase.otherKey, pathCase.key] });
    expect(unresolvedExpiredHolds([expiry, retried])).toEqual({ count: 0, oldestAt: null });
  });

  it('a later succeeded full pass resolves it; a partial run without a window does not', () => {
    const full = run({ startedAt: LATER, since: null, retriedKeys: null });
    expect(unresolvedExpiredHolds([expiry, full])).toEqual({ count: 0, oldestAt: null });
    const partial = run({ startedAt: LATER, since: null, retriedKeys: [pathCase.otherKey] });
    expect(unresolvedExpiredHolds([expiry, partial])).toEqual(onRecord);
  });

  it('a retry that started before the expiry does not resolve it, nor does the expiring run itself', () => {
    const earlier = run({ startedAt: '2026-09-30T00:00:00.000Z', retriedKeys: [pathCase.key] });
    expect(unresolvedExpiredHolds([earlier, expiry])).toEqual(onRecord);
    expect(unresolvedExpiredHolds([{ ...expiry, since: null, retriedKeys: null }])).toEqual(
      onRecord,
    );
  });

  it('an item that expires again is counted once, at its oldest instant', () => {
    const again = { ...expiry, startedAt: '2026-10-02T04:00:00.000Z' };
    expect(unresolvedExpiredHolds([expiry, again])).toEqual(onRecord);
  });
});

describe('unresolvedExpiredHolds, design §12 — mixed histories', () => {
  it('nothing expired: nothing on record', () => {
    expect(unresolvedExpiredHolds([run({ startedAt: LATER })])).toEqual({
      count: 0,
      oldestAt: null,
    });
  });

  it('two held items, one retried: the other remains with its own instant', () => {
    const expiry = run({
      startedAt: '2026-10-01T04:00:00.000Z',
      holdsExpired: 2,
      holdsExpiredOldestAt: '2026-09-20T04:00:00.000Z',
      expiredHolds: [
        { key: 'a', at: '2026-09-20T04:00:00.000Z' },
        { key: 'b', at: '2026-09-24T04:00:00.000Z' },
      ],
    });
    expect(unresolvedExpiredHolds([expiry])).toEqual({
      count: 2,
      oldestAt: '2026-09-20T04:00:00.000Z',
    });
    const retriedA = run({ startedAt: LATER, retriedKeys: ['a'] });
    expect(unresolvedExpiredHolds([expiry, retriedA])).toEqual({
      count: 1,
      oldestAt: '2026-09-24T04:00:00.000Z',
    });
  });

  it('a row written before §12 (count only) clears only on a full pass, never on a retried key', () => {
    const legacy = run({
      startedAt: '2026-09-27T12:00:00.000Z',
      holdsExpired: 2,
      holdsExpiredOldestAt: '2026-09-20T04:00:00.000Z',
      expiredHolds: undefined,
    });
    const keyed = run({ startedAt: LATER, since: '2026-01-01T00:00:00.000Z', retriedKeys: ['a'] });
    expect(unresolvedExpiredHolds([legacy, keyed])).toEqual({
      count: 2,
      oldestAt: '2026-09-20T04:00:00.000Z',
    });
    const full = run({ startedAt: LATER, since: null, retriedKeys: null });
    expect(unresolvedExpiredHolds([legacy, full])).toEqual({ count: 0, oldestAt: null });
  });

  it('the oldest instant spans keyed and legacy records', () => {
    const legacy = run({
      startedAt: '2026-09-27T12:00:00.000Z',
      holdsExpired: 1,
      holdsExpiredOldestAt: '2026-09-10T04:00:00.000Z',
    });
    const keyed = run({
      startedAt: '2026-10-01T04:00:00.000Z',
      holdsExpired: 1,
      holdsExpiredOldestAt: '2026-09-20T04:00:00.000Z',
      expiredHolds: [{ key: 'a', at: '2026-09-20T04:00:00.000Z' }],
    });
    expect(unresolvedExpiredHolds([keyed, legacy])).toEqual({
      count: 2,
      oldestAt: '2026-09-10T04:00:00.000Z',
    });
  });
});
