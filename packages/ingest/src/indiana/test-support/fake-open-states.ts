/**
 * Test support: an OpenStatesClient double (design §8) that serves typed pages built from recorded
 * DTOs, counts each page as one request through the request meter (as the HttpClient's budget hook
 * does), records the queries it was asked, and can fail a chosen request.
 */
import {
  type Clock,
  describeDailyBudgetUsage,
  err,
  type HttpResponseMeta,
  type HttpSuccess,
  KNOWN_HOSTS,
  OPENSTATES_REQUESTS_PER_DAY,
  ok,
  utcDayKey,
} from '@just-us/shared';
import type {
  OpenStatesBillDto,
  OpenStatesJurisdictionDto,
  OpenStatesPersonDto,
} from '../client/dtos.js';
import type {
  OpenStatesClient,
  OpenStatesItem,
  OpenStatesPage,
  OpenStatesRecordParseFailure,
} from '../client/open-states-client.js';
import type { OpenStatesBillsQuery, OpenStatesPeopleQuery } from '../client/urls.js';
import type { RequestMeter } from '../command/request-meter.js';
import { OPENSTATES_PAGE_SIZE } from '../constants.js';
import {
  RECORDED_AT,
  recordedCurrentPeople,
  recordedJurisdiction,
  recordedReferencedPeople,
} from './recorded-fixtures.js';

/** How the fake answers. */
export interface FakeOpenStatesOptions {
  /** Pages of bills per query (default: none). */
  readonly bills?: (query: OpenStatesBillsQuery) => readonly (readonly OpenStatesBillDto[])[];
  /** The current roster (default: the recorded 153 people). */
  readonly currentPeople?: readonly OpenStatesPersonDto[];
  /** What `/people?jurisdiction` claims as total_items (default: the roster's length). */
  readonly claimedPeopleTotal?: number;
  /** People `/people?id=` can return (default: the recorded roster plus Andy Zay). */
  readonly knownPeople?: readonly OpenStatesPersonDto[];
  /** Throws `error` instead of serving the n-th request (1-based, across every endpoint). */
  readonly failAtRequest?: { readonly number: number; readonly error: Error };
  readonly jurisdiction?: OpenStatesJurisdictionDto;
  /** Records that fail their schema, appended to the first page of the current roster. */
  readonly invalidCurrentPeople?: readonly OpenStatesRecordParseFailure[];
}

/** The fake and what it saw. */
export interface FakeOpenStates {
  readonly client: OpenStatesClient;
  readonly billQueries: () => readonly OpenStatesBillsQuery[];
  readonly peopleQueries: () => readonly OpenStatesPeopleQuery[];
  readonly requests: () => number;
}

function metaFor(endpoint: string): HttpResponseMeta {
  return {
    endpoint,
    status: 200,
    headers: {},
    fetchedAt: RECORDED_AT,
    bodySha256: null,
    bodyBytes: 0,
    attempts: 1,
    totalDurationMs: 0,
  };
}

function toPages<T>(items: readonly T[], size: number): readonly (readonly T[])[] {
  if (items.length === 0) {
    return [[]];
  }
  const pages: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    pages.push(items.slice(start, start + size));
  }
  return pages;
}

/**
 * What the fake reports each served page to: the run's request-meter hook, and the run's clock, which
 * dates each page's DailyBudgetUsage (its utcDay) as the HttpClient's tracker would (M1-12).
 */
export interface FakeOpenStatesMeter {
  readonly onConsumed: RequestMeter['onConsumed'];
  readonly clock: Pick<Clock, 'now'>;
}

/**
 * Creates the fake; `meter` receives one `onConsumed` per served page. Its usage counts the fake's
 * own pages only (the fake enforces no budget).
 */
export function createFakeOpenStates(
  meter: FakeOpenStatesMeter,
  options: FakeOpenStatesOptions = {},
): FakeOpenStates {
  const billQueries: OpenStatesBillsQuery[] = [];
  const peopleQueries: OpenStatesPeopleQuery[] = [];
  let requests = 0;
  const currentPeople = options.currentPeople ?? recordedCurrentPeople();
  const knownPeople = options.knownPeople ?? [
    ...recordedCurrentPeople(),
    ...recordedReferencedPeople(),
  ];

  const request = async (): Promise<void> => {
    requests += 1;
    if (options.failAtRequest !== undefined && requests === options.failAtRequest.number) {
      throw options.failAtRequest.error;
    }
    const now = meter.clock.now();
    await meter.onConsumed(
      describeDailyBudgetUsage(
        KNOWN_HOSTS.openStates,
        { dayKey: utcDayKey(now), used: requests },
        OPENSTATES_REQUESTS_PER_DAY,
        now,
      ),
    );
  };

  async function* serve<T>(
    pages: readonly (readonly T[])[],
    totalItems: number,
    endpoint: string,
    invalidOnFirstPage: readonly OpenStatesRecordParseFailure[] = [],
  ): AsyncGenerator<OpenStatesPage<T>, void, undefined> {
    for (const [index, items] of pages.entries()) {
      await request();
      const parsed: OpenStatesItem<T>[] = items.map((item) => ok(item));
      yield {
        page: index + 1,
        maxPage: pages.length,
        totalItems,
        items:
          index === 0 ? [...parsed, ...invalidOnFirstPage.map((failure) => err(failure))] : parsed,
        meta: metaFor(endpoint),
      };
    }
  }

  const client: OpenStatesClient = {
    getJurisdiction: async (): Promise<HttpSuccess<OpenStatesJurisdictionDto>> => {
      await request();
      return {
        value: options.jurisdiction ?? recordedJurisdiction(),
        meta: metaFor('GET fake/jurisdiction'),
      };
    },
    listPeople: (query) => {
      peopleQueries.push(query);
      if (query.kind === 'current') {
        const invalid = options.invalidCurrentPeople ?? [];
        return serve(
          toPages(currentPeople, OPENSTATES_PAGE_SIZE.people),
          options.claimedPeopleTotal ?? currentPeople.length + invalid.length,
          'GET fake/people',
          invalid,
        );
      }
      const wanted = new Set(query.ids);
      const found = knownPeople.filter((person) => wanted.has(person.id));
      return serve([found], found.length, 'GET fake/people?id');
    },
    listBills: (query) => {
      billQueries.push(query);
      const pages = options.bills?.(query) ?? [[]];
      return serve(
        pages,
        pages.reduce((total, page) => total + page.length, 0),
        'GET fake/bills',
      );
    },
  };
  return {
    client,
    billQueries: () => billQueries,
    peopleQueries: () => peopleQueries,
    requests: () => requests,
  };
}
