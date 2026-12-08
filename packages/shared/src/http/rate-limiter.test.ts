import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { instantClock, systemClock } from './clock.js';
import { perMinute, perSecond } from './host-policy.js';
import { createRateLimiter, type RateLimiter } from './rate-limiter.js';
import { fixedNowReplayClock, fulfilledValue, rejectionOf, settle } from './testing/fake-http.js';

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

  it('one caller leaves when a pause ends, the rest at the bucket spacing (M1-12: one probe)', async () => {
    const limiter = createRateLimiter(perSecond(10, 3), systemClock);
    const resolvedAt = acquireMany(limiter, 7);
    await vi.advanceTimersByTimeAsync(1);
    limiter.pauseUntil(START + 1_001);
    await vi.runAllTimersAsync();
    // Before M1-12 the bucket refilled to burst through the pause: 1 001, 1 001, 1 001, 1 101.
    expect(await resolvedAt).toEqual([0, 0, 0, 1_001, 1_101, 1_201, 1_301]);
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

describe('createRateLimiter (fake timers): pausedUntil (M1-12)', () => {
  it('is 0 until paused, then the pause end, and a shorter pause never lowers it', () => {
    const limiter = createRateLimiter(perSecond(10, 1), systemClock);
    expect(limiter.pausedUntil()).toBe(0);
    limiter.pauseUntil(START + 10_000);
    expect(limiter.pausedUntil()).toBe(START + 10_000);
    limiter.pauseUntil(START + 5_000);
    expect(limiter.pausedUntil()).toBe(START + 10_000);
    limiter.pauseUntil(START + 20_000);
    expect(limiter.pausedUntil()).toBe(START + 20_000);
  });

  it('stays at the end of a pause that has passed', async () => {
    const limiter = createRateLimiter(perSecond(10, 1), systemClock);
    limiter.pauseUntil(START + 1_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(limiter.pausedUntil()).toBe(START + 1_000);
  });
});

describe('createRateLimiter (fake timers): an abandoned wait returns its token (M1-12)', () => {
  /** Starts `count` acquires now, each with its own controller; settles each with its departure offset. */
  function acquireAbortable(limiter: RateLimiter, count: number) {
    return Array.from({ length: count }, () => {
      const controller = new AbortController();
      const departure = settle(limiter.acquire(controller.signal).then(() => Date.now() - START));
      return { controller, departure };
    });
  }

  it("the card's example: ten abandoned Open States waits no longer push the next caller back a minute", async () => {
    // Open States after M1-13 R1: 10/min, burst 1. c1 leaves at once; c2…c12 are due at 6 s … 66 s.
    const limiter = createRateLimiter(perMinute(10, 1), systemClock);
    const callers = acquireAbortable(limiter, 12);
    await vi.advanceTimersByTimeAsync(1_000);
    for (const caller of callers.slice(2)) {
      caller.controller.abort(new Error('stop'));
    }
    await vi.advanceTimersByTimeAsync(1_000);
    const c13 = settle(limiter.acquire());
    await vi.runAllTimersAsync();
    // Right behind c2 (6 s): +12 s, having waited 10 s. Before M1-12: +72 s, a 70 s wait.
    expect(fulfilledValue(await c13)).toBe(10_000);
    expect(fulfilledValue(await (callers[0]?.departure ?? Promise.reject()))).toBe(0);
    expect(fulfilledValue(await (callers[1]?.departure ?? Promise.reject()))).toBe(6_000);
    for (const caller of callers.slice(2)) {
      expect(rejectionOf(await caller.departure)).toMatchObject({ message: 'stop' });
    }
  });

  it('keeps FIFO: the waiter behind an abandoned one takes its slot, and the one ahead keeps its own', async () => {
    const limiter = createRateLimiter(perMinute(10, 1), systemClock);
    const [c1, c2, c3, c4] = acquireAbortable(limiter, 4);
    await vi.advanceTimersByTimeAsync(1_000);
    c3?.controller.abort(new Error('stop'));
    await vi.runAllTimersAsync();
    expect(fulfilledValue(await (c1?.departure ?? Promise.reject()))).toBe(0);
    expect(fulfilledValue(await (c2?.departure ?? Promise.reject()))).toBe(6_000);
    expect(rejectionOf(await (c3?.departure ?? Promise.reject()))).toMatchObject({
      message: 'stop',
    });
    // c3's old slot, not +18 s.
    expect(fulfilledValue(await (c4?.departure ?? Promise.reject()))).toBe(12_000);
  });

  it('a wait abandoned during a pause hands the probe to the next waiter, at the pause end', async () => {
    const limiter = createRateLimiter(perSecond(1, 1), systemClock);
    const [, c2, c3] = acquireAbortable(limiter, 3);
    await vi.advanceTimersByTimeAsync(1);
    limiter.pauseUntil(START + 10_000);
    await vi.advanceTimersByTimeAsync(4_999);
    c2?.controller.abort(new Error('stop'));
    await vi.runAllTimersAsync();
    expect(rejectionOf(await (c2?.departure ?? Promise.reject()))).toMatchObject({
      message: 'stop',
    });
    // c3 was planned at 11 s, behind c2's probe; now it is the probe.
    expect(fulfilledValue(await (c3?.departure ?? Promise.reject()))).toBe(10_000);
  });

  it('rejects at once an acquire whose signal has already aborted, and it takes no slot', async () => {
    const limiter = createRateLimiter(perSecond(1, 1), systemClock);
    await limiter.acquire();
    const controller = new AbortController();
    controller.abort(new Error('already stopped'));
    const refused = settle(limiter.acquire(controller.signal));
    const next = settle(limiter.acquire().then(() => Date.now() - START));
    await vi.runAllTimersAsync();
    expect(rejectionOf(await refused)).toMatchObject({ message: 'already stopped' });
    // Due one refill after the first caller, as if the refused one had never asked.
    expect(fulfilledValue(await next)).toBe(1_000);
  });

  it("clears an abandoned waiter's timer and replaces the timers of the waiters it pulled forward", async () => {
    const limiter = createRateLimiter(perMinute(10, 1), systemClock);
    const [, , c3, c4] = acquireAbortable(limiter, 4);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(vi.getTimerCount()).toBe(3);
    c3?.controller.abort(new Error('stop'));
    await vi.advanceTimersByTimeAsync(0);
    // c3's timer is gone; c4's 18 s timer was cleared and a 12 s one set in its place.
    expect(vi.getTimerCount()).toBe(2);
    await vi.runAllTimersAsync();
    expect(fulfilledValue(await (c4?.departure ?? Promise.reject()))).toBe(12_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an abort still rejects with the caller reason when a re-plan woke the same waiter first', async () => {
    const limiter = createRateLimiter(perMinute(10, 1), systemClock);
    const [, c2, c3] = acquireAbortable(limiter, 3);
    await vi.advanceTimersByTimeAsync(1_000);
    // c2 leaves first, which wakes c3 early; c3's own abort lands in the same turn.
    c2?.controller.abort(new Error('c2 stops'));
    c3?.controller.abort(new Error('c3 stops'));
    await vi.runAllTimersAsync();
    expect(rejectionOf(await (c3?.departure ?? Promise.reject()))).toMatchObject({
      message: 'c3 stops',
    });
    // Both tokens are back: the next caller is due one refill after c1.
    const next = settle(limiter.acquire().then(() => Date.now() - START));
    await vi.runAllTimersAsync();
    expect(fulfilledValue(await next)).toBe(6_000);
  });
});

describe('createRateLimiter: abandoned waits terminate on clocks that never wait (M1-12)', () => {
  it('on the fixed-now replay clock, whose sleeps ignore signals', async () => {
    const replay = fixedNowReplayClock(START);
    const limiter = createRateLimiter(perSecond(1, 1), replay.clock);
    await limiter.acquire();
    const controller = new AbortController();
    const abandoned = settle(limiter.acquire(controller.signal));
    const behind = settle(limiter.acquire());
    controller.abort(new Error('stop'));
    // The abandoned wait ends after its one (instant) sleep; the frozen clock measures no wait.
    expect(rejectionOf(await abandoned)).toMatchObject({ message: 'stop' });
    expect(fulfilledValue(await behind)).toBe(0);
    expect(replay.sleeps).toEqual([1_000, 2_000]);
    // The abandoned slot came back: the next caller is planned right after `behind`.
    await limiter.acquire();
    expect(replay.sleeps).toEqual([1_000, 2_000, 2_000]);
  });

  it('on instantClock(), whose now moves by what it slept', async () => {
    const clock = instantClock(START);
    const limiter = createRateLimiter(perSecond(1, 1), clock);
    await limiter.acquire();
    const controllers = [new AbortController(), new AbortController(), new AbortController()];
    const waits = controllers.map((controller) => settle(limiter.acquire(controller.signal)));
    const last = settle(limiter.acquire());
    for (const controller of controllers) {
      controller.abort(new Error('stop'));
    }
    for (const wait of waits) {
      expect(rejectionOf(await wait)).toMatchObject({ message: 'stop' });
    }
    // Every sleep completes at once: `last` resumed at its own slot before the re-plans reached it.
    expect(fulfilledValue(await last)).toBe(4_000);
    expect(clock.now()).toBe(START + 4_000);
  });
});
