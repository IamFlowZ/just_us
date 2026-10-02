/**
 * Test helpers over the recorded fixtures: read one exchange's body, parse it the way the client
 * does, and build a replaying HTTP client with optional faults and a request log. Never used by
 * production code.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type Clock,
  createHttpClient,
  createSecret,
  type FetchFunction,
  fixtureFileName,
  type HttpClient,
  type HttpSuccess,
  parseXml,
  type RecordedExchange,
  recordedExchangeSchema,
  replayFetch,
  type Secret,
  sha256Hex,
} from '@just-us/shared';
import type { ZodType } from 'zod';
import type { BillKey } from '../bill-types.js';
import {
  billSubresourceUrl,
  billUrl,
  CONGRESS_GOV_PAGE_SIZE,
  type MemberLegislationRelation,
  memberLegislationUrl,
} from '../congress-gov/congress-gov-urls.js';
import {
  billActionsPageSchema,
  billCosponsorsPageSchema,
  billDetailSchema,
  billSummariesPageSchema,
  billTextVersionsPageSchema,
} from '../congress-gov/schemas/bills.js';
import {
  cosponsoredLegislationPageSchema,
  sponsoredLegislationPageSchema,
} from '../congress-gov/schemas/member-legislation.js';
import { HOUSE_CLERK_ROLL_CALL_ARRAY_PATHS } from '../house-clerk/roll-call-schema.js';
import type { HydrationBundle } from '../mappers/bill-detail-mapper.js';
import type { MemberLegislationList } from '../mappers/member-legislation-mapper.js';
import type { TrackedMember } from '../mappers/records.js';

/** Recorded Congress.gov exchanges. */
export const CONGRESS_GOV_FIXTURES_DIRECTORY = fileURLToPath(
  new URL('../congress-gov/fixtures/', import.meta.url),
);
/** Recorded House Clerk exchanges. */
export const HOUSE_CLERK_FIXTURES_DIRECTORY = fileURLToPath(
  new URL('../house-clerk/fixtures/', import.meta.url),
);

/** The instant the fixtures' feed window ends at, and the frozen test clock's `now`. */
export const FIXED_NOW = Date.parse('2026-09-26T12:00:00Z');
/** A clock that never moves and never waits: rate limits and backoff finish at once. */
export const FROZEN_CLOCK: Clock = Object.freeze({
  now: (): number => FIXED_NOW,
  sleep: (): Promise<void> => Promise.resolve(),
});
/** A clock frozen at `iso` that never waits (a step's clock moved to a test's date). */
export function frozenClockAt(iso: string): Clock {
  const instant = Date.parse(iso);
  if (Number.isNaN(instant)) {
    throw new RangeError(`frozenClockAt: not an instant: ${iso}`);
  }
  return Object.freeze({
    now: (): number => instant,
    sleep: (): Promise<void> => Promise.resolve(),
  });
}

/** A fake key: replay ignores headers, and tests assert it is only ever sent as a header. */
export const TEST_API_KEY: Secret<'CONGRESS_API_KEY'> = createSecret(
  'CONGRESS_API_KEY',
  'test-api-key-0000',
);

function directoryFor(url: URL): string {
  return url.hostname === 'clerk.house.gov'
    ? HOUSE_CLERK_FIXTURES_DIRECTORY
    : CONGRESS_GOV_FIXTURES_DIRECTORY;
}

/** The recorded exchange for GET `url`. */
export async function readFixtureExchange(url: URL): Promise<RecordedExchange> {
  const text = await readFile(join(directoryFor(url), fixtureFileName('GET', url)), 'utf8');
  return recordedExchangeSchema.parse(JSON.parse(text));
}

function successOf<T>(value: T, exchange: RecordedExchange): HttpSuccess<T> {
  const url = new URL(exchange.request.url);
  return {
    value,
    meta: {
      endpoint: `GET ${url.origin}${url.pathname}${url.search}`,
      status: exchange.response.status,
      headers: {},
      fetchedAt: new Date(FIXED_NOW).toISOString(),
      bodySha256: sha256Hex(new TextEncoder().encode(exchange.response.body)),
      bodyBytes: exchange.response.body.length,
      attempts: 1,
      totalDurationMs: 0,
    },
  };
}

/** The raw JSON body recorded for `url` (for in-memory mutations in schema tests). */
export async function readFixtureJson(url: URL): Promise<unknown> {
  const exchange = await readFixtureExchange(url);
  return JSON.parse(exchange.response.body);
}

/** The recorded JSON body parsed with `schema`, wrapped like the client's `HttpSuccess`. */
export async function readJsonFixture<T>(url: URL, schema: ZodType<T>): Promise<HttpSuccess<T>> {
  const exchange = await readFixtureExchange(url);
  return successOf(schema.parse(JSON.parse(exchange.response.body)), exchange);
}

/** The recorded Clerk XML parsed as `getXml` does, then with `schema`. */
export async function readXmlFixture<T>(url: URL, schema: ZodType<T>): Promise<HttpSuccess<T>> {
  const exchange = await readFixtureExchange(url);
  const parsed = parseXml(exchange.response.body, {
    arrayPaths: HOUSE_CLERK_ROLL_CALL_ARRAY_PATHS,
  });
  if (!parsed.ok) {
    throw new Error(`Fixture for ${url.href} is not XML: ${parsed.error.message}`);
  }
  return successOf(schema.parse(parsed.value), exchange);
}

/** Options of {@link createReplayHttpClient}. */
export interface ReplayHttpOptions {
  /** hrefs answered with this status (and an empty body) instead of their fixture. */
  readonly faults?: ReadonlyMap<string, number> | undefined;
  /** hrefs answered with a response the test builds (e.g. another source's recorded body). */
  readonly routes?: ReadonlyMap<string, () => Response> | undefined;
}

/** A replaying HTTP client and the hrefs it was asked for, in order. */
export interface ReplayHttp {
  readonly http: HttpClient;
  readonly requestedUrls: readonly string[];
  readonly requestHeaders: readonly Headers[];
}

/**
 * Replays both fixture directories through a real `HttpClient` (rate limits, retries and parsing
 * run unchanged) on the frozen clock. A URL without a fixture throws `HttpFixtureMissingError`,
 * which is also the proof that every URL was built locally.
 */
export function createReplayHttpClient(options: ReplayHttpOptions = {}): ReplayHttp {
  const requestHeaders: Headers[] = [];
  const replay = createReplayFetch(options);
  const fetch: FetchFunction = (url, init) => {
    requestHeaders.push(new Headers(init.headers));
    return replay.fetch(url, init);
  };
  return {
    http: createHttpClient({ fetch, clock: FROZEN_CLOCK, random: () => 0 }),
    requestedUrls: replay.requestedUrls,
    requestHeaders,
  };
}

/** The recorded hydration of a bill: detail plus the sub-resources its containers announce. */
export async function readHydrationBundle(key: BillKey): Promise<HydrationBundle> {
  const detail = await readJsonFixture(billUrl(key), billDetailSchema);
  const bill = detail.value.bill;
  const present = (count: number | undefined): boolean => (count ?? 0) > 0;
  const page = { offset: 0, limit: CONGRESS_GOV_PAGE_SIZE };
  return {
    key,
    detail: { value: bill, meta: detail.meta },
    cosponsors:
      bill.cosponsors === null || bill.cosponsors === undefined
        ? []
        : (
            await readJsonFixture(
              billSubresourceUrl(key, 'cosponsors', page),
              billCosponsorsPageSchema,
            )
          ).value.cosponsors,
    actions: present(bill.actions?.count)
      ? (await readJsonFixture(billSubresourceUrl(key, 'actions', page), billActionsPageSchema))
          .value.actions
      : [],
    textVersions: present(bill.textVersions?.count)
      ? (await readJsonFixture(billSubresourceUrl(key, 'text', page), billTextVersionsPageSchema))
          .value.textVersions
      : [],
    summaries: present(bill.summaries?.count)
      ? (await readJsonFixture(billSubresourceUrl(key, 'summaries', page), billSummariesPageSchema))
          .value.summaries
      : [],
  };
}

/** A tracked member's recorded page-0 list. */
export async function readMemberLegislationList(
  member: TrackedMember,
  relation: MemberLegislationRelation,
): Promise<MemberLegislationList> {
  const url = memberLegislationUrl(member.bioguideId, relation, {
    offset: 0,
    limit: CONGRESS_GOV_PAGE_SIZE,
  });
  const items =
    relation === 'sponsored'
      ? (await readJsonFixture(url, sponsoredLegislationPageSchema)).value.sponsoredLegislation
      : (await readJsonFixture(url, cosponsoredLegislationPageSchema)).value.cosponsoredLegislation;
  return { member, relation, items };
}

/** A replaying fetch (both fixture directories) with optional faults and a request log. */
export function createReplayFetch(options: ReplayHttpOptions = {}): {
  readonly fetch: FetchFunction;
  readonly requestedUrls: readonly string[];
} {
  const requestedUrls: string[] = [];
  const congressGov = replayFetch({ directory: CONGRESS_GOV_FIXTURES_DIRECTORY });
  const houseClerk = replayFetch({ directory: HOUSE_CLERK_FIXTURES_DIRECTORY });
  const fetch: FetchFunction = async (url, init) => {
    requestedUrls.push(url.href);
    const faultStatus = options.faults?.get(url.href);
    if (faultStatus !== undefined) {
      return new Response('', { status: faultStatus, headers: { 'content-type': 'text/plain' } });
    }
    const route = options.routes?.get(url.href);
    if (route !== undefined) {
      return route();
    }
    return url.hostname === 'clerk.house.gov' ? houseClerk(url, init) : congressGov(url, init);
  };
  return { fetch, requestedUrls };
}
