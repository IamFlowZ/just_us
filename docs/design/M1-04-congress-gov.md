# M1-04 design — Congress.gov client and federal ingest (v0.1 — 2026-09-26)

Status: **proposal, awaiting design approval (Gate 1).** Card: `kanban/cards/M1-04-congress-gov.md`.
Package: `packages/ingest` (federal). Read with `CLAUDE.md`, `docs/design/schema.md`,
`docs/design/M1-03-http-client.md` (provisional), `docs/research/congress-gov-api.md`.

## 1. Context and scope

M1-04 delivers federal ingestion for Indiana's delegation in `packages/ingest`:

1. **Congress.gov client**: URL builders, local pagination, zod DTOs derived from recorded fixtures, for
   members, per-member legislation, the bill update feed, bill detail and its sub-resources, and House roll
   calls (`house-vote`). Every URL carries `format=json`. GovInfo text URLs are *derived*, not fetched. The
   House Clerk XML client is used only as a fallback.
2. **Pure mappers** from DTOs to `@just-us/db` insert shapes: legislators, `legislator_identifiers`, terms,
   partial and hydrated bills, sponsorships, actions, versions, CRS summaries, votes, and vote positions.
3. **Loaders** built on `upsertBySourceKey` / `replaceChildSet`, with one transaction per parent.
4. **`ingest federal`** with `--congress`, `--since`, `--only members|bills|votes`, `--hydrate [n|all]` and
   `--dry-run`. Each step writes one `ingest_runs` row per scope, holding counts and a watermark.

Facts this design relies on come from `docs/research/congress-gov-api.md` (verified live 2026-09-26) unless
marked otherwise:

- `/member/congress/119/IN?currentMember=true` returns exactly the 11 members. `bioguideId` is the only
  member id. Detail `terms[]` gives one entry per congress with years only, not dates.
- Per-member `sponsored-/cosponsored-legislation` lists span the member's **whole career**. They support
  only `limit`/`offset` and have no `updateDate`. Items carry `congress`, `type`, `number`, `title`,
  `introducedDate`, `latestAction`, `policyArea`. Amendments also appear. **Cosponsor dates are absent.**
- `/bill/{c}?fromDateTime&toDateTime&sort=updateDate+desc` filters on **`updateDate`, which excludes
  text-only updates**. List-level update dates are **date-only**; detail-level ones are full timestamps.
- `/house-vote/{c}/{s}/{n}/members` returns every member (about 432 rows, no pagination) with
  `bioguideID`, `voteCast`, `voteParty`, `voteState`, plus `voteQuestion`, `result`, `voteType`,
  `legislation*`, `startDate` (Eastern offset), `updateDate`, and `sourceDataURL` (the Clerk XML).
  **No house-vote payload carries a bill title.** List ordering is undocumented.
- The default format is XML, so `format=json` is mandatory. `pagination.next` contains an unencoded
  space. DEMO_KEY allows 10 requests/hour. A registered key allows 5,000/hour on Congress.gov and 36,000/hour
  on GovInfo.

### Deviations from the brief (deliberate; each is argued in §9)

| Brief says | This design does | Why, in one line |
|---|---|---|
| `api_key` on every request | key in the `X-Api-Key` header; `format=json` on every URL | M1-03 §4 rule 2: Congress.gov has `logQueryString: true`, so a query-string key would be logged and hashed into fixture names |
| per updated bill `/cosponsors?fromDateTime` + `/actions` | per updated **hydrated** bill: re-hydrate it (detail, full `/cosponsors`, `/actions`, `/text`, `/summaries`) | `fromDateTime` filters on `sponsorshipDate`, so it misses withdrawals of earlier cosponsorships and cannot feed a set replacement; the cost difference is a few requests per bill |
| `/house-vote/{c}/{s}/{n}` detail call | not called; `/members` carries the question and all identifying fields, and counts are summed from its full `results` | halves vote requests; one fewer schema and fixture |
| partial bill title "from the vote payload" | title = display identifier (`H.R. 5103`) until hydration; vote-linked partial bills are hydration tier 1 | house-vote carries no title (field lists in research §Q4) |
| (unstated) store all sponsors/voters | store **Indiana members only** (`state`/`voteState` = `IN`) | every null `legislator_id` is then a real resolution failure (see open question 2) |

### Non-goals

Senate roll calls: M1-05 plugs its step into `--only votes`. Downloading bill text: M3 reads `text_url`. LLM
summaries: M3. Normalising `bills.status`, `votes.motion_kind`, `significance`: later cards (left null).
Bill `subjects`, `official_title`, committees, related bills, amendments as entities (`[]`/null/skipped). Members
for past congresses (only the current congress has "current members"). Polling the Clerk for freshness (it is a
fallback only). Calling GovInfo. BILLSTATUS bulk hydration (§9). The `just qa` report (M1-08).

### Schema changes

**None.** Every column used exists in `docs/design/schema.md` and in the M1-02 Drizzle schema. Two
schema-level interactions are handled in code and called out in §6: `summaries_current_bv_idx` allows one
current summary per bill version, so CRS rows yield to LLM/human rows. Deleting a `bill_versions` row cascades
to its summaries.

### Dependencies

No new packages. `packages/ingest/package.json` gains `zod` and `drizzle-orm` as declared dependencies. Both
are already in the lockfile at the same versions and are used directly by ingest's schemas and loaders.
`fast-xml-parser` moves to `shared` per M1-03.

## 2. Module layout

All under `packages/ingest/src/`. Layers: **client** (HTTP + zod) → **mapper** (pure) → **loader** (Postgres) →
**step/command** (orchestration, watermarks). Tests are colocated: `*.test.ts` is unit (no I/O),
`*.integration.test.ts` needs `TEST_DATABASE_URL`.

```
cli.ts                                       commander program; `federal` subcommand; exit codes (M1-06 adds `indiana`)
index.ts                                     public surface: runFederalIngest, option/report types, error classes
errors.ts                                    INGEST_ERROR_CODES, error classes (extend JustUsError), classifyItemError

runs/watermark.ts                            pure: resolveSince, foldWatermark, WATERMARK_OVERLAP_MS
runs/item-results.ts                         pure: ItemResult union, tallyCounts, trailingTransportFailures
runs/ingest-run-store.ts                     ingest_runs: start / finish / abandonStale / lastSuccessfulWatermark
runs/ingest-lock.ts                          pg advisory lock held for the whole `ingest federal` process

federal/federal-options.ts                   FEDERAL_STEPS, scopes, FederalIngestOptions, parseFederalOptions (zod over argv)
federal/run-federal-ingest.ts                wires clients/reader/writer, runs steps in order, report → exit code
federal/calendar.ts                          pure: congressForDate, congressStartDate/EndDate/LastDay, sessionsToIngest, sessionYear,
                                             districtCycleForCongress, termStartDate, termEndDate, dayBefore
federal/eastern-time.ts                      pure: easternCalendarDate, easternWallTimeToInstant, parseClerkActionDate
federal/bill-types.ts                        BILL_TYPES table (api code ↔ code ↔ display ↔ chamber ↔ web path) + BillKey helpers
federal/party.ts                             normalizePartyName (as const table, open vocabulary passthrough)
federal/slug.ts                              slugifyPersonName, resolveLegislatorSlug (sticky, collision fallback)
federal/govinfo.ts                           pure: parseGpoPackage, govInfoTextUrl, mediaTypeForTextUrl, versionSourceKey

federal/congress-gov/congress-gov-urls.ts    pure URL builders: format=json always, limit/offset, update window, sort
federal/congress-gov/pagination.ts           pure: nextPageOffset, detectRollCallOrder, planNewestFirstOffsets
federal/congress-gov/congress-gov-client.ts  createCongressGovClient({ http, apiKey }): typed calls, lists fully paged
federal/congress-gov/schemas/members.ts      zod: member list + member detail
federal/congress-gov/schemas/member-legislation.ts   zod: sponsored/cosponsored pages (lenient items)
federal/congress-gov/schemas/bills.ts        zod: bill list page, bill detail, cosponsors, actions, text, summaries
federal/congress-gov/schemas/house-votes.ts  zod: house-vote list page, member-votes response
federal/congress-gov/fixtures/*.json         recorded exchanges (M1-03 format), trimmed

federal/house-clerk/house-clerk-client.ts    clerkRollCallUrl(year, n); createHouseClerkClient(http): getRollCall(url) → HttpResult
federal/house-clerk/roll-call-schema.ts      zod over fast-xml-parser output of rollcall-vote XML
federal/house-clerk/fixtures/*.json

federal/mappers/records.ts                   row/draft types shared by mappers and loaders (db insert types minus ids)
federal/mappers/member-mapper.ts             member detail → MappedMember (legislator row, bioguide identifier, term drafts)
federal/mappers/member-legislation-mapper.ts classifyListing, groupDiscoveredBills, mapPartialBill (+ Indiana sponsorship drafts)
federal/mappers/bill-detail-mapper.ts        HydrationBundle → HydratedBillRecord (bill, sponsorships, actions, versions)
federal/mappers/crs-summary-mapper.ts        CRS summaries → drafts; attachSummaryToVersion; crsHtmlToMarkdown
federal/mappers/house-vote-mapper.ts         members payload (+ list item) → MappedVote
federal/mappers/clerk-roll-call-mapper.ts    Clerk XML → MappedVote
federal/mappers/vote-option.ts               VOTE_CAST_OPTIONS table: Yea/Aye/Nay/No/Present/Not Voting → enum, else 'other'

federal/store/federal-reader.ts              bulk reads: session id, tracked members, legislator ids, stored bills/votes, hydration queue
federal/store/federal-writer.ts              FederalWriter interface + createDatabaseFederalWriter (delegates to loaders below)
federal/store/member-loader.ts               one member per transaction: legislator + identifier + term; deactivateMissingMembers
federal/store/bill-loader.ts                 loadPartialBill / loadHydratedBill (root + child sets in one transaction)
federal/store/crs-summary-loader.ts          reconcileCrsSummaries (inside the bill transaction)
federal/store/vote-loader.ts                 ensure referenced bill (partial) + vote root + positions, one transaction
federal/store/dry-run-writer.ts              FederalWriter that writes nothing and reports what it would do
federal/store/row-diff.ts                    pure: isStoredRowEqual, isStoredChildSetEqual (change detection before writes)

federal/steps/step-runner.ts                 runStep (ingest_runs start/finish, counts, watermark), processItem (item isolation, breaker)
federal/steps/members-step.ts
federal/steps/bills-step.ts                  discovery (member lists) → update feed → refresh → hydration
federal/steps/hydration-queue.ts             tier constants + pure ordering/merging of queue candidates
federal/steps/house-votes-step.ts            per session: newest-first paging, shouldStopHouseVoteScan, members fetch, Clerk fallback

federal/fixtures/record-federal-fixtures.ts  dev-only script: real key, fixed clock, recordingFetch + trim (never run in tests)
```

Each mapper and pure helper has a sibling `*.test.ts`. Loaders and steps have `*.integration.test.ts` (§8).

## 3. Public interfaces

The TypeScript below targets the repo's strict settings: `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`
and `erasableSyntaxOnly`. Relative imports use `.js`. Everything is `readonly`, and exported functions have
explicit return types. Imports from `@just-us/shared` refer to the M1-03 surface (`HttpClient`, `HttpResult`,
`HttpSuccess`, `HttpResponseMeta`, `requireHttpSuccess`, `Secret`, `Clock`, `JustUsError`, `Result`, `Logger`,
`serializeError`). Imports from `@just-us/db` refer to the M1-02 branch (`*Insert` types, tables, `upsertBySourceKey`,
`replaceChildSet`, `SourceKeyFields`).

### 3.1 Vocabularies and constants

```ts
// federal/bill-types.ts
import type { Chamber } from '@just-us/db';

/** The eight bill types. `apiCode` is what Congress.gov JSON carries; `code` is bills.bill_type and the API path segment. */
export const BILL_TYPES = [
  { apiCode: 'HR',      code: 'hr',      display: 'H.R.',       chamber: 'house',  webPath: 'house-bill' },
  { apiCode: 'S',       code: 's',       display: 'S.',         chamber: 'senate', webPath: 'senate-bill' },
  { apiCode: 'HJRES',   code: 'hjres',   display: 'H.J.Res.',   chamber: 'house',  webPath: 'house-joint-resolution' },
  { apiCode: 'SJRES',   code: 'sjres',   display: 'S.J.Res.',   chamber: 'senate', webPath: 'senate-joint-resolution' },
  { apiCode: 'HCONRES', code: 'hconres', display: 'H.Con.Res.', chamber: 'house',  webPath: 'house-concurrent-resolution' },
  { apiCode: 'SCONRES', code: 'sconres', display: 'S.Con.Res.', chamber: 'senate', webPath: 'senate-concurrent-resolution' },
  { apiCode: 'HRES',    code: 'hres',    display: 'H.Res.',     chamber: 'house',  webPath: 'house-resolution' },
  { apiCode: 'SRES',    code: 'sres',    display: 'S.Res.',     chamber: 'senate', webPath: 'senate-resolution' },
] as const satisfies ReadonlyArray<{ apiCode: string; code: string; display: string; chamber: Chamber; webPath: string }>;
export type BillTypeEntry = (typeof BILL_TYPES)[number];
export type BillTypeCode = BillTypeEntry['code'];

export interface BillKey { readonly congress: number; readonly type: BillTypeCode; readonly number: number }

export function findBillTypeByApiCode(apiCode: string): BillTypeEntry | undefined;   // case-insensitive; 'HR' | 'hr'
/** Clerk `legis-num` ('H R 5103', 'H RES 1530', 'S J RES 7'): letters with spaces removed are an apiCode. */
export function parseClerkLegislationNumber(value: string, congress: number): BillKey | undefined; // 'QUORUM' → undefined
export function billSourceId(key: BillKey): string;          // '119-hr-1234'
export function billSlug(key: BillKey): string;              // 'hr-1234-119'
export function billDisplayIdentifier(key: BillKey): string; // 'H.R. 1234'
export function billWebUrl(key: BillKey): string;            // 'https://www.congress.gov/bill/119th-congress/house-bill/1234' (legislationUrl shape)
export function billApiPath(key: BillKey): string;           // 'bill/119/hr/1234'
```

```ts
// federal/federal-options.ts
export const FEDERAL_STEPS = ['members', 'bills', 'votes'] as const;
export type FederalStep = (typeof FEDERAL_STEPS)[number];
/** Full-run order: members first (ids for resolution); votes before bills so vote-linked bills hydrate in the same run. */
export const FEDERAL_STEP_ORDER: readonly FederalStep[] = ['members', 'votes', 'bills'];

export const FEDERAL_SOURCE = 'congress_gov' as const; // ingest_runs.source for every federal scope, Clerk fallback included
export function membersScope(congress: number): string { return `federal:members:${congress}`; }
export function billsScope(congress: number): string { return `federal:bills:${congress}`; }
/** House roll calls. M1-05 uses source 'senate_gov' and its own scope, so (source, scope) never collides. */
export function houseVotesScope(congress: number, session: CongressSession): string { return `federal:votes:${congress}-${session}`; }

export const HYDRATE_ALL = 'all' as const;
export const DEFAULT_HYDRATION_BUDGET = 250; // bills per run for a bare `--hydrate` (≈ 1,100 requests ≈ 13 min at 5,000/h)

export interface FederalIngestOptions {
  readonly congress: number;
  readonly explicitSince: Date | undefined;  // --since; undefined → default from the last successful watermark
  readonly only: FederalStep | undefined;    // undefined → FEDERAL_STEP_ORDER
  readonly hydrationBudget: number;          // 0 = none, Number.POSITIVE_INFINITY = all
  readonly dryRun: boolean;
}

/** zod over commander's raw option bag; every rule in §7 is enforced here, before any I/O. */
export function parseFederalOptions(raw: unknown, now: Date): Result<FederalIngestOptions, InvalidIngestArgumentError>;
```

```ts
// federal/mappers/vote-option.ts
import type { VoteOption } from '@just-us/db';
/** Exact source strings (House JSON and Clerk XML). Anything else, e.g. a Speaker-election candidate name, maps to 'other'; raw_option keeps it. */
export const VOTE_CAST_OPTIONS = {
  Yea: 'yes', Aye: 'yes', Nay: 'no', No: 'no', Present: 'present', 'Not Voting': 'not_voting',
} as const satisfies Readonly<Record<string, VoteOption>>;
export function toVoteOption(voteCast: string): VoteOption;
```

```ts
// federal/party.ts: schema.md says party is normalised text ('Republican' | 'Democratic' | 'Independent' | …)
export const PARTY_NAMES = {
  R: 'Republican', Republican: 'Republican',
  D: 'Democratic', Democrat: 'Democratic', Democratic: 'Democratic',
  I: 'Independent', ID: 'Independent', Independent: 'Independent',
  L: 'Libertarian', Libertarian: 'Libertarian',
} as const;
/** Known names and abbreviations → canonical; unknown non-empty values pass through trimmed (open vocabulary); blank → null. */
export function normalizePartyName(raw: string | null | undefined): string | null;
```

### 3.2 Calendar and Eastern time (pure)

```ts
// federal/calendar.ts
export type CongressSession = 1 | 2;
export const EARLIEST_HOUSE_VOTE_CONGRESS = 117; // house-vote coverage (ChangeLog Apr 2026)
export function congressForDate(instant: Date): number;        // Eastern calendar date; a congress begins Jan 3 of an odd year
export function congressStartDate(congress: number): string;   // 119 → '2025-01-03' (1789 + 2·(c − 1), Jan 3; matches the seed)
export function congressEndDate(congress: number): string;     // 119 → '2027-01-03': legislative_sessions.end_on, byte-equal to the
                                                               // M1-02 seed row (sessions are not under the terms convention;
                                                               // a different value would make seed and ingest overwrite each other)
export function congressSessionName(congress: number): string; // '119th Congress'
export function sessionYear(congress: number, session: CongressSession): number; // (119, 2) → 2026: Clerk URLs are per year
/** Past congress → [1, 2]; current congress → [1] before Jan 3 of its second year, else [1, 2]. */
export function sessionsToIngest(congress: number, now: Date): readonly CongressSession[];
/** Congress → districts.cycle whose maps it sits under; undefined when unseeded. 118–122 → '2022'. */
export function districtCycleForCongress(congress: number): string | undefined;
/** Inclusive last day of a congress: the day before the next one convenes. 119 → '2027-01-02'. */
export function congressLastDay(congress: number): string;
/**
 * terms convention (schema.md): start_on = first day in office, end_on = LAST day in office (inclusive), null = current;
 * "current on D" ⇔ start_on ≤ D and (end_on is null or D ≤ end_on). Congress.gov gives years only, so:
 *   start_on = `${startYear}-01-03`   (equals congressStartDate for a member seated when the congress convened; for a
 *                                      mid-congress special-election winner it is an approximation, see §6)
 *   end_on   = null when the member is current or endYear is absent, else `${endYear}-01-02` (the day before a
 *              congress convenes)
 */
export function termStartDate(startYear: number): string;
export function termEndDate(input: { readonly endYear: number | null | undefined; readonly isCurrentMember: boolean }): string | null;
/** The day before `date` ('2027-01-03' → '2027-01-02'): closing a term when its successor term starts on `date`. */
export function dayBefore(date: string): string;

// federal/eastern-time.ts: Intl with the Node ICU tz database, no dependency
export const US_EASTERN_TIME_ZONE = 'America/New_York';
export function easternCalendarDate(instant: Date): string;                  // 'YYYY-MM-DD'
/** Eastern wall time → UTC instant; DST-correct (offset looked up via Intl 'longOffset', re-checked once at the candidate). */
export function easternWallTimeToInstant(date: string, time: string): Date;  // ('2026-09-15', '17:27') → 2026-09-15T21:27:00Z
export function parseClerkActionDate(value: string): string;                  // '15-Sep-2026' → '2026-09-15'; SourceDataError otherwise
export function utcMidnight(date: string): Date;                              // list-level date-only update dates → instants
```

### 3.3 Congress.gov URLs, pagination, and client

```ts
// federal/congress-gov/congress-gov-urls.ts
export const CONGRESS_GOV_API_BASE_URL = 'https://api.congress.gov/v3/';
export const CONGRESS_GOV_PAGE_SIZE = 250; // documented maximum
export const UPDATE_DATE_DESCENDING = 'updateDate desc' as const; // URLSearchParams serialises the space as '+'
export const MEMBER_LEGISLATION_RELATIONS = ['sponsored', 'cosponsored'] as const;
export type MemberLegislationRelation = (typeof MEMBER_LEGISLATION_RELATIONS)[number];
export const BILL_SUBRESOURCES = ['cosponsors', 'actions', 'text', 'summaries'] as const;
export type BillSubresource = (typeof BILL_SUBRESOURCES)[number];

export interface PageRequest { readonly offset: number; readonly limit: number }
export interface UpdateWindow { readonly from: Date; readonly to: Date }

// Every builder: `new URL(path, base)`, parameters set in a fixed order, then `format=json` last.
// No builder ever writes an api key. Fixture file names hash url.href, so the order is part of the contract.
export function stateMembersUrl(congress: number, stateCode: string, page: PageRequest): URL;  // …/member/congress/119/IN?currentMember=true&offset&limit&format=json
export function memberUrl(bioguideId: string): URL;
export function memberLegislationUrl(bioguideId: string, relation: MemberLegislationRelation, page: PageRequest): URL;
export function updatedBillsUrl(congress: number, window: UpdateWindow, page: PageRequest): URL; // fromDateTime, toDateTime, sort, offset, limit, format
export function billUrl(key: BillKey): URL;
export function billSubresourceUrl(key: BillKey, subresource: BillSubresource, page: PageRequest): URL;
export function houseVotesUrl(congress: number, session: CongressSession, page: PageRequest): URL;
export function houseVoteMembersUrl(congress: number, session: CongressSession, rollCallNumber: number): URL;
export function formatApiDateTime(instant: Date): string; // 'YYYY-MM-DDTHH:MM:SSZ' (milliseconds dropped)
```

```ts
// federal/congress-gov/pagination.ts: we never follow pagination.next (unencoded space; research gap 9)
export const MAX_PAGES_PER_LIST = 200; // 50,000 items: a hard stop if a count keeps growing under us
/** Next offset, or null: stop on an empty or short page, or once offset + limit ≥ totalCount. */
export function nextPageOffset(input: {
  readonly offset: number; readonly limit: number; readonly itemsOnPage: number; readonly totalCount: number;
}): number | null;

export type RollCallOrder = 'descending' | 'ascending';
/** From offset 0's roll numbers. ≤ 1 item or first > last → descending; strictly increasing → ascending; else SourceDataError. */
export function detectRollCallOrder(rollCallNumbers: readonly number[]): RollCallOrder;
/** Offsets newest-first. descending: 0, L, 2L, …; ascending: floor((total − 1) / L)·L down to 0 (page 0 is reused, not refetched). */
export function planNewestFirstOffsets(input: {
  readonly order: RollCallOrder; readonly totalCount: number; readonly limit: number;
}): readonly number[];
```

```ts
// federal/congress-gov/congress-gov-client.ts
import type { HttpClient, HttpResponseMeta, HttpResult, HttpSuccess, Secret } from '@just-us/shared';

export interface CongressGovClientOptions {
  readonly http: HttpClient;                    // the process's single client (M1-03 §4 rule 1)
  readonly apiKey: Secret<'CONGRESS_API_KEY'>;  // sent as `X-Api-Key`, never in a URL
  readonly pageSize?: number;                   // default CONGRESS_GOV_PAGE_SIZE; tests use 2 to exercise paging
}

export interface PagedList<T> { readonly items: readonly T[]; readonly pages: number; readonly lastMeta: HttpResponseMeta }

export interface CongressGovClient {
  // Lists fetch every page with requireHttpSuccess: a list we cannot read throws, and the caller decides the blast radius.
  readonly listStateMembers: (congress: number, stateCode: string) => Promise<PagedList<MemberListItem>>;
  readonly listMemberLegislation: (bioguideId: string, relation: MemberLegislationRelation) => Promise<PagedList<MemberLegislationItem>>;
  readonly listUpdatedBills: (congress: number, window: UpdateWindow) => Promise<PagedList<BillListItem>>;
  readonly listBillCosponsors: (key: BillKey) => Promise<PagedList<BillCosponsor>>; // total = countIncludingWithdrawnCosponsors ?? count
  readonly listBillActions: (key: BillKey) => Promise<PagedList<BillActionItem>>;
  readonly listBillTextVersions: (key: BillKey) => Promise<PagedList<BillTextVersion>>;
  readonly listBillSummaries: (key: BillKey) => Promise<PagedList<BillSummaryItem>>;
  // Single resources: a miss throws HttpMissError via requireHttpSuccess (a 404 bill is an item failure).
  readonly getMember: (bioguideId: string) => Promise<HttpSuccess<MemberDetail>>;
  readonly getBill: (key: BillKey) => Promise<HttpSuccess<BillDetail>>;
  /** One page; the votes step plans offsets itself (newest-first). */
  readonly getHouseVotePage: (congress: number, session: CongressSession, offset: number) => Promise<HttpSuccess<HouseVoteListPage>>;
  /** Returned, not thrown, so the votes step can fall back to the Clerk on a miss (and on thrown transport errors). */
  readonly getHouseVoteMembers: (congress: number, session: CongressSession, rollCallNumber: number) => Promise<HttpResult<HouseVoteMemberVotes>>;
}
export function createCongressGovClient(options: CongressGovClientOptions): CongressGovClient;
```

```ts
// federal/house-clerk/house-clerk-client.ts
export const HOUSE_CLERK_ROLL_CALL_ARRAY_PATHS = [
  'rollcall-vote.vote-data.recorded-vote',
  'rollcall-vote.vote-metadata.vote-totals.totals-by-party',
] as const;
export function clerkRollCallUrl(year: number, rollCallNumber: number): URL; // https://clerk.house.gov/evs/2026/roll007.xml (3-digit pad)
export interface HouseClerkClient {
  /** 404 → Err({ kind: 'not-found' }): used as the end of a probe. */
  readonly getRollCall: (url: URL) => Promise<HttpResult<ClerkRollCall>>;
}
export function createHouseClerkClient(http: HttpClient): HouseClerkClient;
```

### 3.4 DTO schemas (zod 4; shapes from research; the implementer re-derives them from the recorded fixtures)

Rules. Objects are `.loose()` so unknown fields survive into `raw`. **List-item schemas are lenient**: one
unexpected item must not fail a whole page, so kinds are classified by the mapper. **Single-resource schemas are
strict** on every field we map, so a mismatch fails one item. Optional containers are `.nullish()`, because the
research shows them vanishing when empty.

```ts
// federal/congress-gov/schemas/members.ts
export const BIOGUIDE_ID_PATTERN = /^[A-Z]\d{6}$/;
const bioguideId = z.string().regex(BIOGUIDE_ID_PATTERN);

export const memberListPageSchema = z.object({
  members: z.array(z.object({
    bioguideId, name: z.string(), partyName: z.string().nullish(), state: z.string(),
    district: z.number().int().nullish(),                       // absent for senators
    updateDate: z.iso.datetime(),
  }).loose()),
  pagination: z.object({ count: z.number().int().nonnegative() }).loose(),
}).loose();

export const memberDetailSchema = z.object({
  member: z.object({
    bioguideId,
    currentMember: z.boolean(),
    directOrderName: z.string().min(1),                           // 'Jim Banks'
    firstName: z.string().nullish(),
    lastName: z.string().nullish(),
    officialWebsiteUrl: z.url().nullish(),                        // live name; the markdown's officialUrl is stale
    depiction: z.object({ imageUrl: z.url(), attribution: z.string().nullish() }).loose().nullish(),
    partyHistory: z.array(z.object({
      partyName: z.string(), partyAbbreviation: z.string().nullish(),
      startYear: z.number().int(), endYear: z.number().int().nullish(),
    }).loose()).default([]),
    terms: z.array(z.object({
      chamber: z.enum(['House of Representatives', 'Senate']),
      congress: z.number().int(), stateCode: z.string().length(2),
      district: z.number().int().nullish(),                       // House only; 0 = at-large
      startYear: z.number().int(), endYear: z.number().int().nullish(), memberType: z.string(),
    }).loose()),
    updateDate: z.iso.datetime(),
  }).loose(),
}).loose();

// federal/congress-gov/schemas/member-legislation.ts: lenient, amendments share these lists
export const memberLegislationItemSchema = z.object({
  congress: z.number().int(),
  type: z.string().nullish(), number: z.string().nullish(), amendmentNumber: z.string().nullish(),
  title: z.string().nullish(),                                    // live name; the markdown's latestTitle is stale
  introducedDate: z.iso.date().nullish(),
  latestAction: z.object({ actionDate: z.iso.date().nullish(), text: z.string().nullish() }).loose().nullish(),
  policyArea: z.object({ name: z.string().nullable() }).loose().nullish(),
  url: z.string().nullish(),
}).loose();
export const sponsoredLegislationPageSchema = z.object({
  sponsoredLegislation: z.array(memberLegislationItemSchema),
  pagination: z.object({ count: z.number().int().nonnegative() }).loose(),
}).loose();
export const cosponsoredLegislationPageSchema = /* same with key cosponsoredLegislation */;

// federal/congress-gov/schemas/bills.ts
const countContainer = z.object({
  count: z.number().int().nonnegative(),
  countIncludingWithdrawnCosponsors: z.number().int().nonnegative().nullish(),
}).loose();
const billPerson = z.object({ bioguideId, fullName: z.string(), state: z.string().length(2), party: z.string().nullish() }).loose();

export const billListPageSchema = z.object({
  bills: z.array(z.object({
    congress: z.number().int(), type: z.string(), number: z.string(),
    updateDate: z.iso.date(), updateDateIncludingText: z.iso.date(), // date-only at list level (verified)
  }).loose()),
  pagination: z.object({ count: z.number().int().nonnegative() }).loose(),
}).loose();

export const billDetailSchema = z.object({
  bill: z.object({
    congress: z.number().int(), type: z.string(), number: z.string(),
    title: z.string().min(1),
    introducedDate: z.iso.date(),
    policyArea: z.object({ name: z.string().nullable() }).loose().nullish(),
    latestAction: z.object({ actionDate: z.iso.date(), text: z.string() }).loose().nullish(),
    legislationUrl: z.url().nullish(),
    sponsors: z.array(billPerson).default([]),
    cosponsors: countContainer.nullish(),                          // omitted entirely when there are none
    actions: countContainer.nullish(), textVersions: countContainer.nullish(), summaries: countContainer.nullish(),
    updateDate: z.iso.datetime(), updateDateIncludingText: z.iso.datetime(),
  }).loose(),
}).loose();

export const billCosponsorSchema = billPerson.extend({
  sponsorshipDate: z.iso.date(),
  sponsorshipWithdrawnDate: z.iso.date().nullish(),
  isOriginalCosponsor: z.boolean(),
});
export const billActionItemSchema = z.object({
  actionDate: z.iso.date(),
  actionTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).nullish(),
  text: z.string().min(1),
  type: z.string().nullish(),
  actionCode: z.string().nullish(),
  sourceSystem: z.object({ code: z.union([z.number(), z.string()]).nullish(), name: z.string().nullish() }).loose().nullish(),
}).loose();
export const billTextVersionSchema = z.object({
  type: z.string().min(1),                                         // 'Introduced in House'
  date: z.iso.datetime({ offset: true }).nullable(),               // null seen on 'Enrolled Bill'
  formats: z.array(z.object({ type: z.string(), url: z.url() }).loose()),
}).loose();
export const billSummaryItemSchema = z.object({
  versionCode: z.string(), actionDate: z.iso.date(), actionDesc: z.string(),
  updateDate: z.iso.datetime(), text: z.string().min(1),           // CRS HTML ("may not be valid")
}).loose();
// plus page schemas: { cosponsors | actions | textVersions | summaries: [...], pagination: { count, countIncludingWithdrawnCosponsors? } }

// federal/congress-gov/schemas/house-votes.ts
/** Accepts the markdown's bioguideId and normalises it to the live bioguideID. */
const houseVoteMemberResult = z.preprocess(copyBioguideIdToBioguideID, z.object({
  bioguideID: bioguideId, firstName: z.string().nullish(), lastName: z.string(),
  voteCast: z.string().min(1), voteParty: z.string().nullish(), voteState: z.string().length(2),
}).loose());
const houseVoteCommon = {
  congress: z.number().int(), sessionNumber: z.number().int(), rollCallNumber: z.number().int().positive(),
  startDate: z.iso.datetime({ offset: true }), updateDate: z.iso.datetime({ offset: true }), // Eastern offsets
  result: z.string().nullish(), voteType: z.string().nullish(),
  legislationType: z.string().nullish(), legislationNumber: z.string().nullish(), legislationUrl: z.string().nullish(),
  amendmentType: z.string().nullish(), amendmentNumber: z.string().nullish(),
  sourceDataURL: z.url().nullish(),
};
export const houseVoteListPageSchema = z.object({
  houseRollCallVotes: z.array(z.object(houseVoteCommon).loose()),   // container key per docs: confirm on the fixture
  pagination: z.object({ count: z.number().int().nonnegative() }).loose(),
}).loose();
export const houseVoteMemberVotesSchema = z.object({
  houseRollCallVoteMemberVotes: z.object({
    ...houseVoteCommon,
    voteQuestion: z.string().min(1),
    results: z.array(houseVoteMemberResult).min(1),                // every member, unpaged (432 on 119-2-100)
  }).loose(),
}).loose();

export type MemberListItem = z.output<typeof memberListPageSchema>['members'][number];
export type MemberDetail = z.output<typeof memberDetailSchema>['member'];
// … one exported z.output type per DTO: MemberLegislationItem, BillListItem, BillDetail, BillCosponsor,
// BillActionItem, BillTextVersion, BillSummaryItem, HouseVoteListPage, HouseVoteListItem, HouseVoteMemberVotes.
```

```ts
// federal/house-clerk/roll-call-schema.ts: fast-xml-parser output (all strings; '@_' attributes; '#text' text nodes)
const digits = z.string().regex(/^\d+$/).transform(Number);
export const clerkRollCallSchema = z.object({
  'rollcall-vote': z.object({
    'vote-metadata': z.object({
      congress: digits, session: z.string(),                        // '2nd'
      'rollcall-num': digits, 'legis-num': z.string().optional(),   // 'H RES 1530' | 'QUORUM'
      'vote-question': z.unknown(),                                  // flattened with xmlTextContent
      'vote-type': z.string(), 'vote-result': z.string().optional(),
      'action-date': z.string(),                                     // '15-Sep-2026'
      'action-time': z.object({ '#text': z.string(), '@_time-etz': z.string() }).loose().optional(),
      'vote-desc': z.unknown().optional(),
      'amendment-num': z.string().optional(),
      'vote-totals': z.object({
        'totals-by-vote': z.object({ 'yea-total': digits, 'nay-total': digits, 'present-total': digits, 'not-voting-total': digits }).loose().optional(),
      }).loose().optional(),
    }).loose(),
    'vote-data': z.object({
      'recorded-vote': z.array(z.object({
        legislator: z.object({ '#text': z.string(), '@_name-id': z.string(), '@_state': z.string(), '@_party': z.string().optional() }).loose(),
        vote: z.string(),                                            // Yea | Aye | Nay | No | Present | Not Voting | candidate
      }).loose()),
    }).loose(),
  }).loose(),
});
export type ClerkRollCall = z.output<typeof clerkRollCallSchema>['rollcall-vote'];
```

### 3.5 Mappers (pure) and the shapes they produce

Mappers take DTOs plus a context of plain values (session id, legislator ids by bioguide). They return
`@just-us/db` insert shapes **without surrogate ids, parent ids, or columns owned by later stages**. The loader
attaches parent ids and carries owned columns forward (§6). Unknown kinds are *classified*, and an unresolved
person is a *count*. Neither is an exception. A payload that passed zod but breaks an invariant we rely on (a
House term with district 0, a text URL naming another bill) throws `SourceDataError`, which fails that item only.

```ts
// federal/mappers/records.ts
import type { BillActionInsert, BillInsert, BillVersionInsert, LegislatorInsert, SourceKeyFields, SponsorshipInsert,
  TermInsert, VoteInsert, VotePositionInsert } from '@just-us/db';

export type LegislatorRow = Omit<LegislatorInsert, 'id' | 'slug' | 'createdAt' | 'updatedAt'> & SourceKeyFields; // slug: loader (sticky)
export type BillRow = Omit<BillInsert, 'id' | 'createdAt' | 'updatedAt' | 'significance' | 'significanceSource'> & SourceKeyFields;
export type VoteRow = Omit<VoteInsert, 'id' | 'billId' | 'createdAt' | 'updatedAt' | 'significance' | 'significanceSource'> & SourceKeyFields;
export type SponsorshipDraft = Omit<SponsorshipInsert, 'id' | 'billId'>;
export type BillActionDraft = Omit<BillActionInsert, 'id' | 'billId'>;
/** text_content / text_sha256 / text_fetched_at belong to M3's text fetcher and are carried forward by the loader. */
export type BillVersionDraft = Omit<BillVersionInsert, 'id' | 'billId' | 'createdAt' | 'updatedAt' | 'textContent' | 'textSha256' | 'textFetchedAt'>;
export type VotePositionDraft = Omit<VotePositionInsert, 'id' | 'voteId'>;
export interface TermDraft extends Omit<TermInsert, 'id' | 'legislatorId' | 'districtId' | 'createdAt' | 'updatedAt'> {
  readonly districtCode: string; // 'IN-CD-04' | 'IN-US-SEN', resolved to districts.id by the loader
}
export interface TrackedMember { readonly legislatorId: string; readonly bioguideId: string; readonly displayName: string }
```

```ts
// federal/mappers/member-mapper.ts
export interface MappedMember {
  readonly bioguideId: string;
  readonly legislator: LegislatorRow;   // level federal, source congress_gov, source_id = bioguide, display_name = directOrderName,
                                        // given/family names, party = normalizePartyName(current partyHistory entry), image_url =
                                        // depiction.imageUrl, website_url = officialWebsiteUrl, email null, is_active = currentMember,
                                        // source_url = https://api.congress.gov/v3/member/{id}, source_updated_at = updateDate, raw = member
  readonly slugCandidate: string;       // slugifyPersonName(directOrderName): 'jim-banks', 'andre-carson'
  readonly identifiers: readonly { readonly scheme: 'bioguide'; readonly value: string }[];
  readonly terms: readonly TermDraft[]; // ONE ROW PER CONGRESS: only the target congress's Indiana entry(ies) of
                                        // detail.terms[]; chamber, party in that term, start_on = termStartDate(startYear),
                                        // end_on = termEndDate({ endYear, isCurrentMember }) (null for listed members),
                                        // source_ref 'congress:119'; districtCode 'IN-CD-nn' | 'IN-US-SEN'
}
export function mapMember(detail: MemberDetail, context: { readonly congress: number; readonly stateCode: string }): MappedMember;

// federal/slug.ts
export function slugifyPersonName(name: string): string; // NFKD, strip combining marks, lower-case, [^a-z0-9]+ → '-', trim
/** URLs are permanent: an existing slug for this identity wins; else the candidate if free; else `${candidate}-${bioguide lower-cased}`. */
export function resolveLegislatorSlug(input: {
  readonly candidate: string; readonly bioguideId: string;
  readonly existingSlug: string | undefined; readonly takenByOthers: ReadonlySet<string>;
}): string;
```

```ts
// federal/mappers/member-legislation-mapper.ts
export type ListingClassification =
  | { readonly kind: 'bill'; readonly key: BillKey }
  | { readonly kind: 'other-congress' }                          // filtered silently: lists span whole careers
  | { readonly kind: 'amendment' }                               // amendmentNumber, /AMDT$/ type, or /amendment/ url → skipped + counted
  | { readonly kind: 'unknown'; readonly detail: string };       // anything else → skipped + counted + logged
export function classifyListing(item: MemberLegislationItem, congress: number): ListingClassification;

export interface MemberLegislationList {
  readonly member: TrackedMember; readonly relation: MemberLegislationRelation; readonly items: readonly MemberLegislationItem[];
}
export interface DiscoveredPair { readonly member: TrackedMember; readonly role: 'sponsor' | 'cosponsor' }
export interface DiscoveredBill {
  readonly key: BillKey;
  readonly listing: MemberLegislationItem; // the sponsored-list item if any, else the first cosponsored item by bioguide order
  readonly pairs: readonly DiscoveredPair[];
}
export interface DiscoveryResult {
  readonly bills: readonly DiscoveredBill[];                      // sorted by billSourceId: deterministic
  readonly skipped: readonly { readonly bioguideId: string; readonly reason: SkipReason; readonly detail: string }[];
}
/** Pure grouping over all 2 × N lists: a bill cosponsored by two Indiana members yields one DiscoveredBill with two pairs. */
export function groupDiscoveredBills(lists: readonly MemberLegislationList[], congress: number): DiscoveryResult;

export interface PartialBillRecord { readonly bill: BillRow; readonly sponsorships: readonly SponsorshipDraft[] }
/**
 * bill: level federal, source congress_gov, source_id '119-hr-1234', chamber/bill_type/number/identifier/slug from BillKey,
 * title = listing.title (display identifier if blank), policy_area, introduced_on, latest_action_on/_text from the listing,
 * subjects [], official_title/status null, detail_fetched_at null, source_url = billWebUrl, source_updated_at null
 * (member lists carry no update date), raw = the listing item.
 * sponsorships (Indiana only, by construction): sponsor → role 'sponsor', is_primary true, sponsored_on = introducedDate;
 * cosponsor → role 'cosponsor', is_primary false, sponsored_on/withdrawn_on/is_original_cosponsor null (not in the lists;
 * filled at hydration, see open question 1); sponsor_name = the member's display_name; legislator_id set.
 */
export function mapPartialBill(discovered: DiscoveredBill, context: { readonly sessionId: string }): PartialBillRecord;
/** A bill referenced only by a vote: title = billDisplayIdentifier(key) ('H.R. 5103') until hydration; raw null. */
export function mapVoteLinkedPartialBill(key: BillKey, context: { readonly sessionId: string }): BillRow;

/** 'sponsor:B001299' | 'cosponsor:B001307'; a bioguide listed twice (withdrawn, then re-added) gets ':YYYY-MM-DD' on every occurrence. */
export function sponsorshipSourceKeys(entries: readonly { readonly role: 'sponsor' | 'cosponsor'; readonly bioguideId: string; readonly date: string | null }[]): readonly string[];
```

```ts
// federal/mappers/bill-detail-mapper.ts
export interface HydrationBundle {
  readonly key: BillKey;                         // what was requested; the detail must agree
  readonly detail: HttpSuccess<BillDetail>;      // meta.fetchedAt → detail_fetched_at (injected clock)
  readonly cosponsors: readonly BillCosponsor[]; // [] (not fetched) when the detail has no cosponsors container
  readonly actions: readonly BillActionItem[];
  readonly textVersions: readonly BillTextVersion[];
  readonly summaries: readonly BillSummaryItem[];
}
export interface HydratedBillRecord {
  readonly bill: BillRow;                          // title, policy_area, introduced_on, latest_action_*, source_url = legislationUrl,
                                                   // detail_fetched_at, source_updated_at = updateDateIncludingText, raw = detail.bill
  readonly sponsorships: readonly SponsorshipDraft[]; // Indiana only: sponsors[] and cosponsors with state 'IN'; cosponsors carry
                                                   // sponsorshipDate, sponsorshipWithdrawnDate, isOriginalCosponsor; sponsor_name = fullName
  readonly actions: readonly BillActionDraft[];
  readonly versions: readonly BillVersionDraft[];
  readonly crsSummaries: readonly CrsSummaryDraft[];
  readonly deferredSummaryCount: number;           // CRS summaries with no version to attach to yet (bill has no text versions)
  readonly unresolvedCount: number;                // Indiana sponsorships whose bioguide is not a legislator yet
}
export function mapHydratedBill(bundle: HydrationBundle, context: {
  readonly sessionId: string; readonly legislatorIds: ReadonlyMap<string, string>; readonly stateCode: string;
}): HydratedBillRecord; // SourceDataError when detail congress/type/number disagree with the requested key

/** actions: sequence = 1-based source order (schema: "source order within the bill"); acted_on = actionDate;
 *  acted_at = easternWallTimeToInstant(actionDate, actionTime) when a time is present; chamber from sourceSystem.code;
 *  classification = [kebab-case(type)] ('Floor' → 'floor', 'BecameLaw' → 'became-law'); description = text; raw = item. */
export const ACTION_SOURCE_SYSTEM_CHAMBERS = { '0': 'senate', '1': 'house', '2': 'house', '9': null } as const; // 9 = Library of Congress
/** First 16 hex of sha256(JSON [actionDate, actionTime, sourceSystem.code, actionCode, text]); repeats get '#2', '#3' in source order. */
export function actionSourceKeys(actions: readonly BillActionItem[]): readonly string[];
```

```ts
// federal/govinfo.ts: M1-04 derives URLs only; M3 fetches them with the same key in the X-Api-Key header
export const GOVINFO_PACKAGES_BASE_URL = 'https://api.govinfo.gov/packages/';
export interface GpoPackage { readonly packageId: string; readonly collection: 'BILLS' | string; readonly versionCode: string | null }
/** From a /text format URL's file name, dropping '_uslm' and the extension: BILLS-119hr1enr.htm → { BILLS-119hr1enr, BILLS, 'enr' };
 *  PLAW-119publ21.htm → { PLAW-119publ21, PLAW, null }. BILLS ids must name the bill being mapped (else SourceDataError). */
export function parseGpoPackage(textFormatUrl: string, expected: BillKey): GpoPackage | undefined;
export function govInfoTextUrl(packageId: string): string; // 'https://api.govinfo.gov/packages/BILLS-119hr1ih/htm': GPO text in <pre>
export function mediaTypeForTextUrl(url: string): string;  // .htm → text/html, .pdf → application/pdf, _uslm.xml → application/uslm+xml,
                                                           // .xml → application/xml, else application/octet-stream
/** versions: sequence = 1-based source order; source_key = BILLS version code ('ih', 'enr'), else the package id, else
 *  `type:${slug(type)}` when a version has no formats yet; name = type; published_on = easternCalendarDate(date) | null;
 *  links = every format [{ media_type, url }] (congress.gov URLs, the fallback); text_url = govInfoTextUrl(packageId) | null. */
export function versionSourceKey(version: BillTextVersion, expected: BillKey): string;
```

```ts
// federal/mappers/crs-summary-mapper.ts
export interface CrsSummaryStructured {
  readonly source: 'crs'; readonly versionCode: string; readonly actionDate: string; readonly actionDesc: string; readonly updateDate: string;
}
export interface CrsSummaryDraft {
  readonly versionSourceKey: string;   // which bill_versions row it attaches to
  readonly headline: string;           // actionDesc, e.g. 'Introduced in House'
  readonly bodyMarkdown: string;       // crsHtmlToMarkdown(text)
  readonly structured: CrsSummaryStructured;
  readonly inputSha256: string;        // sha256(text): identity of a CRS row within its version
  readonly generatedAt: Date;          // CRS updateDate
  readonly rank: string;               // `${actionDate}|${updateDate}`: the highest rank per version is the current CRS row
}
/** Nearest published_on to the summary's actionDate (ties → later sequence), which tolerates GPO publication lag in both
 *  directions; undated versions are used only when no version has a date (then the last by sequence); none → undefined (deferred). */
export function attachSummaryToVersion(summary: BillSummaryItem, versions: readonly BillVersionDraft[]): string | undefined;
/** Whitelist p, br, strong/b, em/i, ul/ol/li → Markdown; named and numeric entities decoded; every other tag dropped (its
 *  text kept); unclosed tags tolerated ("HTML may not be valid"). Never emits raw HTML, so M2 can render it safely. */
export function crsHtmlToMarkdown(html: string): string;
```

```ts
// federal/mappers/house-vote-mapper.ts and clerk-roll-call-mapper.ts
export interface MappedVote {
  readonly vote: VoteRow;
  /** Legislation of a bill type → the loader links the bill, or inserts `partialBill` (mapVoteLinkedPartialBill) when absent. */
  readonly billReference: { readonly key: BillKey; readonly partialBill: BillRow } | null;
  readonly positions: readonly VotePositionDraft[]; // Indiana only (voteState / @_state = 'IN'): voter_key = bioguide,
                                                    // voter_name, option = toVoteOption, raw_option, party = normalizePartyName
  readonly unresolvedCount: number;
  readonly via: 'congress-gov' | 'house-clerk';
}
export interface VoteMappingContext {
  readonly sessionId: string; readonly legislatorIds: ReadonlyMap<string, string>; readonly stateCode: string;
}
export const PASSING_RESULTS = ['Passed', 'Agreed to'] as const;
export const FAILING_RESULTS = ['Failed', 'Not Agreed to'] as const;
/** '2/3 Yea-And-Nay' → '2/3'; '3/5 …' → '3/5'; 'Quorum' → null; any other non-empty type → '1/2'. Case-insensitive (Clerk is upper case). */
export function majorityRequirementFromVoteType(voteType: string | null | undefined): string | null;
export function houseVoteSourceId(congress: number, session: CongressSession, rollCallNumber: number): string; // '119-2-123'

/**
 * vote: level federal, chamber house, source congress_gov (for BOTH transports: one row per roll call), source_id '119-2-123',
 * roll_call_number, congress_session, voted_on = easternCalendarDate(startDate), voted_at = startDate, question = voteQuestion,
 * result = result ?? '' (never invented), passed from PASSING/FAILING_RESULTS else null, majority_requirement, the four counts
 * tallied over ALL results by toVoteOption (not just Indiana), document_type = BILL_TYPES display ('H.R.'), document_number,
 * documents [{ type, number, title: null }] (+ the amendment when amendmentNumber), amendment_number, description null,
 * motion_kind null, source_url = sourceDataURL (public Clerk XML), source_updated_at = updateDate,
 * content_sha256 = meta.bodySha256, raw = { via, vote fields, results filtered to Indiana }.
 */
export function mapHouseVote(memberVotes: HttpSuccess<HouseVoteMemberVotes>, listItem: HouseVoteListItem | undefined,
  context: VoteMappingContext): MappedVote;
/** Same row from Clerk XML: voted_at from action-date + @_time-etz (Eastern), counts from totals-by-vote (else tallied),
 *  description = vote-desc, legis-num → BillKey, source_updated_at null (the next house-vote pass sees a change and upgrades it). */
export function mapClerkRollCall(rollCall: HttpSuccess<ClerkRollCall>, context: VoteMappingContext & {
  readonly congressSession: CongressSession; readonly sourceUrl: string;
}): MappedVote;
```

### 3.6 Store: reader, writer, run bookkeeping

```ts
// federal/store/federal-reader.ts: bulk reads, one query each, so the per-item loop never does N+1 selects
export interface StoredBill {
  readonly id: string; readonly sourceId: string; readonly detailFetchedAt: Date | null;
  readonly sourceUpdatedAt: Date | null;   // hydrated: the detail's updateDateIncludingText at the last hydration
  readonly significance: number | null; readonly significanceSource: string | null; // carried forward on rewrite
  readonly partial: { readonly row: Readonly<Record<string, unknown>>; readonly sponsorships: readonly Readonly<Record<string, unknown>>[] } | null;
}
export interface StoredVote {
  readonly id: string; readonly sourceId: string; readonly sourceUpdatedAt: Date | null;
  readonly significance: number | null; readonly significanceSource: string | null;
}
export interface HydrationCandidate { readonly key: BillKey; readonly tier: HydrationTier }
export interface FederalReader {
  readonly findCongressSessionId: (congress: number) => Promise<string | null>;
  readonly trackedMembers: (congress: number) => Promise<readonly TrackedMember[]>;      // legislators with a 'congress:N' term, active or not
  readonly legislatorIdsByBioguide: () => Promise<ReadonlyMap<string, string>>;           // source congress_gov: source_id → id
  readonly storedBills: (sessionId: string) => Promise<ReadonlyMap<string, StoredBill>>;  // by source_id; `partial` only while detail_fetched_at is null
  readonly hydratedIndianaPairs: (sessionId: string) => Promise<ReadonlySet<string>>;     // `${billSourceId}|${role}|${bioguideId}`
  readonly hydrationCandidates: (input: { readonly sessionId: string; readonly now: Date; readonly limit: number }) => Promise<readonly HydrationCandidate[]>;
  readonly storedHouseVotes: (sessionId: string, session: CongressSession) => Promise<ReadonlyMap<string, StoredVote>>;
  readonly maxStoredRollCall: (sessionId: string, session: CongressSession) => Promise<number | null>;
}

// federal/store/federal-writer.ts
export type RootWriteOutcome = 'inserted' | 'updated' | 'unchanged';
export interface FederalWriter {
  readonly ensureCongressSession: (congress: number) => Promise<string>;  // upsertByNaturalKey (R1) on (level, identifier); returns id
  /** Slug resolved inside the member's transaction (existing slug for the identity, else candidate, else suffixed). */
  readonly loadMember: (member: MappedMember) => Promise<{ readonly outcome: RootWriteOutcome; readonly legislatorId: string }>;
  /** Federal legislators not in the current list: is_active false; every open term closed at
   *  min(dayBefore(detectedOn), congressLastDay(term's congress)). Returns how many were deactivated. */
  readonly deactivateMissingMembers: (input: { readonly presentBioguideIds: ReadonlySet<string>; readonly detectedOn: string }) => Promise<number>;
  readonly loadPartialBill: (record: PartialBillRecord, stored: StoredBill | undefined) => Promise<RootWriteOutcome>;
  readonly loadHydratedBill: (record: HydratedBillRecord, stored: StoredBill) => Promise<RootWriteOutcome>;
  /** §4.4 short-circuit: the source has not changed since our last hydration; record only that we looked. */
  readonly touchBillDetailFetchedAt: (billId: string, fetchedAt: Date) => Promise<void>;
  readonly loadVote: (vote: MappedVote, stored: StoredVote | undefined) => Promise<{ readonly outcome: RootWriteOutcome; readonly createdBill: boolean }>;
}
export function createDatabaseFederalWriter(db: Database): FederalWriter;
// federal/store/dry-run-writer.ts
/** Writes nothing; answers from stored state (inserted if absent, updated/unchanged by the same pure diff). */
export function createDryRunFederalWriter(db: Database): FederalWriter;

// federal/store/row-diff.ts (pure; listed with the loaders)
/** Compares only the keys present in `incoming`: Date by epoch ms, undefined ≡ null, everything else util.isDeepStrictEqual. */
export function isStoredRowEqual(stored: Readonly<Record<string, unknown>>, incoming: Readonly<Record<string, unknown>>): boolean;
export function isStoredChildSetEqual(stored: readonly Readonly<Record<string, unknown>>[], incoming: readonly Readonly<Record<string, unknown>>[], key: string): boolean;

// runs/ingest-run-store.ts
export interface IngestRunStore {
  readonly lastSuccessfulWatermark: (source: SourceSystem, scope: string) => Promise<Date | null>;
  readonly start: (input: { readonly source: SourceSystem; readonly scope: string; readonly since: Date | undefined }) => Promise<string>;
  readonly finish: (runId: string, result: {
    readonly status: 'succeeded' | 'failed'; readonly counts: FederalRunCounts; readonly watermark: Date | null; readonly error: string | null;
  }) => Promise<void>;
  /** 'running' rows left by a killed process (we hold the lock, so nobody else is running) → failed, error 'abandoned'. */
  readonly abandonStaleRuns: (source: SourceSystem, scopePrefix: string) => Promise<number>;
}
export function createIngestRunStore(db: Database, clock: Clock): IngestRunStore;
export function createDryRunIngestRunStore(db: Database): IngestRunStore; // reads watermarks, writes nothing

// runs/ingest-lock.ts
export const FEDERAL_INGEST_ADVISORY_LOCK_KEY = 0x4a55_0104; // distinct from the migration and test-database lock keys
/** pg_try_advisory_lock on a dedicated pooled connection for the whole command; IngestAlreadyRunningError when held. */
export function withAdvisoryLock<T>(pool: DatabaseHandle['pool'], key: number, run: () => Promise<T>): Promise<T>;
```

### 3.7 Watermarks, item results, counts, queue (pure)

```ts
// runs/watermark.ts
export const WATERMARK_OVERLAP_MS = 86_400_000; // one day (CLAUDE.md ingestion rule)
/** explicit → explicit; else lastSuccessfulWatermark − 1 day; else undefined (initial run). */
export function resolveSince(input: { readonly explicitSince: Date | undefined; readonly lastSuccessfulWatermark: Date | null }): Date | undefined;
/** base = max(previous, …seen); with holds → min(base ?? +∞, …holds). A hold is a failed item's update instant, so the next
 *  default window (hold − 1 day) re-covers it. */
export function foldWatermark(input: { readonly previous: Date | null; readonly seen: readonly Date[]; readonly holds: readonly Date[] }): Date | null;

// runs/item-results.ts
export const ITEM_TAGS = ['hydrated', 'refreshed', 'fallback', 'bill-created'] as const;
export type ItemTag = (typeof ITEM_TAGS)[number];
export const SKIP_REASONS = ['amendment', 'unknown-legislation'] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];
export type ItemResult =
  | { readonly kind: 'loaded'; readonly key: string; readonly outcome: RootWriteOutcome; readonly tags: readonly ItemTag[];
      readonly unresolved: number; readonly deferredSummaries: number; readonly seenUpdate: Date | null }
  | { readonly kind: 'skipped'; readonly key: string; readonly reason: SkipReason }
  | { readonly kind: 'failed'; readonly key: string; readonly error: SerializedError; readonly transport: boolean;
      readonly holdWatermarkAt: Date | null };

/** Stored in ingest_runs.counts; structurally assignable to @just-us/db IngestRunCounts (the extra keys are ours). */
export interface FederalRunCounts extends IngestRunCounts {
  readonly fetched: number; readonly inserted: number; readonly updated: number; readonly unchanged: number;
  readonly skipped: number; readonly failed: number;
  readonly unresolved: number; readonly hydrated: number; readonly refreshed: number; readonly fallback: number;
  readonly billsCreated: number; readonly deactivated: number; readonly summariesDeferred: number;
}
export function tallyCounts(results: readonly ItemResult[], extra: { readonly fetched: number; readonly deactivated?: number }): FederalRunCounts;
export const CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT = 5;
/** Length of the run of `transport: true` failures at the end of `results` (a success resets it). */
export function trailingTransportFailures(results: readonly ItemResult[]): number;

// federal/steps/hydration-queue.ts
export const HYDRATION_TIERS = ['feed-updated', 'vote-linked', 'sponsored', 'cosponsored', 'text-missing'] as const;
export type HydrationTier = (typeof HYDRATION_TIERS)[number];
export const TEXT_MISSING_RECHECK_AFTER_MS = 3 * 86_400_000; // re-hydrate a text-less hydrated bill at most every 3 days…
export const TEXT_MISSING_LOOKBACK_DAYS = 60;                // …while it was introduced within the last 60 days
export const DATE_ONLY_DAY_END_MS = 29 * 3_600_000;          // a list-level date's day has ended everywhere in the US Eastern zone
export const EDGE_CACHE_SLACK_MS = 30 * 60_000;              // Congress.gov cache-control max-age=1800
/** Due unless our detail was fetched after the listed update day ended (+ cache slack): date-only values cannot say *when* that day. */
export function isBillRefreshDue(input: { readonly listedUpdateDate: string; readonly detailFetchedAt: Date }): boolean;
/** Feed-updated partial bills first (feed order), then reader candidates in tier order; deduped by key; cut to budget. */
export function mergeHydrationQueue(input: {
  readonly feedUpdatedPartials: readonly BillKey[]; readonly candidates: readonly HydrationCandidate[]; readonly budget: number;
}): readonly HydrationCandidate[];

// federal/steps/house-votes-step.ts
export const HOUSE_VOTE_LAG_ALLOWANCE_MS = 2 * 86_400_000; // stop rule looks 2 days past `since` (known votes cost no request)
export const CLERK_MAX_PROBES_PER_RUN = 1_000;             // list-failure fallback: sequential roll{NNN}.xml probes
/** Stop paging at a known vote whose stored updateDate equals the listed one and that started before since − allowance. */
export function shouldStopHouseVoteScan(input: {
  readonly knownUnchanged: boolean; readonly startDate: Date; readonly since: Date | undefined;
}): boolean;
```

### 3.8 Steps and the command

```ts
// federal/steps/step-runner.ts
export interface StepReport {
  readonly scope: string; readonly status: 'succeeded' | 'failed'; readonly since: Date | undefined;
  readonly counts: FederalRunCounts; readonly watermark: Date | null; readonly error: SerializedError | null;
}
export interface FederalDependencies {
  readonly congressGov: CongressGovClient;
  readonly houseClerk: HouseClerkClient;
  readonly reader: FederalReader;
  readonly writer: FederalWriter;   // database writer, or the dry-run writer
  readonly runs: IngestRunStore;    // database store, or the dry-run store
  readonly clock: Clock;
  readonly logger: Logger;
}
export const TRACKED_STATE_CODE = 'IN' as const;

/** `Omit` over a union keeps only common keys; this one maps over the members. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type ItemOutcome = DistributiveOmit<Extract<ItemResult, { kind: 'loaded' | 'skipped' }>, 'key'>;

/** Wraps one unit of work: a throw classified `item`/`transport` (classifyItemError, §5) becomes a failed ItemResult,
 *  logged at error with serializeError, never swallowed. `fatal` is rethrown. SourceUnavailableError is thrown when
 *  trailingTransportFailures reaches CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT. */
export function processItem(input: {
  readonly key: string; readonly previous: readonly ItemResult[]; readonly holdWatermarkAt: Date | null;
  readonly logger: Logger; readonly run: () => Promise<ItemOutcome>;
}): Promise<ItemResult>;

/** What a step body hands back. `stepError` is a step-level failure after partial progress (e.g. the house-vote list
 *  failed after the Clerk probe loaded some rolls): counts are kept, status is failed, the watermark is not written. */
export interface StepExecution {
  readonly results: readonly ItemResult[];
  readonly fetched: number;
  readonly seen: readonly Date[];      // feeds foldWatermark; holds come from failed results' holdWatermarkAt
  readonly deactivated?: number;
  readonly stepError?: unknown;
}
/** runs.start → execute → tallyCounts + foldWatermark → runs.finish. A throw from `execute` (or a `stepError`) yields a
 *  failed StepReport with `error = ${code}: ${message}`; runStep itself only throws if ingest_runs cannot be written. */
export function runStep(deps: Pick<FederalDependencies, 'runs' | 'clock' | 'logger'>, definition: {
  readonly scope: string; readonly since: Date | undefined; readonly previousWatermark: Date | null;
  readonly execute: () => Promise<StepExecution>;
}): Promise<StepReport>;

export function runMembersStep(deps: FederalDependencies, options: FederalIngestOptions): Promise<StepReport>;
export function runBillsStep(deps: FederalDependencies, options: FederalIngestOptions): Promise<StepReport>;
export function runHouseVotesStep(deps: FederalDependencies, options: FederalIngestOptions): Promise<readonly StepReport[]>; // one per session

// federal/run-federal-ingest.ts
export const EXIT_CODES = { ok: 0, stepFailed: 1, invalidUsage: 2, completedWithItemFailures: 3 } as const;
export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];
export interface FederalIngestReport { readonly steps: readonly StepReport[]; readonly exitCode: ExitCode }
/** Under the advisory lock: abandon stale runs, then run the selected steps in FEDERAL_STEP_ORDER. A failed step does not stop
 *  later ones. Exit code: any failed step → 1; else any failed item → 3; else 0. */
export function runFederalIngest(deps: FederalDependencies & { readonly pool: DatabaseHandle['pool'] }, options: FederalIngestOptions): Promise<FederalIngestReport>;
```

### 3.9 Requests to M1-02 (loader API; no schema change)

- **R1. Export `upsertReferenceRows`** (today in `seed/upsert-reference-rows.ts`, not exported) from `@just-us/db`,
  ideally renamed to `upsertByNaturalKey`. It is exactly the primitive needed for the three natural-key tables that
  are neither `(source, source_id)` roots nor single-key child sets: `terms` on (legislator_id, district_id, start_on),
  `legislator_identifiers` on (legislator_id, scheme), and `legislative_sessions` on (level, identifier). Its
  skip-unchanged semantics also make those writes literal no-ops on re-run. `replaceChildSet` must **not** be
  used for identifiers or terms: it would delete M1-05's `lis` identifier and terms from other sources.
  *Fallback if declined:* three hand-written `onConflictDoUpdate` calls in `member-loader.ts`, which duplicate
  the primitive.

Nothing else is needed from M1-02. Change detection and carry-forward of columns owned by later stages are done
in ingest, before calling the primitives (§6). The primitives' "overwrite every non-key column from `excluded`"
contract is kept as is.

### 3.10 Requests to M1-03

**None required.** The design uses `getJson`, `getXml` (with `arrayPaths`), `HttpResult`/`HttpMiss`,
`requireHttpSuccess`, `HttpResponseMeta` (`fetchedAt`, `bodySha256`, `headers['x-ratelimit-*']`), the per-host
policies for `api.congress.gov` and `clerk.house.gov`, `recordingFetch`/`replayFetch` with `trim`, `xmlTextContent`,
`Clock`, `Secret`, `loadEnv`, `JustUsError`, `Result` and `serializeError`, all as designed. Two assumptions the
M1-03 implementer should keep true:

1. `Clock`, `systemClock`, `HttpClient` and every `Http*Error` class are exported from the package index. M1-04
   tests inject a fixed clock and match errors by class.
2. If open question 4 of M1-03 lands as "keys optional in the schema", then `env.CONGRESS_API_KEY` is
   `Secret | undefined`. `ingest federal` then throws `MissingApiKeyError` at startup, before any request.

## 4. Data flow

### 4.1 Command wiring (`just ingest federal …`)

1. `cli.ts` hands commander's option bag to `parseFederalOptions(raw, new Date(clock.now()))` (M1-03's
   `Clock.now()` is epoch ms). On `Err` it prints each issue
   with `console.error` and exits `2`. No I/O happens before this point.
2. `loadEnv()` reads the env. A missing `CONGRESS_API_KEY` throws `MissingApiKeyError` (exit 2). Then:
   `createLogger({ level, bindings: { component: 'ingest', command: 'federal' } })`, **one**
   `createHttpClient({ logger })`, and `createDatabase({ connectionString: env.DATABASE_URL.reveal() })`.
3. Build `FederalDependencies`. With `--dry-run`, `writer` and `runs` are the dry-run implementations; reads still
   hit the database. `clock = systemClock`.
4. `runFederalIngest` takes `withAdvisoryLock(FEDERAL_INGEST_ADVISORY_LOCK_KEY)`, which a dry run skips. A second
   concurrent run gets `IngestAlreadyRunningError` (exit 1). Then `abandonStaleRuns('congress_gov', 'federal:')`.
5. Steps run in `FEDERAL_STEP_ORDER` (`members`, `votes`, `bills`), or just `--only`. For a past congress, a
   full run skips `members` with an info log. `--only members` for a past congress is a usage error. A failed
   step is recorded and the next step still runs.
6. Each step ends with one `info` line: `{ scope, status, since, counts, watermark, rateLimitRemaining }`.
   `rateLimitRemaining` comes from the last `meta.headers['x-ratelimit-remaining']`. If
   `x-ratelimit-limit < 1000` it logs one `warn` (DEMO_KEY is 10/hour: the run would stall).
7. Close the pool. `process.exitCode = report.exitCode`. On Ctrl-C, Node exits by default: open transactions
   roll back, and the next run marks the orphaned `running` rows `failed` / `abandoned`.

### 4.2 Members step (`federal:members:{c}`; current congress only)

1. `runs.start({ since: undefined })`. Members are always a full sync of 12 requests.
   `sessionId = writer.ensureCongressSession(c)`.
2. `listStateMembers(c, 'IN')` makes 1 request. A throw fails the step. If the count ≠ 11 (9 CDs + 2
   senators), log `warn`: vacancies are legitimate, so this is not a failure.
3. For each listed bioguide, sorted, run `processItem`: `getMember` → `mapMember` → `writer.loadMember`. One
   transaction per member:
   1. Read the stored legislator, its bioguide identifier, and its `congress:c` terms. If `isStoredRowEqual`
      holds for all three, return `unchanged` and **write nothing**.
   2. Resolve the slug with `resolveLegislatorSlug`, which is sticky.
      `upsertBySourceKey(legislators, [row])` returns the id.
   3. `upsertByNaturalKey(legislator_identifiers, [{ legislatorId, scheme: 'bioguide', value }])`: target
      (legislator_id, scheme), managed `value`. If the value belongs to another legislator, the unique-violation
      fails this member, and the log names both ids.
   4. **Terms: one row per congress** (§6 explains why not one continuous row). Resolve `districtCode` →
      `districts.id` for `(code, districtCycleForCongress(c))`. A missing row raises `SourceDataError`. Then:
      1. Delete this legislator's `congress:c` terms that are not in the mapped (district_id, start_on) set, since
         that is a source correction.
      2. `upsertByNaturalKey(terms, drafts)`: target (legislator_id, district_id, start_on), managed chamber,
         party, end_on, source_ref. A listed member's row has `end_on = null`.
      3. **Chain:** close this legislator's other open terms from earlier congresses (`source_ref like
         'congress:%'`, `start_on <` the new row's start_on) with `end_on = dayBefore(new start_on)`. A member
         re-elected to the 120th gets a new row starting 2027-01-03, and the 119th row gets `end_on 2027-01-02`.
4. `writer.deactivateMissingMembers({ present: every *listed* bioguide, detectedOn: easternCalendarDate(now) })`
   covers `congress_gov` legislators that are active or have an open term but are absent from the current list,
   such as a retiree after the 120th convenes, a resignation, or a death:
   - set `is_active = false`;
   - set every open term's `end_on = min(dayBefore(detectedOn), congressLastDay(term's congress))`. A member who
     left at the congress boundary gets 2027-01-02 even when detected days later. A mid-congress departure gets
     the day before detection, which is logged at `warn` as an approximation because the API gives no departure
     date.

   A later listing reverses both, because the upsert writes `is_active true` and the term upsert writes
   `end_on: null`. Members are always fully listed, so **a failed detail fetch still counts as present** and never
   deactivates anyone.
5. Watermark: `foldWatermark({ previous, seen: members' updateDate, holds: [] })`. This is informational.

### 4.3 Bills step (`federal:bills:{c}`)

```
since = resolveSince(--since, last succeeded watermark for (congress_gov, scope))   runStart = new Date(clock.now())
 ├─ A. discovery   22 member lists (all pages) → group → partial rows + Indiana sponsorships (per bill tx)
 ├─ B. feed        since defined → /bill/{c}?fromDateTime=since&toDateTime=runStart&sort=updateDate+desc (all pages)
 │                 ∩ tracked bills → refresh set (hydrated, due) | feed-updated partials (front of hydration queue)
 ├─ C. refresh     every bill in the refresh set is re-hydrated (not budgeted)
 ├─ D. hydrate     up to --hydrate bills from the queue (feed-updated partials, vote-linked, sponsored, cosponsored, text-missing)
 └─ E. finish      counts; watermark = fold(previous, seen, holds)
```

**0. Reads** (always, one query each): `sessionId = writer.ensureCongressSession(c)`,
`legislatorIds = reader.legislatorIdsByBioguide()`, `stored = reader.storedBills(sessionId)`,
`pairs = reader.hydratedIndianaPairs(sessionId)`, and `tracked = reader.trackedMembers(c)`.

**A. Discovery** (skipped with an info log when `c` is a past congress without tracked members):

1. If `tracked` is empty and `c` is the current congress, throw `NoTrackedMembersError` ("run
   `just ingest federal --only members` first").
2. For each tracked member × {sponsored, cosponsored}, `listMemberLegislation` fetches **all pages** (about 70
   requests for the delegation). **Any list failure fails the step.** Sponsorship sets for partial bills are
   replaced from the union of these lists, so a missing list would delete real rows.
3. `groupDiscoveredBills(lists, c)` drops other-congress items and records amendment/unknown items as `skipped`
   results.
4. For each discovered bill, in `billSourceId` order:
   - **Stored and hydrated.** No write, because hydration owns its row and children. If a discovered pair
     `bill|role|bioguide` is missing from `pairs`, add the key to the **refresh set** with `force: true`: a new
     Indiana (co)sponsorship reached a hydrated bill, so the §4.4 short-circuit is bypassed because we already
     know something is missing. Otherwise record `loaded/unchanged`.
   - **Otherwise** (new or still partial), `processItem`: `mapPartialBill` → `writer.loadPartialBill(record,
     stored)`. The transaction compares the stored partial row and sponsorships with `isStoredRowEqual` and
     `isStoredChildSetEqual`. If equal, `unchanged` with no write. Otherwise
     `upsertBySourceKey(bills, [row])` followed by `replaceChildSet(sponsorships, { parentColumn: billId,
     childKeyColumn: sourceKey })`.
5. Re-read `stored = reader.storedBills(sessionId)`. Phase D needs the ids of bills inserted a moment ago.

**B. Update feed** (only when `since` is defined; an initial run has nothing hydrated to refresh):

1. `listUpdatedBills(c, { from: since, to: runStart })` fetches all pages at 250 per page (about 2 per day of
   window). A throw fails the step. `toDateTime` is pinned to `runStart`, so the window cannot grow while
   paging, and tests get stable URLs.
2. For each item: `findBillTypeByApiCode` returns nothing for an unknown type, which is logged at debug and
   ignored. `seen += utcMidnight(item.updateDateIncludingText)`. **Untracked** items (not in `stored`) are
   ignored. That is the intersection with tracked bills.
   - Tracked and hydrated, where `isBillRefreshDue(item.updateDateIncludingText, detailFetchedAt)`: add to the
     refresh set, with `hold = utcMidnight(item.updateDateIncludingText)`.
   - Tracked and partial: append to `feedUpdatedPartials`. These are active bills and go first in hydration.

**C. Refresh**: for each key in the refresh set (sorted), `processItem` with its hold runs `hydrateBill`
(§4.4), tagged `refreshed`. This is not budgeted, because these bills are known to have changed. Typical size
is about 70 bills/day, about 300 requests.

**D. Hydration** (`hydrationBudget > 0`):

1. `candidates = reader.hydrationCandidates({ sessionId, now: runStart, limit: budget + |feedUpdatedPartials| })`.
   Ordered by SQL:
   `(detail_fetched_at is null) desc, (exists vote on bill) desc, (exists Indiana primary sponsorship) desc,
   latest_action_on desc nulls last, source_id`. Tier `text-missing` covers hydrated bills with no
   `bill_versions`, `introduced_on ≥ today − 60 days` and `detail_fetched_at < now − 3 days`. It exists because
   the feed filters on `updateDate`, which **ignores text-only updates**. A bill hydrated on its introduction
   day would otherwise never receive its text versions.
2. `mergeHydrationQueue({ feedUpdatedPartials, candidates, budget })` drops keys already refreshed in C.
3. For each key, `processItem` runs `hydrateBill`, tagged `hydrated` (partial → full) or `refreshed` (the
   `text-missing` tier).

**E. Finish**:
`watermark = foldWatermark({ previous, seen, holds })`, where `seen` is:
- incremental run: the feed's `updateDateIncludingText` (UTC midnight of the date-only value) plus every
  hydrated detail's full `updateDateIncludingText`;
- initial run (no `since`): `[runStart]`, because discovery is a complete snapshot as of `runStart`.

`holds` are the failed refreshes' feed dates. Counts come from `tallyCounts`. `fetched` = distinct bill keys
examined (discovered ∪ tracked feed items ∪ hydrated).

### 4.4 `hydrateBill(key)`: one bill, one transaction

1. `getBill(key)` is 1 request. `SourceDataError` if the detail's congress/type/number disagree with `key`.
   **Short-circuit** (unless `force`): if the bill is already hydrated and `detail.updateDateIncludingText` equals
   `stored.sourceUpdatedAt`, nothing has changed at the source since our last hydration, because that timestamp
   moves on any update including text. Then run only `update bills set detail_fetched_at = $fetchedAt`, record
   `loaded/unchanged`, and stop: 1 request, no child writes. Same-day re-runs and `text-missing` re-checks
   usually end here.
2. Fetched only when the detail says there is something (all pages each):
   `listBillCosponsors` (only when the `cosponsors` container exists), `listBillActions` (when
   `actions.count > 0`), `listBillTextVersions` (when `textVersions.count > 0`), `listBillSummaries` (when
   `summaries.count > 0`). Typically 2–5 requests per bill.
3. `mapHydratedBill(bundle, { sessionId, legislatorIds, stateCode: 'IN' })`. Pure. Summaries attach to versions
   by nearest date. A summary with no version to attach to is `deferred`: counted, not stored, and retried on the
   next hydration.
4. `writer.loadHydratedBill(record, stored)` runs in **one transaction**:
   1. `upsertBySourceKey(bills, [{ ...record.bill, significance: stored.significance, significanceSource:
      stored.significanceSource }])`. The later-stage columns are carried forward, because the primitive
      overwrites every non-key column.
   2. `replaceChildSet` for `sponsorships` (key `source_key`) and for `bill_actions` (key `source_key`).
   3. Read the stored `bill_versions` for the bill. For each draft with an unchanged `text_url`, carry
      `text_content`/`text_sha256`/`text_fetched_at` forward (M3-owned). A changed `text_url` resets them. Then
      `replaceChildSet(bill_versions, key source_key)` returns the version ids by key.
   4. `reconcileCrsSummaries(tx, versionIdsByKey, record.crsSummaries)`:
      1. Load the summaries on those versions.
      2. Insert each draft whose `(bill_version_id, generator 'crs', input_sha256)` is absent, with
         `review_status 'auto_approved'`, `is_current false`, and null model/prompt_version.
      3. For each version: if a **non-CRS** row is current, leave every CRS row non-current (M3/human own that
         slot). Otherwise clear `is_current` on the other CRS rows, **then** set it on the highest-`rank` draft.
         The order is forced by `summaries_current_bv_idx`.
      4. CRS rows no longer in the source are kept, non-current (history; never deleted).
   5. The outcome is `updated`. A hydrated write always changes `detail_fetched_at`.
5. The result is `loaded/updated`, tagged, with `unresolved` and `deferredSummaries`, and
   `seenUpdate = detail.updateDateIncludingText`.

### 4.5 House votes step (`federal:votes:{c}-{s}` for each `s` in `sessionsToIngest(c, now)`; `c ≥ 117`)

1. `since = resolveSince(--since, last succeeded watermark for the scope)`. `runs.start`. `sessionId`.
   `stored = reader.storedHouseVotes(sessionId, s)`.
2. **List newest-first.** `page0 = getHouseVotePage(c, s, 0)`. `order = detectRollCallOrder(page0 rolls)`.
   `offsets = planNewestFirstOffsets({ order, totalCount, limit: 250 })`, reusing page 0. Within each page, walk
   items by `rollCallNumber` descending:
   - `known = stored.get(houseVoteSourceId(c, s, n))`, and
     `unchanged = known?.sourceUpdatedAt?.getTime() === Date.parse(item.updateDate)`.
   - **Stop rule:** `unchanged && since !== undefined && startDate < since − HOUSE_VOTE_LAG_ALLOWANCE_MS (2 days)`
     → stop paging. Examining a known vote costs no request, so the allowance is free. It absorbs house-vote's
     ~1-day ingestion lag, so a late-published older roll call is still reached.
   - `unchanged` (not stopping) → `loaded/unchanged`, no request.
   - otherwise `processItem(hold = startDate)`:
     1. `getHouseVoteMembers(c, s, n)` is 1 request. On `Ok`, `mapHouseVote` → `writer.loadVote`.
     2. On a **miss, or any thrown error except abort/401/403**, fall back to the Clerk: `url = item.sourceDataURL`
        (must be host `clerk.house.gov`), else `clerkRollCallUrl(sessionYear(c, s), n)`. Then `getRollCall`
        → `mapClerkRollCall` → `loadVote`, tagged `fallback`. If the Clerk also misses or throws, the item fails.
3. **List failure** (`page0` or any later page throws): log `warn`, then **probe the Clerk**. Start at
   `(maxStoredRollCall ?? 0) + 1` for `sessionYear(c, s)` and fetch `roll{NNN}.xml` sequentially until the first
   `not-found`, capped at `CLERK_MAX_PROBES_PER_RUN = 1000`. Each hit goes `mapClerkRollCall` → `loadVote`,
   tagged `fallback`. The step is then recorded **failed** with the list error, because its primary source did
   not complete, but the Clerk has kept it fresh. The watermark does not advance, so the next run re-scans from
   the last good point. Clerk-sourced rows have `source_updated_at = null`, so that re-scan sees them as changed
   and upgrades them to house-vote data.
4. `writer.loadVote(vote, stored)` runs in **one transaction**:
   1. If `billReference`, select the bill by `(congress_gov, source_id)`. If it is absent,
      `upsertBySourceKey(bills, [billReference.partialBill])` inserts a partial row with the identifier as its
      placeholder title (`createdBill`). An existing bill is **never** overwritten from a vote.
   2. `upsertBySourceKey(votes, [{ ...vote, billId, significance/significanceSource carried forward }])`.
   3. `replaceChildSet(vote_positions, { parentColumn: voteId, childKeyColumn: voterKey })`.
5. Watermark: `foldWatermark({ previous, seen: startDate of loaded votes, holds: startDate of failed votes })`.
   Votes use `startDate` rather than `updateDate` because the list is ordered by roll number, which is the
   dimension the stop rule scans. Holding by `updateDate` could let a newer known vote end the scan before a
   failed older one is retried.

### 4.6 Incremental worked example (bills)

| Run | Clock | `since` used | Feed window | Outcome | Watermark written |
|---|---|---|---|---|---|
| A | 09-20 06:00Z | none (first run) | none | discovery + hydrate 250 | `runStart` = 09-20 06:00Z |
| B | 09-21 06:00Z | 09-19 06:00Z (A − 1 day) | [09-19 06:00Z, 09-21 06:00Z] | latest listed date `2026-09-21`; refresh of H.R. 1234 (listed `2026-09-20`) **fails** | min(09-21 00:00Z, hold 09-20 00:00Z) = **09-20 00:00Z** |
| C | 09-22 06:00Z | 09-19 00:00Z | [09-19 00:00Z, 09-22 06:00Z] | H.R. 1234 is in the window again, refresh due (fetched before its update day ended) → retried | 09-22 00:00Z |

An explicit `--since` overrides the default window for every selected step. It does not by itself lower the stored
watermark, because `foldWatermark` takes the max with `previous`. Only a failure hold lowers it, as in run B, and
that is on purpose.

### 4.7 Dry run

Same fetches, mapping and change detection. The dry-run writer answers each `load*` from the reader's stored state
(`inserted` if absent; otherwise `updated`/`unchanged` via the same pure `row-diff`) and writes nothing.
`ensureCongressSession` returns the existing id, or the sentinel `dry-run:congress:{c}`. The dry-run run store
reads watermarks and writes no `ingest_runs` row: a dry run is not a run, and must not move the default `--since`.
There is no advisory lock. HTTP requests are real and count against quota.

## 5. Error taxonomy

The rule follows M1-03 §6, with three blast radii:

- **Typed result.** The caller has a sensible branch for it.
- **Item failure.** It is caught by `processItem`, counted, and logged at `error` with `serializeError`; the step
  continues.
- **Step failure.** It is thrown out of the step. The `ingest_runs` row is marked `failed` with `error` set, the
  watermark is not advanced, and later steps still run.

Programmer errors and broken infrastructure are never item-level.

```ts
// errors.ts
import { JustUsError } from '@just-us/shared';
export const INGEST_ERROR_CODES = {
  INGEST_INVALID_ARGUMENT: 'INGEST_INVALID_ARGUMENT',     // bad CLI input (incl. unsupported congress for a step)
  INGEST_MISSING_API_KEY: 'INGEST_MISSING_API_KEY',       // CONGRESS_API_KEY absent (if M1-03 makes keys optional)
  INGEST_ALREADY_RUNNING: 'INGEST_ALREADY_RUNNING',       // advisory lock held by another `ingest federal`
  INGEST_NO_TRACKED_MEMBERS: 'INGEST_NO_TRACKED_MEMBERS', // bills step for the current congress before any members run
  INGEST_SOURCE_DATA: 'INGEST_SOURCE_DATA',               // payload passed zod but breaks an invariant we rely on
  INGEST_SOURCE_UNAVAILABLE: 'INGEST_SOURCE_UNAVAILABLE', // breaker: N consecutive transport failures in one step
} as const;
export type IngestErrorCode = (typeof INGEST_ERROR_CODES)[keyof typeof INGEST_ERROR_CODES];

export interface IngestArgumentIssue { readonly option: string; readonly problem: string }
export class InvalidIngestArgumentError extends JustUsError<typeof INGEST_ERROR_CODES.INGEST_INVALID_ARGUMENT> {
  readonly issues: readonly IngestArgumentIssue[];            // every problem at once, like EnvValidationError
}
export class MissingApiKeyError extends JustUsError<typeof INGEST_ERROR_CODES.INGEST_MISSING_API_KEY> { readonly variable: 'CONGRESS_API_KEY' }
export class IngestAlreadyRunningError extends JustUsError<typeof INGEST_ERROR_CODES.INGEST_ALREADY_RUNNING> { readonly lockKey: number }
export class NoTrackedMembersError extends JustUsError<typeof INGEST_ERROR_CODES.INGEST_NO_TRACKED_MEMBERS> { readonly congress: number }
export class SourceDataError extends JustUsError<typeof INGEST_ERROR_CODES.INGEST_SOURCE_DATA> {
  readonly source: 'congress.gov' | 'house-clerk';
  readonly entity: 'member' | 'member-legislation' | 'bill' | 'bill-action' | 'bill-text' | 'house-vote' | 'roll-call';
  readonly key: string;                                        // '119-hr-1234', 'B001299', '119-2-123'
  // message: `congress.gov bill 119-hr-1234: text format URL names BILLS-119hr1235ih`
}
export class SourceUnavailableError extends JustUsError<typeof INGEST_ERROR_CODES.INGEST_SOURCE_UNAVAILABLE> {
  readonly consecutiveFailures: number; readonly lastItemKey: string;  // cause = the last HttpRetryExhaustedError
}

/** processItem's classifier; exhaustively unit-tested. */
export type ItemErrorClass = 'item' | 'transport' | 'fatal';
export function classifyItemError(error: unknown): ItemErrorClass;
```

| Situation | Where | Modelled as | Blast radius |
|---|---|---|---|
| Bad flag, `--since` in the future, `--hydrate` without the bills step, `--only members` for a past congress, `--congress` < 117 or > current | `parseFederalOptions` | `Result` → `InvalidIngestArgumentError` | exit 2, no I/O |
| `CONGRESS_API_KEY` missing / env invalid | startup | `MissingApiKeyError` / M1-03 `EnvValidationError` | exit 2 |
| Another `ingest federal` holds the lock | `runFederalIngest` | `IngestAlreadyRunningError` | exit 1, no rows written |
| Member list, member-legislation list, bill feed, or any sub-resource page cannot be read (retries exhausted, 4xx, schema mismatch, `unexpected-content` from a forgotten `format=json`) | list call | M1-03 `Http*Error` / `HttpMissError` from `requireHttpSuccess` | **list inside an item** (cosponsors/actions/text/summaries): item failure. **Top-level list** (members, member-legislation, feed): step failure |
| House-vote list cannot be read | votes step | same errors | Clerk probe fallback, then step failure (§4.5) |
| House-vote `/members` miss or error for one roll call | votes step | `HttpResult` miss / thrown | **typed branch**: Clerk fallback; if the Clerk also misses or throws → item failure |
| Clerk `roll{NNN}.xml` 404 while probing | fallback | `Err({ kind: 'not-found' })` | typed: end of the probe |
| Bill detail 404 (renumbered or deleted upstream) | `getBill` | `HttpMissError` (`not-found`) | item failure (a later run retries it) |
| Payload violates an invariant (House term district 0 or missing, detail key ≠ requested key, text URL for another bill, unordered house-vote page, duplicate version codes) | mapper | `SourceDataError` | item failure; unordered house-vote list → step (fallback path) |
| Member-list item is an amendment / unknown kind / other congress | mapper | `ListingClassification` | typed: `skipped` counted (other congress: filtered, not counted) |
| Sponsor/voter is Indiana but their bioguide is not a legislator yet | mapper | `legislator_id: null`, `unresolved` count | typed: row kept, never dropped (QA lists it) |
| CRS summary has no version to attach to | mapper | `deferredSummaryCount` | typed: counted, retried on next hydration |
| House member count ≠ 11 | members step | `warn` log | none (vacancies are real) |
| `legislator_identifiers (scheme, value)` already owned by another legislator; other Postgres integrity violations (SQLSTATE class 23) in one item's transaction; `DuplicateKeyInBatchError` | loader | db / pg error | item failure (that item's transaction rolled back) |
| 5 consecutive items fail with `HttpRetryExhaustedError` | `processItem` | `SourceUnavailableError` | step failure: stops hammering an unavailable API |
| 401/403 from api.data.gov (bad or blocked key); `HttpAbortedError` | any call | M1-03 errors | step failure immediately (every item would fail) |
| `InvalidLoaderArgumentError`, `ChildParentMismatchError`, non-integrity Postgres errors (connection lost), `TypeError` and any unknown throw | anywhere | as thrown | step failure (`fatal`: fail fast; never counted per item) |

`classifyItemError`:
- `HttpRetryExhaustedError` → `transport`.
- `HttpStatusError` 401/403 and `HttpAbortedError` → `fatal`.
- Other `HttpStatusError`, `HttpMissError`, `HttpSchemaMismatchError`, `SourceDataError`, `DuplicateKeyInBatchError`,
  and any error whose `cause` chain holds a pg error with SQLSTATE `23…` → `item`.
- Everything else → `fatal`.

`ingest_runs.error` gets `${code}: ${message}`. Messages are log-safe: endpoints carry no key, because the key is
in a header, and nothing is address-shaped.

**Exit codes** (`EXIT_CODES`):
- `0`: every step succeeded with no failed items.
- `1`: at least one step failed, or the lock was held.
- `2`: invalid usage or configuration.
- `3`: all steps succeeded but some items failed. This lets a scheduler alert on degraded runs without treating
  them as outages.

## 6. Idempotency, rate limits, and retries

### 6.1 What "re-run changes nothing" means here

A re-run over unchanged source data leaves the following unchanged: **row counts, ids, and every column the
mappers produce.** This matches M1-02's and M1-08's definition. For members, identifiers, terms, sessions,
partial bills and their sponsorships it is stricter: **no write happens at all**, so `updated_at` does not move
either. The loaders diff the mapped rows against the bulk-read stored rows (`row-diff.ts`) before calling a
primitive, and `upsertByNaturalKey` skips unchanged rows in SQL. Hydrated bills move only `detail_fetched_at`, and
only when they are re-fetched (§4.4 short-circuit). Votes are fetched only when new or changed at the source.

### 6.2 Per table

| Table | Natural key | Write path | Why a re-run is a no-op / what changes |
|---|---|---|---|
| `legislators` | (`congress_gov`, bioguide) | diff → `upsertBySourceKey` | equal row → no write. The slug is sticky: an existing slug always wins, so a name change never breaks a URL |
| `legislator_identifiers` | (legislator_id, `bioguide`) | `upsertByNaturalKey`, managed `value` | skip-unchanged in SQL. **Not** set-replaced: M1-05's `lis`/`govtrack`/… rows for the same legislator survive |
| `terms` | (legislator_id, district_id, start_on) | scoped delete of `congress:c` rows not in the mapped set → `upsertByNaturalKey` → chain-close earlier open terms | start_on is a pure function of `startYear`. Other sources' terms (`source_ref` not `congress:%`) are never touched |
| `legislative_sessions` | (`federal`, '119') | `upsertByNaturalKey`, managed name/classification/start/end | `is_active` is not managed (the seed's rule: runtime owns it) |
| `bills` (partial) | (`congress_gov`, '119-hr-1234') | diff → `upsertBySourceKey` | **never written over a hydrated row**: the primitive rewrites every non-key column from `excluded`, so a list-derived row would erase detail fields. The lock (below) rules out a read-then-write race |
| `bills` (hydrated) | same | `upsertBySourceKey` with `significance*` carried forward | ids stable. The short-circuit leaves content untouched when `updateDateIncludingText` is unchanged |
| `sponsorships` | (bill_id, `sponsor:B…` / `cosponsor:B…[:date]`) | `replaceChildSet` | same key → same id through the partial → hydrated transition. Withdrawn/removed rows deleted (hydrated rows keep `withdrawn_on`) |
| `bill_actions` | (bill_id, sha256 prefix of date/time/system/code/text + `#n`) | `replaceChildSet` | content-addressed: an inserted-in-the-middle action does not shift other keys |
| `bill_versions` | (bill_id, GPO version code) | `replaceChildSet`, `text_*` carried forward while `text_url` is unchanged | ids stable, so M3 summaries attached to versions survive. A version that disappears upstream is deleted, and its summaries cascade (schema FK). This is rare and accepted |
| `summaries` (`crs`) | (bill_version_id, `crs`, input_sha256), enforced by `reconcileCrsSummaries` because NULL `model` means the cache index cannot | insert-if-absent; `is_current` flipped in a safe order | never deleted or edited (immutable rows). Never takes the current slot from a non-CRS row |
| `votes` | (`congress_gov`, '119-2-123') for **both** transports | `upsertBySourceKey`, `significance*` carried forward | one row per roll call even when the Clerk fallback loaded it first; the house-vote pass later overwrites it in place (same id) |
| `vote_positions` | (vote_id, bioguide) | `replaceChildSet` | ids stable |
| `ingest_runs` | none (append) | insert at start, update at finish; `abandoned` for orphans | one row per step and scope per run by design; dry runs write none |

**Concurrency.** `ingest federal` holds a Postgres advisory lock for its whole run. Two concurrent runs would
race partial-vs-hydrated bill writes and both read the same watermark. A dry run takes no lock and writes
nothing.

**Accepted approximations** (all logged, none silent):
- **Term dates.** Congress.gov gives years only. A mid-congress special-election winner gets `start_on = Jan 3`
  of their start year. A mid-congress departure gets `end_on` = the day before detection. Exact dates exist in
  `congress-legislators` (imported by M1-05) and Clerk `MemberData.xml` (`sworn-date`), for a later card if
  lookups ever need them. `lookup` uses current terms only.
- **Why one term row per congress rather than one continuous row.** Each congress's term belongs to a district
  row of a specific map cycle. A continuous row since 2008 would claim a 2022-cycle district for years it did not
  exist. Per-congress rows also carry per-congress party. Consecutive rows chain: `end_on` = the next
  `start_on` − 1 day.
- **Vote corrections.** A correction to a vote older than the stop point is picked up only by an explicit
  `--since` that reaches it.

### 6.3 Rate limits and request budgets

All Congress.gov and Clerk traffic goes through the process's single M1-03 `HttpClient`:
- Congress.gov: 5,000/h token bucket, i.e. 1.39 tokens/s with burst 10, below the per-key rolling hour.
- Clerk: 2/s.
- **GovInfo: 0 requests** (URLs are derived only).

Items are processed sequentially. Request latency (~0.3 s) is below the token interval (0.72 s), so parallelism
would buy nothing.

| Work | Requests | Typical daily run | 119th backfill |
|---|---|---|---|
| Members | 1 + 11 | 12 | 12 |
| Discovery (22 member lists, all pages, whole careers) | Σ ⌈items/250⌉ | ~70–100 | ~70–100 |
| Bill feed | ⌈window items/250⌉ (~350 bills/day across Congress) | 2–3 | 0 (initial run) |
| Refresh of updated hydrated bills | 1 (short-circuit) to ~5 each | ~70 bills → ~150–300 | 0 |
| Hydration (`--hydrate`) | 2–5 each (detail + actions + present sub-resources) | ≤ 250 bills → ≤ ~1,100 | ~3,000 bills → ~12,000 |
| House votes | 1–3 list pages per session + 1 per new/changed roll call | ~5–30 | ~700 (+ ~1,400 for 117th/118th if requested) |
| **Total** |  | **~1,500 (≈ 18 min)** | **~13,000 (≈ 2.6 h with `--hydrate all`)** |

A bare `--hydrate` defaults to 250 bills per run, which keeps a scheduled run under about 20 minutes and a third
of the hourly quota. The backfill is either one `--hydrate all` run or about a dozen default runs. If the
first response's `x-ratelimit-limit` is below 1,000 (DEMO_KEY: 10/h), the run logs a warning. The
design never falls back to DEMO_KEY (research gap 7).

### 6.4 Retries and failure containment

- **Transport retries** are M1-03's: 4 attempts, full-jitter backoff, `Retry-After` honoured up to 120 s, and the
  host bucket paused on 429/503. Nothing is retried at the ingest layer, so there is no double-retry blow-up.
- **Per-item isolation.** `processItem` wraps each member, bill (partial load, refresh, hydration) and roll call.
  Each gets its own transaction, so a failure rolls back only that item. Failures are counted in `failed` and
  logged with the item key.
- **Retry across runs.** A failed partial load or hydration leaves the bill partial, and the next run retries it
  (discovery re-lists everything; the hydration queue picks it up). A failed refresh **holds the watermark** at
  its feed date, so the next default window re-covers it (§4.6). A failed vote holds the votes watermark at its
  `startDate`.
- **Breaker.** 5 consecutive `transport` failures end the step with `SourceUnavailableError` (cause = the last
  error). An outage costs about 5 × 7 s instead of hours of retries across a 3,000-bill queue, and the watermark
  stays put. 401/403 end the step at once.
- **Crash safety.** Every write is per-item transactional. An orphaned `running` row is marked `abandoned` by the
  next run under the lock. The default `--since` reads only `succeeded` rows.

## 7. Configuration

**Environment**, validated by M1-03's `loadEnv()`:

| Variable | Required for `ingest federal` | Use |
|---|---|---|
| `DATABASE_URL` | yes | Postgres (`reveal()` only at `createDatabase`) |
| `CONGRESS_API_KEY` | yes | `X-Api-Key` for api.congress.gov (M3 reuses it for GovInfo). Never logged, never in a URL, never in a fixture |
| `LOG_LEVEL` | no (`info`) | pino level |
| `TEST_DATABASE_URL` | tests only | integration tests; they fail fast when it is unreachable (M1-02 helpers) |

**CLI flags** (`just ingest federal …` → `packages/ingest/src/cli.ts`; validation by `parseFederalOptions`):

| Flag | Default | Rules | Effect |
|---|---|---|---|
| `--congress <n>` | `congressForDate(now)` (119 until 2027-01-03, Eastern) | integer, 117 ≤ n ≤ current; `--only members` needs n = current | selects scopes, session row, and member-list filter |
| `--since <date>` | last `succeeded` watermark for (`congress_gov`, scope) − 1 day; none on a scope's first run | `YYYY-MM-DD` (00:00 UTC) or ISO datetime with `Z`/offset; not in the future | bills: feed window start; votes: stop-rule bound; members: ignored (always full), logged at info |
| `--only <step>` | all, in the order members → votes → bills | `members` \| `bills` \| `votes` | one step |
| `--hydrate [n\|all]` | off; bare → 250 | positive integer or `all`; requires the bills step | hydration budget in bills per run (refreshes of updated bills are not budgeted) |
| `--dry-run` | off | none | fetch + map + diff; no writes, no `ingest_runs` row, no lock |

**Constants** (code, not configuration; each has a unit test pinning it):
- `CONGRESS_GOV_PAGE_SIZE = 250`, `MAX_PAGES_PER_LIST = 200`
- `WATERMARK_OVERLAP_MS = 1 day`, `HOUSE_VOTE_LAG_ALLOWANCE_MS = 2 days`
- `DEFAULT_HYDRATION_BUDGET = 250`
- `TEXT_MISSING_RECHECK_AFTER_MS = 3 days`, `TEXT_MISSING_LOOKBACK_DAYS = 60`
- `DATE_ONLY_DAY_END_MS = 29 h`, `EDGE_CACHE_SLACK_MS = 30 min`
- `CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT = 5`, `CLERK_MAX_PROBES_PER_RUN = 1,000`
- `EARLIEST_HOUSE_VOTE_CONGRESS = 117`, `TRACKED_STATE_CODE = 'IN'`
- `FEDERAL_INGEST_ADVISORY_LOCK_KEY`

Host rate limits and retry policy are M1-03's defaults (§6.3); this card adds no host overrides.

**Fixture recording** (dev only):
`CONGRESS_API_KEY=… node --conditions=development --import tsx packages/ingest/src/federal/fixtures/record-federal-fixtures.ts`.
The implementer may add a `just record-federal-fixtures` recipe. The script builds URLs from the pinned instant
`2026-09-26T12:00:00Z`, so the feed's `toDateTime` and fixture file names are reproducible, while the
`HttpClient` keeps the real clock for rate limiting. It writes through `recordingFetch({ trim })` into the two
`fixtures/` directories. It needs a registered key: about 60 requests, and DEMO_KEY allows 10/hour.

## 8. Test plan

Conventions (CLAUDE.md, M1-03 §4):
- Unit tests (`*.test.ts`) never touch the network or the database.
- Integration tests (`*.integration.test.ts`) use `useTestDatabase()` from `@just-us/db/testing`, which truncates
  every table before each test, so each test calls `seedAll` first.
- HTTP goes through `createHttpClient({ fetch: replayFetch({ directory }), clock: { now: () => FIXED_NOW, sleep:
  () => Promise.resolve() } })` with `FIXED_NOW = Date.parse('2026-09-26T12:00:00Z')`. An unexpected URL throws
  `HttpFixtureMissingError`, which is also the proof that URLs are built locally.
- Fault injection uses a small `faultyFetch(replay, { [url]: status })` test double that returns an error status
  for chosen URLs and delegates everything else to replay. This mirrors M1-03's fake-fetch approach, and no
  fixture is ever fabricated.
- Time-dependent pure functions take `now` or `Date` arguments; `vi.useFakeTimers()` is used only where a clock
  is read.

### 8.1 Acceptance criteria → tests

| Acceptance criterion | Unit tests | Integration tests |
|---|---|---|
| **AC1** `--congress 119 --only members` upserts 11 legislators with terms, districts, party, image, website; re-run changes nothing | `member-mapper.test.ts` over all 11 detail fixtures: party normalised (`Republican`/`Democratic`), `image_url`, `website_url`, display/given/family names, slug candidate, one bioguide identifier, one term with `districtCode` `IN-CD-01…09` / `IN-US-SEN`, `start_on 2025-01-03`, `end_on null`, `source_ref 'congress:119'`. `SourceDataError` for a House term with district 0 and for no Indiana 119 term (mutated in memory). `party.test.ts`, `slug.test.ts` (`André Carson` → `andre-carson`, sticky, collision → `-b001299`), `calendar.test.ts` (termStartDate, termEndDate, congressLastDay `'2027-01-02'`, dayBefore, congressForDate on 2027-01-02/03 Eastern), `row-diff.test.ts` | `members-step.integration.test.ts`: run 1 → 11 legislators, 11 identifiers, 11 open terms (9 distinct CDs, 2 senators on `IN-US-SEN`), `ingest_runs` succeeded with `inserted 11`. Run 2 → **full-table snapshots of legislators/identifiers/terms equal, including `updated_at`**, counts `unchanged 11`, 2 run rows. Deactivation: a seeded extra `congress_gov` legislator with an open term → `is_active false`, `end_on = min(dayBefore(detected), '2027-01-02')`. Chain: a seeded open `congress:118` term for Baird → `end_on '2025-01-02'`. A seeded `lis` identifier survives. An identifier owned by another legislator → that member `failed`, other 10 loaded |
| **AC2** `--only bills` creates partial bill rows + sponsorships with role and dates; `--hydrate` fills detail, actions, versions (GovInfo `text_url`), CRS summaries (`generator 'crs'`) | `member-legislation-mapper.test.ts`: classifyListing (bill, other congress, amendment from the amendment fixture, unknown). groupDiscoveredBills (one bill in two members' lists → one bill, two pairs; sponsored listing preferred; order deterministic). mapPartialBill (`119-hr-1234`, `hr-1234-119`, `H.R. 1234`, chamber for all 8 types, title fallback; sponsor `sponsored_on` = introducedDate; cosponsor dates null). `bill-types.test.ts` (8 types round-trip, `parseClerkLegislationNumber`). `bill-detail-mapper.test.ts` on H.R. 1 + the cosponsor fixture: Indiana-only filter, `withdrawn_on`, `is_original_cosponsor`, dated keys for a repeated bioguide; actions (sequence, content keys stable under insertion, `acted_at` Eastern, chamber by system code, classification); versions (`ih`…`enr`, `text_url` `https://api.govinfo.gov/packages/BILLS-119hr1enr/htm`, link media types, `published_on`, undated enrolled). `govinfo.test.ts` (BILLS incl. `hconres` and `_uslm`, PLAW, mismatched bill → `SourceDataError`). `crs-summary-mapper.test.ts` (Markdown from the fixture summaries: p/strong/ul/li, entities, unclosed tags, **no `<` survives**; nearest-date attachment incl. ties, undated, none → deferred; `input_sha256`, rank). `eastern-time.test.ts` (DST days 2026-03-08 / 2026-11-01) | `bill-loader.integration.test.ts`: partial load → `detail_fetched_at` null + sponsorships; identical reload → `unchanged`, no write (`updated_at` equal); hydrated load → all children; reload of the same record → ids stable; `text_*` carried forward on equal `text_url` and reset on change; `significance` carried forward; CRS: inserted `auto_approved`, re-run adds nothing, newest current, a seeded current `llm` summary keeps CRS non-current, a stale CRS row kept non-current. `bills-step.integration.test.ts`: `--only bills` (2 tracked members, `pageSize` fixtures) → a bill row for every in-congress item, sponsorship rows with roles; a **hydrated bill is never overwritten by discovery** (its columns unchanged after a later discovery). `--hydrate 2` → exactly the top-2 queue entries hydrated, counts `hydrated 2` |
| **AC3** `--since` uses the feed ∩ tracked bills plus a member re-list; default `since` = last watermark − 1 day | `watermark.test.ts`: resolveSince (explicit wins; `watermark − 86 400 000 ms` exactly; none → undefined), foldWatermark (max, holds, null previous), and the §4.6 table as a test. `hydration-queue.test.ts`: isBillRefreshDue boundaries (fetched 1 ms before / after `date + 29 h + 30 min`), mergeHydrationQueue (feed partials first, dedupe, budget, `Infinity`). `congress-gov-urls.test.ts`: exact `href` of `updatedBillsUrl` (`fromDateTime=2026-09-24T00:00:00Z&toDateTime=2026-09-26T12:00:00Z&sort=updateDate+desc&offset=0&limit=250&format=json`) | `bills-step.integration.test.ts`: seeded succeeded run for `federal:bills:119` with watermark W → the feed URL requested (spy over replay) has `fromDateTime = W − 1 day`, `toDateTime = FIXED_NOW`; every tracked member's lists re-requested; untracked feed items ignored; a tracked hydrated bill → refreshed (short-circuit when `updateDateIncludingText` unchanged: 1 request, no child writes); a tracked partial bill → first in the hydration queue; explicit `--since` overrides; a failed refresh (faultyFetch 500 ×4) → `failed 1`, watermark held at its feed date |
| **AC4** `--only votes` loads House roll calls (117th+) with positions keyed by `bioguideID`; pages newest-first and stops at known, unchanged votes; falls back to Clerk XML when house-vote errors | `pagination.test.ts`: nextPageOffset (short page, empty page, count reached, count grows, `MAX_PAGES_PER_LIST`), detectRollCallOrder (desc, asc, one item, unordered → `SourceDataError`), planNewestFirstOffsets (counts 1/250/251/700 × both orders). `house-votes-step.test.ts`: shouldStopHouseVoteScan (known+unchanged+older than since − 2 d → stop; unknown → never; since undefined → never). `house-vote-mapper.test.ts`: 119-2-100 (full 432 results: counts tallied from all, 9 Indiana positions keyed by `bioguideID`, `Failed` → `passed false`, `majority '1/2'`, `voted_on` Eastern, H.R. 5103 reference with placeholder partial bill), recorded vote (`Aye`/`No`), quorum call (no legislation → null reference, `Present`), Speaker election (candidate → `other`, raw kept), amendment vote (`amendment_number`), a 117th roll call (schema compatibility). `vote-option.test.ts` (table). `clerk-roll-call-mapper.test.ts` on `roll001`/`roll100`/`roll300`: **the Clerk and house-vote mappers produce equal question/result/counts/positions for 2026 roll 100** | `house-votes-step.integration.test.ts`: votes + positions loaded; a vote on an untracked bill creates a partial bill (placeholder title, `detail_fetched_at` null) and links `bill_id`; re-run → **no `/members` requests** (spy) and `unchanged`; stored votes seeded with equal `updateDate` → paging stops (no later page URL requested). Fallback: faultyFetch 500 on one `/members` URL → Clerk fixture used, `fallback 1`, same row shape. List failure on page 0 → Clerk probe from `max stored + 1` until the recorded 404 → step `failed`, probed rolls loaded, watermark unchanged. Next pass with house-vote healthy → Clerk rows upgraded in place (same ids) |
| **AC5** zod schemas from recorded fixtures; `format=json` always; pagination URLs built locally | `schemas/*.test.ts`: every fixture parses with its schema; in-memory mutations (drop `bioguideID`; `bioguideId` spelling accepted; number as string) → pass/fail as specified; through `createHttpClient` with a fake fetch serving the mutated body → `HttpSchemaMismatchError` naming the path. `congress-gov-urls.test.ts`: for every builder, `format=json` present and last, no `api_key`, parameter order fixed. `congress-gov-client.test.ts`: header `X-Api-Key` sent (capturing fetch), never a query key; recorded pages whose `pagination.next` contains a space are never requested; paging stops exactly at `count` with `pageSize 2` fixtures | covered by every replay-based integration test: any URL not produced by the builders is a missing fixture |
| **AC6** every run writes an `ingest_runs` row with counts and watermark; one bill's failure never aborts the run and is counted | `item-results.test.ts`: tallyCounts, trailingTransportFailures, `classifyItemError` table (every row of §5). `step-runner.test.ts`: `processItem` → failed result with hold; breaker at exactly 5; `fatal` rethrown; abort/401/403 rethrown | `run-federal-ingest.integration.test.ts`: full run → rows for `federal:members:119`, `federal:votes:119-1`, `federal:votes:119-2`, `federal:bills:119` with counts + watermark. One bill's detail faulted → that bill `failed`, others hydrated, step `succeeded`, exit code 3. A concurrent second run → `IngestAlreadyRunningError`, exit 1. A seeded `running` row → `failed`/`abandoned`. `--dry-run` → every table byte-identical before/after and no `ingest_runs` row |
| **AC7** `just check` green; mappers unit-tested against fixtures; loaders integration-tested | all of the above | all of the above; implementer and tester run `just check` |

### 8.2 Fixtures to record (real key; `record-federal-fixtures.ts`; pinned instant `2026-09-26T12:00:00Z`)

Congress.gov → `federal/congress-gov/fixtures/`:
1. `member/congress/119/IN?currentMember=true&offset=0&limit=250`: the 11 members.
2. `member/{id}` × 11.
3. Two members' `sponsored-legislation` and `cosponsored-legislation` page 0 (`limit=250`), e.g. Baird `B001307`
   (House) and Banks `B001299` (Senate). Trim each to about 10 items, keeping at least one other-congress item and
   one **amendment** item. If neither member's page has an amendment, the script searches the delegation for one.
4. Baird `sponsored-legislation` with `limit=2` at offsets 0, 2, 4: paging and termination.
5. `bill/119?fromDateTime=2026-09-24T00:00:00Z&toDateTime=2026-09-26T12:00:00Z&sort=updateDate+desc&offset=0&limit=250`,
   trimmed to about 12 items including tracked and untracked bills.
6. `bill/119/hr/1`: detail, `actions`, `text` (6 versions: enrolled with `date: null`, USLM format), `summaries` (5).
7. A bill cosponsored by an Indiana member with a withdrawn cosponsor (the script picks one where
   `countIncludingWithdrawnCosponsors > count`): detail + `cosponsors`.
8. `bill/119/s/5451` (Banks, recent): detail without text or summaries, exercising skipped sub-resources and the
   `text-missing` tier.
9. `house-vote/119/2` and `house-vote/119/1` page 0, trimmed to about 10 newest items, keeping `pagination.count`.
   Also `house-vote/117/1` page 0 for coverage.
10. `house-vote/{c}/{s}/{n}/members` for:
    - 119/2/100: Yea/Nay/Not Voting, H.R. 5103. Kept **untrimmed** because counts are tallied from all results.
    - A recorded vote with Aye/No, e.g. 119/2/300.
    - A quorum call.
    - An amendment vote.
    - The 2025 Speaker election (candidate names).
    - One 117th-Congress roll call.

    Every one except the first is trimmed to Indiana plus about 5 other rows.

House Clerk → `federal/house-clerk/fixtures/`: `evs/2026/roll001.xml`, `roll100.xml`, `roll300.xml`, and the 404 for
`evs/2026/roll999.xml`.

Verification to do while recording, with results noted in the implementation log:
- the house-vote list's container key and ordering, which `detectRollCallOrder` handles either way;
- the text-version `date` format;
- whether a bill's `updateDate` ≥ its newest summary's `updateDate`. If not, open the `/summaries` feed follow-up
  (§9).

## 9. Alternatives considered

- **`api_key` in the query string** (the brief). Rejected. Congress.gov's host policy logs query strings (M1-03
  §3.6), so the key would appear in every log line and error, and in fixture URLs and file-name hashes. The
  `X-Api-Key` header is the api.data.gov-supported alternative, and it keeps URLs key-free (M1-03 §4 rule 2). The
  recorder verifies that the header works on the first call.
- **Following `pagination.next`.** Rejected. It contains an unencoded space, it is not the URL our builders would
  produce, and replay tests would lose their "only builder URLs" guarantee.
- **Per updated bill `/cosponsors?fromDateTime` + `/actions`** (plan step c). Rejected in favour of a full
  re-hydration with the `updateDateIncludingText` short-circuit:
  - the filter is on `sponsorshipDate`, so a withdrawal of an earlier cosponsorship never appears;
  - a window-filtered list cannot feed `replaceChildSet` without a read-merge;
  - text and summary changes need `/text` and `/summaries` anyway;
  - requests are equal (one page either way), and an unchanged bill costs one request.
- **Calling `/house-vote/{c}/{s}/{n}` for `votePartyTotal`.** Rejected. `/members` already carries the question
  and every identifying field, and its unpaged `results` sum to the same totals. Omitting the call halves vote
  requests. Residual risk (an incomplete `results` array) is checked by M1-08's QA against Clerk totals.
- **Re-listing the whole house-vote list every run** (≤ 3 requests per session) and diffing `updateDate`. This
  would catch corrections to any vote and would be a strong choice, but AC4 asks for newest-first termination. An
  explicit `--since` reaches older corrections.
- **A separate `votes.source = 'house_clerk'` for fallback rows.** Rejected: it creates two rows per roll call once
  house-vote recovers. One canonical key per roll call means the fallback row is upgraded in place.
- **Storing every sponsor, cosponsor and voter.** Deferred to open question 2 (roughly 20× and 48× the rows,
  and QA noise).
- **Mapping CRS summaries to versions by CRS version codes** (00 → ih/is, 07/17 → rh, 53/36 → eh, 49 → enr).
  Rejected for now: the research verifies only six codes. Nearest date is total, tolerates GPO lag, and M1-08
  can measure the mismatch rate on real data.
- **A schema change for CRS summaries** (a `summaries.bill_id`, or a separate table). Not needed: CRS rows fit the
  immutable-row model, and the "one current per version" rule yields cleanly to M3.
- **`turndown` for HTML→Markdown; `luxon` or `date-fns-tz` for Eastern time.** Rejected as new dependencies.
  CRS uses about six tags, and a whitelist converter is about 40 lines that also sanitises. Node's ICU ships the
  tz database, and `Intl` offsets cover DST.
- **Fetching bill text now.** Rejected: M3 needs text only when it summarises. M1-04 derives `text_url` and makes
  zero GovInfo requests.
- **GovInfo `BILLSTATUS-{c}{type}{n}` XML for hydration.** One GovInfo request per bill carrying actions,
  cosponsors, summaries and versions, under a 36k/hour limit. Attractive if the backfill (~13k Congress.gov
  requests, ~2.6 h) proves too slow, but its shape is unverified and the card targets Congress.gov JSON. Revisit
  in M1-08.
- **`/summaries/{c}?fromDateTime` feed for new CRS summaries.** Deferred until recording shows whether a new
  summary bumps the bill's `updateDate`. If it does not, add the feed as a second refresh signal (≈ 2 requests/day).
- **GovInfo `collections/BILLS` feed for text-only updates.** Rejected for M1: a second API and watermark. The
  budgeted `text-missing` re-check tier closes the same blind spot.
- **`sort` on member-legislation lists for early termination.** The syntax is unverified. Full paging costs about
  70–100 requests per run. Revisit after recording.
- **`skipUnchanged` / `preserve` options inside M1-02's primitives.** An equally valid home for change detection
  and carry-forward. It was not chosen because M1-02 is in testing; doing it in ingest needs only R1, an export.
- **Hydrating vote-linked bills inside the votes step.** Rejected: they are hydration tier 1, and bills run after
  votes in a full run, so titles land in the same run without a second hydration path.
- **Parallel item processing.** Rejected: the 5,000/hour bucket is the bottleneck, and sequential requests
  already saturate it.
- **One continuous term row per re-elected member.** Rejected: see §6.2. Map cycles make a continuous row claim
  districts that did not exist yet.
- **Recording a house-vote list failure as success after the Clerk probe.** Rejected: the watermark would advance
  past pages never visited, and the stop rule would then skip them forever.

## 10. Open questions for Dakota

1. **Cosponsor dates on partial rows.** Member legislation lists do not carry cosponsorship dates, so `--only bills`
   without `--hydrate` writes cosponsor rows with null `sponsored_on` and `is_original_cosponsor` until the bill
   is hydrated. Sponsor rows do get `sponsored_on` = the introduced date. Is that an acceptable reading of AC2's
   "sponsorship rows with role and dates"? The alternative is for discovery to fetch `/cosponsors` for every newly
   discovered cosponsored bill: +1 request per bill, about 2,500 for the 119th backfill (~30 min of quota), then
   about 10–30 per day.
2. **Indiana-only people rows.** I recommend storing sponsorships and vote positions only for Indiana members.
   Every null `legislator_id` is then a real resolution failure, and the tables are about 20× (sponsorships) and
   48× (positions) smaller. Non-Indiana primary sponsors stay readable in `bills.raw`. The alternative stores every
   sponsor, cosponsor and voter, so bill and vote pages could list everyone from our database, but QA would have to
   separate "not tracked" from "unresolved". Which do you want for the MVP?
3. **Where R1 lands.** Exporting `upsertReferenceRows` from `@just-us/db` (ideally as `upsertByNaturalKey`) is a
   one-line change. Fold it into M1-02 before that card merges, or let the M1-04 implementer make it on the M1-04
   branch?

---

## Addendum (orchestrator, 2026-09-27): loader contract after the M1-02 review

The M1-02 review changed the `@just-us/db` loader primitives. Implement this card against the final
contract below, which supersedes any loader assumptions in the sections above:

- Every loader takes a required `managedColumns` list; only those columns are overwritten on conflict,
  everything else keeps its stored value. A row with `undefined` for a listed column is rejected before
  any write. `managedColumnsFromPayload(payload, excludedKeys?)` derives the list from a payload.
- Unchanged rows are skipped in SQL (no write, no `updated_at` bump); every row reports
  `outcome: 'inserted' | 'updated' | 'unchanged'`, and `countUpsertOutcomes` totals them for `ingest_runs`.
- `managedColumns: []` is insert-if-absent, which is how partial `bills` rows for voted-on bills are
  created without a bespoke loader.
- `upsertByNaturalKey(executor, table, rows, { conflictTarget, managedColumns })` is exported and returns
  counts only (no ids); follow it with a SELECT when an id is needed (e.g. sessions).
- Names: the option is `managedColumns` (not `managedKeys`, not `preserveOnConflict`). `wasInserted` and
  `buildConflictUpdateAssignments` no longer exist.
- Any carry-forward logic this design added to protect hydrated columns from partial re-loads is now
  unnecessary: list only the columns the step actually knows.

---

## Addendum (orchestrator, 2026-09-27): soft deletes (M1-10)

Project convention: nothing ingested or user-supplied is hard-deleted while keeping it is an option.
Implement this card against the M1-10 loader contract (docs/design/schema.md, "Loader contract"):
- `replaceChildSet` returns `{ rows, removedCount, restoredCount }` (no `deletedCount`); stale rows are
  marked `removed_at`, reappearing rows are restored in place with outcome `restored`.
- Outcomes are `inserted | updated | unchanged | restored`; `LOAD_OUTCOMES` adds `removed`; `IngestRunCounts`
  has `restored` and `removed` fields to fill from `countUpsertOutcomes` plus the loader results.
- `removed_at` is loader-owned: never list it in `managedColumns`, never write it directly.
- Every read over a removable table (`bill_actions`, `bill_versions`, `sponsorships`, `vote_positions`,
  `votes`, `terms`, `subscriber_districts`) applies `notRemoved(table)`, including joins through a removable
  parent (a position under a removed vote is hidden). This applies to the lookup CLI's recent-activity
  queries, the QA report, and any "current terms" resolution.
- Vanished Indiana vote events (M1-06 Q4) are therefore marked, not deleted; corrected federal terms (M1-04)
  are marked and re-created rows are restored.
See the M1-10 design for details: §4.5 (scoped set replacement outside `replaceChildSet`), §4.7 (readers
that must adopt `notRemoved`), §4.9 (these addenda).

---

## Addendum (orchestrator, 2026-09-28): post-review corrections

Superseding §4.3, §4.5–4.7 and the sponsorship key spec, per the review of `card/M1-04-congress-gov`:
- A failed refresh holds the bills watermark at `utcMidnight(item.updateDate)` (the field the feed filters on), not
  `updateDateIncludingText`.
- Unordered house-vote lists are read in full and every buffered item is walked; `fetched` counts walked items.
  Ordered lists still page newest-first with the stop rule.
- The Clerk probe ends only on a 404 status; a redirect or non-XML body is a failed roll (warn, stop the probe).
- Dry runs use the nil UUID as the session sentinel.
- Cosponsor source keys are `cosponsor:{bioguide}:{sponsorshipDate}` (`:undated` until the date is known); sponsor
  keys are unchanged.
