import type { Clock } from './clock.js';
import type { RateLimitPolicy } from './host-policy.js';
import {
  createTokenBucketState,
  pauseTokenBucket,
  returnReservedTokens,
  type TokenBucketState,
  takeToken,
} from './token-bucket.js';

/** One host's limiter: the stateful edge around the pure token bucket. */
export interface RateLimiter {
  /**
   * Reserves a slot and sleeps until it; resolves with the ms actually waited. Rejects with the
   * signal's reason when the signal aborts first (or already has). A caller that leaves before it
   * resumes gives its token back. Every caller still waiting behind it is re-planned in order (one
   * slot earlier) and woken early, so an abandoned wait delays nobody (M1-12). Step 3 of the HTTP
   * client's attempt lifecycle (see createHttpClient), after the daily-budget slot is taken.
   */
  readonly acquire: (signal?: AbortSignal) => Promise<number>;
  /**
   * Server pushback (429/503): nobody leaves before `epochMs`. Callers already waiting re-enter the
   * bucket in their original order. One leaves when the pause ends and the rest follow at the
   * refill spacing (TOKENS_AT_PAUSE_END). Never shortens a pause.
   */
  readonly pauseUntil: (epochMs: number) => void;
  /** M1-12. Epoch ms at which the latest pause ends (in the past once it has ended); 0 if never paused. */
  readonly pausedUntil: () => number;
}

/** A sleeping caller: when it is due, and how to wake it early when a re-plan moves it earlier. */
interface Waiter {
  readonly dueAt: number;
  readonly wake: AbortController;
}

/** Abort reason meaning "your slot moved earlier": the waiter re-reads its due time and sleeps again. Never escapes `acquire`. */
const SLOT_MOVED_EARLIER = Symbol('rate-limit slot moved earlier');

/** Creates a limiter with a full bucket. One per host per client. */
export function createRateLimiter(policy: RateLimitPolicy, clock: Clock): RateLimiter {
  let bucket: TokenBucketState = createTokenBucketState(policy, clock.now());
  // Callers still asleep, in the order they reserved, each with the epoch ms it is due to leave at
  // and the controller that wakes it early. Pauses and abandoned waits re-plan these. Private to
  // this limiter and updated in place: `set` on an existing key keeps its position, so the map
  // stays in reservation order.
  const waiters = new Map<symbol, Waiter>();

  const waiterOf = (reservation: symbol): Waiter => {
    const waiter = waiters.get(reservation);
    if (waiter === undefined) {
      throw new Error('RateLimiter: a waiting caller lost its reservation');
    }
    return waiter;
  };

  /**
   * Gives back the tokens of `reservations` (plus `extraTokens` of callers that left) and takes them
   * again at `now`, in order. A reservation's slot depends only on the cumulative token count, so
   * re-taking gives each the slot it would have had without what changed (a pause, or a caller
   * that left). A waiter whose slot moved earlier is woken so it does not oversleep.
   */
  const replan = (now: number, reservations: readonly symbol[], extraTokens: number): void => {
    bucket = returnReservedTokens(bucket, policy, reservations.length + extraTokens);
    for (const reservation of reservations) {
      const previous = waiterOf(reservation);
      const retaken = takeToken(bucket, policy, now);
      bucket = retaken.state;
      const dueAt = now + retaken.waitMs;
      if (dueAt < previous.dueAt) {
        previous.wake.abort(SLOT_MOVED_EARLIER);
        waiters.set(reservation, { dueAt, wake: new AbortController() });
      } else {
        waiters.set(reservation, { dueAt, wake: previous.wake });
      }
    }
  };

  /** A caller that will not take its slot: its token goes back and everyone behind it moves up. */
  const leaveEarly = (reservation: symbol): void => {
    if (!waiters.has(reservation)) {
      return; // nothing reserved to give back (only after an impossible state, which propagates)
    }
    const reservations = [...waiters.keys()];
    const behind = reservations.slice(reservations.indexOf(reservation) + 1);
    waiters.delete(reservation);
    replan(clock.now(), behind, 1);
  };

  /**
   * Sleeps until the reservation is due. Advances by exactly what was slept and never re-reads the
   * clock after a full sleep, so the wait ends even on a clock whose `now` does not move (the
   * fixture-replay clock, whose sleep resolves at once). Each pass re-reads the due time, which a
   * pause may have moved later and an abandoned wait ahead may have moved earlier.
   */
  const sleepUntilDue = async (
    reservation: symbol,
    startedAt: number,
    signal: AbortSignal | undefined,
  ): Promise<void> => {
    let sleptUntil = startedAt;
    for (;;) {
      const { dueAt, wake } = waiterOf(reservation);
      if (dueAt <= sleptUntil) {
        return;
      }
      try {
        await clock.sleep(
          dueAt - sleptUntil,
          signal === undefined ? wake.signal : AbortSignal.any([signal, wake.signal]),
        );
        sleptUntil = dueAt;
      } catch (error) {
        if (signal?.aborted === true) {
          throw signal.reason; // the caller's reason wins, even if a wake landed first
        }
        if (error !== SLOT_MOVED_EARLIER) {
          throw error; // a clock failure: propagate
        }
        // Woken early: resume from now, never past the new due time (a frozen clock stays put).
        sleptUntil = Math.max(sleptUntil, Math.min(clock.now(), waiterOf(reservation).dueAt));
      }
      // A clock that ignores signals (the fixture-replay clock) still ends an aborted wait here.
      if (signal?.aborted === true) {
        throw signal.reason;
      }
    }
  };

  const acquire = async (signal?: AbortSignal): Promise<number> => {
    if (signal?.aborted === true) {
      throw signal.reason; // an aborted caller takes nothing
    }
    const startedAt = clock.now();
    const taken = takeToken(bucket, policy, startedAt);
    bucket = taken.state;
    if (taken.waitMs === 0) {
      return 0;
    }
    const reservation = Symbol('rate-limit reservation');
    waiters.set(reservation, { dueAt: startedAt + taken.waitMs, wake: new AbortController() });
    try {
      await sleepUntilDue(reservation, startedAt, signal);
    } catch (error) {
      leaveEarly(reservation);
      throw error;
    }
    waiters.delete(reservation);
    return clock.now() - startedAt;
  };

  const pauseUntil = (epochMs: number): void => {
    const now = clock.now();
    if (epochMs <= Math.max(now, bucket.pausedUntil)) {
      return; // no later than the current pause, or already over: nobody's slot moves
    }
    // The waiting callers' slots were planned without this pause: return their tokens and reserve
    // again in the same order, now planned after it.
    bucket = pauseTokenBucket(bucket, epochMs);
    replan(now, [...waiters.keys()], 0);
  };

  const pausedUntil = (): number => bucket.pausedUntil;

  return Object.freeze({ acquire, pauseUntil, pausedUntil });
}
