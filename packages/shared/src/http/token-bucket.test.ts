import { describe, expect, it } from 'vitest';
import { perMinute, perSecond, type RateLimitPolicy } from './host-policy.js';
import {
  createTokenBucketState,
  pauseTokenBucket,
  returnReservedTokens,
  type TokenBucketState,
  takeToken,
} from './token-bucket.js';

const START = Date.parse('2026-09-27T12:00:00.000Z');

/** Takes `count` tokens in order at `now`; returns the final state and each wait. */
function takeInOrder(
  state: TokenBucketState,
  policy: RateLimitPolicy,
  now: number,
  count: number,
): { readonly state: TokenBucketState; readonly waitsMs: readonly number[] } {
  let current = state;
  const waitsMs: number[] = [];
  for (let take = 0; take < count; take += 1) {
    const taken = takeToken(current, policy, now);
    current = taken.state;
    waitsMs.push(taken.waitMs);
  }
  return { state: current, waitsMs };
}

describe('token bucket (pure): burst and refill', () => {
  it('lets burst-many takes through immediately, then waits 1000 / tokensPerSecond', () => {
    const policy = perSecond(2, 3);
    let state = createTokenBucketState(policy, START);
    const waits: number[] = [];
    for (let take = 0; take < 4; take += 1) {
      const taken = takeToken(state, policy, START);
      state = taken.state;
      waits.push(taken.waitMs);
    }
    expect(waits).toEqual([0, 0, 0, 500]);
  });

  it('refills by elapsed time and caps the refill at burst', () => {
    const policy = perSecond(1, 2);
    const drained = takeToken(
      takeToken(createTokenBucketState(policy, START), policy, START).state,
      policy,
      START,
    ).state;
    expect(drained.tokens).toBe(0);
    const afterOneSecond = takeToken(drained, policy, START + 1_000);
    expect(afterOneSecond.waitMs).toBe(0);
    // An hour idle refills to burst (2), not 3,600 tokens.
    const afterAnHour = takeToken(drained, policy, START + 3_600_000);
    expect(afterAnHour.state.tokens).toBe(1);
    const third = takeToken(
      takeToken(afterAnHour.state, policy, START + 3_600_000).state,
      policy,
      START + 3_600_000,
    );
    expect(third.waitMs).toBe(1_000);
  });

  it('gives concurrent callers strictly later slots through reservation debt (0, 1x, 2x)', () => {
    const policy = perSecond(1, 1);
    const first = takeToken(createTokenBucketState(policy, START), policy, START);
    const second = takeToken(first.state, policy, START);
    const third = takeToken(second.state, policy, START);
    expect([first.waitMs, second.waitMs, third.waitMs]).toEqual([0, 1_000, 2_000]);
    expect(third.state.tokens).toBe(-2);
  });

  it('rounds float noise so 10/min waits exactly 6 s, never early', () => {
    const policy = perMinute(10, 2);
    const first = takeToken(createTokenBucketState(policy, START), policy, START);
    const second = takeToken(first.state, policy, START);
    const third = takeToken(second.state, policy, START);
    expect(third.waitMs).toBe(6_000);
  });

  it('holds every take until pausedUntil, which dominates a ready token', () => {
    const policy = perSecond(10, 10);
    const paused = pauseTokenBucket(createTokenBucketState(policy, START), START + 7_000);
    expect(takeToken(paused, policy, START).waitMs).toBe(7_000);
    expect(takeToken(paused, policy, START + 7_000).waitMs).toBe(0);
    // A shorter pause never shortens an existing one.
    expect(pauseTokenBucket(paused, START + 1_000).pausedUntil).toBe(START + 7_000);
  });

  it('never refills backwards when the clock goes back', () => {
    const policy = perSecond(1, 1);
    const taken = takeToken(createTokenBucketState(policy, START), policy, START);
    const earlier = takeToken(taken.state, policy, START - 5_000);
    expect(earlier.state.updatedAt).toBe(START);
    expect(earlier.waitMs).toBe(1_000);
  });
});

describe('token bucket (pure): pauses', () => {
  it('spaces takes made during a pause from its end, instead of releasing them together', () => {
    const policy = perSecond(10, 1);
    const first = takeToken(createTokenBucketState(policy, START), policy, START);
    const paused = pauseTokenBucket(first.state, START + 1_001);
    const queued = takeInOrder(paused, policy, START + 1, 4);
    // Waits from START + 1 ms: leaving at 1 001, 1 101, 1 201 and 1 301 ms, one refill apart.
    expect(queued.waitsMs).toEqual([1_000, 1_100, 1_200, 1_300]);
  });

  it('keeps refilling through a pause, capped at burst', () => {
    const policy = perSecond(10, 3);
    const drained = takeInOrder(createTokenBucketState(policy, START), policy, START, 3).state;
    const queued = takeInOrder(pauseTokenBucket(drained, START + 1_000), policy, START, 4);
    expect(queued.waitsMs).toEqual([1_000, 1_000, 1_000, 1_100]);
  });

  it('returnReservedTokens lets reservations a pause voided re-enter the bucket in order', () => {
    const policy = perSecond(10, 1);
    const reserved = takeInOrder(createTokenBucketState(policy, START), policy, START, 5);
    expect(reserved.waitsMs).toEqual([0, 100, 200, 300, 400]);
    // At START + 1 ms a 1 s pause voids the four still waiting; returned and re-taken in order:
    const returned = returnReservedTokens(
      pauseTokenBucket(reserved.state, START + 1_001),
      policy,
      4,
    );
    expect(returned.tokens).toBe(0);
    expect(takeInOrder(returned, policy, START + 1, 4).waitsMs).toEqual([
      1_000, 1_100, 1_200, 1_300,
    ]);
  });

  it('returnReservedTokens never lifts the bucket above burst and rejects a bad count', () => {
    const policy = perSecond(1, 2);
    const full = createTokenBucketState(policy, START);
    expect(returnReservedTokens(full, policy, 5).tokens).toBe(2);
    expect(returnReservedTokens(full, policy, 0)).toEqual(full);
    expect(() => returnReservedTokens(full, policy, -1)).toThrow(RangeError);
    expect(() => returnReservedTokens(full, policy, 1.5)).toThrow(RangeError);
  });
});
