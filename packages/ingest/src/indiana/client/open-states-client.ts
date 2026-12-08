/**
 * The Open States v3 client (design §3.3): typed pages over the shared HttpClient, which enforces
 * the 10/min rate limit, the daily budget and retries. The key travels only in the `X-API-KEY`
 * header; URLs, logs and fixtures never contain it. Page envelopes are parsed by `getJson`; each
 * record inside a page is parsed on its own, so one malformed bill never fails the other 19.
 */

import type { Logger } from '@just-us/shared';
import {
  type Clock,
  createLogger,
  err,
  type HttpClient,
  type HttpResponseMeta,
  type HttpSuccess,
  ok,
  type Result,
  requireHttpSuccess,
  type SchemaIssueSummary,
  type Secret,
  summarizeSchemaIssues,
  systemClock,
} from '@just-us/shared';
import type { ZodType } from 'zod';
import { OpenStatesApiKeyMissingError } from '../errors.js';
import {
  type OpenStatesBillDto,
  type OpenStatesJurisdictionDto,
  type OpenStatesPersonDto,
  openStatesBillSchema,
  openStatesJurisdictionSchema,
  openStatesPageEnvelopeSchema,
  openStatesPersonSchema,
} from './dtos.js';
import { parseOpenStatesInstant } from './instants.js';
import { sendWithMinuteWindowWait } from './minute-window-wait.js';
import {
  buildBillsUrl,
  buildJurisdictionUrl,
  buildPeopleUrl,
  type OpenStatesBillsQuery,
  type OpenStatesPeopleQuery,
} from './urls.js';

/** Header that carries the API key. */
export const OPENSTATES_API_KEY_HEADER = 'x-api-key';

/** One record of a page that failed its schema. */
export interface OpenStatesRecordParseFailure {
  /** Position within the page. */
  readonly index: number;
  /** `results[i].id` when it is a string. */
  readonly openstatesId: string | null;
  /** `results[i].updated_at` as an ISO instant when it parses (the watermark hold), else null. */
  readonly updatedAt: string | null;
  /** The first five issues, without input values. */
  readonly issues: readonly SchemaIssueSummary[];
}

/** A parsed record, or why it failed. */
export type OpenStatesItem<T> = Result<T, OpenStatesRecordParseFailure>;

/** One page of a list endpoint. */
export interface OpenStatesPage<T> {
  readonly page: number;
  readonly maxPage: number;
  readonly totalItems: number;
  readonly items: readonly OpenStatesItem<T>[];
  /** `fetchedAt` → `bills.detail_fetched_at`. */
  readonly meta: HttpResponseMeta;
}

/**
 * Typed access to the three endpoints the Indiana ingest reads. A request whose retries end on 429
 * waits OPENSTATES_MINUTE_WINDOW_WAIT_MS and is sent once more (M1-13 U1).
 */
export interface OpenStatesClient {
  /**
   * The Indiana jurisdiction with its sessions (and their bulk `downloads[]`). Throws
   * OpenStatesRateLimitPersistedError when a 429 outlasts a minute-window wait.
   */
  readonly getJurisdiction: () => Promise<HttpSuccess<OpenStatesJurisdictionDto>>;
  /**
   * Pages 1…max_page, re-reading max_page from each response. Throws what HttpClient throws, except
   * a 429 exhaustion: that waits for a new minute window, and throws
   * OpenStatesRateLimitPersistedError when a 429 outlasts the wait. A miss (404, redirect, non-JSON
   * body) is a bug here and throws HttpMissError.
   */
  readonly listPeople: (
    query: OpenStatesPeopleQuery,
  ) => AsyncGenerator<OpenStatesPage<OpenStatesPersonDto>, void, undefined>;
  /**
   * As {@link OpenStatesClient.listPeople}, for bills with every include; throws
   * OpenStatesRateLimitPersistedError when a 429 outlasts a minute-window wait.
   */
  readonly listBills: (
    query: OpenStatesBillsQuery,
  ) => AsyncGenerator<OpenStatesPage<OpenStatesBillDto>, void, undefined>;
}

/** Options for {@link createOpenStatesClient}. */
export interface OpenStatesClientOptions {
  /** The process's single HttpClient (one rate-limit bucket per host). */
  readonly http: HttpClient;
  /** Optional in the environment; a missing key fails here, before any request. */
  readonly apiKey: Secret<'OPENSTATES_API_KEY'> | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Sleeps through a minute-window wait. Default systemClock (vi fake timers control it). */
  readonly clock?: Pick<Clock, 'sleep'> | undefined;
  /** Receives the minute-window warn line. Default createLogger({ level: 'silent' }). */
  readonly logger?: Logger | undefined;
}

function readRecordId(value: unknown): string | null {
  if (typeof value === 'object' && value !== null && 'id' in value) {
    return typeof value.id === 'string' ? value.id : null;
  }
  return null;
}

function readRecordUpdatedAt(value: unknown): string | null {
  if (
    typeof value === 'object' &&
    value !== null &&
    'updated_at' in value &&
    typeof value.updated_at === 'string'
  ) {
    const instant = parseOpenStatesInstant(value.updated_at);
    return instant.ok ? instant.value : null;
  }
  return null;
}

/** Parses each record of a page on its own. Pure. */
export function parsePageRecords<T>(
  results: readonly unknown[],
  schema: ZodType<T>,
): readonly OpenStatesItem<T>[] {
  return results.map((record, index): OpenStatesItem<T> => {
    const parsed = schema.safeParse(record);
    if (parsed.success) {
      return ok(parsed.data);
    }
    return err(
      Object.freeze({
        index,
        openstatesId: readRecordId(record),
        updatedAt: readRecordUpdatedAt(record),
        issues: summarizeSchemaIssues(parsed.error),
      }),
    );
  });
}

/**
 * Creates the client. Throws OpenStatesApiKeyMissingError when `apiKey` is undefined; sends
 * `X-API-KEY: apiKey.reveal()` on every request.
 */
export function createOpenStatesClient(options: OpenStatesClientOptions): OpenStatesClient {
  const { http, apiKey, signal } = options;
  if (apiKey === undefined) {
    throw new OpenStatesApiKeyMissingError();
  }
  const requestOptions = { headers: { [OPENSTATES_API_KEY_HEADER]: apiKey.reveal() }, signal };
  const waitDependencies = {
    clock: options.clock ?? systemClock,
    logger: options.logger ?? createLogger({ level: 'silent' }),
    signal,
  };

  async function* listPages<T>(
    buildUrl: (page: number) => URL,
    schema: ZodType<T>,
  ): AsyncGenerator<OpenStatesPage<T>, void, undefined> {
    let maxPage = 1;
    for (let page = 1; page <= maxPage; page += 1) {
      const url = buildUrl(page);
      const response = requireHttpSuccess(
        await sendWithMinuteWindowWait(
          () => http.getJson(url, openStatesPageEnvelopeSchema, requestOptions),
          waitDependencies,
        ),
      );
      const { results, pagination } = response.value;
      maxPage = pagination.max_page;
      yield Object.freeze({
        page,
        maxPage,
        totalItems: pagination.total_items,
        items: parsePageRecords(results, schema),
        meta: response.meta,
      });
    }
  }

  return Object.freeze({
    getJurisdiction: async (): Promise<HttpSuccess<OpenStatesJurisdictionDto>> =>
      requireHttpSuccess(
        await sendWithMinuteWindowWait(
          () => http.getJson(buildJurisdictionUrl(), openStatesJurisdictionSchema, requestOptions),
          waitDependencies,
        ),
      ),
    listPeople: (query: OpenStatesPeopleQuery) =>
      listPages((page) => buildPeopleUrl(query, page), openStatesPersonSchema),
    listBills: (query: OpenStatesBillsQuery) =>
      listPages((page) => buildBillsUrl(query, page), openStatesBillSchema),
  });
}
