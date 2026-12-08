import type { Clock } from '../clock.js';

/**
 * Test-only: the M1-03 review's virtual clock, for driving the rate limiter through thousands of
 * randomised timelines without real or fake timers. Not exported from the package index.
 */

/** Most timer firings one `run` may make: a wait that never ends fails instead of spinning. */
const MAX_VIRTUAL_STEPS = 200_000;

interface VirtualTimer {
  /** Virtual epoch ms the timer fires at. */
  readonly at: number;
  /** Creation order: same-instant timers fire in it. */
  readonly sequence: number;
  readonly fire: () => void;
}

/** A clock whose time moves only when `run` fires the next timer. */
export interface VirtualClock {
  /** now() = virtual ms; sleep(ms, signal) resolves when run() reaches now + ms, rejects with signal.reason on abort (its timer removed). */
  readonly clock: Clock;
  /** Schedules `action` at a virtual instant (an instant already past fires at the current one). */
  readonly at: (epochMs: number, action: () => void) => void;
  /**
   * Fires timers in (time, insertion) order, setting now to each timer's time. It always flushes
   * (setImmediate) before moving to a later instant, and also between same-instant timers when
   * `flushBetweenTimers`. Ends when no timer is left after a flush; throws past 200,000 steps.
   */
  readonly run: (options: { readonly flushBetweenTimers: boolean }) => Promise<void>;
}

/** Lets every pending promise job run: a setImmediate callback runs only once the microtask queue is empty. */
function flushPromiseJobs(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

/** Creates a virtual clock at `startAt` with no timers. */
export function createVirtualClock(startAt: number): VirtualClock {
  // The clock's own state: the current instant and the pending timers. Private to this closure.
  let now = startAt;
  let nextSequence = 0;
  const timers = new Set<VirtualTimer>();

  const schedule = (at: number, fire: () => void): VirtualTimer => {
    const timer: VirtualTimer = { at: Math.max(at, now), sequence: nextSequence, fire };
    nextSequence += 1;
    timers.add(timer);
    return timer;
  };

  const earliestTimer = (): VirtualTimer | undefined => {
    let earliest: VirtualTimer | undefined;
    for (const timer of timers) {
      if (
        earliest === undefined ||
        timer.at < earliest.at ||
        (timer.at === earliest.at && timer.sequence < earliest.sequence)
      ) {
        earliest = timer;
      }
    }
    return earliest;
  };

  const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(signal.reason);
        return;
      }
      const onAbort = (): void => {
        timers.delete(timer);
        reject(signal?.reason);
      };
      const timer = schedule(now + ms, () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      });
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  const run = async (options: { readonly flushBetweenTimers: boolean }): Promise<void> => {
    await flushPromiseJobs();
    for (let steps = 1; ; steps += 1) {
      const timer = earliestTimer();
      if (timer === undefined) {
        return;
      }
      if (steps > MAX_VIRTUAL_STEPS) {
        throw new Error(
          `virtual clock: more than ${MAX_VIRTUAL_STEPS} timers fired; a wait never ends`,
        );
      }
      timers.delete(timer);
      now = Math.max(now, timer.at);
      timer.fire();
      const next = earliestTimer();
      if (options.flushBetweenTimers || next === undefined || next.at > now) {
        await flushPromiseJobs();
      }
    }
  };

  return Object.freeze({
    clock: Object.freeze({ now: (): number => now, sleep }),
    at: (epochMs: number, action: () => void): void => {
      schedule(epochMs, action);
    },
    run,
  });
}

/** The review harness's LCG (s = s · 1664525 + 1013904223 mod 2^32): deterministic per seed, in [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}
