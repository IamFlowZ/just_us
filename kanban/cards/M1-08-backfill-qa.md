---
id: M1-08
title: Backfill 2026 Indiana session and 119th Congress; QA report
milestone: M1
status: design
depends_on: [M1-04, M1-05, M1-06, M1-07]
branch: null
approvals:
  design: null
  final: null
created: 2026-09-26
updated: 2026-09-26
---
## Goal
Run the pipeline end to end against real sources, ship `just qa`, fix what it surfaces, and record
the numbers so later runs have a baseline.

## Acceptance criteria
- [ ] Indiana 2026: 150 legislators; ~742 bills plus resolutions; every floor roll call with positions; unresolved voter names listed and below an agreed threshold.
- [ ] 119th Congress: 11 members; all sponsored/cosponsored bills; House and Senate roll calls for sessions 1 and 2 with Indiana positions; votes-without-bills counted (expected for the Senate).
- [ ] `just qa` prints per-table counts (live and `removed_at`-marked, per docs/design/M1-10-soft-deletes.md §4.7), unresolved voters/sponsors, bills without versions, partial (unhydrated) bills, watermarks per scope, and the latest source update seen.
- [ ] Re-running every ingest command is a no-op (row counts and ids unchanged) and completes within quotas.
- [ ] Results committed to `docs/research/backfill-2026-09.md`.
- [ ] Schema decisions deferred from M1-02 (bill_actions, ingest_runs, summaries-per-version) revisited with data in hand.
- [ ] Re-check `ingest federal`, `ingest indiana`, `qa` and `board` through `just` after the positional-arguments change (`"$@"`): quoted multi-word arguments now arrive as one argv word (M1-07 review). Wire M1-05's `runSenateVotesStep` into M1-04's `SenateVotesStep` seam; consolidate the `TODO(M1-08)` support helpers in `federal/senate/support/` and `indiana/support/` into `common/`; export the ingest public surface from `packages/ingest/src/index.ts`.

- [ ] Senate step: run the crosswalk once, then sessions newest-first; map its counts to `FederalRunCounts`; QA lists identifier conflicts; decide how a permanently failing vote stops pinning the watermark (M1-05 review).

- [ ] Federal watermark policy: cap how old a hold can get (a bill that always fails must not grow the feed window forever); withdrawn items in cosponsored lists must not force-refresh bills every run (`federal-reader.ts:220`) (M1-04 review).
- [ ] QA counts vote positions only under live votes (re-keyed Indiana votes leave live positions under removed parents); consolidate `indiana/support/ingest-run-log.ts` (M1-06 review).

- [ ] Senate menu-loss guard: a recurring refusal must not freeze the session — add CLI overrides (`--max-vanished`, `--allow-stale-menu`) or fall back to a non-marking incremental plan after a refusal; store the menu's own Last-Modified per scope so `stale-menu` compares like with like (M1-05 review round 2).

- [ ] QA: read `ingest_runs.removed` knowing it includes one-time cosponsor re-keys; count Clerk-sourced votes (`source_updated_at is null`) and back off if non-trivial; move `DRY_RUN_SESSION_ID` to `common/` (defined in both M1-04 and M1-05); make thrown item-class Clerk failures stop the probe (M1-04 review round 2). Add the 3-run `:undated` → dated cosponsor transition test.

- [ ] **Hard date:** the production Indiana 2026 first sync runs before Nov 4, 2026 (after that every seat dates from 2026-11-04 and every 2026 "Mr. Speaker" stays undetermined). QA: flag more than one legislator credited as "Mr. Speaker" per session and chamber; failure counts per kind; warn when a vote moves between bills (M1-06 review round 2).

## Research
Research is complete in the four ingest cards' reviews and the data-source reports. Inputs for the design: every
`TODO(M1-08)` under `packages/ingest/src/federal/senate/support/` and `indiana/support/`; M1-04's `SenateVotesStep`
seam in `federal/senate-step.ts`; M1-05's `runSenateVotesStep`; the follow-up list above (wiring, consolidation,
QA contents, guard overrides, Clerk backoff, re-key accounting, position counts under live votes, Speaker checks,
positional-argument re-check); `docs/design/M1-10-soft-deletes.md` §4.7 for the QA read paths. Hard date: the
production Indiana first sync before Nov 4, 2026.

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-09-26 created.
- 2026-09-30 M1-04..07 merged; moved to design (designer agent).
