# M2-23 design: "In this seat since" across contiguous same-seat terms (v0.1, 2026-12-22)

Card: `kanban/cards/M2-23-seat-since-contiguous-terms.md`. Research: `docs/research/M2-23-seat-since-contiguous-terms.md`
(cited as R§n). Depends on: `docs/design/M2-21-published-term-starts.md` (§1.2 non-goals, §3.5 methodology item, review
amendment). Copy lineage: `docs/design/M2-06-legislator-page.md` §3.6 and Q1 (the seat-date note), `docs/design/M2-03-methodology-page.md`
V17. Code read at `main` (`daa2536`). No network, no database access for this design.

The orchestrator's directions of 2026-12-22 are taken as given:
1. Two terms join a chain when they share chamber and district code and `end_on + 1 day = next start_on`. That is the
   only form both loaders produce. A same-day or overlapping pair in one seat also joins the chain, and the earliest start
   wins. The page flags nothing. The card's wording "or an open end followed by the next start" is dropped (§1.3).
2. The chain key is chamber + district code. It is written so that adding district id or cycle later changes one line.
3. One pure function in the read model, next to `selectSeatStatus`, shared by the page and the index.
4. `SEAT_DATE_NOTE` and the methodology item are reworded so that they are true under the chain rule.
5. `incoming` gets no chain. `former` is left alone, because it prints no start date (§1.2).

Deadline: this must merge before 2027-01-03, the day `ingest federal --congress 120` opens the 120th-Congress terms.

## 1. Context and scope

Today `selectSeatStatus` picks the covering term with the latest start, and `detailsOf` prints that term's `startOn`
(`legislator-page-model.ts:201-210, :327`). Federal terms are stored one per Congress. The loader closes the 119th term at
`2027-01-02` when the 120th term opens at `2027-01-03` (R§Q2). So from 2027-01-03, every re-elected member's page would
say "In this seat since January 3, 2027". It should keep saying January 3, 2025.

This card delivers:

1. **A chain rule in the read model.** A new pure function `heldSeatSince(terms, servingTerm)` returns the earliest start
   of the unbroken run of live terms in the serving term's seat. `selectSeatStatus` stores the result on the `serving`
   variant as `heldSince`. The page prints `heldSince`. The index gets the same value through the same `SeatStatus`.
2. **Copy that matches the rule.** A new `SEAT_DATE_NOTE`, and a new first sentence for the M2-03 accuracy item. The
   other four sentences of that item stay.
3. **A scenario legislator and a build assertion** that hold 2023, 2025 and 2027 federal terms plus an earlier gapped
   term. The test passes on any build date, before or after 2027-01-03 (§8.2).

### 1.1 Verified facts this design rests on (R§1, R§Q2, R§Q3; re-read at `daa2536`)

- Federal close: `.set({ endOn: dayBefore(row.startOn) })` on every earlier open `congress:%` term of the legislator.
  It does not check chamber or district (`member-loader.ts:236`). So a House-to-Senate mover's old term also ends the day
  before the new one starts, and only the page rule can tell the two seats apart.
- Indiana close: the end is `G` with the successor starting at `G + 1`, or the end is `observedOn - 1` with the successor
  starting at `observedOn` (`term-dates.ts:88-123`). A same-district re-observation keeps the open term and opens no new
  one (`term-reconciliation.ts:48-63`).
- `LegislatorTermView` carries `chamber, party, startOn, endOn, district{code,name,number}`. It has no district id or
  cycle (`read-models/legislator-page-view.ts:28-39`). All seeded districts are cycle `2022`, and no code appears twice
  (R§Q2). Federal cycle 2022 covers the 118th to 122nd Congresses.
- `view.terms` holds live terms only (`notRemoved`), ordered start_on desc. The new function does not rely on that order.
- The legislator index uses `selectSeatStatus` to group rows. It prints a start date only for `incoming`
  (`legislator-index-model.ts:159`). It prints no "since" date for serving members.
- Dev has no same-seat pairs today (R§Q4). The first real chains will be the 120th-Congress terms on 2027-01-03.

### 1.2 Non-goals

- **No schema change, no migration, and no change to `LegislatorTermView`, the row query or the zod view schema.**
  Confirmed in §3.4.
- No merging of stored terms in ingest or backfill. The stored rows stay one per Congress or role. Only the display
  chains them.
- **`incoming` gets no chain.** If an earlier term in the same seat were contiguous with a future term, it would cover
  today, and the member would be `serving`, not `incoming`. So an incoming term never has a contiguous predecessor, and
  "Takes this seat on" stays `term.startOn`.
- **`former` is unchanged.** Its row is "In this seat until {endOn}", and `selectSeatStatus` already picks the latest
  end. The chain's last day is that same date. A former member's page prints no start date, so the earliest start has
  nowhere to go. Adding a "from" date for former members would be new copy and a new row, not part of this fix.
- No change to vote seating (`query-vote-page-rows.ts`), the open-first-term allowance (M2-21), or the `geo` lookup
  report's `termStartOn`. Those read stored terms for other purposes.
- No QA check for same-seat overlaps in this card. It is recorded as a possible future count (§5, §10 note).
- No district id or cycle on the view. That is the recorded limitation in §9 alt B.

### 1.3 Why the card's "open end followed by the next start" wording is dropped

Neither loader produces an open predecessor followed by a later term in the same seat. The federal loader closes the
predecessor. The Indiana loader keeps one open term per district and opens no second one. As a separate "contiguity"
rule, it would also join terms across any gap, because an open end has no date to compare. Under this design, an open
same-seat predecessor with an earlier start counts as an *overlap*: an open end reaches every later date. It joins the
chain under direction 1's overlap clause, not as a third kind of contiguity. The result for that case is the same, and
the rule stays one inequality.

## 2. Module layout

All paths are under `packages/web/src/`.

| File | Change |
|---|---|
| `server/seat-held-since.ts` | **new.** `seatKeyOf`, `heldSeatSince` and a private `dayBefore`. Pure, no imports beyond view types. |
| `server/seat-held-since.test.ts` | **new.** Unit tests on synthetic term arrays (§8.1). |
| `server/legislator-page-model.ts` | `SeatStatus.serving` gains `heldSince`. `selectSeatStatus` fills it. `detailsOf` prints it. |
| `server/legislator-copy.ts` | New `SEAT_DATE_NOTE` text (§3.3). |
| `server/methodology/methodology-copy.ts` | New first sentence of the seat-date accuracy item, line 238 (§3.3). |
| `server/legislator-index/legislator-index-model.ts` | No code change. It receives `heldSince` through `SeatStatus` and does not print it. A doc comment says so. |
| `testing/read-model-scenario.ts` | New legislator `reelectedFederalRepresentative` with four CD-04 terms (§8.2). |
| Tests listed in §8.3 | Updated literals and new assertions. |

The client → mapper → loader → command layering does not apply, because this is a read-model change only.

## 3. Public interfaces

### 3.1 `server/seat-held-since.ts`

```ts
import type { LegislatorTermView } from './read-models/legislator-page-view.js';
import type { IsoDate } from './read-models/view-primitives.js';

/**
 * The identity of a seat for chaining terms: chamber plus district code. Enough while every seeded
 * district is cycle 2022 (federal 118th-122nd Congress; R§Q2). When a second cycle is seeded, add the
 * district id or cycle to LegislatorTermView and to this key. This is the only line that changes.
 */
export function seatKeyOf(term: Pick<LegislatorTermView, 'chamber' | 'district'>): string {
  return `${term.chamber}\u0000${term.district.code}`;
}

/**
 * The earliest start of the unbroken run of terms, in the serving term's seat, that ends in the
 * serving term. Pure and total, and independent of input order.
 *
 * Two same-seat terms join the run when the earlier one reaches the day before the later one's start
 * (`end_on + 1 day >= next start_on`; an open end reaches every date). Loaders produce exactly
 * `end_on + 1 day = next start_on`. The same-day and overlapping forms are data anomalies, joined
 * here (the earliest start wins) and not flagged on the page. A gap of one day or more is never
 * bridged. Terms in another chamber or district never join, even when their dates touch, because
 * the federal loader closes a mover's old seat the day before the new one starts.
 *
 * Returns servingTerm.startOn when nothing joins.
 */
export function heldSeatSince(
  terms: readonly LegislatorTermView[],
  servingTerm: LegislatorTermView,
): IsoDate {
  const seat = seatKeyOf(servingTerm);
  return terms
    .filter((term) => seatKeyOf(term) === seat)
    .toSorted((left, right) => (left.startOn < right.startOn ? 1 : left.startOn > right.startOn ? -1 : 0))
    .reduce(
      (runStart, term) =>
        term.startOn < runStart && (term.endOn === null || term.endOn >= dayBefore(runStart))
          ? term.startOn
          : runStart,
      servingTerm.startOn,
    );
}

/** The calendar day before an ISO date, in UTC arithmetic (no time zone involved). */
function dayBefore(isoDate: IsoDate): IsoDate { /* Date.UTC(y, m - 1, d - 1) → toISOString().slice(0, 10) */ }
```

**Why one pass over the terms sorted newest start first is enough.** The run start only moves earlier. A term is skipped
only if it starts before the current run start and ends before the day before it. Any later move goes to the start of a
term that sorts after it, so that start is earlier than the skipped term's start. The skipped term then lies wholly
inside the extended run and could not extend it further.

`dayBefore` duplicates `ingest/src/federal/calendar.ts:39` on purpose. `@just-us/web` does not depend on
`@just-us/ingest`, and moving a three-line helper into `@just-us/shared` for one caller is not worth the extra surface
(§9 alt D). `dayBefore` throws `RangeError` on a non-date. That cannot happen, because view dates are zod-validated
ISO dates.

### 3.2 `server/legislator-page-model.ts`

```ts
/** Where the legislator stands relative to the build date. Derived from terms only (not is_active; §9). */
export type SeatStatus =
  | {
      readonly kind: 'serving';
      readonly term: LegislatorTermView;
      /** heldSeatSince(terms, term): the earliest start of the unbroken same-seat run (M2-23). */
      readonly heldSince: IsoDate;
    }
  | { readonly kind: 'incoming'; readonly term: LegislatorTermView }
  | { readonly kind: 'former'; readonly term: LegislatorTermView }
  | { readonly kind: 'no-seat-on-record' };
```

- `selectSeatStatus(terms, asOfDate): SeatStatus` keeps its signature. The serving branch returns
  `{ kind: 'serving', term: serving, heldSince: heldSeatSince(terms, serving) }`. Its doc comment adds one sentence
  about `heldSince`.
- `detailsOf`, serving branch: `date('In this seat since', seat.heldSince)`. The switch narrows `seat`, so the code
  reads `seat.heldSince`, not `term.startOn`.
- Nothing else changes. The status sentence for `serving` prints no date. `incoming` and `former` are as before.
- The legislator index calls `selectSeatStatus`, so every index row and the page share one computed `heldSince`. The
  index prints no "since" date today. If it ever does, it reads `seat.heldSince`. A one-line doc comment on
  `rowDetail` says this.

### 3.3 Copy (proposed verbatim; for Dakota's approval at Gate 1)

**`SEAT_DATE_NOTE`** (`server/legislator-copy.ts:198`), shown under the details list for every serving member:

> This is the earliest date our records show them holding this seat without a break. They may have served longer.

That is two sentences of 15 and 5 words, with no banned idiom and no judgement word (checked against
`testing/plain-language.ts`). Why it is true under the chain rule:
- "earliest … without a break" is exactly `heldSince`.
- "in our records" becomes "our records show", and it still covers Indiana starts that are only lower bounds (D5, M2-21
  §1.1).
- "They may have served longer" still covers Mike Young-style published role starts, federal Congress starts, and a gap
  and return. A member who returned after a gap did serve longer, in an earlier stretch.
- The old note ("the earliest date in our records for this seat") becomes false for a gap and return, because the
  records hold an earlier date in that seat. That is why it changes.

**Methodology accuracy item** (`server/methodology/methodology-copy.ts:238`). Only the first sentence is replaced. The
other four sentences are kept word for word:

> "In this seat since" is the earliest date our records show a lawmaker in that seat without a break. For Indiana
> lawmakers, it is the date Open States lists, or the day our records of them begin. Open States may list only the
> latest part of a longer time in the seat. For members of Congress, it is the first day of a two-year Congress in our
> records. A lawmaker may have served longer.

The new first sentence has 19 words, up from 14. Measured with the repository's `sentencesOf` and
`meanWordsPerSentence` on the real page text: there are 124 sentences, the mean goes from 11.70 to 11.73 (limit 16), and
no sentence is over 25 words. The kept sentences stay true. A chain's earliest start is still an Open States date or the
day our records begin for Indiana, and still "the first day of a two-year Congress in our records" for federal members.

At merge, the orchestrator amends M2-06 §3.6/Q1 (note text) and M2-03 V17 ("the earliest date our records show them in
the seat without a break … M2-23"). This design does not edit them.

### 3.4 Schema changes

None. The rule reads only `chamber`, `district.code`, `startOn` and `endOn`, and all four are already in
`LegislatorTermView` and `LegislatorTermRow`. There is no migration, no query change and no zod view schema change.

## 4. Data flow

Build time, per legislator. `asOfDate` is `todayInIndiana(new Date())` (`pages/legislators/[slug].astro:23`).

1. `readLegislatorPages` returns `view.terms`: live terms in start_on desc order (unchanged).
2. `selectSeatStatus(view.terms, asOfDate)` picks the serving term as today: the covering term with the latest start.
3. For `serving`, `heldSeatSince(view.terms, serving)` does the following:
   a. It keeps terms with the serving term's `seatKeyOf`.
   b. It sorts them by `startOn`, newest first.
   c. It folds from `serving.startOn`. A term extends the run when it starts earlier and its end reaches the day before
      the run's start, or its end is open.
4. `detailsOf` prints "In this seat since {heldSince}". `seatDateNote` prints the new note.
5. The index calls the same `selectSeatStatus` for grouping and row details, and ignores `heldSince`.

Worked cases (all in §8.1):

| Terms (same legislator) | asOf | Shown |
|---|---|---|
| House CD-04 2025-01-03..2027-01-02, CD-04 2027-01-03..open | 2027-01-04 | 2025-01-03 |
| same | 2026-12-22 | 2025-01-03 (the serving term is the 119th; no chain is needed) |
| Senate IN-US-SEN 2025-01-03..2027-01-02, IN-US-SEN 2027-01-03..open | 2027-01-04 | 2025-01-03 |
| House CD-04 2025-01-03..2027-01-02, Senate IN-US-SEN 2027-01-03..open | 2027-01-04 | 2027-01-03 (mover) |
| CD-04 2019-01-03..2021-01-02, CD-04 2023-01-03..open | 2026-12-22 | 2023-01-03 (gap not bridged) |
| HD-58 2025-11-18..2026-11-03, SD-41 2026-11-04..open | 2026-12-22 | 2026-11-04 (Indiana chamber mover, `michelle-davis`) |
| SD-35 2018-11-07..2022-07-27, SD-35 2022-07-28..open | 2026-12-22 | 2018-11-07 (Indiana role split) |
| SD-35 2018-11-07..2022-08-15, SD-35 2022-07-28..open | 2026-12-22 | 2018-11-07 (overlap joined) |
| SD-35 2018-11-07..2022-07-28, SD-35 2022-07-28..open | 2026-12-22 | 2018-11-07 (same day joined) |
| HD-20 2016..2018-11-06, HD-20 2018-11-07..2020-11-03, HD-20 2020-11-04..open | 2026-12-22 | 2016 start (three-link chain) |

There is no `--since` or incremental path. The rule runs on every static build from whatever live terms exist. After the
2027-01-03 federal ingest, the next build shows the chained date with no data migration.

## 5. Error taxonomy

- There are no new error classes and no typed results. `heldSeatSince` is total: it returns `servingTerm.startOn` when
  nothing joins, including when `servingTerm` is not in `terms`.
- `dayBefore` can throw `RangeError` only on a malformed date, which zod at the read boundary rules out. It is not
  caught (fail fast).
- Same-day and overlapping same-seat terms are joined silently on the page (direction 1). They are a **data anomaly**
  that the QA report could count later, as "same-seat live terms that overlap or share a day". Not counting them here is
  a scope choice, not swallowing an error: the page output is still correct (the earliest start), and no error state is
  hidden from a reader.

## 6. Idempotency, rate limits, and retries

These do not apply beyond the usual: the function is pure, and a rebuild from the same rows gives the same HTML. There
is no I/O and no external calls.

## 7. Configuration

None. There are no new env vars or flags.

## 8. Test plan

### 8.1 Acceptance criteria → tests

| Criterion | Test | Kind |
|---|---|---|
| Contiguous 119th + 120th shows the 119th start | `seat-held-since.test.ts`: re-elected House member (CD-04 2025..2027-01-02 + 2027-01-03..open) → `2025-01-03`; senator (IN-US-SEN, same dates) → `2025-01-03`; three-link chain; input order does not matter (shuffled and reversed arrays give the same result) | unit |
| | `legislator-page-model.test.ts`: `selectSeatStatus` at `2027-01-03` and `2027-01-04` returns `{ kind: 'serving', term: next, heldSince: '2025-01-03' }`. `toLegislatorPageModel` on a synthetic view with both terms at `2027-01-04` gives the row `In this seat since` = `January 3, 2025` / `2025-01-03` | unit |
| A member who changed seats shows the new seat's start | `seat-held-since.test.ts`: House CD-04 → Senate IN-US-SEN touching at 2027-01-02/03 → `2027-01-03`; Indiana HD-58 → SD-41 → `2026-11-04`; same chamber, different district (HD-20 → HD-21, touching) → the new start | unit |
| | `legislator-page-model.test.ts`: the `michelle-davis` fixture shows `In this seat since` = `2026-11-04` | unit |
| A gap is not bridged | `seat-held-since.test.ts`: a one-day gap (end 2021-01-01, next start 2021-01-03) is not joined; a two-year gap is not joined; a gap behind a contiguous link stops the chain at the link (gap, then contiguous, then serving → the contiguous start) | unit |
| (direction 1) overlap and same day join; nothing is flagged | `seat-held-since.test.ts`: overlap → earliest start; same day → earliest start; an open predecessor with an earlier start → earliest start; a future same-seat term is ignored | unit |
| (direction 1) Indiana same-seat role split | `seat-held-since.test.ts`: SD-35 2018-11-07..2022-07-27 + 2022-07-28..open → `2018-11-07` | unit |
| (direction 3) the page and the index agree | `legislator-index-model.test.ts`: for the re-elected synthetic view, the index's `selectSeatStatus` result has the same `heldSince` that the page model prints | unit |
| `SEAT_DATE_NOTE` and the methodology match the rule; parity and plain-language tests pass | `legislator-copy.test.ts:221` pins the new note; `methodology-copy.test.ts` new block pins the item verbatim, asserts it does **not** contain `the start of the current term we hold`, and keeps the four-sentence `toContain` checks; the existing T2 plain-language suite (≤25 words, mean ≤16, idioms, judgement words) runs over both | unit |
| Build test on the scenario | `legislator-build.acceptance.integration.test.ts`: the page of `SCENARIO_LEGISLATOR_SLUGS.reelectedFederalRepresentative` has `<time datetime="2023-01-03">` after `In this seat since:`, followed by `SEAT_DATE_NOTE`. Existing slugs keep their dates (CD-07 `2025-01-03`, SD-46 `2022-11-09`, HD-97 `2024-11-06`), and `closedThenOpenLegislator` (chamber mover with touching dates) shows `2022-11-09`, not `2020-11-04` | integration |
| No change to page weight budgets | The same build test's existing per-page budget loop (`:245-258`) and `checkPageWeights`, with budget constants untouched. Expected change: +27 bytes per serving page (the note goes from 84 to 111 characters), against 60 KiB with a largest page of about 25 KiB (R§Q6) | integration |

### 8.2 Scenario addition (`testing/read-model-scenario.ts`)

The new slug is `reelectedFederalRepresentative: 'test-representative-cd-04'` (congress_gov, `sourceId: 'test:representative-cd-04'`,
House, `IN-CD-04`). It has four terms:

| start_on | end_on | why |
|---|---|---|
| 2019-01-03 | 2021-01-02 | the earlier stretch before a gap (2021-01-03 to 2023-01-02 is not held) |
| 2023-01-03 | 2025-01-02 | 118th; the start of the shown run |
| 2025-01-03 | 2027-01-02 | 119th, closed the way the loader closes it when the 120th loads |
| 2027-01-03 | open | 120th, as the 2027-01-03 ingest will store it |

The page shows **2023-01-03 on any build date from 2023-01-03 on**:
- Before 2027-01-03, the serving term is the 119th, and it chains back to the 118th.
- From 2027-01-03, the serving term is the 120th, and it chains back through the 119th to the 118th.
- The 2019 term is never joined (the gap).

So the build test exercises the chain and the gap today, and it does not go stale at the Congress boundary. Using a 2022-
cycle district for 2019 dates is a test simplification only. Production rows come from the loader.

Effects on other tests: slug lists derive from `Object.values(SCENARIO_LEGISLATOR_SLUGS)`, and page counts derive from
`$count(legislators)`, so `read-legislator-pages`, `build.integration`, the index build and the budget loop absorb the new
row with no edits. The legislator has no sponsorships or positions, so bill and vote scenarios are unchanged.

No new recorded fixtures. The rule is exercised with synthetic `LegislatorTermView` arrays in unit tests, and with
scenario rows in the build test. Dev and production have no same-seat pair to record before 2027-01-03 (R§Q4), and
inventing a recorded fixture would break the "never fabricated" rule. The existing recorded `michelle-davis` fixture
covers the real chamber-mover shape.

### 8.3 Existing tests and literals to update

| File:line | Change |
|---|---|
| `server/legislator-copy.test.ts:221-222` | New note text verbatim. |
| `server/legislator-page-model.test.ts:59, :61-64, :69` | Add `heldSince` to `toEqual` (`'2025-01-03'`, `'2025-01-03'`, and `'2020-01-03'` for the two overlapping open terms, both `HOUSE_TERM`, same seat). |
| `server/legislator-page-model.test.ts:105-106` | New note text (or `SEAT_DATE_NOTE`). |
| `server/legislator-index/legislator-index-model.test.ts:244, :248` | `{ kind: 'serving', term, heldSince: term.startOn }`, which the type now requires. |
| `acceptance/legislator-page.acceptance.test.ts:279` | `not.toContain('earliest date in our records')` would pass trivially with the new note. Change it to `not.toContain(SEAT_DATE_NOTE)`. |
| `acceptance/legislator-page.acceptance.test.ts:319` | New note verbatim (or `SEAT_DATE_NOTE`). `:322` (`'earliest date'`) stays meaningful and needs no change. |
| `server/methodology/methodology-copy.test.ts:304-315` | First `toContain` becomes the new first sentence. Add `not.toContain('the start of the current term we hold')`. Keep the other checks. Rename the describe block to M2-23. |
| `server/methodology/methodology-copy.test.ts:322` | New verbatim item (§3.3). |
| `acceptance/legislator-build.acceptance.integration.test.ts:205-239` | Imports `SEAT_DATE_NOTE`, so it needs no text change. Add the CD-04 and closed-then-open assertions (§8.1). |

Stale `packages/web/dist-types/**` copies are build output, not source, and are ignored.

## 9. Alternatives considered

- **A. Merge contiguous terms at ingest (store one row per run).** Rejected. It changes loader semantics and the
  `(legislator, district, start_on)` identity that vote seating and the M2-21 allowance read. It also touches the
  `source_ref`-scoped removal sweep, and it needs a backfill. All of that is on the launch path, for a display fact.
- **B. Widen `LegislatorTermView` with `district.id`/`cycle` now and key the chain on it.** Not needed in the launch
  window, because every district is cycle 2022 through the 122nd Congress. It would change the row query, the zod view
  schema, the recorded view fixtures and the consumer contract fixture. Recorded as a limitation: a future redistricting
  cycle that reuses a code (`IN-CD-04` on a new map) would chain across the redraw. The fix is to add the cycle to the view
  and to `seatKeyOf`, which is one line in the helper.
- **C. Compute the chain in the assembler (`assemble-legislator-page-views.ts`) as a view field.** Rejected. The chain
  depends on which term serves *as of the build date*, and only the model knows that. A view field would need its own
  date or would chain every term.
- **D. Move `dayBefore` into `@just-us/shared` and import it in both places.** Reasonable, but it changes a shared
  package's public surface for a three-line UTC helper. Duplicating it keeps this card inside `packages/web`.
- **E. A separate `heldSeatSince` call in `detailsOf` only, with no `SeatStatus` field.** Smaller by a few test literals,
  but the page and the index could drift if the index ever prints a since date. Direction 3 asks for one shared value.
- **F. Keep the old note.** Rejected. "The earliest date in our records for this seat" is false after a gap and return,
  where our records hold an earlier start in that seat.
- **G. Strict contiguity only, so overlaps are not joined.** Rejected by direction 1. It would show the later start for an
  anomaly whose earlier start is plainly in the seat.

## 10. Open questions for Dakota

1. **Approve the public copy verbatim:**
   - `SEAT_DATE_NOTE`: "This is the earliest date our records show them holding this seat without a break. They may have served longer."
   - Methodology accuracy item, new first sentence: "\"In this seat since\" is the earliest date our records show a lawmaker in that seat without a break." The other four sentences are unchanged.

Not a question, recorded for later: a QA count of same-seat live terms that overlap or share a day (the anomaly joined
silently by §3.1) would make such rows visible. It could be filed as a backlog card if wanted.

## Amendment at review (orchestrator, 2026-12-22)

The redistricting limitation (§9 alt B) is latent today, not only once a second cycle is seeded: any term from before 2022 stored against a 2022-cycle district code would chain across the 2021 redraw (e.g. an Indiana term starting in 2018, or a 117th-Congress term if ever loaded). Nothing chains like that today (research Q4), so no guard or QA count is needed now; revisit on the redistricting card. The helper's comment on date validation was corrected (view dates are Postgres `date` values in string mode, not zod-validated).
