import { describe, expect, it } from 'vitest';
import type { RateLimitPolicy } from './host-policy.js';
import { createTokenBucketState, pauseTokenBucket, takeToken } from './token-bucket.js';

/**
 * Acceptance criterion: "Unit tests with fake timers cover: token bucket refill and burst." This
 * is the pure core (design §3.7); no clock or fetch injection needed since every input is an
 * explicit epoch-ms number.
 */
describe('token bucket — burst and refill', () => {
  const policy: RateLimitPolicy = { tokensPerSecond: 2, burst: 3 };

  it('allows `burst` immediate takes with zero wait, then makes the next one wait', () => {
    let state = createTokenBucketState(policy, 0);
    const waits: number[] = [];
    for (let i = 0; i < policy.burst; i += 1) {
      const taken = takeToken(state, policy, 0);
      state = taken.state;
      waits.push(taken.waitMs);
    }
    expect(waits).toEqual([0, 0, 0]);
    const fourth = takeToken(state, policy, 0);
    // 1 token short at 2/s ⇒ 500 ms.
    expect(fourth.waitMs).toBe(500);
  });

  it('refills proportionally to elapsed time, capped at burst', () => {
    const state = createTokenBucketState(policy, 0); // tokens = 3 (full)
    const afterDraining = takeToken(
      takeToken(takeToken(state, policy, 0).state, policy, 0).state,
      policy,
      0,
    );
    // Bucket is now empty (0 tokens) at t=0. Half a second later, 2/s ⇒ +1 token.
    const half = takeToken(afterDraining.state, policy, 500);
    expect(half.waitMs).toBe(0);
    // A long idle period refills but never past `burst`.
    const longIdle = takeToken(afterDraining.state, policy, 10_000);
    expect(longIdle.state.tokens).toBeLessThanOrEqual(policy.burst - 1); // one just reserved
  });

  it('a server pause (429/503) dominates over an otherwise-ready token', () => {
    let state = createTokenBucketState(policy, 0);
    state = pauseTokenBucket(state, 5_000);
    const taken = takeToken(state, policy, 1_000); // token is available, but paused until 5000
    expect(taken.waitMs).toBe(4_000);
  });

  it('pauseTokenBucket never shortens an existing, later pause', () => {
    let state = createTokenBucketState(policy, 0);
    state = pauseTokenBucket(state, 10_000);
    state = pauseTokenBucket(state, 2_000); // earlier: must not override the later pause
    expect(state.pausedUntil).toBe(10_000);
  });

  it('concurrent reservations at the same instant get strictly later slots (debt)', () => {
    const full = createTokenBucketState({ tokensPerSecond: 1, burst: 1 }, 0);
    const first = takeToken(full, { tokensPerSecond: 1, burst: 1 }, 0);
    const second = takeToken(first.state, { tokensPerSecond: 1, burst: 1 }, 0);
    const third = takeToken(second.state, { tokensPerSecond: 1, burst: 1 }, 0);
    expect([first.waitMs, second.waitMs, third.waitMs]).toEqual([0, 1_000, 2_000]);
  });

  it('is pure: the same inputs always produce the same outputs, and inputs are never mutated', () => {
    const state = createTokenBucketState(policy, 1_000);
    const frozenCopy = JSON.parse(JSON.stringify(state));
    takeToken(state, policy, 1_500);
    expect(JSON.parse(JSON.stringify(state))).toEqual(frozenCopy);
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(takeToken(state, policy, 1_500).state)).toBe(true);
  });
});
