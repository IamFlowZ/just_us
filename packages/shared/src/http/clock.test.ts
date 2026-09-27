import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { instantClock, systemClock } from './clock.js';

const START = Date.parse('2026-09-27T12:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('systemClock (fake timers)', () => {
  it('reads the faked Date and sleeps on the faked global setTimeout', async () => {
    expect(systemClock.now()).toBe(START);
    let woke = false;
    const sleeping = systemClock.sleep(1_000).then(() => {
      woke = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(woke).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await sleeping;
    expect(woke).toBe(true);
  });

  it('rejects with the abort reason, immediately when already aborted', async () => {
    const controller = new AbortController();
    const sleeping = systemClock.sleep(60_000, controller.signal);
    const rejection = expect(sleeping).rejects.toBe('cancelled');
    controller.abort('cancelled');
    await rejection;
    await expect(systemClock.sleep(1, controller.signal)).rejects.toBe('cancelled');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('instantClock', () => {
  it('starts at startAt and moves its own now forward by each sleep, without timers', async () => {
    const clock = instantClock(START);
    expect(clock.now()).toBe(START);
    await clock.sleep(30_000);
    expect(clock.now()).toBe(START + 30_000);
    await clock.sleep(0);
    expect(clock.now()).toBe(START + 30_000);
    expect(vi.getTimerCount()).toBe(0);
    // Date.now is untouched: only this clock's time moved.
    expect(Date.now()).toBe(START);
  });

  it('moves now to the latest wake-up when sleeps overlap, instead of adding them up', async () => {
    const clock = instantClock(START);
    await Promise.all([clock.sleep(2_000), clock.sleep(1_000)]);
    expect(clock.now()).toBe(START + 2_000);
  });

  it('starts at Date.now() when created without a start', () => {
    expect(instantClock().now()).toBe(START);
  });

  it('rejects with the abort reason, already aborted or aborted before the sleep resolves', async () => {
    const clock = instantClock(START);
    const alreadyAborted = new AbortController();
    alreadyAborted.abort('cancelled');
    await expect(clock.sleep(1_000, alreadyAborted.signal)).rejects.toBe('cancelled');

    const abortedWhileAsleep = new AbortController();
    const sleeping = clock.sleep(1_000, abortedWhileAsleep.signal);
    abortedWhileAsleep.abort('stopped');
    await expect(sleeping).rejects.toBe('stopped');
    expect(clock.now()).toBe(START);
  });

  it('rejects a negative or non-finite sleep and refuses a non-finite start', async () => {
    const clock = instantClock(START);
    await expect(clock.sleep(-1)).rejects.toBeInstanceOf(RangeError);
    await expect(clock.sleep(Number.NaN)).rejects.toBeInstanceOf(RangeError);
    await expect(clock.sleep(Number.POSITIVE_INFINITY)).rejects.toBeInstanceOf(RangeError);
    expect(clock.now()).toBe(START);
    expect(() => instantClock(Number.NaN)).toThrow(RangeError);
  });
});
