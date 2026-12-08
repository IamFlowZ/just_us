import type { RateLimitPolicy } from './host-policy.js';

const MILLISECONDS_PER_SECOND = 1_000;

/** Floating-point slack so 6000.000000000001 ms still rounds to a 6 s wait. */
const WAIT_ROUNDING_TOLERANCE_MS = 1e-6;

/**
 * M1-12 decision: the most tokens the bucket holds at the instant a server pause ends. One probe
 * request leaves when the pause ends and the rest follow at the refill spacing. A server that is
 * not ready yet therefore costs one attempt (and one daily-budget slot), not `burst` of them. The
 * price is at most (burst − 1) / tokensPerSecond of extra wait: none on Open States (burst 1),
 * 6.5 s on Congress.gov (burst 10), 0.5 s on the polite hosts (burst 2).
 */
export const TOKENS_AT_PAUSE_END = 1;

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

/** `tokens` after `elapsedMs` of refill at the policy rate, uncapped. */
function refilled(tokens: number, elapsedMs: number, policy: RateLimitPolicy): number {
  return tokens + (elapsedMs / MILLISECONDS_PER_SECOND) * policy.tokensPerSecond;
}

/**
 * The tokens at `takeAt`. A refill that crosses the end of a pause is cut to TOKENS_AT_PAUSE_END at
 * that instant and continues normally after it; any other refill is capped at burst.
 */
function tokensAt(state: TokenBucketState, policy: RateLimitPolicy, takeAt: number): number {
  if (state.pausedUntil > state.updatedAt) {
    const atPauseEnd = Math.min(
      TOKENS_AT_PAUSE_END,
      refilled(state.tokens, state.pausedUntil - state.updatedAt, policy),
    );
    return Math.min(policy.burst, refilled(atPauseEnd, takeAt - state.pausedUntil, policy));
  }
  return Math.min(
    policy.burst,
    refilled(state.tokens, Math.max(0, takeAt - state.updatedAt), policy),
  );
}

/**
 * Refills by elapsed time (capped at burst), reserves one token, and reports how long the caller
 * must sleep. A pause defers the take to its end. A refill that crosses the end of a pause is cut
 * to TOKENS_AT_PAUSE_END at that instant and continues normally after it (rate = tokens per ms):
 *   takeAt  = max(now, pausedUntil)
 *   tokens' = pausedUntil > updatedAt
 *             ? min(burst, min(TOKENS_AT_PAUSE_END, tokens + (pausedUntil − updatedAt) · rate)
 *                          + (takeAt − pausedUntil) · rate)
 *             : min(burst, tokens + max(0, takeAt − updatedAt) · rate)
 *   readyAt = tokens' ≥ 1 ? takeAt : takeAt + (1 − tokens') / rate
 *   waitMs  = max(0, ceil(readyAt − now − WAIT_ROUNDING_TOLERANCE_MS))
 * Concurrent callers each reserve (tokens go below zero), so they get strictly later slots.
 * `pausedUntil > updatedAt` holds exactly for the first take whose refill interval crosses the
 * end of a pause. That take moves `updatedAt` to at least `pausedUntil`, so the cut applies once
 * per pause; a later, longer pause cuts again at its own end.
 */
export function takeToken(
  state: TokenBucketState,
  policy: RateLimitPolicy,
  now: number,
): { readonly state: TokenBucketState; readonly waitMs: number } {
  const takeAt = Math.max(now, state.pausedUntil);
  const refilledTokens = tokensAt(state, policy, takeAt);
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
 * taken again in their original order: a pause voids the slots they were planned without. Also
 * used when a waiting caller abandons its wait (rate-limiter.ts): its token comes back and the
 * callers behind it are taken again. A refill can only have absorbed a reservation (hit the burst
 * cap) once its slot has passed, so for callers whose slot is still ahead this restores the bucket
 * exactly as if they had never reserved. The result is capped at burst, which bounds the one
 * exception: a caller whose slot passed a moment ago but who has not resumed yet.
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
