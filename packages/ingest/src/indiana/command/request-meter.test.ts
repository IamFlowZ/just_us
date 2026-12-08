import { type DailyBudgetUsage, describeDailyBudgetUsage, utcDayKey } from '@just-us/shared';
import { describe, expect, it, vi } from 'vitest';
import { createRequestMeter, type PersistStepRequests } from './request-meter.js';

const BEFORE_MIDNIGHT = Date.parse('2026-09-27T23:59:00.000Z');
const AFTER_MIDNIGHT = Date.parse('2026-09-28T00:01:00.000Z');

/** A clock the test moves by hand. */
function manualClock(startAt: number) {
  let now = startAt;
  return {
    now: (): number => now,
    set: (instant: number): void => {
      now = instant;
    },
  };
}

/** The usage the HttpClient's tracker would report for a request at `at` (only utcDay matters here). */
function usageAt(at: number): DailyBudgetUsage {
  return describeDailyBudgetUsage('v3.openstates.org', { dayKey: utcDayKey(at), used: 1 }, 250, at);
}

describe('createRequestMeter', () => {
  it('counts per step and in total, persisting the running step counts after each request', async () => {
    const persist = vi.fn<PersistStepRequests>(async () => undefined);
    const clock = manualClock(BEFORE_MIDNIGHT);
    const meter = createRequestMeter(persist, clock);
    meter.beginStep('run-sessions', new Date(clock.now()));
    await meter.onConsumed(usageAt(clock.now()));
    meter.beginStep('run-people', new Date(clock.now()));
    await meter.onConsumed(usageAt(clock.now()));
    await meter.onConsumed(usageAt(clock.now()));
    expect(meter.stepRequests()).toBe(2);
    expect(meter.totalRequests()).toBe(3);
    expect(meter.requestsToday()).toBe(3);
    expect(persist.mock.calls).toEqual([
      ['run-sessions', { apiRequests: 1, lastUtcDay: '2026-09-27', onLastUtcDay: 1 }],
      ['run-people', { apiRequests: 1, lastUtcDay: '2026-09-27', onLastUtcDay: 1 }],
      ['run-people', { apiRequests: 2, lastUtcDay: '2026-09-27', onLastUtcDay: 2 }],
    ]);
  });

  it('persists nothing for a dry-run step (no run id) but still counts', async () => {
    const persist = vi.fn<PersistStepRequests>(async () => undefined);
    const clock = manualClock(BEFORE_MIDNIGHT);
    const meter = createRequestMeter(persist, clock);
    meter.beginStep(null, new Date(clock.now()));
    await meter.onConsumed(usageAt(clock.now()));
    await meter.onConsumed(usageAt(clock.now()));
    expect(persist).not.toHaveBeenCalled();
    expect(meter.stepRequests()).toBe(2);
    expect(meter.totalRequests()).toBe(2);
  });

  it('counts requests made before any step began, without persisting them', async () => {
    const persist = vi.fn<PersistStepRequests>(async () => undefined);
    const meter = createRequestMeter(persist, manualClock(BEFORE_MIDNIGHT));
    await meter.onConsumed(usageAt(BEFORE_MIDNIGHT));
    expect(meter.totalRequests()).toBe(1);
    expect(persist).not.toHaveBeenCalled();
  });

  it('propagates a failed write so the request fails instead of going uncounted', async () => {
    const clock = manualClock(BEFORE_MIDNIGHT);
    const meter = createRequestMeter(async () => {
      throw new Error('database unavailable');
    }, clock);
    meter.beginStep('run-bills', new Date(clock.now()));
    await expect(meter.onConsumed(usageAt(clock.now()))).rejects.toThrow('database unavailable');
    expect(meter.stepRequests()).toBe(1);
  });

  it('notices the UTC day change: today restarts at zero, and so does the step count on its last day', async () => {
    const persist = vi.fn<PersistStepRequests>(async () => undefined);
    const clock = manualClock(BEFORE_MIDNIGHT);
    const meter = createRequestMeter(persist, clock);
    meter.beginStep('run-bills', new Date(clock.now()));
    await meter.onConsumed(usageAt(clock.now()));
    await meter.onConsumed(usageAt(clock.now()));
    expect(meter.requestsToday()).toBe(2);

    clock.set(AFTER_MIDNIGHT);
    expect(meter.requestsToday()).toBe(0);
    await meter.onConsumed(usageAt(clock.now()));
    expect(meter.requestsToday()).toBe(1);
    expect(meter.stepRequests()).toBe(3);
    expect(meter.totalRequests()).toBe(3);
    expect(persist.mock.calls.at(-1)).toEqual([
      'run-bills',
      { apiRequests: 3, lastUtcDay: '2026-09-28', onLastUtcDay: 1 },
    ]);

    // A step that starts after midnight starts on the new day.
    meter.beginStep('run-next', new Date(clock.now()));
    await meter.onConsumed(usageAt(clock.now()));
    expect(persist.mock.calls.at(-1)).toEqual([
      'run-next',
      { apiRequests: 1, lastUtcDay: '2026-09-28', onLastUtcDay: 1 },
    ]);
    expect(meter.requestsToday()).toBe(2);
  });

  it('one step across two UTC midnights persists its last day and its count on it after every request (M1-12 AC9)', async () => {
    const persist = vi.fn<PersistStepRequests>(async () => undefined);
    const clock = manualClock(Date.parse('2026-10-03T23:00:00.000Z'));
    const meter = createRequestMeter(persist, clock);
    meter.beginStep('run-bills', new Date(clock.now()));
    const requestsAt = [
      ...Array.from({ length: 10 }, () => '2026-10-03T23:59:00.000Z'),
      ...Array.from({ length: 5 }, () => '2026-10-04T12:00:00.000Z'),
      ...Array.from({ length: 3 }, () => '2026-10-05T00:01:00.000Z'),
    ];
    for (const at of requestsAt) {
      clock.set(Date.parse(at));
      await meter.onConsumed(usageAt(clock.now()));
    }
    const persisted = persist.mock.calls.map(([, counts]) => counts);
    expect(persisted[9]).toEqual({ apiRequests: 10, lastUtcDay: '2026-10-03', onLastUtcDay: 10 });
    expect(persisted[10]).toEqual({ apiRequests: 11, lastUtcDay: '2026-10-04', onLastUtcDay: 1 });
    expect(persisted[14]).toEqual({ apiRequests: 15, lastUtcDay: '2026-10-04', onLastUtcDay: 5 });
    expect(persisted.at(-1)).toEqual({
      apiRequests: 18,
      lastUtcDay: '2026-10-05',
      onLastUtcDay: 3,
    });
    expect(meter.requestsToday()).toBe(3);
  });

  it('follows the usage day, not its own clock: a request the tracker dated before midnight counts there', async () => {
    const persist = vi.fn<PersistStepRequests>(async () => undefined);
    const clock = manualClock(AFTER_MIDNIGHT);
    const meter = createRequestMeter(persist, clock);
    meter.beginStep('run-bills', new Date(BEFORE_MIDNIGHT));
    await meter.onConsumed(usageAt(BEFORE_MIDNIGHT));
    expect(persist.mock.calls.at(-1)?.[1]).toEqual({
      apiRequests: 1,
      lastUtcDay: '2026-09-27',
      onLastUtcDay: 1,
    });
    // The meter's clock reads 09-28: none of today's requests yet.
    expect(meter.requestsToday()).toBe(0);
  });
});
