# M2-23 research: "In this seat since" across contiguous same-seat terms (2026-12-22)

Card: `kanban/cards/M2-23-seat-since-contiguous-terms.md`. Method tags: `read` = file read at main `2c409f0`;
`db` = SELECT against the dev database `justus` (docker `just_us_postgres`, port 5433; no writes, never `justus_production`).
No external requests were made.

## 1. Summary

- Page shows the start of the single "serving" term: `selectSeatStatus` picks the covering term with the latest start (`legislator-page-model.ts:201-210`), and `detailsOf` prints `term.startOn` (`:327`). No chaining exists. (read)
- `LegislatorTermView` has `chamber, party, startOn, endOn, district{code,name,number}`: no district id, cycle, source_ref or start_source (`read-models/legislator-page-view.ts:28-39`). A chain rule can key on chamber + district code only, unless the view is widened. (read)
- Federal: one term per Congress, `start_on` = Jan 3 of `startYear`, closed to Jan 2 (`calendar.ts:termStartDate/termEndDate`, `TERM_END_MONTH_DAY = '01-02'`). The loader closes any earlier open congress term with `end_on = dayBefore(newStart)`, i.e. the 119th term gets `end_on = 2027-01-02` when the 120th loads (`member-loader.ts:~236-252`, `calendar.ts dayBefore`). Contiguity is therefore `end_on + 1 day = next start_on`. (read)
- That close ignores chamber and district: a House-to-Senate mover's old term is also closed 2027-01-02 and the Senate term starts 2027-01-03. A chamber/district test must come from the page rule, not from the loader. (read)
- Federal district codes: House `IN-CD-NN`, senate `IN-US-SEN`. All federal districts are cycle `2022`, valid for the 118th-122nd (`calendar.ts DISTRICT_CYCLES`), so no re-districting inside the launch window; a new cycle would give the same-looking code with a different district row. (read, db)
- Indiana: a seat change closes the old term and opens a new one only when no open term exists in the new district; same-district re-observation keeps the open term (`term-reconciliation.ts:48-63`). End is election day G (new start G+1) or `observedOn - 1` (new start `observedOn`). Both are `end_on + 1 day = next start_on`. (read)
- Dev today: 187 live Indiana terms over 186 legislators and 11 live federal terms over 11 legislators. Only one legislator has two live terms: `michelle-davis`, a chamber change (HD-58 then SD-41). Zero same-seat pairs, contiguous or gapped. (db)
- Mike Young has two stored rows but only one is live: 2022-07-28 published (live) and 2025-11-18 derived (`removed_at` set). So his page already shows 2022-07-28; Indiana role splits are not present as live rows in dev. (db)
- `SEAT_DATE_NOTE` (unchanged by M2-21): "This is the earliest date in our records for this seat. They may have served longer." Methodology item: see 2. (read)
- The note is rendered for every serving member, under the details list, by `legislator-profile.astro:46`. (read)
- Eight-plus tests pin the date or the note (section 5). Page weight: legislator budget 60 KiB document, 40 KiB fonts; the largest page in `dist` was 25,066 bytes, so a sentence is not a budget risk. (read; dist may be stale)

## 2. Findings per question

### Q1. Displayed seat start and the copy (read)

- `selectSeatStatus(terms, asOfDate)` (`packages/web/src/server/legislator-page-model.ts:201-232`): serving = `maxBy(terms.filter(covers), term => term.startOn)` where `covers` is `term.startOn <= asOfDate && (term.endOn === null || asOfDate <= term.endOn)` (`:184-186`); else the earliest future term is `incoming`; else the latest-ended past term is `former`; else `no-seat-on-record`.
- Rows (`:325-345`): `serving` gives `date('In this seat since', term.startOn)`; `incoming` gives `date('Takes this seat on', term.startOn)`; `former` gives `date('In this seat until', term.endOn)`.
- Status sentences use `seat.term` for chamber/district only (`:240-262`); `incoming` also prints `startOn`; `former` prints `endOn`.
- Note: `seatDateNote: seat.kind === 'serving' ? SEAT_DATE_NOTE : null` (`:521`); constant at `legislator-copy.ts:198`; rendered `components/legislator/legislator-profile.astro:46` as `<p class="mt-2 text-muted-foreground">`.
- Exact note: `This is the earliest date in our records for this seat. They may have served longer.`
- Methodology accuracy item now on main (`server/methodology/methodology-copy.ts:238`): `"In this seat since" is the start of the current term we hold for that seat. For Indiana lawmakers, it is the date Open States lists, or the day our records of them begin. Open States may list only the latest part of a longer time in the seat. For members of Congress, it is the first day of a two-year Congress in our records. A lawmaker may have served longer.` Design V17 (`M2-03-methodology-page.md:33`) says "M2-23 revisits"; the M2-21 design amendment (`M2-21-published-term-starts.md:429-431`) records why: federal terms are stored per Congress.
- Row type `LegislatorTermRow` (`query-legislator-page-rows.ts:41-50`): `legislatorId, chamber, party, startOn, endOn, districtCode, districtName, districtNumber`. The query selects live terms (`notRemoved`) ordered `legislator_id, start_on desc, districts.code, districts.cycle` (`:131-155`). `toTermView` (`assemble-legislator-page-views.ts:45`) maps one-to-one; `terms` is "start_on desc" (`legislator-page-view.ts:18`).
- Other `startOn` readers that share the term list: the legislator index prints `toDateLabel(term.startOn)` only for `incoming` (`legislator-index-model.ts:159`) and uses `selectSeatStatus` for grouping; `query-vote-page-rows.ts:176-188` seats voters by term (uses stored rows, unaffected by display).
- Why the M2-06 wording: M2-06 design `:344-350, :799` approved Q1 note text "earliest date in our records for this seat" (D5).

### Q2. Federal terms per Congress (read; db for shape)

- Mapper (`packages/ingest/src/federal/mappers/member-mapper.ts:122-139`): `chamber = MEMBER_TERM_CHAMBERS[term.chamber]`; `startOn: termStartDate(term.startYear)`; `endOn: termEndDate({endYear, isCurrentMember: detail.currentMember && term.congress === latestCongress && term.startYear === latestStartYear})`; `sourceRef: congress:<n>`; `districtCode` is `${state}-US-SEN` for senate, `${state}-CD-NN` for house (`:67-86`). Two entries with the same district and start collapse to one (`:140-146`).
- `termStartDate(y) = y-01-03`; `termEndDate` returns null if current, else `endYear-01-02` (`calendar.ts`).
- Loader (`store/member-loader.ts`, the term block ~`:176-252`): upsert on `(legislator_id, district_id, start_on)`; terms of the same `source_ref` missing from the new set are marked removed; then for each new row, every other live term of the same legislator with `source_ref like 'congress:%'`, `start_on < row.startOn` and `end_on is null` gets `end_on = dayBefore(row.startOn)`. No chamber/district condition.
- Result for the 119th when the 120th loads: `end_on = 2027-01-02` (not 2027-01-03). `end_on + 1 day = 2027-01-03 = next start_on`. A 119th term loaded after the fact via `endYear: 2027` gets the same `2027-01-02`.
- Re-elected House member: same `districtCode` (cycle 2022 covers the 118th-122nd) so same `district_id`; senator: `IN-US-SEN` both times. Same chamber, same district. Different `start_on`, so the unique key `(legislator, district, start_on)` allows both rows. (read)
- House to Senate mover: 120th term has a different district code and chamber; the House term is still closed to 2027-01-02 by the loader. Rule must compare chamber and district to avoid chaining it. (read)
- Redistricting inside a cycle: not possible in current data (one federal cycle). Mid-decade redraw would add districts with a new cycle; the same code would then resolve to a different `district_id`. (read, db: 10 federal and 150 state districts, all cycle `2022`, no code appears twice)
- Departure sweep (`deactivateMissingMembers`) closes open congress terms at `min(dayBefore(detectedOn), last day of congress)`; a member who leaves and later returns gets a closed term, a gap, then a new term. (read)
- Dev, federal live terms (db): 11 rows, all `congress:119`, `start_on 2025-01-03`, `end_on null`, `start_source derived`: House CD-01 to CD-09 (9) plus `jim-banks` and `todd-young` in `IN-US-SEN`.

### Q3. Indiana terms (read; db)

- People loader (`indiana/load/load-people.ts:~195-250`): per run, `planTermReconciliation` keeps an open term whose district matches the observed seat, closes other open terms with `deriveTermEnd`, and opens a term with `deriveTermStart` only when no open term exists in that district. Opens write `end_source: 'derived'`, `source_ref: openstates:current_role`; `start_source` is not managed (default `derived`; an open meeting a published row keeps `published`).
- Starts (`map/term-dates.ts:88-109`): first sync `initial-lower-bound`; election-attributable `G + 1` (`general-election`); else the run date.
- Ends (`:111-123`): `G` if election-attributable and `startOn <= G` (`general-election`); else `max(observedOn - 1, startOn)` (`run-date`). With the successor start `G + 1` or `observedOn`, closed-then-reopened is always `end_on + 1 day = next start_on`.
- `indiana-term-history` (`map/plan-term-history.ts`, header lines 1-15): start is taken from the matched role in either direction (`confirmed`/`redated`, `start_source = published`); end is taken only if not later than the stored end, else stays derived (`later-than-observed`); open terms stay open and derived; overlaps or backwards results are a whole-legislator conflict (nothing written). A stored open term matches only the open roles of its seat, so multi-role seats (Mike Young: four contiguous roles in SD-35, M2-17 design `:34, :906`) collapse to one stored term starting at the open role's start. M2-17 deferred merging stored contiguous same-seat pairs ("Merge contiguous same-seat terms on display", `M2-17-term-history-backfill.md:408`; "dev has zero such stored pairs", M2-21 design `:408`).
- Contiguity from the data: `end_on + 1 day = next start_on` (closed predecessor), or predecessor open with an earlier start (the card's "open end followed by the next start"; the data cannot produce this for federal because the loader closes it, and for Indiana the open term in the same district is kept, so an open predecessor with a later same-seat start is an anomaly). Observed forms: federal `2027-01-02 / 2027-01-03`; Indiana `G / G+1` and `observedOn-1 / observedOn`. Same-day (`end_on = next start_on`) does not arise from loader code; M2-17 `overlap` conflicts forbid overlap.
- Dev (db): live Indiana terms 187 over 186 legislators; 37 live terms have an `end_on`; `terms.source_ref` counts: `openstates:current_role` 187, `congress:119` 11 (live). 148 removed terms exist.

### Q4. Dev legislators with at least two live terms (db)

One legislator; classification by chamber and district, then gap:

| slug | chamber | district | start_on | end_on | start_source | end_source | class |
|---|---|---|---|---|---|---|---|
| michelle-davis | house | IN-HD-58 | 2025-11-18 | 2026-11-03 | derived | derived | chamber change (HD to SD) |
| michelle-davis | senate | IN-SD-41 | 2026-11-04 | (open) | published | derived | contiguous (1 day) but not the same seat |

No dev legislator has a same-seat pair (query: live terms sharing legislator, chamber and district: 0 rows). Mike Young: one live term (2022-07-28, published, SD-35) plus one removed derived row (2025-11-18); a Jan 3 2027 federal ingest is the first time dev-like data will contain same-seat chains.

### Q5. Tests and fixtures pinning the date or the note (read)

All under `packages/web/src/`:

- `server/legislator-copy.test.ts:221-222` pins `SEAT_DATE_NOTE` verbatim.
- `server/legislator-page-model.test.ts`: `selectSeatStatus` cases `:45-85` (open 2025-01-03; end 2027-01-02 covers; latest start wins `:69`; incoming/former); details at `:103` (`In this seat since`, `January 3, 2025`, `2025-01-03`) and note at `:105-106`; null note at `:223, :248, :287`; `Takes this seat on` at `:271-283`.
- `acceptance/legislator-page.acceptance.test.ts:277-279` (incoming: no "In this seat since", no note), `:319` and `:322` (serving carries the note; former/no-seat do not), `:376` (note).
- `acceptance/legislator-build.acceptance.integration.test.ts:21` imports the note; `:205-239` pins the dt `In this seat since:`, `<time datetime>` and the following paragraph equal to `SEAT_DATE_NOTE` for the state senator (2022-11-09, published), state representative (2024-11-06), federal representative and federal senator (2025-01-03); `:245-258` budgets.
- `testing/read-model-scenario.ts`: slugs `:77-93` (including `closedThenOpenLegislator`: closed House 2020-11-04 to 2022-11-08, open Senate 2022-11-09, a chamber-mover with one-day contiguity); terms at about `:160-280` (fed rep and senator 2025-01-03; SD-46 2022-11-09 published; HD-97 2024-11-06; HD-10 removed; HD-20/SD-20 mover). No scenario term pair in one seat.
- `testing/legislator-page-fixtures.ts` (+ recorded JSON views, slugs `mark-genda`, `greg-walker`, `andy-zay`, ...) feed the model and a11y tests; `server/read-models/fixtures/rows/legislator-page-rows.json` feeds read-model contract tests (`consumer-contract.acceptance.test.ts`, `read-legislator-pages.integration.test.ts` which inserts terms at lines ~53, 60).
- `server/legislator-index/legislator-index-model.test.ts:256` pins agreement with `selectSeatStatus` for the chamber-mover; `legislator-index.adversarial.test.ts` also carries `startOn`.
- Methodology: `server/methodology/methodology-copy.test.ts:303-322` asserts the page text contains the M2-21 item verbatim (`:322`), `the date Open States lists` and `first day of a two-year Congress`, and not the old wording; `methodology-claims.adversarial.test.ts` and the plain-language tests (word limits, idioms, neutrality) cover the whole copy. `legislator-copy.test.ts` plain-language and parity checks also scan `SEAT_DATE_NOTE`.
- Stale built output: `packages/web/dist-types/**` contains compiled copies of the old copy (not source; ignore).

### Q6. Page weight headroom (read)

- `PAGE_TYPES.legislator` uses `STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES = 60` and `FONT_BUDGET_KIBIBYTES = 40` (`server/page-types.ts`); the build acceptance test also asserts every legislator page under 60 KiB document and 40 KiB fonts (`legislator-build.acceptance.integration.test.ts:46-47, :245-258`).
- Built pages in local `dist/client/legislators` (199 pages; may be older than main): largest 25,066 bytes (`linda-rogers`), then 24,489 (`eric-koch`); `todd-young` 20,903; `mike-young` 19,859. About 35 KiB of document headroom; whether `documentBytes` is raw or compressed is not checked here (read `measurePageWeight` if it matters). A one-sentence note adds roughly 100-200 bytes.

## 3. Trimmed samples (db, 2026-12-22)

```
slug|chamber|code|start_on|end_on|start_source
andre-carson|house|IN-CD-07|2025-01-03||derived
jim-banks|senate|IN-US-SEN|2025-01-03||derived
michelle-davis|house|IN-HD-58|2025-11-18|2026-11-03|derived
michelle-davis|senate|IN-SD-41|2026-11-04||published
mike-young|SD-35 2022-07-28 live published ; 2025-11-18 removed derived
```

Recorded closing rule (read): `.set({ endOn: dayBefore(row.startOn) })` where `dayBefore('2027-01-03') = '2027-01-02'` (`calendar.ts`).

## 4. Gaps and risks

- No contiguous same-seat data exists in dev; every chain rule is verified by code reading only. The first real data is the 120th ingest on 2027-01-03; a scenario is needed to exercise it (the card asks for 2025 and 2027 terms).
- The loader's close is chamber- and district-blind, so for a mover the old term ends the day before the new one starts; the display rule alone must not chain them. For a Senate-to-House or House-to-Senate member the page copy "In this seat since" must show the new seat's start.
- The view carries `district.code` not `district_id`/cycle: two terms with equal code and chamber from different cycles would chain even though the seat identity may differ (not possible in launch window: single cycle 2022).
- "Open end followed by the next start" (card text): an open predecessor with a later same-seat successor does not arise from the loaders (federal loader closes it, Indiana keeps one open term per district); chaining across an open predecessor would also bridge arbitrary gaps. The card's phrase and the data disagree on whether this case exists.
- Overlapping same-seat live terms (end_on later than the next start) are blocked for Indiana backfill (M2-17 conflict) but not constrained by any DB check; no data shows them.
- `selectSeatStatus` ties by `startOn`, so the chain must be built after choosing the serving term; `former` ("In this seat until") and `incoming` ("Takes this seat on") paths use a single term's date and are not covered by the card; a member who is `former` after a federal chain shows only the last term's end (correct) but there is no "since" for it.
- Note wording: "earliest date in our records for this seat" is still true for a chained start and for an unchained start; the methodology item says "start of the current term", which the chain contradicts (federal chain of two Congresses). Both strings are asserted verbatim by tests (section 5), and the build test compares the page paragraph to `SEAT_DATE_NOTE`.
- Federal start dates are approximated (Jan 3 of `startYear`; a mid-congress special-election winner is early). A chain inherits the approximation of its earliest term.
- A member who left Congress and returned has a gap (loader/sweep close), so not bridged; a member whose 119th term was removed by a source correction (`removed_at`) is filtered by `notRemoved` before any chain.
- `dist` weights may predate main.

## 5. Open questions for the designer (flagged, not decided)

1. Contiguity predicate: `end_on + 1 day = next start_on` only, or also open predecessor? Tolerance for same-day (`end_on = next start_on`)?
2. Seat key for chaining: chamber plus `district.code`, or widen `LegislatorTermView` with district id/cycle?
3. Where the chain is computed (assembler vs `selectSeatStatus`/`detailsOf`) given the legislator index shares `selectSeatStatus`.
4. New wording for `SEAT_DATE_NOTE` and the methodology item (both asserted verbatim in tests listed above); whether the note still says "earliest date in our records" and whether Indiana published/derived and federal need distinct sentences.
5. Whether `incoming` and `former` rows should also chain (e.g. `Takes this seat on` for a member returning to the same seat).
