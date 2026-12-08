/*
 * Documented exception to the "unit tests do no I/O" rule (orchestrator decision, M1-12 review): the
 * AC4 block below reads this repository's own source files to check their JSDoc. The read is local
 * and deterministic (no network, no database, no clock), so the file stays a unit test.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { perHour, perMinute, perSecond } from './host-policy.js';
import {
  createTokenBucketState,
  pauseTokenBucket,
  returnReservedTokens,
  TOKENS_AT_PAUSE_END,
  takeToken,
} from './token-bucket.js';

/**
 * M1-12 AC5 (pure), from the card: "decide whether a host pause should empty the bucket or let up
 * to `burst` callers leave together when it ends" (decision: one probe), and an aborted waiter's
 * token returns. AC4 (documentation) is checked at the end by reading the sources.
 */
const T0 = Date.parse('2026-10-03T12:00:00.000Z');
const CONGRESS = perHour(5_000, 10); // 720 ms spacing, burst 10

describe('one probe after a pause (TOKENS_AT_PAUSE_END)', () => {
  it('is 1', () => {
    expect(TOKENS_AT_PAUSE_END).toBe(1);
  });

  it('a full burst-10 bucket paused for 10 s: the first take leaves at the pause end, the next 720 ms later', () => {
    const paused = pauseTokenBucket(createTokenBucketState(CONGRESS, T0), T0 + 10_000);
    const first = takeToken(paused, CONGRESS, T0);
    expect(first.waitMs).toBe(10_000);
    const second = takeToken(first.state, CONGRESS, T0);
    expect(second.waitMs).toBe(10_720);
    const third = takeToken(second.state, CONGRESS, T0);
    expect(third.waitMs).toBe(11_440);
  });

  it('never more than one departure at the instant the pause ends, for any burst', () => {
    for (const burst of [1, 2, 5, 10, 50]) {
      const policy = perSecond(2, burst);
      let state = pauseTokenBucket(createTokenBucketState(policy, T0), T0 + 5_000);
      const waits: number[] = [];
      for (let caller = 0; caller < 6; caller += 1) {
        const taken = takeToken(state, policy, T0);
        state = taken.state;
        waits.push(taken.waitMs);
      }
      expect(waits.filter((wait) => wait === 5_000).length).toBe(1);
      expect(waits[1]).toBe(5_500);
    }
  });

  it('a take long after the pause ended sees a full bucket again (the cut is only at the pause-end instant)', () => {
    const paused = pauseTokenBucket(createTokenBucketState(CONGRESS, T0), T0 + 10_000);
    const afterQuietHour = takeToken(paused, CONGRESS, T0 + 3_600_000);
    expect(afterQuietHour.waitMs).toBe(0);
    expect(afterQuietHour.state.tokens).toBe(9);
    let state = afterQuietHour.state;
    let immediate = 1;
    for (let caller = 0; caller < 12; caller += 1) {
      const taken = takeToken(state, CONGRESS, T0 + 3_600_000);
      state = taken.state;
      immediate += taken.waitMs === 0 ? 1 : 0;
    }
    expect(immediate).toBe(10);
  });

  it('the cut applies once per pause: a second, longer pause cuts again at its own end', () => {
    let state = pauseTokenBucket(createTokenBucketState(CONGRESS, T0), T0 + 10_000);
    state = takeToken(state, CONGRESS, T0).state; // crosses the first pause end
    state = pauseTokenBucket(state, T0 + 400_000);
    // Well past the first pause end, a long refill would fill the bucket, but the second pause cuts it.
    const first = takeToken(state, CONGRESS, T0 + 20_000);
    const second = takeToken(first.state, CONGRESS, T0 + 20_000);
    expect(first.waitMs).toBe(380_000);
    expect(second.waitMs).toBe(380_720);
  });

  it('debt across the pause end (tokens below zero) spaces takes from the end', () => {
    const policy = perSecond(1, 2);
    let state = createTokenBucketState(policy, T0);
    for (let reserved = 0; reserved < 5; reserved += 1) {
      state = takeToken(state, policy, T0).state; // tokens: 2 -> -3
    }
    state = pauseTokenBucket(state, T0 + 2_000);
    const next = takeToken(state, policy, T0);
    // tokens at pause end: -3 + 2 = -1, so this take is due 2 s after the end.
    expect(next.waitMs).toBe(4_000);
  });

  it('without a pause the burst behaviour is the plain token bucket', () => {
    const policy = perMinute(10, 3);
    let state = createTokenBucketState(policy, T0);
    const waits: number[] = [];
    for (let caller = 0; caller < 5; caller += 1) {
      const taken = takeToken(state, policy, T0);
      state = taken.state;
      waits.push(taken.waitMs);
    }
    expect(waits).toEqual([0, 0, 0, 6_000, 12_000]);
  });

  it('a pause that has already ended before the first take changes nothing for later takes', () => {
    const policy = perSecond(1, 3);
    const paused = pauseTokenBucket(createTokenBucketState(policy, T0), T0 - 1);
    const waits = [0, 1, 2, 3].reduce<{ state: typeof paused; waits: number[] }>(
      (acc) => {
        const taken = takeToken(acc.state, policy, T0);
        return { state: taken.state, waits: [...acc.waits, taken.waitMs] };
      },
      { state: paused, waits: [] },
    );
    // pausedUntil (T0 - 1) is not after updatedAt (T0): no cut, full burst of 3 then 1 s spacing.
    expect(waits.waits).toEqual([0, 0, 0, 1_000]);
  });
});

describe('returned tokens', () => {
  it('returning the tokens of abandoned reservations restores the exact earlier slots', () => {
    const policy = perMinute(10, 1);
    let state = createTokenBucketState(policy, T0);
    const slots: number[] = [];
    for (let caller = 0; caller < 4; caller += 1) {
      const taken = takeToken(state, policy, T0);
      state = taken.state;
      slots.push(taken.waitMs);
    }
    expect(slots).toEqual([0, 6_000, 12_000, 18_000]);
    state = returnReservedTokens(state, policy, 2); // the last two walked away
    expect(takeToken(state, policy, T0).waitMs).toBe(12_000);
  });

  it('never returns more than the burst, and rejects a negative or fractional count', () => {
    const policy = perSecond(1, 2);
    const state = returnReservedTokens(createTokenBucketState(policy, T0), policy, 50);
    expect(state.tokens).toBe(2);
    expect(() => returnReservedTokens(state, policy, -1)).toThrow(RangeError);
    expect(() => returnReservedTokens(state, policy, 1.5)).toThrow(RangeError);
  });
});

describe('AC4: the attempt-lifecycle documentation states budget before limiter', () => {
  const read = (relative: string): string =>
    readFileSync(new URL(relative, import.meta.url), 'utf8');

  it('createHttpClient carries the lifecycle with the daily budget before the rate limiter, and no refunds', () => {
    const source = read('./http-client.ts');
    expect(source).toMatch(/Attempt lifecycle/);
    expect(source).toMatch(/Daily budget[\s\S]{0,80}BEFORE the rate limiter/);
    expect(source).toMatch(/never refunded/);
    expect(source).not.toMatch(/abort and refund: M1-12/);
  });

  it.each([
    ['./http-client.ts', /attempt lifecycle/i],
    ['./daily-budget-tracker.ts', /attempt lifecycle|rate-limit wait/i],
    ['./rate-limiter.ts', /attempt lifecycle/i],
  ])('%s points to the lifecycle', (file, pattern) => {
    expect(read(file)).toMatch(pattern);
  });
});
