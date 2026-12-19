# M2-08 design — Vote page (page card: combined research and design) (v0.2 — 2026-12-19; v0.1 2026-12-11)

Status: **approved by Dakota 2026-12-19** with all five recommendations (§10); amended the same day to M2-05's read-model
design (`docs/design/M2-05-read-models-for-pages.md` §12.3), which wins where the two differ. Card: `kanban/cards/M2-08-vote-page.md`. Page-card variant
(`docs/working-methods.md` §1): this note replaces a separate research document. Depends on M2-05 (read models), designed in
`docs/design/M2-05-read-models-for-pages.md`; §4 records what this page takes from it. Builds on M2-04 (`packages/web`, merged
2026-12-11).

## 0. Verified facts

Every number below was read on 2026-12-11 from the **dev** database `justus` as the read-only role `justus_web`
(`WEB_DATABASE_URL` from `.env`; the helper refused any other database name). No production database was touched.
Live web checks are marked *live*.

### 0.1 What is stored

| # | Fact | Evidence |
|---|---|---|
| F1 | **2,280 live roll calls**, none soft-removed: House (Congress.gov) 362 in 119-1 + 314 in 119-2 = **676**; Senate (senate.gov) 659 + 256 = **915**; Indiana (Open States, session `2026`) House 388 + Senate 301 = **689**. Every vote has a `roll_call_number`; no Indiana vote uses the hash-key fallback. | `select source, chamber, identifier, congress_session, count(*) … from votes join legislative_sessions … group by …` |
| F2 | **Federal positions are Indiana-only**: every House vote has exactly **9** positions and every Senate vote exactly **2**; Indiana votes have the whole chamber, **100** (House) and **49–50** (Senate). A 435-row table never occurs with the stored data. The chamber-wide outcome lives in the vote's counts (House totals 429–439, Senate 98–100). | per-vote `count(vote_positions)` min/max; decision on `kanban/cards/M1-04-congress-gov.md:50` ("Indiana-only for MVP; chamber outcome lives in the vote counts. Same policy for M1-05") and `kanban/cards/M1-05-senate-votes.md:12` |
| F3 | Unresolved voters (`legislator_id` null): **0** of 61,646 live positions. The column is nullable by design. | `count(*) filter (where legislator_id is null)` per source; `packages/db/src/schema/votes.ts:103-122` |
| F4 | Party on positions: federal positions carry it (0 nulls); **Indiana positions never do** (53,732 of 53,732 null; Open States records no party at vote time, `docs/design/M1-06-open-states.md` §3.8 "consumers join `terms`"). | `count(*) filter (where p.party is null)` |
| F5 | A term in the vote's chamber covering `voted_on` exists for every federal position and for 53,425 of 53,732 Indiana positions. The 307 others: **Andy Zay** (6 Senate votes to 2026-01-08, no term rows at all, `is_active` false) and **Blake Johnson** (301 Senate votes; his only term is House District 100). Never more than one covering term. | `exists (select 1 from terms t where … t.chamber = v.chamber and t.start_on <= v.voted_on and (t.end_on is null or v.voted_on <= t.end_on))` |
| F6 | **Upstream mis-resolution.** On all 301 Indiana Senate votes, the printed voter "Johnson" / "Johnson, B" carries Open States voter id `ocd-person/5fd5f8d8…` = Rep. Blake Johnson (HD 100, "current_role": Representative) inside the raw payload. Sen. Tyler Johnson (SD 14) has **zero** positions. Our data repeats an Open States error: a Senate vote page would name a House member. | `jsonb_path_query_array(raw, '$.**.votes[*] ? (@.voter_name like_regex "Johnson")')` on a Senate vote |
| F7 | Options in use: House `Yea`/`Aye`→yes, `Nay`/`No`→no, `Present`, `Not Voting`, and **`other` with a candidate's name** (`Johnson (LA)`, `Jeffries`) on the Speaker election 119-1-2, whose four counts are all **0**. Senate: yes/no/not voting only. Indiana: yes, no, `not voting` (1,758), `excused` (2,150); never present. | `group by source, option, raw_option` |
| F8 | Indiana `not_voting_count` = excused + not voting; the split survives in positions, and for all 689 Indiana votes the counts equal the position tallies exactly. Federal counts are chamber-wide and so never equal the 9 or 2 positions. | count-vs-positions check; `docs/design/M1-06-open-states.md:92` |
| F9 | `motion_kind`: House **always null** (676); Senate cloture 294, procedural 229, nomination 223, amendment 104, passage 65; Indiana passage 397, amendment 129, concurrence 87, conference_report 54, other 22. | `group by source, motion_kind` |
| F10 | `result` wording: federal is source wording ("Failed", "Nomination Confirmed", "Concurrent Resolution Rejected", "Point of Order Well Taken", "Johnson (LA)"); **Indiana is `pass`/`fail`** (559/130), always with `passed` set. `passed` is null only on the Speaker election. | `group by source, result, passed` |
| F11 | `majority_requirement`: House `1/2` (515) or `2/3` (159), 2 null; Senate `1/2` (766) or `3/5` (149); Indiana always null. | `group by source, majority_requirement` |
| F12 | **Votes without a bill: 465.** House 7 (no document: Speaker election, quorum calls, adjourn); Senate 458, all `PN` nominations, up to **107 documents** on one en bloc vote (119-1-00546; `description` 11,032 chars, `documents` 15,530 bytes). 92 House amendment votes have 2 documents (the bill and `HAMDT`). All 751 linked bills are hydrated (`detail_fetched_at` not null). | `group by source, document_type … where bill_id is null`; `jsonb_array_length(documents)` |
| F13 | Amendment numbers: Senate `S.Amdt. 6776` (171 votes); **House a bare number** (`235`, 92 votes; `documents` holds `{type: 'HAMDT', number: '235'}`); Indiana none. | sample rows 119-2-00242, 119-2-243 |
| F14 | **Vice President tie-breaks live only in `raw`** (`raw->'roll_call_vote'->'tie_breaker'`, `{by_whom, tie_breaker_vote}`): 8 votes, e.g. 119-2-00009 (50-50), 119-1-00226 (49-49), 119-1-00015 (Hegseth nomination). M1-05 deferred columns to M2/M4. | `jsonb_path_exists(raw, '$.**.tie_breaker ? (@.tie_breaker_vote != "")')`; `docs/design/M1-05-senate-votes.md:88,1530`; mapper `packages/ingest/src/federal/senate/map-roll-call-vote.ts:481` |
| F15 | Every vote has `voted_at`, and its Indianapolis calendar date equals `voted_on` for all 2,280. | `(voted_at at time zone 'America/Indiana/Indianapolis')::date <> voted_on` → 0 |
| F16 | Indiana questions name the bill: 685 of 689 start with the bill identifier ("HB 1065 - Niemeyer - 3rd Reading"); 4 do not ("Committee Report - Wesco", "Postpone Indefinitely - Johnson B", "Committee"). | prefix comparison with `bills.identifier` |
| F17 | Bill titles on voted bills: federal median 65 chars, p95 884, **max 1,955**; Indiana max 202. A title cannot go in the `h1`. | `length(bills.title)` |
| F18 | `source_url`: House = Clerk **XML** (`https://clerk.house.gov/evs/2026/roll100.xml`), Senate = LIS **XML**, Indiana = IGA roll-call **PDF**. *Live 2026-12-11:* `https://clerk.house.gov/Votes/2026100` and `…/Votes/20265` render "Roll Call 100" / "Roll Call 5"; `https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00244.htm` is the HTML twin of the XML. Missing numbers also return 200, so the derivation must come from a stored URL, never be guessed. | `select source_url`; `curl -L` with `grep 'Roll Call'` |
| F19 | Route uniqueness: `(level, chamber, session, congress_session, roll_call_number)` is unique across all 2,280 rows (including removed). Session identifiers are `[a-z0-9]+` (`119`, `2026`, `2018ss1`). Legislator slugs `craig-haggard`; bill slugs `hr-5103-119`, `hb-1065-2026`. | `group by … having count(*) > 1` → 0 rows; `legislative_sessions.identifier` |
| F20 | 162 legislators (161 active + Andy Zay inactive); 161 distinct legislators appear in positions. | `group by level, is_active` |
| F21 | Districts carry `number` and a long `name` ("Indiana House District 100", "Indiana's 7th congressional district", "Indiana (statewide, U.S. Senate)"). | `select … from districts` |

### 0.2 What exists in `packages/web` (M2-04)

| # | Fact | Evidence |
|---|---|---|
| W1 | `formatDisplayDate(instant)` formats in `America/Indiana/Indianapolis`, `dateStyle: 'long'`; `toDateTimeAttribute` gives the ISO instant. | `packages/web/src/server/data-freshness.ts:12,33-44` |
| W2 | `PAGE_TYPES` has `home` and `notFound`; budgets 60 KiB document / 40 KiB fonts shared by static types; page cards add their row. | `packages/web/src/server/page-types.ts:21-38` |
| W3 | Built pages are `format: 'directory'`, `trailingSlash: 'never'`, one external stylesheet. | `packages/web/astro.config.ts:47-49` |
| W4 | Base layout renders the single `h1` from `heading ?? pageTitle`, in `<main class="max-w-3xl px-4">`. | `packages/web/src/layouts/base-layout.astro` |
| W5 | Print CSS already keeps `tr` unbroken and appends URLs only to `http` links; `[data-print="hide"]` hides. | `packages/web/src/styles/global.css:104-135` |
| W6 | `a11y-browser` visits the **first** page it lists per type (320 px reflow, axe with contrast and target size); it joins `just check` from M2-06 (M2-04 Q1, approved 2026-12-08). | `packages/web/scripts/a11y-browser.ts:117-121`; `kanban/cards/M2-04-web-scaffold.md:12` |
| W7 | Every template must be imported by some `*.a11y.test.ts`. | `packages/web/src/templates-covered.test.ts` |
| W8 | Built size today: home HTML 817 B gzip; the one stylesheet 4,754 B gzip (18,791 raw); latin font 33,996 B. | `gzip -9` over `packages/web/dist/client` |
| W9 | `MOTION_KINDS` lives in `@just-us/ingest` (`packages/ingest/src/common/motion-kind.ts`), which the web package must not import. | file read |

### 0.3 Size estimate (real data)

The 100-row Indiana House table of `in:2026:house:rc:323`, rendered as `<tr><th scope="row"><a href>…</a></th><td>…</td>×3</tr>`
from real names, slugs, options, parties and district numbers: **12,439 bytes raw, 2,068 bytes gzip -9**. The 107-document en
bloc list: 15,530 bytes raw JSON, **3,586 bytes gzip**. A hypothetical 435-row table (only if the Indiana-only policy were
reversed) scales to about 54 KB raw and **about 9 KiB gzip** (linear extrapolation; repeating real rows compressed to
3.5 KiB, an underestimate). Worst real page: shell ≈ 1 KiB + CSS 4.7 KiB + table 2.1 KiB + document list 3.6 KiB + facts ≈ 1 KiB
→ **≈ 12–13 KiB** of the 60 KiB budget.

## 1. Context and scope

The vote page tells a resident what one roll call was, what happened, and how each legislator in scope voted, as a
complete static HTML page with no JavaScript. It delivers:

1. One Astro route that prerenders a page for **every live roll call** (2,280 on dev): `/votes/us/119/2/house/100`,
   `/votes/us/119/2/senate/244`, `/votes/in/2026/senate/231` (§3.1).
2. A pure mapper from M2-05's read model `VotePageView` to this card's page model `VotePageModel` that holds every string the page shows (headings,
   labels, sentences), so copy and ordering are unit-tested without rendering.
3. Templates: facts, "what was voted on", result and totals, the positions table with caption and header scope, and a
   full document list for en bloc votes.
4. The `vote` page type with its budget. The browser check reaches the largest vote page through M2-06's shared first-and-largest picker.

**Non-goals.** Querying the database (M2-05). Party breakdowns of the chamber ("Republicans 50 yes"): federal positions
are Indiana-only (F2), and the card does not ask for it. Client-side sorting or filtering. Committee votes. Positions of
non-Indiana members of Congress. Fixing the Johnson mis-resolution in ingest (F6; card M2-14, Q2). Generated
explanations of what a motion means (summaries are official text only). SEO metadata beyond title and description.

## 2. Module layout

```
packages/web/src/
  pages/votes/[...vote].astro                 getStaticPaths ← (await getSitePages()).votes; toVotePageModel; renders
  components/vote/vote-page-body.astro        the whole main content from a VotePageModel (no query); used by the page and the axe test
  components/vote/vote-facts.astro            <dl>: chamber, date and time, roll call and session, kind of vote
  components/vote/vote-subject.astro          "What was voted on": bill link, amendment, nomination, en bloc summary, or none
  components/vote/vote-result.astro           result sentence, totals <dl>, majority required, tie-break sentence, scope note
  components/vote/vote-positions-table.astro  focusable scroll region + <table> with caption, thead scope=col, th scope=row
  components/vote/vote-documents-list.astro   en bloc only: the full list of documents (a <ul>), after the table
  components/vote/vote.a11y.test.ts           axe + structure over every fixture (imports all six templates and the page)
  components/vote/fixtures/*.json             VotePageView (M2-05 read model) recorded from dev (§8.3)
  server/vote-page/vote-page-model.ts         toVotePageModel(data): VotePageModel (pure; composes the files below)
  server/vote-page/vote-heading.ts            heading, document title, description, subject (pure)
  server/vote-page/vote-labels.ts             as const label maps: chambers, options, motion kinds, majority requirements
  server/vote-page/vote-totals.ts             totals categories per level, Indiana excused split with consistency check
  server/vote-page/vote-positions.ts          row identity (linked / printed name), party, district, ordering, caption tally
  server/vote-page/official-record-link.ts    stored source_url → human-readable official page + link label
  server/calendar-dates.ts                    (delta to the shared date module, §3.4) formatDisplayTime(isoInstant)
  server/vote-page/*.test.ts                  unit tests per file
  testing/vote-fixtures.ts                    loadVoteFixture(name): reads a fixture file → VotePageView (plain JSON; nothing to revive)
  server/page-types.ts                        (delta) the `vote` row
scripts/
  record-vote-fixtures.ts                     records the §8.3 fixtures from dev: readVotePages(db, { kind: 'keys', keys }) as justus_web
```

Not in this card's layout, because M2-05 or M2-06 builds them and this card only uses them: `votePath`,
`toVoteRouteParameters`, `assertDistinctRoutePaths`, `isPageTypeBuilt` (M2-05 `server/site-routes.ts`),
`VOTE_BUILT_PATH_PATTERN` (M2-05 `server/route-patterns.ts`), `getSitePages` (M2-05 `server/site-pages.ts`), the
calendar-date helper and the first-and-largest page picker for `a11y-browser` (M2-06; see §3.4 and §8.1).

The client → mapper → loader → command layering maps to: M2-05 query (edge) → `toVotePageModel` (pure mapper) →
templates (pure render) → `astro build` (command).

## 3. Public interfaces

### 3.1 Routes (built by M2-05 in `site-routes.ts` and `route-patterns.ts`; the rules are this card's)

`VoteRouteKey` is M2-05's (`read-models/route-keys.ts`, §3.1 there), with exactly the fields below. `votePath`,
`toVoteRouteParameters` and `assertDistinctRoutePaths` live in M2-05's `server/site-routes.ts`;
`VOTE_BUILT_PATH_PATTERN` lives in M2-05's `server/route-patterns.ts` (constants only, so `page-types.ts` and
`site-routes.ts` do not import each other). This section fixes the rules they implement.

```ts
// M2-05 read-models/route-keys.ts
export interface VoteRouteKey {
  readonly level: GovernmentLevel;              // 'federal' | 'state'
  readonly chamber: Chamber;                    // 'house' | 'senate'
  readonly sessionIdentifier: string;           // '119' | '2026' | '2018ss1'
  readonly congressSession: number | null;      // 1 | 2 for federal; null for Indiana
  readonly rollCallNumber: number | null;       // null only for an Indiana hash-key vote
  readonly sourceId: string;                    // 'in:2026:senate:h:0123456789abcdef' supplies the hash fallback
}

// M2-05 server/site-routes.ts
/**
 * '/votes/us/119/2/house/100' | '/votes/us/119/2/senate/244' | '/votes/in/2026/senate/231' | '/votes/in/2026/house/h-0123456789abcdef'.
 * Unpadded numbers (Senate 00244 → 244). Throws WebRouteKeyInvalidError (WEB_ROUTE_KEY_INVALID) on an impossible key
 * (federal without congress session or roll call; a session identifier outside [a-z0-9]+; a state vote with neither
 * roll call nor a parsable hash source id `in:{session}:{chamber}:h:{16 hex}`).
 */
export function votePath(key: VoteRouteKey): `/votes/${string}`;
/** The `[...vote]` rest parameter: 'us/119/2/senate/244'. */
export function toVoteRouteParameters(key: VoteRouteKey): { readonly vote: string };

// M2-05 server/route-patterns.ts
/** Built file (relative to dist/client) of every vote page; registered in PAGE_TYPES. */
export const VOTE_BUILT_PATH_PATTERN =
  /^votes\/(?:us\/\d+\/[12]\/(?:house|senate)\/\d+|in\/[a-z0-9]+\/(?:house|senate)\/(?:\d+|h-[0-9a-f]{16}))\/index\.html$/;
```

Both levels share one segment order, jurisdiction → session → chamber → number, which is also M2-07's bill order
(`/bills/us/119/hr/1`) and the order M2-07 suggested for votes. For federal votes the session is the Congress plus its
session (`119/2`). Roll-call numbers are per chamber per session at both levels (`docs/research/open-states-indiana.md:309`),
so the chamber precedes the number.

### 3.2 Page type (delta to `page-types.ts`)

```ts
vote: {
  builtPathPattern: VOTE_BUILT_PATH_PATTERN,
  javaScriptAllowed: false,
  documentBudgetKibibytes: STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES,  // 60; worst real page ≈ 13 (§0.3)
  fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,                      // 40; one latin file, 33.2
},
```

### 3.3 The page model this card owns (`vote-page-model.ts`)

Every string a template prints comes from here; templates contain markup only.

```ts
export const POSITION_SCOPES = { wholeChamber: 'whole-chamber', indianaDelegation: 'indiana-delegation' } as const;
export type PositionScope = (typeof POSITION_SCOPES)[keyof typeof POSITION_SCOPES];

export interface VotePageModel {
  readonly documentTitle: string;        // BaseLayout pageTitle
  readonly heading: string;              // BaseLayout heading (the h1)
  readonly description: string;          // <meta name="description">
  readonly facts: readonly VoteFact[];   // rendered as <dl>
  readonly subject: VoteSubjectView;
  readonly result: VoteResultView;
  readonly positions: VotePositionsView;
  readonly documentList: VoteDocumentListView | null;   // en bloc only
  readonly officialRecord: OfficialRecordLink | null;
}

export interface VoteFact {
  readonly term: string;                 // 'Chamber' | 'Date' | 'Roll call' | 'Kind of vote'
  readonly detail: string;
  readonly dateTime?: string;            // present on the Date fact → <time datetime>
}

export type VoteSubjectView =
  | { readonly kind: 'bill'; readonly lead: string; readonly bill: LinkView; readonly billTitle: string;
      readonly amendmentLabel: string | null }
  | { readonly kind: 'nomination'; readonly text: string }                   // one nomination: its title
  | { readonly kind: 'several-documents'; readonly text: string }            // '74 nominations, voted on together. The full list is below.'
  | { readonly kind: 'none'; readonly text: string };                        // 'This roll call was not on a bill or a nomination.'

/** href null when the target page type is not built yet (link gating, §4.3): rendered as plain text. */
export interface LinkView { readonly href: string | null; readonly text: string }

export interface VoteResultView {
  readonly resultText: string;           // 'Passed' | 'Nomination Confirmed' | 'Johnson (LA)'
  readonly totals: readonly VoteTotalView[];   // in display order; each { label, count }
  readonly totalsScopeNote: string;      // 'These totals count the whole U.S. House.' | '… the whole Indiana Senate.'
  readonly majorityRequired: string | null;    // 'Two-thirds (2/3)'
  readonly tieBreakText: string | null;  // 'The vote was tied. The Vice President of the United States broke the tie by voting yes.'
}
export interface VoteTotalView { readonly label: string; readonly count: number }

export interface VotePositionsView {
  readonly sectionHeading: string;       // h2: "How Indiana's members voted" | 'How each member voted'
  readonly scopeNote: string | null;     // federal: "We list only Indiana's members. The totals above count the whole U.S. House."
  readonly caption: string;              // "Indiana's 9 U.S. House members: 6 yes, 3 no"
  readonly columns: readonly PositionColumn[];   // ['Name','Vote','Party','District'] or without 'District' (U.S. Senate)
  readonly rows: readonly PositionRowView[];     // already ordered (§5.4)
  readonly emptyText: string | null;     // set (and rows empty) when the vote has no positions
  readonly printedNameNote: string | null;       // set only when some row is a printed name
}
export const POSITION_COLUMNS = ['Name', 'Vote', 'Party', 'District'] as const;
export type PositionColumn = (typeof POSITION_COLUMNS)[number];

export interface PositionRowView {
  readonly key: string;                  // voter_key: stable, unique per vote
  readonly name: { readonly kind: 'linked'; readonly link: LinkView } | { readonly kind: 'printed'; readonly text: string };
  readonly voteText: string;             // 'Yes' | 'No' | 'Present' | 'Excused' | 'Did not vote' | raw option for 'other'
  readonly partyText: string;            // 'Republican' | 'Not on record'
  readonly districtText: string | null;  // '100' | 'Not on record'; null when the District column is absent
}

export interface VoteDocumentListView {
  readonly heading: string;              // 'All 74 nominations in this vote'
  readonly items: readonly string[];     // 'John Breslow, of Arizona, to be Ambassador to the Republic of Cyprus (PN 730-11)'
}

export interface OfficialRecordLink {
  readonly href: string;
  readonly text: string;                 // 'Official roll call from the Clerk of the U.S. House'
}                                        // | 'Official roll call from the U.S. Senate' | 'Official roll call (PDF) from the Indiana General Assembly'

/** Pure. Throws only on impossible states (§6). `links` is the injected link gate (§4.3). */
export function toVotePageModel(data: VotePageView, links: PublishedLinkBuilders): VotePageModel;
```

### 3.4 Dates and times (shared helpers, no module of this card's own)

M2-05 §12.5 notes that three page notes proposed a calendar-date formatter. This card proposes none: it uses the one
shared helper, M2-06's `formatCalendarDate(isoDate)` in `src/server/calendar-dates.ts` (or whichever module the
orchestrator assigns to the first page card to merge; the name follows that module). Dates arrive as M2-05's
`IsoDate` (`'YYYY-MM-DD'`) and `IsoInstant` strings (`read-models/view-primitives.ts`); nothing is revived to `Date`
in a view.

The only addition is a time-of-day formatter, added to the same shared module:

```ts
/** IsoInstant → '1:45 PM' in America/Indiana/Indianapolis (DISPLAY_TIME_ZONE). The page appends ' Eastern time'.
 *  Throws RangeError on a string that is not an ISO instant (programmer error: M2-05 produces it with toIsoInstant). */
export function formatDisplayTime(instant: IsoInstant): string;
```

The Date fact reads "September 24, 2026, 1:45 PM Eastern time" with `datetime` = the `votedAt` instant when it exists
(all 2,280 today, F15), else "September 24, 2026" with `datetime="2026-09-24"`. The date text always comes from
`votedOn` (the legislative date) through `formatCalendarDate`; the time comes from `votedAt`.

### 3.5 Errors (none of this card's own)

This card adds no error code. It relies on M2-05's two (`docs/design/M2-05-read-models-for-pages.md` §3.5, §7):
- `WEB_ROUTE_KEY_INVALID` (`WebRouteKeyInvalidError`): `votePath` on an impossible key, or two votes on one path
  (`assertDistinctRoutePaths('vote', …)`).
- `WEB_STORED_DATA_INVALID` (`WebStoredDataInvalidError`): a Senate `tie_breaker` or a `votes.documents` value that fails
  its recorded-shape zod schema, or a tie-break vote outside `Yea`/`Nay`/empty.

There is no per-page read, so the "enumerated vote missing at render" case of v0.1 cannot occur.

### 3.6 Schema changes

**None.** No migration. Tie-breaks are read from `raw` (Q3). Routes are computed from natural-key columns, so no
`votes.slug` column (alternative A2). One documentation nit for whoever next edits the schema: the comment on
`packages/db/src/schema/votes.ts:42` still says `'ocd-vote/<uuid>'`; Indiana source ids are `in:{session}:{chamber}:rc:{n}`.

### 3.7 Dependencies

**None added.** Plurals use `Intl.PluralRules` (Node built-in).

## 4. Data needed from M2-05

### 4.1 The read model (`VotePageView`, produced by M2-05)

M2-05 §3.4 adopted v0.1's `VotePageData` under the uniform name `VotePageView` (and `VotePositionData` as
`VotePositionView`), with `identity` renamed `routeKey` and `votedAt` an ISO string. M2-05's definition is
authoritative; it is copied here so this note reads on its own:

```ts
// M2-05 read-models/vote-page-view.ts
export interface VotePageView {
  readonly routeKey: VoteRouteKey;
  readonly source: SourceSystem;                           // 'congress_gov' | 'senate_gov' | 'openstates'
  readonly sessionName: string;                            // '119th Congress' | '2026 Regular Session'
  readonly votedOn: IsoDate;                               // 'YYYY-MM-DD'
  readonly votedAt: IsoInstant | null;                     // ISO string, not Date
  readonly question: string;
  readonly motionKind: string | null;
  readonly description: string | null;
  readonly result: string;
  readonly passed: boolean | null;
  readonly majorityRequirement: string | null;
  readonly counts: { readonly yes: number; readonly no: number; readonly present: number; readonly notVoting: number };
  readonly tieBreaker: VoteTieBreaker | null;              // senate_gov only, parsed from raw behind zod (Q3)
  readonly bill: BillReference | null;                     // { routeKey: BillRouteKey, slug, identifier, title }
  readonly amendmentNumber: string | null;
  readonly documents: readonly VoteDocument[];             // zod-parsed jsonb, file order
  readonly sourceUrl: string | null;
  /** Live positions as stored: Indiana's whole chamber, or Indiana's delegation only for federal votes. Any order; M2-08 orders. */
  readonly positions: readonly VotePositionView[];
}

export interface VoteTieBreaker { readonly byWhom: string; readonly option: 'yes' | 'no' }

export interface VotePositionView {
  readonly voterKey: string;
  readonly voterName: string;                              // as printed by the source
  readonly option: VoteOption;
  readonly rawOption: string;
  readonly positionParty: string | null;                   // vote_positions.party (null for every Indiana row)
  readonly legislator: {
    readonly slug: string; readonly displayName: string;
    readonly givenName: string | null; readonly familyName: string | null; readonly party: string | null;
  } | null;                                                // null when unresolved
  readonly seatAtVote: { readonly districtNumber: number | null; readonly termParty: string | null } | null;
  readonly seatedInOtherChamberAtVote: boolean;            // the wrong-Johnson guard (F6)
}
```

M2-05 owns the filtering (`notRemoved` on votes, positions and terms), the tie-break and documents parsers, and the
index evidence (its §5.3 V1–V2, §10.2).

### 4.2 The enumeration contract

`getStaticPaths` takes `(await getSitePages()).votes` (M2-05 `server/site-pages.ts`): every live roll call from one
read-only, repeatable-read snapshot shared with the legislator and bill pages, ordered canonically by M2-05. There is no
`listVotePages`, no `VotePageEntry`, and no per-page read.

- **Count on dev: 2,280** = 676 House (Congress.gov; 362 in 119-1, 314 in 119-2) + 915 Senate (senate.gov; 659 + 256) +
  689 Indiana (388 House, 301 Senate, session 2026). Positions to load: 61,646.
- **Paths:** `toVoteRouteParameters(view.routeKey)` for params; `assertDistinctRoutePaths('vote', …)` over all paths
  before returning (throws `WEB_ROUTE_KEY_INVALID`); dev has no duplicates (F19).
- **Link closure:** the snapshot holds every legislator and bill a vote references, so links resolve once their page
  types are built. Pages that link **to** vote pages (M2-06 recent votes, M2-07 roll calls) use `votePath`.

### 4.3 Route helpers and link gating

- M2-05 builds `server/site-routes.ts` (`legislatorPath`, `billPath`, `votePath`, `toVoteRouteParameters`,
  `isPageTypeBuilt`, `assertDistinctRoutePaths`) and `server/route-patterns.ts`. This card supplies only the rules in
  §3.1 and the `vote` row in `PAGE_TYPES`, which uses `VOTE_BUILT_PATH_PATTERN`.
- Bill links use `billPath(view.bill.routeKey)` → `/bills/us/119/hr/5103` (hierarchical routes, approved).
- **Links are gated by page type** (M2-06 §3.2): a legislator or bill link renders only when
  `isPageTypeBuilt('legislator' | 'bill')`; otherwise the name or identifier is plain text. The dist audit never sees
  a dangling link, so M2-06, M2-07 and M2-08 can merge in any order. The mapper receives the gate as injected link
  builders (`PublishedLinkBuilders`, M2-07 §3.6), which keeps `toVotePageModel` pure and lets tests cover both states.

## 5. Data flow and page design

### 5.1 Build

1. `pages/votes/[...vote].astro` `getStaticPaths()`: `const { votes } = await getSitePages()`;
   `assertDistinctRoutePaths('vote', …)`; return `votes.map((view) => ({ params: toVoteRouteParameters(view.routeKey),
   props: { view } }))`.
2. Frontmatter: `const model = toVotePageModel(Astro.props.view, publishedLinkBuilders())`; `readDataFreshness` for the footer (as on every page).
3. `<BaseLayout pageTitle={model.documentTitle} heading={model.heading} description={model.description} freshness>` wraps
   `<VotePageBody model={model} />`.
4. Astro writes `dist/client/votes/…/index.html`. `web-check` validates, audits (zero script, links resolve, one h1),
   and weighs every one of the 2,280 pages.

There is no `--since` or incremental mode: a static build renders every page from the current database (M2-04 §6).

### 5.2 Page outline (document order = reading order = tab order)

```
h1  {heading}
<dl> facts: Chamber · Date · Roll call · Kind of vote (omitted when motion_kind is null or 'other')
h2  What was voted on          → subject (bill link + title + amendment | nomination | "74 nominations…" | none)
h2  Result                     → "Result: {resultText}." · totals <dl> · majority required · tie-break sentence · totals scope note
h2  How Indiana's members voted | How each member voted
    [federal] scope note paragraph
    <section aria-labelledby="positions-caption" tabindex="0" class="table-scroll">
      <table> <caption id="positions-caption">{caption}</caption> <thead>…</thead> <tbody>…</tbody> </table>
    </section>
    [printed-name note, only when present]
h2  All 74 nominations in this vote   (en bloc only) → <ul>
h2  Official record            → external link (+ "Source: …" sentence)
```

### 5.3 Heading, title and description (`vote-heading.ts`)

| Case (dev example) | `h1` |
|---|---|
| Federal, bill, no amendment (119-2-100) | `On Motion to Recommit: H.R. 5103` |
| Federal, amendment to a bill (119-2-00242; 119-2-243) | `On the Amendment: S.Amdt. 6776 to S. 4668`; `On Agreeing to the Amendment: H.Amdt. 235 to H.R. 8595` (bare House numbers get `H.Amdt. `, F13) |
| One nomination (119-2-00241) | `On the Nomination: Angela Veronica Colmenero, of Texas, to be United States District Judge for the Southern District of Texas` (title of `documents[0]`, else `description`; max 245 chars on dev) |
| Several documents, no bill (119-2-00225, 74 PN) | `On the Nomination: 74 nominations voted on together` (all `PN` → "nominations"; mixed types → "items") |
| No document (119-1-2; quorum calls; adjourn) | `Election of the Speaker` (question alone) |
| Indiana, question starts with the identifier (685/689) | `HB 1065 - Niemeyer - 3rd Reading` (verbatim) |
| Indiana, question does not (4) | `HB 1032: Committee Report - Wesco` |

The bill title never goes into the `h1` (F17); it is the second line of "What was voted on", under the bill link
(`H.R. 5103` linking to `billPath(routeKey)`). Document title (`<title>`): `{h1} — {Chamber} roll call {n}, {date}`,
e.g. `On Motion to Recommit: H.R. 5103 — U.S. House roll call 100, March 25, 2026 | just us`, unique per page.
Description: `How Indiana's members of the U.S. House voted on roll call 100, March 25, 2026: On Motion to Recommit, H.R. 5103. Result: Failed.`
(Indiana: `How Indiana senators voted on …`).

Facts:

| Term | Detail |
|---|---|
| Chamber | `U.S. House` · `U.S. Senate` · `Indiana House of Representatives` · `Indiana Senate` |
| Date | `March 25, 2026, 3:22 PM Eastern time` (§3.4: shared `formatCalendarDate` + `formatDisplayTime`) |
| Roll call | federal `Roll call 100 in the 2nd session of the 119th Congress`; Indiana `Roll call 231 of the 2026 Regular Session` (hash key: `No roll call number in the official record`) |
| Kind of vote | `passage` Passage · `amendment` Amendment · `cloture` Cloture (a vote to end debate) · `concurrence` Agreeing to the other chamber's changes · `conference_report` Conference committee report · `nomination` Nomination · `procedural` Procedural motion; `other`, null (all House, F9) or an unknown value → the fact is omitted |

### 5.4 Result and totals (`vote-totals.ts`)

- **Result text:** Indiana (`openstates`) with `passed` set → `Passed` / `Failed` (the stored `pass`/`fail` is not
  plain English, F10); everything else → `result` verbatim.
- **Totals, federal:** Yes, No, Present, Did not vote, from `counts` (chamber-wide). Present is shown even when 0 for
  the House and Senate (it is a real option there). Scope note: "These totals count the whole U.S. House." When all four
  counts are 0 and some position is `other` (the Speaker election, F7), the totals list is replaced by the sentence
  "Members voted by naming a candidate, so there is no yes or no count." and the result reads `Result: Johnson (LA).`
- **Totals, Indiana:** Yes, No, Excused, Did not vote (Present only when non-zero). Excused and Did not vote come from
  the position tallies **when** the positions agree with the stored counts (true for all 689, F8); otherwise the stored
  four counts are shown with the label "Did not vote (includes excused)". This is a typed branch, not an error.
- **Majority required:** `1/2` "Simple majority (1/2)", `2/3` "Two-thirds (2/3)", `3/5` "Three-fifths (3/5)", any other
  value verbatim, null → omitted (all Indiana, F11).
- **Tie-break:** "The vote was tied. The Vice President of the United States broke the tie by voting yes." (`byWhom` is
  printed verbatim; `option` → "yes"/"no"). 8 votes on dev.

Totals are a `<dl>` whose `<dt>`/`<dd>` pairs sit in `<div>` rows (permitted by HTML), laid out as a wrapping grid.

### 5.5 Positions table (`vote-positions.ts`, `vote-positions-table.astro`)

**Rows.** One per live position. Per row:

| Field | Rule |
|---|---|
| Name | `legislator` set and `seatedInOtherChamberAtVote` false → link `{displayName}` to `legislatorPath(slug)` (plain text until the legislator page type is built). `legislator` null **or** `seatedInOtherChamberAtVote` true (F6) → the printed `voterName`, plain text, no link. |
| Vote | yes `Yes` · no `No` · present `Present` · excused `Excused` · not_voting `Did not vote` · other → `rawOption` verbatim (`Johnson (LA)`) |
| Party | first non-null of `positionParty`, `seatAtVote.termParty`, `legislator.party`; none → `Not on record`. A printed-name row uses `positionParty` only. |
| District | Indiana and U.S. House: `seatAtVote.districtNumber` as digits (`100`, `7`); no seat → `Not on record`. U.S. Senate: no District column (both senators represent the whole state; the caption says so). |

**Order (server-side, deterministic, recommendation Q1):** grouped by vote in the order Yes, No, Present, Excused, Did
not vote, then `other` options ordered by raw option text; within a group by family name, given name, display name
(printed names sort by the printed text), and finally by `voter_key` so equal names never reorder between builds.
Each row states its vote in text, so the order carries no meaning that the cells do not.

**Caption** (visible, the table's accessible name, and the summary line screen readers hear on entering the table):
- U.S. House: `Indiana's 9 U.S. House members: 6 yes, 3 no`
- U.S. Senate: `Indiana's 2 U.S. senators: 2 no`
- Indiana: `100 members of the Indiana House: 85 yes, 10 no, 3 excused, 2 did not vote`
- Speaker election: `Indiana's 9 U.S. House members: 7 voted for Johnson (LA), 2 voted for Jeffries`

Tallies list non-zero groups in row order; numbers use `Intl.PluralRules` for "member"/"senator".

**Markup** (styling by one component class in `global.css`, not per-cell utilities, to keep 100 rows small):

```html
<section class="table-scroll" aria-labelledby="positions-caption" tabindex="0">
  <table class="positions-table">
    <caption id="positions-caption">100 members of the Indiana House: 85 yes, 10 no, 3 excused, 2 did not vote</caption>
    <thead><tr><th scope="col">Name</th><th scope="col">Vote</th><th scope="col">Party</th><th scope="col">District</th></tr></thead>
    <tbody>
      <tr><th scope="row"><a href="/legislators/mike-andrade">Mike Andrade</a></th><td>Yes</td><td>Democratic</td><td>12</td></tr>
      …
    </tbody>
  </table>
</section>
```

- Vote is the second column so that the row header and the vote are adjacent both visually and in reading order.
- **No colour coding of votes.** Yes and No look alike. Colour would carry meaning (1.4.1) and implies a judgement
  (neutrality).
- **No sticky header.** At 400 % zoom a sticky header eats most of the viewport and can hide the focused link (2.4.11).
- **Printed-name note** under the table, only when a printed-name row exists: "Names without a link are printed as they
  appear in the official record. We could not match them to a legislator on this date."
- **Empty positions** (possible during a vacancy-only edge, 0 on dev): no table; the text "We have no record of how
  Indiana's members voted on this roll call." An empty table with headers is noise to a screen reader.
- **Federal scope note** above the region: "We list only Indiana's members. The totals above count the whole U.S. House."

### 5.6 What was voted on, document list, official record

- Bill: "This vote was on **H.R. 5103**" (link) followed by the bill's title as a paragraph; with an amendment:
  "This vote was on amendment S.Amdt. 6776 to **S. 4668**." The Senate `description` is not repeated when a bill is
  linked (it restates the title).
- Nomination (one): the nomination's title as a paragraph.
- Several documents: "74 nominations, voted on together. The full list is below." The `<ul>` section after the table
  lists `{title} ({type} {number})` per document in file order. The 11,032-character `description` is not printed: it
  repeats the titles.
- None: "This roll call was not on a bill or a nomination."
- Official record (`official-record-link.ts`, F18): `https://clerk.house.gov/evs/{year}/roll{n}.xml` →
  `https://clerk.house.gov/Votes/{year}{n}`; `…/vote{c}{s}/vote_{c}_{s}_{nnnnn}.xml` → same path with `.htm`; IGA PDF
  unchanged with "(PDF)" in the link text. A URL matching none of these is linked as stored with the text "Official
  record". Null → section omitted. Followed by "Source: Congress.gov" / "Source: U.S. Senate" / "Source: Open States,
  from the Indiana General Assembly".

### 5.7 Accessibility specifics (WCAG 2.2 AA)

| Criterion | How the page meets it | Checked by |
|---|---|---|
| 1.3.1 Info and relationships | `<caption>`; `<th scope="col">` for every header; `<th scope="row">` first cell of every body row; facts and totals as `<dl>`; headings h1 → h2 without skips; document list as `<ul>` | axe (`th-has-data-cells`, `td-headers-attr`, `scope-attr-valid`, `table-duplicate-name`), html-validate (`wcag/h63`), structural unit test |
| 1.3.2 Meaningful sequence | DOM order is the outline in §5.2; no CSS reordering | structural test |
| 1.4.1 Use of colour | vote text only, no colour | review |
| 1.4.3 / 1.4.11 Contrast | existing tokens only; table rules use `border` (decorative) | token test (M2-04), `a11y-browser` axe with contrast |
| 1.4.4 / 1.4.10 Reflow | 400 % of 1280 = 320 CSS px. Name and Party wrap at word boundaries; District shows digits only; table font 1rem with 0.25rem × 0.5rem cell padding, which fits four columns at 320 px for real names (Mike Andrade … Goss-Reaves). The focusable `section.table-scroll` (`overflow-x: auto`) is the safety net: if a long name still overflows, only the table region scrolls, the page does not (no two-direction scrolling of the page; tables are the 1.4.10 two-dimensional exception anyway). Long unbroken strings (`H.Con.Res. 89`) get `overflow-wrap: anywhere` in headings. | `a11y-browser` 320 px `scrollWidth` on the first and the **largest** vote page (M2-06's shared page picker), manual 400 % check |
| 2.1.1 Keyboard / no trap | the scroll region is `tabindex="0"`, so arrow keys scroll it when it overflows (axe `scrollable-region-focusable`); Tab leaves it normally, so it is not a trap (2.1.2) | axe, manual |
| 2.4.6 Headings and labels | descriptive h2s; caption names the table and summarises it; the region is named by the caption | axe, VoiceOver |
| 2.4.7 Focus visible | global `:focus-visible` ring. **The scroll region clips outlines**: `.table-scroll` gets `padding: 0.25rem` so the 3 px ring plus 2 px offset of first-column links is not cut off, and the region itself shows the ring when focused | `a11y-browser`, manual |
| 2.4.11 Focus not obscured | no sticky or fixed content | review |
| 2.5.8 Target size | name links sit one per row; row height ≥ 1rem × 1.6 + 0.5rem ≈ 33.6 px > 24 px, so 24 px circles centred on adjacent links do not intersect (spacing exception) | `a11y-browser` axe `target-size` |
| 2.3.3 / reduced motion | nothing animates | dist audit (motion rule present) |
| 3.1.5 Plain language | every string we write is in §5.3–5.6 and §5.8; source wording is quoted verbatim and labelled as such ("Result:", headings carry the official question) | review |
| No JavaScript | zero `<script>` on `vote` pages | dist audit |

### 5.8 Copy we write (complete list, for neutrality review)

"What was voted on", "Result", "How Indiana's members voted", "How each member voted", "Official record", "All N
nominations in this vote", "This vote was on", "This roll call was not on a bill or a nomination.", "N nominations,
voted on together. The full list is below.", "Members voted by naming a candidate, so there is no yes or no count.",
"These totals count the whole U.S. House/U.S. Senate/Indiana House of Representatives/Indiana Senate.", "We list only
Indiana's members. The totals above count the whole …", "The vote was tied. … broke the tie by voting yes/no.", "Names
without a link are printed as they appear in the official record. We could not match them to a legislator on this
date.", "We have no record of how Indiana's members voted on this roll call.", "Not on record", "Did not vote",
"Excused", "Present", "Yes", "No", the fact labels and motion-kind labels in §5.3, the majority labels in §5.4. None
describes a vote as good, bad, partisan, a defection or a party-line vote.

### 5.9 Print

- The table prints in full: `.table-scroll` gets `overflow: visible` and no padding or outline in `@media print`.
- `thead` repeats on each printed page (`display: table-header-group`, the browser default, stated explicitly).
- Rows never split (`tr { break-inside: avoid }`, already global).
- Internal links print as text only; the official record link prints its URL through the existing `a[href^="http"]::after` rule.
- Black on white through the existing print tokens.

### 5.10 How the table reads in VoiceOver (macOS, Safari) and what the review audit must check

Expected behaviour, which the reviewer confirms and records on the card (VO = Control-Option):

1. **Find it.** VO-U, Tables rotor lists "100 members of the Indiana House: 85 yes, 10 no, 3 excused, 2 did not vote".
   The Landmarks rotor lists the same name for the region. The Headings rotor lists the h1 and every h2 in §5.2 order.
2. **Enter it.** VO announces the caption, then "table, 4 columns, 101 rows" (the header row counts).
3. **Across a row** (VO-Right): each cell is announced with its column header, e.g. "Vote, Yes", "Party, Democratic",
   "District, 12". The first cell is announced as a row header containing the link "Mike Andrade".
4. **Down a column** (VO-Down in the Vote column): each cell is announced with its **row header**, e.g. "Mike Andrade,
   Yes", then "John Bartlett, Yes". This is the check that `scope="row"` works. Without it VO would read bare "Yes,
   Yes, Yes".
5. **Read a row** (VO-R) reads "Mike Andrade, Yes, Democratic, 12" in column order. **Read a column header** (VO-C)
   names the column.
6. **Links.** VO-U Links rotor: each legislator link has a unique name (the person's name); a printed-name row has no
   link and reads as plain text.
7. **Leave it.** Tab from inside moves to the next link after the table; the region is a single Tab stop before the
   first name link.
8. **Federal page.** The scope note is read before the table; the caption says "Indiana's 9 U.S. House members".

The audit must record, for one Indiana House page (100 rows), one U.S. Senate page (no District column, tie-break
sentence) and the en bloc page: steps 1–7 behave as described; the totals `<dl>` reads as a list of term/value pairs;
`<time>` is read as the date text; no "clickable" or "group" noise from the region beyond its name; the same pages at
400 % zoom in Safari have no page-level horizontal scroll; and print preview shows the whole table with repeating
headers.

## 6. Error taxonomy

| Situation | Model | Code / class |
|---|---|---|
| Unresolved voter (`legislator` null) | typed: printed-name row | n/a |
| Voter resolved to someone seated in the other chamber on that date (F6) | typed: printed-name row, party from position only | n/a |
| No seat at vote date (Andy Zay) | typed: linked name, District "Not on record" | n/a |
| Party unknown | typed: "Not on record" | n/a |
| `motion_kind` null, `other`, or unknown | typed: fact omitted | n/a |
| Unknown `majority_requirement` | typed: printed verbatim | n/a |
| Indiana positions disagree with stored counts | typed: stored counts, combined label | n/a |
| All counts 0 with candidate options (Speaker) | typed: candidate sentence | n/a |
| No positions | typed: empty sentence instead of a table | n/a |
| `source_url` null or unrecognised | typed: section omitted / linked as stored | n/a |
| Federal key without congress session or roll call; bad session identifier; unparsable Indiana hash source id | thrown at build (`votePath`) | `WEB_ROUTE_KEY_INVALID` (M2-05) |
| Two votes map to one path | thrown at build (`assertDistinctRoutePaths`) | `WEB_ROUTE_KEY_INVALID` (M2-05) |
| Tie-break raw or `documents` malformed; tie-break vote outside Yea/Nay/empty | thrown at build (M2-05's zod parse) | `WEB_STORED_DATA_INVALID` (M2-05) |
| Vote option outside `VOTE_OPTIONS` | impossible (Postgres enum); exhaustive `switch` with `never` check throws | n/a |
| Page over budget, script present, dangling link, unclassified page | `web-check` report, exit 1 | M2-04 scripts |

A failed build is the right outcome for every thrown case: a wrong public page about how someone voted is worse than a
late deploy.

## 7. Idempotency, rate limits, retries; configuration

- The page is a pure function of `VotePageView`: same database → byte-identical HTML (ordering has a total tiebreak on
  `voter_key`; no "now" is rendered except the freshness footer, which is data).
- No external HTTP at build. The official-record links were verified once (F18) and are derived, not fetched.
- **Configuration:** none new. `WEB_DATABASE_URL` as in M2-04. There is no sampling knob (M2-05 §6.3): every vote page
  is built, validated and weighed.

## 8. Test plan

### 8.1 Acceptance criteria → tests

| AC | Test | Kind | File |
|---|---|---|---|
| Positions table passes a screen-reader audit (header scope, caption, row/column navigation) | For every fixture: the table's first child is `<caption>` with the expected text; every `thead th` has `scope="col"`; every `tbody tr` has exactly one `th scope="row"` and it is the first cell; column count equals `columns.length` (3 for U.S. Senate); row count equals positions; the region has `tabindex="0"` and `aria-labelledby` pointing at the caption id | unit (Container API + jsdom) | `components/vote/vote.a11y.test.ts` |
| ″ | axe over every fixture rendered inside the base layout: zero findings (includes table rules and `scrollable-region-focusable`) | unit | same |
| ″ | Ordering: Yes → No → Present → Excused → Did not vote → other by raw text; family → given → display name → voter key; printed names sort by printed text; stable under input shuffle (property-style over 20 shuffles of the 100-row fixture) | unit | `server/vote-page/vote-positions.test.ts` |
| ″ | Row identity: unresolved → printed; `seatedInOtherChamberAtVote` → printed with position party only (Johnson fixture); no seat → linked + "Not on record" (Zay fixture); party precedence position → term → legislator; link gating: with the legislator and bill types unbuilt, names and the bill identifier are plain text (href null) and with them built they link | unit | same |
| ″ | Caption tallies and plurals: 9 members, 1 member, 2 senators, 1 senator, candidate options, zero groups omitted | unit | same |
| ″ | Manual VoiceOver pass per §5.10 | manual (review) | card *Review* |
| Complete HTML with no JavaScript | dist audit: every `vote` page has zero `<script>`, one `h1`, `main#main-content`, resolving internal links | check recipe | `scripts/audit-dist.ts` (existing) |
| ″ | Rendered page for each fixture contains no `<script` and starts with `<html lang="en">` | unit | `vote.a11y.test.ts` |
| ″ | `votePath` vectors: House 119-2-100, Senate 119-2-00244 → `/244`, Indiana `in:2026:senate:rc:231`, hash fallback, `2018ss1`; throws `WEB_ROUTE_KEY_INVALID` on federal null session, null roll call, `2026 ` session, unparsable hash; every vector's built path matches `VOTE_BUILT_PATH_PATTERN`; `classifyBuiltPage` returns `vote` for them and nothing else matches (no ambiguity with home/404, and later with legislator/bill) | unit | M2-05's `server/site-routes.test.ts` carries the vectors (this card lists them); `server/page-types.test.ts` here |
| WCAG 2.2 AA via the toolchain (contrast, focus, target size, reflow 400 %, reduced motion; header scope; plain language) | `a11y-browser` visits the first and the **largest** page per type through M2-06's shared picker (`scripts/browser-check-pages.ts`); for `vote` the largest is the 100-row Indiana House page or the 107-document en bloc page; axe with contrast and target size, `scrollWidth ≤ 320`, reduced motion. No picker of this card's own | check recipe (in `check` since M2-06) | `scripts/a11y-browser.ts` |
| ″ | html-validate over every built vote page | check recipe | existing |
| ″ | Copy: heading table §5.3 (all seven cases), title and description, facts (dates incl. a DST date and a host `TZ=Asia/Kolkata` run), motion-kind and majority labels (incl. unknown → verbatim/omitted), result text (Indiana pass/fail → Passed/Failed, federal verbatim, `passed` null), totals per level incl. Speaker and the Indiana consistency fallback, tie-break sentence, scope notes | unit | `vote-heading.test.ts`, `vote-totals.test.ts`, `vote-page-model.test.ts`; `formatDisplayTime` cases in the shared `calendar-dates.test.ts` |
| ″ | Official record derivation: House XML → Clerk HTML (roll 5 and 100), Senate XML → `.htm`, IGA PDF unchanged with "(PDF)", unknown URL → as stored, null → omitted | unit | `official-record-link.test.ts` |
| Self-hosted fonts, no third-party scripts; weight under budget on built output | `web-weight` over all 2,280 vote pages against the `vote` row; audit confirms no off-origin `src`/`href` except `<a>` to official sources | check recipe | existing scripts |
| ″ | `PAGE_TYPES.vote` exists with `javaScriptAllowed: false` and the 60/40 budgets | unit | `page-types.test.ts` |
| Manual VoiceOver pass recorded at review | §5.10 checklist on three pages | manual | card *Review* |

Template coverage (`templates-covered.test.ts`) fails until `vote.a11y.test.ts` imports all six vote components and the
page file; the page file is rendered with `getSitePages` mocked and `Astro.props.view` from a fixture (the M2-04
`pages.a11y.test.ts` pattern).

### 8.2 Integration

- On the test database seeded through M2-05's `insertReadModelScenario` (M2-05's suite owns the query tests): one end-to-end build
  test that a vote page for a seeded House vote, Senate tie-break vote and Indiana vote is emitted at its `votePath`, with
  the expected caption, and that a soft-removed vote emits no page. File: `src/votes-build.integration.test.ts`, folded
  into M2-04's `build.integration.test.ts` if that is cheaper to run.

### 8.3 Fixtures (recorded from dev, trimmed only by dropping `raw`-sized fields M2-05 might add; never fabricated)

`scripts/record-vote-fixtures.ts` calls `readVotePages(db, { kind: 'keys', keys: [{ source, sourceId }, …] })` as
`justus_web` against dev only (refusing any other database, like M2-05's recorder; a key that matches nothing is an
error) and writes each `VotePageView` as JSON under `src/components/vote/fixtures/`. Views are plain JSON (`votedAt`
is already an ISO string), so `loadVoteFixture` only reads and types the file. M2-05's own row fixtures
(`rows/vote-page-rows.json`) cover the query side; these cover the page:

| Fixture | Why |
|---|---|
| `us-house-119-2-100.json` | bill vote, Failed, majority `1/2`, 9 rows, motion kind null |
| `us-house-119-2-243.json` | House amendment with bare number `235` and 2 documents |
| `us-house-119-1-2.json` | Speaker election: `other` options, all counts 0, `passed` null, no document |
| `us-senate-119-2-00244.json` | bill (H.Con.Res. 89) rejected, 2 rows, no District column |
| `us-senate-119-2-00242.json` | Senate amendment to S. 4668 |
| `us-senate-119-2-00241.json` | one nomination |
| `us-senate-119-1-00546.json` | en bloc, 107 documents (heaviest document list) |
| `us-senate-119-2-00009.json` | VP tie-break, 50-50 |
| `in-2026-house-403.json` | 100 rows with excused 7, did not vote 1, no 25 (heaviest table) |
| `in-2026-senate-12.json` | Senate vote with Andy Zay (no seat) and the "Johnson" mis-resolution |
| `in-2026-house-8.json` | question without the bill identifier ("Committee Report - Wesco") |

Unresolved voters do not occur on dev (F3). The unresolved case is a one-field inline edit of a parsed fixture in the
test (`legislator: null` on one row), the M1-05 precedent for invariants, not a fabricated fixture file.

## 9. Alternatives considered

- **A1 Route shape.** *Chosen:* hierarchical `/votes/us/{congress}/{session}/{chamber}/{n}` and
  `/votes/in/{session}/{chamber}/{n}`: readable, hackable, mirrors the official citation, and the jurisdiction segment
  leaves room for other states. *Flat slug* `/votes/senate-119-2-244` (like bill slugs): one segment and a simpler page
  pattern, but less legible and it hides the jurisdiction. Decided: hierarchical (Q4).
- **A2 `votes.slug` column.** Rejected for now: a migration and a backfill for a value that is a pure function of
  natural-key columns that never change. Rule 1 of the schema ("slug in URLs") is met in spirit: no surrogate id
  appears.
- **A3 One table per vote group** (a "Yes" table, a "No" table). Rejected: several captions and tables to navigate, and
  counts already summarise the groups. A single table with `<tbody>` groups and `scope="rowgroup"` headers was also
  rejected: VoiceOver's support for row-group headers is unreliable, and the vote is already in every row.
- **A4 Alphabetical order only.** Viable (Q1). It makes one person easy to find, but grouped order matches the House
  Clerk and IGA records and answers "who voted no" at a glance. Readers who look for one person mostly arrive from that
  person's page, which lists their position.
- **A5 Card layout under a breakpoint** (`display: block` on table elements). Rejected: changing `display` on table
  elements has a history of dropping table semantics in WebKit with VoiceOver (unverified here for current Safari; not
  worth the risk on the one widget the AC audits).
- **A6 Client-side sorting island.** Rejected: the card says server-ordered, and zero JavaScript.
- **A7 Party as R/D/I.** Rejected: plain language; full words fit at 320 px.
- **A8 Show Yea/Aye/Nay verbatim.** Rejected: the same choice written three ways confuses; the methodology page
  explains the mapping.
- **A9 `<details>` for the en bloc list.** Rejected: closed disclosures do not print, and an extra control adds nothing a
  heading-navigable list does not give.
- **A10 Tie-break columns now** (`tie_breaker_by`, `tie_breaker_option`, M1-05 Q2). Deferred: one reader, 8 rows, and a
  zod parse of `raw` at the edge is cheap and explicit. Q3.

## 10. Decisions (Dakota, 2026-12-19)

Dakota approved the note with all five recommendations. The questions are kept, with the answers recorded under each.

1. **Row order in the positions table.** *Answer: grouped by how members voted (Yes, No, Present, Excused, Did not
   vote, then other choices), alphabetical by last name within each group, in one table* (§5.5).
2. **The wrong Johnson on Indiana Senate votes (F6).** *Answer: the guard stays on this page (the printed name,
   unlinked, party from the position only). The ingest fix (re-resolve within the vote's chamber, plus a `just qa`
   chamber-mismatch check) is card **M2-14**.* Until M2-14 lands, Sen. Tyler Johnson's Senate votes are missing from his
   legislator page.
3. **Vice President tie-breaks.** *Answer: read from `raw` in M2-05 behind a zod schema; no migration.* Columns come
   later only if a second reader (the M4 digest) needs them.
4. **Route shape.** *Answer: hierarchical*: `/votes/us/119/2/senate/244`, `/votes/in/2026/senate/231`, matching
   `/bills/us/119/hr/1`.
5. **Federal pages list only Indiana's members.** *Answer: Indiana-only at launch, with the scope note on the page*
   ("We list only Indiana's members. The totals above count the whole U.S. House."); revisit after launch.

No open questions remain.
