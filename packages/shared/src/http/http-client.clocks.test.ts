import { describe, expect, it } from 'vitest';
import { type Clock, instantClock } from './clock.js';
import { createHttpClient } from './http-client.js';
import { HttpHostPausedError } from './http-errors.js';
import {
  type FetchStep,
  fixedNowReplayClock,
  rejectionOf,
  respond,
  scriptedFetch,
  settle,
  successOf,
} from './testing/fake-http.js';

/**
 * The clocks fixture replays run on (M1-04/05/07 designs): no fake timers, and `sleep` resolves at
 * once. Every wait in the client must still terminate, which it cannot if a wait loop re-reads a
 * clock whose `now` does not move.
 */

const FIXED_NOW = Date.parse('2026-09-27T12:00:00.000Z');
const RETRY_AFTER_MS = 30_000;
const GOVINFO_HTM_URL = new URL('https://api.govinfo.gov/packages/BILLS-119hr1ih/htm');

/** GovInfo while it generates a package (research: 503 + `Retry-After: 30`), then the document. */
function packageGeneratingThenReady(): readonly FetchStep[] {
  return [
    respond(503, 'Service Unavailable', { 'retry-after': String(RETRY_AFTER_MS / 1_000) }),
    respond(200, '<html><body>BILLS-119hr1ih</body></html>', { 'content-type': 'text/html' }),
  ];
}

describe('HttpClient on clocks that never wait (fixture replays)', () => {
  it('finishes 503 Retry-After: 30 then 200 in exactly two fetches on the fixed-now replay clock', async () => {
    const fake = scriptedFetch(packageGeneratingThenReady());
    const replay = fixedNowReplayClock(FIXED_NOW);
    const client = createHttpClient({ fetch: fake.fetch, clock: replay.clock });

    const success = successOf(await client.getText(GOVINFO_HTM_URL));

    expect(success.value).toContain('BILLS-119hr1ih');
    expect(success.meta.attempts).toBe(2);
    expect(fake.calls).toHaveLength(2);
    // The retry sleeps out Retry-After. The frozen clock still reads the host pause as ahead, so
    // the limiter sleeps it once more by its own reckoning, and then stops.
    expect(replay.sleeps).toEqual([RETRY_AFTER_MS, RETRY_AFTER_MS]);
  });

  it('finishes the same exchange in exactly two fetches on instantClock(), whose now moves by what it slept', async () => {
    const fake = scriptedFetch(packageGeneratingThenReady());
    const client = createHttpClient({ fetch: fake.fetch, clock: instantClock(FIXED_NOW) });

    const success = successOf(await client.getText(GOVINFO_HTM_URL));

    expect(success.meta.attempts).toBe(2);
    expect(fake.calls).toHaveLength(2);
    expect(success.meta.totalDurationMs).toBe(RETRY_AFTER_MS);
    expect(success.meta.fetchedAt).toBe(new Date(FIXED_NOW + RETRY_AFTER_MS).toISOString());
  });
});

describe('a Retry-After beyond the cap on clocks that never wait (M1-12)', () => {
  const PAUSE_END = new Date(FIXED_NOW + 3_600_000).toISOString();

  /** Asks twice: a 429 Retry-After: 3600, then a request that must fail at once, not wait an hour. */
  async function askTwice(clock: Clock) {
    const fake = scriptedFetch([respond(429, 'Too Many Requests', { 'retry-after': '3600' })]);
    const client = createHttpClient({ fetch: fake.fetch, clock });
    const first = rejectionOf(await settle(client.getText(GOVINFO_HTM_URL)));
    const second = rejectionOf(await settle(client.getText(GOVINFO_HTM_URL)));
    return { first, second, calls: fake.calls };
  }

  it('fails the second request at once on the fixed-now replay clock, whose pause never ends', async () => {
    const replay = fixedNowReplayClock(FIXED_NOW);
    const { first, second, calls } = await askTwice(replay.clock);
    expect(first).toMatchObject({ reason: 'retry-after-exceeds-cap', hostPausedUntil: PAUSE_END });
    expect(second).toBeInstanceOf(HttpHostPausedError);
    expect(second).toMatchObject({ pausedUntil: PAUSE_END, attempts: [] });
    expect(calls).toHaveLength(1);
    expect(replay.sleeps).toEqual([]);
  });

  it('fails the second request at once on instantClock()', async () => {
    const { first, second, calls } = await askTwice(instantClock(FIXED_NOW));
    expect(first).toMatchObject({ hostPausedUntil: PAUSE_END });
    expect(second).toBeInstanceOf(HttpHostPausedError);
    expect(calls).toHaveLength(1);
  });
});
