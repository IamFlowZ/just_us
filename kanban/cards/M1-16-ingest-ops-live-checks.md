---
id: M1-16
title: "Ingest ops live checks: --rate 15000 timing and cross-process Indiana lock"
milestone: M1
status: backlog
depends_on: [M1-13]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-11
updated: 2026-12-11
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

## Log
- 2026-12-11 filed at M1-13 merge.
- 2026-12-20 added from the M2-18 review: thread the run's AbortSignal into each ingest step's item loop so a lost run lock marks the in-flight `ingest_runs` row failed (today only the process exit code and stderr carry `INGEST_RUN_LOCK_LOST`).
- 2026-12-21 from the M2-17 review: `run-term-history.ts` also ignores the lost-lock signal mid-run (writes continue, run row says succeeded, exit 1); cover both Indiana commands when threading the AbortSignal.
