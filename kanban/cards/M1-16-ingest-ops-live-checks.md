---
id: M1-16
title: "Ingest ops live checks: --rate 15000 timing and cross-process Indiana lock"
milestone: M1
status: implementation
depends_on: [M1-13]
branch: card/M1-16-ingest-lock-signal
approvals:
  design:
    by: Dakota
    date: 2026-12-22
    note: "'consider everything approved' (2026-12-19) blanket approval; inline design by the orchestrator for the code items; the --rate 15000 timing stays dated (January 2027)."
  final:
    by: Dakota
    date: 2026-12-22
    note: "'consider everything approved' (2026-12-19) blanket approval for items 1–2; tester two majors fixed; reviewer approve with fixes, six fixes applied. Item 3 (the --rate 15000 timing) is an operator step in January 2027."
created: 2026-12-11
updated: 2026-12-22
---
## Goal
Two things M1-13 could only model or test in-process. (1) Record the wall time of a real full hydration with
`ingest federal --only bills --hydrate all --rate 15000` against the design's ≈ 52 min model (M1-13 design §4.4); the
natural moment is the 120th Congress backfill after 2027-01-03. (2) Prove the Indiana run-level advisory lock across OS
processes: start two `just ingest indiana --session 2027` commands at once and show the second exits 1 with
`IngestAlreadyRunningError` while the first finishes normally (M1-13's test runs both in one process).

Process: Operator check + a small acceptance test; no design stage.

## Acceptance criteria
- [ ] The measured `--rate 15000` wall time and request count are recorded in `docs/research/backfill-2026-10.md` (or the 120th Congress backfill document) next to F-4's 2 h 40 min.
- [ ] An acceptance test (or a recorded operator check with the two command outputs) shows the second OS process fails fast with exit 1 and `IngestAlreadyRunningError`, and the first run's `ingest_runs` row succeeds.

## Research
M1-13 card, tester gaps (2026-12-08): "no live `--rate 15000` timing; concurrent Indiana runs in-process, not OS processes." Design `docs/design/M1-13-ingest-ops-followups.md` §4.4 and §8.5.2.

## Design
Inline (2026-12-22): (1) thread the run lock's AbortSignal (M2-18 `INGEST_RUN_LOCK_LOST`) into every Indiana step's item loop (`ingest indiana` sessions/people/bills and `ingest indiana-term-history` per-legislator writes) so a lost lock stops work at the next item, marks the in-flight `ingest_runs` row `failed` with the lock-lost error, and exits with the existing code; the federal command gets the same treatment if its loops lack it. (2) Cross-process lock acceptance test: an integration test spawns two `ingest indiana --session 2027` child processes against the test database with a recorded-fixture transport (no live Open States requests), asserts the second exits 1 with `IngestAlreadyRunningError` and the first's run row succeeds. (3) The `--rate 15000` wall-time measurement is recorded in January after the 120th Congress convenes (operator step, stays on this card).

## Log
- 2026-12-11 filed at M1-13 merge.
- 2026-12-20 added from the M2-18 review: thread the run's AbortSignal into each ingest step's item loop so a lost run lock marks the in-flight `ingest_runs` row failed (today only the process exit code and stderr carry `INGEST_RUN_LOCK_LOST`).
- 2026-12-21 from the M2-17 review: `run-term-history.ts` also ignores the lost-lock signal mid-run (writes continue, run row says succeeded, exit 1); cover both Indiana commands when threading the AbortSignal.
- 2026-12-22 moved to implementation (items 1–2); worktree `.claude/worktrees/M1-16-ingest-lock-signal`, test db `justus_m1_16_test`.
- 2026-12-22 items 1–2 implemented (997710f..b47a14d): `throwIfRunLockLost` helper threaded through indiana (per step/person/bill/batch), term-history (per fetch/write) and federal (per item, loops stop); in-flight run → failed `INGEST_RUN_LOCK_LOST`, partial counts kept, no watermark; cross-process CLI test with a test-only replay-fetch preload (`--import`, `JUST_US_TEST_REPLAY_DIRECTORY`, gate file), ~43 s. People step now records partial counts on a stop. check exit 0 (8,178). Moved to testing.
- 2026-12-22 testing: two majors. D1 federal `runStep`/crosswalk finalise a `succeeded` row + watermark when the lock is lost after the last item (only `processItem` checks); D2 cross-process test races `waitForRunLock` vs the sessions `running` row (2 of 7 runs under load). Indiana side passed all attacks; duration 38–45 s. Back to implementation for the fix pass.
- 2026-12-22 fix pass (9166e7c D1, d8f3bcb D2): post-execute lock check before every `succeeded` finish (federal runStep, crosswalk, Senate session, between steps; Indiana sessions/people/bills/term-history audited and given the same); cross-process test waits for the sessions `running` row. The tester's failing tests pass unchanged; check exit 0 (8,188). Moved to review.
- 2026-12-22 review: approve with fixes (no majors): federal member deactivation unguarded, Senate "no menu yet" success unguarded, crosswalk failed row loses counts, people failedByKind sum, kill helper restricted to `%_test` databases, two return types. Fix pass sent.
- 2026-12-22 review fixes (9a5d36e, abd99a3, 4fbf375, 4e0f3dc) applied, check exit 0 (8,191 / 2,631 / 72). Items 1–2 merged --no-ff; worktree, branch, test db removed. Card stays in implementation for item 3 only: measure `ingest federal --rate 15000` wall time after 2027-01-03 (120th Congress) and record it here (dated, operator step). Note: the cross-process test uses `--session 2026` with recorded fixtures (no 2027 pages were recorded).
- 2026-12-22 partial measurement for item 3 from staging: `ingest federal --hydrate --rate 2000` refreshes ≈ 320 bills/h (1,117 bills in 3.5 h, ≈ 5–6 requests per bill); a full refresh of the 3,190 tracked 119th-Congress bills ≈ 9–10 h at 2,000/h, ≈ 4 h at 4,500/h. The January run should confirm the steady-state hourly volume after the 120th Congress convenes.
