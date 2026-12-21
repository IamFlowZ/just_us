# M2-17 research: real Indiana term history, open-first-term seating, grouped correction lines

Researched 2026-12-21 by the researcher stage. Tags: **[live-db]** read-only SELECT on dev `justus` today; **[fixture]** a recorded fixture under `packages/ingest/src/**/fixtures/`; **[code]** file:line read in the main checkout; **[github]** public GitHub (`openstates/people`, fetched today via the GitHub API and raw files); **[docs]** documentation page; **[prior]** existing `docs/research/open-states-indiana.md`. No request was made to `v3.openstates.org` or any bulk-download URL.

## 1. Summary

- The v3 `/people` payload has **no dates**: `current_role` is `{title, org_classification, district, division_id}` only; there is no `roles[]` and no `start_date`/`end_date` anywhere on the person [fixture, 153 people over 4 pages, recorded 2026-09-27; also `dtos.ts`].
- The per-session bulk CSV zip has **no people file**: it holds bills, votes, `vote_people`, `organizations` (id, name, classification, …), no memberships [fixture zip listing]. The public legislator CSV `people/current/in.csv` has `current_party, current_district, current_chamber` and no dates [prior; not re-fetched because it is a bulk download URL].
- The only published role history is the `openstates/people` YAML repo: `data/in/legislature/*.yml` (150 files, current) and `data/in/retired/*.yml` (225 files). Each has `roles:` entries with `start_date`, optional `end_date`, `type` (`upper`/`lower`), `district` [github].
- For the 150 current Indiana legislators the YAML has exactly one role with no `end_date` per person, with a `start_date` for all 150 [github, analysed locally]. It matches the dev DB person-for-person by `ocd-person` id (150 of 150 found).
- Dev DB today: 113 open terms start `2025-11-18` (derived `initial-lower-bound`), 37 open terms start `2026-11-04` (derived `general-election`). All 37 `2026-11-04` starts equal the YAML date; all 113 `2025-11-18` starts are **earlier** in the YAML (range 1982-01-05 to 2025-10-22) [live-db + github].
- `terms` has **no column** marking derived versus published dates. Only `source_ref` (`openstates:current_role` for every Indiana term) and the in-memory `TermDateBasis` exist; the basis is discarded after counting [live-db, code].
- Nothing marks a position as seated only through the open-first-term allowance: the allowance is a boolean inside `heldSeatOnWithOpenFirstTerm`; the resolver returns `method: 'person-id'` identically for strict and allowance-seated positions, and no column stores it [code].
- Dev DB today: **0** positions depend on the allowance. The only positions failing a strict `start_on <= voted_on` test are 6 for `andy-zay` (no terms at all, the existing `no-terms` warn) [live-db].
- M2-14 correction warn lines are emitted once per position in `bills-step.ts:255-268`, one line each with `voteKey, chamber, votedOn, voterName, fromLegislator, toLegislator` [code].
- A QA section is: a reader in `qa/sections/*.ts`, a type in `qa/qa-report.ts`, a call in `collect-qa-report.ts`, a check in `evaluate-qa-checks.ts`, a renderer in `render-qa-report.ts`, test builders in `qa/testing/`. `voter-chamber-mismatch.ts` is the template [code].
- The YAML does not carry full history for movers: Michelle Davis (House then Senate in our DB) has only `upper` from `2026-11-04` in YAML; her House role is gone [github + live-db].

## 2. Findings per question

### Q1. What role history does Open States publish for Indiana people?

**/people v3 payload** (verified from fixture, recorded 2026-09-27; `packages/ingest/src/indiana/client/fixtures/v3-openstates-org-people.629d35fd916e.json` and siblings `…25cad69a7a76`, `…21c975b91234`, `…69d8bc461875`; hydrated former member `…757ae35f1ab0`). Union of person keys across all 153 people: `birth_date, created_at, current_role, death_date, email, family_name, gender, given_name, id, image, jurisdiction, links, name, openstates_url, other_identifiers, other_names, party, updated_at`. Union of `current_role` keys: `district, division_id, org_classification, title`. Pagination `{"per_page":50,"page":N,"max_page":4,"total_items":153}`. The request URL used `include=other_names&include=other_identifiers&include=links`; `include=sources` and `offices` exist [prior] but the recorded payloads contain none of `roles`, `start_date`, `end_date`. Former member Zay (fetched by id): no `current_role` key at all [fixture `…757ae35f1ab0`]. Docs: "possibly has a number of roles, at most one of which is considered 'current'" is the only role statement on https://docs.openstates.org/api-v3/ [docs]; the field schema lives in the interactive v3 docs, not fetched (hard rule).

Trimmed sample (fixture):
```json
{"id":"ocd-person/7e493895-2f49-4a56-a4a3-f888373769b5","name":"Maureen Bauer","party":"Democratic",
 "current_role":{"title":"Representative","org_classification":"lower","district":"6","division_id":"ocd-division/country:us/state:in/sldl:6"},
 "created_at":"2020-11-19T06:06:46.277169+00:00","updated_at":"2026-02-13T12:42:18.334102+00:00", "...":"..."}
```
`created_at` is the Open States row creation, not a term start (Bauer: 2020-11-19).

**Bulk session CSV** [fixture `packages/ingest/src/indiana/bulk/fixtures/in-2026-csv-trimmed.zip`]: files `README, IN_2026_bills, _bill_abstracts, _bill_identifiers, _bill_actions, _bill_sources, _bill_sponsorships, _bill_documents, _bill_versions, _bill_document_links, _bill_version_links, _votes, _vote_people, _vote_counts, _vote_sources, _organizations`. `organizations` header: `created_at,updated_at,extras,id,name,parent_id,jurisdiction_id,classification,sources,links,other_names`. `vote_people` header: `id,vote_event_id,option,voter_name,voter_id,note`. No person or membership file. (This is a trimmed fixture; the untrimmed README/format 2.1 listing in [prior] also shows no people file.)

**Legislator CSV** [prior, `data.openstates.org/people/current/in.csv`, verified live in M1-06 research]: columns `id,name,current_party,current_district,current_chamber,given_name,family_name,gender,email,biography,birth_date,death_date,image,links,sources,capitol_address,…,wikidata`. No start/end dates.

**`openstates/people` YAML** [github, fetched 2026-12-21; default branch head touching `data/in/legislature` is `d69af5a3`, 2026-12-18, "IN: move re-elected Jeff Ellington (House->Senate) back to legislature/"]:
- `data/in/legislature/` 150 files; `data/in/retired/` 225 files; also `committees`, `executive`, `municipalities`.
- Role keys across the 172 roles in `legislature/`: `type 172, jurisdiction 172, district 172, start_date 171, end_date 22`. Roles per person: 1 role 137 people, 2 roles 7, 3 roles 3, 4 roles 3.
- Open roles (no `end_date`): exactly one per person, 150 total, all with `start_date`. Their start dates include election-adjacent days (2022-11-09: 15 people; 2024-11-06: 8; 2026-11-04: 37; 2020-11-04: 12; 2018-11-07: 10; 2016-11-09: 10) and also mid-term appointments (e.g. 2025-10-22, 2025-01-16, 2024-09-10). Earliest 1982-01-05.
- One role in `legislature/` has no `start_date`: Jeff Ellington's closed House role (`end_date: 2022-11-09`, `district: '62'`).
- Closed roles keep an `end_date` (22 of them), e.g. Ellington.

Specific Indiana files cited:
- `data/in/legislature/Mark-Genda-38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd.yml`: `roles: - start_date: 2022-11-09, type: lower, district: '41'`.
- `data/in/legislature/Michelle-Davis-7580d002-efd7-461a-80ee-06c82ab0db71.yml`: only `roles: - start_date: 2026-11-04, type: upper, district: '41'`.
- `data/in/legislature/Jeff-Ellington-613fe860-b0c3-4d2e-8af8-47a76ed5ebe9.yml`: `- start_date: 2026-11-04 type: upper district: '39'` then `- end_date: 2022-11-09 type: lower district: '62'`.
- `data/in/retired/Andy-Zay-85c3a6e4-8292-4e3f-a8f4-475aede6b9d6.yml`: `start_date: 2016-12-20, type: upper, district: '17', end_date: 2026-01-28`. (Zay's `ocd-person` id equals the hydrated fixture id.)

Trimmed sample (raw file, Genda):
```yaml
roles:
- start_date: 2022-11-09
  type: lower
  jurisdiction: ocd-jurisdiction/country:us/state:in/government
  district: '41'
```
Note the YAML dates follow the "day after election" convention (2022-11-09 after 2022-11-08) and agree with the 2026-11-04 derived dates; it is hand-curated, updated after elections (weeks later per [prior]/`TURNOVER_GRACE_DAYS` comment).

How the API turns YAML into data: the Open States importer creates memberships from `roles` and computes `current_role` from the open one [prior, source-code reading]. The public API exposes only the computed `current_role`. Whether a v3 `include=` value exposes memberships was not found in docs reachable without the API.

### Q2. How terms are derived today; what the dev DB holds

[code]
- `packages/ingest/src/indiana/map/term-dates.ts`: `TERM_DATE_BASES = ['general-election','initial-lower-bound','run-date']` (line 11); `deriveTermStart` (first sync: `max(latestStartedSessionStartOn, G+1)` capped at run date, basis `initial-lower-bound`; election-attributable: `G+1`, `general-election`; else run date, `run-date`); `deriveTermEnd` (election day G, or run date minus 1). `TURNOVER_GRACE_DAYS = 60`.
- `packages/ingest/src/indiana/map/term-reconciliation.ts`: `planTermReconciliation` (closes other-district open terms with `deriveTermEnd`; opens a term when none is open in the observed district with `deriveTermStart`; party update otherwise). An open term already in the right district is never re-dated.
- `packages/ingest/src/indiana/load/load-people.ts`: `OPENSTATES_TERM_SOURCE_REF = 'openstates:current_role'` (line 33); upsert of opened terms on `(legislator_id, district_id, start_on)` with `managedColumns: ['chamber','party','endOn','sourceRef']` (about line 215-230). `start_on` is not a managed column, so it is the conflict key.
- `packages/ingest/src/indiana/command/people-step.ts`: `readObservationWindow` (P from last successful `indiana:people` run, R from the clock, S′ = `max(legislative_sessions.start_on)` for state sessions started by R); `fetchCurrentRoster` uses `listPeople({kind:'current'})`; one roster only, no per-person fetch for current members.
- `packages/ingest/src/indiana/client/dtos.ts:~100`: `openStatesPersonSchema` has no `roles` field (loose object).

[live-db] (dev `justus`, SELECT only, 2026-12-21), Indiana (`legislators.source='openstates'`), live terms:

| chamber | start_on | end_on | source_ref | count |
|---|---|---|---|---|
| house | 2025-11-18 | 2026-11-03 | openstates:current_role | 24 |
| house | 2025-11-18 | open | openstates:current_role | 76 |
| senate | 2025-11-18 | open | openstates:current_role | 37 |
| senate | 2025-11-18 | 2026-11-03 | openstates:current_role | 13 |
| house | 2026-11-04 | open | openstates:current_role | 24 |
| senate | 2026-11-04 | open | openstates:current_role | 13 |

- 187 Indiana legislators (150 active), 186 with live terms (Zay has none); 150 open terms, one per active legislator, 0 active without an open term. All terms have `source_ref = 'openstates:current_role'`, so no term is a published date today.
- Open active terms: 113 start 2025-11-18, 37 start 2026-11-04. Distinct start dates in the whole table: 2025-11-18 (150), 2026-11-04 (37). The 2025-11-18 value equals the seeded 2026 session `start_on` (`packages/db/src/seed/legislative-sessions.ts:35`), i.e. the `initial-lower-bound`.
- The 37 closed terms end 2026-11-03 (election day, `general-election`). One mover: `michelle-davis` house 2025-11-18 to 2026-11-03, senate 2026-11-04 to open.
- Comparison with YAML open-role dates (joined on `legislators.source_id` = `ocd-person` id, 150 of 150 matched): 37 equal (all `2026-11-04`), 113 YAML dates earlier than 2025-11-18, by year of YAML start (top): 2022 x17, 2020 x14, 2018 x12, 2024 x11, 2016 x11, 2012 x8, 2008 x7, 2010 x6; min 1982-01-05, max 2025-10-22. So the derived 2025-11-18 is wrong (late) for all 113, true-or-conventional for the 37.

Consequences visible in data (flag only): terms for 2025-11-18 members with a real 2022 start do not cover votes dated before 2025-11-18 (there are none in dev: votes span 2025-11-18 to 2026-02-27, 689 live Open States votes, 53,732 live positions with a legislator).

### Q3. The M2-14 open-first-term allowance

[code]
- Seat test: `packages/ingest/src/indiana/resolve/voter-directory.ts:219` `heldSeatOnWithOpenFirstTerm(entry, chamber, date)`: `earliestStartOn` = minimum `startOn` over `entry.terms`; true when some term has `chamber` matches, `(term.startOn === earliestStartOn || term.startOn <= date)` and `(endOn null or date <= endOn)`. Strict version `heldSeatOn` is directly above it (used by presiding-officer elimination only).
- Use: `packages/ingest/src/indiana/resolve/resolve-vote-positions.ts:141` (rule a, the id's legislator) and `:150` (rule c, the name-resolved target); also called via `isPersonIdRejectedInChamber` (about line 190). Rule b (name agrees with upstream) and rule d (`entry.terms.length === 0`) are separate paths.
- What it records: nothing. A position seated through the allowance returns `{kind:'resolved', method:'person-id'}` (rule a) or `method:'chamber-name'` (rule c), indistinguishable from a strictly seated one. `POSITION_RESOLUTION_METHODS` (lines 33-41) has no allowance value. `vote_positions` rows store no resolution method or basis (see `packages/db/src/schema/legislation.ts` for the table; not read in full here).
- Reconstructing it after the fact is possible only by comparing each live position's vote date to the stored terms: positions whose legislator has no live term in the vote's chamber with `start_on <= voted_on`, but one that passes the earliest-term rule. The existing QA SQL in `packages/ingest/src/qa/sections/voter-chamber-mismatch.ts:~85-105` already contains the allowance clause (`t.start_on = (select min(e.start_on) …)`); its `not exists` shows how to express both tests.
- [live-db] Dev today: running the strict test alone (no allowance) leaves exactly one group, `andy-zay` "Zay" senate, 6 positions on 6 votes (2025-11-18 to 2026-01-08), because Zay has no terms (the `no-terms` warn path, rule d), not the allowance. So allowance-only positions = 0 in dev now.
- Failure modes the allowance introduces [design doc §3.2a]: for a post-election fresh sync all terms start 2026-11-04 so every earlier-dated position is seated only through the allowance (the 50 Senate positions of `in:2026:senate:rc:2` in tester defect D1); and rule (c) can credit a mover's pre-move vote to a freshman namesake.

### Q4. M2-14 per-correction warn lines

[code]
- Emitted in `packages/ingest/src/indiana/command/bills-step.ts`, function `noteChamberCorrections` (lines ~244-268), called after a successful load or after mapping in a dry run. One `logger.warn` per correction.
- Shape: pino object `{ voteKey, chamber, votedOn, voterName, fromLegislator, toLegislator }` with message `VOTER_CHAMBER_CORRECTED_LOG_MESSAGE` = `'Indiana voter re-attributed: the upstream person was not seated in the vote chamber that day'` (`packages/ingest/src/indiana/constants.ts:131`). `fromLegislator` is the slug (else display name) of the upstream id's legislator; `toLegislator` is the slug/name or `null` (left unresolved).
- Source type: `VoterChamberCorrection` built by `chamberCorrectionOf` (`packages/ingest/src/indiana/map/map-vote.ts:239`), collected per vote in `mapVoteRecord` (~line 364-388) and merged per bill into `BillBundle.chamberCorrections` (`map-bill.ts:350-385`, field at `:111`).
- Counters already in the run report: `positionsChamberCorrected` (to non-null) and `positionsChamberUnattributed` (to null) (`indiana-report.ts:102-107`, tallied at `bills-step.ts:~248-253`).
- Grouping key from the card, (printed name, from slug, to slug): all three are on each line (`voterName`, `fromLegislator`, `toLegislator`). `voteKey`, `chamber`, `votedOn` vary within a group. The corrections are known per bill, whereas a run covers many bills: a group spanning bills needs run-level accumulation (the `BillsTally` in `bills-step.ts` is the existing run-level accumulator) or a flush at step end. Tests that assert the current per-line shape: `packages/ingest/src/indiana/command/chamber-correction.integration.test.ts` and `chamber-correction.adversarial.integration.test.ts`.

### Q5. How `just qa` sections are structured

[code, all under `packages/ingest/src/qa/`]
- Reader per section: `sections/<name>.ts` exports a pure `summarize…(rows)` plus an async `read…(executor)` that runs one SQL through `selectRows(executor, sql, zodRowSchema)` (`sections/sql-rows.ts`, `countSchema`). Template: `sections/voter-chamber-mismatch.ts` (row zod schema, `VoterChamberMismatchRow`, `summarizeVoterChamberMismatches` sorting by kind/session/chamber/name/slug with code-unit compare, `readVoterChamberMismatches`).
- Types: `qa-report.ts` holds `QaVoterChamberMismatch` and the kind list (`QA_VOTER_CHAMBER_MISMATCH_KINDS = ['not-seated','no-terms']`, ~line 245-265), the id list `QA_CHECK_IDS` (line 22, includes `'indiana-voter-chamber-mismatch'`), and `QaReportSections` (field `voterChamberMismatches` at ~415). `QA_REPORT_SCHEMA_VERSION = 1` is "bumped when the JSON shape changes incompatibly".
- Collection: `collect-qa-report.ts:~44-80` reads every section inside one `repeatable read`, `read only` transaction and returns the sections object.
- Check: `evaluate-qa-checks.ts`: `indianaVoterChamberMismatch` (~line 367) returns `check(id, status, detail, rule)`; registered in the record of check functions (~line 625) typed `Readonly<Record<QaCheckId, () => QaCheck>>`, so a new id in `QA_CHECK_IDS` forces a function. Existing statuses: `pass | warn | fail`; `warn` "must be explained".
- Render: `render-qa-report.ts:~371` `voterChamberSection(report)` returns indented text lines.
- Tests that touch a section (each is a place a new section would need an analogue): `sections/pure-sections.test.ts:442` (pure summarizer), `evaluate-qa-checks.test.ts:~349` (check status), `render-qa-report.test.ts:~108,~268` (render + check), `qa-sections.acceptance.integration.test.ts:~761` (real DB rows to report), plus `qa/testing/qa-report-builders.ts:175` (`healthySections()` defaults `voterChamberMismatches: []`, which every new `QaReportSections` field must extend). Unit tests are `*.test.ts` (no I/O); `*.integration.test.ts` need `TEST_DATABASE_URL` (CLAUDE.md).

### Q6. Schema implications

[docs/design/schema.md lines 124-143, live-db `\d terms`]
- Columns: `id, legislator_id, district_id, chamber, party, start_on date not null, end_on date, source_ref text, created_at, updated_at, removed_at`. Unique `(legislator_id, district_id, start_on)`; index `terms_current_idx (district_id) where end_on is null`. `start_on` "first day in office (inclusive)"; `end_on` "LAST day in office (inclusive)".
- `source_ref` comment: `'congress:119' | 'openstates:current_role' | 'congress_legislators'`. There is no basis/flag column. A published-versus-derived mark would need a new column or a new `source_ref` value (for example a distinct string) [flag only]; `source_ref` is a `managedColumns` entry of the Indiana term upsert, so it is rewritten on every conflict.
- Rule 3 (schema.md A17): a writer reconciles terms **within its own `source_ref`** via `markRowsRemoved` scoped by `legislatorId` and `sourceRef`, then upserts kept terms on `(legislator_id, district_id, start_on)`. Because `start_on` is part of the unique key, replacing a derived `2025-11-18` with a published `2022-11-09` for the same seat is a different key: the old row is not updated, it would need removal (or an update) and a new row. Changing `source_ref` would also take the row out of the scope of the previous writer's removal. [flag]
- Removal rule (CLAUDE.md "Deletion"): vanished rows get `removed_at`, never hard-deleted; readers use `notRemoved(terms)`. Readers of terms in the repo include `read-voter-directory.ts:~38-47` (selects `terms.chamber/startOn/endOn` with `notRemoved`) and the QA SQL.
- Federal terms use the same table with `source_ref like 'congress:%'` (`federal/store/member-loader.ts`), and its loader has its own close-on-successor logic (`dayBefore`); unaffected by Indiana-only changes.

## 3. Gaps and risks

1. **Source of dates is not the API the pipeline uses.** The `/people` v3 JSON and bulk session zips carry no role dates. The only published dates are in GitHub YAML (`openstates/people`), a different host and format, hand-curated, with no stated update cadence. Whether the v3 server exposes memberships under another `include=`/endpoint was not determinable without calling the API.
2. **Mover history is partly lost upstream.** Michelle Davis's earlier House role is absent from her YAML (only `upper` from 2026-11-04); our DB's House term 2025-11-18 to 2026-11-03 is derived. Ellington has a closed House role with an `end_date` but no `start_date`. A published `end_date` and the derived `deriveTermEnd` could disagree.
3. **YAML dates vs derived end dates.** E.g. Zay's retired role ends 2026-01-28; the DB has no term for him (hydrated, Open States returned no `current_role`), so rule (d) applies. Retired files have role dates that could backfill former members but require per-person file lookups.
4. **Date semantics.** YAML start dates are mostly the day after an election, but some are mid-term appointment dates; a few are earlier than the legislator's Indiana service (1982-01-05) and may be partial. The repo head moved on 2026-12-18 (Ellington), so the data can change between ingest and design.
5. **Keys.** `terms` is unique on `(legislator_id, district_id, start_on)`; correcting a start date changes the key (see Q6). Anything keyed on term start (e.g. `heldSeatOnWithOpenFirstTerm`'s `earliestStartOn` equality) reads the same stored rows.
6. **Dev DB is not production.** Production (`justus_production`) was not queried (rule). Dev holds the same shape per M2-14 design note ("dev and the production stand-in have no movers and terms from 2025-11-18"), but dev now has a mover (Davis) because of the 2026-11-04 sync.
7. **No stored resolution method.** Anything that must list "positions seated only through the allowance" must recompute it from `terms` and `votes.voted_on`, or from new stored data; the current QA SQL mirrors the resolver's rule by hand ("the two agree" is a manual invariant, `voter-chamber-mismatch.ts` header).
8. **Log grouping scope.** `noteChamberCorrections` runs per bill; grouping across a run needs a run-level accumulator; dry-run and failed-bill semantics ("a bill that fails contributes nothing") would need preserving.
9. **Rate/coverage.** Fetching ~150 YAML files costs 0 Open States requests (GitHub raw; anonymous GitHub API is limited to 60 req/hr per IP, raw file fetch is not API-limited). Not tested beyond one session of 150+225 listings.

## 4. Open questions for the designer (not decided here)

- Source of published dates: the people-repo YAML on GitHub only (no v3 equivalent found); is pulling a second host acceptable, and how is the fetch pinned (commit sha) for reproducible ingest?
- How should "published" versus "derived" be recorded: new `terms` column, or a distinct `source_ref`, given `source_ref` is rewritten by the people upsert and part of removal scoping?
- Re-keying: replacing `start_on` changes the unique key; update in place, or mark the derived row removed and insert the published row?
- Does the QA warning look at stored data (recompute from `terms` and `voted_on`, as the existing SQL does) or at a new stored per-position marker?
- Movers and ended roles: take `end_date` from YAML where present, or keep derived ends?
- Group key for correction log lines: confirm (voterName, fromLegislator, toLegislator) and where the count and the example `voteKey`s/dates are kept.
- Zay and other retired members: backfill terms for hydrated former members from `data/in/retired/` or leave as `no-terms`?
