import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createHttpClient,
  type DailyBudgetUsage,
  type FetchFunction,
  HttpDailyBudgetExhaustedError,
  instantClock,
  recordedExchangeSchema,
} from '@just-us/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenStatesApiKeyMissingError } from '../errors.js';
import {
  CLIENT_FIXTURES_DIRECTORY,
  createReplayingOpenStates,
  RECORDED_BILL_IDENTIFIERS,
  RECORDED_FORMER_MEMBER_ID,
  TEST_API_KEY,
} from '../test-support/recorded-fixtures.js';
import { openStatesBillSchema } from './dtos.js';
import {
  createOpenStatesClient,
  type OpenStatesPage,
  parsePageRecords,
} from './open-states-client.js';

const START = Date.parse('2026-09-27T12:00:00.000Z');

async function collect<T>(
  generator: AsyncGenerator<OpenStatesPage<T>, void, undefined>,
  maximumPages = Number.POSITIVE_INFINITY,
): Promise<OpenStatesPage<T>[]> {
  const pages: OpenStatesPage<T>[] = [];
  for await (const page of generator) {
    pages.push(page);
    if (pages.length >= maximumPages) {
      break;
    }
  }
  return pages;
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** A listing of `maxPage` empty pages; `maxPageOf(page)` lets a test change max_page mid-scan. */
function pagedFetch(
  maxPageOf: (page: number) => number,
  calls: { url: URL; at: number }[],
): FetchFunction {
  return async (url) => {
    calls.push({ url, at: Date.now() });
    const page = Number(url.searchParams.get('page'));
    return jsonResponse({
      results: [],
      pagination: { per_page: 50, page, max_page: maxPageOf(page), total_items: 600 },
    });
  };
}

/** The loosely typed shape of a recorded bills page, for building synthetic variants. */
interface RecordedBillsPageBody {
  readonly results: { readonly id: string; readonly identifier: string; votes?: unknown }[];
  readonly pagination: unknown;
}

function recordedIdentifiersPageBody(): RecordedBillsPageBody {
  // `.json` only: the openstates/people exchanges live in a subdirectory (M2-17).
  const file = readdirSync(CLIENT_FIXTURES_DIRECTORY)
    .filter((candidate) => candidate.endsWith('.json'))
    .find((candidate) => {
      const exchange = recordedExchangeSchema.parse(
        JSON.parse(readFileSync(join(CLIENT_FIXTURES_DIRECTORY, candidate), 'utf8')),
      );
      return new URL(exchange.request.url).searchParams.has('identifier');
    });
  const exchange = recordedExchangeSchema.parse(
    JSON.parse(readFileSync(join(CLIENT_FIXTURES_DIRECTORY, file ?? ''), 'utf8')),
  );
  return JSON.parse(exchange.response.body);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createOpenStatesClient over the recorded exchanges', () => {
  it('reads the Indiana jurisdiction with its 20 sessions and their CSV downloads', async () => {
    const { openStates } = createReplayingOpenStates();
    const jurisdiction = await openStates.getJurisdiction();
    expect(jurisdiction.meta.status).toBe(200);
    expect(jurisdiction.value.id).toBe('ocd-jurisdiction/country:us/state:in/government');
    expect(jurisdiction.value.latest_bill_update).toBe('2026-09-27T11:18:12.588913+00:00');
    const identifiers = jurisdiction.value.legislative_sessions.map(
      (session) => session.identifier,
    );
    expect(identifiers).toHaveLength(20);
    expect(identifiers.at(-1)).toBe('2026');
    const session2026 = jurisdiction.value.legislative_sessions.at(-1);
    expect(session2026?.downloads?.[0]).toMatchObject({
      data_type: 'csv',
      url: 'https://data.openstates.org/csv/latest/IN_2026_csv_6NbxAowVmkzOZ0o9AzbUby.zip',
    });
  });

  it('pages the current roster 1…4, re-reading max_page, 153 people parsed one by one', async () => {
    const { openStates, requests } = createReplayingOpenStates();
    const pages = await collect(openStates.listPeople({ kind: 'current' }));
    expect(
      pages.map((page) => [page.page, page.maxPage, page.totalItems, page.items.length]),
    ).toEqual([
      [1, 4, 153, 50],
      [2, 4, 153, 50],
      [3, 4, 153, 50],
      [4, 4, 153, 3],
    ]);
    expect(pages.flatMap((page) => page.items).every((item) => item.ok)).toBe(true);
    expect(requests().map((request) => request.url.searchParams.get('page'))).toEqual([
      '1',
      '2',
      '3',
      '4',
    ]);
  });

  it('stops requesting when the consumer stops (no page 3 of a 47-page session)', async () => {
    const { openStates, requests } = createReplayingOpenStates();
    const pages = await collect(openStates.listBills({ kind: 'session', session: '2026' }), 2);
    expect(pages.map((page) => [page.page, page.maxPage, page.totalItems])).toEqual([
      [1, 47, 935],
      [2, 47, 935],
    ]);
    expect(requests()).toHaveLength(2);
  });

  it('fetches bills by identifier batch and former members by id', async () => {
    const { openStates } = createReplayingOpenStates();
    const [billsPage] = await collect(
      openStates.listBills({
        kind: 'identifiers',
        session: '2026',
        identifiers: [...RECORDED_BILL_IDENTIFIERS],
      }),
    );
    const identifiers = billsPage?.items.map((item) => (item.ok ? item.value.identifier : null));
    expect(new Set(identifiers)).toEqual(new Set(RECORDED_BILL_IDENTIFIERS));
    const [peoplePage] = await collect(
      openStates.listPeople({ kind: 'ids', ids: [RECORDED_FORMER_MEMBER_ID] }),
    );
    expect(peoplePage?.items).toHaveLength(1);
    expect(peoplePage?.items[0]).toMatchObject({ ok: true, value: { name: 'Andy Zay' } });
  });

  it('sends X-API-KEY on every request and never puts the key in a URL', async () => {
    const { openStates, requests } = createReplayingOpenStates();
    await openStates.getJurisdiction();
    await collect(openStates.listPeople({ kind: 'current' }));
    await collect(openStates.listPeople({ kind: 'ids', ids: [RECORDED_FORMER_MEMBER_ID] }));
    await collect(
      openStates.listBills({
        kind: 'identifiers',
        session: '2026',
        identifiers: [...RECORDED_BILL_IDENTIFIERS],
      }),
    );
    expect(requests()).toHaveLength(7);
    for (const request of requests()) {
      expect(request.headers.get('x-api-key')).toBe(TEST_API_KEY.reveal());
      expect(request.url.href).not.toContain(TEST_API_KEY.reveal());
      expect(request.url.searchParams.has('apikey')).toBe(false);
    }
  });

  it('turns one malformed bill into one Err item and keeps the rest (synthetic: HB 1032 without votes)', async () => {
    const body = recordedIdentifiersPageBody();
    const broken = body.results.find((bill) => bill.identifier === 'HB 1032');
    if (broken === undefined) {
      throw new Error('HB 1032 missing from the recorded page');
    }
    delete broken.votes;
    const http = createHttpClient({
      fetch: async () => jsonResponse(body),
      clock: instantClock(START),
    });
    const openStates = createOpenStatesClient({ http, apiKey: TEST_API_KEY });
    const [page] = await collect(
      openStates.listBills({ kind: 'identifiers', session: '2026', identifiers: ['HB 1032'] }),
    );
    const failures = page?.items.filter((item) => !item.ok) ?? [];
    expect(page?.items).toHaveLength(3);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      ok: false,
      error: {
        index: body.results.indexOf(broken),
        openstatesId: broken.id,
        // '2026-04-17T21:08:50.286895+00:00' as recorded: kept so the watermark can hold there.
        updatedAt: '2026-04-17T21:08:50.286Z',
        issues: [expect.objectContaining({ path: 'votes' })],
      },
    });
  });

  it('a failed record without a readable updated_at reports null (nothing to hold the watermark at)', () => {
    const [missing, unreadable] = parsePageRecords(
      [{ id: 'ocd-bill/x' }, { id: 'ocd-bill/y', updated_at: 'last Tuesday' }],
      openStatesBillSchema,
    );
    expect(missing).toMatchObject({ ok: false, error: { updatedAt: null } });
    expect(unreadable).toMatchObject({ ok: false, error: { updatedAt: null } });
  });

  it('follows max_page as each response states it', async () => {
    const calls: { url: URL; at: number }[] = [];
    const http = createHttpClient({
      fetch: pagedFetch((page) => (page === 1 ? 3 : 2), calls),
      clock: instantClock(START),
    });
    const pages = await collect(
      createOpenStatesClient({ http, apiKey: TEST_API_KEY }).listPeople({ kind: 'current' }),
    );
    expect(pages.map((page) => page.maxPage)).toEqual([3, 2]);
    expect(calls).toHaveLength(2);
  });

  it('fails fast without a key, before any request', () => {
    const fetch = vi.fn<FetchFunction>();
    const http = createHttpClient({ fetch });
    expect(() => createOpenStatesClient({ http, apiKey: undefined })).toThrow(
      OpenStatesApiKeyMissingError,
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('createOpenStatesClient on the shared HttpClient: rate limit and daily budget (AC7)', () => {
  it('starts 12 page requests at 0, 6, 12 … 66 s (10/min, burst 1 since M1-12)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const calls: { url: URL; at: number }[] = [];
    const http = createHttpClient({ fetch: pagedFetch(() => 12, calls) });
    const openStates = createOpenStatesClient({ http, apiKey: TEST_API_KEY });
    let settled = false;
    const listing = collect(openStates.listPeople({ kind: 'current' })).finally(() => {
      settled = true;
    });
    for (let step = 0; step < 500 && !settled; step += 1) {
      await vi.advanceTimersToNextTimerAsync();
    }
    const pages = await listing;
    expect(pages).toHaveLength(12);
    expect(calls.map((call) => (call.at - START) / 1_000)).toEqual([
      0, 6, 12, 18, 24, 30, 36, 42, 48, 54, 60, 66,
    ]);
  });

  it('refuses the request past the daily budget before it reaches fetch', async () => {
    const calls: { url: URL; at: number }[] = [];
    const http = createHttpClient({
      fetch: pagedFetch(() => 12, calls),
      clock: instantClock(START),
      hosts: { 'v3.openstates.org': { dailyBudget: 3 } },
    });
    const openStates = createOpenStatesClient({ http, apiKey: TEST_API_KEY });
    await expect(collect(openStates.listPeople({ kind: 'current' }))).rejects.toThrow(
      HttpDailyBudgetExhaustedError,
    );
    expect(calls).toHaveLength(3);
  });

  it('seeds the count from earlier runs (consumedToday) and reports each consumption', async () => {
    const calls: { url: URL; at: number }[] = [];
    const usages: DailyBudgetUsage[] = [];
    const http = createHttpClient({
      fetch: pagedFetch(() => 12, calls),
      clock: instantClock(START),
      dailyBudgets: {
        'v3.openstates.org': {
          consumedToday: 248,
          onConsumed: (usage) => {
            usages.push(usage);
          },
        },
      },
    });
    const openStates = createOpenStatesClient({ http, apiKey: TEST_API_KEY });
    const failure = await collect(openStates.listPeople({ kind: 'current' })).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(HttpDailyBudgetExhaustedError);
    expect(failure).toMatchObject({ limit: 250, used: 250, resetsAt: '2026-09-28T00:00:00.000Z' });
    expect(calls).toHaveLength(2);
    expect(usages.map((usage) => [usage.used, usage.remaining])).toEqual([
      [249, 1],
      [250, 0],
    ]);
  });
});
