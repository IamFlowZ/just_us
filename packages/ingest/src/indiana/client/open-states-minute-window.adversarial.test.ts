/**
 * M1-13 U1 (AC1), tester's adversarial cases, derived from the design (§1.4, §3.1) and not from the
 * implementer's tests. Real createHttpClient, scripted fetch, vi fake timers only.
 */
import { createHttpClient, createLogger, createSecret, type FetchFunction } from '@just-us/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyIngestStop } from '../command/daily-budget.js';
import { OPENSTATES_MINUTE_WINDOW_WAIT_MS } from '../constants.js';
import { OpenStatesRateLimitPersistedError } from '../errors.js';
import { createOpenStatesClient } from './open-states-client.js';

const API_KEY_VALUE = 'tester-secret-key-do-not-log-0123456789';
const EMPTY_PAGE = JSON.stringify({
  results: [],
  pagination: { per_page: 50, page: 1, max_page: 1, total_items: 0 },
});

type Script = (callNumber: number) => Response;

function scriptedFetch(script: Script): { fetch: FetchFunction; times: number[] } {
  const times: number[] = [];
  const fetch: FetchFunction = async () => {
    times.push(Date.now());
    return script(times.length);
  };
  return { fetch, times };
}

function build(fetch: FetchFunction) {
  const lines: string[] = [];
  const logger = createLogger({
    level: 'debug',
    destination: { write: (l: string) => lines.push(l) },
  });
  const http = createHttpClient({ fetch, random: () => 1 });
  const client = createOpenStatesClient({
    http,
    apiKey: createSecret('OPENSTATES_API_KEY', API_KEY_VALUE),
    logger,
  });
  return { client, lines };
}

async function firstPage(client: ReturnType<typeof build>['client']): Promise<unknown> {
  for await (const page of client.listPeople({ kind: 'current' })) {
    return page;
  }
  return null;
}

describe('Open States minute window: adversarial', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits exactly one minute window after the last shared retry, then succeeds', async () => {
    let refuse = true;
    const { fetch, times } = scriptedFetch(() =>
      refuse
        ? new Response(null, { status: 429 })
        : new Response(EMPTY_PAGE, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
    );
    // Flip to success only after the minute wait: the first run of attempts all see 429.
    const { client } = build(fetch);
    const settled = firstPage(client).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    // Let the shared retries run out, find the last refused attempt's instant.
    await vi.advanceTimersByTimeAsync(30_000);
    const refusedCount = times.length;
    expect(refusedCount).toBeGreaterThanOrEqual(2);
    const lastRefusedAt = times.at(-1) ?? 0;
    refuse = false;
    // Just short of the window: nothing sent yet.
    await vi.advanceTimersByTimeAsync(
      OPENSTATES_MINUTE_WINDOW_WAIT_MS - (Date.now() - lastRefusedAt) - 1,
    );
    expect(times).toHaveLength(refusedCount);
    await vi.advanceTimersByTimeAsync(5);
    const result = await settled;
    expect('error' in result).toBe(false);
    expect(times.length).toBe(refusedCount + 1);
    expect((times.at(-1) ?? 0) - lastRefusedAt).toBeGreaterThanOrEqual(
      OPENSTATES_MINUTE_WINDOW_WAIT_MS,
    );
  });

  it('a second 429 run raises OpenStatesRateLimitPersistedError, waits only once, leaks no key', async () => {
    const { fetch, times } = scriptedFetch(() => new Response(null, { status: 429 }));
    const { client, lines } = build(fetch);
    const settled = firstPage(client).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const error = await settled;
    expect(error).toBeInstanceOf(OpenStatesRateLimitPersistedError);
    const persisted = error as OpenStatesRateLimitPersistedError;
    expect(persisted.waitedMs).toBe(OPENSTATES_MINUTE_WINDOW_WAIT_MS);
    expect(String(persisted.message)).not.toContain(API_KEY_VALUE);
    expect(persisted.endpoint).not.toContain(API_KEY_VALUE);
    // No third round: after the persisted error nothing more is sent however long we wait.
    const sent = times.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(times).toHaveLength(sent);
    // Exactly one gap of at least 61 s between consecutive requests (the single window wait).
    const gaps = times.slice(1).map((t, i) => t - (times[i] ?? 0));
    expect(gaps.filter((gap) => gap >= OPENSTATES_MINUTE_WINDOW_WAIT_MS)).toHaveLength(1);
    expect(lines.join('\n')).not.toContain(API_KEY_VALUE);
    // It is the daily-quota stop (exit 75 class), not a failure.
    expect(classifyIngestStop(error)).toMatchObject({ kind: 'server-daily-quota' });
  });

  it('a 5xx exhaustion never waits a minute and is not a quota stop', async () => {
    const { fetch, times } = scriptedFetch(() => new Response(null, { status: 503 }));
    const { client } = build(fetch);
    const settled = firstPage(client).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const error = await settled;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(OpenStatesRateLimitPersistedError);
    expect(classifyIngestStop(error)).toBeNull();
    const gaps = times.slice(1).map((t, i) => t - (times[i] ?? 0));
    expect(Math.max(...gaps)).toBeLessThan(OPENSTATES_MINUTE_WINDOW_WAIT_MS);
  });

  it('a 404 propagates at once with no wait and one request', async () => {
    const { fetch, times } = scriptedFetch(() => new Response('{}', { status: 404 }));
    const { client } = build(fetch);
    const settled = firstPage(client).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await settled).toBeInstanceOf(Error);
    expect(times).toHaveLength(1);
  });

  it('an abort during the minute wait ends the run promptly with no further request', async () => {
    const { fetch, times } = scriptedFetch(() => new Response(null, { status: 429 }));
    const controller = new AbortController();
    const http = createHttpClient({ fetch, random: () => 1 });
    const client = createOpenStatesClient({
      http,
      apiKey: createSecret('OPENSTATES_API_KEY', API_KEY_VALUE),
      signal: controller.signal,
    });
    const settled = firstPage(client).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(20_000);
    const sent = times.length;
    controller.abort(new Error('operator interrupt'));
    await vi.advanceTimersByTimeAsync(1);
    const error = await settled;
    expect(error).toBeInstanceOf(Error);
    expect(classifyIngestStop(error)).toBeNull();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(times).toHaveLength(sent);
  });
});
