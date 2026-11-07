import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DEFAULT_HOST_POLICIES, KNOWN_HOSTS } from './host-policy.js';
import { createHttpClient } from './http-client.js';
import {
  type FetchStep,
  respond,
  respondJson,
  scriptedFetch,
  settle,
  sleepRecordingClock,
} from './testing/fake-http.js';

/** M1-13 R1, adopted by M1-12: Open States at 10/min with a burst of 1 (never 11 in one server minute). */

const START = Date.parse('2026-10-03T12:00:00.000Z');
const URL_PEOPLE = new URL('https://v3.openstates.org/people?jurisdiction=Indiana');
const anySchema = z.unknown();
const MINUTE_MS = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

function maxInAnyWindow(instants: readonly number[], windowMs: number): number {
  const sorted = instants.toSorted((left, right) => left - right);
  let best = 0;
  for (let from = 0; from < sorted.length; from += 1) {
    const inWindow = sorted.filter(
      (t) => t >= (sorted[from] ?? 0) && t < (sorted[from] ?? 0) + windowMs,
    );
    best = Math.max(best, inWindow.length);
  }
  return best;
}

describe('Open States pacing: burst 1', () => {
  it('the default policy is 10/min with a burst of 1 and a 250/day budget', () => {
    const policy = DEFAULT_HOST_POLICIES[KNOWN_HOSTS.openStates];
    expect(policy.rateLimit.burst).toBe(1);
    expect(policy.rateLimit.tokensPerSecond).toBeCloseTo(10 / 60, 12);
    expect(policy.dailyBudget).toBe(250);
  });

  it('25 queued requests leave at 0, 6, 12, ... seconds and never more than 10 in any 60 s window', async () => {
    const steps: FetchStep[] = Array.from({ length: 25 }, () => respondJson('{}'));
    const fake = scriptedFetch(steps);
    const client = createHttpClient({
      fetch: fake.fetch,
      clock: sleepRecordingClock().clock,
      random: () => 0,
    });
    const all = Array.from({ length: 25 }, () => settle(client.getJson(URL_PEOPLE, anySchema)));
    await vi.advanceTimersByTimeAsync(25 * 6_000);
    await Promise.all(all);
    const instants = fake.calls.map((call) => call.at - START);
    expect(instants).toEqual(Array.from({ length: 25 }, (_, index) => index * 6_000));
    expect(maxInAnyWindow(instants, MINUTE_MS)).toBe(10);
  });

  it('with a 429 in the middle (retry floor, host pause, probe) departures still stay at 10 per 60 s window', async () => {
    const steps: FetchStep[] = Array.from({ length: 30 }, (_, index) =>
      index === 7 || index === 8 ? respond(429, '{"detail":"limit"}') : respondJson('{}'),
    );
    const fake = scriptedFetch(steps);
    const client = createHttpClient({
      fetch: fake.fetch,
      clock: sleepRecordingClock().clock,
      random: () => 0,
    });
    const all = Array.from({ length: 20 }, () => settle(client.getJson(URL_PEOPLE, anySchema)));
    await vi.advanceTimersByTimeAsync(40 * 6_000);
    await Promise.all(all);
    const instants = fake.calls.map((call) => call.at - START);
    expect(instants.length).toBeGreaterThanOrEqual(20);
    expect(maxInAnyWindow(instants, MINUTE_MS)).toBeLessThanOrEqual(10);
    for (let index = 1; index < instants.length; index += 1) {
      expect((instants[index] ?? 0) - (instants[index - 1] ?? 0)).toBeGreaterThanOrEqual(5_999);
    }
  });

  it('after an idle period the bucket holds one token, not two: the next two requests are 6 s apart', async () => {
    const fake = scriptedFetch([respondJson('{}'), respondJson('{}'), respondJson('{}')]);
    const client = createHttpClient({
      fetch: fake.fetch,
      clock: sleepRecordingClock().clock,
      random: () => 0,
    });
    await vi.advanceTimersByTimeAsync(10 * MINUTE_MS);
    const pair = [0, 1].map(() => settle(client.getJson(URL_PEOPLE, anySchema)));
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all(pair);
    expect(fake.calls.map((call) => call.at - START - 10 * MINUTE_MS)).toEqual([0, 6_000]);
  });
});
