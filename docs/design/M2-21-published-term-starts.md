# M2-21 design: published term starts in vote resolution, QA and the legislator page (v0.1, 2026-12-22)

Card: `kanban/cards/M2-21-published-term-starts-followups.md`. Research: `docs/research/M2-21-published-term-starts.md`
(cited as R§n). Depends on: `docs/design/M2-17-term-history-backfill.md` (the backfill, `terms.start_source`) and
`docs/design/M2-14-indiana-voter-chamber-mismatch.md` §3.2a (the open-first-term allowance). Copy:
`docs/design/M2-03-methodology-page.md` V17 and the accuracy list. Schema: `docs/design/schema.md` (terms, M2-17).

The orchestrator's directions of 2026-12-22 are taken as given:
1. Withdraw the allowance for a term whose `start_source = 'published'` and keep it for `derived`. Use one shared
   predicate: one TypeScript helper and one SQL fragment, with a test that pins both to the same truth table.
2. Choose between (i) keeping the "may have served longer" note for everyone and rewording the methodology sentence,
   and (ii) storing earlier contiguous roles so that the note is dropped only when the published term is the earliest
   role Open States lists. **This design recommends (i)** (§1.1, §9).
3. Federal terms stay `derived` (2025-01-03) and keep the note.
4. List every fixture, test and copy assertion that changes (§8).

No request to `v3.openstates.org` or GitHub was made for this design. Code was read at `main` (`efb6a38`), and the
recorded people-repo fixtures from M2-17 were read on disk.

## 1. Context and scope

M2-17 records `terms.start_source`. A `published` start is the start date that Open States' people data gives for the
role we matched. On dev that covers 149 of 150 active Indiana legislators, and all 150 open Indiana terms (R§Q3). This
card delivers:

1. **Resolution and QA (criterion a).** The open-first-term allowance (M2-14 §3.2a) applies only to a term that starts
   on the legislator's earliest live start date *and* whose `start_source` is `derived`. Three hand-mirrored copies hold
   the rule today: `heldSeatOnWithOpenFirstTerm`, the `voter-chamber-mismatch` SQL and the `open-first-term-seating`
   SQL. They become one TypeScript module and one SQL module, and a shared truth table pins the two together.
   M2-14 review finding 1 is now closed for every legislator whose earliest term is published. If a vote predates a
   published start, the resolver no longer seats the legislator, and QA reports the position as a mismatch, not as an
   allowance seating.
2. **Legislator page (criterion b), option (i).** The page keeps `SEAT_DATE_NOTE` for every serving member. The
   methodology sentence is reworded to say where the date comes from (Open States for Indiana, the start of a
   Congress for federal members) and that a lawmaker may have served longer. The read model does not change.
3. **Federal terms** stay `derived`, with start dates of January 3 of the term year (2025-01-03 on dev). The allowance
   never applied to them (the resolver and QA see only Open States legislators), and their pages keep the note.

### 1.1 Why (i) and not (ii): a published start does not prove first seating

- **Mike Young.** His published start, 2022-07-28, is the start of his *current role record*. His YAML has three
  earlier contiguous SD 35 roles back to 1986-11-05 (recorded fixture `…8c94a06c00b7.json`). Under a "drop when
  published" rule his page would say "In this seat since July 28, 2022" with no caveat, which is wrong by 36 years.
- **Open States' history is itself incomplete, so (ii) would still drop the note where it is false.** Jeff Ellington's
  House role has no `start_date`. Greg Walker's only role has no `start_date`. Holli Sullivan's first role has only an
  `end_date` (recorded fixtures `…b587ad133292`, `…ecca14018d2c`, `…7d5639927409`). "Earliest role in Open States'
  people data" depends on how far Open States has curated, and nothing marks that limit, so for long-serving members
  it is not the first day in the seat either.
- **Old roles are on old maps.** Mike Young's roles span the 1982, 1991, 2001 and 2011 district maps. `terms.district_id`
  is not null and must reference a `districts` row, and we seed only cycle `2022`. Storing his roles means either new
  district rows for four old cycles (and their codes and geography) or pointing 1986 roles at the 2022 SD 35 row, which
  would claim a geography that did not exist then. Both choices are the work M2-17 §9 declined.
- **The data needs conflict rules we do not have.** Craig Snow has overlapping roles in HD 18 and HD 22, 2020-11-04 to
  2022-11-08/09 (fixture `…9ded56327793`). The M2-17 planner already rejects overlaps for a person. A merge needs
  extra rules for overlaps, gaps of one day, gaps of more than one day, and roles without a start.
- **The payoff is small.** (ii) only removes one sentence of caveat on some pages. Launch is January 2027, and (ii)
  would add a schema change, a planner rewrite, a GitHub-backed rerun and new review surface to the launch path, for a
  result that can still be wrong.
- **(i) is true everywhere.** "This is the earliest date in our records for this seat. They may have served longer."
  holds for published, derived and federal starts alike.

### 1.2 Non-goals

- No change to `SEAT_DATE_NOTE` (M2-06 Q1 approved it) and no field on `LegislatorTermView` or
  `legislatorPageViewSchema`.
- No historical roles stored and no merging of contiguous same-seat terms, either on display or in the backfill. Dev
  has zero contiguous same-seat live pairs (R§Q3), so merging on display would never fire. This answers the M2-17
  review note by not doing it (§9).
- No change to `heldSeatOn` (strict). It stays the test for presiding-officer elimination.
- No change to `votes.ts:216` (strict QA seat test, R§1e). It already has no allowance.
- No re-resolution step. Research found 0 of 53,732 positions differ (R§Q3). The next `ingest indiana` run uses the
  new predicate.
- No change to the QA report schema version or to the `QaOpenFirstTermSeating` shape (§3.4).

## 2. Module layout

```
packages/ingest/src/indiana/resolve/open-first-term-allowance.ts       NEW: pure TS seat tests (strict, open-backwards, with allowance)
packages/ingest/src/indiana/resolve/open-first-term-allowance.test.ts  NEW: unit: truth table over the TS helpers
packages/ingest/src/indiana/resolve/open-first-term-allowance-sql.ts   NEW: the SQL fragments for the same three tests
packages/ingest/src/indiana/resolve/open-first-term-allowance-sql.integration.test.ts  NEW: truth table evaluated in Postgres
packages/ingest/src/indiana/test-support/seat-test-truth-table.ts      NEW: the shared cases (test-only data)
packages/ingest/src/indiana/resolve/voter-directory.ts                 EDIT: VoterDirectoryTerm.startSource; heldSeatOn/heldSeatOnWithOpenFirstTerm delegate
packages/ingest/src/indiana/load/read-voter-directory.ts               EDIT: select and map terms.startSource
packages/ingest/src/indiana/resolve/resolve-vote-positions.ts          EDIT: doc comment (allowance = derived earliest start only)
packages/ingest/src/qa/sections/voter-chamber-mismatch.ts              EDIT: use the shared fragment; header comment
packages/ingest/src/qa/sections/open-first-term-seating.ts             EDIT: use the shared fragments; drop the published tiebreak; header comment
packages/ingest/src/qa/evaluate-qa-checks.ts                           EDIT: rule text names the derived start
packages/ingest/src/indiana/test-support/recorded-fixtures.ts          EDIT: directory terms carry startSource (default 'derived')
packages/web/src/server/methodology/methodology-copy.ts                EDIT: the "In this seat since" list item (§3.5)
```

The SQL module lives under `indiana/resolve/` next to its TypeScript twin, not under `qa/`. Both define the resolver's
rule, and the QA sections import it. It only builds `SQL` values and does no I/O, so `resolve/` stays free of side
effects.

## 3. Public interfaces

### 3.1 TypeScript seat tests (`open-first-term-allowance.ts`)

```ts
import type { TermDateSource } from '@just-us/db';

/** The parts of a live term the seat tests read. Chamber is filtered by callers. */
export interface SeatTestTerm {
  readonly startOn: string;            // 'YYYY-MM-DD'
  readonly endOn: string | null;       // inclusive last day; null = open
  readonly startSource: TermDateSource;
}

/** Earliest `startOn` among live terms; null when there are none. */
export function earliestStartOn(terms: readonly Pick<SeatTestTerm, 'startOn'>[]): string | null;

/** Strict: startOn ≤ date and (endOn is null or date ≤ endOn). */
export function termSeatsOn(term: SeatTestTerm, date: string): boolean;

/**
 * M2-14 §3.2a as narrowed by M2-21: the term's start is ignored (open-ended backwards) only when it
 * starts on the legislator's earliest live start AND that start is derived. A published start is a
 * date a source states, so a vote before it is not this legislator's in that seat. Per term: two
 * earliest terms on the same day are judged by their own sources.
 */
export function isOpenBackwardsTerm(
  term: Pick<SeatTestTerm, 'startOn' | 'startSource'>,
  earliestStartOnOfLegislator: string | null,
): boolean;

/** (startOn ≤ date or isOpenBackwardsTerm) and (endOn is null or date ≤ endOn). */
export function termSeatsOnWithOpenFirstTerm(
  term: SeatTestTerm,
  earliestStartOnOfLegislator: string | null,
  date: string,
): boolean;
```

`isOpenBackwardsTerm` returns false when `earliestStartOnOfLegislator` is null. That case cannot happen for a term that
exists, but the explicit result keeps the function total.

### 3.2 Voter directory (`voter-directory.ts`, `read-voter-directory.ts`)

```ts
export interface VoterDirectoryTerm {
  readonly chamber: Chamber;
  readonly startOn: string;
  readonly endOn: string | null;
  /** M2-17/M2-21: who set startOn; only a derived earliest start is open-ended backwards. */
  readonly startSource: TermDateSource;
}

export function heldSeatOn(entry: VoterDirectoryEntry, chamber: Chamber, date: string): boolean {
  return entry.terms.some((term) => term.chamber === chamber && termSeatsOn(term, date));
}

export function heldSeatOnWithOpenFirstTerm(entry: VoterDirectoryEntry, chamber: Chamber, date: string): boolean {
  const earliest = earliestStartOn(entry.terms);
  return entry.terms.some(
    (term) => term.chamber === chamber && termSeatsOnWithOpenFirstTerm(term, earliest, date),
  );
}
```

The field is **required**. A literal without it fails to typecheck, which is how every fixture gets found (§8.2).
`readVoterDirectoryEntries` adds `startSource: terms.startSource` to the select and to the mapped term. Drizzle types
the column as `TermDateSource` from the pg enum, so no zod parsing is needed: this is our own database, not an
external boundary.

### 3.3 SQL fragments (`open-first-term-allowance-sql.ts`)

```ts
import { type SQL, sql } from 'drizzle-orm';

/** Aliases the QA SQL and the truth-table test use for a terms-shaped row. Closed set: no raw input reaches sql.raw. */
export const SEAT_TEST_ROW_ALIASES = ['t', 'candidate', 'seat_case'] as const;
export type SeatTestRowAlias = (typeof SEAT_TEST_ROW_ALIASES)[number];

/** Column expressions the fragments compare. `votedOn` and `earliestStartOn` are supplied by the caller. */
export interface SeatTestSqlColumns {
  readonly startOn: SQL;
  readonly endOn: SQL;
  readonly startSource: SQL;
  readonly earliestStartOn: SQL;
  readonly votedOn: SQL;
}

/** `<alias>.start_on`, `<alias>.end_on`, `<alias>.start_source` plus the two supplied expressions. */
export function seatTestColumnsOf(
  alias: SeatTestRowAlias,
  supplied: Pick<SeatTestSqlColumns, 'earliestStartOn' | 'votedOn'>,
): SeatTestSqlColumns;

/** `(select min(e.start_on) from terms e where e.legislator_id = <alias>.legislator_id and e.removed_at is null)` */
export function earliestLiveStartOnSql(alias: SeatTestRowAlias): SQL;

/** `(<startOn> <= <votedOn> and (<endOn> is null or <votedOn> <= <endOn>))`, mirroring termSeatsOn. */
export function termSeatsOnSql(columns: SeatTestSqlColumns): SQL;

/** `(<startOn> = <earliestStartOn> and <startSource> = 'derived')`, mirroring isOpenBackwardsTerm. */
export function isOpenBackwardsTermSql(columns: SeatTestSqlColumns): SQL;

/** `((<startOn> <= <votedOn> or <isOpenBackwardsTermSql>) and (<endOn> is null or <votedOn> <= <endOn>))`. */
export function termSeatsOnWithOpenFirstTermSql(columns: SeatTestSqlColumns): SQL;
```

The literal `'derived'` comes from a constant, `OPEN_BACKWARDS_START_SOURCE = 'derived' as const satisfies
TermDateSource`, exported from `open-first-term-allowance.ts` and used by both modules. Null semantics: in SQL,
`start_on = NULL` is unknown and therefore not true, which matches `isOpenBackwardsTerm(…, null) === false`. The truth
table covers that case.

**Call sites after the change.**

- `voter-chamber-mismatch.ts`, the `not exists`:
  `… and t.chamber = v.chamber and ${termSeatsOnWithOpenFirstTermSql(seatTestColumnsOf('t', { earliestStartOn:
  earliestLiveStartOnSql('t'), votedOn: sql`v.voted_on` }))}`.
- `open-first-term-seating.ts`, the lateral: `candidate.chamber = v.chamber and not (${termSeatsOnSql(cand)}) and
  ${termSeatsOnWithOpenFirstTermSql(cand)}`. This means the candidate seats the voter only through the allowance, which
  is the same as `start_on > voted_on` and open-backwards and end bound. The outer strict `not exists` uses
  `termSeatsOnSql(seatTestColumnsOf('t', …))`. The `order by (candidate.start_source = 'published') desc` tiebreak is
  removed: every candidate is now derived, and two same-day candidates give identical output columns, so `limit 1`
  stays deterministic.

The `disjoint` property, that every non-strict position lands in exactly one of the two sets, holds by construction:
mismatch is "no term passes WithOpenFirstTerm" and seating is "some term passes WithOpenFirstTerm and no term passes
strict", and both are built from the same fragments.

### 3.4 QA report

The `QaOpenFirstTermSeating.termStartSource` field is kept. The report shape and `QA_REPORT_SCHEMA_VERSION` (1) do not
change. After M2-21 the field is always `'derived'`, and its doc comment says so. Narrowing its type to the literal is
not worth the churn across report builders and render tests. The check rule text becomes:

`no live Indiana position is seated only because its legislator's earliest term, whose start is derived, counts as open backwards`

The observed text and the warn/pass status are unchanged.

### 3.5 Methodology copy (`methodology-copy.ts:238`)

Replace the list item `'"In this seat since" is the earliest date in our records. A lawmaker may have served longer.'`
with:

```ts
[
  '"In this seat since" is the start of the current term we hold for that seat. For Indiana lawmakers, it is the date Open States lists, or the day our records of them begin. Open States may list only the latest part of a longer time in the seat. For members of Congress, it is the first day of a two-year Congress in our records. A lawmaker may have served longer.',
],
```

Sentence lengths are 14, 18, 16, 16 and 6 words, all within the 25-word limit, and they keep the page mean under 16.
None uses a banned idiom or a judging word. Each sentence is true for published Indiana starts (the Open States date,
possibly a later role record, as with Mike Young), derived Indiana starts (2025-11-18, the start of our records) and
federal starts (January 3 of the term year, `federal/calendar.ts:125`). The page note (`SEAT_DATE_NOTE`) is unchanged
and still matches this text.

### 3.6 Schema changes

None. No migration. `terms.start_source` exists (M2-17, migration 0005), and the web reader role already has `SELECT`
on every table.

## 4. Data flow

**Resolution (daily `ingest indiana`, bills step).** `readVoterDirectoryEntries` reads the live terms with
`startSource`, and `buildVoterDirectory` indexes them. For each position with a person id, `resolvePersonIdInChamber`
calls `heldSeatOnWithOpenFirstTerm`, which:

1. computes `earliest = earliestStartOn(entry.terms)` over all live terms in all chambers. "Overall" is kept, as in
   M2-14, so a mover's House id on a Senate vote is still rejected;
2. returns true if some term in `chamber` passes `termSeatsOnWithOpenFirstTerm(term, earliest, votedOn)`.

The rules after a false result are unchanged. Effects:

- **Earliest term published, vote before its start, printed name names the same legislator:** rule (b) keeps the
  person id, and QA `indiana-voter-chamber-mismatch` **fails** on it (`not-seated`). This is the intended loud signal:
  a source-stated date contradicts upstream's id.
- **Same case, printed name names another legislator seated that day:** rule (c) credits that legislator, which closes
  M2-14 finding 1.
- **Earliest term derived:** behaviour is unchanged.

There is no incremental or `--since` difference. The predicate reads only stored terms and the vote date.

**QA (`just qa`).** Both sections run in the snapshot transaction, as today, using the shared fragments (§3.3).

**Web build.** Unchanged apart from the methodology list item.

## 5. Error taxonomy

No new error classes or codes.

- The TS helpers are total. An empty term list gives `earliest = null`, so nothing is open backwards and the strict test
  decides. That is the old behaviour: no terms means no seat, and rule (d) handles it.
- `SeatTestRowAlias` is a closed `as const` set, so `sql.raw` never sees runtime input.
- The QA row schemas keep parsing `term_start_source` with `z.enum(TERM_DATE_SOURCES)`. An unexpected value throws,
  as it does today.

## 6. Idempotency, rate limits, and retries

No writes, requests or schedules are added. Resolution stays a pure function of the stored terms and the vote, so
re-runs give the same positions. QA is read-only. No external request is made.

## 7. Configuration

None. No env vars or CLI flags.

## 8. Test plan

### 8.1 Acceptance criteria → tests

| Criterion | Test | Kind |
|---|---|---|
| (a) allowance only when the earliest start is derived: TS | `open-first-term-allowance.test.ts`: every row of `SEAT_TEST_TRUTH_TABLE` through `termSeatsOn`, `isOpenBackwardsTerm`, `termSeatsOnWithOpenFirstTerm` | unit |
| (a) same: SQL, pinned to the TS | `open-first-term-allowance-sql.integration.test.ts`: the same rows as a `values` list aliased `seat_case(…)` with `::date`/`::term_date_source` casts, selecting the three fragments, `toEqual` the table's expected columns | integration (no tables written; needs `TEST_DATABASE_URL`) |
| (a) resolver predicate, published vs derived | `voter-directory.test.ts`, the `heldSeatOnWithOpenFirstTerm` block: existing two cases get `startSource: 'derived'` (unchanged results). New: (1) single published earliest term after the vote → false; (2) published earliest closed term, vote inside → true (strict); (3) two terms starting on the earliest day in different districts of the same chamber, one published and one derived, vote before → true via the derived one only; same with both published → false; (4) mover: derived closed House term earliest plus published open Senate term → House vote before the House start true, Senate vote before the Senate start false | unit |
| (a) resolver rules with a published start | `resolve-vote-positions.test.ts`: (1) id's legislator has a published earliest start after `votedOn`, name agrees → kept `person-id` (rule b); (2) id's legislator published-after-vote, name names a namesake whose derived earliest term covers the date via the allowance → `chamber-name` to the namesake; (3) namesake's earliest start published after the vote → `unresolved` `not-seated-in-chamber`. The existing derived cases are unchanged | unit |
| (a) reader carries the source | `read-voter-directory.integration.test.ts`: insert one `published` and one default term, assert `entry.terms` includes `startSource` for each | integration |
| (a) mismatch QA SQL, published vs derived | `qa-sections.acceptance.integration.test.ts` OPEN FIRST TERM block, first case: Lana Late (published 2026-02-01, votes 2026-01-14/20) moves out of `openFirstTermSeatings` and into `voterChamberMismatches` (kind `not-seated`, 2 positions on 2 votes). Expected mismatch slugs become `['hal-house', 'lana-late']`. The seating check's observed text becomes `3 positions on 2 votes (2 legislators) … open Indiana terms: 2 published starts, 3 derived`. Tyler and Rhonda (derived) stay as they are | integration |
| (a) partition still holds | `open-first-term-seating.disjoint.integration.test.ts`: the existing beforeEach term becomes `startSource: 'derived'` (the derived re-dated shape), so the existing expectations hold with `termStartSource: 'derived'`. New case with the live term `published`: `v:before` and `v:inside-removed` become mismatches, seating is 0, `seating + mismatched + strict === positions` | integration |
| (a) rule text | `evaluate-qa-checks.test.ts` (M2-17 block): the rule string assertion, if present, updated to §3.4 | unit |
| (b) note kept for a published start | `legislator-build.acceptance.integration.test.ts`: one Indiana legislator in `read-model-scenario.ts` gets `startSource: 'published'` on its open term, and the built page contains `SEAT_DATE_NOTE` under "In this seat since". This pins decision (i) | integration |
| (b) federal keeps the note | Already covered: `legislator-page-model.test.ts:103-106` (2025-01-03 serving term → note) | unit |
| (b) methodology copy truthful | `methodology-copy.test.ts`: new `it('says where "In this seat since" comes from and that a lawmaker may have served longer (M2-21)')` asserting the page text contains `the date Open States lists`, `first day of a two-year Congress` and `A lawmaker may have served longer.` The existing plain-language tests (≤ 25 words, mean ≤ 16, idioms, neutrality) must still pass | unit |
| (c) both a published and a derived earliest term | Every row above that has "published vs derived" | unit and integration |

**`SEAT_TEST_TRUTH_TABLE`** (`seat-test-truth-table.ts`): `{ name, startOn, endOn, startSource, earliestStartOn,
votedOn, expected: { strict, openBackwards, withAllowance } }`. Minimum rows:

| # | start | end | source | earliest | voted | strict | open-back | with allowance |
|---|---|---|---|---|---|---|---|---|
| 1 | 2026-11-04 | null | derived | 2026-11-04 | 2025-11-18 | f | t | t |
| 2 | 2026-11-04 | null | published | 2026-11-04 | 2025-11-18 | f | f | f |
| 3 | 2022-11-09 | null | published | 2022-11-09 | 2026-01-14 | t | f | t |
| 4 | 2026-11-04 | null | derived | 2022-11-09 | 2025-11-18 | f | f | f (later term keeps its start) |
| 5 | 2025-11-18 | 2026-11-03 | derived | 2025-11-18 | 2026-11-04 | f | t | f (end bounds) |
| 6 | 2025-11-18 | 2026-11-03 | derived | 2025-11-18 | 2026-11-03 | t | t | t (inclusive last day) |
| 7 | 2026-11-04 | 2027-01-01 | published | 2026-11-04 | 2026-11-04 | t | f | t (inclusive first day) |
| 8 | 2026-11-04 | null | derived | null | 2025-11-18 | f | f | f (no earliest; SQL null semantics) |
| 9 | 2026-02-01 | null | published | 2026-02-01 | 2026-01-14 | f | f | f (Lana Late) |

### 8.2 Fixtures and literals to update (all need `startSource` because the field is required)

Every value is `'derived'` unless the test is about published starts. This keeps the current behaviour, because every
existing literal models a sync-derived start.

- `packages/ingest/src/indiana/resolve/voter-directory.test.ts` (5 term literals)
- `packages/ingest/src/indiana/resolve/voter-directory.acceptance.test.ts` (2)
- `packages/ingest/src/indiana/resolve/resolve-vote-positions.test.ts` (11, including `:139,:182,:188`)
- `packages/ingest/src/indiana/resolve/resolve-vote-positions.acceptance.test.ts` (3)
- `packages/ingest/src/indiana/resolve/resolve-vote-positions.adversarial.test.ts` (5)
- `packages/ingest/src/indiana/map/map-vote.acceptance.test.ts` (1)
- `packages/ingest/src/indiana/map/map-vote.recorded.test.ts` (no literal; uses `recorded-fixtures.ts`, so no edit expected)
- `packages/ingest/src/indiana/test-support/recorded-fixtures.ts:271`: `recordedVoterDirectory` builds `{ chamber,
  startOn: termStartOn, endOn: null, startSource: termStartSource }` with a new parameter `termStartSource:
  TermDateSource = 'derived'`
- `packages/ingest/src/indiana/load/read-voter-directory.integration.test.ts` (expected entries)
- `packages/ingest/src/indiana/load/reresolve-unresolved.integration.test.ts` and
  `indiana/command/chamber-correction.adversarial.integration.test.ts`: these insert DB terms (default `derived`), so
  they change only if they assert `VoterDirectoryTerm` literals
- `packages/ingest/src/indiana/test-support/term-history-seed.ts`: no change (inserts with the DB default)
- `packages/ingest/src/indiana/command/bills-step.ts`: no literal change; it receives the directory from the reader
- QA: `qa-sections.acceptance.integration.test.ts` (first OPEN FIRST TERM case, §8.1),
  `open-first-term-seating.disjoint.integration.test.ts` (§8.1), `evaluate-qa-checks.test.ts` (rule string).
  `qa-report-builders.ts` and `render-qa-report.test.ts` need no change: the report shape is unchanged, and the
  builders' `termStartSource: 'published'` sample entries remain valid values of the type
- Web: `legislator-build.acceptance.integration.test.ts` and `read-model-scenario.ts` (one published term), and
  `methodology-copy.test.ts`. `legislator-page-fixtures.ts`, `legislatorPageViewSchema`, `legislator-page-model.test.ts`,
  `legislator-index-model.test.ts`, `assemble-legislator-page-views.test.ts`, `consumer-contract.acceptance.test.ts`
  and `dist-types` are **not** touched, because the read model does not change under (i)
- Unchanged assertions that stay correct: `legislator-copy.test.ts:221-223` and
  `legislator-page.acceptance.test.ts:279,319,376`, because the note text is unchanged

No external responses need recording. No request is made.

### 8.3 Rollout

1. Merge. There is no migration and no ingest rerun.
2. Dev check (an agent may run this, read-only): `just qa`. Expected result: `indiana-voter-chamber-mismatch` is
   unchanged (warn, Zay 6 on 6), and `indiana-open-first-term-seating` passes with 0 positions, because no dev position
   is allowance-only (R§Q3: the strict and allowance results are identical on all 53,732). Any other result means dev
   differs from the research and goes back to the orchestrator.
3. Production: Dakota runs `just qa` against `justus_production` after the next deploy. The expected result is the same
   shape. Agents never connect to production.
4. The next web build publishes the methodology wording.
5. The orchestrator amends at merge: M2-14 §3.2a ("earliest live term overall *whose start is derived*"), M2-03 V17 and
   the accuracy-list line (`:33`, `:304`) to the §3.5 text, and card criterion (b) to option (i)'s wording (§10, Q1).
   `schema.md` needs no change.

Residual risk (documented, not fixed): if historical Indiana sessions are ever backfilled, a member's votes cast
before a published start that is only a role-record split (Mike Young before 2022-07-28) would fail the mismatch check.
That failure is loud, not silent. The fix belongs with any future historical-roles card (§9).

## 9. Alternatives considered

- **(ii) Store earlier contiguous roles and drop the note when the published term is the earliest Open States role.**
  The full specification and its cost:
  - `indiana-term-history` gains an insert path for closed historical roles.
  - Contiguous same-seat roles (same chamber and district number, next start = previous end + 1 day, or the same day
    under Open States' mixed end conventions) merge into one term keyed `(legislator_id, district_id, earliest start)`.
    `source_ref` stays `openstates:current_role`, so the M2-17 removal scope covers re-dates.
  - When the merged chain changes, the open row is re-dated, superseding the old row as in M2-17 §4.4.
  - The read model gets `startSource: TermDateSource` on `LegislatorTermView`, which needs the strict
    `legislatorPageViewSchema` term object and `dist-types` updated. The page drops the note when the serving term is
    `published` and is the legislator's earliest live term.
  - Rejected for the reasons in §1.1: old-map districts we do not seed, overlapping and start-less roles, Open States'
    unmarked curation limit (so it can still be wrong), and the schema/planner work on the launch path to remove one
    caveat line.
- **(ii′) Re-date the open term to the start of its contiguous chain** (Mike Young → 1986-11-05) with no new rows. This
  avoids new district rows, but it claims the 2022-map SD 35 existed in 1986. It also stops matching the published role
  date, which M2-17's planner would then fight on every rerun.
- **Per-source note wording on the page** (expose `startSource`; for published starts show "Open States lists this as
  the start of their current term"). This needs the view field, the strict schema change and new approved copy. The
  methodology page already says where the dates come from, so the gain is small.
- **Merge contiguous same-seat terms on display** (M2-17 review). Dev has zero such stored pairs, and the backfill
  never stores non-open roles, so the code would never run.
- **Keep the three hand-mirrored predicates and update each.** This was rejected by direction 1. The truth-table pin
  is cheap, and the copies had already drifted in their comments ("derived start is not trusted" with no source
  check).
- **A Postgres function (`create function held_seat_with_open_first_term(...)`) as the single source.** This needs a
  migration, and the TS resolver would still need its own copy or a database round trip per position. A truth table
  over TS and SQL builders gives the same guarantee with no schema change.
- **Narrow `QaOpenFirstTermSeating.termStartSource` to `'derived'` or drop it.** This is churn across builders and
  render tests for no reader benefit. The field is kept and documented.

## 10. Open questions for Dakota

1. **Legislator page: option (i).** Keep "They may have served longer." for every serving member, including published
   Indiana starts, and reword the methodology item to the §3.5 text. This replaces criterion (b) as written ("omit the
   note when published"). Proposed wording for the card: *"The legislator page keeps the 'may have served longer' note
   for every serving member (a published start is the start of Open States' current role record, not proven first
   seating); the methodology item says where the date comes from."* Approve, or do you prefer (ii) (storing historical
   roles, §9), which I would file as a post-launch card rather than build before January?
2. **Methodology wording.** Approve the five sentences in §3.5 as public copy?

## Amendment at review (orchestrator, 2026-12-22)

The first §3.5 sentence was reworded from "the earliest start date we hold for that seat" to "the start of the current term we hold for that seat": the page shows the term in effect today, and federal terms are stored one per Congress (reviewer, major). Chaining contiguous same-seat terms and revising `SEAT_DATE_NOTE` is card M2-23, due before the 120th Congress ingest (2027-01-03).
