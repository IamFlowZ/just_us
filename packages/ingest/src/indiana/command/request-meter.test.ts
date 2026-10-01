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

describe('createRequestMeter', () => {
  it('counts per step and in total, persisting the running step total after each request', async () => {
    const persist = vi.fn<PersistStepRequests>(async () => undefined);
    const clock = manualClock(BEFORE_MIDNIGHT);
    const meter = createRequestMeter(persist, clock);
    meter.beginStep('run-sessions', new Date(clock.now()));
    await meter.onConsumed();
    meter.beginStep('run-people', new Date(clock.now()));
    await meter.onConsumed();
    await meter.onConsumed();
    expect(meter.stepRequests()).toBe(2);
    expect(meter.totalRequests()).toBe(3);
    expect(meter.requestsToday()).toBe(3);
    expect(persist.mock.calls).toEqual([
      ['run-sessions', { apiRequests: 1, apiRequestsAfterStartDay: 0 }],
      ['run-people', { apiRequests: 1, apiRequestsAfterStartDay: 0 }],
      ['run-people', { apiRequests: 2, apiRequestsAfterStartDay: 0 }],
    ]);
  });

  it('persists nothing for a dry-run step (no run id) but still counts', async () => {
    const persist = vi.fn<PersistStepRequests>(async () => undefined);
    const clock = manualClock(BEFORE_MIDNIGHT);
    const meter = createRequestMeter(persist, clock);
    meter.beginStep(null, new Date(clock.now()));
    await meter.onConsumed();
    await meter.onConsumed();
    expect(persist).not.toHaveBeenCalled();
    expect(meter.stepRequests()).toBe(2);
    expect(meter.totalRequests()).toBe(2);
  });

  it('counts requests made before any step began, without persisting them', async () => {
    const persist = vi.fn<PersistStepRequests>(async () => undefined);
    const meter = createRequestMeter(persist, manualClock(BEFORE_MIDNIGHT));
    await meter.onConsumed();
    expect(meter.totalRequests()).toBe(1);
    expect(persist).not.toHaveBeenCalled();
  });

  it('propagates a failed write so the request fails instead of going uncounted', async () => {
    const clock = manualClock(BEFORE_MIDNIGHT);
    const meter = createRequestMeter(async () => {
      throw new Error('database unavailable');
    }, clock);
    meter.beginStep('run-bills', new Date(clock.now()));
    await expect(meter.onConsumed()).rejects.toThrow('database unavailable');
    expect(meter.stepRequests()).toBe(1);
  });

  it('notices the UTC day change: today restarts at zero, and the step persists its requests after its start day', async () => {
    const persist = vi.fn<PersistStepRequests>(async () => undefined);
    const clock = manualClock(BEFORE_MIDNIGHT);
    const meter = createRequestMeter(persist, clock);
    meter.beginStep('run-bills', new Date(clock.now()));
    await meter.onConsumed();
    await meter.onConsumed();
    expect(meter.requestsToday()).toBe(2);

    clock.set(AFTER_MIDNIGHT);
    expect(meter.requestsToday()).toBe(0);
    await meter.onConsumed();
    expect(meter.requestsToday()).toBe(1);
    expect(meter.stepRequests()).toBe(3);
    expect(meter.totalRequests()).toBe(3);
    expect(persist.mock.calls.at(-1)).toEqual([
      'run-bills',
      { apiRequests: 3, apiRequestsAfterStartDay: 1 },
    ]);

    // A step that starts after midnight starts on the new day.
    meter.beginStep('run-next', new Date(clock.now()));
    await meter.onConsumed();
    expect(persist.mock.calls.at(-1)).toEqual([
      'run-next',
      { apiRequests: 1, apiRequestsAfterStartDay: 0 },
    ]);
    expect(meter.requestsToday()).toBe(2);
  });
});
