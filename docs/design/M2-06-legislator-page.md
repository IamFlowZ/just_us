# M2-06 design: Legislator page (v0.2, 2026-12-19)

Status: **approved at Gate 1 (Dakota, 2026-12-19, all seven recommendations; §10).** v0.2 takes in
`docs/design/M2-05-read-models-for-pages.md` §12.1 (approved the same day). M2-05 wins wherever the two notes
differed. This note restates what the implementer needs from M2-05, so it can be followed without reading M2-05 in
parallel. Card: `kanban/cards/M2-06-legislator-page.md`. Process: page-card variant (`docs/working-methods.md` §1).

**Changes from v0.1:**
- **Data:** `getSitePages()` replaces the page's own read call.
- **Routes and limits:** M2-05 owns them now. `LEGISLATOR_PAGE_LIMITS` lives in the read-model folder.
  `site-routes.ts` and `route-patterns.ts` are M2-05's, and `billPath` and `votePath` take structured route keys.
  Bill and vote URLs are hierarchical.
- **Errors:** the page reuses `WEB_STORED_DATA_INVALID` and `WEB_ROUTE_KEY_INVALID`. `WEB_PAGE_DATA_INCONSISTENT`
  is dropped.
- **Dates:** formatting goes through the shared `formatCalendarDate`.
- **Approved answers:** recorded in §10.
- **Known data issue:** the Tyler Johnson vote attribution problem (D18) is added.

## 0. Verified facts

All SQL below ran against the **dev** database `justus` through `docker exec … psql -U justus -d justus` with
`default_transaction_read_only=on`, on 2026-12-11 and 2026-12-19. `justus_production` was not touched.

### 0.1 Data (dev database)

| # | Fact | Evidence |
|---|---|---|
| D1 | There are **162 legislators**: 11 federal (`congress_gov`, all active), 150 state active, and 1 state inactive. The 162 pages in the acceptance criteria therefore include the inactive one. | `select level, source, is_active, count(*) from legislators group by 1,2,3` → `federal/congress_gov/t 11`, `state/openstates/t 150`, `state/openstates/f 1` |
| D2 | Every slug matches `^[a-z0-9]+(-[a-z0-9]+)*$`. Slugs are unique (`legislators_slug_unique`). No slug has a disambiguation suffix today. | `select slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$', count(*) …` → `t 162`; `\d legislators` |
| D3 | The inactive legislator is `andy-zay`. He has **no terms at all** (0 rows, removed or not), no sponsorships, and 6 vote positions (2025-11-18 to 2026-01-08). | `select count(*) … from terms … where slug='andy-zay'` → 0; positions query → 6 rows, all live on live votes. The M2-05 research said 0; M2-05's design adopted 6 (its M9). |
| D4 | Every active legislator has exactly one live open term (`end_on is null`), and nobody has two live terms. Federal `start_on` is `2025-01-03` (the start of the 119th Congress, `source_ref congress:119`). Indiana `start_on` is `2025-11-18` for all 150 (`openstates:current_role`). | terms grouped by level/chamber; `having count(*)>1` → 0 rows |
| D5 | Indiana `start_on` is **a lower bound, not a first day in office**. The people step derives it from the latest started session when it first sees a seat (basis `initial-lower-bound`). Federal `start_on` is the Congress start, so it is not a senator's six-year term start either. | `packages/ingest/src/indiana/map/term-dates.ts:10-28`, `load-people.ts:233` |
| D6 | `terms.party` always equals `legislators.party` today. Parties: Republican 119, Democratic 42, Independent 1. | `count(*) where t.party is distinct from l.party` → 0 |
| D7 | District names are display-ready: `Indiana's 7th congressional district`, `Indiana (statewide, U.S. Senate)`, `Indiana Senate District 7`, `Indiana House District 100`. | `select code, name, number from districts where code in (…)` |
| D8 | **`website_url` is present for all 162.** Federal sites are `*.house.gov` / `*.senate.gov`. For Indiana, 139 point to `iga.in.gov` and 12 to caucus sites. Some IGA URLs carry an old year (`/legislative/2022/legislators/…`). `email` exists for all 151 state legislators and no federal ones. `image_url` exists for 134 of 162. `source_url` is an API URL for federal (`api.congress.gov/v3/member/…`), so it is not a public link. | `count(website_url)` by level; host breakdown; sample rows |
| D9 | Sponsorship roles: federal `sponsor` (355, primary) and `cosponsor` (3,099). Indiana `author` (1,191, primary), `coauthor` (2,721), `sponsor` (395, primary) and `cosponsor` (577). There are no unresolved sponsors (`legislator_id is null`: 0). Two live rows are withdrawn. | role/is_primary group-by; withdrawn count |
| D10 | **Volumes force caps.** Sponsorships per legislator: federal max 931 (andre-carson), median 258; state max 99, median 28. Vote positions per legislator: federal max 915, state max 689. One active legislator, `tyler-johnson` (SD-14), has **no live** vote positions. This is because of an ingest mis-attribution, not because he cast no votes (D18). | per-legislator count percentiles |
| D11 | Indiana sponsorships carry no date (`sponsored_on` is null on all 4,884). Only federal cosponsorships are dated. | `count(*) where sponsored_on is null` → 4,884 (all state) |
| D12 | Sessions with data: federal 119 (2,577 bills sponsored) and Indiana 2026 (910). The 2027 Indiana session row is active (2026-11-17 to 2027-04-29) but has no bills yet. | session join counts; `legislative_sessions` listing |
| D13 | Vote options in use: `yes`, `no`, `present`, `not_voting`, `excused`, `other`. `other` appears only on the House Speaker election, with `raw_option` holding a name (`Johnson (LA)`, `Jeffries`). 9 federal House members have one. | `select option, raw_option, count(*) …` |
| D14 | Votes have no slug column. M2-05 builds a structured `VoteRouteKey` from natural-key columns, and the vote URL is hierarchical (§3.2). All 2,280 votes have a `roll_call_number`, and `(level, chamber, session, congress_session, roll_call_number)` is unique across all of them. | `count(distinct (level, chamber, session_id, congress_session, roll_call_number))` = 2,280 |
| D15 | 458 Senate votes have no bill (nominations, cloture). Their `description` runs up to **11,032 characters** (en bloc nominations), with an average of 304. Bill titles: federal max 1,955 (p95 257); state max 355. | length stats |
| D16 | Bill slugs (`hr-3508-119`, `sr-7-2026`) all match the slug pattern (3,928 of 3,928). They no longer form URLs (§3.2) but remain on `BillReference.slug`. | `select slug ~ … from bills` |
| D17 | Worst-case text volume for the approved caps is small. Carson's 10 newest per role total 1,733 title characters, and the largest 20-vote text sum is 3,992 characters. | window-function sums |
| D18 | **Sen. Tyler Johnson's Senate votes are attributed to Rep. Blake Johnson.** In dev, the 2026 Indiana Senate roll calls carry voter name `Johnson` under two voter keys, 301 positions each. Tyler Johnson's key (`ocd-person/5e19b0fa-…`) has all 301 rows **marked removed** (`removed_at` 2026-12-11 22:24 UTC). Blake Johnson (a House member) holds 301 **live** Senate positions. So Tyler Johnson's page shows no votes, and Blake Johnson's page shows 301 Senate roll calls he could not have cast. **Card M2-14** fixes the Open States "Johnson" attribution. Until then this is a known data defect; the page renders what is stored and does not work around it. | `select vp.voter_key, l.slug, vp.removed_at is not null … where v.level='state' and v.chamber='senate' and vp.voter_name='Johnson'` |

### 0.2 Code (`main` at `fd09948`, plus the approved M2-05 design)

| # | Fact | Where |
|---|---|---|
| C1 | Page types are registered in `PAGE_TYPES` with a path regex, a JS flag and budgets: 60 KiB document and 40 KiB fonts for static pages. Each page card adds its own row. | `packages/web/src/server/page-types.ts:21-38` |
| C2 | The dist audit fails on **any internal link that resolves to no built file**. | `packages/web/scripts/audit-dist.ts:92-101` |
| C3 | The audit requires exactly one `h1` and one `<main id="main-content">`. The skip link must be the first focusable element. | `audit-dist.ts:103-125` |
| C4 | The layout renders the `h1` inside `<main>` (the `heading` prop, else the title). Page content therefore starts at `h2`. | `packages/web/src/layouts/base-layout.astro:42-44` |
| C5 | Templates take view models and never query. Pages query in frontmatter through `getBuildDatabase()`, which is memoised and read-only-asserted. | `M2-04 §3.5`; `src/server/build-database.ts:51-54` |
| C6 | `templates-covered.test.ts` fails when a `.astro` file under `pages/`, `layouts/` or `components/` is not imported by some `*.a11y.test.ts`. | `src/templates-covered.test.ts:30-61` |
| C7 | `a11y-browser` visits **one page per page type**: the first in path order. | `scripts/a11y-browser.ts:117-123` |
| C8 | **Decided at M2-04 gate 1 (Q1): browser checks join `just check` from M2-06.** Today `check` is `typecheck lint db-check-migrations test web-check`. | `kanban/cards/M2-04-web-scaffold.md:12`; `justfile:52` |
| C9 | Print styles exist. They force black on white, hide nav, forms and `[data-print='hide']`, append the URL after external links, and avoid breaks inside `tr`/`h2`/`h3`. The reduced-motion reset is in place. | `src/styles/global.css:89-136` |
| C10 | Built CSS is 4,754 bytes gzip and the home HTML is 817 bytes gzip. That leaves about 54 KiB of the 60 KiB budget for page content. | `gzip -9 -c dist/client/_astro/*.css \| wc -c` |
| C11 | Slugs are sticky and unique across both levels ("URLs never change"). | `packages/ingest/src/federal/slug.ts:17-35`; `packages/ingest/src/indiana/map/assign-slugs.ts:21-26` |
| C12 | `packages/geo` already exposes `slug` for each current legislator. M2-09 links to `/legislators/<slug>` through M2-05's `legislatorPath`. | `packages/geo/src/lookup/assemble-legislator-lookup.ts:31-44`; M2-05 §12.4 |
| C13 | **M2-05 owns** these pieces:<br>- `src/server/read-models/` (the views, `LEGISLATOR_PAGE_LIMITS`, `SPONSORSHIP_ROLES`, `IsoDate`, route-key types);<br>- `src/server/site-pages.ts` (`getSitePages()`);<br>- `src/server/route-patterns.ts` (`SLUG_PATTERN_SOURCE`, `LEGISLATOR_BUILT_PATH_PATTERN`);<br>- `src/server/site-routes.ts` (`legislatorPath`, `billPath`, `votePath`, `isPageTypeBuilt`, `assertDistinctRoutePaths`);<br>- the error codes `WEB_STORED_DATA_INVALID` and `WEB_ROUTE_KEY_INVALID`;<br>- `src/testing/read-model-scenario.ts` (`insertReadModelScenario`). | M2-05 §2, §3.5, §10.4 |
| C14 | Calendar-date formatting was proposed by three page notes. M2-07 (`server/legislative-date.ts`) and M2-08 both use the name `formatCalendarDate(isoDate)`. M2-05 §12.5 asks for one module and one name, created by whichever page card merges first. | M2-07 §2 line 149; M2-08 §3.4; M2-05 §12.5 |
| C15 | M2-08 also changes `a11y-browser` to visit the largest page per type. | M2-08 §2 line 106; M2-05 §12.5 |

## 1. Context and scope

This card delivers the first real page type: `/legislators/<slug>`, built statically for **every** row in
`legislators` (162 today). The page shows:

- identity, office, district, party, and the seat start date with the approved wording (§10 Q1);
- the official website link;
- bills grouped by sponsorship role (the 10 most recent per role, plus the total);
- the 20 most recent floor roll calls with the legislator's position;
- links to bill and vote pages once those page types exist.

It also adds the `legislator` row to `PAGE_TYPES`, and puts `a11y-browser` into `just check` (C8). `a11y-browser`
checks the first page and the largest page of each type.

**Non-goals.**
- No queries, no route functions, no route patterns. M2-05 builds those (C13).
- No bill or vote pages (M2-07, M2-08). Links to them render as plain text until their page type is registered.
- No `/legislators` index page and no sitemap. These are card **M2-15** (§10 Q5).
- No "see all" pages (Q4), no photos (Q2), no email address (Q3), no methodology page (Q6).
- No contact-your-legislator features (out of MVP scope).
- No workaround for D18. M2-14 fixes the data.
- No new dependencies. No schema changes. No new error codes.

## 2. Module layout

All files are in `packages/web`. The route reads the snapshot, a pure model shapes it, and the templates render.

```
src/pages/legislators/[slug].astro                  route: getStaticPaths from getSitePages().legislators → props; reads freshness; renders the profile
src/components/legislator/legislator-profile.astro  pure template: LegislatorPageModel → status sentence, details, bills, votes, sources
src/components/legislator/sponsorship-group.astro   pure template: one role (h3, explanation, count, list)
src/components/legislator/recent-votes-table.astro  pure template: caption, column and row headers, rows
src/components/legislator/legislator.a11y.test.ts   axe over the three components and every fixture, inside the base layout
src/components/legislator/fixtures/*.json           five recorded LegislatorPageView documents (§8.3)
src/legislator-route.a11y.test.ts                   axe over pages/legislators/[slug].astro (outside src/pages, like pages.a11y.test.ts)
src/server/legislator-page-model.ts                 pure: (LegislatorPageView, asOfDate, linkTargets) → LegislatorPageModel
src/server/legislator-page-model.test.ts
src/server/legislator-copy.ts                       pure plain-language vocabulary: office titles, role headings and explanations, positions, results
src/server/legislator-copy.test.ts
src/server/calendar-dates.ts                      SHARED formatCalendarDate(isoDate); created here only if M2-06 merges before M2-07/08 (§3.4)
src/server/calendar-dates.test.ts                 (same condition)
src/server/build-date.ts                            todayInIndiana(now): the build's Indiana calendar date
src/server/build-date.test.ts
src/server/truncate-at-word.ts                      truncateAtWord(text, maxCharacters)
src/server/truncate-at-word.test.ts
src/server/page-types.ts                            (delta) the legislator row, using M2-05's LEGISLATOR_BUILT_PATH_PATTERN
src/server/page-types.test.ts                       (delta) legislator classification cases
src/testing/legislator-page-fixtures.ts             zod schema typed z.ZodType<LegislatorPageView>; loadLegislatorFixture(name)
src/templates-covered.test.ts                       (delta) the expected-templates list gains the four new templates
src/build.integration.test.ts                       (delta) seeded with insertReadModelScenario → one page per legislator
scripts/record-legislator-fixtures.ts               `just web-record-legislator-fixtures`: dev only, reader role, readLegislatorPages with keys
scripts/browser-check-pages.ts                      pure: per page type, the first and the largest built page (shared with M2-08, §3.8)
scripts/browser-check-pages.test.ts
scripts/a11y-browser.ts                             (delta) uses selectBrowserCheckPages
scripts/audit-dist.ts                               (delta) prints the page count per type ("legislator: 162 pages")
justfile                                            (delta) check gains a11y-browser; recipe web-record-legislator-fixtures
```

M2-05 builds `site-routes.ts`, `route-patterns.ts`, `site-pages.ts`, `read-models/**` and the `errors.ts` delta.
This card does not touch them.

## 3. Public interfaces

### 3.1 Page type (`src/server/page-types.ts` delta)

```ts
import { LEGISLATOR_BUILT_PATH_PATTERN } from './route-patterns.js';   // M2-05:
// /^legislators\/[a-z0-9]+(?:-[a-z0-9]+)*\/index\.html$/

export const PAGE_TYPES = {
  home: { /* unchanged */ },
  notFound: { /* unchanged */ },
  legislator: {
    builtPathPattern: LEGISLATOR_BUILT_PATH_PATTERN,
    javaScriptAllowed: false,
    documentBudgetKibibytes: STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES, // 60
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,                     // 40
  },
} as const satisfies Readonly<Record<string, PageTypeDefinition>>;
```

Expected worst case: under 15 KiB gzip. CSS is about 4.7 KiB, the layout about 0.8 KiB (C10), and page text about
6 KB before markup (D17).

### 3.2 Routes this page uses (M2-05's `src/server/site-routes.ts`; restated, not redefined)

```ts
/** '/legislators/todd-young'. Throws WebRouteKeyInvalidError (WEB_ROUTE_KEY_INVALID) outside SLUG_PATTERN_SOURCE. */
export function legislatorPath(slug: string): `/legislators/${string}`;
/** '/bills/us/119/hr/1' | '/bills/in/2026/hb/1001'. Throws WebRouteKeyInvalidError. */
export function billPath(key: BillRouteKey): `/bills/${string}`;
/** '/votes/us/119/2/senate/244' | '/votes/in/2026/senate/231' | '/votes/in/2026/house/h-<16 hex>'. Throws WebRouteKeyInvalidError. */
export function votePath(key: VoteRouteKey): `/votes/${string}`;
/** True when PAGE_TYPES has a row for 'legislator' | 'bill' | 'vote': the build emits those pages. */
export function isPageTypeBuilt(pageType: LinkablePageType): boolean;
/** Throws WebRouteKeyInvalidError when two pages of one type share a path. */
export function assertDistinctRoutePaths(
  pageType: LinkablePageType,
  paths: readonly { readonly path: string; readonly describe: string }[],
): void;
```

**Link gating.** A bill or vote link renders only when `isPageTypeBuilt('bill')` / `isPageTypeBuilt('vote')` is
true. Otherwise the identifier or label is plain text. The dist audit (C2) therefore never sees a dangling link, and
M2-06, M2-07 and M2-08 can merge in any order. Each page card turns its links on by registering its page type.
`trailingSlash: 'never'` means paths have no trailing slash.

### 3.3 The page model (`src/server/legislator-page-model.ts`)

This is pure. Its input is M2-05's `LegislatorPageView` (§4.2). Its output is everything the templates print, with
the copy already chosen, so templates hold only loops and conditionals.

```ts
import type { Chamber, VoteOption } from '@just-us/db';
import { LEGISLATOR_PAGE_LIMITS } from './read-models/legislator-page-limits.js';  // M2-05: { sponsorshipsPerRole: 10, recentVotes: 20 }
import type { SponsorshipRole } from './read-models/sponsorship-roles.js';           // M2-05
import type { IsoDate } from './read-models/view-primitives.js';                     // M2-05: 'YYYY-MM-DD' string
import type { BillRouteKey, VoteRouteKey } from './read-models/route-keys.js';       // M2-05
import type { LegislatorPageView, LegislatorTermView } from './read-models/legislator-page-view.js'; // M2-05

/** Vote descriptions (nominations, en bloc lists, D15) are cut at a word boundary; the vote page has the full text. */
export const VOTE_DESCRIPTION_MAX_CHARACTERS = 240;

/**
 * How the model forms link targets. Injected so tests cover the gated and the linked states.
 * Production passes DEFAULT_LINK_TARGETS, which wraps M2-05's billPath, votePath and isPageTypeBuilt:
 * the bill or vote function returns null while that page type is not built.
 */
export interface LinkTargets {
  readonly billHref: (key: BillRouteKey) => string | null;
  readonly voteHref: (key: VoteRouteKey) => string | null;
}
export const DEFAULT_LINK_TARGETS: LinkTargets;

/** Where the legislator stands relative to the build date. Derived from terms only (not is_active; see §9). */
export type SeatStatus =
  | { readonly kind: 'serving'; readonly term: LegislatorTermView }    // start_on ≤ asOf ≤ coalesce(end_on, ∞)
  | { readonly kind: 'incoming'; readonly term: LegislatorTermView }   // earliest term with start_on > asOf
  | { readonly kind: 'former'; readonly term: LegislatorTermView }     // latest term with end_on < asOf
  | { readonly kind: 'no-seat-on-record' };                            // no live terms (andy-zay, D3)

export interface OfficialWebsite {
  readonly href: string;          // as stored, http(s) only
  readonly hostLabel: string;     // 'carson.house.gov' (www. stripped) shown next to the link
}

export interface SponsoredBillItem {
  readonly href: string | null;                // null while the bill page type is not built
  readonly billIdentifier: string;             // 'S. 1234' | 'HB 1001'
  readonly billTitle: string;                  // full official title, never truncated
  readonly sessionName: string;                // '119th Congress' | '2026 Regular Session'
  /** 'Cosponsored March 3, 2025' | 'Introduced January 8, 2026' | null when undated. */
  readonly dateLine: { readonly label: string; readonly isoDate: IsoDate } | null;
}

export interface SponsorshipSection {
  readonly role: SponsorshipRole;
  readonly heading: string;                    // 'Cosponsored'
  readonly explanation: string;                // one plain sentence (§3.6)
  readonly countSentence: string;              // 'Listed as a cosponsor on 316 bills. The 10 most recent:' | 'None in our records.'
  readonly items: readonly SponsoredBillItem[];
}

export interface VoteRow {
  readonly href: string | null;                // null while the vote page type is not built
  readonly label: string;                      // 'H.R. 1: One Big Beautiful Bill Act' | truncated description | question
  readonly question: string | null;            // shown under the label when it adds information
  readonly resultLabel: string;                // 'Passed' | 'Failed' | recorded wording when passed is null
  readonly votedOn: IsoDate;
  readonly votedOnLabel: string;               // 'September 30, 2026'
  readonly positionLabel: string;              // 'Yes' | 'No' | 'Present' | 'Did not vote' | 'Excused' | 'Other: Johnson (LA)'
}

export interface LegislatorPageModel {
  readonly slug: string;
  readonly displayName: string;
  readonly pageTitle: string;                  // 'André Carson, U.S. Representative for Indiana's 7th congressional district'
  readonly description: string;                // meta description, one sentence
  readonly seat: SeatStatus;
  readonly statusSentence: string;             // first paragraph under the h1 (§3.6)
  readonly details: readonly { readonly term: string; readonly definition: string }[]; // <dl> rows except the website
  readonly seatDateNote: string | null;        // the approved Q1 caveat, when a seat date is shown
  readonly officialWebsite: OfficialWebsite | null;
  readonly sponsorshipSections: readonly SponsorshipSection[]; // every role of the level, fixed order, empty ones included
  readonly voteCaption: string;                // 'How Todd Young voted on the 20 most recent roll calls, newest first'
  readonly voteRows: readonly VoteRow[];
  readonly votesEmptySentence: string | null;  // set when voteRows is empty
  readonly sourcesSentence: string;            // per level (§3.6)
}

/**
 * Pure. asOfDate is the Indiana calendar date of the build (IsoDate). Errors (§7):
 * - a sponsorship role that does not belong to the level (e.g. 'author' on a federal member) → WebStoredDataInvalidError
 *   { table: 'sponsorships', naturalKey: `${view.slug} ${bill.billSlug}`, column: 'role' };
 * - websiteUrl that is not http: or https: → WebStoredDataInvalidError
 *   { table: 'legislators', naturalKey: view.slug, column: 'website_url' };
 * - a list longer than LEGISLATOR_PAGE_LIMITS → Error('impossible: …') (the reader broke its own asserted contract);
 * - link-target functions may throw WebRouteKeyInvalidError (M2-05), which propagates.
 */
export function toLegislatorPageModel(
  view: LegislatorPageView,
  asOfDate: IsoDate,
  linkTargets?: LinkTargets,          // defaults to DEFAULT_LINK_TARGETS
): LegislatorPageModel;

/** Pure, exported for tests: the status rules below, total and deterministic. */
export function selectSeatStatus(terms: readonly LegislatorTermView[], asOfDate: IsoDate): SeatStatus;
```

Seat rules, in order:
1. If a term covers `asOfDate`, the legislator is **serving**. When several terms cover it, the latest `start_on`
   wins. A re-elected member is serving: the current term runs to 2027-01-02 and the next starts 2027-01-03.
2. Else, if a future term exists, the legislator is **incoming**.
3. Else, if a past term exists, the legislator is **former**, using the latest `end_on`.
4. Else, **no-seat-on-record**.

### 3.4 Date and text helpers

```ts
// src/server/calendar-dates.ts: SHARED with M2-07 and M2-08 (C14).
/** 'YYYY-MM-DD' → 'January 3, 2025'. Formats in UTC from `${date}T00:00:00Z`, so no host or display time zone
 *  can shift the day. Throws RangeError on a non-calendar date (round-trip check, as geo's assertCalendarDate). */
export function formatCalendarDate(isoDate: IsoDate): string;

// src/server/build-date.ts: M2-06 only
/** The Indiana calendar date of an instant: 'YYYY-MM-DD' in DISPLAY_TIME_ZONE (formatToParts, not toISOString). */
export function todayInIndiana(now: Date): IsoDate;

// src/server/truncate-at-word.ts: M2-06 only
/** At most maxCharacters, cut at the last space before the limit, '…' appended (and counted) when cut. */
export function truncateAtWord(text: string, maxCharacters: number): string;
```

**Shared date formatter rule (orchestrator, 2026-12-19, resolving M2-05 §12.5).** The shared module is `src/server/calendar-dates.ts`, exporting `formatCalendarDate(IsoDate | IsoInstant)` and `formatDisplayTime(IsoInstant)`, and it is implemented by M2-05 (which merges first), with `data-freshness.ts`'s `formatDisplayDate` delegating to it. M2-06, M2-07 and M2-08 import it and create nothing of their own.

### 3.5 Errors

This card adds **no error code**. The v0.1 `WEB_PAGE_DATA_INCONSISTENT` is dropped. Its cases map onto M2-05's
codes or are programmer errors:

| v0.1 case | v0.2 |
|---|---|
| Role not valid for the level | `WEB_STORED_DATA_INVALID` (`WebStoredDataInvalidError`, location as in §3.3). Unknown roles already throw in M2-05's `parseSponsorshipRole`; this adds the level check. |
| `website_url` not http(s) | `WEB_STORED_DATA_INVALID`. A stored value we refuse to render as an `href`. |
| Bad slug, bill key or vote key | `WEB_ROUTE_KEY_INVALID`, thrown by M2-05's path functions |
| Reader returned more than the limits | `Error('impossible: …')`: a programmer error, since M2-05 asserts the limits it was given |

M2-05 §12.1 item 4 had kept `WEB_PAGE_DATA_INCONSISTENT` for the page model's own checks. It is not needed, because
both remaining checks are about stored values. A distinct code would add a class without a distinct reader action.

### 3.6 Copy (`src/server/legislator-copy.ts`)

Approved as written (§10 Q7). The rules: plain words (grade 8 or below), and we describe what happened without
judging it. Positions and results are plain text, never colour-coded.

**Office titles** (`officeTitle(level, chamber)`):

| level / chamber | Title | Seat phrase (`seatPhrase`) |
|---|---|---|
| federal / senate | U.S. Senator | for Indiana |
| federal / house | U.S. Representative | for {district.name} → "for Indiana's 7th congressional district" |
| state / senate | Indiana State Senator | for Senate District {number} |
| state / house | Indiana State Representative | for House District {number} |

**Status sentence** (the first `<p>` after the `h1`):
- serving: "{Name} is the {Title} {seat phrase}." For the Senate: "{Name} is a U.S. Senator for Indiana."
- incoming: "{Name} becomes the {Title} {seat phrase} on {start date}."
- former: "{Name} was the {Title} {seat phrase} until {end date}."
- no-seat-on-record: "{Name} is not in office now. Our records do not show which seat they held."

**Details** (`<dl>`):

| Term | Definition |
|---|---|
| Office | e.g. "U.S. Senator" |
| District | `district.name` |
| Party | "Republican" / "Democratic" / "Independent"; "Not in our records" when null |
| In this seat since | {start date}. A former member gets "In this seat until" with the end date instead. |
| Official website | the link |

For no-seat-on-record, the list keeps only Party and Official website.

`seatDateNote` is shown under the list whenever "In this seat since" is shown: "This is the earliest date our records
show them holding this seat without a break. They may have served longer." (D5; approved, Q1; wording amended by M2-23, 2026-12-22.)

**Bills section** (`h2` "Bills"). Intro: "Bills {Name} introduced or signed on to, newest first."

| Level | Role | `h3` | Explanation |
|---|---|---|---|
| federal | sponsor | Sponsored | Bills they introduced. |
| federal | cosponsor | Cosponsored | Bills another member introduced that they signed on to as a cosponsor. |
| state | author | Authored | Bills they introduced in their own chamber as the main author. |
| state | coauthor | Coauthored | Bills they signed on to as a coauthor in their own chamber. |
| state | sponsor | Sponsored | Bills that started in the other chamber, which they took on as the main sponsor in their chamber. |
| state | cosponsor | Cosponsored | Bills that started in the other chamber, which they signed on to as a cosponsor in their chamber. |

The role order on the page is the row order above. A federal member has two sections and a state member has four.

`countSentence`:
- total > limit: "Listed as {a role noun} on {total} bills. The {limit} most recent:"
- 0 < total ≤ limit: "Listed as {a role noun} on {total} bill(s):"
- total = 0: "None in our records."

`dateLine` label:
- "Cosponsored {date}" or "Sponsored {date}" when `activityBasis = 'sponsored'`;
- "Introduced {date}" when `'introduced'` (D11);
- omitted when null.

**Votes section** (`h2` "Recent votes"). Intro: "Roll call votes on the floor of the {chamber name}. We do not
include committee votes." The chamber names are "U.S. Senate", "U.S. House", "Indiana Senate" and "Indiana House".
For no-seat-on-record the intro is "Roll call votes on the floor."

Caption: "How {Name} voted on the {n} most recent roll calls, newest first". When there are no rows,
`votesEmptySentence` is "We have no recorded votes for {Name} yet."

Position labels:

| Option | Label |
|---|---|
| `yes` | "Yes" |
| `no` | "No" |
| `present` | "Present" |
| `not_voting` | "Did not vote" |
| `excused` | "Excused" |
| `other` | "Other: {raw_option}" |

Result labels: `passed === true` → "Passed", `false` → "Failed", `null` → the recorded `result`.

Row label:
- A vote with a bill is labelled "{bill.identifier}: {bill.title}", with `question` under it.
- A vote without a bill uses `truncateAtWord(description, 240)`, with the question under it.
- With neither a bill nor a description, the label is just `question`.

**Sources** (`h2` "Where this comes from"):
- federal: "Bills and House votes come from Congress.gov. Senate votes come from the U.S. Senate's website."
- state: "Bills and votes come from Open States, which collects them from the Indiana General Assembly."

The page ends with: "If something here looks wrong, the official website above is the authority."

**Page title** by status:
- serving: "{Name}, {Title} {seat phrase}"
- former: "{Name}, former {Title}"
- incoming: "{Name}, incoming {Title}"
- no-seat-on-record: "{Name}, Indiana legislator"

**Description:** "Bills {Name} introduced or signed on to, and how they voted on recent roll calls, from official
records."

### 3.7 Route and templates' props

```ts
// pages/legislators/[slug].astro
import type { GetStaticPaths } from 'astro';
import { getSitePages } from '@/server/site-pages';                     // M2-05
import { assertDistinctRoutePaths, legislatorPath } from '@/server/site-routes';  // M2-05
import { todayInIndiana } from '@/server/build-date';
import { toLegislatorPageModel, type LegislatorPageModel } from '@/server/legislator-page-model';

export const getStaticPaths = (async () => {
  const { legislators } = await getSitePages();          // one snapshot per build (M2-05)
  const asOfDate = todayInIndiana(new Date());           // once per build: every page agrees
  assertDistinctRoutePaths('legislator',
    legislators.map((view) => ({ path: legislatorPath(view.slug), describe: view.slug })));
  return legislators.map((view) => ({
    params: { slug: view.slug },
    props: { model: toLegislatorPageModel(view, asOfDate) },
  }));
}) satisfies GetStaticPaths;

interface Props { readonly model: LegislatorPageModel }
// frontmatter: const freshness = await readDataFreshness(await getBuildDatabase());
// <BaseLayout pageTitle={model.pageTitle} description={model.description} heading={model.displayName} freshness={freshness}>
//   <LegislatorProfile model={model} />

// components/legislator/legislator-profile.astro
export interface Props { readonly model: LegislatorPageModel }
// components/legislator/sponsorship-group.astro
export interface Props { readonly section: SponsorshipSection }
// components/legislator/recent-votes-table.astro
export interface Props { readonly caption: string; readonly rows: readonly VoteRow[] }
```

The model is built in `getStaticPaths`. Any error therefore fails the build before a page is written, and the
error names the slug.

### 3.8 Browser-check page selection (`scripts/browser-check-pages.ts`)

```ts
export interface BrowserCheckPage<Name extends string = PageTypeName> {
  readonly pageType: Name;
  readonly relativePath: string;
  readonly reason: 'first' | 'largest' | 'first-and-largest';
}
/** Pure: per classified page type, the first page in path order and the page with the most HTML bytes, de-duplicated. */
export function selectBrowserCheckPages<Name extends string>(
  site: BuiltSite,
  pageTypes: Readonly<Record<Name, PageTypeDefinition>>,
): readonly BrowserCheckPage<Name>[];
```

M2-08 specifies "largest page per type" too (C15). Whichever card merges first implements this function. The other
card reuses it and does not add a second picker.

## 4. Data from M2-05 (as approved; restated for the implementer)

### 4.1 Enumeration

`(await getSitePages()).legislators` is one `LegislatorPageView` per row of `legislators`:
- active or not, with or without terms;
- ordered by slug;
- read in the same `repeatable read, read only` snapshot as bills and votes, so every link target a view references
  is in the same build;
- 162 views on the dev database and on the production stand-in (D1).

The page does not call `readLegislatorPages` during a build. The fixture recorder calls it with selection keys:
`readLegislatorPages(db, LEGISLATOR_PAGE_LIMITS, { kind: 'keys', keys: [slugs] })`.

### 4.2 The view model (M2-05 §3.2)

```ts
// read-models/sponsorship-roles.ts
export const SPONSORSHIP_ROLES = ['sponsor', 'cosponsor', 'author', 'coauthor'] as const;
export type SponsorshipRole = (typeof SPONSORSHIP_ROLES)[number];   // unknown stored roles throw WEB_STORED_DATA_INVALID in M2-05

// read-models/route-keys.ts
export interface BillRouteKey {
  readonly level: GovernmentLevel; readonly sessionIdentifier: string; readonly billType: string; readonly number: number;
}
export interface VoteRouteKey {
  readonly level: GovernmentLevel; readonly chamber: Chamber; readonly sessionIdentifier: string;
  readonly congressSession: number | null; readonly rollCallNumber: number | null; readonly sourceId: string;
}
export interface BillReference {
  readonly routeKey: BillRouteKey; readonly slug: string; readonly identifier: string; readonly title: string;
}

// read-models/legislator-page-view.ts
export interface LegislatorPageView {
  readonly slug: string;
  readonly displayName: string;
  readonly level: GovernmentLevel;
  readonly party: string | null;                          // legislators.party (fallback when no term)
  readonly websiteUrl: string | null;                     // as stored
  readonly terms: readonly LegislatorTermView[];          // live terms, start_on desc; may be empty (andy-zay)
  readonly sponsorships: readonly SponsorshipRoleView[];  // one entry per role with ≥ 1 live, non-withdrawn row
  readonly voteTotal: number;                             // live positions on live votes
  readonly recentVotes: readonly RecentVoteView[];        // ≤ limits.recentVotes, newest first
}
export interface LegislatorTermView {
  readonly chamber: Chamber;
  readonly party: string | null;
  readonly startOn: IsoDate;
  readonly endOn: IsoDate | null;                         // inclusive last day; null = open
  readonly district: { readonly code: string; readonly name: string; readonly number: number | null };
}
export interface SponsorshipRoleView {
  readonly role: SponsorshipRole;
  readonly total: number;                                 // live, not withdrawn, all sessions
  readonly recent: readonly SponsoredBillView[];          // ≤ limits.sponsorshipsPerRole, newest first
}
export interface SponsoredBillView {
  readonly billRouteKey: BillRouteKey;                    // for billPath
  readonly billSlug: string;
  readonly billIdentifier: string;
  readonly billTitle: string;
  readonly sessionName: string;                           // legislative_sessions.name
  readonly activityOn: IsoDate | null;                    // sponsored_on, else introduced_on
  readonly activityBasis: 'sponsored' | 'introduced' | null;  // null exactly when activityOn is null
}
export interface RecentVoteView {
  readonly voteRouteKey: VoteRouteKey;                    // for votePath
  readonly votedOn: IsoDate;
  readonly chamber: Chamber;
  readonly question: string;
  readonly description: string | null;                    // untruncated; this page truncates
  readonly result: string;                                // as recorded
  readonly passed: boolean | null;
  readonly option: VoteOption;
  readonly rawOption: string;
  readonly bill: BillReference | null;                    // null for nominations, cloture, procedural (D15)
}

// read-models/legislator-page-limits.ts
export const LEGISLATOR_PAGE_LIMITS = { sponsorshipsPerRole: 10, recentVotes: 20 } as const;
```

Filtering is M2-05's job: `notRemoved` applies on every removable table on each path, withdrawn sponsorships are
excluded, and so are unresolved rows. The orderings follow geo's recent-activity queries. Index coverage is proven
by M2-05's tests.

### 4.3 Link targets (approved routes, M2-05 Q1 hierarchical)

| Target | Path | Built by |
|---|---|---|
| Legislator | `/legislators/<slug>` | this card. M2-08 and M2-09 link here through `legislatorPath`. |
| Bill | `/bills/us/119/hr/1`, `/bills/in/2026/hb/1001` | M2-07, through `billPath(view.billRouteKey)` or `billPath(vote.bill.routeKey)` |
| Vote | `/votes/us/119/2/senate/244`, `/votes/in/2026/senate/231` | M2-08, through `votePath(vote.voteRouteKey)` |

M2-05's snapshot guarantees link closure: every key a legislator view references has a page of its type, once that
type is built.

## 5. Page structure, accessibility and print

### 5.1 Outline

```
<body>  (base layout: skip link → banner → main → contentinfo)
  <main id="main-content">
    <h1>André Carson</h1>                                     (layout, heading = displayName)
    <p>{statusSentence}</p>
    <section> <h2>Details</h2> <dl>…</dl> <p>{seatDateNote}</p> </section>
    <section> <h2>Bills</h2> <p>intro</p>
      <section> <h3>Sponsored</h3> <p>explanation</p> <p>countSentence</p> <ul>…</ul> </section>   × roles of the level
    </section>
    <section> <h2>Recent votes</h2> <p>intro</p> <table>…</table> | <p>votesEmptySentence</p> </section>
    <section> <h2>Where this comes from</h2> <p>sourcesSentence</p> <p>authority sentence</p> </section>
  </main>
```

The sections have no `aria-label`, so they add no region landmarks. The headings carry the structure: in the
VoiceOver rotor, one `h1`, four `h2`, and two or four `h3`.

### 5.2 Bill lists

The list is `<ul>` of `<li>`. Each item holds:
- the identifier, as a link when `href` is set and as a `<span>` otherwise;
- ": " and the title;
- a second line with `sessionName`, and `dateLine` as `<time datetime="YYYY-MM-DD">`.

The link text is the identifier alone. Its purpose comes from the list item around it (2.4.4 in context).

### 5.3 Votes table

```html
<table>
  <caption>How Todd Young voted on the 20 most recent roll calls, newest first</caption>
  <thead><tr><th scope="col">Roll call</th><th scope="col">Date</th><th scope="col">Their vote</th></tr></thead>
  <tbody>
    <tr>
      <th scope="row"><a href="/votes/us/119/2/senate/512">S. 1234: …title…</a>
          <span class="block text-muted-foreground">On Passage. Result: Passed</span></th>
      <td><time datetime="2026-09-30">September 30, 2026</time></td>
      <td>Yes</td>
    </tr>
  </tbody>
</table>
```

- **Three columns** reflow at 320 px without horizontal scrolling. Cells use `overflow-wrap: anywhere`, and the
  result sits inside the row header rather than in a fourth column. There is no scroll container.
- **Row headers.** The roll call is the row header, so screen readers announce "S. 1234 …, Their vote, Yes".
- **No colour or icons:** positions and results are words.

### 5.4 Other specifics

- **Focus:** the global `:focus-visible` ring is unchanged. Nothing sets `outline: none`.
- **Target size (2.5.8):** links sit in list items and table cells at 18 px × 1.6 line height, about 29 px.
  List items get `space-y-2`. The browser check verifies the result.
- **Official website link:** the link text is "{Name}'s official website", followed by "({hostLabel})" as plain
  text. It opens in the same tab. Print appends the URL (C9).
- **Dates:** every date is in `<time datetime>`.
- **Names:** names with diacritics are left as they are. The VoiceOver pass checks how "just us" is read aloud.
- **No JavaScript:** no islands and no `client:*` directives. The audit enforces `javaScriptAllowed: false`.
- **Print:** add `thead { display: table-header-group; }` in `@media print`. Everything else uses the existing rules.
- **Motion:** nothing on the page animates.

## 6. Data flow

### 6.1 `just web-build`

1. Astro calls `getStaticPaths` once for `pages/legislators/[slug].astro`.
2. `getSitePages()` returns the memoised snapshot. The first caller across the page routes triggers M2-05's
   `readSitePages(await getBuildDatabase(), LEGISLATOR_PAGE_LIMITS)`.
3. `asOfDate = todayInIndiana(new Date())` runs once.
4. `assertDistinctRoutePaths('legislator', …)` runs over the 162 paths.
5. `toLegislatorPageModel(view, asOfDate)` runs for each view. It is pure and throws per §7. It returns
   `{ params: { slug }, props: { model } }`.
6. Each page's frontmatter reads `readDataFreshness` and renders `BaseLayout` around `LegislatorProfile`.
7. Astro writes `dist/client/legislators/<slug>/index.html`.
8. `web-check` runs html-validate, the audit (which prints "legislator: 162 pages"), and the weight check.
9. `a11y-browser`, now part of `check`, visits the first page and the largest page of each type. Each visit checks
   light and dark mode, a 320 px viewport, and reduced motion.

### 6.2 Incremental and `--since`

These do not apply: the site is rebuilt whole. Builds are a pure function of the database snapshot plus the
**build date**, because serving, incoming and former depend on the day. Tests pass the date explicitly.

## 7. Error taxonomy

| Situation | Model | Rendering / code |
|---|---|---|
| No live votes (tyler-johnson today, D18) | typed: `voteRows = []` | `votesEmptySentence` |
| A role of the level has no sponsorships | typed: section with `items = []` | "None in our records." |
| No live sponsorships at all (andy-zay) | typed | every role section reads "None in our records." |
| No live terms (andy-zay, D3) | typed: `no-seat-on-record` | status sentence. The details list keeps Party and Official website. |
| Term ended, or not yet begun | typed: `former` / `incoming` | status sentence and title change |
| `party` null on both term and legislator | typed | "Not in our records" |
| `websiteUrl` null | typed: `officialWebsite = null` | the row is omitted |
| Vote without a bill | typed: `bill = null` | truncated description, or the question |
| `passed` null | typed | the recorded `result` wording |
| `activityOn` null | typed: `dateLine = null` | no date line |
| Bill or vote page type not built yet | typed: `href = null` | plain text |
| Votes attributed to the wrong legislator (D18) | not detected here | rendered as stored. M2-14 fixes the source. |
| Sponsorship role not valid for the level | **thrown**, build fails | `WEB_STORED_DATA_INVALID` (`WebStoredDataInvalidError`, `sponsorships`/`role`) |
| Unknown sponsorship role, or jsonb shape | **thrown** by M2-05's assemblers | `WEB_STORED_DATA_INVALID` |
| `websiteUrl` not `http:`/`https:` | **thrown** | `WEB_STORED_DATA_INVALID` (`legislators`/`website_url`). We never emit an unsafe href and never hide one silently. |
| Slug, bill key or vote key cannot form a path; two legislators on one path | **thrown** by M2-05's `site-routes` | `WEB_ROUTE_KEY_INVALID` (`WebRouteKeyInvalidError`) |
| A list exceeds `LEGISLATOR_PAGE_LIMITS` | **thrown** `Error('impossible: …')` | programmer error |
| Bad calendar date string | **thrown** `RangeError` | programmer or data error |
| Database unreachable, or the role is not read-only | thrown by `getBuildDatabase` (M2-04) | `WEB_DATABASE_UNAVAILABLE`, `WEB_DATABASE_ROLE_NOT_READ_ONLY` |
| A page links to a page that is not built | audit failure | `broken-internal-link` (C2) |

## 8. Test plan

### 8.1 Acceptance criteria → tests

| AC | Test | Kind | File |
|---|---|---|---|
| All 162 legislator pages build from the production stand-in | Build against the test database seeded by M2-05's `insertReadModelScenario`. Its legislators cover: federal representative and senator; state senator and representative; inactive with no terms but one position; a removed term; a closed term followed by an open one. Assert one `legislators/<slug>/index.html` per `legislators` row (SQL count equals built count). Assert that the audit, weight check and html-validate pass. Assert that the inactive page contains "is not in office now", and that the closed-then-open legislator renders as serving. | integration | `src/build.integration.test.ts` (delta) |
| ″ | `audit-dist` prints a count per page type; `countPagesByType` is unit-tested | unit | `scripts/audit-dist.test.ts` (delta) |
| ″ (real data) | The tester records, on the card, a `just web-build` run against the production stand-in's reader role: `ls dist/client/legislators \| wc -l` = 162 and the audit line `legislator: 162 pages`. The orchestrator supplies the URL; agents never connect to `justus_production` themselves. | manual, recorded | card Test report |
| Complete HTML with no JavaScript | Each fixture rendered through the route with the Container API, `model` passed as props and freshness mocked as in `pages.a11y.test.ts`. Assert it starts with `<html lang="en">`, has one `h1`, no `<script`, and no `on*` attributes. | unit | `src/legislator-route.a11y.test.ts` |
| ″ | `javaScriptAllowed: false` on the legislator type; the audit enforces it on built pages | unit + check | `src/server/page-types.test.ts`, `web-check` |
| WCAG 2.2 AA (contrast, focus, target size, reflow at 400 %, reduced motion) | axe in jsdom with zero findings for the five fixtures through `legislator-profile.astro` inside the base layout. Also `sponsorship-group.astro` (empty and full) and `recent-votes-table.astro` (linked and gated). | unit | `src/components/legislator/legislator.a11y.test.ts` |
| ″ | `a11y-browser` in `just check`: the first and the **largest** legislator page, light and dark, axe with contrast and target size, 320 px scrollWidth, reduced motion | check | `justfile`, `scripts/browser-check-pages.ts` |
| ″ | `selectBrowserCheckPages` picks the first and the largest page per type, de-duplicated | unit | `scripts/browser-check-pages.test.ts` |
| Data tables carry header scope | The table has a `<caption>`, every `thead th` has `scope="col"`, each body row has exactly one `th scope="row"`, and there are 3 columns | unit | `legislator.a11y.test.ts` |
| Plain language in copy we write | Exact-string assertions for every §3.6 string by level, role, option and status. The reviewer reads the rendered fixtures. | unit + review | `src/server/legislator-copy.test.ts` |
| Self-hosted fonts, no third-party scripts | No `src`/`href` off-site except the official website `<a>`; no `<img>` (Q2) | unit | `legislator.a11y.test.ts` |
| Weight under the page-type budget | The `legislator` row; `check-page-weight` over the integration build and `web-check` | integration + check | `build.integration.test.ts`, `web-check` |
| Manual VoiceOver pass recorded at review | VoiceOver and Safari on andre-carson, mark-genda and andy-zay. Check rotor headings, the table read by row and column, the link list, and how "just us" is read aloud. Also 400 % zoom, print preview, and keyboard only. | manual | card Review |

### 8.2 Pure-logic unit tests

- **`selectSeatStatus`:**
  - serving (open term; closed term covering the date; inclusive `end_on` on its last day);
  - a re-elected member is serving, not incoming;
  - incoming (start tomorrow);
  - former (latest `end_on` wins);
  - no terms → no-seat-on-record;
  - two covering terms → latest start wins.
- **`toLegislatorPageModel`:**
  - role sections come in level order, with empty roles present;
  - a federal `author` throws `WEB_STORED_DATA_INVALID` with location `sponsorships`/`role`;
  - a `javascript:` website throws `WEB_STORED_DATA_INVALID` with location `legislators`/`website_url`;
  - `hostLabel` strips `www.`;
  - party falls back term → legislator → "Not in our records";
  - injected `LinkTargets` returning null give `href: null`, and returning paths give links;
  - with `DEFAULT_LINK_TARGETS`, links follow `isPageTypeBuilt`;
  - an over-limit list throws;
  - `dateLine` labels per basis;
  - a vote `bill` uses `bill.routeKey` and a sponsorship uses `billRouteKey`.
- **`legislator-copy`:**
  - office titles and seat phrases for all four level/chamber pairs;
  - every `VoteOption`, exhaustively (`satisfies Record<VoteOption, …>`);
  - result labels for `passed` true, false and null;
  - count sentences for 0, 1, the limit, and over the limit.
- **`build-date`:** `todayInIndiana` at 2027-01-03T04:59Z gives 2027-01-02, and at 05:00Z gives 2027-01-03.
- **`calendar-dates`** (only if created here): `'2025-01-03'` gives "January 3, 2025" under
  `TZ=Pacific/Kiritimati` and `TZ=America/Adak`; invalid dates throw.
- **`truncate-at-word`:** the boundary, below the limit, no space before the limit, and the ellipsis counted.
- **`page-types`:** `legislators/todd-young/index.html` is classified as legislator.
  `legislators/index.html`, `legislators/a/b/index.html` and `legislators/Todd/index.html` are unclassified.

Incoming, former and over-limit cases are not in recorded data. They use **in-memory mutations of a recorded
fixture**, following the M1-04 precedent.

### 8.3 Fixtures to record

`just web-record-legislator-fixtures` runs `scripts/record-legislator-fixtures.ts`:
- It connects through `createBuildDatabase` (reader role, asserted read-only).
- It refuses any database other than `justus`, as M2-05's recorder does.
- It calls `readLegislatorPages(db, LEGISLATOR_PAGE_LIMITS, { kind: 'keys', keys })` and throws if a key is
  missing.
- It writes pretty JSON with sorted keys to `src/components/legislator/fixtures/<slug>.json`.

`src/testing/legislator-page-fixtures.ts` parses each file with a zod schema typed `z.ZodType<LegislatorPageView>`.

| Fixture | Why |
|---|---|
| `todd-young.json` | federal Senate, statewide district (`number` null), Senate votes without bills (D15) |
| `andre-carson.json` | federal House, the most sponsorships (931 across both roles, so the over-limit count sentence), a Speaker `other` position (D13), the longest-title page |
| `mark-genda.json` | Indiana House with all four roles, undated sponsorships (`introduced` basis) |
| `tyler-johnson.json` | Indiana Senate, serving, **no live votes** (D18): the empty-votes state |
| `andy-zay.json` | inactive, **no terms, no sponsorships**, 6 votes (D3) |

**Drift rule.** If a named case changes before implementation, the implementer picks another legislator with the
same case using one SQL query and records the substitution on the card. Two changes are expected:
- If **M2-14 lands first**, Tyler Johnson gains his 301 votes. The no-votes case then comes from another live
  legislator with zero live positions. If none exists, it comes from an in-memory mutation of `tyler-johnson.json`
  with `recentVotes: []` and `voteTotal: 0`.
- If M2-12's roster re-run gives Zay a closed term, his fixture becomes the `former` case, and no-seat-on-record
  moves to a mutation.

## 9. Alternatives considered

**Route key.**
- **`legislators.slug` (chosen).** It is unique and sticky (C11), readable, and geo already returns it.
- **Bioguide or Open States id.** Rejected: opaque to readers, different per level, and the Open States form contains
  a slash.
- **Chamber + district.** Rejected: the URL would change owner at every turnover, and inactive legislators would
  have none.

**Links before M2-07/M2-08 exist.**
- **Gate on `PAGE_TYPES` (chosen, now M2-05's `isPageTypeBuilt`).** Links turn on in the same commit that adds the
  target page type, in any merge order.
- **Forcing a merge order.** Rejected.
- **Relaxing the audit.** Rejected.

**Status from `is_active` vs terms.** Terms are chosen, matching geo's rule and covering incoming and former.

**Full lists vs caps.** Caps are chosen (10 per role and 20 votes, approved Q4).

**Votes as a table vs a list.** A three-column table is chosen. A fourth column would need a focusable scroll
container at 320 px.

**Truncating titles.** Rejected for bill titles, which are official text and small in volume (D17). Truncation is
accepted only for bill-less vote descriptions, which reach 11,032 characters (D15).

**Own read call (v0.1) vs M2-05's snapshot.** The snapshot is chosen (M2-05). One transaction serves all page types
and guarantees link closure.

**A distinct page-model error code (v0.1 `WEB_PAGE_DATA_INCONSISTENT`).** Dropped. Both remaining checks are about
stored values, which `WEB_STORED_DATA_INVALID` already names, and route problems are `WEB_ROUTE_KEY_INVALID`
(§3.5).

**Working around D18 in the page,** for example hiding Senate votes from House members. Rejected: the page would
silently disagree with the stored data, and the fix belongs in ingest (M2-14).

## 10. Decisions (Gate 1, Dakota, 2026-12-19: "consider everything approved", all recommendations)

1. **Term dates.** Show "In this seat since {date}" with the note "This is the earliest date our records show them holding
   this seat without a break. They may have served longer." (§3.6; wording amended by M2-23, 2026-12-22)
2. **Photos.** None at launch. Self-hosted images may come in a later card.
3. **Email addresses.** Not shown. The page links the official website only.
4. **List lengths.** The 10 most recent bills per role and the 20 most recent roll calls, with totals stated. No
   "see all" pages in this card.
5. **Index and sitemap.** A `/legislators` index (grouped by chamber, plain list) plus a sitemap is follow-up card
   **M2-15**. It is not part of this card.
6. **Methodology copy.** Out of this card. The footer placeholder stays, and the page ends with "the official
   website above is the authority". The methodology page becomes its own page card once Dakota supplies the facts.
7. **Plain-language copy (§3.6).** Approved as written. The reviewer re-reads it on the rendered pages.

Related decisions from M2-05's gate on the same day: hierarchical bill and vote routes (M2-05 Q1). The five-minute
AC is `just web-build` wall time on the production stand-in (M2-05 Q2), which this card does not budget separately.

No open questions remain.
