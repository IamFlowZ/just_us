# Backfill results: 2026 Indiana session and the 119th Congress (M1-08)

Runs: 2026-10-01 23:06 UTC to 2026-10-02 05:13 UTC. Card M1-08, branch `card/M1-08-backfill-qa`. The card's AC
names `backfill-2026-09.md`; the runs happened in October, so the orchestrator asked for this file name (the run
dates are also in this header, as the design asks).

**Verdict: the pass bar is met on both databases.** Unresolved Indiana positions 0.00 % (bar ≤ 0.5 %), no
unresolved name at all (bar: none on more than 10 votes), unresolved Indiana sponsorships 0.00 % (bar ≤ 0.5 %),
unresolved federal positions and sponsorships 0 (bar 0). Every comparison with the sources is exact (§4). Re-running
every command is a no-op (§6): apart from the expected exceptions (the stale-archive refusal, the bills that the
backfill's own fixes unblocked, and one production I-4 that Open States' per-minute limit stopped before it wrote
anything), a second re-run on the final code left every table digest unchanged on both databases. No QA check fails; the one standing warning is explained (§5). Three real-data defects were fixed on the
branch (§7.1); the follow-ups are in §7.2.

## 1. Run metadata

| Item | Value |
|---|---|
| Dates (UTC) | dev `justus`: 2026-10-01 23:06 → 2026-10-02 03:34; production `justus_production`: 2026-10-02 00:01 → 05:13 |
| Databases | Postgres 17 in the dev container (`localhost:5433`): `justus` (dev) and `justus_production` (open question 1, option (a): the production stand-in, never reset; created empty and migrated through `0002_ingest_runs_source_modified_at`, seeded) |
| Code | `git archive` snapshots of the card branch, so the worktree could keep changing while the runs went on: **561ccc0** (main + migration 0002; the Indiana code is main's) for dev I-1…I-5, dev F-1…F-3 and production I-1…I-5; **7e32510** (Senate step wired) for dev F-2′ and F-4; **5acf48d** for production F-1…F-4; **d40e793** for dev re-run 1; **a163e89** (the final production code: later commits touch only this document) for dev re-run 2 and the production re-run |
| Keys | Congress.gov / api.data.gov: `x-ratelimit-limit: 20000` per hour on this key (the client paces itself at 5,000/h per process, so two processes stay at half the key's limit); Open States: `default` tier (10/min, 250/day, the day resets 00:00 UTC); senate.gov and congress-legislators: no key |
| Operator | the M1-08 implementer agent, following §4.6 of `docs/design/M1-08-backfill-qa.md` |

Runs on the two databases overlapped in time (dev federal hydration ran while production's federal steps ran);
each process has its own client-side rate limiter (≤ 5,000/h each), and the shared Congress.gov key never showed
fewer than 10,566 of its 20,000 hourly requests remaining at a step's end. Open States runs never overlapped.
Totals per database: ≈ 16,100 Congress.gov requests for the backfill (design estimate ≈ 15,300); 918 senate.gov
(two menus, 915 roll calls, `cvc_member_data.xml`) and one congress-legislators file; federal wall time ≈ 3 h 50 min
(dev) and ≈ 4 h 15 min (production), of which hydration ≈ 2 h 42 min.

## 2. Commands

### 2.1 Indiana 2026 (Open States; bulk first)

| Step | Command | Database | Exit | Duration | Open States requests | Result |
|---|---|---|---|---|---|---|
| I-1 | `just ingest indiana --session 2026 --bill "HB 1001"` | dev | 0 | 36 s | 6 | sessions 20 (19 inserted, 1 updated); people 153 fetched, 150 inserted, 150 terms opened, 3 skipped (`non-legislative-role`); HB 1001 inserted with 3 votes |
| I-2 | the archive URL from SQL (§4.6.5 P-2's query: the 561ccc0 snapshot predates `just qa`) | dev | 0 | — | 0 | `legislative_sessions.raw.downloads[]` lists the 2026 CSV archive; QA's SESSIONS shows the same URL |
| I-3 | `just ingest indiana --session 2026 --from-bulk <IN_2026_csv_3Ood5VOPMuNKKjMbHLgAak.zip>` | dev | 0 | 51 s | 7 (one 429 retried) | 935 bills fetched, 934 inserted, 1 skipped (HB 1001: the API copy is newer), 686 votes inserted, 1 former member hydrated, 6 positions re-resolved; watermark = the archive's Generated At 2026-09-30T23:07:32.751Z |
| I-4 | `just ingest indiana --session 2026` | dev | 0 | 1 min 15 s | 7 | 7 bills updated since the archive (minus one day), 65 of their votes unchanged; watermark 2026-10-01T08:14:16.284Z |
| I-5 | `just ingest indiana --session 2026 --full` | dev | 0 | 11 min 52 s | 59 | 935 fetched, 927 updated, 8 unchanged; 689 votes unchanged (paced by 10/min after the 20 requests before it) |
| I-1 | same, `DATABASE_URL=…/justus_production` | production | 0 | 25 s | 6 | as dev |
| I-3 | `--from-bulk <IN_2026_csv_2NFdQiKOB3XbFIU2jiVHB.zip>` | production | 0 | 1 min 23 s | 6 | as dev; watermark = Generated At 2026-10-01T23:07:04.221Z. Open States regenerates the archive daily at about 23:07 UTC under a new URL; dev's I-1 (23:06) still listed the previous day's, production got this one (same size, same rows) |
| I-4 | `just ingest indiana --session 2026` | production | 0 | 32 s | 7 | 5 bills updated, 50 votes unchanged |
| I-5 | `just ingest indiana --session 2026 --full` | production | 0 | 5 min 20 s | 55 | 935 fetched, 929 updated, 6 unchanged; 689 votes unchanged |

Open States budget: dev used 79 requests on 2026-10-01 (UTC) and production 74 on 2026-10-02, against 250 per day
(the run report's `budget` line; the design estimated ≈ 65). The re-runs (§6) used 67 (dev) and 70 (production)
more on 2026-10-02: 211 of 250 that day across both databases. No backfill run stopped on the quota; one re-run
did (exit 75), but on the per-minute limit, not the daily one (§6.3, follow-up 6).

**Bulk vs API (I-5 `updated`).** Every bill loaded from the archive is `updated` by the first API pass, and only the
bill row changes: the archive has no per-bill `updated_at`, so the bulk path stamps every bill with the archive's
Generated At, while the API returns the bill's own `updated_at`; `source_updated_at` and `raw` differ. The child sets do not: I-5 reports 689 of 689
votes unchanged and nothing removed or restored, and after it both databases hold exactly the archive's rows (the
2026-10-01 23:07 archive, counted with Python's `csv` module):

| | archive CSV rows | dev live | production live | marked removed |
|---|---:|---:|---:|---:|
| bills | 935 | 935 | 935 | — |
| actions | 7,468 | 7,468 | 7,468 | 0 |
| sponsorships | 4,885 | 4,885 | 4,885 | 0 |
| versions | 1,654 | 1,654 | 1,654 | 0 |
| votes | 689 | 689 | 689 | 0 |
| vote positions (`vote_people`) | 53,732 | 53,732 | 53,732 | 0 |

The unchanged bills are exactly those the API had already written (dev: HB 1001 from I-1 plus the 7 bills of I-4 =
8; production: 1 + 5 = 6). So the archive and the API agree on everything but the bill-level timestamp, and the
bulk path is safe as the primary one.

### 2.2 Federal: 119th Congress

Congress.gov request counts are estimates from each step's counts (the key's `x-ratelimit-remaining`, logged as
`rateLimitRemaining` at the end of each Congress.gov step, is a rolling hourly figure shared by concurrent runs, so
it bounds the usage rather than counting it). senate.gov requests: one menu per session and one detail per roll call on a full pass, plus the crosswalk's
`cvc_member_data.xml`.

| Step | Command (`just ingest federal --congress 119 …`) | Database (code) | Exit | Duration | Requests | Result |
|---|---|---|---|---|---|---|
| F-1 | `--only members` | dev (561ccc0) | 0 | 8 s | ≈ 12 Congress.gov | 11 members inserted, with terms and bioguide identifiers; `rateLimitRemaining` 19,988 |
| F-2 | `--only votes` | dev (561ccc0) | 0 | 14 min 28 s | ≈ 680 Congress.gov | House 119-1: 362 inserted (231 partial bills created) in 10 min 19 s; 119-2: 314 inserted (198) in 4 min 7 s. The Senate step was not wired in this snapshot (`senate votes step not wired (M1-08)`), hence F-2′ |
| F-3 | `--only bills` | dev (561ccc0) | 0 | 46 min 40 s | ≈ 2,340 Congress.gov (≈ 60 member-list pages + `/cosponsors` for the 2,273 bills with an Indiana cosponsor) | 2,577 tracked bills: 2,488 partial rows inserted, 89 updated (vote-created partial bills that a member also sponsors), 63 amendments skipped (`amendment`: member lists include amendments, which are not bills); `rateLimitRemaining` 17,621 |
| F-2′ | `--only votes` | dev (7e32510) | 0 | 7 min 43 s | 4 Congress.gov; 918 senate.gov (2 menus, 915 roll calls, `cvc_member_data.xml`); 1 congress-legislators | House 676 unchanged (list pages only: unchanged roll calls are not re-fetched); crosswalk: 639 entries read, 57 identifiers inserted, 11 unchanged; Senate 119-2: 256 inserted (40 partial bills) in 2 min 7 s; 119-1: 659 inserted (36) in 5 min 33 s |
| F-4 | `--only bills --hydrate all` | dev (7e32510) | 3 | 2 h 40 min 53 s | ≈ 13,100 Congress.gov: detail 2,990 + actions 2,990 + text 2,973 + cosponsors 2,775 + summaries 1,301 + ≈ 100 list pages (≈ 4.4 per bill, at the 5,000/h pacing) | 2,993 bills examined: 2,990 hydrated (detail, actions, versions, CRS summaries), 2,577 partial rows unchanged at discovery, 63 amendments skipped, **3 failed** (`INGEST_SOURCE_DATA` 2: the `eas2`/`rfs2` version codes; `HTTP_SCHEMA_MISMATCH` 1: S. 3359's action without text; §7.1); the watermark stayed at F-3's (held by the failures); `rateLimitRemaining` 10,566 |
| F-1 | `--only members` | production (5acf48d) | 0 | 3 s | ≈ 12 Congress.gov | 11 members inserted; `rateLimitRemaining` 17,408 |
| F-2 | `--only votes` | production (5acf48d) | 0 | 46 min 25 s | ≈ 680 Congress.gov; 918 senate.gov; 1 congress-legislators | House 119-1: 362 inserted (231 bills) in 33 min 38 s; 119-2: 314 inserted (198) in 5 min 8 s; crosswalk as dev; Senate 119-2: 256 inserted (41 bills) in 2 min 8 s; 119-1: 659 inserted (41) in 5 min 30 s |
| F-3 | `--only bills` | production (5acf48d) | 0 | 45 min 1 s | ≈ 2,340 Congress.gov | 2,577 tracked bills: 2,482 inserted, 95 updated (vote-created partial bills, more than dev's 89 because production's Senate step ran before F-3), 63 amendments skipped; `rateLimitRemaining` 12,575 (dev's F-4 was running on the same key) |
| F-4 | `--only bills --hydrate all` | production (5acf48d) | 3 | 2 h 43 min 26 s | ≈ 13,100 Congress.gov (as dev) | 2,991 hydrated, 2,577 unchanged at discovery, 63 skipped, **2 failed** (H.R. 3426 `eh1s`, S. 3359's action without text; the `eas2`/`rfs2` fix was already in); `rateLimitRemaining` 15,051 |

House 119-1 was slow: ≈ 1.7 s per roll call on dev and ≈ 5.6 s on production (while dev's hydration ran on the
same key), against ≈ 0.8–1.0 s for 119-2 and a pacing floor of 0.72 s per request. No retry was logged (the client
logs every retry at `warn`), so the time went to waiting on Congress.gov's responses; three spot requests during
the production run answered in ≈ 0.3 s, so the latency was uneven rather than constant. Not investigated further:
M5's scheduler should budget by measured time, not by request count. The Senate steps created partial
bills for the bills their roll calls name that the House votes and member lists had not (dev ran F-3 first, so it
created fewer: 76 against production's 82); the bill totals agree once both databases have run every step.

## 3. QA after the backfill

`just qa` (exit 0 every time: no check failed). The snapshots after the backfill were taken before any re-run;
"final" is production after both re-runs (§6), the baseline for later runs.

| Check | Dev after the backfill | Production after the backfill | Production final (after the re-runs) |
|---|---|---|---|
| `latest-runs-succeeded` | PASS | PASS | PASS: 10 scopes; none failed |
| `no-stale-running-runs` | PASS | PASS | PASS: none |
| `failed-items` | **WARN**: federal:bills:119: failed 3 (INGEST_SOURCE_DATA 2, HTTP_SCHEMA_MISMATCH 1) | **WARN**: federal:bills:119: failed 2 (INGEST_SOURCE_DATA 1, HTTP_SCHEMA_MISMATCH 1) | PASS: no failed items in any latest run |
| `expired-watermark-holds` | PASS | PASS | PASS: none |
| `indiana-roster` | PASS | PASS | PASS: house 100/100 filled, senate 50/50 filled (on 2026-10-02) |
| `indiana-votes-have-positions` | PASS | PASS | PASS: 689 live votes; 0 without positions; 0 count mismatches |
| `indiana-voters-resolved` | PASS | PASS | PASS: 0.00% (0 of 53,732 live positions) |
| `indiana-voter-name-concentration` | PASS | PASS | PASS: no unresolved Indiana voter |
| `indiana-sponsors-resolved` | PASS | PASS | PASS: 0.00% (0 of 4,885 live sponsorships) |
| `presiding-officer` | PASS | PASS | PASS: 2026 house: Todd Huston ×388; 0 unresolved |
| `indiana-votes-moved` | PASS | PASS | PASS: none |
| `votes-without-bills` | PASS | PASS | PASS: Indiana 0; federal: congress_gov house 119-1: (none) 5; congress_gov house 119-2: (none) 2; senate_gov senate 119-1: cloture 168, nomination 170, procedural 18; senate_gov senate 119-2: cloture 48, nomination 53, procedural 1 |
| `federal-delegation` | PASS | PASS | PASS: House 9, Senate 2 (congress 119) |
| `federal-people-resolved` | PASS | PASS | PASS: 0 of 7,914 positions and 0 of 3,454 sponsorships unresolved |
| `federal-delegation-positions` | PASS | PASS | PASS: 1,591 live federal votes, each with one position per seated Indiana member |
| `federal-partial-bills` | **WARN**: 3 partial bills with a live Indiana sponsorship or vote (3 partial of 2,993) | **WARN**: 2 partial bills with a live Indiana sponsorship or vote (2 partial of 2,993) | PASS: 0 partial bills with a live Indiana sponsorship or vote (0 partial of 2,993) |
| `clerk-sourced-votes` | PASS | PASS | PASS: congress_gov house 119-1 0, congress_gov house 119-2 0 |
| `house-vote-tallies` | **WARN**: 1 votes (e.g. 119-1-2) | **WARN**: 1 votes (e.g. 119-1-2) | WARN: 1 votes (e.g. 119-1-2) |
| `identifier-conflicts` | PASS | PASS | PASS: none (latest crosswalk: succeeded) |

`BILLS` lists 17 hydrated federal bills with no live version: Congress.gov announces no text for them yet (15 were
introduced in the last week of September; H.Res. 1378 and H.R. 10401 also have none). A feed refresh adds the
versions when GPO publishes them.

The full text report, production, final (`DATABASE_URL=…/justus_production just qa`, 2026-10-02 05:12 UTC):

```text
just qa: data-quality report at 2026-10-02T05:12:55.722Z (schema version 1)

CHECKS
  status  check                             observed                                                                                                                                                                                                                           expected
  PASS    latest-runs-succeeded             10 scopes; none failed                                                                                                                                                                                                             the latest run of every (source, scope) succeeded
  PASS    no-stale-running-runs             none                                                                                                                                                                                                                               no running row older than 6 h
  PASS    failed-items                      no failed items in any latest run                                                                                                                                                                                                  the latest run of every scope has failed = 0
  PASS    expired-watermark-holds           none                                                                                                                                                                                                                               the latest run of every scope has holdsExpired = 0
  PASS    indiana-roster                    house 100/100 filled, senate 50/50 filled (on 2026-10-02)                                                                                                                                                                          100 House + 50 Senate districts, each with exactly one current holder (two fail, a vacancy warns)
  PASS    indiana-votes-have-positions      689 live votes; 0 without positions; 0 count mismatches                                                                                                                                                                            every live Indiana vote has ≥ 1 live position (fail); positions = yes + no + present + not voting (warn)
  PASS    indiana-voters-resolved           0.00% (0 of 53,732 live positions)                                                                                                                                                                                                 ≤ 0.50%
  PASS    indiana-voter-name-concentration  no unresolved Indiana voter                                                                                                                                                                                                        no unresolved (session, chamber, printed name) on more than 10 live votes
  PASS    indiana-sponsors-resolved         0.00% (0 of 4,885 live sponsorships)                                                                                                                                                                                               ≤ 0.50%
  PASS    presiding-officer                 2026 house: Todd Huston ×388; 0 unresolved                                                                                                                                                                                         ≤ 1 legislator credited as "Mr./Madam Speaker" per session and chamber, and no unresolved Speaker position
  PASS    indiana-votes-moved               none                                                                                                                                                                                                                               Σ votesMoved over all Indiana runs = 0
  PASS    votes-without-bills               Indiana 0; federal: congress_gov house 119-1: (none) 5; congress_gov house 119-2: (none) 2; senate_gov senate 119-1: cloture 168, nomination 170, procedural 18; senate_gov senate 119-2: cloture 48, nomination 53, procedural 1  0 live Indiana votes without a bill (fail); federal votes without a bill counted by motion kind
  PASS    federal-delegation                House 9, Senate 2 (congress 119)                                                                                                                                                                                                   9 House + 2 Senate members with a live congress:119 term (more fail, fewer warn)
  PASS    federal-people-resolved           0 of 7,914 positions and 0 of 3,454 sponsorships unresolved                                                                                                                                                                        0 unresolved live federal positions and sponsorships
  PASS    federal-delegation-positions      1,591 live federal votes, each with one position per seated Indiana member                                                                                                                                                         each live federal vote has as many Indiana positions as Indiana members of the chamber holding a live term on its date
  PASS    federal-partial-bills             0 partial bills with a live Indiana sponsorship or vote (0 partial of 2,993)                                                                                                                                                       0 partial federal bills with a live Indiana sponsorship or a live vote (run --hydrate)
  PASS    clerk-sourced-votes               congress_gov house 119-1 0, congress_gov house 119-2 0                                                                                                                                                                             ≤ 25 Clerk-sourced live House votes per session (above it, implement P4's backoff)
  WARN    house-vote-tallies                1 votes (e.g. 119-1-2)                                                                                                                                                                                                             every live House vote's yes + no + present + not voting ≥ 400
  PASS    identifier-conflicts              none (latest crosswalk: succeeded)                                                                                                                                                                                                 every tracked member has bioguide and every senator lis (fail); no person-id conflict, no federal identifier on a state legislator, 0 crosswalk conflicts (warn)

TABLES
  note: `removed` includes one-time re-keys: see REMOVALS
  table                    total    live  removed  hidden  digest
  bill_actions            26,432  26,432        0       —  fb15d860022c459961007ab963d1b1f6
  bill_versions            5,928   5,928        0       —  060794c7e82966e84f6b3ded50d5d88c
  bills                    3,928   3,928        —       —  17b8a7707288e1de361eff532f07bde8
  digest_issues                0       0        —       —  d41d8cd98f00b204e9800998ecf8427e
  districts                  160     160        —       —  c7431f8c8c68930c0019d2a0a43e62bc
  ingest_runs                 47      47        —       —  08896b0d0b2174ded2d2a7e6d8a513ac
  legislative_sessions        21      21        —       —  1aaf6367c3130c11fadb09d425fb6e24
  legislator_identifiers     219     219        —       —  5da9774049ccf936a7a5a089883d672e
  legislators                162     162        —       —  360fcbdabb3877071a527adfd2c8a696
  magic_link_tokens            0       0        —       —  d41d8cd98f00b204e9800998ecf8427e
  sends                        0       0        —       —  d41d8cd98f00b204e9800998ecf8427e
  sponsorships             8,339   8,339        0       —  58b75e0abe367900cdc4eb5eb8afd83a
  subscriber_districts         0       0        0       —  d41d8cd98f00b204e9800998ecf8427e
  subscribers                  0       0        —       —  d41d8cd98f00b204e9800998ecf8427e
  summaries                1,386   1,386        —       0  8d16f691ec067fd429685beb9b3f5865
  terms                      161     161        0       —  09ac04168de00f5299dc984ed7c6df16
  vote_positions          61,646  61,646        0       0  316990ad363185aada9d1c10b0bac922
  votes                    2,280   2,280        0       —  5fa1e1c7e035220ab6ed784ec6e65cd8

INGEST RUNS
  federal:bills:119 (congress_gov): last run 2026-10-02T05:11:31.539Z succeeded
    watermark 2026-10-02T01:25:18.434Z; last full pass 2026-10-02T01:25:18.432Z; source modified —; latest update seen 2026-10-01T21:49:53.000Z
    counts: fetched 2,581, inserted 0, updated 0, unchanged 2,624, restored 0, removed 0, skipped 63, failed 0; holds expired 0; votes moved (all runs) 0
  federal:members:119 (congress_gov): last run 2026-10-02T05:10:01.342Z succeeded
    watermark 2026-10-01T07:40:26.000Z; last full pass 2026-10-02T05:10:01.342Z; source modified —; latest update seen 2026-10-01T07:40:26.000Z
    counts: fetched 11, inserted 0, updated 0, unchanged 11, restored 0, removed 0, skipped 0, failed 0; holds expired 0; votes moved (all runs) 0
  federal:votes:119-1 (congress_gov): last run 2026-10-02T05:10:03.648Z succeeded
    watermark 2025-12-18T19:59:00.000Z; last full pass 2026-10-02T00:38:53.071Z; source modified —; latest update seen 2026-04-16T13:50:02.000Z
    counts: fetched 362, inserted 0, updated 0, unchanged 362, restored 0, removed 0, skipped 0, failed 0; holds expired 0; votes moved (all runs) 0
  federal:votes:119-2 (congress_gov): last run 2026-10-02T05:10:04.095Z succeeded
    watermark 2026-09-16T23:05:00.000Z; last full pass 2026-10-02T01:12:31.998Z; source modified —; latest update seen 2026-09-17T22:38:53.000Z
    counts: fetched 314, inserted 0, updated 0, unchanged 314, restored 0, removed 0, skipped 0, failed 0; holds expired 0; votes moved (all runs) 0
  indiana:bills:2026 (openstates): last run 2026-10-02T04:55:23.954Z succeeded
    watermark 2026-10-01T23:07:04.221Z; last full pass 2026-10-02T04:55:23.954Z; source modified —; latest update seen 2026-10-01T08:14:16.284Z
    counts: fetched 935, inserted 0, updated 0, unchanged 935, restored 0, removed 0, skipped 0, failed 0; holds expired 0; votes moved (all runs) 0
  indiana:people (openstates): last run 2026-10-02T04:55:00.427Z succeeded
    watermark 2026-04-04T00:45:56.497Z; last full pass 2026-10-02T04:55:00.427Z; source modified —; latest update seen 2026-04-04T00:45:56.497Z
    counts: fetched 153, inserted 0, updated 0, unchanged 150, restored 0, removed 0, skipped 3, failed 0; holds expired 0; votes moved (all runs) 0
  indiana:sessions (openstates): last run 2026-10-02T04:54:59.646Z succeeded
    watermark —; last full pass 2026-10-02T04:54:59.646Z; source modified 2026-10-01T08:18:12.085Z; latest update seen 2026-10-01T08:18:12.085Z
    counts: fetched 20, inserted 0, updated 0, unchanged 20, restored 0, removed 0, skipped 0, failed 0; holds expired 0; votes moved (all runs) 0
  federal:identifiers (senate_gov): last run 2026-10-02T05:10:04.299Z succeeded
    watermark —; last full pass 2026-10-02T05:10:04.299Z; source modified —; latest update seen —
    counts: fetched 639, inserted 0, updated 0, unchanged 68, restored 0, removed 0, skipped 0, failed 0; holds expired 0; votes moved (all runs) 0
  senate:votes:119-1 (senate_gov): last run 2026-10-02T05:10:07.442Z succeeded
    watermark 2026-08-24T14:22:32.000Z; last full pass 2026-10-02T01:19:47.444Z; source modified 2026-08-24T14:22:32.000Z; latest update seen 2026-01-14T16:46:00.000Z
    counts: fetched 0, inserted 0, updated 0, unchanged 0, restored 0, removed 0, skipped 659, failed 0; holds expired 0; votes moved (all runs) 0
  senate:votes:119-2 (senate_gov): last run 2026-10-02T05:10:04.611Z succeeded
    watermark 2026-10-01T03:47:06.000Z; last full pass 2026-10-02T01:17:39.769Z; source modified 2026-10-01T03:47:06.000Z; latest update seen 2026-10-01T03:25:00.000Z
    counts: fetched 6, inserted 0, updated 0, unchanged 6, restored 0, removed 0, skipped 250, failed 0; holds expired 0; votes moved (all runs) 0

SESSIONS
  level    session  name                  active  start       end         bulk csv
  federal  119      119th Congress        no      2025-01-03  2027-01-03  —
  state    2009     2009 Regular Session  no      2009-01-07  2009-04-29  —
  state    2010     2010 Regular Session  no      2010-01-05  2010-03-12  —
  state    2011     2011 Regular Session  no      2011-01-05  2011-04-29  —
  state    2012     2012 Regular Session  no      2012-01-04  2012-03-14  —
  state    2013     2013 Regular Session  no      2013-01-07  2013-04-29  —
  state    2014     2014 Regular Session  no      2014-01-06  2014-03-14  —
  state    2015     2015 Regular Session  no      2015-01-06  2015-04-29  —
  state    2016     2016 Regular Session  no      2016-01-05  2016-03-10  —
  state    2017     2017 Regular Session  no      2017-01-03  2017-04-29  https://data.openstates.org/csv/latest/IN_2017_csv_6PrYZ7OGwfLSXha8u2Ixqv.zip
  state    2018     2018 Regular Session  no      2018-01-02  2018-03-14  https://data.openstates.org/csv/latest/IN_2018_csv_6MFiI3hwLgss0wjwHWZ9yo.zip
  state    2018ss1  2018 Special Session  no      2018-05-14  2018-05-14  https://data.openstates.org/csv/latest/IN_2018ss1_csv_1A2JEisEua0NZA0nB0vB7h.zip
  state    2019     2019 Regular Session  no      2019-01-03  2019-04-24  https://data.openstates.org/csv/latest/IN_2019_csv_3WqYRY4prkpfM0fsPV1hPa.zip
  state    2020     2020 Regular Session  no      2020-01-06  2020-03-11  https://data.openstates.org/csv/latest/IN_2020_csv_7T39yzX6VDI0B8psxzzqEH.zip
  state    2021     2021 Regular Session  no      2021-01-11  2021-04-29  https://data.openstates.org/csv/latest/IN_2021_csv_2Gvzwolxj8e6rRtRhQfaIy.zip
  state    2022     2022 Regular Session  no      2022-01-04  2022-03-08  https://data.openstates.org/csv/latest/IN_2022_csv_1uc5bOpgjhUnFZwQi2sas6.zip
  state    2022ss1  2022 Special Session  no      2022-07-25  2022-08-14  https://data.openstates.org/csv/latest/IN_2022ss1_csv_2eVZnkiRxKtJkwszFRS0vG.zip
  state    2023     2023 Regular Session  no      2023-01-10  2023-04-29  https://data.openstates.org/csv/latest/IN_2023_csv_6H4ucfyd7znYIfOtQ3WhDX.zip
  state    2024     2024 Regular Session  no      2024-01-08  2024-03-14  https://data.openstates.org/csv/latest/IN_2024_csv_3dpFCowuuggDw2wpYxxlN4.zip
  state    2025     2025 Regular Session  no      2025-01-09  2025-04-29  https://data.openstates.org/csv/latest/IN_2025_csv_7CKEUov7WcQg0LQPVNVqPP.zip
  state    2026     2026 Regular Session  yes     2025-11-18  2026-02-27  https://data.openstates.org/csv/latest/IN_2026_csv_2NFdQiKOB3XbFIU2jiVHB.zip

ROSTER
  Indiana on 2026-10-02:
    house: 100 of 100 seats filled; vacant none; overfull none
    senate: 50 of 50 seats filled; vacant none; overfull none
  Federal delegation, congress 119:
    chamber  name                bioguide  lis
    house    André Carson        C001072   —
    house    Erin Houchin        H001093   —
    house    Frank J. Mrvan      M001214   —
    house    James R. Baird      B001307   —
    house    Jefferson Shreve    S001229   —
    house    Mark B. Messmer     M001233   —
    house    Marlin A. Stutzman  S001188   —
    house    Rudy Yakym III      Y000067   —
    house    Victoria Spartz     S000929   —
    senate   Jim Banks           B001299   S429
    senate   Todd Young          Y000064   S391

BILLS
  level    source        session  type     bills  partial  no live version  tracked sponsor  vote linked  partial linked
  federal  congress_gov  119      hconres     34        0                0               24           16               0
  federal  congress_gov  119      hjres       54        0                0               35           25               0
  federal  congress_gov  119      hr       1,854        0                2            1,645          264               0
  federal  congress_gov  119      hres       362        0                1              284           94               0
  federal  congress_gov  119      s          514        0                9              488           35               0
  federal  congress_gov  119      sconres      6        0                0                3            3               0
  federal  congress_gov  119      sjres       72        0                0               11           64               0
  federal  congress_gov  119      sres        97        0                5               87           10               0
  state    openstates    2026     hb         452        0                0              427          115               0
  state    openstates    2026     hcr         25        0                0               25            6               0
  state    openstates    2026     hjr          4        0                0                4            0               0
  state    openstates    2026     hr          55        0                0               55            1               0
  state    openstates    2026     sb         290        0                0              290          112               0
  state    openstates    2026     scr         26        0                0               26            5               0
  state    openstates    2026     sjr         13        0                0               13            1               0
  state    openstates    2026     sr          70        0                0               70            0               0

VOTES
  source        chamber  session  votes  removed  no bill  positions  unresolved  no positions  mismatches  clerk  low tally  latest update
  congress_gov  house    119-1      362        0        5      3,258           0             0           0      0          1  2026-04-16T13:50:02.000Z
  congress_gov  house    119-2      314        0        2      2,826           0             0           0      0          0  2026-09-17T22:38:53.000Z
  openstates    house    2026       388        0        0     38,800           0             0           0      0          0  —
  openstates    senate   2026       301        0        0     14,932           0             0           0      0          0  —
  senate_gov    senate   119-1      659        0      356      1,318           0             0           0      0          0  2026-01-14T16:46:00.000Z
  senate_gov    senate   119-2      256        0      102        512           0             0           0      0          0  2026-10-01T03:25:00.000Z
  congress_gov house 119-1 without a bill: (none) 5
  congress_gov house 119-1 implausibleTallies: 119-1-2
  congress_gov house 119-2 without a bill: (none) 2
  senate_gov senate 119-1 without a bill: cloture 168, nomination 170, procedural 18
  senate_gov senate 119-2 without a bill: cloture 48, nomination 53, procedural 1

UNRESOLVED VOTERS
  federal positions: 0 of 7,914 unresolved
  state positions: 0 of 53,732 unresolved
  source  session  chamber  name  rows  votes

UNRESOLVED SPONSORS
  federal sponsorships: 0 of 3,454 unresolved
  state sponsorships: 0 of 4,885 unresolved
  source  session  chamber  name  rows  bills

PRESIDING OFFICER
  2026 house: 388 positions, 0 unresolved; credited to Todd Huston (388)

REMOVALS
  table                 removed  superseded (re-keys)  vanished
  bill_actions                0                     —         —
  bill_versions               0                     —         —
  sponsorships                0                     0         0
  subscriber_districts        0                     —         —
  terms                       0                     —         —
  vote_positions              0                     0         0
  votes                       0                     0         0

IDENTITY
  Indiana person-id conflicts: none
  federal members missing identifiers: none
  federal identifiers on state legislators: none
  latest crosswalk: 2026-10-02T05:10:04.299Z succeeded; conflicts planned around 0
```

## 4. Comparison with the sources

Checked on 2026-10-02 against the live sources (Congress.gov and senate.gov fetched for this table; the archive
counted with Python's `csv` module); dev and production agree on every row.

| Quantity | Ours | Source | Tolerance | Result |
|---|---|---|---|---|
| Indiana current legislators | ROSTER: House 100 of 100, Senate 50 of 50, no vacancy, no overfull seat | 150 seats | exact, vacancies named | exact |
| Indiana bills by type | 935: HB 452, SB 290, HR 55, SR 70, HCR 25, SCR 26, HJR 4, SJR 13 | archive `bills.csv` 935 with the same split; planning research 742 HB + SB | archive exact; 742 ± 1 % | exact; 452 + 290 = 742 exactly |
| Indiana roll calls | 689: House 388, Senate 301 | archive `votes.csv` 689 (388 lower, 301 upper) | exact, or explained by I-5 | exact (I-5 changed none) |
| Indiana positions | 53,732 live, 0 count mismatches | archive Σ `vote_counts` 53,732 (yes 39,113, no 10,711, excused 2,150, not voting 1,758) = `vote_people` rows | equal | equal |
| Federal members | ROSTER federal: 9 House + 2 Senate | 11 | exact | exact |
| Senate roll calls 119-1 / 119-2 | 659 / 256 | menu `<vote>` entries 659 / 256; no secret-session entry, none unpublished | exact | exact |
| House roll calls 119-1 / 119-2 | 362 / 314 | `/house-vote/119/{s}` `pagination.count` 362 / 314 | exact | exact |
| Sponsored / cosponsored, Rep. Baird (B001307) | 15 / 242 | Congress.gov member lists, 119th bills (amendments excluded) 15 / 242 | exact | exact |
| Sponsored / cosponsored, Sen. Young (Y000064) | 65 / 251 | 65 / 251 | exact | exact |

Unresolved names: **none.** 0 of 53,732 Indiana positions, 0 of 4,885 Indiana sponsorships, 0 of 7,914 federal
positions and 0 of 3,454 federal sponsorships are unresolved, so UNRESOLVED VOTERS and UNRESOLVED SPONSORS are empty.
The three people Open States lists without a legislative role are skipped by design (`non-legislative-role`).

## 5. Warnings explained

| Check | When | Why | Action |
|---|---|---|---|
| `house-vote-tallies` (1 vote: 119-1-2) | always | The Election of the Speaker (2025-01-03): members vote for a candidate by name, so the roll call has no yea/nay/present/not-voting totals (result "Johnson (LA)", all four counts 0). Its 9 Indiana positions are stored as `other` with the candidate in `raw_option` (7 Johnson (LA), 2 Jeffries), all resolved | none; expected once per Congress |
| `failed-items` | after the backfill: dev 3, production 2 | the F-4 hydration failures (`INGEST_SOURCE_DATA`: GPO version codes `eas2`/`rfs2`/`eh1s`; `HTTP_SCHEMA_MISMATCH`: S. 3359's action without text) | fixed (§7.1); gone after the re-runs |
| `federal-partial-bills` | after the backfill: dev 3, production 2 (and while hydration runs) | the same bills stayed partial; during F-4 every not-yet-hydrated bill counts | gone after the re-runs |

Every other check passed on both databases. `votes-without-bills` is informational (a pass): House 119-1 has 5
roll calls without a bill (Call by States, Election of the Speaker, three motions to adjourn) and 119-2 has 2 (Call
of the House, a motion to adjourn); the Senate's are cloture, nomination and procedural votes, as M1-05 expects.
`clerk-sourced-votes` is 0 in both sessions, so P4's Clerk backoff stays unbuilt (the design's trigger is > 25).

## 6. Re-run no-op proof (AC4)

Method (§4.6.4): `just qa --json` before and after re-running every command of the backfill in order, then
`jq -S '[.tables[] | select(.table != "ingest_runs") | {table, total, removed, hiddenUnderRemovedParent, digest}]'` on
both and `diff`; every new `ingest_runs` row's counts read from the database. The digest is an md5 over every row's
primary key and live flag, so equal digests mean no row appeared, vanished, was marked removed or was restored.

### 6.1 Dev, re-run 1: every command (d40e793, 2026-10-02 03:11–03:26 UTC)

| Step | Exit | Duration | Requests | New `ingest_runs` counts |
|---|---|---|---|---|
| I-1 | 0 | 26 s | 6 Open States | sessions 20 unchanged; people 150 unchanged, 3 skipped; HB 1001 unchanged, 3 votes unchanged |
| I-3 | **1 (expected)** | 1 s | 0 | none: `OPENSTATES_BULK_ARCHIVE_STALE` ("generated at 2026-09-30T23:07:32.751Z, before the bills watermark 2026-10-01T08:14:16.284Z"), refused before any request or write: the no-op by construction (§4.6.4) |
| I-4 | 0 | 31 s | 7 Open States | 5 bills unchanged, 50 votes unchanged |
| I-5 | 0 | 5 min 13 s | 54 Open States | 935 bills unchanged, 689 votes unchanged (two 429s from the per-minute limit, retried) |
| F-1 | 0 | 4 s | ≈ 12 Congress.gov | 11 members unchanged |
| F-2 | 0 | 5 s | ≈ 4 Congress.gov; senate.gov: 2 menus, 6 roll calls, `cvc_member_data.xml`; 1 congress-legislators | House 362 + 314 unchanged (list pages only); crosswalk 68 unchanged; Senate 119-2: 6 roll calls in the since window fetched, unchanged, 250 skipped; 119-1: 659 skipped (menu not modified) |
| F-3 | 0 | 6 min 58 s | ≈ 120 Congress.gov (member lists, feed, 47 details) | 2,624 unchanged, 63 amendments skipped; 47 hydrated bills listed in the update feed refreshed, all unchanged: one detail request each, short-circuited because `updateDateIncludingText` had not moved (M1-04: a bill listed with today's date stays due until the day ends; only `detail_fetched_at` is touched). Slow because the 250-item member-list pages were uncached upstream |
| F-4 | **3 (expected)** | 1 min 34 s | ≈ 130 Congress.gov | as F-3, plus **2 hydrated**: H.R. 6644 and S. 3359, the bills the fixes in 5acf48d and d40e793 unblocked; **1 failed**: H.R. 3426 on `BILLS-119hr3426eh1s` (fixed in a163e89, §7.1) |

Digests before and after: identical for every table except `bill_actions` (+72), `bill_versions` (+10) and
`summaries` (+3), which are exactly H.R. 6644's 69 actions, 9 versions and 2 summaries plus S. 3359's 3, 1 and 1.
Nothing was removed or restored anywhere; every check kept its status. Open States: 67 requests (I-3 refused before
any).

### 6.2 Dev, re-run 2: federal on the final code (a163e89, 03:29–03:34 UTC)

F-4 once more hydrated H.R. 3426 (exit 0: 24 actions, 6 versions including `eh1s` and `rfs2`, 1 summary; no failed
item left). Then `just qa --json`, F-1…F-4 again, `just qa --json`:

| Step | Exit | Duration | New `ingest_runs` counts |
|---|---|---|---|
| F-1 | 0 | 2 s | 11 unchanged |
| F-2 | 0 | 5 s | House 676 unchanged; crosswalk 68 unchanged; Senate 119-2: 6 fetched and unchanged, 250 skipped; 119-1: 659 skipped |
| F-3 | 0 | 1 min 23 s | 2,624 unchanged, 63 skipped, 47 refreshed and unchanged |
| F-4 | 0 | 1 min 23 s | 2,624 unchanged, 63 skipped, 47 refreshed and unchanged; nothing left to hydrate |

**Digests: identical for every table; checks identical** (the only non-pass is `house-vote-tallies`, §5). Every
run inserted, updated, removed and restored nothing and failed nothing. The Indiana commands were not repeated here
(their re-run 1 was already all-unchanged, and the Open States day budget is shared with production's re-run).

### 6.3 Production: every command (a163e89, 04:53–05:10 UTC), then federal again (05:10–05:13 UTC)

| Step | Exit | Duration | Requests | New `ingest_runs` counts |
|---|---|---|---|---|
| I-1 | 0 | 25 s | 6 Open States | all unchanged (as dev) |
| I-3 | 0 | 22 s | 5 Open States | sessions and people unchanged; **935 bills skipped** by the per-bill stale guard (every stored detail was fetched by I-5 after the archive's Generated At). The archive equals the watermark, so the whole-archive refusal does not apply: the design's other no-op path |
| I-4 | **75** | 18 s | 5 Open States | sessions unchanged; people **stopped**: four attempts at the first `/people` page, all 429, within 18 s, then `OPENSTATES_QUOTA_STOP` (the `indiana:people` row is `failed`, nothing written). It was the 10-per-minute limit, not the daily one: I-1 and I-3 had sent 11 requests in the 47 s before it, each process's limiter starts empty, and the retries (375 ms, 2 ms, 1.9 s) end long before the minute does. I-5, started as I-4 stopped (65 s after I-1's first request), ran clean. Follow-up 6 |
| I-5 | 0 | 5 min 16 s | 54 Open States | 935 bills unchanged, 689 votes unchanged |
| F-1 | 0 | 9 s | ≈ 12 | 11 unchanged |
| F-2 | 0 | 9 s | as dev | House 676 unchanged; crosswalk 68 unchanged; Senate 119-2: 6 fetched, unchanged, 250 skipped; 119-1: 659 skipped |
| F-3 | 0 | 7 min 43 s | ≈ 120 | 2,624 unchanged, 63 skipped, 47 refreshed and unchanged |
| F-4 | 0 | 1 min 30 s | ≈ 130 | as F-3, plus **2 hydrated**: H.R. 3426 and S. 3359 (the bills production's F-4 failed, §7.1); no failure |
| F-1…F-4 again | 0 each | 3 s, 4 s, 1 min 23 s, 1 min 23 s | ≈ 260 | all unchanged; nothing to hydrate |

Digests after the full re-run: identical except `bill_actions` (+27), `bill_versions` (+7) and `summaries` (+2), which
are H.R. 3426's 24, 6 and 1 plus S. 3359's 3, 1 and 1; `failed-items` and `federal-partial-bills` went from warn to
pass. After the second federal re-run: **every digest identical, every check identical.** Dev and production end
with the same total and removed count in every table (digests differ only because primary keys are UUIDs).

## 7. Fixes made, and follow-ups

### 7.1 Fixed on the card branch (§4.6.8)

| Commit | What surfaced | Fix |
|---|---|---|
| 5acf48d `fix(ingest): accept GPO version codes that end in digits` | Dev F-4 (on 7e32510) failed hydration of H.R. 6644 (`BILLS-119hr6644eas2`: a second Senate engrossed amendment) and H.R. 3426 (`BILLS-119hr3426rfs2`), one failed item each: `text format URL names …`. The package-id pattern took letters only for the version code | Version code = letters plus optional digits; `eas2` and `rfs2` become their own `bill_versions.source_key`. Production F-4 ran with the fix; dev re-run 1 hydrated H.R. 6644; H.R. 3426 needed a163e89 as well |
| d40e793 `fix(ingest): accept Congress.gov actions without text` | Dev F-4 failed hydration of S. 3359 (`actions[1].text: expected string, received undefined`): a Library of Congress action (`Intro-S`, 2025-12-04) has no text, beside its `10000` "Introduced in Senate". It was the only bill to fail this way, on both databases | The action schema accepts an absent text; the action is kept in source order with an empty description and its raw item, and the absent text hashes as null, so every text-bearing action key is unchanged. S. 3359's hydration set is recorded as a fixture (5 requests). The re-runs (§6) hydrated the bills |
| a163e89 `fix(ingest): accept GPO version codes with digits inside` | Dev re-run 1 and production F-4: H.R. 3426's "Engrossed in House" is `BILLS-119hr3426eh1s` (digits inside the code), so 5acf48d's letters-then-digits pattern still failed the bill | Version code = a letter followed by letters and digits (every code stored so far: ih, is, eh, rh, rfs, pcs, enr, rs, ats, es, rds, eas, eah, cps, cdh, rhuc, lth, rcs, eas2, rfs2, eh1s); the bill number still ends at the first letter. Dev re-run 2 and the production re-run hydrated it |
| 0ec6a90 `test(ingest): order menu-guard runs by distinct start instants` | `just check` during the runs: two P5 tests ran twice on one frozen instant and read the rows back by `started_at`, so their order was the database's choice (a flaky test, not a data defect) | The test clock moves between the runs |

Everything else the runs showed is either expected (§5) or below.

### 7.2 Follow-ups for the orchestrator to card

1. **Senate: a vote that keeps failing after its hold expires.** P1 caps a hold at 7 days; after that, a vote that
   was never stored is retried only by a full pass or by a menu change that lists it again. The latest session
   gets a weekly full pass, but a closed session (119-1 now, 119-2 after Jan 3, 2027) never does, there is no
   `--refresh` flag on `ingest federal` to force one, and QA's latest-run checks forget the failure once a later run
   succeeds. Proposal: a `--refresh` flag for the Senate step and a QA count of menu entries with no stored vote.
   It did not happen in this backfill (no Senate vote failed).
2. **`.claude/dumps/` is not gitignored** on main; the dump was not added to git. Proposal: add `.claude/dumps/`
   to `.gitignore`.
3. **Congress.gov pacing.** The key's real limit is 20,000/h; the client paces 5,000/h per process, and hydration
   ran at that pace (13,100 requests in 2 h 41 min, 1.36/s). Requests are sequential and answer in ≈ 0.5 s, so a
   per-host override for backfills would bring it to ≈ 1.8 h, and more only with concurrent requests. The steady
   state does not need it; worth deciding before the 120th Congress backfill in January.
4. **Bulk then API rewrites every bill row once** (§2.1): the archive has no per-bill `updated_at`. Harmless (child
   sets unchanged), but the first API pass after a bulk load reports ≈ 930 `updated`; worth a sentence in M5's
   runbook so nobody reads it as churn.
5. Pre-existing on main, not touched: Biome's `useOptionalChain` warning in `packages/ingest/src/cli.ts:20`.
6. **Open States: a per-minute 429 reads as the daily quota stop** (M1-03/M1-06 behaviour, seen on production's I-4
   re-run, §6.3). Running Indiana commands back to back can exceed 10 requests per minute across processes; the
   default retry (four attempts, full jitter from 1 s) gives up within seconds, and `classifyIngestStop` reports
   exit 75 "resets at 00:00 UTC", which the runbook tells the operator to wait out. Proposal: read the 429 detail
   (`exceeded limit of 10/min` vs `250/day`, research §1) and, for the minute limit, wait for the next minute before
   retrying; until then, the runbook should say "if exit 75 comes within a minute of another Indiana command, run it
   again after a minute".

## 8. Schema revisit (M1-02 deferrals)

Measured on dev after re-run 2 (the full 119th and 2026 data, nothing partial; production holds the same rows):

| Measurement | Federal (119th) | Indiana (2026) |
|---|---:|---:|
| hydrated bills | 2,993 | 935 |
| actions per bill: average / max | 6.3 / 114 | 8.0 / 64 |
| versions per bill: average / max | 1.4 / 9 | 1.8 / 6 |
| live versions | 4,274 | 1,654 |
| tracked bills (a resolved sponsorship or a vote) / their live versions / per bill | 2,993 / 4,274 / 1.43 | 910 / 1,629 / 1.79 |

| Table | Total size | Of which `raw` |
|---|---:|---:|
| vote_positions | 22 MB | — |
| bill_actions | 18 MB | 9.0 MB |
| votes | 16 MB | 11 MB |
| bills | 12 MB | 7.0 MB |
| bill_versions | 3.6 MB | — |
| sponsorships | 2.9 MB | — |
| summaries (CRS) | 2.6 MB | — |
| ingest_runs | 96 kB | — |

`ingest_runs`: 10 scopes, at most 7 runs per scope during the backfill day, `counts` at most 738 bytes.

Recommendations (one line each for Dakota's decision at Gate 2):

1. **`bill_actions`: keep.** Bills carry actions (6–8 on average, up to 114), and M4's significance rules need their
   classifications. `raw` is half the table (9 MB for one Congress and one session); keep it until M5 prices hosted
   storage, then decide whether child rows keep raw. — Decision: ___
2. **`ingest_runs`: keep**, with S1/S2 it carries everything QA reads. Rows are small (≤ 1 KB) but their number
   follows the schedule: hourly federal (7 scopes) and daily Indiana (3) is ≈ 170 rows/day, ≈ 62,000/year.
   Recommend an M5 retention rule that keeps, per scope, every row a reader needs (the latest succeeded run, the
   latest succeeded run with a watermark, the latest full pass, the latest run with `source_modified_at`, and the
   current UTC day for the Open States meter) plus 90 days of the rest; QA's all-time Σ `votesMoved` would then cover
   90 days. — Decision: ___
3. **Summaries per version: keep M1-02's per-version design.** Tracked bills average 1.43 (federal) and 1.79
   (Indiana) live versions, below the design's threshold of 3, so summarising every version is affordable: ≈ 5,900
   summaries for this backfill's scope (4,274 + 1,629), the M3 volume to price. — Decision: ___

## 9. Production first sync

- **Target:** `justus_production` in the local Postgres container (open question 1, option (a)); never reset.
  Created empty, migrated through 0002 and seeded before the first run.
- **Indiana 2026 (the hard date, Nov 3):** done 2026-10-02 00:01–00:09 UTC with I-1, I-3 (archive
  `IN_2026_csv_2NFdQiKOB3XbFIU2jiVHB.zip`, Generated At 2026-10-01T23:07:04Z), I-4 and I-5 — the design's P-2/P-3
  plus the weekly full pass — on 561ccc0, whose Indiana code is main's. 150 legislators, 935 bills, 689 votes,
  53,732 positions, 0 unresolved.
- **Speaker check (P-4):** 0 unresolved "Mr. Speaker" positions; all 388 House "Mr. Speaker" positions are
  credited to Todd Huston, and QA's `presiding-officer` passes.
- **Federal 119th (second date, Jan 3, 2027):** done 2026-10-02 00:38–04:54 UTC (F-1…F-4 on 5acf48d), completed
  by the re-runs on a163e89 (05:10 UTC): 11 members, 1,591 roll calls (House 676, Senate 915), 2,993 bills, all
  hydrated, 0 unresolved.
- **Dumps** (plain SQL, gzip; outside the Docker volume, not in git — `.claude/dumps/` is not gitignored, follow-up 2):
  - `/Users/dakotalewallen/Projects/products/just_us/.claude/dumps/justus_production-2026-10-02-indiana.sql.gz`
    (7.7 MB), taken 00:12 UTC right after the Indiana first sync;
  - `/Users/dakotalewallen/Projects/products/just_us/.claude/dumps/justus_production-2026-10-02.sql.gz`
    (12.4 MB), taken 05:13 UTC after the full sync and both re-runs. Verified by restoring it into a scratch
    database: bills 3,928, votes 2,280, positions 61,646, actions 26,432, ingest_runs 47, migrations 3, all equal to
    the source; the scratch database was dropped.
  - Restore: `docker exec just_us_postgres createdb -U justus <db> && gzip -dc <file> | docker exec -i just_us_postgres psql -U justus -d <db>`.
- **Next (design §4.6.5):** after M1-08 merges, re-run P-3 (`--from-bulk` with the then-current archive, then
  `ingest indiana --session 2026`) and `just qa` against production, and take a new dump.

## Addendum — production re-sync of 2026-11-07 (run by Dakota)

Incremental Indiana run against `justus_production` (`DATABASE_URL=…/justus_production just ingest indiana --session 2026`),
2026-11-07 18:46 UTC: three `ingest_runs` rows, `indiana:sessions`, `indiana:people`, `indiana:bills:2026`, all
`succeeded`, about a minute end to end. No `--full` rescan appears in `ingest_runs`, so step 2 of the runbook was not
run (or produced no row); `just qa` leaves no row, so whether it ran is not recorded here.

Roster: no term was closed or opened in November (`terms` with `end_on` or `start_on` ≥ 2026-11-01: 0 and 0; 161 open
terms across 162 legislators, unchanged since October). Open States' current-members list therefore still showed the
outgoing General Assembly three days after the new members took office (2026-11-04). Repeat the incremental run after
Organization Day (2026-11-17) and check the same two counts; the outgoing members should then be marked inactive
with their terms closed, and the new members inserted with open terms.

Dump: `.claude/dumps/justus_production-2026-11-07.sql.gz` (12.8 MB, 18:48 UTC, plain SQL gzip, same format as
October's). Still only on the laptop until copied off.

## Addendum — M1-13 merged (2026-12-11)

Operational changes that supersede lines above:

- **Exit 75 means the daily quota, full stop.** A per-minute Open States 429 now waits for the next minute (61 s) and
  retries once; `OpenStatesRateLimitPersistedError` (exit 75) is raised only when the retry is also refused. §7.2
  item 6's interim advice ("run it again after a minute") no longer applies.
- **Federal full hydrations** (`--only bills --hydrate all`) take `--rate 15000` on the backfill key (`x-ratelimit-limit`
  20,000; a `--rate` above the header fails fast) and hydrate four bills at a time: the design's model says ≈ 52 min
  for the 119th Congress instead of F-4's 2 h 40 min. Record the real wall time at the next full hydration (follow-up
  card M1-16).
- **Expired Senate holds** are remedied with `ingest federal --refresh` (a full pass of the Senate menu, no `--since`
  and no retried-key narrowing), not an old `--since` date. §7.2 item 1 is closed.
- **Dumps** go through `just dump-production` (`pg_dump -Fc` into `.claude/dumps/`, owner-only, with the restore
  command and the off-laptop reminder printed), replacing the plain-SQL gzip commands in §9.
- **Two `ingest indiana` runs** on the same database: the second fails fast with `IngestAlreadyRunningError` (exit 1)
  under run-level advisory lock 0x4a55_0106 (M1-09 R1).

## Addendum — M2-14 merged (2026-12-19)

Open States attaches the wrong person id to some printed voters (seen: Rep. Blake Johnson's id on every 2026 Senate
"Johnson" row since the 2026-12-11 refresh). Ingest now rejects an upstream id whose legislator held no seat in the
vote's chamber on the vote date (a legislator's earliest known term counts as open-ended backwards) and re-resolves
the printed name within the chamber. Operator notes:

- A `--full` Indiana run re-reports `positionsChamberCorrected` and one warn line per correction for as long as
  upstream stays wrong (301 today); this is expected, not a regression.
- `just qa` has `indiana-voter-chamber-mismatch`: fail on a cross-chamber attribution, warn on a voter whose
  legislator has no terms on record (Andy Zay, 6 positions: a hydrated former member).
- **Never rebuild production from a fresh post-election sync**; restore from a dump. Fresh-sync term dates cannot
  distinguish a wrong-chamber id from a legislator who moved chambers (design §3.2a; follow-up M2-17).
