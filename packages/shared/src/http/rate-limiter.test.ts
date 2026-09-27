import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { systemClock } from './clock.js';
import { perMinute, perSecond } from './host-policy.js';
import { createRateLimiter, type RateLimiter } from './rate-limiter.js';
import { fixedNowReplayClock, rejectionOf, settle } from './testing/fake-http.js';

const START = Date.parse('2026-09-27T12:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

/** Starts `count` acquires now; resolves, in acquire order, with the ms after START each left. */
function acquireMany(limiter: RateLimiter, count: number): Promise<readonly number[]> {
  return Promise.all(
    Array.from({ length: count }, () => limiter.acquire().then(() => Date.now() - START)),
  );
}

describe('createRateLimiter (fake timers): burst and refill', () => {
  it('starts 12 acquires at 10/min burst 2 at 0, 0, 6 s, 12 s, …', async () => {
    const limiter = createRateLimiter(perMinute(10, 2), systemClock);
    const startedAtSeconds: number[] = [];
    const acquisitions = Array.from({ length: 12 }, () =>
      limiter.acquire().then(() => startedAtSeconds.push((Date.now() - START) / 1_000)),
    );
    await vi.runAllTimersAsync();
    await Promise.all(acquisitions);
    expect(startedAtSeconds).toEqual([0, 0, 6, 12, 18, 24, 30, 36, 42, 48, 54, 60]);
  });

  it('resolves with the milliseconds actually waited', async () => {
    const limiter = createRateLimiter(perSecond(1, 1), systemClock);
    const first = limiter.acquire();
    const second = limiter.acquire();
    await vi.runAllTimersAsync();
    expect(await first).toBe(0);
    expect(await second).toBe(1_000);
  });

  it('pauseUntil holds pending and future acquires, then releases them in order at the refill spacing', async () => {
    const limiter = createRateLimiter(perSecond(1, 1), systemClock);
    const resolved: (readonly [string, number])[] = [];
    await limiter.acquire();
    const pending = limiter.acquire().then(() => resolved.push(['pending', Date.now() - START]));
    await vi.advanceTimersByTimeAsync(500);
    limiter.pauseUntil(START + 30_000);
    const future = limiter.acquire().then(() => resolved.push(['future', Date.now() - START]));
    await vi.runAllTimersAsync();
    await Promise.all([pending, future]);
    // Burst 1: one leaves when the pause ends, the next one refill (1 s) later, in queue order.
    expect(resolved).toEqual([
      ['pending', 30_000],
      ['future', 31_000],
    ]);
  });

  it('rejects with the abort reason when the signal fires while waiting', async () => {
    const limiter = createRateLimiter(perSecond(1, 1), systemClock);
    await limiter.acquire();
    const controller = new AbortController();
    const waiting = limiter.acquire(controller.signal);
    const rejection = expect(waiting).rejects.toThrow('stop');
    controller.abort(new Error('stop'));
    await rejection;
  });
});

describe('createRateLimiter (fake timers): a pause releases its queue at the bucket spacing', () => {
  it('re-plans callers already waiting: 10/s burst 1 paused for 1 s leaves at 0, 1 001, 1 101, …', async () => {
    const limiter = createRateLimiter(perSecond(10, 1), systemClock);
    const resolvedAt = acquireMany(limiter, 5);
    await vi.advanceTimersByTimeAsync(1);
    limiter.pauseUntil(START + 1_001);
    await vi.runAllTimersAsync();
    // Not 0, 1 001, 1 001, 1 001, 1 001: the queue re-enters the bucket instead of bursting out.
    expect(await resolvedAt).toEqual([0, 1_001, 1_101, 1_201, 1_301]);
  });

  it('spaces callers that arrive during the pause from its end', async () => {
    const limiter = createRateLimiter(perSecond(10, 1), systemClock);
    await limiter.acquire();
    await vi.advanceTimersByTimeAsync(1);
    limiter.pauseUntil(START + 1_001);
    const resolvedAt = acquireMany(limiter, 4);
    await vi.runAllTimersAsync();
    expect(await resolvedAt).toEqual([1_001, 1_101, 1_201, 1_301]);
  });

  it('moves callers whose slot lies past a short pause too, so the spacing never shrinks', async () => {
    const limiter = createRateLimiter(perSecond(10, 1), systemClock);
    const resolvedAt = acquireMany(limiter, 5); // slots 0, 100, 200, 300, 400
    await vi.advanceTimersByTimeAsync(1);
    limiter.pauseUntil(START + 250);
    await vi.runAllTimersAsync();
    expect(await resolvedAt).toEqual([0, 250, 350, 450, 550]);
  });

  it('re-plans the queue again when a longer pause arrives', async () => {
    const limiter = createRateLimiter(perSecond(10, 1), systemClock);
    const resolvedAt = acquireMany(limiter, 3);
    await vi.advanceTimersByTimeAsync(1);
    limiter.pauseUntil(START + 1_001);
    await vi.advanceTimersByTimeAsync(499);
    limiter.pauseUntil(START + 2_001);
    await vi.runAllTimersAsync();
    expect(await resolvedAt).toEqual([0, 2_001, 2_101]);
  });

  it('keeps refilling through the pause, so at most burst callers leave together when it ends', async () => {
    const limiter = createRateLimiter(perSecond(10, 3), systemClock);
    const resolvedAt = acquireMany(limiter, 7);
    await vi.advanceTimersByTimeAsync(1);
    limiter.pauseUntil(START + 1_001);
    await vi.runAllTimersAsync();
    expect(await resolvedAt).toEqual([0, 0, 0, 1_001, 1_001, 1_001, 1_101]);
  });

  it('forgets an aborted caller, so a later pause re-plans only those still waiting', async () => {
    const limiter = createRateLimiter(perSecond(10, 1), systemClock);
    await limiter.acquire();
    const controller = new AbortController();
    const abandoned = settle(limiter.acquire(controller.signal));
    const remaining = limiter.acquire().then(() => Date.now() - START);
    limiter.pauseUntil(START + 1_000);
    controller.abort(new Error('stop'));
    expect(rejectionOf(await abandoned)).toMatchObject({ message: 'stop' });
    limiter.pauseUntil(START + 2_000);
    await vi.runAllTimersAsync();
    // Had the aborted caller stayed queued, it would have taken the 2 000 ms slot.
    expect(await remaining).toBe(2_000);
  });

  it('terminates on the fixed-now replay clock when a pause catches a caller mid-sleep', async () => {
    const replay = fixedNowReplayClock(START);
    const limiter = createRateLimiter(perSecond(1, 1), replay.clock);
    await limiter.acquire();
    const queued = limiter.acquire(); // asleep toward its slot 1 s out
    limiter.pauseUntil(START + 30_000); // set before that sleep resolves
    const afterPause = limiter.acquire();
    // The frozen clock never moves, so neither caller measures any time waited.
    await expect(Promise.all([queued, afterPause])).resolves.toEqual([0, 0]);
    // queued: to its old slot, then on to its re-planned one at 30 s; afterPause: once, to 31 s.
    expect(replay.sleeps).toEqual([1_000, 31_000, 29_000]);
  });
});
