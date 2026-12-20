/**
 * The per-client rate limit, in memory. Buckets are keyed by an HMAC of the client's network under
 * a random per-process key, so no IP address or network string is ever stored, logged or exported,
 * and a restart forgets everything.
 */
import { createHmac, randomBytes } from 'node:crypto';
import {
  createTokenBucketState,
  type RateLimitPolicy,
  type TokenBucketState,
  takeToken,
} from '@just-us/shared';
import { toClientNetwork } from './client-network.js';

export type RateLimitDecision =
  | { readonly kind: 'allowed' }
  | { readonly kind: 'limited'; readonly retryAfterSeconds: number };

export interface ClientRateLimiter {
  /** Takes one token for the client's network at `now`, or refuses without taking one. */
  readonly take: (clientAddress: string, now: number) => RateLimitDecision;
  /** Tracked networks (tests and the size-cap test only; never logged). */
  readonly size: () => number;
}

export interface ClientRateLimiterOptions {
  readonly policy: RateLimitPolicy;
  readonly maxTrackedClients: number;
  /** Default crypto.randomBytes(32): per-process HMAC key, never persisted, logged or exported. */
  readonly hmacKey?: Uint8Array;
}

const HMAC_KEY_BYTES = 32;
/** 22 base64url characters = 132 bits of HMAC-SHA256 (the design's 128-bit truncation, rounded up to whole characters). */
const BUCKET_KEY_CHARACTERS = 22;
const MILLISECONDS_PER_SECOND = 1_000;
const ALLOWED: RateLimitDecision = Object.freeze({ kind: 'allowed' });

/**
 * Map<HMAC(key, network) → TokenBucketState>. A refused take leaves the state unchanged. An entry is
 * dropped once its bucket would be full again (swept lazily on take; at most burst / rate after the
 * client's last lookup, 10 minutes with the defaults). When the map is full after a sweep, the entry
 * whose last lookup is oldest goes first (an allowed take re-inserts its entry at the end).
 */
export function createClientRateLimiter(options: ClientRateLimiterOptions): ClientRateLimiter {
  const { policy, maxTrackedClients } = options;
  if (!Number.isInteger(maxTrackedClients) || maxTrackedClients < 1) {
    throw new RangeError(
      `createClientRateLimiter: maxTrackedClients must be an integer >= 1, got ${maxTrackedClients}`,
    );
  }
  if (!(policy.burst >= 1) || !(policy.tokensPerSecond > 0)) {
    throw new RangeError(
      'createClientRateLimiter: the policy needs burst >= 1 and a positive rate',
    );
  }
  const hmacKey = options.hmacKey ?? randomBytes(HMAC_KEY_BYTES);
  // The limiter's one piece of mutable state, by design (§6): it lives only in this closure.
  const buckets = new Map<string, TokenBucketState>();

  const bucketKeyOf = (clientAddress: string): string =>
    createHmac('sha256', hmacKey)
      .update(toClientNetwork(clientAddress))
      .digest('base64url')
      .slice(0, BUCKET_KEY_CHARACTERS);

  const fullAgainAt = (state: TokenBucketState): number =>
    state.updatedAt +
    ((policy.burst - state.tokens) / policy.tokensPerSecond) * MILLISECONDS_PER_SECOND;

  const sweep = (now: number): void => {
    for (const [key, state] of buckets) {
      if (fullAgainAt(state) <= now) {
        buckets.delete(key);
      }
    }
  };

  const evictOldest = (): void => {
    const oldest = buckets.keys().next();
    if (oldest.done !== true) {
      buckets.delete(oldest.value);
    }
  };

  return Object.freeze({
    take: (clientAddress: string, now: number): RateLimitDecision => {
      sweep(now);
      const key = bucketKeyOf(clientAddress);
      const current = buckets.get(key);
      const taken = takeToken(current ?? createTokenBucketState(policy, now), policy, now);
      if (taken.waitMs > 0) {
        return Object.freeze({
          kind: 'limited',
          retryAfterSeconds: Math.ceil(taken.waitMs / MILLISECONDS_PER_SECOND),
        });
      }
      buckets.delete(key);
      if (buckets.size >= maxTrackedClients) {
        evictOldest();
      }
      buckets.set(key, taken.state);
      return ALLOWED;
    },
    size: (): number => buckets.size,
  });
}
