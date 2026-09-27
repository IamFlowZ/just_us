import type { RateLimitPolicy } from './host-policy.js';

const MILLISECONDS_PER_SECOND = 1_000;

/** Floating-point slack so 6000.000000000001 ms still rounds to a 6 s wait. */
const WAIT_ROUNDING_TOLERANCE_MS = 1e-6;

/** State of one host's bucket. Pure data; {@link takeToken} returns the next state. */
export interface TokenBucketState {
  /** May go negative: a reservation by a caller that is now sleeping. */
  readonly tokens: number;
  /** Epoch ms of the last refill. */
  readonly updatedAt: number;
  /** Epoch ms; set from a server 429/503 so every caller waits. 0 = not paused. */
  readonly pausedUntil: number;
}

/** A full bucket at `now`. */
export function createTokenBucketState(policy: RateLimitPolicy, now: number): TokenBucketState {
  return Object.freeze({ tokens: policy.burst, updatedAt: now, pausedUntil: 0 });
}

/**
 * Refills by elapsed time (capped at burst), reserves one token, and reports how long the caller
 * must sleep. A pause defers the take itself to its end, and the bucket keeps refilling through
 * the pause, so callers queued behind a pause leave at the normal spacing once it ends (at most
 * `burst` together) rather than all at once:
 *   takeAt  = max(now, pausedUntil)
 *   tokens  = min(burst, tokens + (takeAt − updatedAt) · tokensPerSecond / 1000)
 *   readyAt = tokens ≥ 1 ? takeAt : takeAt + (1 − tokens) / tokensPerSecond · 1000
 *   waitMs  = readyAt − now
 * Concurrent callers each reserve (tokens decrements below zero), so they get strictly later slots.
 */
export function takeToken(
  state: TokenBucketState,
  policy: RateLimitPolicy,
  now: number,
): { readonly state: TokenBucketState; readonly waitMs: number } {
  const takeAt = Math.max(now, state.pausedUntil);
  const elapsedMs = Math.max(0, takeAt - state.updatedAt);
  const refilledTokens = Math.min(
    policy.burst,
    state.tokens + (elapsedMs / MILLISECONDS_PER_SECOND) * policy.tokensPerSecond,
  );
  const readyAt =
    refilledTokens >= 1
      ? takeAt
      : takeAt + ((1 - refilledTokens) / policy.tokensPerSecond) * MILLISECONDS_PER_SECOND;
  const waitMs = Math.max(0, Math.ceil(readyAt - now - WAIT_ROUNDING_TOLERANCE_MS));
  return Object.freeze({
    state: Object.freeze({
      tokens: refilledTokens - 1,
      updatedAt: Math.max(takeAt, state.updatedAt),
      pausedUntil: state.pausedUntil,
    }),
    waitMs,
  });
}

/**
 * Holds every caller until `until` (never shortens an existing pause). Takes from now on are
 * planned after it; reservations made before it are the caller's to re-plan with
 * {@link returnReservedTokens} and {@link takeToken}.
 */
export function pauseTokenBucket(state: TokenBucketState, until: number): TokenBucketState {
  return Object.freeze({ ...state, pausedUntil: Math.max(state.pausedUntil, until) });
}

/**
 * Gives back the tokens of `count` reservations whose callers are still waiting, so they can be
 * taken again in their original order: a pause voids the slots they were planned without. A
 * refill can only have absorbed a reservation (hit the burst cap) once its slot has passed, so for
 * callers whose slot is still ahead this restores the bucket exactly as if they had never
 * reserved. The result is capped at burst, which bounds the one exception: a caller whose slot
 * passed a moment ago but who has not resumed yet.
 */
export function returnReservedTokens(
  state: TokenBucketState,
  policy: RateLimitPolicy,
  count: number,
): TokenBucketState {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`returnReservedTokens: count must be an integer >= 0, got ${count}`);
  }
  return Object.freeze({ ...state, tokens: Math.min(policy.burst, state.tokens + count) });
}
