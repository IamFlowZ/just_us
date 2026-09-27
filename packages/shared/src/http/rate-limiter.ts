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
  /** Reserves a slot and sleeps until it; resolves with the ms actually waited. Rejects on abort. */
  readonly acquire: (signal?: AbortSignal) => Promise<number>;
  /**
   * Server pushback (429/503): nobody leaves before `epochMs`. Callers already waiting re-enter the
   * bucket in their original order, so the queue drains at the normal spacing once the pause ends
   * (at most `burst` together) instead of all at once. Never shortens a pause.
   */
  readonly pauseUntil: (epochMs: number) => void;
}

/** Creates a limiter with a full bucket. One per host per client. */
export function createRateLimiter(policy: RateLimitPolicy, clock: Clock): RateLimiter {
  let bucket: TokenBucketState = createTokenBucketState(policy, clock.now());
  // Callers still asleep, in the order they reserved, each with the epoch ms it is due to leave at;
  // a pause re-plans these. Private to this limiter and updated in place, so an acquire stays O(1)
  // however many callers queue behind a slow host.
  const dueAtByReservation = new Map<symbol, number>();

  const dueAtOf = (reservation: symbol): number => {
    const dueAt = dueAtByReservation.get(reservation);
    if (dueAt === undefined) {
      throw new Error('RateLimiter: a waiting caller lost its reservation');
    }
    return dueAt;
  };

  const acquire = async (signal?: AbortSignal): Promise<number> => {
    const startedAt = clock.now();
    const taken = takeToken(bucket, policy, startedAt);
    bucket = taken.state;
    if (taken.waitMs === 0) {
      return 0;
    }
    const reservation = Symbol('rate-limit reservation');
    dueAtByReservation.set(reservation, startedAt + taken.waitMs);
    try {
      // Advances by exactly what was slept and never re-reads the clock, so the wait ends even on
      // a clock whose `now` does not move (the fixture-replay clock, whose sleep resolves at once).
      // Each pass re-reads the due time, which a pause set meanwhile may have moved later.
      let sleptUntil = startedAt;
      for (let dueAt = dueAtOf(reservation); dueAt > sleptUntil; dueAt = dueAtOf(reservation)) {
        await clock.sleep(dueAt - sleptUntil, signal);
        sleptUntil = dueAt;
      }
    } finally {
      dueAtByReservation.delete(reservation);
    }
    return clock.now() - startedAt;
  };

  const pauseUntil = (epochMs: number): void => {
    const now = clock.now();
    if (epochMs <= Math.max(now, bucket.pausedUntil)) {
      return; // no later than the current pause, or already over: nobody's slot moves
    }
    // The waiting callers' slots were planned without this pause: return their tokens and reserve
    // again in the same order, now planned after it.
    bucket = returnReservedTokens(
      pauseTokenBucket(bucket, epochMs),
      policy,
      dueAtByReservation.size,
    );
    for (const reservation of dueAtByReservation.keys()) {
      const retaken = takeToken(bucket, policy, now);
      bucket = retaken.state;
      dueAtByReservation.set(reservation, now + retaken.waitMs);
    }
  };

  return Object.freeze({ acquire, pauseUntil });
}
