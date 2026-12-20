# M2-07 design — Bill page (page card: combined research and design) (v0.2 — 2026-12-19)

Status: **approved by Dakota 2026-12-19 with all nine recommendations (§10); v0.2 amended to the M2-05 design
(`docs/design/M2-05-read-models-for-pages.md` §12.2), which wins where the two differed.** Card: `kanban/cards/M2-07-bill-page.md` (page-card variant,
`docs/working-methods.md` §1). Inputs: `docs/design/M2-04-web-scaffold.md`, `docs/design/M2-11-indiana-digests.md`,
`docs/design/schema.md` (Legislation, Votes, Summaries, Roles), `docs/plan/milestone-2.md`, `packages/web` on `main`
at `fd09948`, the CRS and LSA mappers in `packages/ingest`, and read-only SQL against the **dev** database (`justus`)
as the `justus_web` reader role. No production database was touched. Depends on M2-05 (read models); §3.1 now points at
M2-05's types rather than defining them.

**v0.2 changes (2026-12-19).** The approved Q1–Q9 answers are recorded in §10. The bill data comes from M2-05's
batched `getSitePages().bills`, and `WEB_BILL_NOT_FOUND` is gone. `BillSponsorshipView` has a closed role list, so
the unknown-role fallback is gone. Summary candidates arrive ordered, and the page takes `[0]`. `site-routes.ts` and
`route-patterns.ts` belong to M2-05. `IsoDate`/`IsoInstant` come from M2-05, and this card has no date module of its
own. The bill budget is 80 KiB. §0 (verified facts, 2026-12-11) is unchanged.

## 0. Verified facts

Dev database `justus`, 2026-12-11, queried as `justus_web` (`select current_user` → `justus_web`). Code at `fd09948`.

### 0.1 Bills and identifiers

| Fact | Evidence |
|---|---|
| 3,928 bills: **2,993 federal** (119th Congress, source `congress_gov`) and **935 Indiana** (2026 session, `openstates`); all hydrated (`detail_fetched_at` not null) | `select level, source, count(*) … from bills group by 1,2` |
| Types: federal `hr` 1,854, `s` 514, `hres` 362, `sres` 97, `sjres` 72, `hjres` 54, `hconres` 34, `sconres` 6; Indiana `hb` 452, `sb` 290, `sr` 70, `hr` 55, `scr` 26, `hcr` 25, `sjr` 13, `hjr` 4 | `group by level, bill_type` |
| **`hr` exists at both levels** (federal House bill vs Indiana House Resolution), so a route must carry the level | same query |
| `(level, session_id, bill_type, number)` is unique in practice (0 duplicates); `slug` is unique by constraint (`bills_slug_unique`) and always `<type>-<number>-<session>` (`hr-1-119`, `hb-1001-2026`) | `group by … having count(*) > 1`; `pg_indexes` |
| `identifier` is display-ready: `H.R. 1`, `HB 1001` | sample rows |
| `title` is never null. Length: federal median 41, max 1,955 (358 over 160 characters); Indiana median 31, max 355 | `percentile_cont` over `length(title)` |
| `official_title` is set on only 76 federal bills (written by the Senate vote loader from `document_title`, `packages/ingest/src/federal/senate/map-roll-call-vote.ts:410`) and differs from `title` on **8**. Indiana: 0 | `count(official_title)`, `official_title <> title` |
| **Federal short titles are not stored**: `bills.raw->'titles'` is only `{url, count}` (e.g. H.R. 1: 12 titles behind a link) | `raw->'titles'` for `hr-1-119` |
| **`bills.status` is null on every row** (the normalised status is "later" in schema.md) | `count(status)` = 0 at both levels |
| `latest_action_on` and `latest_action_text` are set on every bill. Federal: equal to the max action date on all 2,993. Indiana: differs on 62 (Open States order quirks, §0.3) | join to `max(acted_on)` |
| `source_url` (official bill page) set on all: `https://www.congress.gov/bill/119th-congress/house-bill/1`, `https://iga.in.gov/legislative/2026/bills/house/1001` | sample rows |
| Legislative dates are Drizzle `date()` columns in default (string) mode: `'2025-07-04'` | `packages/db/src/schema/legislation.ts:87-88,125` |

### 0.2 Sponsors

| Fact | Evidence |
|---|---|
| **Federal sponsorships store Indiana members only** (by design, M1-04 §"store Indiana members only"; `bill-detail-mapper.ts:71,208` filters `sponsor.state === context.stateCode`). 355 sponsor rows on 2,993 bills; 2,638 federal bills have no primary sponsor row; 416 have no sponsorship row at all (bills tracked through votes) | `sponsorships` by role; `not exists` counts |
| The federal primary sponsor of every bill is in `bills.raw->'sponsors'`: exactly one element on all 2,993, with `bioguideId, firstName, middleName?, lastName, fullName ('Rep. Arrington, Jodey C. [R-TX-19]'), party ('R' 1,776 / 'D' 1,208 / 'I' 9), state, district?` | `jsonb_array_length`, element sample |
| The federal cosponsor total is `raw->'cosponsors'->'count'` (also `countIncludingWithdrawnCosponsors`); the key is absent when a bill has no cosponsors | sample (`hr-845-119`: 37) |
| Indiana roles: `author` (is_primary, origin chamber), `coauthor`, `sponsor` (is_primary, second chamber), `cosponsor`; each row has `chamber`. All 4,486 Indiana and 3,454 federal rows resolve to a legislator today (`legislator_id` not null), but the column stays nullable | `count(legislator_id)` |
| No source order is stored for sponsors: `source_key` is `author:ocd-person/<uuid>` / `cosponsor:M001233:2026-06-30` | sample |
| Federal cosponsor rows carry `sponsored_on`, `is_original_cosponsor`, and `withdrawn_on` (2 withdrawals: `hr-9535-119`, `hr-5966-119`). Indiana rows carry no dates | `count(sponsored_on)`, `withdrawn_on is not null` |
| Max sponsorship rows on one bill: Indiana 81, federal 9 | `max(count)` per bill |
| 25 Indiana bills have no sponsorship row; all sampled are titled `Vehicle Bill.` | `not exists` sample |
| Legislator slugs exist for all 162 (`doug-miller`, `andre-carson`) | `legislators` |

### 0.3 Actions

| Fact | Evidence |
|---|---|
| Every bill has ≥ 1 live action. Per bill: federal median 3, p90 16, max **114** (H.R. 1); Indiana median 3, p90 24, max 64 | `percentile_cont` |
| **Federal `sequence` runs newest first** (0 of 3,050 adjacent pairs go up in date as sequence rises). **Indiana `sequence` runs oldest first**, but 202 adjacent pairs step back in date (e.g. `sb-179-2026` seq 29 → 30: 2026-03-12 → 2026-03-05) | `lag(acted_on) over (partition by bill_id order by sequence)` |
| `acted_at` exists only on federal (5,046 of 18,964); `chamber` is null on 6,653 federal actions and on Indiana's 162 `Signed by the Governor` | counts |
| **Federal duplicates**: 3,483 groups of live actions share `(bill, acted_on, description)`: Congress.gov reports one event from two systems with two `actionCode`s (H.R. 1: `Became Public Law No: 119-21.` with `type` `President`/`E40000` and `BecameLaw`/`36000`). Indiana: 9 groups | `group by bill_id, acted_on, description having count(*) > 1`; `raw` |
| Classifications: federal `intro-referral, floor, committee, calendars, president, discharge, became-law, resolving-differences, not-used, veto`; Indiana Open States classes (`reading-1`, `passage`, `executive-signature`, `became-law` …) | `unnest(classification)` |

### 0.4 Versions and official text links

| Fact | Evidence |
|---|---|
| Live versions: federal 4,274, Indiana 1,654. 17 federal bills have no version yet (`hr-10401-119`, `s-5535-119`); every Indiana bill has ≥ 1 | counts |
| **Federal `text_url` is `https://api.govinfo.gov/packages/BILLS-119hr1enr/htm`, which returns HTTP 401 without an API key. It must never be a reader-facing link.** Written by `govInfoTextUrl()` (`packages/ingest/src/federal/mappers/bill-detail-mapper.ts:187`) for the text fetcher | `curl -sI` → `401` (2026-12-11) |
| Federal `links` hold the public congress.gov files: `text/html` (4,273), `application/pdf`, `application/xml`, `application/uslm+xml`, e.g. `https://www.congress.gov/119/bills/hr1/BILLS-119hr1enr.htm` → HTTP 200 | `jsonb_array_elements(links)`; `curl -sI` → `200` |
| One federal version has no links and no `text_url`: `s-2398-119`, `type:public-law` "Public Law" | `text_url is null` |
| Indiana `links` = one `application/pdf` at `https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1001/HB1001.06.ENRS.pdf`, equal to `text_url`; public without a key [verified live in `docs/research/open-states-indiana.md:161`]. (A `HEAD` today returns the site's 691-byte HTML shell, so link checks must use `GET`.) | sample; research |
| Indiana `published_on` is null on all 1,654 versions; federal null on 78, **all `enr`** (enrolled) | counts by `source_key` |
| **Federal version `sequence` runs newest first, except the public-law version** (`PLAW-…` or `type:public-law`), which always has the highest sequence (70 of 70) and is the only cause of the 69 "date rises with sequence" pairs. Indiana `sequence` is the IGA print order (oldest first; M2-11 §4.2) | `lag(published_on)` checks |
| Version names are source text: federal `Introduced in House`, `Engrossed in House`, `Enrolled Bill`, `Public Law`; Indiana `Introduced House Bill (H)`, `Engrossed House Bill (S)` | samples |

### 0.5 Roll calls

| Fact | Evidence |
|---|---|
| Live votes with a bill: federal House 669, Senate 457; Indiana House 388, Senate 301. Per bill max **47** (H.R. 1), Indiana 23. 2,482 federal and 695 Indiana bills have none | counts |
| Every vote has `roll_call_number` and `voted_at`; federal votes carry `congress_session` (1/2) | counts |
| `source_id`: House `119-1-145`, Senate `119-1-00329`, Indiana `in:2026:house:rc:107` | samples |
| `result` is source text: federal `Passed`, `Motion Rejected`, `Amendment Agreed to` …; Indiana only `pass` (559) / `fail` (130). `passed` is set on all but 1 vote (a Speaker election, no bill) | `group by result, passed` |
| Senate bill votes carry `description` (457 of 457) and often `amendment_number` (`S.Amdt. 2817`); House bill votes have `amendment_number` on 92 and no description; Indiana has neither | counts |

### 0.6 Official summaries

| Fact | Evidence |
|---|---|
| `summaries`: `crs` 1,383 current + 3 non-current; `lsa` 871 current; **no `llm` or `human` row**; every row `model` and `prompt_version` null, `review_status = auto_approved` | `group by generator, is_current, …` |
| Bills with ≥ 1 current official summary on a live version: federal **1,304** of 2,993; Indiana **871** of 935 | join through `bill_versions` |
| **74 federal bills have more than one current CRS row** (one per version: H.R. 1 has 4). CRS rows carry `structured.actionDate` and `headline = actionDesc` (`crs-summary-mapper.ts:90,95`) | `having count(*) > 1` |
| At most one current `lsa` row per bill (M2-11 invariant), `headline` = the bill title | M2-11 §1.2 |
| `body_markdown` lengths: CRS median 795, p99 2,284, **max 168,310** (H.R. 1 "Public Law"; gzip −9 = **46,251 bytes**); 6 over 20,000. LSA median 402, max 9,893 | `percentile_cont`; `gzip -9 \| wc -c` |
| **What the Markdown contains.** LSA: one paragraph of escaped plain text (`escapeMarkdownText`, `packages/ingest/src/common/markdown-text.ts:10`): no markers, no line breaks. CRS (`crsHtmlToMarkdown`, `crs-summary-mapper.ts:194`): blank-line paragraphs (1,153 rows), single `\n` line breaks (210), `**strong**` (1,025), `*emphasis*` (262), `- ` bullet items (195; items can follow a paragraph line without a blank line), backslash escapes `\[ \] \* \_ \\ \`` (10), and the entities `&amp; &lt; &gt;` (39). No ordered or nested lists today (the mapper can emit them). No raw `<` or `>` anywhere | regex counts per generator |
| CRS output has unbalanced markers in the wild, e.g. `**Foreign … Act of 2024 \[ *sic* \]**` and `**…Act of 2026\n**` (a `<br>` inside `<strong>`) | samples |
| The reader role can read `summaries` and `bills.raw` (`TABLE_ACCESS`: public) | schema.md §Roles |

### 0.7 The web package today

| Fact | Evidence |
|---|---|
| `PAGE_TYPES` has `home` and `notFound`, 60 KiB document and 40 KiB font budgets; page cards add their row | `packages/web/src/server/page-types.ts:21-38` |
| The layout renders exactly one `h1` from `heading ?? pageTitle` (a string) | `packages/web/src/layouts/base-layout.astro:43` |
| The built CSS is 18,791 bytes, **4,754 bytes gzip −9** | `packages/web/dist/client/_astro/*.css` |
| The dist audit fails on any internal link that resolves to no built file | `packages/web/scripts/audit-dist.ts:50,99` |
| Print CSS appends external URLs and keeps `tr` unbroken | `packages/web/src/styles/global.css:104-131` |
| Test files may not live in `src/pages` (Astro routes every `.ts` there) | `packages/web/src/pages.a11y.test.ts:3-4` |
| Every `.astro` under `pages/`, `layouts/`, `components/` must be imported by some `*.a11y.test.ts` | `packages/web/src/templates-covered.test.ts` |
| `formatDisplayDate(instant: Date)` formats an instant in `America/Indiana/Indianapolis`. Applied to `new Date('2025-07-04')` (UTC midnight), it shows **July 3**. Legislative dates need a UTC formatter | `packages/web/src/server/data-freshness.ts:32-40` |

## 1. Context and scope

The bill page is one static page per tracked bill. It shows, in this order:

1. **Identity**: the identifier, the title, the official title where it differs, a one-line plain description
   ("A House bill in the 119th Congress, introduced May 20, 2025."), and a link to the official page.
2. **Where it stands**: the latest action and its date. This is the status (`bills.status` is empty, §0.1).
3. **Official summary**: one of three states (§4.3): the CRS summary (federal), the LSA digest (Indiana), or an
   honest "no official summary yet". Generated text can never reach it (§4.4).
4. **Sponsors**: the federal sponsor and cosponsor count, plus Indiana's members among the cosponsors; or Indiana's
   authors, coauthors, sponsors and cosponsors, grouped by role.
   **Amendment (orchestrator, 2026-12-19, from the M2-05 review):** a federal bill discovered but not yet detail-fetched
   (`detail_fetched_at` null; `raw` is the listing) arrives with `detailPending: true`, `federalSponsor: null` and
   `federalCosponsorCount: null`. The page then shows "Sponsor details not loaded yet" in the sponsor block and omits
   the cosponsor count rather than printing 0. This is a typed state, not an error; the summary and actions sections
   render whatever exists.
5. **Floor votes**: a table of the bill's roll calls, each linking to its M2-08 vote page.
6. **Bill text**: every version, linking to the official text (congress.gov HTML and PDF; IGA PDF).
7. **History**: a table of every action.

**Non-goals.**
- No derived status vocabulary (`introduced | passed_both | enacted …`). It is unpopulated; the latest action is the
  status (approved Q6).
- No federal short titles at launch: they are not stored (§0.1) (approved Q9).
- No bill index or search page, no sitemap, no per-version summary pages, no committee votes, no amendments as
  entities.
- No queries. M2-05 owns them. This card consumes `BillPageView` (§3.1) and owns everything from there to HTML.
- No generated or edited text of any kind in the summary block.

## 2. Module layout

The page follows the M2-04 split: **read model (M2-05) → pure page model (this card, Zone N) → templates (props in,
HTML out)**.

```
packages/web/src/
  pages/bills/[jurisdiction]/[session]/[type]/[number].astro   getStaticPaths over (await getSitePages()).bills → props { view }; renders
  components/bill/bill-identity.astro          identifier context line, title, official title, official page link, latest action
  components/bill/official-summary.astro        the three states; takes an OfficialSummaryBlock only
  components/bill/summary-body.astro            renders a SummaryDocument (paragraphs, lists, strong, emphasis, line breaks); no set:html
  components/bill/bill-sponsors.astro           federal and Indiana sponsor layouts
  components/bill/bill-roll-calls.astro         floor-votes table (caption, scoped headers) or the "no votes" sentence
  components/bill/bill-versions.astro           ordered list of versions with official links
  components/bill/bill-actions.astro            history table
  components/scrollable-table.astro             focusable, labelled region that scrolls a wide table at 400% zoom (shared; see §3.6)
  server/bill-page/bill-page-model.ts           pure: BillPageView → BillPageModel (ordering, dedupe, labels, link choice)
  server/bill-page/official-summary.ts          pure: the provenance guard and selection → OfficialSummaryBlock (branded)
  server/bill-page/summary-markdown.ts          pure: total parser of the stored Markdown subset → SummaryDocument
  server/bill-page/bill-vocabulary.ts           bill type, chamber, jurisdiction and party names (as const, satisfies)
  server/bill-page/bill-page-copy.ts            every sentence this page writes, in one reviewed place
  server/bill-page/published-link-builders.ts   PublishedLinkBuilders from isPageTypeBuilt + site-routes (§3.6)
  server/errors.ts                              + three codes (§5)
  server/page-types.ts                          + the `bill` row (BILL_BUILT_PATH_PATTERN from M2-05's route-patterns.ts; 80 KiB)
  server/bill-page/fixtures/*.json              recorded BillPageView JSON from the dev database (§8.3)
  testing/representative-bill-pages.ts          loads the fixtures as BillPageView values (dates stay strings)
  bill-page.a11y.test.ts                        axe + structure over every fixture (outside src/pages on purpose)
scripts/
  record-bill-page-fixtures.ts                  `just web-record-bill-fixtures`: readBillPages(db, { kind: 'keys', keys: [slugs] }) as the reader role
```

**Imported from M2-05, not built here:**
- `server/read-models/*`: `BillPageView` and its children, `IsoDate`, `IsoInstant`, `BillRouteKey`,
  `VoteRouteKey`, `SponsorshipRole`, `SPONSORSHIP_ROLES`, `OFFICIAL_SUMMARY_GENERATORS`, `readBillPages`.
- `server/site-pages.ts`: `getSitePages`.
- `server/site-routes.ts`: `billPath`, `toBillRouteParameters`, `votePath`, `legislatorPath`, `isPageTypeBuilt`,
  `assertDistinctRoutePaths`.
- `server/route-patterns.ts`: `BILL_BUILT_PATH_PATTERN`.

**Date formatting:** the one shared calendar-date formatter the orchestrator assigns (M2-05 §12.5). It must format
`IsoDate` strings in UTC (§0.7 trap). This card does not add its own.

Every `server/` file is Zone N (root `tsc -b`); every template is Zone T (`astro check`). One concept per file.

## 3. Public interfaces

### 3.1 Data needed from M2-05 (now defined by M2-05)

M2-05 §3.3 defines `BillPageView` and its children. This card consumes them as they are, with no mapping layer.
The v0.1 shape proposed here was adopted with these changes:
- `slug` was added;
- `SponsorshipView` became **`BillSponsorshipView`**, with `role: SponsorshipRole`, a closed list (`sponsor`,
  `cosponsor`, `author`, `coauthor`). An unknown stored role throws `WEB_STORED_DATA_INVALID` inside M2-05;
- `BillRollCallView.voteRouteKey` is the shared `VoteRouteKey`;
- `FederalSponsorView.isHouseMember` comes from `bills.chamber === 'house'` (no name parsing);
- `officialSummaryCandidates` arrive **ordered best-first** by `compareOfficialSummaryCandidates`: `crsActionDate`
  desc, `generatedAt` desc, `versionSequence` desc, `versionSourceKey` asc.

The SQL filter for official summary text (§4.4, layer 1) is M2-05's. It reads `OFFICIAL_SUMMARY_GENERATORS`:
`is_current and model is null and prompt_version is null and generator in ('crs','lsa')`, on a live version of the
bill. `OfficialSummaryCandidate` keeps the full `SummaryGenerator` type and the provenance columns, so this card's
guard can re-check them. M2-05's suite holds test S6.

**How the page gets its data:**
- `getStaticPaths()` awaits `(await getSitePages()).bills`. That is one repeatable-read, read-only snapshot shared
  with the legislator and vote pages, so every linked page exists in the same build.
- It returns `{ params: toBillRouteParameters(view.routeKey), props: { view } }` per bill, after
  `assertDistinctRoutePaths('bill', …)`.
- The frontmatter makes no bill query.

**Enumeration contract (dev database, 2026-12-11).**
- **Every row of `bills` is a tracked bill and gets a page.** Bills are never removed, so there is no filter.
- Dev holds **3,928: 2,993 federal (119th Congress) and 935 Indiana (2026)**.
- After M2-12, the 120th Congress and the 2027 session add rows. Paths stay unique because the session is in the path.
- There is no sampling knob (M2-05 §6.3). `just check` builds every bill.

### 3.2 Route (approved Q1: hierarchical; implemented in M2-05's `site-routes.ts`)

`/bills/us/119/hr/1` and `/bills/in/2026/hb/1001`. The segments are: jurisdiction (`JURISDICTION_SEGMENTS`: federal
→ `us`, state → `in`), session identifier, bill type, number. M2-05 builds:
- `billPath(key: BillRouteKey)`, `toBillRouteParameters(key)` and `assertDistinctRoutePaths` in
  `server/site-routes.ts`;
- `BILL_BUILT_PATH_PATTERN` (`/^bills\/(?:us|in)\/[a-z0-9]+\/[a-z]+\/[1-9]\d*\/index\.html$/`) in
  `server/route-patterns.ts`.

The rules this note set are carried over: session `[a-z0-9]+` (`2018ss1` passes), type `[a-z]+`, number a positive
integer. A bad key, or two bills on one path, throws `WEB_ROUTE_KEY_INVALID` and the build fails.

Paths contain no internal ids. schema.md rule 1 gains, at the orchestrator's hand, the sentence "bill pages use the
natural key path `(level, session, type, number)`".

### 3.3 Page model (`server/bill-page/bill-page-model.ts`)

```ts
export interface BillPageModel {
  readonly path: `/bills/${string}`;    // billPath(view.routeKey)
  readonly documentTitle: string;        // 'H.R. 1, 119th Congress' → layout adds ' | just us'
  readonly heading: string;              // h1: 'H.R. 1' (identifier only; the title is the next element, see §4.2)
  readonly metaDescription: string;      // title, cut at a word boundary to ≤ 155 chars with '…' (metadata only, never page text)
  readonly contextLine: string;          // 'A House bill in the 119th Congress, introduced May 20, 2025.'
  readonly title: string;
  readonly officialTitle: string | null; // null when absent or equal to title
  readonly officialPage: { readonly url: string; readonly label: string } | null; // 'Official page on congress.gov' | '… on iga.in.gov'
  readonly latestAction: { readonly date: DisplayDate; readonly description: string } | null;
  readonly summary: OfficialSummaryBlock;
  readonly sponsors: SponsorsModel;
  readonly rollCalls: readonly RollCallRowModel[];   // newest first (approved Q5; M2-05 order kept)
  readonly versions: readonly VersionItemModel[];    // oldest first, latest flagged
  readonly actions: readonly ActionRowModel[];       // newest first (approved Q5), federal duplicates collapsed (approved Q4)
}

export interface DisplayDate { readonly iso: IsoDate; readonly text: string } // <time datetime={iso}>{text}</time>

export type SponsorsModel =
  | {
      readonly kind: 'federal';
      readonly sponsor: PersonLinkModel;                 // 'Rep. Jodey C. Arrington (Republican, Texas, District 19)'
      readonly cosponsorCount: number;
      readonly indianaCosponsors: readonly PersonLinkModel[]; // with 'joined Jul 2, 2025' / 'withdrew Jul 22, 2026' notes
    }
  | {
      readonly kind: 'state';
      /** Fixed order: author, coauthor, sponsor, cosponsor; empty groups omitted; within a group by family name, then display name. */
      readonly groups: readonly { readonly role: SponsorshipRole; readonly heading: string; readonly people: readonly PersonLinkModel[] }[];
    };

export interface PersonLinkModel {
  readonly name: string;
  readonly detail: string | null;     // '(Republican)' / '(Republican, Texas, District 19)'
  readonly note: string | null;       // 'withdrew on July 22, 2026'
  readonly href: string | null;       // legislatorPath(slug) when published (§3.6); null → plain text
}

export interface RollCallRowModel {
  readonly date: DisplayDate;
  readonly chamberName: string;       // 'House' | 'Senate'
  readonly question: string;          // 'On the Amendment (S.Amdt. 2817)'
  readonly description: string | null;
  readonly href: string | null;       // votePath(voteRouteKey) when published (§3.6)
  readonly resultText: string;        // federal: source text; Indiana: 'Passed' | 'Failed' from `passed`
  readonly tallyText: string;         // '76 yes, 15 no, 9 did not vote' (present/not voting only when non-zero)
}

export interface VersionItemModel {
  readonly name: string;
  readonly date: DisplayDate | null;
  readonly isLatest: boolean;
  /** At most two: HTML first, then PDF. Empty → the 'no public link yet' sentence. */
  readonly links: readonly { readonly url: string; readonly label: string }[];   // 'Read “Enrolled Bill” (web page)' / '(PDF)'
}

export interface ActionRowModel {
  readonly date: DisplayDate;
  readonly chamberName: string | null;  // null → '—' plus visually hidden 'Not listed'
  readonly description: string;
}

/** Pure. Throws WEB_UNKNOWN_BILL_TYPE, WEB_UNOFFICIAL_SUMMARY, WEB_SUMMARY_INVARIANT, WEB_ROUTE_KEY_INVALID (via billPath) (§5). */
export function toBillPageModel(view: BillPageView, links: PublishedLinkBuilders): BillPageModel;

/** Federal: sequence descending with the public-law version last; Indiana: sequence ascending. Pure. */
export function orderVersions(level: GovernmentLevel, versions: readonly BillVersionView[]): readonly BillVersionView[];

/** Newest first: acted_on desc, then source order reversed into time order (federal sequence asc = newest first; Indiana sequence desc). Pure. */
export function orderActionsNewestFirst(level: GovernmentLevel, actions: readonly BillActionView[]): readonly BillActionView[];

/** Collapses live actions with the same acted_on and description into one, keeping the first non-null chamber. Pure. */
export function collapseDuplicateActions(actions: readonly BillActionView[]): readonly BillActionView[];

/** text/html first, then application/pdf; xml variants skipped; at most one of each. Pure. */
export function selectReaderLinks(links: BillVersionView['links']): readonly { readonly mediaType: 'text/html' | 'application/pdf'; readonly url: string }[];
```

Vocabulary (`bill-vocabulary.ts`). Each map is `as const satisfies` its key type, so a missing key is a compile
error:

```ts
export const FEDERAL_BILL_TYPE_NAMES = {
  hr: 'House bill', s: 'Senate bill', hjres: 'House joint resolution', sjres: 'Senate joint resolution',
  hconres: 'House concurrent resolution', sconres: 'Senate concurrent resolution', hres: 'House resolution', sres: 'Senate resolution',
} as const;
export const INDIANA_BILL_TYPE_NAMES = {
  hb: 'House bill', sb: 'Senate bill', hjr: 'House joint resolution', sjr: 'Senate joint resolution',
  hcr: 'House concurrent resolution', scr: 'Senate concurrent resolution', hr: 'House resolution', sr: 'Senate resolution',
} as const;
export const PARTY_NAMES_BY_CODE = { R: 'Republican', D: 'Democratic', I: 'Independent', ID: 'Independent', L: 'Libertarian' } as const;
/** Display order of Indiana groups. SponsorshipRole and SPONSORSHIP_ROLES are M2-05's (read-models/sponsorship-roles.ts). */
export const INDIANA_SPONSOR_ROLE_ORDER = ['author', 'coauthor', 'sponsor', 'cosponsor'] as const satisfies readonly SponsorshipRole[];
export const INDIANA_SPONSOR_ROLE_HEADINGS = {
  author: 'Authors', coauthor: 'Coauthors', sponsor: 'Sponsors in the second chamber', cosponsor: 'Cosponsors in the second chamber',
} as const satisfies Record<SponsorshipRole, string>;
```

How unknown values are handled:
- **Unknown bill type:** throws `WEB_UNKNOWN_BILL_TYPE`. The type vocabulary is closed by our own ingest mappers.
- **Unknown party code:** shown verbatim. Party is open text by schema rule 4.
- **Unknown sponsorship role:** cannot reach the page. M2-05 throws `WEB_STORED_DATA_INVALID` at the read
  boundary, so the v0.1 "grouped last" fallback is removed.

### 3.4 Official summary (`server/bill-page/official-summary.ts`)

```ts
declare const officialSummaryBrand: unique symbol;   // not exported: only this module can build the block

/** Which generators are official text. Exhaustive over the enum: a new generator is a compile error until classified. */
export const SUMMARY_GENERATOR_PROVENANCE = {
  crs: 'official', lsa: 'official', llm: 'generated', human: 'generated',
} as const satisfies Record<SummaryGenerator, 'official' | 'generated'>;

/** The generator a level's official summary must come from. */
export const OFFICIAL_SUMMARY_GENERATOR_BY_LEVEL = { federal: 'crs', state: 'lsa' } as const satisfies Record<GovernmentLevel, SummaryGenerator>;

export type OfficialSummaryBlock = { readonly [officialSummaryBrand]: true } & (
  | {
      readonly kind: 'crs';
      readonly body: SummaryDocument;
      readonly versionLabel: string;          // the CRS headline (actionDesc), e.g. 'Passed House'
      readonly actionDate: DisplayDate | null;
      /** Current CRS summaries on this bill besides the one shown (H.R. 1: 3). */
      readonly otherSummaryCount: number;
    }
  | { readonly kind: 'lsa'; readonly body: SummaryDocument; readonly versionName: string }
  | { readonly kind: 'none'; readonly level: GovernmentLevel }
);

/**
 * The guard and the selection. Pure. Every candidate must satisfy ALL of: generator === OFFICIAL_SUMMARY_GENERATOR_BY_LEVEL[level],
 * model === null, promptVersion === null, isCurrent === true. Any candidate that does not → throws WebUnofficialSummaryError
 * (the read model should have excluded it; reaching here is a programmer error, and the build stops rather than render).
 * The guard runs over EVERY candidate, not only the first. No candidates → { kind: 'none' }. Candidates arrive ordered
 * best-first by M2-05's compareOfficialSummaryCandidates; this function defines no ordering of its own.
 * crs: candidates[0], otherSummaryCount = length − 1. lsa: exactly one, else WebSummaryInvariantError (M2-11 invariant).
 */
export function selectOfficialSummary(level: GovernmentLevel, candidates: readonly OfficialSummaryCandidate[]): OfficialSummaryBlock;
```

### 3.5 Summary Markdown (`server/bill-page/summary-markdown.ts`)

```ts
export type SummaryInline =
  | { readonly kind: 'text'; readonly text: string }          // decoded: '\[' → '[', '&amp;' → '&'; never HTML
  | { readonly kind: 'strong'; readonly children: readonly SummaryInline[] }
  | { readonly kind: 'emphasis'; readonly children: readonly SummaryInline[] }
  | { readonly kind: 'lineBreak' };

export type SummaryBlock =
  | { readonly kind: 'paragraph'; readonly inlines: readonly SummaryInline[] }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: readonly (readonly SummaryInline[])[] };

export interface SummaryDocument { readonly blocks: readonly SummaryBlock[] }

/** Total (never throws) parser of exactly the subset crsHtmlToMarkdown and escapeMarkdownText emit (§4.5). Pure. */
export function parseSummaryMarkdown(bodyMarkdown: string): SummaryDocument;
```

### 3.6 Links to other page families (approved Q7: one shared mechanism)

The dist audit fails on internal links to pages that are not built (§0.7). This page uses M2-05's
`server/site-routes.ts`:
- `legislatorPath(slug)`;
- `votePath(key: VoteRouteKey)`;
- `isPageTypeBuilt(pageType)`, which is true once the type has a `PAGE_TYPES` row.

Links to an unbuilt page type render as plain text, so M2-06, M2-07 and M2-08 can merge in any order. The page
model takes the gate as an injected dependency to stay pure:

```ts
export interface PublishedLinkBuilders {
  readonly legislatorHref: (slug: string) => string | null;      // isPageTypeBuilt('legislator') ? legislatorPath(slug) : null
  readonly voteHref: (key: VoteRouteKey) => string | null;       // isPageTypeBuilt('vote') ? votePath(key) : null
}
/** From isPageTypeBuilt and site-routes' path functions (server/bill-page/published-link-builders.ts). */
export function publishedLinkBuilders(): PublishedLinkBuilders;
```

**Shared component.** `components/scrollable-table.astro` is also needed by M2-06 and M2-08. Whichever card lands
first creates it, and the others reuse it.

### 3.7 Page type (`server/page-types.ts`; approved Q2: 80 KiB)

```ts
/** Bill pages carry official text whole; H.R. 1's CRS summary alone is 46 KiB gzip (§0.6). Approved 2026-12-19 (Q2). */
const BILL_PAGE_DOCUMENT_BUDGET_KIBIBYTES = 80;

bill: {
  builtPathPattern: BILL_BUILT_PATH_PATTERN,          // from route-patterns.ts (M2-05)
  javaScriptAllowed: false,
  documentBudgetKibibytes: BILL_PAGE_DOCUMENT_BUDGET_KIBIBYTES,
  fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
},
```

### 3.8 Schema changes

None. No migration, no new column, no index. `bills.raw` is read for the federal sponsor and cosponsor count
(approved Q8), which the reader role already may.

### 3.9 Dependencies

None. The Markdown subset is parsed by ~120 lines of our own code (§9 explains why not `marked`/`markdown-it` plus a
sanitiser).

## 4. Data flow

### 4.1 Build

1. `[number].astro`'s `getStaticPaths()` awaits `(await getSitePages()).bills`, asserts distinct paths with
   `assertDistinctRoutePaths('bill', …)`, and returns `{ params: toBillRouteParameters(view.routeKey), props: { view } }`
   per bill.
2. The page frontmatter:
   - calls `readDataFreshness(await getBuildDatabase())`;
   - calls `toBillPageModel(view, publishedLinkBuilders())`;
   - passes the model to `BaseLayout` (`pageTitle = documentTitle`, `heading`, `description = metaDescription`) and
     the components.

   No bill query runs here, and templates never query.
3. Astro writes `dist/client/bills/<jurisdiction>/<session>/<type>/<number>/index.html`.
4. `just web-check` then runs html-validate, the dist audit (the `bill` page type, zero scripts, links resolve) and
   the weight check over every bill page.

### 4.2 Page structure (headings and landmarks)

```
<main id="main-content">
  h1  H.R. 1
  p.lead     An act to provide for reconciliation pursuant to title II of H. Con. Res. 14.      (title)
  p          Official title: …                                                               (only when different)
  p          A House bill in the 119th Congress, introduced May 20, 2025. Official page on congress.gov
  section[aria-labelledby]  h2 Where it stands      Latest action (<time>July 4, 2025</time>): Became Public Law No: 119-21.
  section    h2 Official summary                    §4.3
  section    h2 Sponsors                            federal: Sponsor / Cosponsors; Indiana: h3 per role group
  section    h2 Floor votes                         table or sentence
  section    h2 Bill text                           ol of versions
  section    h2 History                             table
</main>
```

- **The h1 is the identifier.** Titles reach 1,955 characters (§0.1), so the title is the lead paragraph
  immediately after the h1, not part of it. This keeps the heading list short for screen-reader navigation and
  keeps a 3xl heading readable at 400% zoom.
- **Document title:** `H.R. 1, 119th Congress | just us`.

### 4.3 The summary block: three states

All copy lives in `bill-page-copy.ts`. The body is rendered as
`<figure><blockquote>{summary-body}</blockquote><figcaption>…</figcaption></figure>`, because it is quoted text from
another author.

| State | When | Heading and copy (we write only the framing; the body is the source's, word for word) |
|---|---|---|
| `crs` | federal bill, ≥ 1 candidate | h2 "Official summary". Lead: "This summary was written by the Congressional Research Service, part of the Library of Congress. We show it word for word." Caption: "Congressional Research Service summary of the version “Public Law” (July 4, 2025)." When `otherSummaryCount > 0`: "The Congressional Research Service has written 3 other summaries of earlier versions. They are on the official page." (link to `officialPageUrl`) |
| `lsa` | Indiana bill, exactly 1 candidate | h2 "Official summary". Lead: "This digest was written by the Legislative Services Agency, which works for the Indiana General Assembly. We show it word for word." Caption: "Legislative Services Agency digest of the latest version, “Enrolled House Bill (H)”." |
| `none` federal | no candidate | h2 "Official summary". "There is no official summary of this bill yet. The Congressional Research Service writes summaries of many federal bills, and a summary can take weeks or months to appear. You can read the bill itself under “Bill text” below." |
| `none` Indiana | no candidate | h2 "Official summary". "There is no official digest of this bill yet. Indiana’s Legislative Services Agency usually publishes a digest when a bill is printed. You can read the bill itself under “Bill text” below." |

- **Only one CRS summary is rendered** (approved Q3): `candidates[0]` in M2-05's best-first order, which is the
  latest by action date. CRS bodies reach 46 KiB gzip (§0.6), so
  rendering all four of H.R. 1's would break any reasonable budget.
- **The `none` copy names no reason.** Vehicle bills, new introductions and resolutions all land here, and naming a
  reason would be a guess.

### 4.4 The guard: generated text can never render

Two independent layers:
- **The read model filters.** M2-05's SQL predicate (§3.1) returns only rows where:
  `is_current and model is null and prompt_version is null and generator in ('crs','lsa')`, on a live version of
  this bill.
- **The page model refuses.** `selectOfficialSummary` re-checks every candidate and throws on any violation. The
  checks are: the generator must be the one for the bill's level (crs for federal, lsa for Indiana), `model` and
  `promptVersion` must be null, and `isCurrent` must be true.

Supporting properties:
- **Compile-time.** `SUMMARY_GENERATOR_PROVENANCE` is `satisfies Record<SummaryGenerator, …>`. Adding a generator to
  the enum fails `tsc` until someone classifies it.
- **No other path in.** `OfficialSummaryBlock` is branded, so `official-summary.astro` cannot be handed anything
  `selectOfficialSummary` did not build. The fixtures go through the same function.
- **Continuous.** M2-11's QA check `summaries-official-only` keeps watching production data.

A row with another generator throws instead of being silently skipped. It would mean the read model's predicate is
wrong, and the convention is to fail fast: the build stops and no page ships with a guessed state. QA reports the row
by itself.

### 4.5 Rendering the stored Markdown safely

**Decision: our own total parser into a typed tree, rendered by Astro text interpolation.** There is no `set:html`
anywhere in `packages/web`, and no new dependency.

Parser rules (`parseSummaryMarkdown`), derived from what the two writers emit (§0.6):
1. Normalise `\r\n` to `\n`. Split into blocks on runs of blank lines.
2. Within a block, lines matching `^\s*(-|\d+\.)\s+` are list items. Leading indentation is ignored: nested lists are
   flattened, and their text is kept.
3. Consecutive item lines form one list, ordered when the first marker is `\d+.`.
4. Consecutive non-item lines form a paragraph, joined by `lineBreak` inlines. One block may yield a paragraph then a
   list (CRS writes `…sleep apnea;\n- expands…`).
5. Inlines:
   - A backslash before one of `\ * _ ` [ ]` yields that character as text. Any other backslash is literal.
   - `&amp;`, `&lt;` and `&gt;` decode to `&`, `<` and `>`. No other entity is decoded (none can occur:
     `escapeMarkdownText` escapes `&`).
   - Unescaped `**…**` becomes `strong` and `*…*` becomes `emphasis` when balanced within the paragraph or item.
   - **An unbalanced marker is dropped.** Every unescaped `*` is a marker our mapper wrote, not source text, so
     dropping it loses no words. This handles `**…Act of 2026\n**`.
   - `_` is never a marker. The mapper never emits `_` emphasis, and an escaped `\_` is text.
6. The parser never throws. Any input yields a document whose concatenated text equals the input's text, minus
   markers and escapes. Property test: for LSA bodies, the rendered text equals `normalizeDigestText(source)`
   byte for byte.

`summary-body.astro` maps each node to `<p>`, `<ul>`/`<ol>`/`<li>`, `<strong>`, `<em>` or `<br>`. Text goes through
`{text}` interpolation, which Astro escapes. Decoded `<` therefore becomes `&lt;` in the output again, and
`<script>` in a summary renders as visible text. Recursion uses `Astro.self`, at a depth of at most 2.

### 4.6 Ordering and dedupe

- **Actions**, newest first (approved Q5): sort by `acted_on` descending. Within a day, reverse the source's time order: for
  federal, `sequence` ascending is already newest first; for Indiana, `sequence` descending.
  - Federal duplicates are then collapsed by `(acted_on, description)` (approved Q4), keeping the first row's position and
    the first non-null chamber.
  - **Count shown:** all of them (max 114 today). Weight is small, since H.R. 1's descriptions gzip to under 5 KiB.
- **Roll calls**, newest first: they arrive in this order from M2-05, and the page keeps it. All are shown (max 47).
- **Versions**, oldest first, so the list reads as the bill's life:
  - Federal: `sequence` descending, with `PLAW-*` / `type:public-law` moved last.
  - Indiana: `sequence` ascending.
  - The last item is flagged "latest version".
- **Sponsors:** the Indiana groups use a fixed role order. Within a group, sort by `familyName ?? sponsorName`, then
  `displayName`, using `localeCompare('en')`.

### 4.7 Incremental behaviour

Not applicable. The page is a pure function of the database at build time. Re-running the build on unchanged data
gives byte-identical HTML (M2-04 §6). Only data, never "now", appears on the page.

## 5. Error taxonomy

| Situation | Model | Code / class |
|---|---|---|
| No official summary | typed: `OfficialSummaryBlock { kind: 'none' }`, honest copy | — |
| No versions (17 federal bills) | typed: empty list → "The text of this bill has not been published yet." | — |
| A version with no public link (`s-2398-119`) | typed: empty `links` → "No public link to this version yet." | — |
| No roll calls | typed: "There have been no recorded floor votes on this bill." For Indiana, the line adds: "Committee votes and voice votes are not recorded here." (source limits, `docs/research/open-states-indiana.md`) | — |
| No sponsorship rows on an Indiana bill (25, vehicle bills) | typed: "No authors are listed for this bill yet." | — |
| No cosponsors (federal) | typed: `cosponsorCount = 0` → "No cosponsors." | — |
| Unresolved sponsor (`legislator` null) | typed: the printed name, no link | — |
| Target page family not published | typed: `href: null` → plain text (§3.6) | — |
| `latestAction` null | typed: the section says "No actions recorded yet." (cannot happen today: §0.3) | — |
| Unknown party code | typed fallback: the code verbatim | — |
| Unknown sponsorship role | thrown in M2-05 at the read boundary | `WEB_STORED_DATA_INVALID` (M2-05 §7) |
| A summary candidate that is not official, not current, or the wrong generator for the level | thrown; build fails; never rendered | `WEB_UNOFFICIAL_SUMMARY` (`WebUnofficialSummaryError`, names bill path and generator; never the body) |
| Two current `lsa` candidates on one bill | thrown | `WEB_SUMMARY_INVARIANT` (`WebSummaryInvariantError`) |
| Bill type outside the vocabulary | thrown | `WEB_UNKNOWN_BILL_TYPE` |
| Route key fails the segment rules, or two keys share a path | thrown by M2-05's `billPath` / `assertDistinctRoutePaths` | `WEB_ROUTE_KEY_INVALID` |
| `raw.sponsors` / `raw.cosponsors` / `structured` / `links` fail zod | thrown in M2-05 at the boundary | `WEB_STORED_DATA_INVALID` |
| Malformed summary Markdown | none: the parser is total | — |

This card adds three classes, which extend `JustUsError` in `server/errors.ts`, with codes added to
`WEB_ERROR_CODES`: `WEB_UNOFFICIAL_SUMMARY`, `WEB_SUMMARY_INVARIANT` and `WEB_UNKNOWN_BILL_TYPE`.
`WEB_BILL_NOT_FOUND` and `WEB_BILL_ROUTE_INVALID` from v0.1 are dropped. There is no per-bill lookup to miss, and
routes are M2-05's.

## 6. Idempotency, rate limits, and retries

- **Idempotent.** The page is pure over the database contents, so a rebuild with unchanged data is
  byte-identical. Ordering is total: every sort ends on a unique key (`sequence`, `roll_call_number`, `sourceKey`).
- **No HTTP at build or at runtime.** Links point readers at congress.gov and iga.in.gov, and we never fetch them.
- **Rate limits do not apply.** M2-05 reads every page in one batched snapshot of 13 statements.
- **No retries.** A failed read fails the build loudly (M2-04 §6).

## 7. Configuration

- No new environment variable.
- No new CLI flag.
- New recipe `web-record-bill-fixtures`: it reads `WEB_DATABASE_URL`, refuses any database name other than `justus`,
  and runs `scripts/record-bill-page-fixtures.ts`.
- Constants:
  - `BILL_PAGE_DOCUMENT_BUDGET_KIBIBYTES = 80` (approved Q2);
  - `META_DESCRIPTION_MAX_CHARACTERS = 155`;
  - the copy in `bill-page-copy.ts`.
- `just check` builds every bill against the dev database: 3,928 pages today. There is no sampling knob (M2-05
  §6.3).

## 8. Test plan

### 8.1 Acceptance criteria → tests

| # | AC | Test | Kind | File |
|---|---|---|---|---|
| S1 | Summary block: three states | Render `official-summary.astro` from each fixture: H.R. 1 → `crs` with caption "Public Law" and "3 other summaries"; HB 1001 → `lsa` naming "Enrolled House Bill (H)"; SB 40 and S. 68 → `none` with the Indiana and federal copy respectively | unit | `src/bill-page.a11y.test.ts` |
| S2 | ″ | `selectOfficialSummary`: none → `none`; one crs → crs; four ordered crs → `[0]` with `otherSummaryCount` 3 (and it does not re-sort: a deliberately reversed input yields the reversed `[0]`, proving the order is M2-05's); one lsa → lsa; two lsa → `WEB_SUMMARY_INVARIANT`; an `llm` candidate at index 2 still throws (the guard checks every candidate) | unit | `server/bill-page/official-summary.test.ts` |
| S3 | **never shows generated text** | Each of the following candidates throws `WEB_UNOFFICIAL_SUMMARY`: **for every generator in `SUMMARY_GENERATORS` whose provenance is `generated` (`llm`, `human`)**; `crs` with `model` set; `crs` with `promptVersion` set; `crs` not current; `crs` on an Indiana bill; `lsa` on a federal bill. The test iterates the enum, so a new generator is covered automatically | unit | same |
| S4 | ″ | Full page render with a sentinel body `GENERATED-TEXT-SENTINEL` on an `llm` candidate: rendering rejects, and no HTML containing the sentinel is produced | unit | `src/bill-page.a11y.test.ts` |
| S5 | ″ | No `.astro` or `.vue` file under `src/` contains `set:html`, `innerHTML` or `v-html` | unit | `src/no-raw-html.test.ts` |
| S6 | ″ | (M2-05's suite, required by this card) On the test database, insert a current `llm` row and a current `human` row on live versions of a bill that also has a CRS row on another version. `readBillPages` returns only the CRS row. Removing the version under the CRS row (`removed_at`) yields no candidates | integration | M2-05's `read-bill-pages.integration.test.ts` |
| S7 | ″ (safe rendering) | `parseSummaryMarkdown`: paragraphs, `\n` breaks, `- ` lists after a paragraph line, `1.` ordered, flattened nesting, `**`/`*` balanced, unbalanced dropped (`**Act\n**`, `\[ *sic* \]`), every escape, the three entities, an unknown backslash kept, `_` literal, empty string → no blocks; never throws on 1,000 random strings (seeded) | unit | `server/bill-page/summary-markdown.test.ts` |
| S8 | ″ | A body of `&lt;script&gt;alert(1)&lt;/script&gt; \*x\*` renders as visible `<script>alert(1)</script> *x*` text: the HTML has `&lt;script&gt;` and no `<script`. For every LSA fixture, the rendered text equals the source digest normalised | unit | `components/bill/summary-body.a11y.test.ts` |
| H1 | Complete HTML, no JavaScript | Every fixture page through the Container API: `<html lang="en">`, one `h1`, no `<script`, no `on*=` attributes | unit | `src/bill-page.a11y.test.ts` |
| H2 | ″ | The built site: the `bill` type has `javaScriptAllowed: false`, and the audit passes over all 3,928 pages; `classifyBuiltPage('bills/us/119/hr/1/index.html')` is `bill`, and `bills/in/2026/hr/1/index.html` is also `bill` (not ambiguous) | check + unit | `web-check`; `server/page-types.test.ts` |
| W1 | WCAG 2.2 AA: axe | `runAxeOnHtml` on every fixture page and on each component in all its states: zero findings | unit | `src/bill-page.a11y.test.ts`, `components/bill/*.a11y.test.ts` |
| W2 | data tables carry header scope | Every `<table>` in every fixture page has a `<caption>`, and every `<th>` has `scope`. The votes table uses `scope="col"` headers plus the question cell as `<th scope="row">`. No table has an empty header | unit | `src/bill-page.a11y.test.ts` |
| W3 | headings | Heading outline per fixture is exactly h1 → h2 (six sections) → h3 (Indiana role groups only), with no skipped levels; html-validate `heading-level` on the build | unit + check | same; `web-check` |
| W4 | reflow at 400% | Each table sits in `scrollable-table.astro`: `role="region"`, `aria-labelledby` the caption id, `tabindex="0"`, `overflow-x: auto` (axe `scrollable-region-focusable` passes). `just a11y-browser` at 320 px shows `scrollWidth ≤ 320` for the document on H.R. 1 and HB 1001 (only regions scroll) | unit + browser recipe | `components/scrollable-table.a11y.test.ts`; `scripts/a11y-browser.ts` page list gains two bills |
| W5 | contrast, focus, reduced motion | No new colour, token or animation. A unit test asserts the bill templates use only token utilities (no arbitrary `[#…]`/`oklch(` class values); the token contrast suite and the motion rule already cover the rest | unit | `components/bill/no-raw-colours.test.ts` |
| W6 | plain language | `bill-page-copy.ts` sentences: each ≤ 25 words; no word from a short jargon list (`engrossed`, `enrolled`, `cloture`, `concurrence` …) in text **we** write (source text exempt). The reviewer reads the copy | unit + review | `server/bill-page/bill-page-copy.test.ts` |
| W7 | print | Print CSS: `.scrollable-table { overflow: visible }`; `[data-print="hide"]` on nothing essential. Manual print preview of H.R. 1 at review | review | `global.css` |
| F1 | Self-hosted fonts, no third-party scripts | The audit's zero-script rule (bill type); every `src`/`href` on bill pages is same-origin except `<a>` to `congress.gov`, `iga.in.gov`, `govinfo.gov` (allow-list test) | unit + check | `src/bill-page.a11y.test.ts`; `web-check` |
| F2 | Weight under the page-type budget | `PAGE_TYPES.bill` registered at 80 KiB document / 40 KiB fonts; `check-page-weight` over all built bill pages | check | `web-check` |
| F3 | ″ (deterministic worst case) | The H.R. 1 fixture page HTML, gzip −9, plus the measured CSS gzip (4.7 KiB today; read from the built file when present, else the constant) is under `BILL_PAGE_DOCUMENT_BUDGET_KIBIBYTES` | unit | `src/bill-page.weight.test.ts` |
| V1 | Manual VoiceOver pass | Reviewer, Safari + VoiceOver, H.R. 1 and HB 1001: rotor headings list (h1 + six h2), table navigation (ctrl-opt-arrows) reads column headers and the row header, the `blockquote` and its caption are announced, link list is unambiguous ("Read “Enrolled Bill” (PDF)") | manual | card *Review* |

### 8.2 Further unit tests

- Route tests live in M2-05's `site-routes.test.ts`. This card adds one assertion there: `billPath` matches
  `BILL_BUILT_PATH_PATTERN` for every bill fixture's `routeKey`.
- `bill-page-model.test.ts`:
  - `orderVersions`: H.R. 1's six versions come out `rh, eh, pcs, eas, enr, PLAW-119publ21`; HB 1001 by sequence;
  - `orderActionsNewestFirst`: `sb-179-2026`'s out-of-order rows;
  - `collapseDuplicateActions`: H.R. 1's `Became Public Law` pair → one row with chamber null; `Presented to
    President` pair → one row with chamber House;
  - `selectReaderLinks`: html before pdf, xml skipped, empty array, and **`text_url` is never consulted** (the view
    has no such field; a version with empty links yields no link);
  - `metaDescription` cut at a word boundary;
  - `officialTitle` null when equal to the title;
  - federal sponsor line: House member with a district; senator without one;
  - Indiana groups: order and sort; a group exists only for roles present;
  - withdrawn cosponsor note;
  - `resultText`: Indiana `pass`/`fail` → Passed/Failed;
  - `tallyText` omits zero counts.
- The page model's dates: H.R. 1's latest action `'2025-07-04'` renders `July 4, 2025` under
  `TZ=America/Indiana/Indianapolis`. This guards the §0.7 off-by-one trap through whichever shared formatter is
  assigned.
- `bill-page-model.test.ts` (links): with `legislatorHref`/`voteHref` returning null, sponsor names and vote
  questions render without `<a>`; with builders present, the hrefs equal `legislatorPath`/`votePath`.

### 8.3 Fixtures (recorded from the dev database, M2-04 §8.3 pattern)

`scripts/record-bill-page-fixtures.ts`:
- connects with `WEB_DATABASE_URL` and asserts the role is read-only;
- refuses any database not named `justus`;
- calls M2-05's `readBillPages(db, { kind: 'keys', keys: [the slugs below] })`. A missing slug is an error;
- writes `src/server/bill-page/fixtures/<slug>.json`, pretty-printed, keys sorted.

Trimming rules:
- **Only whole array elements are removed, never text inside a field.**
- Each fixture file records `{ recordedAt, database: 'justus', trimmed: { actions: [from, to] } | null }` beside the
  view.

| Fixture | Bill | Why | Trim |
|---|---|---|---|
| `hr-1-119.json` | H.R. 1 | worst case: 4 current CRS rows (168,310-char body), 114 actions with duplicates and `acted_at`, 47 roll calls, PLAW version, `enr` without a date, non-Indiana sponsor | none (it is the weight and reflow case) |
| `hb-1001-2026.json` | HB 1001 | LSA digest (2,919 chars), 6 versions without dates, 3 roll calls, all four Indiana roles | none |
| `sb-40-2026.json` | SB 40 | Indiana `none` (vehicle bill, `"None"` digest) | none |
| `s-68-119.json` | S. 68 | federal `none`, no roll calls | none |
| `hr-7567-119.json` | H.R. 7567 | CRS body with a bold title line and a 13-item list | actions trimmed to the newest 20 if > 20 |
| `hr-275-119.json` | H.R. 275 | CRS `\[ *sic* \]` inside `**…**` | actions trimmed to newest 20 if > 20 |
| `hr-9535-119.json` | H.R. 9535 | withdrawn Indiana cosponsor | none expected |
| `hr-10401-119.json` | H.R. 10401 | no versions yet | none |
| `s-2398-119.json` | S. 2398 | a version with no public link | none expected |
| `sb-179-2026.json` | SB 179 | Indiana actions out of date order | none |
| `hr-15-2026.json` | HR 15 (Indiana) | resolution, no digest, `hr` type at state level | none |

Fixture files are named by `view.slug`. `testing/representative-bill-pages.ts` exports `REPRESENTATIVE_BILL_PAGES` (name, view) for the axe tests. Every
fixture is also run through `toBillPageModel`, so the fixtures exercise the guard. The S4 sentinel test builds its
`llm` candidate by copying H.R. 1's real CRS candidate and changing only `generator`, `model` and `headline`. That is
a test input, not a stored fixture.

## 9. Alternatives considered

- **A Markdown library (`marked` or `markdown-it`) with `set:html`, plus a sanitiser (`sanitize-html` / DOMPurify).**
  Rejected:
  - It needs two new dependencies.
  - It needs `set:html`, the one door through which stored text could become markup.
  - It accepts far more syntax than the two writers emit (links, images, headings, raw HTML), and every extra
    construct is an unreviewed rendering path.
  - Our subset is fixed by our own mappers, so a total parser of exactly that subset is smaller and provably safe.
- **Escape everything and show the Markdown as plain text.** Rejected: readers would see `**` and `\[`, and CRS lists
  (195 summaries) would collapse into run-on lines.
- **Store HTML or a parsed tree at ingest.** Rejected for this card: it is a schema change and touches M1-04 and
  M2-11 for a display concern. The parser can move to `@just-us/shared` later if the digest emails (M4) need it.
- **Filter non-official rows silently in the page model, instead of throwing.** Rejected: a wrong predicate in the
  read model would then hide itself. Throwing makes the build fail where the bug is. QA covers the data side.
- **Bill route from `slug` (`/bills/hr-1-119`).** This is a simpler single segment and matches schema rule 1's
  wording. It was offered as Q1 and not chosen. The hierarchical path reads as the official citation, shows the jurisdiction (federal
  `hr` and Indiana `hr` differ only by the session suffix in the slug), and maps to `(level, session, type, number)`
  with no extra column.
- **Render all CRS summaries (`<details>` per version).** Rejected: H.R. 1's four bodies alone are about 140 KiB
  gzip, and `<details>` does not reduce transfer size.
- **A separate `/summary` sub-page for very long summaries.** This would keep the 60 KiB budget, at the cost of a
  second page type and a split reading path for 6 bills. Not chosen (Q2: 80 KiB).
- **Read `text_url` for the federal text link.** Rejected: it is the keyed GovInfo API (HTTP 401, §0.4). The stored
  congress.gov `links` are public. Building `www.govinfo.gov/content/pkg/…` URLs ourselves would be derived data
  with no stored source.
- **Actions as an ordered list rather than a table.** Lists read well. Tables were chosen because date, chamber and
  action are columns a reader compares, and the card requires header scope.
- **Show all federal duplicate actions verbatim.** This is the most literal option, but H.R. 1 would list
  "Became Public Law No: 119-21." twice and "Signed by President." twice, which reads as two events. Not chosen (Q4).

## 10. Decisions (Dakota, 2026-12-19: all nine recommendations approved)

| # | Question | Decision |
|---|---|---|
| Q1 | Route shape | **Hierarchical**: `/bills/us/119/hr/1`, `/bills/in/2026/hb/1001` (built by M2-05's `billPath`). schema.md rule 1 gains the natural-key-path sentence |
| Q2 | Bill weight budget | **80 KiB** document budget for the `bill` page type (fonts stay 40 KiB); official text stays whole on one page |
| Q3 | Several current CRS summaries (74 bills) | **Show the latest** (M2-05's ordered `[0]`), say how many others exist, and link to the official page |
| Q4 | Federal duplicate actions | **Collapse exact (date, text) duplicates on the page**; storage untouched |
| Q5 | Order of history and votes | **Newest first** for both; versions oldest first |
| Q6 | Status | **Latest action as the status** at launch; a derived status label is a separate card if wanted |
| Q7 | Cross-card links | **One shared mechanism**: M2-05's `site-routes.ts` with `isPageTypeBuilt` |
| Q8 | Federal sponsor source | **Read `bills.raw` sponsors and cosponsor count** (zod in M2-05); Indiana cosponsors from `sponsorships`; no schema change |
| Q9 | Federal short titles | **Not at launch**: `title`, plus `official_title` where different; `/titles` ingestion is a possible follow-up card |

No open questions remain for this card.
