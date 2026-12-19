# M2-14 research: Indiana voters whose upstream id is not seated in the vote's chamber

Card: `kanban/cards/M2-14-indiana-voter-chamber-mismatch.md`. Researched 2026-12-19 against the DEV database
`justus` (read-only SELECTs through `docker exec just_us_postgres psql`; `justus_production` never touched), the stored
`votes.raw` payloads, and recorded fixtures. No Open States request was made. All file paths below are under
`/Users/dakotalewallen/Projects/products/just_us/packages/ingest/src/`.

## 1. Summary

- Dev holds 53,732 live Open States positions (all 2026 session; 388 House votes, 301 Senate votes), all resolved.
- Exactly **one** cross-chamber mismatch group: 301 Senate positions printed "Johnson" credited to Blake Johnson
  (House, HD 100). Tyler Johnson (Senate, SD 14) has 0 live positions. Confirmed.
- No other shared surname produces a mismatch. Jackson, Miller, Pierce, Smith, Walker are printed with initials
  ("Jackson, C", "Walker G"), which the resolver keys on. A seventh candidate, Zay, is not a cross-chamber case (see 2).
- The wrong id is **upstream**: `votes.raw` for all 301 Senate votes has `voter.id = ocd-person/5fd5f8d8-...` (Blake
  Johnson, `current_role.org_classification = "lower"`) on `voter_name = "Johnson"`. Our resolver trusts it.
- Upstream changed between recordings. The 2026-09-27 fixtures and bulk zip give Tyler Johnson's id on Senate
  "Johnson". Dev's 2026-12-11 22:24 refresh (`votesChanged: 317`) flipped it: Senate "Johnson" now carries Blake's id;
  16 House "Johnson" votes now carry Blake's id (the Sept fixture had Tyler's id on a House "Johnson", HB 1032).
  317 = 301 + 16.
- `resolveVotePositions` never compares a person id's seat to the vote's chamber (`resolve-vote-positions.ts:229-231`).
  The existing re-resolution only touches positions with `legislator_id IS NULL` (`load/reresolve-unresolved.ts:71,117`),
  so an attributed-but-wrong position is never revisited.
- Simulating `resolveName(directory, voter_name, vote.chamber)` over all 53,431 live positions that have a name key
  agrees with the stored attribution on every row except the 301 Johnson rows, where it returns Tyler Johnson uniquely
  (tier `family-name`). Zero ambiguous, zero unresolved. (Count includes Zay's 6; see 4.)
- `vote_positions` has no `raw` or notes column (`packages/db/src/schema/votes.ts:103-121`); only `votes.raw` exists.
  The card's "record the override in the position's raw/notes" has no column to land in today.
- Re-run effects: a changed attribution changes `voter_key` (= resolved person id, `map-vote.ts:308-311`), so the load
  removes the Blake rows (`removed_at`) and inserts Tyler rows. It shows as positions inserted/removed, not as
  `positionsReresolved` (that counter is null-to-resolved only).
- Bills whose `source_updated_at` is unchanged are skipped on a plain run (`skipped: 935` in the 2026-12-11 22:23 run),
  so a corrected resolver needs `--full` (or `--bill`/`--from-bulk`) to reach stored votes.

## 2. Q1: how Indiana positions get a legislator id today (from code, read 2026-12-19)

Pipeline per vote: `map/map-vote.ts:221` `mapVoteRecord` -> `:277` `resolveVotePositions(directory, {voteSourceId, chamber, votedOn, countedTotal, positions}, previous)`.

`resolve/resolve-vote-positions.ts:216-250`, per position, in order:
1. `voterPersonId !== null` -> `resolveWithPersonId` (`:89-99`) -> `resolveByPersonId(directory, id)` = `directory.byPersonId.get(id)`
   (`voter-directory.ts:181-186`). Unknown id -> `unresolved: unknown-person-id`. **No chamber or term check.** The docstring
   (`:201-204`) states the id is authoritative and never falls through to names.
2. No id -> `resolveByNameInChamber` -> `resolveName(directory, name, chamber)` (`voter-directory.ts:208-235`). Tiers
   `alias`, `generated`, `family-name`; first tier with any chamber-eligible candidate decides; 1 = resolved, >1 = `ambiguous`.
   Eligibility is `isEligibleInChamber` (`:199-201`): any live term chamber matches, or no terms at all (eligible in both).
   It does not look at the vote date.
3. "Mr. Speaker"/presiding officer: stored resolution, else elimination using `heldSeatOn(entry, chamber, votedOn)` (`:189-196`,
   the only date-aware seat test).
4. `previous` stored resolutions (`PreviousPositionResolutions`, built by `load/read-existing-bill-state.ts:49-86` from LIVE
   positions, keyed vote source_id -> `normalizeNameKey(voter_name)`); used only when step 2 failed.
5. Two positions to one legislator -> both `duplicate-legislator`.

`voter_key` = resolved legislator's `personIds[0]`, else the given id, else `name:<key>` (`map-vote.ts:308-311`).

**`--from-bulk` "positions re-resolved"**: bulk CSV rows (`vote_people`: `id,vote_event_id,option,voter_name,voter_id,note`;
`bulk/assemble-bulk-bill-records.ts:284-290`) become the same `OpenStatesVotePositionRecord` and use `mapVoteRecord`.
After the bills step, `command/bills-step.ts:763-768` rebuilds the directory and calls `reresolveUnresolved`
(`load/reresolve-unresolved.ts:220-232`). `reresolvePositions` (`:57-129`) selects only votes having a position with
`legislator_id IS NULL` (`:71`), derives `voterPersonId` from `voter_key` when it starts with `ocd-person/` (`:47-49,108-111`),
calls `resolveVotePositions` with `NO_PREVIOUS_RESOLUTIONS`, and updates only rows still null (`:117,123`). Result is
`positionsResolved` -> run counts `positionsReresolved` (`bills-step.ts:768`). A wrong non-null attribution is never selected.

**What Open States sends per voter** (`votes.raw.payload.votes[]`, adapter `openstates-api-v3`), verified live in dev:
```json
{"id":"45986ebb-c0f5-4022-b9c7-2db95b829dc9","option":"yes","voter_name":"Johnson",
 "voter":{"id":"ocd-person/5fd5f8d8-b47c-4b69-ba1a-d89f0fb106a7","name":"Blake Johnson","party":"Democratic",
  "current_role":{"title":"Representative","district":"100","org_classification":"lower",
                  "division_id":"ocd-division/country:us/state:in/sldl:100"}}}
```
`voter` is absent when upstream could not match (372 House "Johnson, B" and 301 Senate "Jackson, L" rows; these resolve by
name). A former member has `voter` without `current_role` (Zay). Wire fields: `voter_name`, `voter.id`, `voter.name`,
`voter.party`, `voter.current_role.{title,district,org_classification,division_id}`, `option`.

Dev `vote_positions` columns: `id, vote_id, legislator_id, voter_key, voter_name, option, raw_option, party, removed_at`. For all
54,049 live Open States positions `voter_key = legislators.source_id` (0 differ).

## 3. Q2: mismatch census on dev (verified live 2026-12-19)

Test: live position, live OS vote, attributed legislator has no live (`terms.removed_at IS NULL`) term with
`chamber = votes.chamber` and `start_on <= voted_on AND (end_on IS NULL OR voted_on <= end_on)`.

| session | chamber | printed name | attributed legislator | positions | votes |
|---|---|---|---|---|---|
| 2026 | senate | Johnson | Blake Johnson (`ocd-person/5fd5f8d8-...`) | 301 | 301 |
| 2026 | senate | Zay | Andy Zay (`ocd-person/85c3a6e4-...`) | 6 | 6 |

Only 2026 exists in dev for Indiana. Zay is a different class: the legislator row is a hydrated former member with **no terms**
(`legislators` 151 openstates rows, exactly 1 without terms; `is_active=false`), so no seat is known; the printed name is a
Senate roll call and the upstream id is plausibly right. A check that tests "no live term in the chamber" flags Zay unless
"no terms at all" is treated separately (matches `isEligibleInChamber`'s "empty = unknown" rule).

Johnson case, confirmed:
```
Blake Johnson  house  2025-11-18..open  Indiana House District 100  positions 689 (388 House + 301 Senate)
Tyler Johnson  senate 2025-11-18..open  Indiana Senate District 14   positions 0 live; 317 removed (301 senate, 16 house)
```
Tyler's 317 removed rows have `removed_at` 2026-12-11 22:24:50..22:26:06 (the refresh). House side: Blake's 372 "Johnson, B"
rows carry no upstream id and resolve by name; 16 House "Johnson" rows (rc 7, 10-24; 2025-12-02/04) carry Blake's id: correct.

Shared family names among the 151 OS legislators: Jackson (La Keisha, senate; Carolyn, house), Johnson (Tyler s; Blake h),
Miller (Kyle, Doug; both house), Pierce (Matt, Kyle; house), Smith (Hunter, Vernon; house), Walker (Greg, Kyle; senate).
Cross-chamber pairs: Jackson, Johnson. Jackson is printed "Jackson, C" (house) / "Jackson, L" (senate), no mismatch.
Sponsorships: 0 live sponsorships credited across chambers; Tyler 56, Blake 15 sponsorship rows, correct.

## 4. Q3: upstream or ours?

**Upstream.** Evidence (dev `votes.raw`, grouped by chamber, printed name, `voter.id`, `current_role.org_classification`):
```
house   Johnson  ocd-person/5fd5f8d8-... Blake Johnson  lower  16
senate  Johnson  ocd-person/5fd5f8d8-... Blake Johnson  lower  301
senate  Walker G ocd-person/0bee6f8c-... Greg Walker    upper  301
senate  Zay      ocd-person/85c3a6e4-... Andy Zay       (none) 6
```
Across all raw positions, 301 Senate positions carry `current_role.org_classification = "lower"` (every one is the Johnson
row); upstream itself marks the voter as a House member on a Senate (`organization.classification = "upper"`) roll call. Our
`voter_key` equals the upstream id (we did not introduce it).

Drift over time (recorded fixtures vs dev):
- `client/fixtures/v3-openstates-org-bills.{2093af9bbf22,b6df0dea1ee7,c6c2e29ebafc,c81d062d961e,e1b9a5252562}.json`
  (`recordedAt` 2026-09-27): every Senate "Johnson" has `voter.id = ocd-person/5e19b0fa-...` (Tyler Johnson, `upper`): 15 rows.
  The one House "Johnson" in the fixtures (HB 1032, 2025-12-04, `HB1032.10_H.pdf`) also carries Tyler's id, i.e. wrong in
  the other direction then.
- `bulk/fixtures/in-2026-csv-trimmed.zip` (entries dated 2026-09-27) `IN_2026_vote_people.csv`: 7 "Johnson" rows, all
  `voter_id = ocd-person/5e19b0fa-...`, e.g. `fd84fa2c-...,ocd-vote/2c1be13c-...,no,Johnson,ocd-person/5e19b0fa-...,`.
- Dev `ingest_runs` 7db0c827 (indiana:bills:2026, 2026-12-11 22:24): `votesChanged 317, removed 318, positionsReresolved 0`.
- Fixture `...e06a55659cc8.json` (recorded 2026-12-08) has no Senate Johnson votes to compare.
So upstream's assignment of a bare "Johnson" is unstable and has been wrong in both chambers at different times.
Not determined here: whether a later Open States refresh reverts it.

## 5. Q4: name resolver constrained to the vote's chamber (simulated on dev 2026-12-19)

Scratch script (outside the repo) built the real directory (`readVoterDirectoryEntries` + `buildVoterDirectory`) from dev and ran
`resolveName(directory, voterName, votes.chamber)` on each live OS position, comparing with `legislator_id`:
```
53431  same attribution as stored
  301  DIFF senate Johnson  cur=Blake Johnson  name=Tyler Johnson  tier=family-name
```
No `ambiguous`/`no-match` result anywhere. Duplicate-name chamber cases resolve by initial (alias/generated tiers). Caveat:
`isEligibleInChamber` uses chambers of all live terms, not the vote date, so a future member who changed chambers could be
eligible in both (none in dev). Zay resolves by `family-name` to himself (no chambers = eligible anywhere).

## 6. Q5: QA structure and re-run reporting

- Ids: `QA_CHECK_IDS` array in `qa/qa-report.ts:15-37` (21 ids; type `QaCheckId`); `QaCheck {id,status,observed,expectation}`;
  `fail` makes `just qa` exit 3 (`hasFailingCheck`, `evaluate-qa-checks.ts:555-558`).
- `evaluateQaChecks(report, thresholds)` (`:~511-553`) is a pure `Record<QaCheckId, () => QaCheck>` map in `QA_CHECK_IDS` order;
  adding an id requires an entry in both. Doc comment says "19 checks plus two of M2-11" (count text).
- Data comes from `collect-qa-report.ts:41-66`: sections read inside one `repeatable read, read only` transaction, then
  `evaluateQaChecks`. A section = `qa/sections/<name>.ts` with raw SQL via `selectRows(executor, sql\`...\`, zodRowSchema)`
  (`sections/sql-rows.ts`), pure summariser, and a typed field in `QaReport` (`qa-report.ts:~325-345`) and `render-qa-report.ts`.
  Closest model: `sections/presiding-officer.ts` (SQL over live positions under live OS votes with `left join legislators`;
  pure `summarize*` unit-tested). Live-position convention: `v.removed_at is null and p.removed_at is null and v.source='openstates'`.
- Thresholds in `qa/qa-thresholds.ts`. Tests: `evaluate-qa-checks.test.ts`, `qa-checks.boundaries.acceptance.test.ts`
  (lists ids at `:196,269`), `sections/pure-sections.test.ts`, `qa-sections.acceptance.integration.test.ts`,
  `testing/qa-report-builders.ts` (default report builder, has `presidingOfficer`), `render-qa-report.test.ts`.
- Existing sibling checks: `indiana-voters-resolved` (rate of null `legislator_id`), `indiana-voter-name-concentration`,
  `presiding-officer` (warn), `indiana-votes-moved` (warn, from `ingest_runs.counts.votesMoved`, `sections/ingest-runs.ts`).
- Reporting counts: run counts include `positionsReresolved`, `positionsUnresolved` (`command/indiana-report.ts:77`;
  `bills-step.ts:764-770`) and `votesChanged` (`load/load-bill-bundle.ts:323-356`). `votesMoved` means a vote that moved between
  bills (`bills-step.ts:354`), unrelated to this card. There is no counter for "attribution changed"; it appears only as
  positions inserted/removed/updated in the run's counts (2026-12-11 run: `removed: 318`, `updated: 30`).
  `positionsReresolved` would stay 0 for this fix unless a new counter is added (counts are zod-parsed leniently:
  `ingest-runs.ts:~66`).

## 7. Q6: existing tests and fixtures

- Resolver unit: `resolve/resolve-vote-positions.test.ts` (names-only House roll call 344; `:307` "never re-resolves a position that
  carries a person id: an unknown id stays unresolved"; `:325` previous; `:398` sponsor chamber rule), `.acceptance.test.ts`,
  `resolve/voter-directory.test.ts:44` (table incl. `['Johnson, B','house','Blake Johnson','alias']`), `voter-directory.acceptance.test.ts`.
- Mapper: `map/map-vote.test.ts`, `map-vote.acceptance.test.ts` (synthetic `vote()` builder using a hand-built directory).
- Re-resolution: `load/reresolve-unresolved.integration.test.ts` (needs `TEST_DATABASE_URL`; builds directories inline with
  `chambers`/`terms`), `load/read-voter-directory.integration.test.ts`, `command/bulk-archive-source.acceptance.integration.test.ts`,
  `bulk/bulk-end-to-end.acceptance.integration.test.ts`, `load/load-bill-bundle*.integration.test.ts`.
- Recorded-data sources a fix test can trim from: people fixtures `client/fixtures/v3-openstates-org-people.{21c975b91234,629d35fd916e}.json`
  contain both Johnsons; bills fixtures above hold a Senate vote with Tyler's id. **No recorded fixture carries the current
  (Blake-on-Senate) payload**: the only existing evidence is dev `votes.raw` (2026-12-11). A trimmed real position object to
  add (from dev, not fabricated) is the block in section 2; a full vote needs a trimmed real Senate vote from that raw
  (e.g. `in:2026:senate:rc:2`), recorded without a new Open States call. Alternative: a new recording would cost requests.
- No test currently asserts a person id outside the vote's chamber; no QA test for such a check.

## 8. Gaps and risks

- Upstream instability: the same bare "Johnson" flipped between recordings and chambers; a re-ingest after Open States
  corrects (or re-breaks) it. A check keyed to term seats will report whichever state dev holds.
- "No live term in chamber" vs "no terms at all" (Zay, hydrated former members): needs an explicit policy.
- Term data: Blake and Tyler terms both start 2025-11-18 in dev (reconciled from `current_role`); the term test depends on
  term correctness. A legislator who moved chambers keeps both terms; date-aware check handles it, `isEligibleInChamber` does not.
- Person-id conflicts (`personIdConflicts`, `voter-directory.ts:138-178`) are a separate fail-closed path; run counts show 0.
- Production stand-in not inspected (out of scope for this run); counts there may differ.
- Removed Tyler rows persist as `removed_at`; "previous" resolutions read only live positions, so they will not restore him.
- Bill-level skip (`source_updated_at` unchanged) means unchanged bills are not re-mapped without `--full`/`--bill`.
- Federal positions were not examined (card is Indiana only).

## 9. Open questions for the designer

1. Where does the chamber test live: inside `resolveVotePositions` (needs `votedOn` seat test, already an input) or as a
   post-pass in the loader? Use `heldSeatOn` (date-aware) or `isEligibleInChamber` (any term)?
2. Legislator with no terms (Zay): trust the upstream id, or treat as unknown?
3. If the name re-resolution is ambiguous or unmatched, leave `legislator_id` null with the printed name (acceptance criterion 1)?
   Which `voter_key`: the upstream id (keeps one row per voter) or `name:<key>`?
4. Where to record the override given no `vote_positions.raw` (new column + migration, a `note`, or log/run counts only)?
5. New run counter (e.g. attribution corrected) so a re-run reports corrections; `positionsReresolved` does not cover it.
6. QA check severity/shape for `indiana-voter-chamber-mismatch` (fail on any, per card) and whether it reads terms by vote date;
   how to treat removed-term or no-term legislators.
7. How to reach stored votes on a re-run (`--full`, one-off command, or a re-resolve pass over all positions).
8. Fixture source: trim a real Senate vote from dev `votes.raw`, or re-record (Open States quota).
