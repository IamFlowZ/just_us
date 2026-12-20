---
id: M2-20
title: Deterministic performance budgets in the shared logging tests
milestone: M2
status: done
depends_on: [M1-03]
branch: card/M2-20-perf-budgets
approvals:
  design:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19); inline spec by the orchestrator. Splits the flaky-budget item out of M1-11 so main's check is deterministic before launch."
  final:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer findings fixed; three consecutive idle checks green."
created: 2026-12-20
updated: 2026-12-20
---
## Goal
Wall-clock budgets in `packages/shared/src/logging/redaction.test.ts`, `text-normalisation.test.ts` and `create-logger.test.ts` (100–200 ms limits on quarter-mebibyte inputs, 20,000-key objects, percent-encoded floods) fail under any machine load and once even on an idle run (2026-12-20, run 1 of 2). They have been the only failing tests in roughly twenty `just check` runs this week. `main` must pass `just check` deterministically.

Design (inline): keep the algorithmic guarantees but assert them in a machine-independent way. (1) For each budget test, replace the wall-clock assertion with a complexity assertion: measure the work in operations the implementation already exposes or can expose cheaply (characters scanned, regex passes, keys visited) via an injectable counter or a `measure` hook, and assert linear bounds (e.g. ≤ k × input length). (2) Where a true timing guard is still wanted, make it relative: time a calibration loop of known cost in the same process first and assert the test body is within a multiple of it, with a generous floor; never an absolute millisecond limit. (3) Move the absolute-millisecond measurements to a `just bench-logging` script (not part of `check`) that prints a table, so the worst cases from M1-11 stay observable. (4) Remove the M1-11 card's budget item and point it here. No behaviour change to redaction or normalisation.

## Acceptance criteria
- [x] No test in `just check` asserts an absolute wall-clock duration as a performance budget (accepted deviation: `packages/db` deadline/hang guards with huge margins and comments stay); `rg 'performance.now|Date.now' packages/*/src/**/*.test.ts` finds only relative/calibrated uses with a comment.
- [x] The three files still fail when the implementation is made quadratic (prove with a planted regression in a test-only copy or a mutation test).
- [x] `just bench-logging` prints the former budgets as measurements.
- [x] Three consecutive `just check` runs on main pass with zero failures.

## Research
M1-11 card (budget item added 2026-11-07); check logs 2026-12-19/20.

## Log
- 2026-12-20 filed and started under the blanket approval; worktree `.claude/worktrees/M2-20-perf-budgets`, test db `justus_m2_20_test`.
- 2026-12-20 implementation handed back (7 commits): `WorkMeter` with a fixed operation list threaded through `normalisedViews`/`scrubStreetAddresses`/`redactLogRecord`/`redactSerializedLogLine` (default no-op, batch counts); `linear-work.ts` asserts fixed per-character limits; regex-internal work timed against a same-length linear regex pass on process CPU time (≤ 400×, 25 ms floor; CPU ratio ≈ 100 stable while wall ratio swung 96–262 under load); five planted quadratic mutations fail the same assertions; `just bench-logging`; bill-page parser checks use the same calibrated check. Three checks: green, red (two web shared-lock suites waited out 100 s while M2-13's check ran on the same Postgres), green. Known gap: a regression quadratic only within short runs costs ≈ 250 calibration passes (< 400) and the 256 KiB case hangs rather than fails. Moved to review (reviewer agent); AC4 re-run after review when Postgres is quiet.
- 2026-12-20 reviewer: request changes (two small majors under AC2): the log-hook test has no timing check so uncounted slow code (e.g. `Set` → array `.includes` in `withDistinctKeys`) passes → add the calibrated timing call; an unguarded backslash regex is caught only after ≈ 10 min at 256 KiB and never at the 999-run shape → time a 16 KiB prefix first, fail at once when work exceeds 4× the allowance, change the shape to 8,191-run × 32; keep factor 400 and the 25 ms floor (real worst case 101–123×). Minors: `LinearBoundExceededError` off the shared coded base; one exact-count test for the real scrubber; nits (casts, export `WorkMeter`, bench ratio column). AC1 reworded: db deadline guards accepted. Fix pass sent; then three idle checks on main after merge.
- 2026-12-20 fix pass done (352ea93, 3b91017, 34818a5, 483f919, 982c5ef): log-line check times as well as counts (sixth plant: array-scanning key set), 16 KiB prefix probe + immediate fail at 4× the allowance, new run shape, coded `LinearBoundExceededError`, exact-count tests, exports, bench pairing. Branch check green in 339 s. Merged to main (--no-ff); three idle checks on main started for AC4.
- 2026-12-20 AC4: three consecutive `just check` runs on main, all exit 0 end to end (node 232/266/237 s, web 77/80/78 s, web-build 182/188/183 s in parallel with web; web-check and a11y-browser green each time). Card closed. `main` is deterministic on an idle machine.
