import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { systemClock } from './clock.js';
import { perMinute, perSecond } from './host-policy.js';
import { createRateLimiter } from './rate-limiter.js';

/**
 * Acceptance criterion: "Unit tests with fake timers cover: token bucket refill and burst." This
 * exercises the stateful edge (design §3.7) — createRateLimiter driven by the real systemClock under
 * vi.useFakeTimers(), matching how createHttpClient uses it by default.
 */
describe('createRateLimiter — refill and burst under fake timers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lets `burst` acquires through immediately, then spaces the rest by the refill interval', async () => {
    // Design's own test-plan example: 12 acquires at 10/min, burst 2, resolve at 0, 0, 6s, 12s, ...
    const limiter = createRateLimiter(perMinute(10, 2), systemClock);
    const promises = Array.from({ length: 12 }, () => limiter.acquire());
    await vi.runAllTimersAsync();
    const waited = await Promise.all(promises);
    expect(waited).toEqual([
      0, 0, 6_000, 12_000, 18_000, 24_000, 30_000, 36_000, 42_000, 48_000, 54_000, 60_000,
    ]);
  });

  it('a single acquire on a fresh, full bucket resolves with 0 ms waited', async () => {
    const limiter = createRateLimiter(perSecond(5, 5), systemClock);
    await expect(limiter.acquire()).resolves.toBe(0);
  });

  it('pauseUntil delays an already-pending acquire, not only ones issued afterwards', async () => {
    const limiter = createRateLimiter(perSecond(1, 1), systemClock);
    // First acquire consumes the sole burst token synchronously (0 ms wait).
    const first = limiter.acquire();
    // Second acquire must wait ~1000 ms for a refill; it is now suspended inside clock.sleep(1000).
    const second = limiter.acquire();
    // A 429/503 arrives for some other in-flight request to this host: pause everyone until t=5000.
    limiter.pauseUntil(5_000);
    await vi.runAllTimersAsync();
    expect(await first).toBe(0);
    // Without the pause this would resolve at ~1000 ms; the pause pushes it out to 5000 ms.
    expect(await second).toBe(5_000);
  });

  it('pauseUntil never pulls a wait earlier than the caller already scheduled', async () => {
    const limiter = createRateLimiter(perSecond(1, 1), systemClock);
    void limiter.acquire(); // drains the one token
    const second = limiter.acquire(); // needs ~1000 ms regardless
    limiter.pauseUntil(200); // shorter than the natural refill wait: must not shorten it
    await vi.runAllTimersAsync();
    expect(await second).toBe(1_000);
  });

  it('rejects a pending acquire with the signal reason when the caller aborts mid-wait', async () => {
    const limiter = createRateLimiter(perSecond(1, 1), systemClock);
    void limiter.acquire(); // drains the one token so the next call must wait
    const controller = new AbortController();
    const pending = limiter.acquire(controller.signal);
    // Attach a .catch() immediately so the rejection is never observably unhandled, even for a
    // single microtask under fake timers; assert on the captured reason afterwards.
    const observed = pending.catch((error: unknown) => error);
    const abortReason = new DOMException('cancelled', 'AbortError');
    controller.abort(abortReason);
    await vi.runAllTimersAsync();
    await expect(pending).rejects.toBe(abortReason);
    expect(await observed).toBe(abortReason);
  });

  it('two independent limiters (one per host) never share bucket state', async () => {
    const congressLimiter = createRateLimiter(perSecond(1, 1), systemClock);
    const censusLimiter = createRateLimiter(perSecond(1, 1), systemClock);
    await congressLimiter.acquire(); // drains congress's only token
    // Census's bucket is untouched and still has its own full burst.
    await expect(censusLimiter.acquire()).resolves.toBe(0);
  });
});
