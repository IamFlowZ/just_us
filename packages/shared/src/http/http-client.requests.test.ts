import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLogger, serializeError } from '../logging/create-logger.js';
import type { DailyBudgetUsage } from './daily-budget.js';
import { perSecond } from './host-policy.js';
import { ACCEPT_HEADERS, createHttpClient, type HttpClientOptions } from './http-client.js';
import { HttpDailyBudgetExhaustedError, HttpStatusError } from './http-errors.js';
import { BODY_PREVIEW_WITHHELD } from './response-body.js';
import {
  type FetchStep,
  fulfilledValue,
  logCapture,
  missOf,
  rejectionOf,
  respond,
  respondJson,
  scriptedFetch,
  settle,
  successOf,
} from './testing/fake-http.js';
import {
  SENATE_VOTE_MENU_119_2_XML,
  SENATE_VOTE_NOT_AVAILABLE_LOCATION,
  STATEHOUSE_ADDRESS,
} from './testing/research-samples.js';

const START = Date.parse('2026-09-27T12:00:00.000Z');
const SENATE_MENU_URL = new URL(
  'https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml',
);
const OPENSTATES_BILLS_URL = new URL(
  'https://v3.openstates.org/bills?jurisdiction=Indiana&session=2026&per_page=20',
);

function censusUrl(): URL {
  const url = new URL('https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress');
  url.searchParams.set('address', STATEHOUSE_ADDRESS);
  url.searchParams.set('format', 'json');
  return url;
}

function clientFor(steps: readonly FetchStep[], options: Omit<HttpClientOptions, 'fetch'> = {}) {
  const fake = scriptedFetch(steps);
  return {
    client: createHttpClient({ random: () => 0, ...options, fetch: fake.fetch }),
    calls: fake.calls,
  };
}

async function run<T>(promise: Promise<T>): Promise<Awaited<ReturnType<typeof settle<T>>>> {
  const settled = settle(promise);
  await vi.runAllTimersAsync();
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('request headers', () => {
  it('sends the helper Accept, no custom User-Agent by default, and redirect: manual', async () => {
    const { client, calls } = clientFor([
      respondJson('{}'),
      respond(200, SENATE_VOTE_MENU_119_2_XML),
      respond(200, 'text'),
      respond(200, 'bytes'),
    ]);
    await run(client.getJson(new URL('https://api.congress.gov/v3/bill/119'), z.unknown()));
    await run(client.getXml(SENATE_MENU_URL, z.unknown()));
    await run(client.getText(new URL('https://api.govinfo.gov/packages/BILLS-119hr1ih/htm')));
    await run(client.getBytes(new URL('https://data.openstates.org/json/in.zip')));
    expect(calls.map((call) => call.headers.get('accept'))).toEqual([
      ACCEPT_HEADERS.json,
      'application/xml, text/xml;q=0.9, */*;q=0.1',
      '*/*',
      '*/*',
    ]);
    for (const call of calls) {
      expect(call.method).toBe('GET');
      expect(call.redirect).toBe('manual');
      expect(call.headers.has('user-agent')).toBe(false);
    }
  });

  it('sends a User-Agent only when one is configured', async () => {
    const { client, calls } = clientFor([respondJson('{}')], {
      userAgent: 'just-us/0.1 (+https://example.invalid)',
    });
    await run(client.getJson(new URL('https://api.congress.gov/v3/bill/119'), z.unknown()));
    expect(calls[0]?.headers.get('user-agent')).toBe('just-us/0.1 (+https://example.invalid)');
  });

  it('merges caller headers over the defaults, the caller winning', async () => {
    const { client, calls } = clientFor([respondJson('{}')]);
    await run(
      client.getJson(new URL('https://api.congress.gov/v3/bill/119'), z.unknown(), {
        headers: { Accept: 'application/vnd.api+json', 'X-Api-Key': 'key-value' },
      }),
    );
    expect(calls[0]?.headers.get('accept')).toBe('application/vnd.api+json');
    expect(calls[0]?.headers.get('x-api-key')).toBe('key-value');
    expect(calls[0]?.url).not.toContain('key-value');
  });

  it('sends If-Modified-Since as toUTCString() and If-None-Match verbatim', async () => {
    const lastFetched = new Date('2026-09-26T09:02:00.000Z');
    const { client, calls } = clientFor([respond(304)]);
    await run(
      client.getXml(SENATE_MENU_URL, z.unknown(), {
        ifModifiedSince: lastFetched,
        ifNoneMatch: '"abc123"',
      }),
    );
    expect(calls[0]?.headers.get('if-modified-since')).toBe('Sat, 26 Sep 2026 09:02:00 GMT');
    expect(calls[0]?.headers.get('if-none-match')).toBe('"abc123"');
  });
});

describe('conditional requests and redirects', () => {
  it('turns 304 into a not-modified miss carrying the validators', async () => {
    const { client } = clientFor([
      respond(304, null, {
        'last-modified': 'Sat, 26 Sep 2026 09:02:00 GMT',
        etag: '"menu-119-2"',
        'set-cookie': 'ignored=1',
      }),
    ]);
    const miss = missOf(
      fulfilledValue(
        await run(
          client.getXml(SENATE_MENU_URL, z.unknown(), {
            ifModifiedSince: new Date(START - 86_400_000),
          }),
        ),
      ),
    );
    expect(miss).toEqual({
      kind: 'not-modified',
      meta: {
        endpoint: 'GET https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml',
        status: 304,
        headers: { 'last-modified': 'Sat, 26 Sep 2026 09:02:00 GMT', etag: '"menu-119-2"' },
        fetchedAt: '2026-09-27T12:00:00.000Z',
        bodySha256: null,
        bodyBytes: 0,
        attempts: 1,
        totalDurationMs: 0,
      },
    });
  });

  it('turns a redirect into a not-found miss with its location and never parses the body', async () => {
    const schema = z.unknown();
    const safeParse = vi.spyOn(schema, 'safeParse');
    const { client, calls } = clientFor([
      respond(301, null, { location: SENATE_VOTE_NOT_AVAILABLE_LOCATION }),
      respond(302, null, {
        location: '/pagelayout/general/one_item_and_teasers/file_not_found.htm',
      }),
    ]);
    const detail = missOf(
      fulfilledValue(
        await run(
          client.getXml(
            new URL(
              'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00999.xml',
            ),
            schema,
          ),
        ),
      ),
    );
    expect(detail).toMatchObject({
      kind: 'not-found',
      reason: 'redirect',
      location: SENATE_VOTE_NOT_AVAILABLE_LOCATION,
      meta: { status: 301 },
    });
    const menu = missOf(
      fulfilledValue(
        await run(
          client.getXml(
            new URL('https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_120_1.xml'),
            schema,
          ),
        ),
      ),
    );
    expect(menu).toMatchObject({
      kind: 'not-found',
      reason: 'redirect',
      location: '/pagelayout/general/one_item_and_teasers/file_not_found.htm',
    });
    expect(safeParse).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
  });

  it('reports 410 as not-found too', async () => {
    const { client } = clientFor([respond(410, 'Gone')]);
    expect(missOf(fulfilledValue(await run(client.getText(SENATE_MENU_URL))))).toMatchObject({
      kind: 'not-found',
      reason: 'status',
    });
  });
});

describe('Census privacy: the address never leaves through logs, errors or meta', () => {
  it('strips the query from endpoints and redirect locations and withholds error bodies', async () => {
    const logs = logCapture();
    const { client } = clientFor(
      [
        respond(302, null, {
          location: `https://geocoding.geo.census.gov/geocoder/error?address=${encodeURIComponent(STATEHOUSE_ADDRESS)}`,
        }),
        respond(501, `{"errors":["${STATEHOUSE_ADDRESS} not supported"]}`, {
          'content-type': 'application/json',
        }),
      ],
      { logger: createLogger({ destination: logs.destination, level: 'trace' }) },
    );
    const redirect = missOf(fulfilledValue(await run(client.getJson(censusUrl(), z.unknown()))));
    expect(redirect).toMatchObject({
      kind: 'not-found',
      location: 'https://geocoding.geo.census.gov/geocoder/error',
      meta: {
        endpoint: 'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
        headers: { location: 'https://geocoding.geo.census.gov/geocoder/error' },
      },
    });
    const error = rejectionOf(await run(client.getJson(censusUrl(), z.unknown())));
    expect(error).toBeInstanceOf(HttpStatusError);
    expect(error).toMatchObject({ status: 501, bodyPreview: BODY_PREVIEW_WITHHELD });
    const everything = [
      JSON.stringify(redirect),
      JSON.stringify(serializeError(error)),
      error instanceof Error ? error.message : '',
      logs.raw(),
    ].join('\n');
    expect(everything).not.toMatch(/Washington|W%20Washington|Washington\+St/i);
  });
});

describe('unregistered hosts', () => {
  it('warns once per host, and not at all for hosts registered through `hosts`', async () => {
    const logs = logCapture();
    const { client } = clientFor([respond(200, 'a'), respond(200, 'b'), respond(200, 'c')], {
      logger: createLogger({ destination: logs.destination, level: 'warn' }),
      hosts: { 'registered.example': { rateLimit: perSecond(5, 5) } },
    });
    await run(client.getText(new URL('https://unknown.example/one')));
    await run(client.getText(new URL('https://unknown.example/two')));
    await run(client.getText(new URL('https://registered.example/three')));
    const warnings = logs.records();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ level: 40, host: 'unknown.example', tokensPerSecond: 1 });
  });
});

describe('per-host rate limiting through the client', () => {
  it('spaces Open States requests at 10/min with a burst of 1 (M1-13 R1, adopted by M1-12)', async () => {
    const { client, calls } = clientFor(Array.from({ length: 4 }, () => respondJson('{}')));
    const requests = Array.from({ length: 4 }, () =>
      settle(client.getJson(OPENSTATES_BILLS_URL, z.unknown())),
    );
    await vi.runAllTimersAsync();
    await Promise.all(requests);
    expect(calls.map((call) => call.at - START)).toEqual([0, 6_000, 12_000, 18_000]);
  });

  it('never puts more than 10 Open States requests into any 60 s window over 20 sequential requests', async () => {
    const { client, calls } = clientFor(Array.from({ length: 20 }, () => respondJson('{}')));
    for (let request = 0; request < 20; request += 1) {
      successOf(fulfilledValue(await run(client.getJson(OPENSTATES_BILLS_URL, z.unknown()))));
    }
    const sentAt = calls.map((call) => call.at);
    expect(sentAt).toHaveLength(20);
    for (const windowStart of sentAt) {
      const inWindow = sentAt.filter((at) => at >= windowStart && at < windowStart + 60_000);
      expect(inWindow.length).toBeLessThanOrEqual(10);
    }
  });
});

describe('daily budget (Open States 250/day)', () => {
  it('counts every attempt and refuses before the network once the override is used up', async () => {
    const { client, calls } = clientFor([respond(503), respondJson('{}'), respondJson('{}')], {
      hosts: { 'v3.openstates.org': { dailyBudget: 2 } },
    });
    successOf(fulfilledValue(await run(client.getJson(OPENSTATES_BILLS_URL, z.unknown()))));
    expect(client.budgetUsage('v3.openstates.org')).toEqual({
      host: 'v3.openstates.org',
      utcDay: '2026-09-27',
      limit: 2,
      used: 2,
      remaining: 0,
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
    const error = rejectionOf(await run(client.getJson(OPENSTATES_BILLS_URL, z.unknown())));
    expect(error).toBeInstanceOf(HttpDailyBudgetExhaustedError);
    expect(error).toMatchObject({ host: 'v3.openstates.org', limit: 2, used: 2 });
    expect(calls).toHaveLength(2);
  });

  it('starts from the consumed-today seed and reports each consumption (persistence hooks)', async () => {
    const consumed: DailyBudgetUsage[] = [];
    const { client, calls } = clientFor([respondJson('{}'), respondJson('{}')], {
      dailyBudgets: {
        'v3.openstates.org': {
          consumedToday: 249,
          onConsumed: async (usage) => {
            consumed.push(usage);
          },
        },
      },
    });
    expect(client.budgetUsage('V3.OpenStates.org')).toMatchObject({
      used: 249,
      remaining: 1,
      limit: 250,
    });
    successOf(fulfilledValue(await run(client.getJson(OPENSTATES_BILLS_URL, z.unknown()))));
    expect(
      rejectionOf(await run(client.getJson(OPENSTATES_BILLS_URL, z.unknown()))),
    ).toBeInstanceOf(HttpDailyBudgetExhaustedError);
    expect(consumed.map((usage) => usage.used)).toEqual([250]);
    expect(calls).toHaveLength(1);
  });

  it('fails the request when the consumption callback fails, before sending it', async () => {
    const { client, calls } = clientFor([respondJson('{}')], {
      dailyBudgets: {
        'v3.openstates.org': {
          onConsumed: () => Promise.reject(new Error('ingest_runs write failed')),
        },
      },
    });
    const error = rejectionOf(await run(client.getJson(OPENSTATES_BILLS_URL, z.unknown())));
    expect(error).toMatchObject({ message: 'ingest_runs write failed' });
    expect(calls).toHaveLength(0);
  });

  it('reports null for hosts without a budget', () => {
    const { client } = clientFor([]);
    expect(client.budgetUsage('api.congress.gov')).toBeNull();
    expect(client.budgetUsage('unknown.example')).toBeNull();
    expect(client.budgetUsage('v3.openstates.org')).toMatchObject({ used: 0, limit: 250 });
  });
});

describe('fail-fast validation', () => {
  it('rejects invalid host overrides and budget hooks at construction', () => {
    expect(() => createHttpClient({ hosts: { 'api.congress.gov': { timeoutMs: 0 } } })).toThrow(
      /Invalid HTTP host policy for api\.congress\.gov: timeoutMs/,
    );
    expect(() =>
      createHttpClient({ dailyBudgets: { 'api.congress.gov': { consumedToday: 3 } } }),
    ).toThrow(/has no dailyBudget/);
    expect(() =>
      createHttpClient({ dailyBudgets: { 'v3.openstates.org': { consumedToday: -1 } } }),
    ).toThrow(RangeError);
    expect(() =>
      createHttpClient({
        hosts: { 'Example.org': { timeoutMs: 1 }, 'example.org': { timeoutMs: 2 } },
      }),
    ).toThrow(/same host twice/);
  });

  it('rejects strings, non-HTTP URLs and invalid per-call options before any request', async () => {
    const { client, calls } = clientFor([]);
    const asString = 'https://api.congress.gov/v3/bill/119' as unknown as URL;
    expect(rejectionOf(await run(client.getText(asString)))).toBeInstanceOf(TypeError);
    expect(
      rejectionOf(await run(client.getText(new URL('ftp://example.org/file')))),
    ).toBeInstanceOf(TypeError);
    const url = new URL('https://api.congress.gov/v3/bill/119');
    expect(rejectionOf(await run(client.getText(url, { maxAttempts: 0 })))).toBeInstanceOf(
      RangeError,
    );
    expect(rejectionOf(await run(client.getText(url, { timeoutMs: -5 })))).toBeInstanceOf(
      RangeError,
    );
    expect(
      rejectionOf(await run(client.getText(url, { ifModifiedSince: new Date(Number.NaN) }))),
    ).toBeInstanceOf(RangeError);
    expect(calls).toHaveLength(0);
  });
});
