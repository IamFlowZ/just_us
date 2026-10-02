---
id: M1-08
title: Backfill 2026 Indiana session and 119th Congress; QA report
milestone: M1
status: done
depends_on: [M1-04, M1-05, M1-06, M1-07]
branch: card/M1-08-backfill-qa
approvals:
  design:
    by: Dakota
    date: 2026-10-01
    note: "'yes and yes. start 8' — option (a) justus_production in the local Postgres with pg_dump copies; pass bar accepted (Indiana positions ≤ 0.5%, no unresolved name on > 10 votes; Indiana sponsorships ≤ 0.5%; zero unresolved federal)."
  final:
    by: Dakota
    date: 2026-10-02
    note: "'08 is good' — after verifying QA, lookup, and the report. Squash-merged to main by the orchestrator."
created: 2026-09-26
updated: 2026-09-26
---
## Goal
Run the pipeline end to end against real sources, ship `just qa`, fix what it surfaces, and record
the numbers so later runs have a baseline.

## Acceptance criteria
- [x] Indiana 2026: 150 legislators; ~742 bills plus resolutions; every floor roll call with positions; unresolved voter names listed and below an agreed threshold.
- [x] 119th Congress: 11 members; all sponsored/cosponsored bills; House and Senate roll calls for sessions 1 and 2 with Indiana positions; votes-without-bills counted (expected for the Senate).
- [x] `just qa` prints per-table counts (live and `removed_at`-marked, per docs/design/M1-10-soft-deletes.md §4.7), unresolved voters/sponsors, bills without versions, partial (unhydrated) bills, watermarks per scope, and the latest source update seen.
- [x] Re-running every ingest command is a no-op (row counts and ids unchanged) and completes within quotas.
- [x] Results committed to `docs/research/backfill-2026-10.md` (renamed: the runs happened in October).
- [x] Schema decisions deferred from M1-02 (bill_actions, ingest_runs, summaries-per-version) revisited with data in hand.
- [x] Re-check `ingest federal`, `ingest indiana`, `qa` and `board` through `just` after the positional-arguments change (`"$@"`): quoted multi-word arguments now arrive as one argv word (M1-07 review). Wire M1-05's `runSenateVotesStep` into M1-04's `SenateVotesStep` seam; consolidate the `TODO(M1-08)` support helpers in `federal/senate/support/` and `indiana/support/` into `common/`; export the ingest public surface from `packages/ingest/src/index.ts`.

- [x] Senate step: run the crosswalk once, then sessions newest-first; map its counts to `FederalRunCounts`; QA lists identifier conflicts; decide how a permanently failing vote stops pinning the watermark (M1-05 review).

- [x] Federal watermark policy: cap how old a hold can get (a bill that always fails must not grow the feed window forever); withdrawn items in cosponsored lists must not force-refresh bills every run (`federal-reader.ts:220`) (M1-04 review).
- [x] QA counts vote positions only under live votes (re-keyed Indiana votes leave live positions under removed parents); consolidate `indiana/support/ingest-run-log.ts` (M1-06 review).

- [x] Senate menu-loss guard: a recurring refusal must not freeze the session — add CLI overrides (`--max-vanished`, `--allow-stale-menu`) or fall back to a non-marking incremental plan after a refusal; store the menu's own Last-Modified per scope so `stale-menu` compares like with like (M1-05 review round 2).

- [x] QA: read `ingest_runs.removed` knowing it includes one-time cosponsor re-keys; count Clerk-sourced votes (`source_updated_at is null`) and back off if non-trivial; move `DRY_RUN_SESSION_ID` to `common/` (defined in both M1-04 and M1-05); make thrown item-class Clerk failures stop the probe (M1-04 review round 2). Add the 3-run `:undated` → dated cosponsor transition test.

- [x] **Hard date:** the production Indiana 2026 first sync runs before Nov 4, 2026 (after that every seat dates from 2026-11-04 and every 2026 "Mr. Speaker" stays undetermined). QA: flag more than one legislator credited as "Mr. Speaker" per session and chamber; failure counts per kind; warn when a vote moves between bills (M1-06 review round 2).

## Research
Research is complete in the four ingest cards' reviews and the data-source reports. Inputs for the design: every
`TODO(M1-08)` under `packages/ingest/src/federal/senate/support/` and `indiana/support/`; M1-04's `SenateVotesStep`
seam in `federal/senate-step.ts`; M1-05's `runSenateVotesStep`; the follow-up list above (wiring, consolidation,
QA contents, guard overrides, Clerk backoff, re-key accounting, position counts under live votes, Speaker checks,
positional-argument re-check); `docs/design/M1-10-soft-deletes.md` §4.7 for the QA read paths. Hard date: the
production Indiana first sync before Nov 4, 2026.

## Design
`docs/design/M1-08-backfill-qa.md` (designer hand-back, 2026-09-30):
- Senate wiring: adapter `senateVotesStep` (`federal/senate/senate-votes-federal-step.ts`) builds deps from the seam
  context and calls `runSenateVotesForCongress` (crosswalk once, sessions newest-first, inside the federal lock,
  `since`/`dryRun` passed, reports padded to `FederalRunCounts`); the not-wired stub is deleted.
- Menu guard: `findMenuLoss` returns a refusal; the run falls back to a non-marking incremental plan, succeeds with a
  non-null `since`, records one `menu-lost-votes` failed item (exit 3); flags `--max-vanished`, `--allow-stale-menu`;
  `stale-menu` compares against the last trusted menu's Last-Modified.
- Schema: S1 adds `ingest_runs.source_modified_at timestamptz` (additive migration 0002; Senate menu Last-Modified,
  Open States `latest_bill_update`); S2 optional `counts` keys `failedByKind`, `holdsExpired`, `votesMoved`.
- Policies: 7-day watermark hold cap (federal, Senate, Indiana); withdrawn cosponsorships count as known pairs; the
  Clerk probe stops at the first failed roll; Clerk backoff only if QA shows > 25 Clerk-sourced votes in a session;
  vote moves logged and counted; the 3-run `:undated` → dated test.
- `just qa`: one read-only repeatable-read snapshot; 19 checks with thresholds; text or `--json`; exit 0/1/2/3;
  per-table digests prove the re-run no-op.
- Runbook: Indiana bulk-first (~65 of 250 requests); federal members → votes → bills → `--hydrate all` (~15,300
  Congress.gov requests, ~3.1 h). Production Indiana sync: target Oct 16, hard stop Nov 3. Federal 119th sync
  before Jan 3, 2027.
- Consolidation decisions: `abandonStaleRuns` prefix matching; null watermarks skipped; M1-04's `SourceDataError` +
  optional `invariant`; each source keeps its own content hash; federal-only helpers stay under `federal/`, only
  cross-source helpers move to `common/`; M1-04's session upsert; M1-05's 2,000-char error bound; one
  `DRY_RUN_SESSION_ID` in `common/dry-run.ts`. No justfile changes (each recipe verified through `just` 1.58 with an
  argv printer; a test replaces the manual check); no `just backfill` recipe (§4.6.7). No new dependencies.

**Open questions for Dakota** (orchestrator's recommendation in brackets):
1. Where does the production Indiana first sync run before Nov 4 (target Oct 16)? (a) a `justus_production`
   database in the local Postgres container synced from `main` now, with a `pg_dump` kept outside the Docker volume
   after each sync, restored into the hosted database in M5; (b) provision hosted Postgres now; (c) the dev database
   `justus` as source of truth until M5. [(a). Lowest risk for the date; keep a copy of each dump off the laptop too.]
2. Pass bar for the backfill: unresolved Indiana positions ≤ 0.5% with no unresolved name on more than 10 votes;
   unresolved Indiana sponsorships ≤ 0.5%; zero unresolved federal positions and sponsorships. [Accept.]

## Implementation log
Implementer (opus, 2026-10-02), 14 commits on `card/M1-08-backfill-qa`; `just check` 4,543 green / 1 skipped.
db: migration `0002_ingest_runs_source_modified_at` (zero-diff). common: `dry-run`, `tracked-state`,
`motion-kind`, `content-hash`, `errors` (+`invariant`), `failure-kinds`, `process-item`, `watermark` (7-day hold
cap), `ingest-run-store`, `ingest-run-requests`, `item-results`; 18 duplicate support files deleted; federal-only
helpers stay under `federal/`. federal: `senate/senate-votes-federal-step.ts` (crosswalk once, sessions newest-
first), menu-guard refusal as a typed result + non-marking fallback, `--max-vanished`/`--allow-stale-menu`, Clerk
probe stop, cosponsored-list reader change, `congress-session.ts`; real-data fixes in `govinfo.ts`, bill schemas and
the detail mapper (GPO version codes `eas2`/`rfs2`/`eh1s`; actions without text). indiana: shared run store, vote
moves, failure kinds, `source_modified_at`. qa: `qa/*`, `commands/qa.ts` (`just qa [--json]`, exit 0/3/2/1);
`index.ts` exports; `tools/justfile-arguments.integration.test.ts`; `docs/research/backfill-2026-10.md`.
**Backfill (both databases identical):** 3,928 bills (2,993 federal all hydrated, 935 Indiana), 2,280 votes,
61,646 positions, 26,432 actions, 5,928 versions, 8,339 sponsorships, 1,386 CRS summaries, 162 legislators. Every
comparison against the sources exact (150 legislators, 935 bills, 689 roll calls, 53,732 positions; House 362/314,
Senate 659/256; Baird 15/242, Young 65/251). **Pass bar met, 0 unresolved names.** Quotas: Open States 79 (Oct 1)
+ 211/250 (Oct 2) across both databases; Congress.gov ≈ 16,100 per database, never below 10,566/20,000 remaining.
Durations: Indiana 8–15 min; federal 3 h 50 (dev) / 4 h 15 (prod), hydration ≈ 2 h 42. Re-run proof: second re-run
on final code left every table digest identical. Dumps (off git): `.claude/dumps/justus_production-2026-10-02.sql.gz`
(12.4 MB, restore-verified) and `-indiana.sql.gz` (7.7 MB). Deviations: results file dated 2026-10; S1 schema-doc
line applied by the orchestrator; QA fields `partialLinked`/`indianaDate` beyond the design; production Indiana ran
on 561ccc0 (main's Indiana code + 0002); dev/prod federal runs overlapped; gzipped SQL dumps instead of `-Fc`; no
Clerk backoff (0 Clerk-sourced votes). Follow-ups: Open States per-minute 429 reported as the daily-quota stop when
Indiana commands run back to back; closed Senate sessions never get a full pass and there is no `--refresh`;
`.claude/dumps/` gitignored (done); Congress.gov key allows 20,000/h while the client paces 5,000/h.

## Test report
Tester (2026-10-02, commits dad7988…588e35d): **ready for review**, no blocker or major. `just check` 342 files /
4,814 tests green, 1 skipped (baseline 4,543); 271 tests in 20 files + `qa/testing/acceptance-world.ts`. Independent
read-only verification (`default_transaction_read_only=on`): dev and production agree and match the report on every
table (bills 3,928 = 2,993 federal + 935 Indiana; votes 2,280; positions 61,646; actions 26,432; versions 5,928;
sponsorships 8,339; summaries 1,386; legislators 162); natural-key digests of all 12 data tables identical across
the two databases; unresolved Indiana positions 0/53,732 and sponsorships 0/4,885; unresolved federal positions
0/7,914 and sponsorships 0/3,454; no partial federal bills; no `removed_at` rows; votes without bills = 7 House
procedural + 458 Senate nominations/cloture; roll numbers contiguous; QA's runs section equals independent SQL;
`just qa` exits 0 on both with 19 checks (18 pass, 1 expected warn) and stable digests; migration 0002 applied,
zero-diff. Mutation check: 48 mutants across guard plumbing, hold boundaries, QA SQL and exit codes, all killed.
Limits honoured: zero Open States requests (counters unchanged at 211/250), no Congress.gov/senate.gov calls, no
production writes (table digests and Postgres write counters identical before/after); live dry runs skipped because
both would call sources, replaced by an offline fixture replay in a read-only session. Defects: (1) minor — after a
Senate hold expires, a never-stored vote is retried only by the latest session's weekly full pass; a closed session
has no operator remedy (no `--refresh`; `--since` meets a 304); design P1 overstates "retried on every run";
(2) minor — AC names `backfill-2026-09.md`, file is `-10.md` (AC amended by the orchestrator); (3) cosmetic —
269/53,732 renders "0.50%" as FAIL against "≤ 0.50%"; (4) info — dry runs cannot evidence a bills no-op because
hydrated bills always report `updated`. Gaps: live source totals not re-verified; two policy tests are the
implementer's only; no QA-vs-writer concurrency test.

## Review
Reviewer round 1 (2026-10-02): **REQUEST CHANGES** (one major, small fix). `just check` 4,814 green; Biome baseline;
drizzle-kit zero-diff; lockfile unchanged; worktrees clean; no raw SQL, keys or addresses.
1. **major** `federal/senate/senate-votes-session.ts:365-369` (+ hold cap `:524`): the menu request always sends
   If-Modified-Since = last watermark, even with `--since`; a historical vote's hold is already > 7 days old so it
   expires on the first run. Scenario: fresh load of 119-1, one vote fails with `HttpRetryExhausted`, `holdsExpired 1`,
   watermark moves to the menu's Last-Modified, every later run gets 304, the vote never reappears; 119-1 never gets a
   full pass (not the latest session), `refresh` isn't exposed, QA reads only the latest run so `failed-items` passes
   again. Breaks design P1 ("retried on every run") and A14. Exposure today nil (0 failures in both databases). Fix:
   with `--since`, fetch the menu without If-Modified-Since; integration test fail → hold expires → 304 run →
   `--since` run inserts the vote; correct P1/A14 text.
2. **minor** `common/ingest-run-store.ts:57-61`: JSDoc claims scopes are prefix-free, but `indiana:bills:2018` is a
   prefix of `indiana:bills:2018ss1`; Indiana abandonment (M1-09) must match exactly.
3. nit `qa/evaluate-qa-checks.ts:30-31,73`: comparison correct (0.5006% fails), rendering ambiguous → three decimals.
4. nits: `partitionAndLogHolds` documented pure but logs; `isMotionKind` and `populateFederal` unused;
   `tools/justfile-recipes…test.ts:167` hard-codes the production URL (printed only; use a dummy).
Verified: consolidation equivalences; crosswalk once then 119-2, 119-1 inside the advisory lock; `since`/`dryRun`/flags
forwarded; padding drops only `relinked`; Senate failure exits 1, refused menu exits 3; refusal leaves the last full
pass and `source_modified_at` unchanged; QA uses one `repeatable read, read only` transaction with `notRemoved`
everywhere incl. through removed votes, deterministic digests, exit 0/1/2/3; production rows match the report incl.
the 561ccc0 Indiana runs; dumps exist and are gitignored; no code reads `PRODUCTION_DATABASE_URL`; production
`just qa` exits 0 (18 pass, 1 explained warn). AC1–AC13 met except AC8/AC9 pending finding 1. Follow-ups: M1-12 —
QA record/alert when a hold expires (QA forgets after one run) and a Senate `--refresh`; M1-09 — exact scope matching
for Indiana abandonment; new cards — Open States per-minute 429 reported as the daily stop; Congress.gov pacing
5,000/h vs the key's 20,000/h. **Dakota: confirm a dump copy is off the laptop.**

Fix pass (2026-10-02; c421c47, f5c5df6, 8033f7a, def21a9): an explicit `--since` fetches the Senate menu
unconditionally (other incremental runs stay conditional); 4 unit + 2 step tests (119-2 hold expiring after 7 days;
fresh 119-1 load expiring at once; a 304 run stores nothing, a `--since` run loads the vote; both failed on the old
code). Store JSDoc states the real prefix contract with a boundary test. Ratios print three decimals. All four nits
taken (`populateFederal` private). 4,814 → 4,821 green. Design wording corrected by the orchestrator (addendum).

Reviewer round 2 (2026-10-02): **APPROVE.** 4,821 green / 1 skipped; Biome baseline; lockfile unchanged; clean tree;
hand-read diff shows no new SQL or secrets. Round-1 major fixed and verified: a `--since` run never marks (incremental
plan, `keepVoteNumbers` null), still one menu request per session at 2 req/s, `source_modified_at` written from a
trusted 200 as for any incremental 200, the planner covers every unstored vote plus known votes in the window, a
`--since` run never counts as the weekly full pass (non-null `since`), a second failure expires immediately and is
logged and counted; flag plumbing covered by `federal-options.senate-flags` and `senate-step-policies` tests. Minor
and nits fixed. New nits (→ M1-13 unless trivially folded later): `plan-vote-fetches.ts:72-74` JSDoc names a
non-existent `assertMenuKeepsStoredVotes`; a policies test title misleads (at START+20d the full pass, not `--since`,
re-covers the vote) and no seam test asserts `ifModifiedSince: null` under `--since`; three decimals can still render
0.5004% as "0.500%" beside FAIL. Follow-ups: M1-13 — QA's `--since` hint should suggest a recent date (an old date also
re-fetches House votes) or a per-session Senate `--refresh`; addendum wording — stale-run abandonment is also called
with `federal:` and `federal:identifiers`, not only Senate scopes (corrected below).

## Log
- 2026-09-26 created.
- 2026-09-30 M1-04..07 merged; moved to design (designer agent).
- 2026-09-30 design delivered; moved to design-approval (gate 1).
- 2026-10-01 Dakota approved the design (option a, pass bar accepted); moved to implementation on branch card/M1-08-backfill-qa.
- 2026-10-02 implementation + backfill complete (pass bar met; 4,543 green); moved to testing (tester agent).
- 2026-10-02 tester: ready for review (4,814 green, counts verified independently on both databases); moved to review (reviewer agent).
- 2026-10-02 reviewer round 1: REQUEST CHANGES (lost-vote path under --since); looped back for a fix pass; re-review follows.
- 2026-10-02 fix pass landed (4,821 green); design addendum applied; moved to review round 2.
- 2026-10-02 reviewer round 2: APPROVE; moved to final-approval (gate 2). Milestone 1's last card.
- 2026-10-02 Dakota approved at gate 2; squash-merged to main; worktree removed; done. Milestone 1 main line complete.
