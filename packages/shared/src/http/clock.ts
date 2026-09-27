/** Time as the HTTP client sees it. Injected so tests control rate limits, backoff and timestamps. */
export interface Clock {
  /** Epoch milliseconds. */
  readonly now: () => number;
  /** Resolves after `ms`; rejects with `signal.reason` if the signal aborts first (or already has). */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function sleepOnGlobalTimer(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    // `setTimeout` is resolved on globalThis at call time, so vi.useFakeTimers() controls it.
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** `Date.now` plus the global `setTimeout`, both looked up at call time so fake timers control them. */
export const systemClock: Clock = Object.freeze({
  now: (): number => Date.now(),
  sleep: sleepOnGlobalTimer,
});

/**
 * A clock that never waits, for tests and fixture replays: `sleep` resolves at once and moves this
 * clock's own `now` forward to the moment the sleep would have ended. Rate-limit waits, server
 * pauses and backoff therefore finish immediately while timestamps (`fetchedAt`, attempt durations,
 * the daily-budget day) still advance as they would in real time. Concurrent sleeps do not add up:
 * `now` moves to the latest wake-up asked for. Honours `signal` like {@link systemClock}.
 *
 * @param startAt Epoch ms the clock starts at. Default: `Date.now()` when the clock is created.
 * @throws RangeError when `startAt` is not finite. A sleep of negative or non-finite `ms` rejects
 * with a RangeError instead of corrupting `now` (no caller in this package asks for one).
 */
export function instantClock(startAt: number = Date.now()): Clock {
  if (!Number.isFinite(startAt)) {
    throw new RangeError(`instantClock: startAt must be a finite epoch ms, got ${startAt}`);
  }
  let current = startAt;
  const sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
    if (!Number.isFinite(ms) || ms < 0) {
      return Promise.reject(
        new RangeError(`instantClock: sleep needs a finite ms >= 0, got ${ms}`),
      );
    }
    if (signal?.aborted === true) {
      return Promise.reject(signal.reason);
    }
    const wakeAt = current + ms;
    // A promise job rather than queueMicrotask, which fake timers may replace.
    return Promise.resolve().then(() => {
      if (signal?.aborted === true) {
        return Promise.reject(signal.reason);
      }
      current = Math.max(current, wakeAt);
      return undefined;
    });
  };
  return Object.freeze({ now: (): number => current, sleep });
}
