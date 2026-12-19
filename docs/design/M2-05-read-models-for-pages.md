# M2-05 design: Read models for pages (v0.1, 2026-12-11)

Status: **proposal, awaiting design approval (Gate 1).** Card: `kanban/cards/M2-05-read-models-for-pages.md`.
Inputs: `docs/research/read-models-for-pages.md` (research), the three page notes
(`docs/design/M2-06-legislator-page.md` §4, `docs/design/M2-07-bill-page.md` §3.1, `docs/design/M2-08-vote-page.md`
§4), `docs/design/M2-04-web-scaffold.md`, `docs/design/schema.md`, and `packages/web`, `packages/db`, `packages/geo`
on `main` at `b6ab5cd`.

This card is the single data layer under the three page cards. It reconciles their three "data needed" contracts
into one module. Where a page note has to change to fit, §12 lists the change so the orchestrator can hand it on.

## 0. Verified facts

Every number below comes from the **dev** database `justus`. Queries ran through
`docker exec just_us_postgres psql -U justus -d justus` with `default_transaction_read_only = on`, on 2026-12-11.
`justus_production` was not touched. No HTTP requests were made. Research facts are cited by section rather than
repeated.

| # | Fact | Evidence |
|---|---|---|
| M1 | Page set: **162 legislators + 3,928 bills + 2,280 live votes = 6,370 pages.** There are no removed votes today. | research §1; `select count(*) from votes where removed_at is null` → 2,280 |
| M2 | **Batched reads of every page's data take ≈ 2.5 s in total.** The timings are psql `\timing` and include transfer to the client. Bills with sponsor JSON: 179 ms. Actions (26k rows): 82 ms. Versions: 35 ms. Official summaries: 43 ms. Bill sponsorships: 23 ms. Votes with tie-break JSON: 119 ms. **Positions with seat-at-vote and other-chamber check (61,646 rows): 1,745 ms.** Legislator top-10-per-role sponsorships: 35 ms. Legislator top-20 votes with totals: 211 ms. Legislators and terms: 7 ms. | the §5 query shapes in keyed-free (all) form, run once each in one psql session |
| M3 | The positions query spends ≈ 550 ms before its first row (`jit = on` on dev). The plan is two hash joins plus a memoised lateral seat lookup: 5,640 misses and 56,006 hits over 61,646 rows. | `EXPLAIN (ANALYZE, BUFFERS)`; `show jit` → `on` |
| M4 | Text volume the build holds in memory: current official summary bodies 2.48 M chars, action descriptions 2.01 M, bill titles 0.28 M, vote descriptions plus documents 0.53 M. | `sum(length(...))` |
| M5 | Federal `bills.raw->'sponsors'->0` keys: `bioguideId, firstName, lastName, fullName, party, state, url, isByRequest` on all 2,993 rows; `middleName` on 820; `district` on 2,263. `raw->'cosponsors'` is absent on 215 bills, including `hr-1-119`. | `jsonb_object_keys` group-by |
| M6 | Federal legislators have `source = 'congress_gov'` and `source_id` = the bioguide id (`C001072` → `andre-carson`). So `legislators_source_source_id_unique` resolves a raw sponsor to a slug. | `select source, source_id, slug from legislators where level='federal'` |
| M7 | `votes.raw->'roll_call_vote'->'tie_breaker'` is an object on all 915 Senate votes. It is `{"by_whom":"","tie_breaker_vote":""}` when there was no tie, and `"Yea"` on all 8 tie-breaks. No `"Nay"` occurs. | `jsonb_typeof` group-by; filtered select |
| M8 | Every `legislative_sessions.identifier` matches `^[a-z0-9]+$`. | count of non-matching = 0 |
| M9 | `andy-zay` has **6** live vote positions, not 0 (research §3.1 line "0 positions" is wrong; M2-06 D3 is right). He has no terms. | M2-06 D3, re-checked by the M2-06 designer |
| M10 | The geo test-data builders (`insertTestLegislator`, `insertTestTerm`, `insertTestBill`, `replaceTestSponsorships`, `insertTestVote`, `replaceTestVotePositions`, `removeTestVote`, `removeTestTerm`, `findDistrictId`, `findSessionId`) live in `packages/geo/src/testing/lookup-test-data.ts`. That file is not exported from `@just-us/geo`, and `packages/web` does not depend on geo. | `packages/geo/package.json` exports `.` only |
| M11 | `truncateAllTables` runs before every test and truncates the seeded districts and sessions too. Integration tests that need them call `seedAll(db)` themselves; the ingest QA tests do this. | `packages/db/src/testing/use-test-database.ts`; `ingest/src/qa/*.integration.test.ts` |
| M12 | `createRecordingDatabase(pool)` exists in `packages/db/src/testing/recording-database.ts`. It records SQL text only, not parameters, and is not exported from `@just-us/db/testing`. | file read |
| M13 | Ingest stores an unrecognised Indiana sponsorship role as-is and reports `unknown-sponsorship-role` to QA. It is not dropped. | `packages/ingest/src/indiana/map/map-bill.ts:281-290` |
| M14 | `ingest_runs` (used by the freshness footer) has only `ingest_runs_scope_idx (scope, started_at desc)`. | `packages/db/src/schema/operations.ts:38` |

## 1. Context and scope

This card delivers the typed, read-only queries that turn the database into the three page view models. It also
delivers the shared route module the pages link through, and the enumeration contract for the static build:

1. `readLegislatorPages`, `readBillPages`, `readVotePages`: one batched read per page type. Each returns every page's
   view model, or only the selected keys.
2. `readSitePages`: the three reads above in **one `repeatable read, read only` transaction**, so every link one page
   makes resolves to a page the same build emits. `getSitePages()` memoises it per build process.
3. `site-routes.ts` and `route-patterns.ts`: `legislatorPath`, `billPath`, `votePath`, the Astro route parameters,
   the built-path patterns, and `isPageTypeBuilt`. These are written once here, so the three page cards do not
   each edit one shared file in parallel.
4. Shared integration-test builders in `@just-us/db/testing`, and a read-model scenario the page cards' build tests
   reuse.
5. The query-plan test ("every query has an index to use") and an enumeration measurement script.

**Non-goals.**
- No pages, templates, page models, copy or `PAGE_TYPES` rows. M2-06, M2-07 and M2-08 own those.
- No date formatting helpers (see §12.5).
- No schema change, no migration, no new index (§3.6).
- No consolidation with geo's `recent-activity.ts`. It serves the runtime lookup per legislator and stays as it is
  (§11, A4).
- No sampling knob for `just check` (§6.3).
- No new dependency.

## 2. Module layout

All new code is in `packages/web`, except the test builders, which move to `@just-us/db/testing`. The plan allows
either `packages/web` or a new package; §11 A1 says why this design uses `packages/web`.

The layering follows the repo's edge/core split:
- **query** (edge): Drizzle `select`s that return typed rows;
- **assemble** (pure): rows → view models;
- **read**: query then assemble;
- **site**: the three reads in one snapshot.

```
packages/web/src/server/read-models/
  view-primitives.ts                 IsoDate, IsoInstant, toIsoInstant
  route-keys.ts                      BillRouteKey, VoteRouteKey, VoteSourceKey, BillReference (data only, no URLs)
  page-selection.ts                  PageSelection<Key>, ALL_PAGES
  any-of.ts                          anyOf(column, ids): `column = any($ids::uuid[])`, one SQL text for 1 or 10,000 ids
  group-rows.ts                      groupRowsBy(rows, key): ReadonlyMap (pure)
  sponsorship-roles.ts               SPONSORSHIP_ROLES, SponsorshipRole, parseSponsorshipRole (throws on unknown)
  legislator-page-limits.ts          LEGISLATOR_PAGE_LIMITS {10, 20}, assertLegislatorPageLimits
  legislator-page-view.ts            LegislatorPageView and children (types)
  query-legislator-page-rows.ts      the 4 legislator queries → LegislatorPageRows
  assemble-legislator-page-views.ts  pure: LegislatorPageRows → LegislatorPageView[]
  read-legislator-pages.ts           readLegislatorPages = assemble ∘ query
  bill-page-view.ts                  BillPageView and children (types)
  federal-bill-sponsor.ts            zod for raw.sponsors[0] / raw.cosponsors (recorded shapes); parseFederalSponsor
  official-summary-candidates.ts     OFFICIAL_SUMMARY_GENERATORS, compareOfficialSummaryCandidates, zod for crs structured
  bill-version-links.ts              zod for bill_versions.links → readonly { mediaType, url }[]
  query-bill-page-rows.ts            the 6 bill queries → BillPageRows
  assemble-bill-page-views.ts        pure
  read-bill-pages.ts
  vote-page-view.ts                  VotePageView, VotePositionView, VoteTieBreaker (types)
  senate-tie-breaker.ts              zod for raw tie_breaker; parseSenateTieBreaker
  vote-documents.ts                  zod for votes.documents (jsonb boundary)
  query-vote-page-rows.ts            the 2 vote queries → VotePageRows
  assemble-vote-page-views.ts        pure
  read-vote-pages.ts
  read-site-pages.ts                 SitePages; readSitePages(database, limits): one repeatable-read read-only transaction
  removal-coverage.ts                REMOVAL_FILTERED_TABLES: every public removable table → where it is filtered
  *.test.ts                          unit: assemblers on recorded rows, zod parsers on recorded JSON, comparators, limits
  read-legislator-pages.integration.test.ts
  read-bill-pages.integration.test.ts
  read-vote-pages.integration.test.ts
  read-site-pages.integration.test.ts  enumeration = table counts, link closure, constant query count, snapshot, reader role
  query-plans.integration.test.ts      the index AC (§10.2)
  fixtures/rows/*.json               recorded query rows from dev (§10.3)
  fixtures/stored-json/*.json        recorded jsonb values: raw sponsors, cosponsors, tie-breakers, structured, links
packages/web/src/server/
  site-pages.ts                      getSitePages(): memoised per process, like getBuildDatabase
  route-patterns.ts                  SLUG_PATTERN_SOURCE, LEGISLATOR_/BILL_/VOTE_BUILT_PATH_PATTERN (constants; no imports)
  site-routes.ts                     legislatorPath, billPath, votePath, toBillRouteParameters, toVoteRouteParameters,
                                     isPageTypeBuilt, assertDistinctRoutePaths
  site-routes.test.ts
  errors.ts                          (delta) WEB_STORED_DATA_INVALID, WEB_ROUTE_KEY_INVALID
packages/web/src/testing/
  read-model-scenario.ts             insertReadModelScenario(db): a small coherent world on top of seedAll (§10.4)
packages/web/scripts/
  record-read-model-fixtures.ts      `just web-record-read-model-fixtures`: dev only, reader role, writes fixtures/
  measure-site-enumeration.ts        `just web-enumeration`: counts per type, read time, heap; the AC evidence
packages/db/src/testing/
  test-rows.ts                       (moved from geo + extended) generic row builders; exported from @just-us/db/testing
  recording-database.ts              (delta) also records parameters; exported from @just-us/db/testing
packages/geo/src/testing/lookup-test-data.ts   (delta) re-exports the moved builders; keeps roster and snapshot helpers
justfile                             (delta) web-record-read-model-fixtures, web-enumeration
```

`route-patterns.ts` exists so that `page-types.ts` (whose `PAGE_TYPES` rows need the patterns) and `site-routes.ts`
(whose `isPageTypeBuilt` reads `PAGE_TYPES`) do not import each other.

## 3. Public interfaces

### 3.1 Primitives, route keys, selection

```ts
// view-primitives.ts
/** 'YYYY-MM-DD': a Postgres `date`, as Drizzle returns it (string mode). Never a Date: no time zone can shift it. */
export type IsoDate = string;
/** 'YYYY-MM-DDTHH:mm:ss.sssZ': a `timestamptz` through Date.prototype.toISOString(). Views stay plain JSON. */
export type IsoInstant = string;
export function toIsoInstant(instant: Date): IsoInstant;

// route-keys.ts
import type { Chamber, GovernmentLevel, SourceSystem } from '@just-us/db';

/** The natural key of a bill page (M2-07 §3.1). Unique in practice; site-routes asserts it per build. */
export interface BillRouteKey {
  readonly level: GovernmentLevel;
  readonly sessionIdentifier: string;   // legislative_sessions.identifier: '119' | '2026'
  readonly billType: string;            // bills.bill_type: 'hr' | 'hb' | 'sjr'
  readonly number: number;              // bills.number
}

/** The natural key of a roll-call page (M2-08 §3.1). Read from columns; never parsed from source_id except the hash fallback. */
export interface VoteRouteKey {
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;
  readonly sessionIdentifier: string;
  readonly congressSession: number | null;   // federal 1 | 2; Indiana null
  readonly rollCallNumber: number | null;    // null only for an Indiana hash-key vote (none today)
  readonly sourceId: string;
}

/** The stored natural id of a vote (votes_source_source_id_unique). Selects pages; never appears in a URL. */
export interface VoteSourceKey {
  readonly source: SourceSystem;
  readonly sourceId: string;
}

/** A bill as other pages mention it. */
export interface BillReference {
  readonly routeKey: BillRouteKey;
  readonly slug: string;                // bills.slug, kept for fixture names and in case Q1 picks flat routes
  readonly identifier: string;          // 'H.R. 1' | 'HB 1001'
  readonly title: string;
}

// page-selection.ts
/** Which pages a read returns. 'keys' exists for fixture recording and tests; the build always reads 'all'. */
export type PageSelection<Key> =
  | { readonly kind: 'all' }
  | { readonly kind: 'keys'; readonly keys: readonly Key[] };
export const ALL_PAGES = { kind: 'all' } as const;
```

Selection keys: a legislator by `legislators.slug`, a bill by `bills.slug` (both unique indexes), and a vote by
`VoteSourceKey`. Output order is canonical (§5) whatever the key order. Keys that match nothing are simply absent;
the fixture recorder treats that as an error.

### 3.2 Legislator page

This is M2-06 §4.2 verbatim, plus the route-key fields marked `// M2-05:`.

```ts
// legislator-page-limits.ts
export interface LegislatorPageLimits { readonly sponsorshipsPerRole: number; readonly recentVotes: number }
/** M2-06 Q4's recommendation. The page model imports this to check the reader kept its contract. */
export const LEGISLATOR_PAGE_LIMITS = { sponsorshipsPerRole: 10, recentVotes: 20 } as const satisfies LegislatorPageLimits;
export const MAX_LEGISLATOR_PAGE_LIST_LENGTH = 50;
/** RangeError unless both are integers in 1..MAX (a programmer error, like geo's assertActivityLimit). */
export function assertLegislatorPageLimits(limits: LegislatorPageLimits): void;

// sponsorship-roles.ts
export const SPONSORSHIP_ROLES = ['sponsor', 'cosponsor', 'author', 'coauthor'] as const;
export type SponsorshipRole = (typeof SPONSORSHIP_ROLES)[number];
/** Narrows sponsorships.role. Any other value throws WebStoredDataInvalidError naming the bill and the role (M13). */
export function parseSponsorshipRole(stored: string, location: StoredValueLocation): SponsorshipRole;

// legislator-page-view.ts
export interface LegislatorPageView {
  readonly slug: string;                       // the route key
  readonly displayName: string;
  readonly level: GovernmentLevel;
  readonly party: string | null;               // legislators.party
  readonly websiteUrl: string | null;          // as stored
  readonly terms: readonly LegislatorTermView[];          // live terms, start_on desc; may be empty (andy-zay)
  readonly sponsorships: readonly SponsorshipRoleView[];  // one entry per role with ≥ 1 live, non-withdrawn row
  readonly voteTotal: number;                  // live positions on live votes
  readonly recentVotes: readonly RecentVoteView[];        // ≤ limits.recentVotes, newest first
}

export interface LegislatorTermView {
  readonly chamber: Chamber;
  readonly party: string | null;
  readonly startOn: IsoDate;
  readonly endOn: IsoDate | null;              // inclusive; null = open
  readonly district: { readonly code: string; readonly name: string; readonly number: number | null };
}

export interface SponsorshipRoleView {
  readonly role: SponsorshipRole;
  readonly total: number;                      // live, not withdrawn, all sessions
  readonly recent: readonly SponsoredBillView[];          // ≤ limits.sponsorshipsPerRole
}

export interface SponsoredBillView {
  readonly billRouteKey: BillRouteKey;         // M2-05: for billPath
  readonly billSlug: string;
  readonly billIdentifier: string;
  readonly billTitle: string;
  readonly sessionName: string;
  readonly activityOn: IsoDate | null;         // sponsored_on, else introduced_on
  readonly activityBasis: 'sponsored' | 'introduced' | null;  // null exactly when activityOn is null
}

export interface RecentVoteView {
  readonly voteRouteKey: VoteRouteKey;         // M2-05: structured, was `string` in M2-06 §4.2
  readonly votedOn: IsoDate;
  readonly chamber: Chamber;
  readonly question: string;
  readonly description: string | null;         // untruncated
  readonly result: string;
  readonly passed: boolean | null;
  readonly option: VoteOption;
  readonly rawOption: string;
  readonly bill: BillReference | null;         // M2-05: BillReference adds routeKey to M2-06's {slug, identifier, title}
}

// read-legislator-pages.ts
/**
 * Every row of `legislators` (active or not, with or without terms), ordered by slug, or only the selected slugs.
 * Never filtered by is_active, level or activity (M2-06 §4.1). Four queries regardless of how many legislators.
 */
export function readLegislatorPages(
  executor: DatabaseExecutor,
  limits: LegislatorPageLimits = LEGISLATOR_PAGE_LIMITS,
  selection: PageSelection<string> = ALL_PAGES,
): Promise<readonly LegislatorPageView[]>;
```

### 3.3 Bill page

This is M2-07 §3.1, plus the changes marked `// M2-05:`.

```ts
// bill-page-view.ts
export interface BillPageView {
  readonly routeKey: BillRouteKey;
  readonly slug: string;                                   // M2-05: added
  readonly identifier: string;
  readonly chamberOfOrigin: Chamber;
  readonly sessionName: string;
  readonly title: string;
  readonly officialTitle: string | null;
  readonly introducedOn: IsoDate | null;
  readonly latestAction: { readonly actedOn: IsoDate; readonly description: string } | null;
  readonly officialPageUrl: string | null;                 // bills.source_url
  readonly federalSponsor: FederalSponsorView | null;      // federal only; raw.sponsors[0]
  readonly federalCosponsorCount: number | null;           // federal: raw.cosponsors.count, 0 when absent (M5); Indiana null
  readonly sponsorships: readonly BillSponsorshipView[];   // M2-05: renamed from SponsorshipView; live, withdrawn included
  readonly actions: readonly BillActionView[];             // live; sequence order (the page model reorders)
  readonly versions: readonly BillVersionView[];           // live; sequence order
  readonly rollCalls: readonly BillRollCallView[];         // live votes on this bill, newest first
  /** Ordered best-first by compareOfficialSummaryCandidates; [0] is the current official summary when one exists. */
  readonly officialSummaryCandidates: readonly OfficialSummaryCandidate[];
}

export interface FederalSponsorView {
  readonly bioguideId: string;
  readonly firstName: string;
  readonly middleName: string | null;
  readonly lastName: string;
  readonly partyCode: string;
  readonly stateCode: string;
  readonly district: number | null;
  /** M2-05: bills.chamber === 'house'. A member introduces bills in their own chamber, so no name parsing. */
  readonly isHouseMember: boolean;
  readonly legislatorSlug: string | null;                  // ours when legislators(source congress_gov, source_id = bioguideId)
}

export interface BillSponsorshipView {
  readonly role: SponsorshipRole;                          // M2-05: closed (was string); unknown → thrown (§7)
  readonly isPrimary: boolean;
  readonly chamber: Chamber | null;
  readonly sponsorName: string;
  readonly sponsoredOn: IsoDate | null;
  readonly withdrawnOn: IsoDate | null;
  readonly isOriginalCosponsor: boolean | null;
  readonly legislator: {
    readonly slug: string; readonly displayName: string; readonly familyName: string | null; readonly party: string | null;
  } | null;                                                // null when legislator_id is null
}

export interface BillActionView {
  readonly sequence: number; readonly actedOn: IsoDate; readonly actedAt: IsoInstant | null;
  readonly chamber: Chamber | null; readonly description: string; readonly classification: readonly string[];
}

export interface BillVersionView {
  readonly sourceKey: string; readonly sequence: number; readonly name: string; readonly publishedOn: IsoDate | null;
  readonly links: readonly { readonly mediaType: string; readonly url: string }[];   // never text_url (M2-07 §0.4)
}

export interface BillRollCallView {
  readonly voteRouteKey: VoteRouteKey;                     // M2-05: the shared type, same fields as M2-07's inline one
  readonly votedOn: IsoDate; readonly votedAt: IsoInstant | null;
  readonly question: string; readonly amendmentNumber: string | null; readonly description: string | null;
  readonly result: string; readonly passed: boolean | null;
  readonly yesCount: number; readonly noCount: number; readonly presentCount: number; readonly notVotingCount: number;
}

export interface OfficialSummaryCandidate {
  readonly generator: SummaryGenerator;                    // full enum: the page guard re-checks (M2-07 §4.4)
  readonly model: string | null;
  readonly promptVersion: string | null;
  readonly isCurrent: boolean;
  readonly headline: string;
  readonly bodyMarkdown: string;
  readonly versionSourceKey: string;
  readonly versionName: string;
  readonly versionSequence: number;
  readonly crsActionDate: IsoDate | null;                  // structured.actionDate, crs rows only, zod-parsed
  readonly generatedAt: IsoInstant;
}

// official-summary-candidates.ts
/** The generators whose text is official. The SQL filter and the tests both read this constant. */
export const OFFICIAL_SUMMARY_GENERATORS = ['crs', 'lsa'] as const satisfies readonly SummaryGenerator[];
/**
 * Best first: crsActionDate desc (nulls last), generatedAt desc, versionSequence desc, versionSourceKey asc.
 * The last two keys only make the order total. M2-07's selectOfficialSummary takes [0], and
 * otherSummaryCount = length − 1.
 */
export function compareOfficialSummaryCandidates(left: OfficialSummaryCandidate, right: OfficialSummaryCandidate): number;

// read-bill-pages.ts
/** Every row of `bills` (no filter: bills are never removed), ordered by level, session, type, number, slug. Six queries. */
export function readBillPages(
  executor: DatabaseExecutor,
  selection: PageSelection<string> = ALL_PAGES,
): Promise<readonly BillPageView[]>;
```

### 3.4 Vote page

This is M2-08 §4.1, renamed so that every read model is a `…PageView` and every page model a `…PageModel` (§12.3).

```ts
// vote-page-view.ts
export interface VotePageView {                            // M2-08's VotePageData
  readonly routeKey: VoteRouteKey;                         // M2-08's `identity`
  readonly source: SourceSystem;
  readonly sessionName: string;
  readonly votedOn: IsoDate;
  readonly votedAt: IsoInstant | null;                     // M2-05: ISO string, not Date
  readonly question: string;
  readonly motionKind: string | null;
  readonly description: string | null;
  readonly result: string;
  readonly passed: boolean | null;
  readonly majorityRequirement: string | null;
  readonly counts: { readonly yes: number; readonly no: number; readonly present: number; readonly notVoting: number };
  readonly tieBreaker: VoteTieBreaker | null;              // senate_gov only (M7)
  readonly bill: BillReference | null;
  readonly amendmentNumber: string | null;
  readonly documents: readonly VoteDocument[];             // zod-parsed jsonb, file order
  readonly sourceUrl: string | null;
  /** Live positions as stored: Indiana's whole chamber, or Indiana's delegation only for federal votes (§5.3). */
  readonly positions: readonly VotePositionView[];
}

export interface VoteTieBreaker { readonly byWhom: string; readonly option: 'yes' | 'no' }

export interface VotePositionView {                        // M2-08's VotePositionData
  readonly voterKey: string;
  readonly voterName: string;
  readonly option: VoteOption;
  readonly rawOption: string;
  readonly positionParty: string | null;                   // vote_positions.party (null for every Indiana row)
  readonly legislator: {
    readonly slug: string; readonly displayName: string;
    readonly givenName: string | null; readonly familyName: string | null; readonly party: string | null;
  } | null;
  /** The live term in THIS vote's chamber covering voted_on: party for Indiana positions comes from here. */
  readonly seatAtVote: { readonly districtNumber: number | null; readonly termParty: string | null } | null;
  /** A live term in the OTHER chamber covers voted_on: M2-08's wrong-Johnson guard (M2-08 F6). */
  readonly seatedInOtherChamberAtVote: boolean;
}

// read-vote-pages.ts
/** Every live vote (notRemoved), ordered by level, session, chamber, congress session, roll call, source id. Two queries. */
export function readVotePages(
  executor: DatabaseExecutor,
  selection: PageSelection<VoteSourceKey> = ALL_PAGES,
): Promise<readonly VotePageView[]>;
```

### 3.5 The site snapshot, routes and errors

```ts
// read-models/read-site-pages.ts
export interface SitePages {
  readonly legislators: readonly LegislatorPageView[];
  readonly bills: readonly BillPageView[];
  readonly votes: readonly VotePageView[];
}
/**
 * The three reads in one `repeatable read, read only` transaction, so every page sees the same snapshot and
 * every legislator, bill or vote a view references is in the same SitePages (link closure). Call it with a root
 * database, not inside a transaction: in a nested call Drizzle opens a savepoint and the isolation setting has no
 * effect. 13 statements, whatever the data size.
 */
export function readSitePages(database: DatabaseExecutor, limits: LegislatorPageLimits): Promise<SitePages>;

// server/site-pages.ts
/** Memoised per process, like getBuildDatabase(). Each page route's getStaticPaths awaits it. A failure is not retried. */
export function getSitePages(): Promise<SitePages>;

// server/route-patterns.ts (constants only; imported by page-types.ts and site-routes.ts)
export const SLUG_PATTERN_SOURCE = '[a-z0-9]+(?:-[a-z0-9]+)*';
export const SESSION_IDENTIFIER_PATTERN_SOURCE = '[a-z0-9]+';
export const LEGISLATOR_BUILT_PATH_PATTERN = /^legislators\/[a-z0-9]+(?:-[a-z0-9]+)*\/index\.html$/;
export const BILL_BUILT_PATH_PATTERN = /^bills\/(?:us|in)\/[a-z0-9]+\/[a-z]+\/[1-9]\d*\/index\.html$/;          // M2-07 §3.2
export const VOTE_BUILT_PATH_PATTERN =
  /^votes\/(?:us\/\d+\/[12]\/(?:house|senate)\/\d+|in\/[a-z0-9]+\/(?:house|senate)\/(?:\d+|h-[0-9a-f]{16}))\/index\.html$/; // M2-08 §3.1

// server/site-routes.ts
export const LINKABLE_PAGE_TYPES = { legislator: 'legislator', bill: 'bill', vote: 'vote' } as const;
export type LinkablePageType = (typeof LINKABLE_PAGE_TYPES)[keyof typeof LINKABLE_PAGE_TYPES];
export const JURISDICTION_SEGMENTS = { federal: 'us', state: 'in' } as const satisfies Record<GovernmentLevel, string>;

/** '/legislators/todd-young'. Throws WebRouteKeyInvalidError outside SLUG_PATTERN_SOURCE. */
export function legislatorPath(slug: string): `/legislators/${string}`;
/** '/bills/us/119/hr/1' | '/bills/in/2026/hb/1001' (M2-07 §3.2 rules). Throws WebRouteKeyInvalidError. */
export function billPath(key: BillRouteKey): `/bills/${string}`;
export function toBillRouteParameters(key: BillRouteKey):
  { readonly jurisdiction: 'us' | 'in'; readonly session: string; readonly type: string; readonly number: string };
/** '/votes/us/119/2/senate/244' | '/votes/in/2026/senate/231' | '/votes/in/2026/house/h-<16 hex>' (M2-08 §3.1 rules). */
export function votePath(key: VoteRouteKey): `/votes/${string}`;
/** The `[...vote]` rest parameter: 'us/119/2/senate/244'. */
export function toVoteRouteParameters(key: VoteRouteKey): { readonly vote: string };
/** True when PAGE_TYPES has a row for the type (M2-06 §3.2 link gating; any merge order of M2-06/07/08 works). */
export function isPageTypeBuilt(pageType: LinkablePageType): boolean;
/** Throws WebRouteKeyInvalidError naming both keys when two pages of one type share a path (keys are unique only in practice). */
export function assertDistinctRoutePaths(pageType: LinkablePageType, paths: readonly { readonly path: string; readonly describe: string }[]): void;

// server/errors.ts (delta)
export const WEB_ERROR_CODES = {
  // …existing four…
  WEB_STORED_DATA_INVALID: 'WEB_STORED_DATA_INVALID',
  WEB_ROUTE_KEY_INVALID: 'WEB_ROUTE_KEY_INVALID',
} as const;

/** Where a stored value came from: enough to find the row, never the value of a large field. */
export interface StoredValueLocation {
  readonly table: string;             // 'bills'
  readonly naturalKey: string;        // 'hr-1-119' | 'senate_gov 119-2-00009' | 'hb-1001-2026 author:ocd-person/…'
  readonly column: string;            // "raw->'sponsors'->0" | 'role'
}

/** A stored value the read model cannot type: a jsonb shape that fails its zod schema, or a closed-vocabulary miss. */
export class WebStoredDataInvalidError extends JustUsError<typeof WEB_ERROR_CODES.WEB_STORED_DATA_INVALID> {
  readonly location: StoredValueLocation;
  constructor(location: StoredValueLocation, problem: string, cause?: unknown);  // problem: zod issue paths/codes, not values
}

/** A route key that cannot form a path, or two pages of one type on one path. Context: { pageType, key, problem }. */
export class WebRouteKeyInvalidError extends JustUsError<typeof WEB_ERROR_CODES.WEB_ROUTE_KEY_INVALID> {
  readonly pageType: LinkablePageType;
  constructor(pageType: LinkablePageType, key: string, problem: string);
}
```

**Which consumer types are produced directly.** All three are produced directly:
- `LegislatorPageView` exactly as M2-06 §4.2, plus `billRouteKey` and with the `voteRouteKey`/`bill` types widened.
- `BillPageView` exactly as M2-07 §3.1, plus `slug`, with `SponsorshipView` renamed `BillSponsorshipView` and `role`
  narrowed.
- `VotePageView` is M2-08's `VotePageData` under the uniform name.

No page needs a mapping layer between the read model and its page model. The page models (`toLegislatorPageModel`,
`toBillPageModel`, `toVotePageModel`) consume these types as they are.

### 3.6 Schema changes

**None.**
- `votes.session_id` stays unindexed because no read filters votes by session. Votes are reached by `id` (pkey),
  `(source, source_id)` (unique), `bill_id` (`votes_bill_idx`), or through positions. `legislative_sessions` is only
  joined by its primary key.
- No `votes.slug` column: the route key is a pure function of natural-key columns (M2-08 A2).
- Tie-breaks stay in `raw` (M2-08 Q3).

### 3.7 Test-support changes in `@just-us/db/testing` (not schema)

- `test-rows.ts`: the ten builders of M10 move here unchanged. geo's `lookup-test-data.ts` re-exports them, so geo
  tests do not change. The builders gain optional fields the read models need:
  - legislator: `source`, `sourceId`, `givenName`, `familyName`, `websiteUrl`;
  - bill: `raw`, `officialTitle`, `sourceUrl`, `latestActionText`;
  - sponsorship: `chamber`, `isOriginalCosponsor`;
  - vote: `source`, `congressSession`, the four counts, `documents`, `raw`, `motionKind`, `description`, `passed`,
    `majorityRequirement`, `amendmentNumber`, `sourceUrl`;
  - position: `party`, `rawOption`.

  New builders:
  - `replaceTestBillActions` and `replaceTestBillVersions`, through `replaceChildSet`, so removal goes through the
    loader as the M10 builders already do;
  - `insertTestSummary`.

  Every new optional field defaults to today's value, so existing callers are unaffected.
- `recording-database.ts`: `logQuery(query, params)` records `{ sql, params }`. It is exported from the testing entry
  point, for the plan test and the statement-count test.

## 4. Data flow

### 4.1 Static build (`just web-build`)

1. Astro runs each page route's `getStaticPaths` once (M2-06/07/08). Each one awaits `getSitePages()`.
2. The first call runs `readSitePages(await getBuildDatabase(), LEGISLATOR_PAGE_LIMITS)`. Later calls in the same
   process get the same promise.
3. `readSitePages` opens `begin isolation level repeatable read read only` on one pooled connection and runs, in
   order:
   - the legislator queries L1–L4;
   - the bill queries B1–B6;
   - the vote queries V1–V2.

   Each child query receives the root ids of its own type. That is 12 selects plus begin and commit. All of them
   run on one connection, so the pool of 4 is never the limit.
4. The pure assemblers group child rows by parent id (`groupRowsBy`) and build frozen views in canonical order:
   - they parse jsonb with zod, throwing `WEB_STORED_DATA_INVALID`;
   - they narrow roles, throwing on an unknown role;
   - they convert `Date` to ISO.
5. Each route maps views to `{ params, props: { view } }`:
   - legislators: `{ slug }`;
   - bills: `toBillRouteParameters(view.routeKey)`;
   - votes: `toVoteRouteParameters(view.routeKey)`.

   Each route also calls `assertDistinctRoutePaths`. Page models are built from props. Templates never query.
6. After the transaction the memoised `SitePages` holds every view: an estimated 50–150 MB of heap from M2 and M4.
   The spike measures it (§6.2).

### 4.2 Fixture recording and tests

- `just web-record-read-model-fixtures` calls the `query…Rows` functions with `{ kind: 'keys', keys }` for the §10.3
  keys, as the reader role on dev.
- The page cards' recorders call `read…Pages(db, …, { kind: 'keys', keys })`.
- Integration tests call both modes against `insertReadModelScenario`.

### 4.3 Incremental / `--since`

Not applicable. Every build reads the whole database. There is no watermark and no partial build (M2-04 §6).

## 5. Queries

Rules applied to every query:
- `notRemoved` is applied to every removable table on the join path: `terms`, `sponsorships`, `votes`,
  `vote_positions`, `bill_actions`, `bill_versions`. `summaries` is reached only through a live `bill_versions` row.
- **Tables without `removed_at`** are `legislators`, `bills`, `districts`, `legislative_sessions`, `summaries` and
  `legislator_identifiers`. They are never filtered for removal. Legislators and bills are never removed (legislators
  are marked inactive instead). Summaries are hidden through their version and superseded through `is_current`.
  Districts and sessions are reference data.
- `removal-coverage.ts` pins this as a `satisfies Record<PublicRemovableTableName, …>` map, so a new removable public
  table fails compilation until a read accounts for it (§10.1).
- Root queries filter by the selection (`= any($keys)`) in keyed mode and have no key filter in `all` mode.
- **Child queries are one SQL text in both modes.** They filter with `anyOf(parent_id, $ids)` →
  `parent_id = any($1::uuid[])`. The plan test (§10.2) proves the index on exactly the SQL the build sends.
- Every `order by` ends on a unique key, so output is deterministic and rebuilds are byte-identical.

Index names are the live ones (research §2). "Research row" refers to research §4's EXPLAIN table, which ran these
shapes keyed to one parent as `justus_web` with default planner settings.

### 5.1 Legislators

| Id | Query (abridged; Drizzle, with `sql` for windows) | Index used (keyed) | Research row |
|---|---|---|---|
| L1 | `select id, slug, display_name, level, party, website_url from legislators [where slug = any($slugs)] order by slug` | `legislators_slug_unique` | L1 |
| L2 | `select t.legislator_id, t.chamber, t.party, t.start_on, t.end_on, d.code, d.name, d.number from terms t join districts d on d.id = t.district_id where t.legislator_id = any($ids) and t.removed_at is null order by t.legislator_id, t.start_on desc, d.code, d.cycle` | `terms_legislator_id_district_id_start_on_unique` (prefix), `districts_pkey` | L2 |
| L3 | `select * from (select sp.legislator_id, sp.role, count(*) over w_role as role_total, row_number() over (w_role order by coalesce(sp.sponsored_on, b.introduced_on) desc nulls last, b.latest_action_on desc nulls last, b.identifier, b.slug, sp.source_key) as rank_in_role, sp.sponsored_on, b.introduced_on, b.slug, b.level, s.identifier as session_identifier, b.bill_type, b.number, b.identifier, b.title, s.name as session_name from sponsorships sp join bills b on b.id = sp.bill_id join legislative_sessions s on s.id = b.session_id where sp.legislator_id = any($ids) and sp.removed_at is null and sp.withdrawn_on is null window w_role as (partition by sp.legislator_id, sp.role)) r where rank_in_role <= $perRole order by legislator_id, role, rank_in_role` | `sponsorships_legislator_idx`, `bills_pkey`, `legislative_sessions_pkey` | L3 |
| L4 | `select * from (select p.legislator_id, count(*) over (partition by p.legislator_id) as vote_total, row_number() over (partition by p.legislator_id order by v.voted_on desc, v.voted_at desc nulls last, v.roll_call_number desc nulls last, v.source_id, p.voter_key) as recency_rank, v.level, v.chamber, vs.identifier, v.congress_session, v.roll_call_number, v.source_id, v.voted_on, v.question, v.description, v.result, v.passed, p.option, p.raw_option, b.slug, b.level as bill_level, bs.identifier as bill_session, b.bill_type, b.number, b.identifier as bill_identifier, b.title from vote_positions p join votes v on v.id = p.vote_id and v.removed_at is null join legislative_sessions vs on vs.id = v.session_id left join bills b on b.id = v.bill_id left join legislative_sessions bs on bs.id = b.session_id where p.legislator_id = any($ids) and p.removed_at is null) r where recency_rank <= $recentVotes order by legislator_id, recency_rank` | `vote_positions_legislator_idx`, `votes_pkey`, `bills_pkey`, `legislative_sessions_pkey` | L4 (window form scans a legislator's ≤ 915 positions instead of walking `votes_date_idx`; 211 ms for all 162, M2) |

- The L3 ordering matches geo's `listRecentSponsorships`. The L4 ordering matches `listRecentVotePositions`, as M2-06
  §4.2 asks.
- `role_total` and `vote_total` give M2-06's totals without extra queries.
- `activityBasis` is `'sponsored'` when `sponsored_on` is set, else `'introduced'` when `introduced_on` is set, else
  null.

### 5.2 Bills

| Id | Query (abridged) | Index used (keyed) | Research row |
|---|---|---|---|
| B1 | `select b.id, b.slug, b.level, s.identifier, s.name, b.bill_type, b.number, b.identifier, b.chamber, b.title, b.official_title, b.introduced_on, b.latest_action_on, b.latest_action_text, b.source_url, case when b.level = 'federal' then b.raw -> 'sponsors' -> 0 end as raw_sponsor, case when b.level = 'federal' then b.raw -> 'cosponsors' end as raw_cosponsors, sl.slug as federal_sponsor_slug from bills b join legislative_sessions s on s.id = b.session_id left join legislators sl on b.level = 'federal' and sl.source = 'congress_gov' and sl.source_id = b.raw -> 'sponsors' -> 0 ->> 'bioguideId' [where b.slug = any($slugs)] order by b.level, s.identifier, b.bill_type, b.number, b.slug` | `bills_slug_unique`, `legislative_sessions_pkey`, `legislators_source_source_id_unique` | B1 |
| B2 | `select bill_id, sequence, acted_on, acted_at, chamber, description, classification from bill_actions where bill_id = any($ids) and removed_at is null order by bill_id, sequence, source_key` | `bill_actions_bill_id_source_key_unique` (prefix) | B2 |
| B3 | `select bill_id, source_key, sequence, name, published_on, links from bill_versions where bill_id = any($ids) and removed_at is null order by bill_id, sequence, source_key`. `text_url` is never selected. | `bill_versions_bill_id_source_key_unique` (prefix) | B3 |
| B4 | `select v.bill_id, s.generator, s.model, s.prompt_version, s.is_current, s.headline, s.body_markdown, s.generated_at, case when s.generator = 'crs' then s.structured end as crs_structured, v.source_key, v.name, v.sequence from bill_versions v join summaries s on s.bill_version_id = v.id where v.bill_id = any($ids) and v.removed_at is null and s.bill_version_id is not null and s.is_current and s.model is null and s.prompt_version is null and s.generator in ('crs', 'lsa')` | `bill_versions_bill_id_source_key_unique`, `summaries_current_bv_idx` (partial: `is_current and bill_version_id is not null`) | B3 |
| B5 | `select sp.bill_id, sp.role, sp.is_primary, sp.chamber, sp.sponsor_name, sp.sponsored_on, sp.withdrawn_on, sp.is_original_cosponsor, sp.source_key, l.slug, l.display_name, l.family_name, l.party from sponsorships sp left join legislators l on l.id = sp.legislator_id where sp.bill_id = any($ids) and sp.removed_at is null order by sp.bill_id, sp.source_key` | `sponsorships_bill_id_source_key_unique` (prefix), `legislators_pkey` | B4 |
| B6 | `select v.bill_id, v.level, v.chamber, s.identifier, v.congress_session, v.roll_call_number, v.source_id, v.voted_on, v.voted_at, v.question, v.amendment_number, v.description, v.result, v.passed, v.yes_count, v.no_count, v.present_count, v.not_voting_count from votes v join legislative_sessions s on s.id = v.session_id where v.bill_id = any($ids) and v.removed_at is null order by v.bill_id, v.voted_on desc, v.voted_at desc nulls last, v.roll_call_number desc nulls last, v.source_id` | `votes_bill_idx`, `legislative_sessions_pkey` | B5 |

**The official-summary filter (B4)** is
`is_current and model is null and prompt_version is null and generator in OFFICIAL_SUMMARY_GENERATORS`, joined to a
live version. This is the first of M2-07's two guards. When a federal bill has several current CRS rows, one per
version (74 bills, research §3.4), all of them are returned, ordered by `compareOfficialSummaryCandidates` (§3.3).
"The current official summary" is `[0]`, and M2-07's page model uses the length for "N other summaries".

The ordering lives in the read model, so the rule has one home. The page guard re-checks provenance but does not
re-sort. Indiana has at most one current `lsa` row per bill (M2-11 invariant), and M2-07's guard throws if there are
two. The final `versionSequence desc` tie-break is for totality only: federal sequence runs newest first (M2-07
§0.4). Ties on `crsActionDate` and `generatedAt` do not occur in dev.

**Federal sponsor (B1).**
- Only `raw->'sponsors'->0` and `raw->'cosponsors'` are read, never the whole `raw`, which carries every action.
- The zod schemas are derived from the recorded rows of §10.3 (M5):
  - `bioguideId`, `firstName`, `lastName` and `party` (to `partyCode`) and `state` (to `stateCode`) are required
    strings;
  - `middleName` is an optional string;
  - `district` is an optional integer;
  - `cosponsors` is absent or `{ count: integer ≥ 0, … }`, with unknown keys allowed.

  A failure throws `WEB_STORED_DATA_INVALID` naming the bill slug.
- An Indiana bill gets `federalSponsor = null` and `federalCosponsorCount = null`.

### 5.3 Votes

| Id | Query (abridged) | Index used (keyed) | Research row |
|---|---|---|---|
| V1 | `select v.id, v.level, v.chamber, s.identifier, s.name, v.congress_session, v.roll_call_number, v.source, v.source_id, v.voted_on, v.voted_at, v.question, v.motion_kind, v.description, v.result, v.passed, v.majority_requirement, v.yes_count, v.no_count, v.present_count, v.not_voting_count, v.amendment_number, v.documents, v.source_url, case when v.source = 'senate_gov' then v.raw -> 'roll_call_vote' -> 'tie_breaker' end as raw_tie_breaker, b.slug, b.level as bill_level, bs.identifier as bill_session, b.bill_type, b.number, b.identifier as bill_identifier, b.title from votes v join legislative_sessions s on s.id = v.session_id left join bills b on b.id = v.bill_id left join legislative_sessions bs on bs.id = b.session_id where v.removed_at is null [and (v.source, v.source_id) in (select * from unnest($sources::source_system[], $sourceIds::text[]))] order by v.level, s.identifier, v.chamber, v.congress_session nulls first, v.roll_call_number nulls last, v.source, v.source_id` | `votes_source_source_id_unique`, `legislative_sessions_pkey`, `bills_pkey` | V1 |
| V2 | `select p.vote_id, p.voter_key, p.voter_name, p.option, p.raw_option, p.party, l.slug, l.display_name, l.given_name, l.family_name, l.party as legislator_party, seat.district_number, seat.term_party, exists (select 1 from terms o where o.legislator_id = p.legislator_id and o.removed_at is null and o.chamber <> v.chamber and o.start_on <= v.voted_on and (o.end_on is null or o.end_on >= v.voted_on)) as seated_in_other_chamber from vote_positions p join votes v on v.id = p.vote_id and v.removed_at is null left join legislators l on l.id = p.legislator_id left join lateral (select d.number as district_number, t.party as term_party from terms t join districts d on d.id = t.district_id where t.legislator_id = p.legislator_id and t.removed_at is null and t.chamber = v.chamber and t.start_on <= v.voted_on and (t.end_on is null or t.end_on >= v.voted_on) order by t.start_on desc limit 1) seat on true where p.vote_id = any($ids) and p.removed_at is null order by p.vote_id, p.voter_key` | `vote_positions_vote_id_voter_key_unique` (prefix), `votes_pkey`, `legislators_pkey`, `terms_…_unique` (prefix `legislator_id`), `districts_pkey` | V2 |

- **Party for Indiana positions comes from terms.** `seatAtVote.termParty` is the party on the legislator's live term
  in the vote's chamber that covers `voted_on`, which matches the research's Q5 choice. `vote_positions.party` is
  null on every Indiana row, so it is passed through as `positionParty` only. M2-08's mapper applies its precedence:
  position, then term, then legislator.
- **Federal positions are Indiana's delegation only, by ingest design** (M2-08 F2): 9 House rows and 2 Senate rows
  against chamber-wide counts. The read model returns stored rows only: it neither pads the list nor checks it
  against the counts. A test pins that federal totals and position counts are independent.
- **The wrong-Johnson guard.** `seated_in_other_chamber` is false when `legislator_id` is null (the `exists` matches
  nothing). It is true for Rep. Blake Johnson on the 301 Indiana Senate votes (M2-08 F6).
- **Tie-break.** `raw_tie_breaker` is parsed by `parseSenateTieBreaker` against the recorded shape (M7):
  - `{ by_whom: string, tie_breaker_vote: string }`;
  - both empty → null;
  - `Yea` → `yes`, `Nay` → `no`;
  - any other value, or a missing object on a `senate_gov` vote → `WEB_STORED_DATA_INVALID`.
- `documents` is parsed against the `VoteDocument` shape (`{ type: string, number: string | null, title: string | null }`).

### 5.4 Query count and measured cost

The build sends **12 selects in one transaction** (4 legislator + 6 bill + 2 vote), whatever the number of pages. The
same set run separately on dev took ≈ 2.5 s (M2). Assembly is in-memory grouping of about 110k rows. It is not
measured, but should be tens of milliseconds.

## 6. Enumeration contract and the five-minute AC

### 6.1 Decision: one batched read per page type, all three in one snapshot, handed to Astro as props

| Option | Queries per build | DB time (dev) | Failure states it adds | Link closure |
|---|---|---|---|---|
| **Batched, one snapshot (chosen)** | 12 | ≈ 2.5 s measured (M2) | none: a page is emitted only from data already read | guaranteed: the same snapshot feeds every page |
| Per-page reads (M2-07's `listBillRouteKeys` + `readBillPage`) | ≈ 6,370 × 2–6 ≈ 30,000 | ≈ 12 s of execution (research §4) plus a round trip each; an estimated 20–40 s at concurrency 1 | "enumerated key not found at render" (`WEB_BILL_NOT_FOUND`, M2-08's per-page fallback) | not guaranteed: ingest can commit between enumeration and render, or between page types |
| Batched per type, separate transactions | 12 | ≈ 2.5 s | none | not guaranteed across types; the dist audit would fail a build that raced an ingest |

Arguments against the five-minute AC:
- The facts are 6,370 pages, `build.concurrency` 1 (each page renders after the previous one), and
  `BUILD_DATABASE_MAX_CONNECTIONS = 4`.
- Per-page reads would serialise about 30k round trips through one in-flight page at a time, so the pool size would
  not help.
- The batched read uses one connection for ≈ 2.5 s, then rendering needs no database except each page's freshness
  footer (≈ 6,370 tiny queries, M2-04's `readDataFreshness`).

Either option fits the database budget. The batched snapshot is chosen for correctness:
- no not-found state;
- links always resolve, because every link target is in the same `SitePages`;
- one contract shared by enumeration and data. M2-06 and M2-08 asked for this, and M2-07 allowed it ("M2-05 may
  batch").

Memory is the cost. M4 gives about 5.3 M characters of text plus about 110k row objects, an estimated 50–150 MB of
heap. Astro keeps every route's props in memory regardless.

### 6.2 Estimate, and the one experiment the implementer runs first

**Estimate** for `just web-build` on dev or the stand-in:
- Vite and server bundling ≈ 3 s (research §6);
- `getSitePages` ≈ 3–4 s, including JIT and assembly;
- 6,370 renders at an *assumed* 5–20 ms each = 32–128 s;
- freshness reads ≈ 3–6 s.

That totals **≈ 45 s to 2.5 min**, against a 5-minute budget. The render cost per page has **not been measured**
(research §6), so the margin is unproven.

**Experiment (first, before the page cards build on this).** Once `readSitePages` and `getSitePages` exist:
1. Add a throwaway, uncommitted route `src/pages/_spike/[...page].astro`. Its `getStaticPaths` emits one path per
   view of all three types from `getSitePages()`. Each page renders `BaseLayout` around a body of representative
   size:
   - the title or heading;
   - every list in the view as `<ul>`/`<table>` rows of its text fields;
   - the official summary body as paragraphs.
2. Run `/usr/bin/time -l just web-build` on dev. Record:
   - wall time;
   - Astro's prerender line;
   - one log line from `getSitePages`, with its duration and the number of times it ran. **This must be once per
     build**, which proves the three routes share one module instance and therefore one snapshot;
   - peak RSS.
3. Run `just web-check` on that `dist/` and record the time of each step: astro check, html-validate, audit, and
   weight over 6,370 pages.
4. Delete the spike and record the numbers on the card.

**Decision rule on the result.**
- `web-build` ≤ 150 s: keep `build.concurrency` at 1.
- 150–300 s: set `build: { concurrency: 4 }` (equal to the pool size; the pages query only the freshness footer) and
  re-measure.
- Still over 300 s, or `getSitePages` ran more than once: stop and report to the orchestrator. Do not restructure on
  your own.

The `web-check` timings feed Q2. They do not gate this card.

### 6.3 No sampling knob

M2-04 Q5 left M2-05 to decide whether `just check` needs a sampling knob. **Decision: no knob.** A sampled build
would fail the dist audit's broken-internal-link check, because a sampled legislator page links to unsampled bill and
vote pages. Fixing that would mean making link gating per page instead of per type, which is speculative machinery.
If `just check` becomes too slow, the levers are, in order:
1. `build.concurrency`;
2. hoisting the freshness read into `getStaticPaths` props (a page-card change);
3. parallelising the `web-check` scripts.

Q2 asks Dakota where the budget applies.

### 6.4 Evidence for the AC

- `just web-enumeration` (`scripts/measure-site-enumeration.ts`) runs `readSitePages` against `WEB_DATABASE_URL`
  through `createBuildDatabase`, so the read-only role is asserted. It prints:
  - pages per type;
  - read time;
  - `process.memoryUsage().heapUsed`;
  - the count check (`legislators` = `select count(*) from legislators`, and likewise for bills and live votes).

  It exits non-zero on a count mismatch.
- The implementer runs it on dev. The tester runs it, and after the page cards a full `just web-build`, against the
  production stand-in: **the orchestrator sets `WEB_DATABASE_URL`, and agents never connect to `justus_production`
  themselves.**

## 7. Error taxonomy

| Situation | Model | Code / class |
|---|---|---|
| Legislator with no terms, no sponsorships or no votes (andy-zay, tyler-johnson) | typed: empty arrays, `voteTotal` 0 | — |
| Bill with no versions, actions, sponsorships, roll calls or official summary | typed: empty arrays | — |
| Unresolved sponsor or voter (`legislator_id` null) | typed: `legislator: null`; position `seatAtVote` null, `seatedInOtherChamberAtVote` false | — |
| Vote with no bill | typed: `bill: null` | — |
| Federal bill without `raw.cosponsors` | typed: `federalCosponsorCount: 0` (M5) | — |
| Federal sponsor not one of ours | typed: `legislatorSlug: null` | — |
| Senate vote without a tie | typed: `tieBreaker: null` | — |
| Selection key with no row | typed: absent from the result; the recorder throws | — |
| Empty database | typed: three empty arrays; the build emits no detail pages (the home page says "not loaded", M2-04) | — |
| `raw.sponsors[0]`, `raw.cosponsors`, crs `structured.actionDate`, `bill_versions.links`, `votes.documents` or the Senate `tie_breaker` fails its recorded-shape zod schema; tie-break vote outside `Yea`/`Nay`/`''` | **thrown**, build stops | `WEB_STORED_DATA_INVALID` (`WebStoredDataInvalidError`, with the location; zod issues as paths and codes, never the payload) |
| `sponsorships.role` outside `SPONSORSHIP_ROLES` (ingest keeps unknown roles, M13) | **thrown** | `WEB_STORED_DATA_INVALID`. This replaces M2-07's "grouped last" fallback (§12.2). Reasons: the vocabulary is closed in ingest code; every role needs a plain-language explanation we cannot write for an unknown one; QA already reports the row |
| A slug, bill key or vote key that cannot form a path; two pages of one type on one path | **thrown** | `WEB_ROUTE_KEY_INVALID` (`WebRouteKeyInvalidError`). This one code replaces M2-07's `WEB_BILL_ROUTE_INVALID`, M2-08's `WEB_VOTE_ROUTE_INVALID`, and M2-06's use of `WEB_PAGE_DATA_INCONSISTENT` for slugs |
| Limits outside 1..50 | **thrown** `RangeError` | programmer error |
| Child row whose parent id is not among the roots | **thrown** `Error('impossible: …')` | programmer error (the query filtered by those ids) |
| Database unreachable or role not read-only | thrown by `getBuildDatabase` | M2-04's codes |
| Serialisation failure | cannot occur: a `read only` transaction at `repeatable read` never conflicts | — |

Nothing is caught and logged. Every thrown error fails the build loudly, before any page is written: `getStaticPaths`
runs before rendering.

## 8. Idempotency, rate limits and retries

- **Read-only by construction.** The role is asserted by `getBuildDatabase`, and the transaction is `read only`.
  Nothing is written.
- **Deterministic.** Every query and every assembler orders on a unique tail key (§5). Views are frozen. The same
  database gives byte-identical views and therefore byte-identical pages (M2-04 §6).
- **Consistent.** One `repeatable read` snapshot covers all three page types (§4.1).
- **No external HTTP, no rate limits.** Connection use is one pooled connection for ≈ 3 s, then the pages' freshness
  reads.
- **No retries.** A failed read rejects the memoised promise, and every route fails with it.

## 9. Configuration

| Item | Default | Notes |
|---|---|---|
| `WEB_DATABASE_URL` | unchanged (M2-04) | The only database input. |
| `LEGISLATOR_PAGE_LIMITS` | `{ sponsorshipsPerRole: 10, recentVotes: 20 }` | Constant in code (M2-06 Q4). |
| `MAX_LEGISLATOR_PAGE_LIST_LENGTH` | 50 | Guards the limits. |
| `just web-enumeration` | — | New recipe: `{{node_ts}} packages/web/scripts/measure-site-enumeration.ts`. |
| `just web-record-read-model-fixtures` | — | New recipe. Refuses any database not named `justus`, and asserts the read-only role. |
| `build.concurrency` (astro.config) | unchanged (1) | Changed only by the §6.2 decision rule. |

There are no new environment variables and no CLI flags.

## 10. Test plan

### 10.1 Acceptance criteria → tests

| AC | Test | Kind | File |
|---|---|---|---|
| Legislator: identity, current term and district, sponsorships by role, recent votes with position | Scenario legislators, checked one by one: identity fields; live terms only, `start_on desc`, with district code, name and number (a removed term absent; a closed term plus an open term both present); per-role `total` and `recent` (withdrawn and removed rows excluded; order as §5.1; ≤ limit while `total` counts all); `recentVotes` newest first and ≤ limit; `voteTotal`; removed vote and removed position excluded; `bill` null on a no-bill vote; `voteRouteKey` and `billRouteKey` fields equal the columns; inactive legislator with no terms present with empty lists; keyed selection returns only the named slugs in slug order | integration | `read-legislator-pages.integration.test.ts` |
| ″ | Assembler on recorded rows (andre-carson, todd-young, mark-genda, tyler-johnson, andy-zay): grouping, `activityBasis`, freezing, totals; unknown role (in-memory edit of one recorded row) throws `WEB_STORED_DATA_INVALID`; `assertLegislatorPageLimits` bounds | unit | `assemble-legislator-page-views.test.ts`, `legislator-page-limits.test.ts`, `sponsorship-roles.test.ts` |
| Bill: identity, sponsors, actions, versions with official links, roll calls, current official summary when one exists | Federal and Indiana scenario bills: `routeKey` and `slug`; federal sponsor from `raw` with `legislatorSlug` set for our member and null for a non-Indiana one; cosponsor count 0 when the key is absent; sponsorships with withdrawn kept and removed hidden, unresolved giving `legislator: null`; actions and versions with removed ones hidden; `links` mapped to `{mediaType, url}` and `text_url` never present; roll calls with the removed vote hidden, newest first; **M2-07 S6**: current `llm` and `human` rows on live versions are never candidates, a CRS row on a removed version is hidden, a non-current CRS row is hidden, and two current CRS rows come back ordered latest `crsActionDate` first; Indiana `lsa` candidate; a bill with none → `[]` | integration | `read-bill-pages.integration.test.ts` |
| ″ | Recorded-shape parsers: `parseFederalSponsor` on recorded hr-845-119 (cosponsors 37), hr-1-119 (no cosponsors), s-68-119 (senator, no district), a middle-name sponsor; a missing `bioguideId` (in-memory edit) throws; `bill-version-links` on the federal four-type, Indiana PDF and empty arrays; crs `structured` parse; `compareOfficialSummaryCandidates` total order including the null-date and tie cases; `OFFICIAL_SUMMARY_GENERATORS` ⊂ `SUMMARY_GENERATORS` | unit | `federal-bill-sponsor.test.ts`, `bill-version-links.test.ts`, `official-summary-candidates.test.ts`, `assemble-bill-page-views.test.ts` |
| Vote: question, result, totals, positions by legislator with party and district | House (`congress_gov`), Senate (`senate_gov`, tie-break `raw` copied from the recorded fixture) and Indiana scenario votes: all scalar fields; counts as stored and **independent of the position count** (federal: 2 positions vs counts in the hundreds); `positions` live only; `seatAtVote` from the term in the vote's chamber covering `voted_on`, with `termParty` (Indiana `positionParty` null); `seatedInOtherChamberAtVote` true for a House member positioned on a Senate vote; no-seat legislator gets null; a removed vote has no view; `bill` reference with route key | integration | `read-vote-pages.integration.test.ts` |
| ″ | `parseSenateTieBreaker` on recorded `Yea` and empty; `Nay` maps to `no`; `Maybe` throws; missing on `senate_gov` throws; non-Senate ignored. `vote-documents` on the recorded 107-document en bloc value | unit | `senate-tie-breaker.test.ts`, `vote-documents.test.ts`, `assemble-vote-page-views.test.ts` |
| Integration tests against the seeded test database | Every integration file: `useTestDatabase()`, then `beforeEach(seedAll)` (M11), then `insertReadModelScenario`. Rows are synthetic (geo precedent, M10); jsonb boundary values are copied from recorded fixtures, not invented | integration | all `*.integration.test.ts` above |
| Every query has an index to use | §10.2 | integration | `query-plans.integration.test.ts` |
| ″ (removal filter on every removable table) | `REMOVAL_FILTERED_TABLES` keys equal `listRemovableTables()` ∩ `TABLE_ACCESS` public, by SQL name (a new removable public table fails); each entry names the integration test case that removes a row of that table and asserts it is hidden | unit + integration | `removal-coverage.test.ts`; cases in the three read tests |
| Static build enumerates all 162 legislators, every tracked bill and every roll call | `readSitePages` on the scenario returns exactly every `legislators` row (inactive included), every `bills` row, and every vote with `removed_at is null`, compared with `select count(*)`; **link closure**: every `billRouteKey`, `voteRouteKey`, `bill.routeKey`, `legislatorSlug` and position slug referenced by any view is the key of a view in the same `SitePages` | integration | `read-site-pages.integration.test.ts` |
| ″ (scales) | With a recording database: `readSitePages` sends the same 12 selects (same SQL text) for a scenario with 1 bill and with 40 bills; the begin statement is `repeatable read` + `read only`; runs green as the read-only login role (`createTestWebLoginRole`), proving the grants suffice | integration | `read-site-pages.integration.test.ts` |
| ″ (under five minutes, on the production stand-in) | `just web-enumeration` on dev by the implementer and on the stand-in by the tester (orchestrator sets the URL): counts 162 / every bill / every live vote, and the read time. The §6.2 spike numbers for `web-build` are recorded on the card. After M2-06/07/08 merge, the last page card's tester records full `just web-build` wall time < 300 s on the stand-in | manual, recorded | card Test report |
| Routes (shared module) | `billPath` and `votePath` vectors from M2-07 §8.2 and M2-08 §8.1 (`2018ss1`; Senate `00244` → `244`; hash fallback; invalid segments throw `WEB_ROUTE_KEY_INVALID`); every output matches its `*_BUILT_PATH_PATTERN`; the three patterns never match the same path, nor `index.html` or `404.html`; `toBillRouteParameters`/`toVoteRouteParameters` round-trip; `isPageTypeBuilt` follows `PAGE_TYPES`; `assertDistinctRoutePaths` throws naming both | unit | `site-routes.test.ts` |

### 10.2 The index test

The test DB holds a handful of rows, so a "Seq Scan over a table above N rows" threshold would exempt every table and
prove nothing. The test instead asks the planner whether an index path *exists* for each query, independent of size.

1. `seedAll` plus the scenario. Run each reader in **keyed mode with one key** through the recording database.
   Collect every `{ sql, params }` it sends: 12 statements, the exact text of the build (child queries are identical
   in both modes, §5).
2. For each statement, in a transaction:
   `set local enable_seqscan = off; set local enable_hashjoin = off; set local enable_mergejoin = off;` then
   `explain (format json) <sql>` with the recorded params. If EXPLAIN rejects bind parameters, use
   `prepare` + `explain (format json) execute`.

   With these settings Postgres 17 still emits a Seq Scan only when no index can serve the access.
3. Walk the plan tree. **Fail** on:
   - any `Seq Scan` node;
   - an `Index Scan` or `Index Only Scan` without an `Index Cond`, which would be a full-index walk;
   - a `Bitmap Heap Scan` whose `Bitmap Index Scan` child has no `Index Cond`.

   The failure message names the statement, the relation and the node.
4. The 'all'-mode root queries (L1, B1 and V1 without their key filter) are exempt by definition, because they
   return every row once per build. They are the only exemption, and the test lists them by name.

The research's EXPLAIN table (§4) already shows each keyed shape using these indexes at default settings on dev. This
test keeps that true as queries change.

### 10.3 Fixtures to record (`just web-record-read-model-fixtures`, dev only)

The recorder connects through `createBuildDatabase`, so the role is asserted read-only, and refuses any database other
than `justus`. It writes pretty JSON with sorted keys and a header of
`{ recordedAt, database: 'justus', trimmed: null | {…} }`. Trimming only ever drops whole rows, never text.

| File | Content | Why |
|---|---|---|
| `rows/legislator-page-rows.json` | L1–L4 rows for `andre-carson`, `todd-young`, `mark-genda`, `tyler-johnson`, `andy-zay` | M2-06's five cases: 931 sponsorships, Senate statewide, all four Indiana roles, no votes, no terms with 6 votes (M9) |
| `rows/bill-page-rows.json` | B1–B6 rows for `hr-1-119`, `hr-6500-119`, `hb-1001-2026`, `sb-40-2026`, `s-68-119`, `hr-9535-119`, `s-2398-119`, `hr-10401-119` | 4 current CRS and 168 KB body; current CRS on 3 versions; LSA and four roles; Indiana none; federal none and a senator sponsor; withdrawn cosponsor; empty links; no versions |
| `rows/vote-page-rows.json` | V1–V2 rows for `senate_gov 119-2-00009`, `senate_gov 119-1-00546`, `congress_gov 119-1-2`, `openstates in:2026:senate:rc:12` | tie-break; 107 documents; Speaker `other` with all counts 0; Zay with no seat and the Johnson mis-resolution |
| `stored-json/bill-raw-sponsors.json` | `raw->'sponsors'->0` and `raw->'cosponsors'` of hr-1-119, hr-845-119, s-68-119, one sponsor with `middleName`, one with party `I`, one Indiana-member sponsor (for the scenario's bioguide join) | zod schemas from recorded shapes |
| `stored-json/senate-tie-breakers.json` | `tie_breaker` of 119-2-00009 (`Yea`) and 119-2-00244 (empty) | M7 |
| `stored-json/summary-structured.json` | `structured` of one crs and one lsa row | crs `actionDate` parse |
| `stored-json/bill-version-links.json` | links of `hconres-107-119` `ih`, an Indiana PDF version, `s-2398-119` public law (`[]`) | links parse |
| `stored-json/vote-documents.json` | `documents` of 119-1-00546 (107 entries) and of a House amendment vote (2 entries, `HAMDT`) | documents parse |

If a named row drifts before implementation (for example M2-12's roster changes `andy-zay`), the implementer picks
another row with the same case using one SQL query and records the substitution on the card (M2-06 §8.3 rule).

### 10.4 `insertReadModelScenario` (shared with the page cards' build tests)

It builds on `seedAll` and the `@just-us/db/testing` builders. It returns the inserted keys and slugs. Contents (all
synthetic names, like geo's roster):
- **Legislators:**
  - a federal representative, `congress_gov`, whose `source_id` is the bioguide id of the recorded Indiana-member raw
    sponsor;
  - a federal senator;
  - a state senator;
  - a state representative who also appears on a Senate vote (the cross-chamber case);
  - an inactive legislator with no terms but one position;
  - a legislator with a removed term, and one with a closed term followed by an open term.
- **Bills:**
  - a federal `hr` with the recorded raw sponsor, two live versions each carrying a current CRS row with different
    action dates, a removed version carrying a CRS row, current `llm` and `human` rows on live versions, a non-current
    CRS row, a removed action, a removed sponsorship and a withdrawn cosponsor;
  - a federal `s` with a non-Indiana raw sponsor and no `cosponsors` key;
  - an Indiana `hb` with an `lsa` row and all four roles, one of them unresolved;
  - an Indiana bill with no versions or sponsorships.
- **Votes:**
  - a `congress_gov` House vote on the `hr` (2 positions, chamber-wide counts 430/0);
  - a `senate_gov` no-bill vote with the recorded tie-break `raw` and documents;
  - an `openstates` Senate vote covering the inactive legislator, the cross-chamber representative and a removed
    position;
  - a removed vote with positions.

## 11. Alternatives considered

- **A1. A new workspace package (`packages/read`) instead of `packages/web/src/server/read-models/`.**
  - For: a clean home if the M4 digest needs the same reads.
  - Against today:
    - the web package is the only consumer;
    - a package adds a `package.json`, exports, a tsconfig reference, a lockfile entry and test wiring for no
      current reader;
    - the read models already sit beside `getBuildDatabase` and `readDataFreshness`, which they compose.

  Extracting the folder later is mechanical, because it imports only `@just-us/db`, drizzle and zod. **Rejected for
  now; revisit when M4 needs these reads.**
- **A2. Per-page reads** (M2-07's `listBillRouteKeys` + `readBillPage`, M2-08's fallback). Rejected: about 30k
  queries, a not-found state, and no link closure (§6.1). Its one advantage, that the index AC is obviously
  meaningful per page, is kept by testing the keyed mode (§10.2).
- **A3. One `json_agg` query per page type**, with Postgres building each view as JSON. One round trip per type, but
  it needs a zod parse of our own output, plans that are harder to read and test for indexes, and typed rows are
  lost. Rejected.
- **A4. Reuse geo's `listRecentSponsorships` / `listRecentVotePositions`.** These are per legislator (162 × 2
  queries), capped at 50, without route keys or totals, and serve the runtime lookup. Rejected. The orderings are
  copied so the lookup and the page agree.
- **A5. Return only the chosen official summary from SQL (`distinct on`).** M2-07 needs the count of others, and
  its guard re-checks every candidate. The ordering function is shared instead (§5.2). Rejected.
- **A6. Dates as `Date` (M2-08's `votedAt`).** Views pass through Astro props and JSON fixtures. ISO strings
  round-trip with no reviver, and `IsoDate` columns are already strings. Rejected.
- **A7. Index `votes.session_id`.** No query needs it (§3.6). Rejected until one does.
- **A8. A size threshold in the index test.** It is meaningless on a test database with a handful of rows (§10.2).
  Replaced by disabling sequential scans.
- **A9. Each page card writes its part of `site-routes.ts`.** Three parallel branches would edit one file and its
  test, and they would disagree on signatures (M2-06 `billPath(slug)` vs M2-07 `billPath(key)`; M2-06
  `votePath(string)` vs M2-08 `votePath(key)`). M2-05 merges first, so it owns the file. Rejected.
- **A10. Typed fallback for an unknown sponsorship role** (M2-07 §3.3). Rejected for fail-fast (§7). The cost is that
  a new upstream role stops the build until the vocabulary and copy learn it. QA's `unknown-sponsorship-role` issue
  gives early warning.

## 12. Changes the page notes must absorb (for the orchestrator)

### 12.1 M2-06 (legislator page)

1. Get the data with `(await getSitePages()).legislators` in `getStaticPaths`. `readAllLegislatorPages(executor,
   limits)` becomes `readLegislatorPages(executor, limits?, selection?)`.
2. `LEGISLATOR_PAGE_LIMITS` moves to `read-models/legislator-page-limits.ts`, and the page model imports it.
   `SPONSORSHIP_ROLES` and `SponsorshipRole` come from `read-models/sponsorship-roles.ts`.
3. `SponsoredBillView` gains `billRouteKey: BillRouteKey`. `RecentVoteView.voteRouteKey` is `VoteRouteKey`, not
   `string`. `RecentVoteView.bill` is `BillReference`, which adds `routeKey`.
4. `site-routes.ts` is built by M2-05. Drop it from M2-06's layout. `billPath(key: BillRouteKey)` and
   `votePath(key: VoteRouteKey)` replace the string signatures. `SLUG_PATTERN_SOURCE` moves to `route-patterns.ts`.
   The `legislator` `PAGE_TYPES` row uses `LEGISLATOR_BUILT_PATH_PATTERN`. Path functions throw
   `WEB_ROUTE_KEY_INVALID`, not `WEB_PAGE_DATA_INCONSISTENT`, which remains for the page model's own checks.
5. M2-06 §4.4's `/bills/<bills.slug>` becomes `/bills/us/119/hr/1`, subject to Q1.
6. The build integration test seeds through `insertReadModelScenario`. The fixture recorder calls
   `readLegislatorPages(db, LEGISLATOR_PAGE_LIMITS, { kind: 'keys', keys })`.

### 12.2 M2-07 (bill page)

1. Replace `listBillRouteKeys()` + `readBillPage(db, key)` with `(await getSitePages()).bills` in `getStaticPaths`,
   returning `props: { view }`. The frontmatter no longer reads the database for the bill. `WEB_BILL_NOT_FOUND` is
   dropped.
2. `BillPageView` gains `slug`. `SponsorshipView` is renamed `BillSponsorshipView`, with `role: SponsorshipRole`.
   **Drop the "unknown Indiana role grouped last" fallback**: the read model throws `WEB_STORED_DATA_INVALID`.
   `BillRollCallView.voteRouteKey` is the shared `VoteRouteKey`.
3. `officialSummaryCandidates` arrive ordered by `compareOfficialSummaryCandidates`. `selectOfficialSummary` keeps
   the provenance guard and takes `[0]`, with `otherSummaryCount = length − 1`. It does not define its own ordering.
4. `FederalSponsorView.isHouseMember` comes from the bill's chamber, so `fullName` is not parsed.
5. `billPath`, `toBillRouteParameters` and `BILL_BUILT_PATH_PATTERN` are built by M2-05. Drop `site-routes.ts` from
   M2-07's layout. `WEB_BILL_ROUTE_INVALID` becomes `WEB_ROUTE_KEY_INVALID`, and collisions use
   `assertDistinctRoutePaths`.
6. The fixture recorder calls `readBillPages(db, { kind: 'keys', keys: [slugs] })`. S6 lives in M2-05's suite.
7. M2-07 §7's "M2-05's sampling knob" does not exist (§6.3).

### 12.3 M2-08 (vote page)

1. Renames:
   - `VotePageData` becomes `VotePageView`, and `VotePositionData` becomes `VotePositionView`;
   - M2-08's own page model `VotePageView` becomes `VotePageModel`, matching `LegislatorPageModel` and
     `BillPageModel`;
   - `identity` becomes `routeKey`.
2. `votedAt` is `IsoInstant | null` (a string). `loadVoteFixture` revives nothing. `formatDisplayTime` takes the ISO
   string, or `new Date(iso)` at the call site.
3. Replace `listVotePages` / `VotePageEntry { path, data }` with `(await getSitePages()).votes`. `getStaticPaths`
   computes params with `toVoteRouteParameters` and checks collisions with `assertDistinctRoutePaths`. Remove the
   per-page `readVotePage` fallback.
4. `votePath` and `VOTE_BUILT_PATH_PATTERN` are built by M2-05. `WEB_VOTE_ROUTE_INVALID` becomes
   `WEB_ROUTE_KEY_INVALID`.
5. The fixture recorder uses `{ kind: 'keys', keys: [{ source, sourceId }] }`. M2-08 §7's sampling-knob remark does not
   apply.

### 12.4 M2-09 (address lookup)

Import `legislatorPath` from `src/server/site-routes.ts`; do not define it in `src/server/routes.ts`. The return type
`` `/legislators/${string}` `` is adopted, which settles M2-09 Q5. The `LOOKUP_*` constants may stay in M2-09's file.

### 12.5 Overlaps between the page notes (outside M2-05, noticed)

- **Calendar-date formatting is proposed three times:** M2-06 `calendar-dates.ts` `formatCalendarDate`, M2-07
  `legislative-date.ts` `formatLegislativeDate`, and M2-08 `display-time.ts` `formatLegislativeDate` plus
  `formatDisplayTime`. One module and one name should win; the orchestrator should assign it to the first page card
  to merge.
- **"Largest page per type" in `a11y-browser`** is specified by both M2-06 (`browser-check-pages.ts`) and M2-08.

## 13. Open questions for Dakota

These are deduplicated against the page notes. Related questions there are referenced, not repeated: M2-06 Q4 (list
caps, used here as `LEGISLATOR_PAGE_LIMITS`), M2-07 Q3 (which CRS summary), M2-08 Q2 (the wrong Johnson), M2-08 Q3
(tie-breaks from `raw`) and M2-08 Q5 (Indiana-only federal positions). The read model implements each of their
recommendations as written and changes trivially if you answer otherwise.

1. **Route shape for bills and votes, decided once for all page cards (this answers M2-07 Q1 and M2-08 Q4, and
   overrides M2-06's `/bills/<slug>` assumption).** The choices are hierarchical (`/bills/us/119/hr/1`,
   `/bills/in/2026/hb/1001`, `/votes/us/119/2/senate/244`, `/votes/in/2026/senate/231`) or flat
   (`/bills/hr-1-119`, `/votes/us-senate-119-2-244`). Legislators are `/legislators/<slug>` either way. M2-05 now
   builds `site-routes.ts`, so the answer is needed at this gate. **Recommendation: hierarchical.**
   - It reads like the official citation.
   - It keeps federal `hr` and Indiana `hr` visibly apart.
   - Bills and votes share one segment order.
   - It needs no new column.

   If you choose flat, `billPath` becomes `/bills/<bills.slug>` (every `BillReference` already carries `slug`), the
   vote key becomes `{us|in}-{chamber}-{session}[-{congressSession}]-{rollCall}`, and the two built-path patterns
   change. Nothing else in this design moves.
2. **Where does the five-minute budget apply (research Q11)?** The choices are `just web-build` alone, or
   `web-build` plus `web-check` (html-validate, audit and weight over all 6,370 pages), which is what `just check`
   runs. **Recommendation: the AC is `just web-build` wall time on the production stand-in (estimate 45 s to
   2.5 min). Record the `web-check` time beside it without budgeting it here. If `just check` becomes too slow,
   that is a follow-up on the check scripts (§6.3), not a sampled build that breaks link checks.**
