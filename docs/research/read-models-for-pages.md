# Research: read models for pages (M2-05)

Date: 2026-12-11. Card: `kanban/cards/M2-05-read-models-for-pages.md`. Method: schema source read; the DEV database
`justus` queried read-only (owner role for counts, `justus_web` for EXPLAIN); `just web-build` timed; Astro 7.4.14
types and source in `node_modules` read. `justus_production` was never connected to. No Open States or Congress.gov
requests. No addresses appear here. "live" below means the dev database on 2026-12-11.

## 1. Summary

- Dev counts: legislators 162 (11 federal, 151 state; 161 active), bills 3,928 (2,993 federal 119th, 935 Indiana 2026), votes 2,280, vote_positions 61,963, sponsorships 8,339, bill_actions 26,434, bill_versions 5,928, summaries 2,257, terms 161, districts 160, legislative_sessions 22 (only `119` and `2026` hold data).
- Static page set: 162 + 3,928 + 2,280 = 6,370 detail pages. Today's build renders 2 pages in 4.7 s wall (3.0 s of it astro startup/bundling); `build.concurrency` is the default 1, so pages render one at a time.
- `removed_at` exists only on terms, bill_actions, bill_versions, sponsorships, votes, vote_positions (live: 0, 0, 0, 1, 0, 317 removed rows). `legislators`, `bills`, `legislator_identifiers`, `districts`, `summaries`, `legislative_sessions` have none.
- Federal vote positions exist only for Indiana's delegation: every House roll call has 9 positions and every Senate roll call 2, while `yes_count`/`no_count`/... are chamber-wide totals (totals never equal the position count for 1,591 of 1,591 federal votes). Indiana votes carry all 49-100 positions and totals match.
- `vote_positions.party` is null for every Indiana position (53,732 rows); party must come from `terms.party` / `legislators.party`.
- `votes` has no `slug` column. Vote ids are `(source, source_id)` with values like `119-1-334`, `119-2-00253`, `in:2026:house:rc:323` (colons).
- Official summary: `is_current` is per bill version, so 74 federal bills have 2 to 4 current CRS rows (one per version); Indiana has at most 1. `summaries` has no `removed_at`: removal comes from the parent `bill_versions.removed_at`.
- All 3,928 bills have `status`, `significance`, and Indiana `policy_area` null; `introduced_on` and `latest_action_on` are always set. 441 bills have no live sponsorship (416 federal, 25 Indiana).
- Every planned query has an index available. At current size the planner picks Seq Scan for tiny tables (legislators, terms, districts, votes 2,280); with `enable_seqscan=off` each uses an index. `votes.session_id` has no index.
- Largest single summary body is 168,310 chars (5 summaries exceed 60,000 chars); the page-type budget is 60 KiB gzip of the document.

## 2. Schema facts (from `packages/db/src/schema/*`, matched to `pg_indexes` live)

`notRemoved(table)` = `isNull(table.removedAt)`, `packages/db/src/removable-table.ts:43`. Its doc (lines 28-42) requires the
filter on every removable table on the join path, so a row under a removed parent is hidden too. Enums
(`packages/db/src/schema/enums.ts`): government_level `federal|state` (:9); chamber `house|senate` (:13); source_system
`congress_gov|house_clerk|senate_gov|openstates|congress_legislators|census_geocoder|manual` (:17); vote_option
`yes|no|present|not_voting|excused|other` (:29); summary_generator `llm|crs|lsa|human` (:33); review_status
`unreviewed|auto_approved|pending_review|approved|rejected` (:37). Party, sponsorship role, action classification are `text`.

| Table (file:line) | Columns the pages need (nullable marked `?`) | Indexes (name: columns, predicate) | removed_at |
|---|---|---|---|
| legislators (people.ts:32) | id, level, source, source_id, slug (unique), display_name, given_name?, family_name?, party?, image_url?, website_url?, email?, is_active, source_url?, source_updated_at?, raw? | legislators_pkey; legislators_slug_unique (slug); legislators_source_source_id_unique (source, source_id) | none |
| legislator_identifiers (people.ts:97) | legislator_id, scheme, value | legislator_identifiers_legislator_id_scheme_pk (legislator_id, scheme); legislator_identifiers_scheme_value_unique (scheme, value) | none (never removed) |
| terms (people.ts:162) | id, legislator_id, district_id, chamber, party?, start_on, end_on? (null = current), source_ref? | terms_pkey; terms_legislator_id_district_id_start_on_unique (legislator_id, district_id, start_on); terms_current_idx (district_id) WHERE end_on IS NULL | yes (rule 6) |
| districts (people.ts:119) | id, level, chamber, state, number?, code, census_geoid?, name, cycle (default '2022') | districts_pkey; districts_code_cycle_unique (code, cycle); districts_seat_unique (level, chamber, state, number, cycle) NULLS NOT DISTINCT | none |
| legislative_sessions (legislation.ts:29) | id, level, identifier, name, classification, start_on?, end_on?, is_active | pkey; legislative_sessions_level_identifier_unique (level, identifier) | none |
| bills (legislation.ts:62) | id, level, source, source_id, session_id, chamber, bill_type, number, identifier, slug (unique), title, official_title?, policy_area?, subjects text[], introduced_on?, latest_action_on?, latest_action_text?, status?, significance?, detail_fetched_at?, source_url?, raw? | bills_pkey; bills_slug_unique (slug); bills_source_source_id_unique (source, source_id); bills_session_idx (session_id, latest_action_on DESC); bills_source_updated_idx (source_updated_at) | none |
| bill_actions (legislation.ts:116) | id, bill_id, sequence, acted_on, acted_at?, chamber?, description, classification text[], source_key | pkey; bill_actions_bill_id_source_key_unique (bill_id, source_key); bill_actions_date_idx (acted_on) | yes |
| bill_versions (legislation.ts:151) | id, bill_id, sequence, source_key, name, published_on?, links jsonb `[{media_type,url}]`, text_url?, text_content?, text_sha256? | pkey; bill_versions_bill_id_source_key_unique (bill_id, source_key) | yes |
| sponsorships (legislation.ts:189) | id, bill_id, legislator_id? (null = unresolved), sponsor_name, role, is_primary, chamber?, sponsored_on?, withdrawn_on?, is_original_cosponsor?, source_key | pkey; sponsorships_bill_id_source_key_unique (bill_id, source_key); sponsorships_legislator_idx (legislator_id, sponsored_on DESC) | yes |
| votes (votes.ts:33) | id, level, chamber, source, source_id, session_id, bill_id?, roll_call_number?, congress_session?, voted_on, voted_at?, question, motion_kind?, description?, result, passed?, majority_requirement?, yes/no/present/not_voting_count (default 0), document_type?, document_number?, documents jsonb, amendment_number?, source_url?, raw? | pkey; votes_source_source_id_unique (source, source_id); votes_bill_idx (bill_id); votes_date_idx (voted_on DESC). No index on session_id | yes |
| vote_positions (votes.ts:103) | id, vote_id, legislator_id? (live: never null), voter_key, voter_name, option (enum), raw_option, party? | pkey; vote_positions_vote_id_voter_key_unique (vote_id, voter_key); vote_positions_legislator_idx (legislator_id, vote_id) | yes |
| summaries (summaries.ts:25) | id, bill_version_id?, vote_id? (check: exactly one non-null), generator, headline, body_markdown, structured jsonb, schema_version, model?, prompt_version?, input_sha256, review_status, is_current, supersedes_id? | pkey; summaries_cache_idx (bill_version_id, model, prompt_version, input_sha256) WHERE bill_version_id IS NOT NULL; summaries_official_idx (bill_version_id, generator, input_sha256) WHERE model IS NULL AND bill_version_id IS NOT NULL; summaries_current_bv_idx (bill_version_id) WHERE is_current AND bill_version_id IS NOT NULL (unique); summaries_current_vote_idx (vote_id) WHERE is_current AND vote_id IS NOT NULL (unique); summaries_review_queue_idx (review_status, generated_at) WHERE review_status = 'pending_review' | none |

Other schema facts.
- `docs/design/schema.md` lists the same indexes (lines 143, 198-199, 216, 253, 302-303, 317, 352-359); live `pg_indexes` (39 rows for these 12 tables) matches the Drizzle source.
- Rule 6 (`schema.md:6-34`, rule 6 text): readers filter with `notRemoved` for every removable table on the join path. Loader contract: `removed_at` is set when a row vanishes from its set; restored in place on reappearance.
- Table access (`table-access.ts:17-30`): all 12 tables plus `ingest_runs` are `public` (readable by `justus_web_reader`); subscriber tables and `digest_issues`, `sends` are private.
- `schema.md` line "Indiana: at most one current `lsa` row per bill, on its latest live version (M2-11)".
- `db-seed` seeds districts and legislative sessions only (`packages/db/src/seed/`: indiana-districts, legislative-sessions); legislators, bills, votes in integration tests must be inserted by the test.

## 3. Real data shapes (verified live, dev DB, 2026-12-11)

### 3.1 Counts and per-parent distributions

| Measure (live rows, `removed_at is null`) | min | median | max |
|---|---|---|---|
| Sponsorships per federal legislator (11), all roles | 67 | 258 | 931 |
| ...primary only (federal) | 3 | 17 | 107 |
| Sponsorships per Indiana legislator (151), all roles | 0 | 28 | 99 |
| ...primary only (Indiana) | 0 | 7 | 50 |
| Vote positions per federal legislator | 676 | 676 | 915 (House 676, Senate 915) |
| Vote positions per Indiana legislator | 0 | 388 | 689 |
| Federal bills (2,993): actions / versions / sponsorships / roll calls | 2/0/0/0 | 3/1/1/0 | 114/9/9/47 |
| Indiana bills (935): actions / versions / sponsorships / roll calls | 1/1/0/0 | 3/1/2/0 | 64/6/81/23 |
| Positions per vote: congress_gov (676 votes) / senate_gov (915) / openstates (689) | 9 / 2 / 49 | 9 / 2 / 100 | 9 / 2 / 100 |

One Indiana legislator has 0 sponsorships and 0 positions (inactive, no term: slug `andy-zay`; it is the only legislator without a live term).
Largest: 114 actions on one bill; no bill exceeds 200 actions. 751 bills have at least one live roll call (1,815 votes carry a `bill_id`).

Sponsorships by role (all live, resolved to a legislator; unresolved count 0):

| level | role | is_primary | rows |
|---|---|---|---|
| federal | sponsor / cosponsor | true / false | 355 / 3,099 (2 cosponsorships have `withdrawn_on`) |
| state | author | true | 511 house, 680 senate |
| state | sponsor | true | 139 house, 257 senate (1 removed) |
| state | coauthor | false | 1,239 house, 1,482 senate |
| state | cosponsor | false | 285 house, 292 senate |

Federal `sponsorships.chamber` is null; Indiana's is set. 3,487 distinct bills have a resolved live sponsor; 441 have none (they are tracked via votes or the bill list).

### 3.2 Votes

| source | chamber | votes | no `bill_id` | `motion_kind` values | date range |
|---|---|---|---|---|---|
| congress_gov | house | 676 | 7 | null for all 676 | 2025-01-03 to 2026-09-16 |
| senate_gov | senate | 915 | 458 | cloture 294, procedural 229, nomination 223, amendment 104, passage 65 | 2025-01-09 to 2026-09-30 |
| openstates | house / senate | 388 / 301 | 0 | passage 397, amendment 129, concurrence 87, conference_report 54, other 22 | 2025-11-18 to 2026-02-27 |

- "The bill of a vote" is `votes.bill_id` (nullable fk). When null, `question`, `document_type`/`document_number`, and `documents jsonb [{type, number, title}]` describe the subject; the 458 Senate no-bill votes also carry documents. 13 Senate votes have more than one document (max 107, en bloc).
- `passed` is null for 1 vote. `roll_call_number` is never null. `result` is source wording (`Passed`, `pass`, `Cloture on the Motion to Proceed Rejected`).
- Position `option` live counts: yes 44,606, no 12,912, excused 2,150, not_voting 1,950, present 19, other 9. `vote_positions.party`: congress_gov Republican 4,732 / Democratic 1,352; senate_gov Republican 1,830; openstates null 53,732.
- Totals vs positions: for all 1,591 federal votes, `yes_count+no_count+present_count+not_voting_count` differs from the number of live positions (chamber totals vs Indiana-only positions); 0 mismatches among the 689 Indiana votes.
- Trimmed latest rows per source (columns `source, document_type, document_number, question, result, passed, yes/no/not_voting, source_url, roll_call_number, congress_session, source_id`):

```
congress_gov | H.R. | 9340 | On Motion to Suspend the Rules and Pass, as Amended | Passed | t | 417/3/12 | https://clerk.house.gov/evs/2026/roll312.xml | 312 | 2 | 119-2-312
senate_gov   | H.R. | 7008 | On Cloture on the Motion to Proceed | Cloture on the Motion to Proceed Rejected | f | 53/47/0 | https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00253.xml | 253 | 2 | 119-2-00253
openstates   |      |      | SB 204 - Smith H | pass | t | 66/28/6 | https://iga.in.gov/pdf-documents/124/2026/senate/bills/SB0204/rollcalls/SB0204.430_H.pdf | 430 | (null) | in:2026:house:rc:430
```

### 3.3 Bill versions and official links

`bill_versions.links` is `[{url, media_type}]` (`json-types.ts:7`, written key order differs but the keys are `url` and `media_type`); `text_url` is the preferred machine-readable URL. Live: 5,928 versions; federal 4,274 (4,273 with `text_url`; 1 with empty `links`), Indiana 1,654 (all with `text_url`); `text_content` is null on all rows. `published_on` null on all 1,654 Indiana versions and on 78 federal ones.

| level | media_type of link entries | count |
|---|---|---|
| federal | text/html 4,273; application/pdf 4,273; application/xml 4,203; application/uslm+xml 147 | up to 4 links/version |
| state | application/pdf | 1,774 (max 3 links) |

Federal example (`hconres-107-119`, version `ih`, "Introduced in House"):
```json
{"source_key":"ih","name":"Introduced in House","published_on":"2026-05-29",
 "text_url":"https://api.govinfo.gov/packages/BILLS-119hconres107ih/htm",
 "links":[{"url":"https://www.congress.gov/119/bills/hconres107/BILLS-119hconres107ih.htm","media_type":"text/html"},
          {"url":"https://www.congress.gov/119/bills/hconres107/BILLS-119hconres107ih.pdf","media_type":"application/pdf"},
          {"url":"https://www.congress.gov/119/bills/hconres107/BILLS-119hconres107ih.xml","media_type":"application/xml"}]}
```
Indiana example (`hb-1001-2026`, version `HB1001.01.INTR`, name "Introduced House Bill (H)", `published_on` null):
```json
{"text_url":"https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1001/HB1001.01.INTR.pdf",
 "links":[{"url":"https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1001/HB1001.01.INTR.pdf","media_type":"application/pdf"}]}
```
Federal `text_url` points at the GovInfo API (`api.govinfo.gov/packages/...`), not at a human page; the `links` html entry is a congress.gov URL. Bill-level `bills.source_url` is never null: federal `https://www.congress.gov/bill/119th-congress/house-concurrent-resolution/107`; Indiana `https://iga.in.gov/legislative/2026/bills/house/1001`.

### 3.4 Summaries

Live groups (`generator, model is null, is_current, review_status`): crs/true/true/auto_approved 1,383; lsa/true/true/auto_approved 871; crs/true/false/auto_approved 3. No `llm` or `human` rows; no vote summaries (every row has `bill_version_id`, none has `vote_id`). `prompt_version` is null, `schema_version` 1.
- "Current official text" is therefore: `is_current and model is null and generator in ('crs','lsa')` joined to a live (`notRemoved(bill_versions)`) version. That predicate is the partial index `summaries_current_bv_idx` plus a filter on the row.
- Bills with a current official summary on a live version: federal 1,304 (1,383 rows); Indiana 871 (871 rows). 74 federal bills have more than one current row (max 4), one per version, e.g. `hr-6500-119` has current rows on versions 2 (`eas`), 5 (`rh`), 7 (`PLAW-119publ103`). Indiana: 0 bills with more than one.
- `structured` for crs: `{"source":"crs","actionDate":"2025-02-06","actionDesc":"Introduced in House","updateDate":"2026-04-17T13:31:00Z","versionCode":"00"}` (`versionCode` is a CRS code such as `00`, `07`, `55`, not the bill version's `source_key`). For lsa: `{"note":"Digest","source":"openstates"}`. `headline` of crs is the action description ("Introduced in House"); of lsa the digest title ("Memorializing Daniel Combs.").
- `body_markdown` contains no HTML tags in any row; length avg 1,360 (crs) / 690 (lsa), max 168,310 (crs). Rows over 20,000 chars: 6; over 60,000: 5; over 150,000: 1.

### 3.5 Legislators, terms, districts

- Identifiers: federal 11 each of bioguide, govtrack, opensecrets, fec, wikipedia, wikidata; `lis` 2 (senators only); state 151 `openstates` (no `iga` scheme rows). Slugs are `^[a-z0-9-]+$` for all 162 and unique: `andre-carson`, `craig-haggard`.
- Official-page URL: no identifier scheme holds one. `legislators.website_url` is non-null for all 162: federal member sites (`https://carson.house.gov/`); Indiana 139 `iga.in.gov/legislative/<year>/legislators/legislator_<name>_<n>` (102 with year 2026), 9 indianasenaterepublicans.com, 2 indianasenatedemocrats.org, 1 indianahouserepublicans.com. `source_url` is non-null: federal `https://api.congress.gov/v3/member/<bioguide>` (an API URL), Indiana `https://openstates.org/person/<slug>-<id>/`. Indiana `raw->'links'` lists several URLs (iga 2024 and 2026 pages, caucus pages with notes `""` / `"homepage"`). `image_url` null for 28 Indiana legislators; `email` null for all 11 federal, non-null for Indiana (not printed here).
- Terms (`source_ref`): `congress:119` 11 rows (start 2025-01-03), `openstates:current_role` 150 rows (start 2025-11-18 for all, which is the ingest-era date, not a true start), all `end_on` null, all `party` non-null. Examples: Carson `chamber house, Democratic, IN-CD-07`; a senator `chamber senate, Republican, IN-US-SEN`; Indiana House member `house, Republican, IN-HD-57`.
- `legislators.is_active`: 161 true (11 federal + 150 state), 1 false (the legislator without a term). Both Indiana senators share the single district `IN-US-SEN` (`number` null).
- Districts (160, cycle '2022'): federal house 9, federal senate 1, state senate 50, state house 100. Fields: `code` (`IN-CD-07`, `IN-US-SEN`, `IN-SD-07`, `IN-HD-57`), `number`, `census_geoid` (`1807`, `18007`, `18057`; null for the US Senate), `name` (`Indiana's 7th congressional district`, `Indiana House District 57`, `Indiana (statewide, U.S. Senate)`).
- Party spellings live: `Republican`, `Democratic` (federal terms and positions); legislators.party non-null for all 162.

## 4. Query cost (verified live, dev, role `justus_web`, `EXPLAIN (ANALYZE, BUFFERS)`, second run, 2026-12-11)

Subjects: federal member (931 sponsorships), busy Indiana legislator, `hr-1-119` (47 roll calls), `hr-5371-119` (114 actions), `hr-6500-119` (7 versions), vote `in:2026:house:rc:323` (100 positions). SQL written as the natural join forms; exact text is reproduced in the "Query shapes" block after the table.

| Query | Plan (indexes used) | Execution |
|---|---|---|
| L1 legislator by slug | Index Scan legislators_slug_unique | 0.18 ms |
| L2 current term + district by legislator | Seq Scan on terms (161 rows) and districts (160) at default settings; with `enable_seqscan=off`: terms_legislator_id_district_id_start_on_unique + districts_pkey | 0.25 ms (1.5 ms forced index) |
| L3 sponsorships + bill, 931 rows | Bitmap Index Scan sponsorships_legislator_idx, bills_pkey x931 | 11.7 ms |
| L4 recent votes + position + bill, limit 25, Indiana legislator | votes_date_idx walk, vote_positions_legislator_idx probe per vote, bills_pkey | 2.8 ms (505 votes walked) |
| L4, federal member | votes_date_idx walk, vote_positions_legislator_idx, Incremental Sort | 8.0 ms (55 votes walked) |
| L4, legislator with few votes | votes_date_idx walk of all 2,280 votes, one probe each | 11.2 ms |
| B1 bill by slug | Index Scan bills_slug_unique | 0.04 ms |
| B2 actions (114 rows) | Bitmap Index Scan bill_actions_bill_id_source_key_unique | 0.56 ms |
| B3 versions + current official summary (lateral, 7 versions) | bill_versions_bill_id_source_key_unique, summaries_current_bv_idx x7 | 0.38 ms |
| B4 sponsors + legislators | sponsorships_bill_id_source_key_unique, legislators_pkey | 0.10 ms |
| B5 roll calls of bill (47) | votes_bill_idx | 0.20 ms |
| V1 vote by (source, source_id) | votes_source_source_id_unique | 0.04 ms |
| V2 positions + legislator + current term + district (100 rows) | vote_positions_vote_id_voter_key_unique; legislators/terms/districts Seq Scan at default (tiny); forced index: legislators_pkey, terms unique, districts_pkey | 1.0 ms (5.8 ms forced index) |
| V3 vote summary | summaries_current_vote_idx | 0.06 ms |
| E1 enumerate legislators (slug order) | Seq Scan, 162 rows (forced: Index Only Scan legislators_slug_unique) | 0.26 ms |
| E2 enumerate bills (slug) | Index Only Scan bills_slug_unique, 3,928 rows | 3.1 ms |
| E3 enumerate votes (source, source_id), removed_at is null | Seq Scan, 2,280 rows (forced: votes_source_source_id_unique) | 6.3 ms |
| X1 votes of a session | Seq Scan on votes (689 rows); forced plan walks votes_date_idx; no index on session_id | 1.8 ms |

Findings.
- No sequential scan over a large table. Seq Scans occur on 160-2,280 row tables where the planner prefers them; the forced plans show an index exists for each lookup column.
- Not covered by any index: filtering `votes` by `session_id`; `terms` by `legislator_id` alone is served by the prefix of the (legislator_id, district_id, start_on) unique index; `bill_actions`/`bill_versions`/`sponsorships` by `bill_id` are served by the prefix of their (bill_id, source_key) unique index (the sequence order needs a sort, trivial at 114 rows).
- `vote_positions_legislator_idx` is (legislator_id, vote_id) and does not carry `voted_on`, so "recent votes of a legislator" drives from `votes_date_idx` and probes positions; cost grows with the number of votes dated after the legislator's 25th most recent.
- `removed_at` is evaluated as a filter on rows fetched (no index includes it), consistent with `column-helpers.ts:37-41` ("no default and no index").
- DB time for every page (rough sum of the above per page, not including node-pg round trips or rendering): about 1.5 ms per bill, 1.2 ms per vote, 15-25 ms per legislator. Total across 6,370 pages about 12 s of query time (estimate from EXPLAIN, not measured end to end).

Query shapes run (abridged to the join structure; all add `removed_at is null` on each removable table):
```sql
-- L3: select s.role,s.is_primary,s.sponsored_on,b.slug,b.identifier,b.title,b.latest_action_text from sponsorships s join bills b on b.id=s.bill_id where s.legislator_id=$1 and s.removed_at is null order by s.sponsored_on desc nulls first
-- L4: select v.voted_on,v.question,v.result,p.option,b.slug,b.identifier from vote_positions p join votes v on v.id=p.vote_id and v.removed_at is null left join bills b on b.id=v.bill_id where p.legislator_id=$1 and p.removed_at is null order by v.voted_on desc, v.id limit 25
-- B3: from bill_versions v left join lateral (select * from summaries s where s.bill_version_id=v.id and s.is_current and s.model is null and s.generator in ('crs','lsa') limit 1) s on true where v.bill_id=$1 and v.removed_at is null order by v.sequence
-- V2: from vote_positions p left join legislators l on l.id=p.legislator_id left join terms t on t.legislator_id=l.id and t.end_on is null and t.removed_at is null left join districts d on d.id=t.district_id where p.vote_id=$1 and p.removed_at is null
-- E3: select source, source_id from votes where removed_at is null order by source, source_id
```

## 5. How packages/web reads the database today

| File | Facts |
|---|---|
| `packages/web/src/server/build-database.ts` | `getBuildDatabase()` (:51) memoises one `Promise<DatabaseExecutor>` per process (:45-53); `BUILD_DATABASE_MAX_CONNECTIONS = 4` (:13); `BUILD_DATABASE_IDLE_TIMEOUT_MILLIS = 1_000` (:15); `allowExitOnIdle: true`; runs `select 1` then `assertReadOnlyRole`; reads `WEB_DATABASE_URL` through `loadWebEnvironment()`. Header comment: the module is bundled into the prerender chunk, so a close hook would hold another instance. |
| `data-freshness.ts` | Pattern for a read function: `readDataFreshness(executor: DatabaseExecutor)` returns a typed view model (`DataFreshness` union); pure mapper `toDataFreshness` split from the query; `formatDisplayDate(instant: Date)` (:38) formats `'November 15, 2026'` in `America/Indiana/Indianapolis`; `toDateTimeAttribute`. It takes a `Date`, not a `'YYYY-MM-DD'` string. |
| `read-only-role.ts` | `assertReadOnlyRole` fails the build if the role can write anything, is superuser, or can SELECT any private table (subscribers, tokens, digest_issues, sends). A read model needs no new grant for the 12 tables. |
| `page-types.ts` | `PAGE_TYPES` has `home` (`/^index\.html$/`) and `notFound` (`/^404\.html$/`); each: `builtPathPattern`, `javaScriptAllowed`, `documentBudgetKibibytes` 60, `fontBudgetKibibytes` 40. Header comment: "M2-06..09 each add their row (legislator, bill, vote, lookup) as part of their acceptance criteria." |
| `astro.config.ts` | `output: 'static'`, node adapter standalone, `trailingSlash: 'never'`, `build.format: 'directory'` (so `legislators/<slug>/index.html`), `inlineStylesheets: 'never'`, `compressHTML: true`, `session: false`. A Vite plugin adds the `development` condition and `noExternal: [/^@just-us\//]` for the non-client environments (Astro 7 environment `prerender`). No `build.concurrency`, no `experimental` flags. |
| `src/pages/index.astro` | Frontmatter: `const freshness = await readDataFreshness(await getBuildDatabase());`. |
| `src/testing/representative-data.ts` | Exports `NEVER_LOADED`, `LOADED`, `FRESHNESS_STATES` for template tests. |

Dependencies in `packages/web/package.json`: `@just-us/db`, `@just-us/shared`, `astro` 7.4.14, `@astrojs/node` 11.1.15, `drizzle-orm ^0.45.3`, `zod ^4.6.5`. It does not depend on `@just-us/geo` or `@just-us/ingest`.

### getStaticPaths in Astro 7.4.14
- Types (`node_modules/astro/dist/types/public/common.d.ts:9-27`): `GetStaticPathsOptions { paginate, routePattern }`; `GetStaticPathsItem { params: Params; props?: Props; cacheKey?: string | number }`; `GetStaticPaths = (options) => Promise<GetStaticPathsResult> | GetStaticPathsResult`.
- Docs (https://docs.astro.build/en/reference/routing-reference/, fetched 2026-12-11): it "executes in its own isolated scope once, before any page loads"; "you can't reference anything from its parent scope, other than file imports"; `params` values must be strings; `props` "aren't limited to only strings" and are read through `Astro.props`. So the page's frontmatter `getBuildDatabase()` and `getStaticPaths` each call the shared module (imports are allowed); the pool memoisation applies if both resolve the same bundled module instance.
- `cacheKey` and `experimental.incrementalBuild` (`config.d.ts:3436-3477`) exist in 7.4.14 and are off here.
- Route files would map to built paths such as `legislators/[slug].astro` to `legislators/<slug>/index.html`; the dist audit classifies by `builtPathPattern` on that relative path.

### What the existing tests expect of a new page type
- `src/templates-covered.test.ts:30-62`: every `.astro`/`.vue` under `pages`, `layouts`, `components` must be imported by some `*.a11y.test.ts` (resolved path match); a new page without an a11y test fails.
- `src/pages.a11y.test.ts:35-61`: renders each page with `renderAstroComponent(page, {})` (Container API, `src/testing/render-astro.ts:24`) after mocking `@/server/build-database` and `@/server/data-freshness`; asserts no axe findings, `^<html lang="en">`, exactly one `<h1`, no `<script`, and the text `We have not loaded any data yet.` for the never-loaded state. A dynamic route's page must receive its view model through `props` (the test supplies `{}`) or have the read function mocked.
- `scripts/audit-dist.ts:140-160` and `scripts/check-page-weight.ts:155-170` both call `classifyBuiltPageAgainst`; a built page matching zero or more than one `PAGE_TYPES` row fails (`unclassified`/`ambiguous`). `page-types.test.ts` asserts the home and 404 rows (no JS, budgets). `just web-check` runs `html-validate "dist/client/**/*.html"`, the audit and the weight check over every built page, so each of the 6,370 pages passes through them.
- `src/build.integration.test.ts` builds the empty site into `.integration-builds` with a 180,000 ms timeout (`BUILD_TIMEOUT_MILLIS`) as a child process against the test database via a read-only login role.
- Weight: document budget 60 KiB gzip level 9 (HTML + same-origin CSS + module scripts), font 40 KiB. The largest CRS body (168,310 chars markdown) and Senate votes with 107 documents are the live inputs that approach that on one page.

## 6. Timing (verified live)

- `just web-build` on dev, 2026-12-11, 2 pages: `real 4.730 s` (`user 3.04 s`). Astro log: Vite builds 871 + 261 + 132 ms; prerender `/404.html (+1.27s)` (first page, includes pool connect and role check), `/index.html (+8ms)` (includes one query); "Completed in 1.32s"; server built in 2.76 s.
- Pool: `BUILD_DATABASE_MAX_CONNECTIONS = 4`, one pool per process.
- Parallelism: `build.concurrency` default 1 (`config.d.ts:1464-1491`, `defaults.js:18`); generation uses `p-limit(config.build.concurrency)` in batches of 1e5 paths (`dist/core/build/generate.js:149-160`) and, when concurrency is 1, awaits each path sequentially (:163-167). `experimental.parallelPrerender` (`config.d.ts:3522-3545`) is off; when on, concurrency is `workerCount * build.concurrency` and each worker has its own module instance (so its own pool). `getStaticPaths` runs once per dynamic route through the prerenderer (`generate.js:98`).
- Not measured: render and write time per detail page (only one data point, +8 ms for the home page); gzip/html-validate/audit time for 6,370 pages in `web-check`; dist size.
- Arithmetic from section 4 only: query time across all pages roughly 12 s (estimate). The five-minute budget therefore rests mostly on per-page render cost, which this research did not measure.

## 7. Existing read-side code (reuse candidates)

| Code | What it does |
|---|---|
| `packages/geo/src/lookup/find-current-legislators.ts:30` `findCurrentLegislators(db, districtIds, asOfDate)` | `terms ⋈ legislators` where `district_id in (...)`, `start_on <= asOf`, `end_on is null or >= asOf`, `notRemoved(terms)`; does not filter `legislators.is_active` (comment :26-29); party is `coalesce(terms.party, legislators.party)`; returns a `Map<districtId, CurrentLegislator[]>`; `asOfDate` must be `'YYYY-MM-DD'` (`assertCalendarDate`). Uses `terms_current_idx` shape (district_id). |
| `packages/geo/src/lookup/recent-activity.ts` `listRecentSponsorships` / `listRecentVotePositions` (limit 1-50, `MAX_RECENT_ACTIVITY_LIMIT = 50`) | Drizzle queries with `notRemoved` on every removable table on the path; sponsorships ordered by `coalesce(sponsored_on, introduced_on) desc nulls last`, excluding withdrawn (`isNull(withdrawnOn)`); votes left-join `bills` so no-bill votes stay. Return frozen DTOs (`RecentSponsorship`, `RecentVotePosition`). Close to the legislator page's needs. |
| `packages/db/src/removable-table.ts` `notRemoved`, `listRemovableTables` | Reader filter; `REMOVABLE_PARENT_EDGES` pinned in `removable-table.test.ts`. |
| `packages/db` `DatabaseExecutor`, `useTestDatabase()` (`@just-us/db/testing`) | Executor type used by `readDataFreshness`; test helper used by `data-freshness.integration.test.ts`. |
| Slug helpers | `packages/ingest/src/federal/bill-types.ts:165` `billSlug` (`hr-1234-119`), `billDisplayIdentifier`; `packages/ingest/src/federal/slug.ts` `slugifyPersonName`, `resolveLegislatorSlug`; `packages/ingest/src/indiana/map/assign-slugs.ts`. Slugs are stored in `legislators.slug` and `bills.slug`, so readers do not need to compute them. No helper exists for a vote's URL key. |
| `formatDisplayDate(instant: Date)` | `packages/web/src/server/data-freshness.ts:38`. No helper formats a `'YYYY-MM-DD'` date column (drizzle returns `date` columns as strings here: `RecentVotePosition.votedOn` is `string`). `packages/geo/src/lookup/indiana-calendar-date.ts` exists (not read in detail). |

## 8. Gaps and risks

- Federal vote totals are chamber-wide while positions are Indiana-only; a table of "positions by legislator" on a federal vote has 9 or 2 rows against totals in the hundreds. Docs in `schema.md` do not state this.
- Indiana `vote_positions.party` is null; federal party is present but may differ from `terms.party` for switchers (not checked; all current terms have one party).
- Indiana `terms.start_on` is 2025-11-18 for every row (not the real start); "current term" is identified only by `end_on is null`. The January 2027 turnover is not in dev: no term has `end_on` set and no district has two current holders.
- `status`, `significance`, Indiana `policy_area` are null on every bill; `bills.latest_action_text` is populated. `bill_versions.published_on` null for Indiana; `text_content` null everywhere.
- 74 federal bills have several current official summaries; Indiana digests are one per bill. Which version "current official summary" means for a bill is not encoded in the data.
- CRS `body_markdown` up to 168,310 chars; `body_markdown` rendering (Markdown to HTML) has no existing helper in `packages/web`.
- Vote URL key: `votes` has no slug; `source_id` values contain `:` (Indiana) and zero-padded numbers (Senate, `119-2-00253`) versus unpadded (House, `119-2-312`); uniqueness is (source, source_id) only.
- `legislators` are never deleted, so inactive ones (one in dev) still exist as rows; whether they get a page is not decided by the data.
- Planner behaviour at production scale may differ from dev (same counts); EXPLAIN used a warm cache.
- `getStaticPaths` props held in memory for all pages if full view models are returned (no measurement); `cacheKey`/incremental build is experimental in 7.4.14.
- `just web-check` html-validate, audit and weight steps scale with page count; not timed at 6,370 pages.
- The integration-test seed (`db-seed`) holds only districts and sessions; fixtures for legislators/bills/votes do not exist in `packages/web` yet (`representative-data.ts` holds freshness only).

## Open questions for the designer

1. Which vote URL key do the vote pages use, given `votes` has no slug and `source_id` contains `:` (Indiana) and differs in padding (Senate)?
2. Which version's official summary is "the current official summary" for a federal bill with several current rows (74 bills), and for an Indiana bill (latest live version)?
3. How are federal roll calls presented when positions cover only Indiana's delegation but totals are chamber-wide?
4. Does the legislator page list inactive legislators (1 in dev, no term, 0 sponsorships, 0 positions), and what do pages show for a legislator with no current term?
5. Where does party on a vote's positions come from for Indiana (`vote_positions.party` is null): `terms.party` as of the vote date, or the current term?
6. How are the legislator's "sponsorships by role" grouped: by stored `role` (sponsor, cosponsor, author, coauthor) or by `is_primary`, and are withdrawn (`withdrawn_on`) rows hidden (as in geo `recent-activity.ts`)?
7. Which `legislators` field is the "official page" link: `website_url` (member or caucus or iga page), or one derived from an identifier?
8. Should the read models live in `packages/web` (no `@just-us/geo` dependency today) or be shared with geo's `recent-activity.ts` queries?
9. How much of each view model travels through `getStaticPaths` `props` versus a second read in the page frontmatter (memory versus double query)?
10. What is the bound on a bill page's summary and a vote page's documents list, given the 60 KiB gzip budget and a 168,310-char CRS body and 107-document votes?
11. Is the "five minutes" AC measured on `astro build` alone or on `just web-build` plus `web-check` (html-validate, audit, weight) over the 6,370 pages?
