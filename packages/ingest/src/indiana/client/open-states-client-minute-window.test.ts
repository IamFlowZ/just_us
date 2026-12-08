/**
 * M1-13 U1 (AC1): the real createHttpClient and createOpenStatesClient against a fake fetch that
 * models Open States' limits as its source does (research §1): requests counted per key in fixed
 * minutes of the server's clock (10 per minute) and per UTC day, a refused request counted against
 * neither (E3), and a 429 with no body and no Retry-After. vi fake timers drive both the shared
 * limiter and the minute-window wait; `random: () => 1` takes the longest shared backoff.
 */
import { createHttpClient, createLogger, createSecret, type FetchFunction } from '@just-us/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenStatesRateLimitPersistedError } from '../errors.js';
import { MINUTE_WINDOW_WAIT_LOG_MESSAGE } from './minute-window-wait.js';
import { createOpenStatesClient } from './open-states-client.js';

const MINUTE_MS = 60_000;
const PER_MINUTE = 10;
const PAGES = 12;
/** A server minute boundary: the model's minute m starts here. */
const MINUTE_M = Date.parse('2026-10-02T12:00:00.000Z');

interface OpenStatesModel {
  readonly fetch: FetchFunction;
  /** Every request's instant (ms since MINUTE_M) and status. */
  readonly requests: readonly { readonly at: number; readonly status: number }[];
}

/**
 * Open States' fixed minutes: `prefilled` requests already spent in minute m (the previous command's),
 * and a day with `dayRemaining` requests left. Pages answer 200 with empty results.
 */
function openStatesModel(input: {
  readonly prefilled: number;
  readonly dayRemaining: number;
}): OpenStatesModel {
  const perMinute = new Map<number, number>([[Math.floor(MINUTE_M / MINUTE_MS), input.prefilled]]);
  let dayRemaining = input.dayRemaining;
  const requests: { at: number; status: number }[] = [];
  const fetch: FetchFunction = async (url) => {
    const now = Date.now();
    const minute = Math.floor(now / MINUTE_MS);
    const used = perMinute.get(minute) ?? 0;
    if (used >= PER_MINUTE || dayRemaining <= 0) {
      // Refused requests count against neither bucket (E3); no body is on record, so none is sent.
      requests.push({ at: now - MINUTE_M, status: 429 });
      return new Response(null, { status: 429 });
    }
    perMinute.set(minute, used + 1);
    dayRemaining -= 1;
    requests.push({ at: now - MINUTE_M, status: 200 });
    const page = Number(url.searchParams.get('page') ?? '1');
    const body = JSON.stringify({
      results: [],
      pagination: { per_page: 50, page, max_page: PAGES, total_items: 0 },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, requests };
}

function capturedLogger() {
  const raw: string[] = [];
  const logger = createLogger({
    level: 'debug',
    destination: { write: (line: string) => raw.push(line) },
  });
  return {
    logger,
    messages: (): readonly unknown[] =>
      raw
        .flatMap((line) => line.split('\n'))
        .filter((line) => line.trim() !== '')
        .map((line): unknown => (JSON.parse(line) as { readonly msg?: unknown }).msg),
  };
}

/** Process B: a fresh HttpClient and Open States client, as a new `ingest indiana` would build. */
function processB(model: OpenStatesModel) {
  const http = createHttpClient({ fetch: model.fetch, random: () => 1 });
  const captured = capturedLogger();
  const client = createOpenStatesClient({
    http,
    apiKey: createSecret('OPENSTATES_API_KEY', 'fake-key-for-minute-window-test'),
    logger: captured.logger,
  });
  return { client, captured };
}

async function drainPeople(
  client: ReturnType<typeof processB>['client'],
): Promise<{ readonly pages: number; readonly error: unknown }> {
  let pages = 0;
  try {
    for await (const page of client.listPeople({ kind: 'current' })) {
      pages += 1;
      if (page.page >= page.maxPage) {
        break;
      }
    }
    return { pages, error: null };
  } catch (error) {
    return { pages, error };
  }
}

describe('Open States minute window vs daily quota (real HttpClient, modelled server minutes)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('back to back: a command starting in a minute the previous one filled waits for the next minute and completes', async () => {
    const model = openStatesModel({ prefilled: PER_MINUTE, dayRemaining: 200 });
    vi.setSystemTime(MINUTE_M + 30_000);
    const { client, captured } = processB(model);
    const drained = drainPeople(client);
    await vi.advanceTimersByTimeAsync(10 * MINUTE_MS);
    const result = await drained;

    expect(result).toEqual({ pages: PAGES, error: null });
    const refused = model.requests.filter((request) => request.status === 429);
    // All four shared attempts fall inside minute m, whatever the jitter: the limiter spaces them.
    expect(refused).toHaveLength(4);
    for (const request of refused) {
      expect(request.at).toBeGreaterThanOrEqual(30_000);
      expect(request.at).toBeLessThan(MINUTE_MS);
    }
    // The retry after the wait lands in a later minute and succeeds; nothing else is refused.
    const firstSuccess = model.requests.find((request) => request.status === 200);
    expect(firstSuccess?.at).toBeGreaterThanOrEqual(MINUTE_MS);
    expect(firstSuccess?.at).toBeGreaterThanOrEqual((refused.at(-1)?.at ?? 0) + 61_000);
    expect(model.requests.filter((request) => request.status === 200)).toHaveLength(PAGES);
    expect(
      captured.messages().filter((msg) => msg === MINUTE_WINDOW_WAIT_LOG_MESSAGE),
    ).toHaveLength(1);
  });

  it('daily cap: every request refused → OpenStatesRateLimitPersistedError after exactly 8 requests and about a minute', async () => {
    const model = openStatesModel({ prefilled: 0, dayRemaining: 0 });
    vi.setSystemTime(MINUTE_M + 5_000);
    const { client, captured } = processB(model);
    const drained = drainPeople(client);
    await vi.advanceTimersByTimeAsync(10 * MINUTE_MS);
    const result = await drained;

    expect(result.pages).toBe(0);
    expect(result.error).toBeInstanceOf(OpenStatesRateLimitPersistedError);
    expect(result.error).toMatchObject({
      waitedMs: 61_000,
      endpoint: expect.stringMatching(/^GET https:\/\/v3\.openstates\.org\/people\?/),
    });
    expect(model.requests).toHaveLength(8);
    expect(model.requests.every((request) => request.status === 429)).toBe(true);
    const elapsed = (model.requests.at(-1)?.at ?? 0) - (model.requests[0]?.at ?? 0);
    expect(elapsed).toBeGreaterThanOrEqual(61_000);
    expect(elapsed).toBeLessThan(3 * MINUTE_MS);
    expect(
      captured.messages().filter((msg) => msg === MINUTE_WINDOW_WAIT_LOG_MESSAGE),
    ).toHaveLength(1);
    // The endpoint never carries the key (it travels in a header).
    expect(String((result.error as Error).message)).not.toContain('fake-key');
  });

  it('no 429: twelve pages keep the 6 s pacing, with no extra request and no wait', async () => {
    const model = openStatesModel({ prefilled: 0, dayRemaining: 200 });
    vi.setSystemTime(MINUTE_M);
    const { client, captured } = processB(model);
    const drained = drainPeople(client);
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
    const result = await drained;

    expect(result).toEqual({ pages: PAGES, error: null });
    expect(model.requests.map((request) => request.at)).toEqual(
      Array.from({ length: PAGES }, (_, index) => index * 6_000),
    );
    expect(captured.messages()).not.toContain(MINUTE_WINDOW_WAIT_LOG_MESSAGE);
  });
});
