# M2-21 research: published term starts in vote resolution, QA and the legislator page

Date: 2026-12-22. Card: `kanban/cards/M2-21-published-term-starts-followups.md`. No requests were made to
v3.openstates.org or GitHub. Tags: `read code` = file read at the cited line; `verified live (dev db)` = SELECT-only
queries against `justus` (dev, Postgres in Docker, `PGOPTIONS=-cdefault_transaction_read_only=on`, 2026-12-22).

## 1. Summary

- The allowance lives in three places that must agree: `heldSeatOnWithOpenFirstTerm` (resolver), the mismatch QA SQL, and
  the open-first-term-seating QA SQL. All three key on "earliest live term overall" by `start_on`; none reads `start_source`.
  (read code)
- The voter directory does not load `start_source`: `VoterDirectoryTerm` is `{chamber, startOn, endOn}` and
  `read-voter-directory.ts` selects only those columns. (read code)
- The seating QA SQL already loads `start_source` (reporting and a published-first tiebreak) but does not use it to
  exclude. (read code)
- The legislator read model drops `start_source`: `LegislatorTermRow`/`LegislatorTermView` carry chamber, party, start,
  end, district only. The note is chosen at `legislator-page-model.ts:521` as `seat.kind === 'serving' ? SEAT_DATE_NOTE : null`.
  (read code)
- Dev after backfill: 149 of 150 active Indiana legislators have a published earliest live term (all 149 are open);
  all 150 live open Indiana terms are `published`. 35 inactive legislators have a published, closed earliest term. Two
  live terms are still `derived` (Greg Walker SD-41, Michelle Davis HD-58, both closed 2026-11-03). (verified live (dev db))
- Dev has zero live contiguous same-seat term pairs, and zero legislators with more than one live term in the same
  district and chamber. Mike Young's dev row is a single published term `IN-SD-35 2022-07-28 -> open`; the derived
  2025-11-18 row is soft-removed (superseded). The only multi-term legislator is Michelle Davis (HD-58 then SD-41, a
  chamber mover, different seats). (verified live (dev db))
- The Mike Young case is therefore not a merge-able pair in the database: the backfill matched only the open role and
  discarded the earlier roles. His page reads "In this seat since 2022-07-28" although the YAML holds roles since 1986
  (per M2-17 design §0 and review note). `start_source = 'published'` there means "the open role's published start",
  not "the first day in this seat". (verified live (dev db) + from docs)
- Running the seat test three ways over all 53,732 live Open States positions (strict; current allowance; allowance
  only for `derived` earliest terms): zero positions differ. 53,726 seated under all three; 6 unseated under all
  three (Andy Zay, no live terms). (verified live (dev db))
- Dev votes span 2025-11-18 to 2026-02-27. Earliest published starts are mostly earlier than that (e.g. 2022-11-09,
  2020-11-04), and 36 are 2026-11-04 (new members, after every dev vote); so published starts neither unseat nor newly
  seat anyone in dev. (verified live (dev db))
- All federal terms are `derived` (default; the federal loader never writes `start_source`), with start 2025-01-03
  (start of the 119th Congress). Under a "drop the note when published" rule, federal pages keep the note. (verified live (dev db); read code)
- The methodology copy states the caveat unconditionally and without mention of source:
  `'"In this seat since" is the earliest date in our records. A lawmaker may have served longer.'`
  (`methodology-copy.ts:238`). It would be wrong or at least imprecise for a published-start page only if the note
  is dropped there while the methodology page still says the date is always the earliest in our records. It remains
  true as written (a published start is still "the earliest date in our records"). (read code)
- `legislatorPageViewSchema` in `packages/web/src/testing/legislator-page-fixtures.ts` is a `z.strictObject` on the
  term shape, so any new field on `LegislatorTermView` needs the schema updated or the contract test rejects it. (read code)

## 2. Findings per question

### Q1. Where the allowance is applied

**1a. Resolver predicate (read code)** `packages/ingest/src/indiana/resolve/voter-directory.ts:219-235`:

```ts
export function heldSeatOnWithOpenFirstTerm(entry: VoterDirectoryEntry, chamber: Chamber, date: string): boolean {
  const earliestStartOn = entry.terms.reduce<string | null>(
    (earliest, term) => (earliest === null || term.startOn < earliest ? term.startOn : earliest),
    null,
  );
  return entry.terms.some(
    (term) =>
      term.chamber === chamber &&
      (term.startOn === earliestStartOn || term.startOn <= date) &&
      (term.endOn === null || date <= term.endOn),
  );
}
```

- Data in hand: `VoterDirectoryTerm` (`voter-directory.ts:13-17`) is `chamber`, `startOn`, `endOn`. No `start_source`.
- Loaded by `packages/ingest/src/indiana/load/read-voter-directory.ts:39-48` (select list: `legislatorId, chamber, startOn,
  endOn` from live `terms` of `openstates` legislators) and mapped at `:77-79`
  (`{ chamber, startOn, endOn }`, sorted by `startOn`). `start_source` is not selected.
- Note the match is by `startOn` equality with the minimum, so two terms starting on the same earliest day (different
  districts) are both treated as the earliest term; a source split would apply per term.
- The strict `heldSeatOn` (`voter-directory.ts:199-205`) is untouched by the allowance and is used for the
  presiding-officer elimination (`resolve-vote-positions.ts:266`).

**1b. Call sites (read code)** `resolve-vote-positions.ts:141` (`heldSeatOnWithOpenFirstTerm(entry, chamber, votedOn)`,
rule a) and `:150` (same on `target`, rule c). Doc comment at `:118-122` describes the allowance as "derived term
starts, D1". Rule d (`entry.terms.length === 0`) is unaffected.

**1c. Mismatch QA SQL (read code)** `packages/ingest/src/qa/sections/voter-chamber-mismatch.ts:92-108`, the `not exists`
on terms:

```sql
and (t.start_on <= v.voted_on
     or t.start_on = (select min(e.start_on) from terms e
                       where e.legislator_id = t.legislator_id
                         and e.removed_at is null))
and (t.end_on is null or v.voted_on <= t.end_on)
```

Header comment lines 2-4 also describe the allowance ("its derived start is not trusted"). `terms t` has `start_source`
available in the same row.

**1d. Open-first-term-seating QA SQL (read code)** `packages/ingest/src/qa/sections/open-first-term-seating.ts:98-125`
(`ALLOWANCE_SEATED_POSITIONS`). The lateral selects `candidate.start_on, candidate.start_source` where
`candidate.start_on > v.voted_on`, `candidate.start_on = (select min(e.start_on) ...)`, end bound holds, ordered
`(candidate.start_source = 'published') desc limit 1`; the outer filter requires the strict test to fail (`:120-124`). It
reports `termStartSource` per group (`:30,:76`) and `readIndianaOpenTermStarts` (`:157-172`) counts open Indiana terms
by source. The disjointness with the mismatch check (which "counts positions failing both tests") is tested in
`open-first-term-seating.disjoint.integration.test.ts`. If the allowance stops applying to published earliest terms,
all three predicates change together, or the two QA sets stop partitioning the way that test asserts.

**1e. Other related SQL (read code)** `packages/ingest/src/qa/sections/votes.ts:216` has `t.start_on <= v.voted_on` (strict, no allowance); not part of this card.

### Q2. Read model and page

- (read code) Query: `packages/web/src/server/read-models/query-legislator-page-rows.ts:128-151` (`queryLegislatorTerms`) selects
  `legislatorId, chamber, party, startOn, endOn, districtCode, districtName, districtNumber`, live terms only, ordered by
  `legislatorId, startOn desc, district code, cycle`. Row type `LegislatorTermRow` at `:41-50`.
- (read code) Assembly: `assemble-legislator-page-views.ts:45-53` (`toTermView`) maps to `LegislatorTermView`
  (`legislator-page-view.ts:28-39`): `chamber, party, startOn, endOn, district{code,name,number}`. Nothing about source.
- (read code) Seat choice: `legislator-page-model.ts:201-229` (`selectSeatStatus`): serving = term covering the date
  (latest start wins); else incoming; else former. One term only; no merging of adjacent terms.
- (read code) "In this seat since": `legislator-page-model.ts:327` (`date('In this seat since', term.startOn)`), for
  `serving`; `Takes this seat on` for incoming, `In this seat until` for former.
- (read code) Note: `legislator-page-model.ts:521` `seatDateNote: seat.kind === 'serving' ? SEAT_DATE_NOTE : null`;
  constant `legislator-copy.ts:198-199`: `'This is the earliest date in our records for this seat. They may have served longer.'`;
  rendered at `packages/web/src/components/legislator/legislator-profile.astro:46`.
- (read code) The legislator index (`legislator-index-model.ts`) uses the same `LegislatorPageView` terms and `selectSeatStatus`
  but shows no seat-date note.
- (read code) The web reader role has `GRANT SELECT ON ALL TABLES` plus default privileges
  (`packages/db/drizzle/0004_web_reader_role.sql:14,17`), so reading `terms.start_source` needs no grant change.
- (read code) Design record: M2-06 §3.6/Q1 (`docs/design/M2-06-legislator-page.md:344-350,799`) approved the note as shown
  whenever "In this seat since" is shown; M2-17 design deliberately left `SEAT_DATE_NOTE` unchanged (line 74).

### Q3. Dev data (verified live (dev db), 2026-12-22, database `justus`)

Counts for `legislators.source = 'openstates'`: 187 legislators (150 active, 37 inactive; 1 without live terms: andy-zay).

Earliest live term per legislator (by `start_on`):

```
is_active | start_source | open_end | count
f         | derived      | f        | 1     (greg-walker, SD-41 2025-11-18 -> 2026-11-03)
f         | published    | f        | 35
t         | derived      | f        | 1     (michelle-davis, HD-58 2025-11-18 -> 2026-11-03)
t         | published    | t        | 149
```

Live Indiana terms by source/shape: 150 published open (end_source `derived`), 35 published closed, 2 derived closed.
Earliest published start dates for those 185: most common 2026-11-04 (36), 2022-11-09 (22), 2020-11-04 (13),
2018-11-07 (13), 2012-11-07 (11), 2016-11-09 (11), 2024-11-06 (11), 2014-11-05 (7).

Contiguous same-seat live terms (same legislator, district, chamber, `b.start_on = a.end_on + 1`): **0 rows**.
Legislators with more than one live term: 1, `michelle-davis`:

```
michelle-davis | house  | IN-HD-58 | 2025-11-18 | 2026-11-03 | derived   | derived
michelle-davis | senate | IN-SD-41 | 2026-11-04 | (open)     | published | derived
```

Mike Young, `IN-SD-35`, all rows including removed:

```
mike-young | senate | 2022-07-28 | open | published | derived | removed=f
mike-young | senate | 2025-11-18 | open | derived   | derived | removed=t   (superseded by the re-key)
```

So in dev the contiguous-roles case is invisible: only the open role's start was kept. A merged display would need either
(i) the backfill to store the earlier roles (M2-17 deliberately did not insert non-open roles; its Alternatives section
lists "historical roles of current members" as not done) or (ii) another source of the earlier start. This cannot be
quantified for other members without reading the people repo YAML (not done: GitHub off limits). M2-17 design §0 (line
34-35) notes Mike Young has four contiguous SD 35 roles and Craig Snow has overlapping roles in HD 22/HD 18.

Resolver seat test, SQL mirror over 53,732 live positions (live `openstates` votes, `legislator_id` not null):

```
strict | allowance (current) | allowance only if earliest is derived | positions
f      | f                   | f                                      | 6
t      | t                   | t                                      | 53726
```

Zero differences. The 6 are Andy Zay (no live terms; resolved by rule d, reported by the `no-terms` QA path). Reasons the
change is a no-op in dev: votes span 2025-11-18 to 2026-02-27 (689 live votes) and no published earliest start falls
after a vote that the member voted on; the only derived earliest starts (2025-11-18) are Greg Walker and Michelle Davis.
Caveat: this checks the stored resolution against the final dev terms, not a re-run of the resolver over raw votes (rule
c name-corrections happen at ingest time).

Federal: 11 live `congress_gov` terms, all `start_source = 'derived'`, start 2025-01-03 (verified live (dev db)); the federal
member loader (`federal/store/member-loader.ts:185-198`) never sets `startSource`.

### Q4. Methodology copy (read code)

- `packages/web/src/server/methodology/methodology-copy.ts:236-239`, in the "Accuracy and how to report an error" list:
  `'"In this seat since" is the earliest date in our records. A lawmaker may have served longer.'`
- Design reference: `docs/design/M2-03-methodology-page.md:33` (V17: `server/legislator-copy.ts:198`) and `:304`.
- The sentence is unconditional. If the page note is dropped for published starts, the methodology sentence stays literally true
  but no longer matches what a reader sees on those pages (no note); it is also the only place that says "may have served
  longer" for federal members and any derived start.
- Also from M2-03 (line 33): V17 ties the methodology claim to the page constant, so a copy-consistency test may exist; the
  copy test is `legislator-copy.test.ts:221-223` (asserts the note string) and
  `legislator-page.acceptance.test.ts:319,376`.

### Q5. Fixtures and builders that would need `start_source` (read code)

Needs the field only if the new logic reads it; anything constructing these types would fail typecheck if the field is required.

Resolver side (`VoterDirectoryTerm`, no `startSource`; literals in):
- `packages/ingest/src/indiana/resolve/voter-directory.test.ts` (`heldSeatOnWithOpenFirstTerm` tests at `:221-246`)
- `.../resolve/voter-directory.acceptance.test.ts`, `resolve-vote-positions.test.ts` (`:139,:182,:188`),
  `resolve-vote-positions.acceptance.test.ts`, `resolve-vote-positions.adversarial.test.ts`
- `packages/ingest/src/indiana/map/map-vote.acceptance.test.ts`, `map-vote.recorded.test.ts`
- `packages/ingest/src/indiana/load/read-voter-directory.integration.test.ts`, `reresolve-unresolved.integration.test.ts`
- `packages/ingest/src/indiana/test-support/recorded-fixtures.ts`, `term-history-seed.ts`
- `packages/ingest/src/indiana/command/bills-step.ts` (production: builds directory via `read-voter-directory.ts`)

QA side: the integration tests already insert `startSource` (`qa-sections.acceptance.integration.test.ts:282,960-1013`,
`open-first-term-seating.disjoint.integration.test.ts:78`, `collect-qa-report.integration.test.ts`); the
builders in `packages/ingest/src/qa/testing/qa-report-builders.ts` have no term-level data (only
`openFirstTermSeatings: []`, `openFirstTermSeatingTotals`), so a pure-report change would not touch them. Seed helpers
default `startSource` to `'derived'` where unspecified (`qa-sections.acceptance.integration.test.ts:977`).

Web side: `LegislatorTermRow`/`LegislatorTermView` literals in `legislator-page-model.test.ts`,
`legislator-index-model.test.ts`, `read-legislator-pages.integration.test.ts`, `assemble-legislator-page-views.test.ts`;
`packages/web/src/testing/legislator-page-fixtures.ts` (strict zod schema at `:63-80`; term literals around `:180-270`),
`packages/web/src/testing/read-model-scenario.ts` and `query-plan-database.ts` (insert terms),
`consumer-contract.acceptance.test.ts`, `legislator-build.acceptance.integration.test.ts`.
`packages/web/dist-types` holds built copies (not source; generated).

## 3. Trimmed samples (dev db, 2026-12-22)

```
-- Mike Young, all rows
slug       code       chamber start_on    end_on start_source end_source removed
mike-young IN-SD-35   senate  2022-07-28  null   published    derived    false
mike-young IN-SD-35   senate  2025-11-18  null   derived      derived    true
```

```sql
-- the three-way seat test used (alias t = candidate term, v = vote)
-- strict:   t.chamber = v.chamber and t.start_on <= v.voted_on and (t.end_on is null or v.voted_on <= t.end_on)
-- current:  (t.start_on <= v.voted_on or t.start_on = (select min(e.start_on) from terms e where e.legislator_id=t.legislator_id and e.removed_at is null)) ...
-- derived-only: (t.start_on <= v.voted_on or (t.start_on = <min> and t.start_source = 'derived')) ...
```

## 4. Gaps and risks

- **Published is not "seating date of the continuous seat".** Mike Young's published 2022-07-28 is the start of the
  open role; he has held SD-35 since 1986. Dropping the note for published starts would print a confident, wrong "In this
  seat since 2022-07-28" with no caveat for him and for any member whose seat is split across roles. Size of the affected
  set is not measurable from dev (earlier roles not stored); the YAML is the only source.
- The same gap affects the resolver: a published earliest term that starts after a vote the member legitimately cast in a
  contiguous earlier role (same seat) would stop being seated if the allowance is withdrawn. Dev has no such votes
  (votes begin 2025-11-18; Mike Young's gap would only matter for votes before 2022-07-28), but production-scale or
  backfilled historic sessions could.
- Movers: a published earliest term in the new chamber with a derived (or missing) earlier-chamber term; Michelle Davis
  (HD-58 derived, SD-41 published) shows the earliest term can be `derived` while a later one is `published`.
- Where the earliest term is `published` but a legislator has two same-start earliest terms in different districts, the
  predicate's `startOn === earliestStartOn` match applies to both; a per-term source test would treat them separately.
- Dev vote window (2025-11-18 to 2026-02-27) is shorter than a production history; the zero-difference result is specific to it.
- The two QA SQL fragments and the resolver are hand-mirrored (documented in `open-first-term-seating.ts` header); no shared
  source of truth, and the disjoint integration test asserts their partition.
- Federal members: terms are `derived` at 2025-01-03 (Congress start), so they keep the note under either approach; the
  federal start is a lower bound by construction.
- Methodology copy is the only sentence outside the page that describes the caveat; it would need a decision if the page
  note becomes conditional.
- The `end_source` is always `derived` for open terms (check constraint `terms_open_end_derived`); irrelevant to this card
  but the display of "until" for former members is unaffected.

## 5. Open questions for the designer (flagged, not decided)

1. Should "published" suffice to drop the note, given Mike Young's published start (2022-07-28) understates his seat tenure
   by decades? Alternatives the data allows: also store/merge contiguous same-seat roles (needs a backfill change), or add
   a `first term in this seat` signal beyond `start_source`.
2. Resolver/QA: apply the exclusion per term or only to the legislator's earliest term overall (the current predicate)? What
   about same-day earliest terms in two districts?
3. Should the three SQL/TS fragments be changed in lockstep with a single unit test pinning the equivalence, given they are hand-mirrored?
4. Does `legislatorPageViewSchema` (strict) and the `dist-types` consumer contract get a new field such as `startSource`, or a derived boolean on `LegislatorTermView`?
5. Federal terms: remain `derived`; is a different treatment wanted (their start is a Congress-start lower bound, not published)?
6. Methodology sentence (`methodology-copy.ts:238`): keep as is, or reword to say the note appears only where the start is not published?
