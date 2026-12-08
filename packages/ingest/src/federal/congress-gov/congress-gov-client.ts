/**
 * Typed Congress.gov calls over the process's single `HttpClient`: every URL from the local
 * builders (`format=json`, no key), the key in `X-Api-Key`, lists paged locally and fully, bodies
 * parsed with the zod DTOs.
 */
import {
  createLogger,
  type HttpClient,
  type HttpResponseMeta,
  type HttpResult,
  type HttpSuccess,
  type Logger,
  ok,
  requireHttpSuccess,
  type Secret,
} from '@just-us/shared';
import type { ZodType } from 'zod';
import { RateAboveKeyLimitError, SourceDataError } from '../../common/errors.js';
import { type BillKey, billSourceId } from '../bill-types.js';
import type { CongressSession } from '../calendar.js';
import {
  type CongressGovPacing,
  congressGovPacing,
  judgeCongressGovPacing,
} from './congress-gov-pacing.js';
import {
  type BillSubresource,
  billSubresourceUrl,
  billUrl,
  CONGRESS_GOV_PAGE_SIZE,
  houseVoteMembersUrl,
  houseVotesUrl,
  type MemberLegislationRelation,
  memberLegislationUrl,
  memberUrl,
  type PageRequest,
  stateMembersUrl,
  type UpdateWindow,
  updatedBillsUrl,
} from './congress-gov-urls.js';
import { MAX_PAGES_PER_LIST, nextPageOffset } from './pagination.js';
import {
  type BillActionItem,
  type BillCosponsor,
  type BillDetail,
  type BillListItem,
  type BillSummaryItem,
  type BillTextVersion,
  billActionsPageSchema,
  billCosponsorsPageSchema,
  billDetailSchema,
  billListPageSchema,
  billSummariesPageSchema,
  billTextVersionsPageSchema,
} from './schemas/bills.js';
import {
  type HouseVoteListPage,
  type HouseVoteMemberVotes,
  houseVoteListPageSchema,
  houseVoteMemberVotesSchema,
} from './schemas/house-votes.js';
import {
  cosponsoredLegislationPageSchema,
  type MemberLegislationItem,
  sponsoredLegislationPageSchema,
} from './schemas/member-legislation.js';
import {
  type MemberDetail,
  type MemberListItem,
  memberDetailSchema,
  memberListPageSchema,
} from './schemas/members.js';

/** The request header api.data.gov reads the key from. */
export const API_KEY_HEADER = 'X-Api-Key';

/** Options of {@link createCongressGovClient}. */
export interface CongressGovClientOptions {
  /** The process's single client (M1-03 §4 rule 1). */
  readonly http: HttpClient;
  /** Sent as `X-Api-Key`, never in a URL. */
  readonly apiKey: Secret<'CONGRESS_API_KEY'>;
  /** Default `CONGRESS_GOV_PAGE_SIZE`; tests use 2 to exercise paging. */
  readonly pageSize?: number | undefined;
  /** The pacing the HttpClient was built with. Default congressGovPacing(undefined). */
  readonly pacing?: CongressGovPacing | undefined;
  /** Receives the pacing hint or warning. Default createLogger({ level: 'silent' }). */
  readonly logger?: Logger | undefined;
}

/** The info line when the key allows more than the default pacing. */
export const KEY_ALLOWS_MORE_LOG_MESSAGE =
  'Congress.gov key allows more requests per hour than this run paces';
/** The warn line when the key allows less than the default pacing. */
export const KEY_BELOW_DEFAULT_PACING_LOG_MESSAGE =
  'x-ratelimit-limit is below the default pacing; long runs will be refused';

/** Every item of a list, how many pages it took, and the last page's metadata. */
export interface PagedList<T> {
  readonly items: readonly T[];
  readonly pages: number;
  readonly lastMeta: HttpResponseMeta;
}

/** The api.data.gov quota as the last response reported it. */
export interface RateLimitStatus {
  readonly limit: number | null;
  readonly remaining: number | null;
}

/** Typed Congress.gov calls. Lists throw when a page cannot be read; the caller decides the blast radius. */
export interface CongressGovClient {
  readonly listStateMembers: (
    congress: number,
    stateCode: string,
  ) => Promise<PagedList<MemberListItem>>;
  readonly listMemberLegislation: (
    bioguideId: string,
    relation: MemberLegislationRelation,
  ) => Promise<PagedList<MemberLegislationItem>>;
  readonly listUpdatedBills: (
    congress: number,
    window: UpdateWindow,
  ) => Promise<PagedList<BillListItem>>;
  /** Total = `countIncludingWithdrawnCosponsors ?? count`, so withdrawn cosponsors are paged too. */
  readonly listBillCosponsors: (key: BillKey) => Promise<PagedList<BillCosponsor>>;
  readonly listBillActions: (key: BillKey) => Promise<PagedList<BillActionItem>>;
  readonly listBillTextVersions: (key: BillKey) => Promise<PagedList<BillTextVersion>>;
  readonly listBillSummaries: (key: BillKey) => Promise<PagedList<BillSummaryItem>>;
  /** A miss throws `HttpMissError` (a 404 member or bill is an item failure). */
  readonly getMember: (bioguideId: string) => Promise<HttpSuccess<MemberDetail>>;
  readonly getBill: (key: BillKey) => Promise<HttpSuccess<BillDetail>>;
  /** One list page; the votes step plans its own offsets. */
  readonly getHouseVotePage: (
    congress: number,
    session: CongressSession,
    offset: number,
  ) => Promise<HttpSuccess<HouseVoteListPage>>;
  /** Returned, not thrown, so the votes step can fall back to the Clerk on a miss. */
  readonly getHouseVoteMembers: (
    congress: number,
    session: CongressSession,
    rollCallNumber: number,
  ) => Promise<HttpResult<HouseVoteMemberVotes>>;
  /** The page size lists use. */
  readonly pageSize: number;
  /** The quota headers of the most recent response, or null before the first one. */
  readonly rateLimitStatus: () => RateLimitStatus | null;
}

function parseHeaderNumber(value: string | undefined): number | null {
  if (value === undefined) {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * Creates the client. Its state is the last response's quota headers (for run reports) and the
 * pacing verdict: the first successful response whose `x-ratelimit-limit` parses is judged once
 * against `pacing` (M1-13 U2). A default pacing below the key's limit logs an info hint naming
 * `--rate`; a default pacing above it logs a warning; a `--rate` above it throws
 * RateAboveKeyLimitError on that call and, before sending anything, on every later call.
 */
export function createCongressGovClient(options: CongressGovClientOptions): CongressGovClient {
  const { http } = options;
  const pageSize = options.pageSize ?? CONGRESS_GOV_PAGE_SIZE;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > CONGRESS_GOV_PAGE_SIZE) {
    throw new RangeError(`pageSize must be 1..${CONGRESS_GOV_PAGE_SIZE}, got ${pageSize}`);
  }
  const pacing = options.pacing ?? congressGovPacing(undefined);
  const logger = options.logger ?? createLogger({ level: 'silent' });
  let lastRateLimit: RateLimitStatus | null = null;
  let pacingJudged = false;
  let pacingRefusal: RateAboveKeyLimitError | null = null;
  const requestOptions = (): { readonly headers: Readonly<Record<string, string>> } => ({
    headers: { [API_KEY_HEADER]: options.apiKey.reveal() },
  });

  /** Judges the pacing on the first parsable limit; throws the refusal for a --rate above it. */
  const judgePacing = (keyLimitPerHour: number | null): void => {
    if (pacingJudged) {
      return;
    }
    const verdict = judgeCongressGovPacing(pacing, keyLimitPerHour);
    switch (verdict.kind) {
      case 'key-limit-unknown':
        // Judged on the next response that carries the header.
        return;
      case 'within-key-limit':
        break;
      case 'key-allows-more':
        logger.info(
          {
            keyLimitPerHour: verdict.keyLimitPerHour,
            requestsPerHour: pacing.requestsPerHour,
            advice: `pass --rate (at most ${verdict.keyLimitPerHour}, leaving headroom for any other process using the key) to hydrate faster`,
          },
          KEY_ALLOWS_MORE_LOG_MESSAGE,
        );
        break;
      case 'above-key-limit':
        if (pacing.source === 'flag') {
          pacingRefusal = new RateAboveKeyLimitError({
            requestsPerHour: pacing.requestsPerHour,
            keyLimitPerHour: verdict.keyLimitPerHour,
          });
        } else {
          logger.warn(
            {
              keyLimitPerHour: verdict.keyLimitPerHour,
              requestsPerHour: pacing.requestsPerHour,
              advice: `pass --rate ${verdict.keyLimitPerHour}`,
            },
            KEY_BELOW_DEFAULT_PACING_LOG_MESSAGE,
          );
        }
        break;
    }
    pacingJudged = true;
    if (pacingRefusal !== null) {
      throw pacingRefusal;
    }
  };

  const remember = (meta: HttpResponseMeta): void => {
    lastRateLimit = {
      limit: parseHeaderNumber(meta.headers['x-ratelimit-limit']),
      remaining: parseHeaderNumber(meta.headers['x-ratelimit-remaining']),
    };
    judgePacing(lastRateLimit.limit);
  };

  const getJsonResult = async <T>(url: URL, schema: ZodType<T>): Promise<HttpResult<T>> => {
    if (pacingRefusal !== null) {
      throw pacingRefusal;
    }
    const result = await http.getJson(url, schema, requestOptions());
    if (result.ok) {
      remember(result.value.meta);
    }
    return result;
  };

  const getJson = async <T>(url: URL, schema: ZodType<T>): Promise<HttpSuccess<T>> =>
    requireHttpSuccess(await getJsonResult(url, schema));

  /** Fetches every page: stops on a short or empty page or at the total; throws past the page cap. */
  const listAll = async <TPage, TItem>(input: {
    readonly describe: string;
    readonly buildUrl: (page: PageRequest) => URL;
    readonly schema: ZodType<TPage>;
    readonly itemsOf: (page: TPage) => readonly TItem[];
    readonly totalOf: (page: TPage) => number;
  }): Promise<PagedList<TItem>> => {
    const items: TItem[] = [];
    let offset: number | null = 0;
    let pages = 0;
    let lastMeta: HttpResponseMeta | undefined;
    while (offset !== null) {
      if (pages >= MAX_PAGES_PER_LIST) {
        throw new SourceDataError({
          source: 'congress.gov',
          entity: 'member-legislation',
          key: input.describe,
          problem: `list did not end within ${MAX_PAGES_PER_LIST} pages`,
        });
      }
      const { value, meta } = await getJson(
        input.buildUrl({ offset, limit: pageSize }),
        input.schema,
      );
      const pageItems = input.itemsOf(value);
      items.push(...pageItems);
      pages += 1;
      lastMeta = meta;
      offset = nextPageOffset({
        offset,
        limit: pageSize,
        itemsOnPage: pageItems.length,
        totalCount: input.totalOf(value),
      });
    }
    if (lastMeta === undefined) {
      throw new Error(`listAll(${input.describe}): no page was fetched`);
    }
    return { items, pages, lastMeta };
  };

  const listBillSubresource = <TPage, TItem>(
    key: BillKey,
    subresource: BillSubresource,
    schema: ZodType<TPage>,
    itemsOf: (page: TPage) => readonly TItem[],
    totalOf: (page: TPage) => number,
  ): Promise<PagedList<TItem>> =>
    listAll({
      describe: `${billSourceId(key)}/${subresource}`,
      buildUrl: (page) => billSubresourceUrl(key, subresource, page),
      schema,
      itemsOf,
      totalOf,
    });

  return Object.freeze({
    pageSize,
    rateLimitStatus: (): RateLimitStatus | null => lastRateLimit,
    listStateMembers: (congress: number, stateCode: string) =>
      listAll({
        describe: `members ${congress}/${stateCode}`,
        buildUrl: (page) => stateMembersUrl(congress, stateCode, page),
        schema: memberListPageSchema,
        itemsOf: (page) => page.members,
        totalOf: (page) => page.pagination.count,
      }),
    listMemberLegislation: (bioguideId: string, relation: MemberLegislationRelation) =>
      relation === 'sponsored'
        ? listAll({
            describe: `${bioguideId}/sponsored`,
            buildUrl: (page) => memberLegislationUrl(bioguideId, relation, page),
            schema: sponsoredLegislationPageSchema,
            itemsOf: (page) => page.sponsoredLegislation,
            totalOf: (page) => page.pagination.count,
          })
        : listAll({
            describe: `${bioguideId}/cosponsored`,
            buildUrl: (page) => memberLegislationUrl(bioguideId, relation, page),
            schema: cosponsoredLegislationPageSchema,
            itemsOf: (page) => page.cosponsoredLegislation,
            totalOf: (page) => page.pagination.count,
          }),
    listUpdatedBills: (congress: number, window: UpdateWindow) =>
      listAll({
        describe: `bill feed ${congress}`,
        buildUrl: (page) => updatedBillsUrl(congress, window, page),
        schema: billListPageSchema,
        itemsOf: (page) => page.bills,
        totalOf: (page) => page.pagination.count,
      }),
    listBillCosponsors: (key: BillKey) =>
      listBillSubresource(
        key,
        'cosponsors',
        billCosponsorsPageSchema,
        (page) => page.cosponsors,
        (page) => page.pagination.countIncludingWithdrawnCosponsors ?? page.pagination.count,
      ),
    listBillActions: (key: BillKey) =>
      listBillSubresource(
        key,
        'actions',
        billActionsPageSchema,
        (page) => page.actions,
        (page) => page.pagination.count,
      ),
    listBillTextVersions: (key: BillKey) =>
      listBillSubresource(
        key,
        'text',
        billTextVersionsPageSchema,
        (page) => page.textVersions,
        (page) => page.pagination.count,
      ),
    listBillSummaries: (key: BillKey) =>
      listBillSubresource(
        key,
        'summaries',
        billSummariesPageSchema,
        (page) => page.summaries,
        (page) => page.pagination.count,
      ),
    getMember: async (bioguideId: string) => {
      const { value, meta } = await getJson(memberUrl(bioguideId), memberDetailSchema);
      return { value: value.member, meta };
    },
    getBill: async (key: BillKey) => {
      const { value, meta } = await getJson(billUrl(key), billDetailSchema);
      return { value: value.bill, meta };
    },
    getHouseVotePage: (congress: number, session: CongressSession, offset: number) =>
      getJson(
        houseVotesUrl(congress, session, { offset, limit: pageSize }),
        houseVoteListPageSchema,
      ),
    getHouseVoteMembers: async (
      congress: number,
      session: CongressSession,
      rollCallNumber: number,
    ): Promise<HttpResult<HouseVoteMemberVotes>> => {
      const result = await getJsonResult(
        houseVoteMembersUrl(congress, session, rollCallNumber),
        houseVoteMemberVotesSchema,
      );
      if (!result.ok) {
        return result;
      }
      return ok({
        value: result.value.value.houseRollCallVoteMemberVotes,
        meta: result.value.meta,
      });
    },
  });
}
