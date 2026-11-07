import { describe, expect, it } from 'vitest';
import { type ExpiredHoldRun, unresolvedExpiredHolds } from './unresolved-expired-holds.js';

const HOLD = '2026-09-20T04:00:00.000Z';

function run(
  overrides: Partial<ExpiredHoldRun> & Pick<ExpiredHoldRun, 'startedAt'>,
): ExpiredHoldRun {
  return {
    status: 'succeeded',
    since: '2026-09-25T00:00:00.000Z',
    holdsExpired: 0,
    holdsExpiredOldestAt: null,
    ...overrides,
  };
}

const expiry = run({
  startedAt: '2026-09-27T12:00:00.000Z',
  holdsExpired: 1,
  holdsExpiredOldestAt: HOLD,
});

describe('unresolvedExpiredHolds (M1-12 AC10)', () => {
  it('nothing expired: nothing on record', () => {
    expect(unresolvedExpiredHolds([run({ startedAt: '2026-09-27T12:00:00.000Z' })])).toEqual({
      count: 0,
      oldestAt: null,
    });
  });

  it('keeps an expiry on record after a clean incremental run (the regression)', () => {
    const clean = run({ startedAt: '2026-09-28T12:00:00.000Z', since: '2026-09-26T00:00:00.000Z' });
    expect(unresolvedExpiredHolds([expiry, clean])).toEqual({ count: 1, oldestAt: HOLD });
  });

  it('a later succeeded full pass clears it', () => {
    const full = run({ startedAt: '2026-10-01T12:00:00.000Z', since: null });
    expect(unresolvedExpiredHolds([expiry, full])).toEqual({ count: 0, oldestAt: null });
  });

  it('a later succeeded run with since at or before the instant clears it; after it does not', () => {
    expect(
      unresolvedExpiredHolds([expiry, run({ startedAt: '2026-10-01T12:00:00.000Z', since: HOLD })])
        .count,
    ).toBe(0);
    expect(
      unresolvedExpiredHolds([
        expiry,
        run({ startedAt: '2026-10-01T12:00:00.000Z', since: '2026-09-19T00:00:00.000Z' }),
      ]).count,
    ).toBe(0);
    expect(
      unresolvedExpiredHolds([
        expiry,
        run({ startedAt: '2026-10-01T12:00:00.000Z', since: '2026-09-20T04:00:00.001Z' }),
      ]).count,
    ).toBe(1);
  });

  it('a failed or running covering run, or an earlier one, does not clear it', () => {
    for (const status of ['failed', 'running'] as const) {
      expect(
        unresolvedExpiredHolds([
          expiry,
          run({ startedAt: '2026-10-01T12:00:00.000Z', since: null, status }),
        ]).count,
      ).toBe(1);
    }
    expect(
      unresolvedExpiredHolds([run({ startedAt: '2026-09-26T12:00:00.000Z', since: null }), expiry])
        .count,
    ).toBe(1);
    // The expiring run itself does not re-cover its own holds, even as a full pass.
    expect(unresolvedExpiredHolds([{ ...expiry, since: null }]).count).toBe(1);
  });

  it('two expiries, one covered: the other count and instant remain; the minimum instant across runs', () => {
    const second = run({
      startedAt: '2026-10-02T12:00:00.000Z',
      holdsExpired: 2,
      holdsExpiredOldestAt: '2026-09-24T04:00:00.000Z',
    });
    expect(unresolvedExpiredHolds([expiry, second])).toEqual({ count: 3, oldestAt: HOLD });
    // since 09-22: before the second's hold (09-24), after the first's (09-20).
    const coversSecond = run({
      startedAt: '2026-10-03T12:00:00.000Z',
      since: '2026-09-22T00:00:00.000Z',
    });
    expect(unresolvedExpiredHolds([expiry, second, coversSecond])).toEqual({
      count: 1,
      oldestAt: HOLD,
    });
    const coversBoth = run({
      startedAt: '2026-10-03T12:00:00.000Z',
      since: '2026-09-19T00:00:00.000Z',
    });
    expect(unresolvedExpiredHolds([expiry, second, coversBoth])).toEqual({
      count: 0,
      oldestAt: null,
    });
    // A run between the two expiries covers only the first.
    const between = run({ startedAt: '2026-09-30T12:00:00.000Z', since: null });
    expect(unresolvedExpiredHolds([expiry, between, second])).toEqual({
      count: 2,
      oldestAt: '2026-09-24T04:00:00.000Z',
    });
  });

  it('a legacy row (no instant) is cleared only by a full pass', () => {
    const legacy = run({
      startedAt: '2026-09-27T12:00:00.000Z',
      holdsExpired: 1,
      holdsExpiredOldestAt: null,
    });
    const sinceEarly = run({
      startedAt: '2026-10-01T12:00:00.000Z',
      since: '2026-01-01T00:00:00.000Z',
    });
    expect(unresolvedExpiredHolds([legacy, sinceEarly])).toEqual({ count: 1, oldestAt: null });
    expect(
      unresolvedExpiredHolds([legacy, run({ startedAt: '2026-10-01T12:00:00.000Z', since: null })])
        .count,
    ).toBe(0);
  });
});
