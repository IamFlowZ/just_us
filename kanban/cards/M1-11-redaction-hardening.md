---
id: M1-11
title: Address-redaction hardening (residuals from M1-03 fuzzing)
milestone: M1
status: done
depends_on: [M1-03]
branch: card/M1-11-redaction-hardening
approvals:
  design:
    by: Dakota
    date: 2026-12-21
    note: "'consider everything approved' (2026-12-19) blanket approval; 4 residuals caught, 3 accepted and pinned by tests; title guard accepted untuned (no logger joins identifier and title); no log-line size cap."
  final:
    by: Dakota
    date: 2026-12-21
    note: "'consider everything approved' (2026-12-19) blanket approval; tester pass, reviewer approve, all minors and the pre-existing whitespace backtracking fixed; just check green."
created: 2026-09-27
updated: 2026-12-21
---
## Goal
The logger's street-address redaction is a safety net behind the structural guards (no query strings or body
previews for the Census host; the lookup CLI never logs the address). Two fuzz rounds on M1-03 closed the
realistic leaks; this card collects the residual forms and performance worst cases so they are decided, not
forgotten.

## Acceptance criteria
- [ ] Decide and document each residual: all-lowercase typeless addresses; lowercase Run/Way streets without state+ZIP; spelled-out house numbers; triple percent-encoding; military PSC/APO; cities over three words (tail leaks); an escaped line break between street and city (tail currently kept as a bare city/state/ZIP).
- [ ] Title-case strings right after a legislative prefix: measure false-positive rate on real bill titles from the 119th Congress and Indiana 2026 (after M1-04/M1-06 land) and tune the guard.
- [ ] Worst-case performance: bare-number floods (313 ms per 256 KiB) and bill-number floods (74 ms) either bounded below 100 ms or documented as acceptable with a log-line size cap.
- [ ] A property/fuzz test (deterministic seed) generating addresses from a grammar, run in `just check`.
- [ ] Location-key rule: add `zip5`, `zip4`, `zipPlus4`, `residentZip`, `postal`, `userLat`, `homeLng` and similar compound forms (M1-03 review round 2).
- [ ] geo's no-leak harness reads logs after `createLogger`'s redaction hook; build the harness logger without `hooks.streamWrite` and assert each line is unchanged by `redactSerializedLogLine`, so the tests prove the controls, not the safety net (M1-07 review). Also: first Ctrl-C after the Census answered should exit 130; move the `just`-spawning quoting test to integration tier; add a 2026-11-04T04:30Z handover-date case; use `MAX_RECENT_ACTIVITY_LIMIT` in messages; record fixtures to a temp dir before checking.

- [ ] (Added 2026-11-07 from the M1-12 fix pass.) The wall-clock performance budgets in `packages/shared/src/logging/redaction.test.ts` ("redacts every address in a percent-encoded quarter-mebibyte line within budget", 537 ms observed against its budget under load), `text-normalisation.test.ts` and `create-logger.test.ts` fail under machine load (4–6 failures per run with `tsc` alongside; also failed in the October baseline). Replace timing assertions with counted work (iterations, allocations, or an operation count) so the budget is deterministic.

## Research
Tester rounds 1–2 and fix passes 1–2 on card M1-03 (see that card's Test report and Fix pass sections).

2026-12-21 `docs/research/M1-11-redaction-residuals.md`: every residual form is uncaught today (two partial); title false positives 12/3,928 (0.31%) and only in the `identifier + ' ' + title` form ("Main Street … Act", "Dr." honorifics); none of the compound location keys match; the geo harness logs through the redaction hook; `fast-check` not in the lockfile, a seeded LCG exists in `text-normalisation.test.ts`; of the geo sub-items only the 04:30Z case is done.

## Design
`docs/design/M1-11-redaction-hardening.md` (2026-12-21): per-residual decision table (caught: lowercase typeless street with comma-set city + state + ZIP, spelled-out numbers with distinctive street types, military APO/FPO/DPO, 4–5-word cities and escaped line breaks under state + ZIP confirmation; accepted: lowercase Run/Way, triple encoding, unconfirmed tails); case-sensitive `LOCATION_KEY_PATTERN` with the compound keys plus `addr` and `coordinate`; `createUnredactedLogger` test helper and `findSafetyNetChanges` for the geo harness, `isLocationKey` imported not duplicated; seeded fuzz test (seed 20_261_221, 2,000 addresses + 1,000 innocent lines, six encodings, linear work, idempotence) with a corrected 32-bit LCG helper; geo leftovers (`GEO_LOOKUP_INTERRUPTED` exit 130, quoting test to integration tier, `MAX_RECENT_ACTIVITY_LIMIT`, fixtures via temp dir).

## Implementation log
2026-12-21 ten commits on `card/M1-11-redaction-hardening`: residual rules + compound location keys (`redaction.ts`), residual-decision, bill-title (fixture of 1,414 public titles from dev, counts pinned at 6/18) and seeded fuzz tests, exact 32-bit LCG helper, `createUnredactedLogger` + `findSafetyNetChanges`, geo harness reads logs before the hook, Ctrl-C after Census → exit 130 (`GEO_LOOKUP_INTERRUPTED`), `MAX_RECENT_ACTIVITY_LIMIT` in messages, quoting test to integration tier, fixtures via temp dir (`fixture-commit-plan.ts`). `just check` exit 0 first run (node 7,708, web 2,448, web-build 71). Bench rows all within budget (worst: adversarial street shapes 148 ms / 79× calib). No dependency. Deviations: Ctrl-C unit test aborts after the 2020 answer resolves; integration test detects the first recent-activity query via a Proxy; one old vector now expects the escaped-break tail gone.

## Test report

## Review
2026-12-21 reviewer: approve, minors all fixed in the final pass (cbb4a77, 9bf7457, d084b0e): domain count nouns and more units, lowercase spelled numbers need a capitalised street or state + ZIP, fuzz innocents from the pinned classification, and the quadratic whitespace backtracking (ZIP/country breaks `\s*,?\s*` → `\s*(?:,\s*)?`) 886 ms → 1.5 ms on 16 Ki spaces with linear-work tests and bench rows. `just check` exit 0 (node 7,838, web 2,449, web-build 71).

## Log
- 2026-09-27 created from M1-03 fuzz residuals.
- 2026-11-07 added the load-sensitive timing budgets from the M1-12 fix pass.
- 2026-12-20 the wall-clock budget item moved to card M2-20 (deterministic budgets); the residual redaction forms stay here.
- 2026-12-21 moved to research: Dakota (2026-12-21, launch questions file) chose to run the hardening cards now.
- 2026-12-21 research handed back; moved to design (designer agent). Orchestrator decisions: no new dependency, the fuzz test uses the existing seeded LCG and a grammar; the harness assertion is scoped to lines where no key was dropped; the designer traces whether `identifier + title` is ever logged as one string before tuning the prefix guard.
- 2026-12-21 design handed back and approved under the blanket; worktree `.claude/worktrees/M1-11-redaction-hardening`, test db `justus_m1_11_test`; implementer started.
- 2026-12-21 implementation handed back; trailers normalised; moved to testing (tester agent).
- 2026-12-21 tester: PASS (598ad10, 102 tests), all six ACs hold, mutation checks fail as expected. One minor defect: the lowercase-typeless rule eats timing/progress lines (`fetched 7 pages, ok, in 20500 ms` loses words); fix pass sent (unit token after the ZIP and a count-noun stoplist exclude them). Accepted and pinned: "One Hundred St. Louis fans" and `postalWorker` dropped as a key.
- 2026-12-21 fix pass done (339bec5): `MEASUREMENT_UNITS` lookahead and `LOG_COUNT_NOUNS` stoplist on the lowercase branch only; all tester examples pinned as kept; the design's named false positive no longer occurs; remaining cost `took 7 tries, ok, in 20500`. `just check` exit 0 (node 7,823, web 2,449, web-build 71); bench within budget. Design amendment committed on main. Moved to review (reviewer agent).
- 2026-12-21 reviewer: APPROVE, minors (stoplist lacks domain nouns and checks only the first word; unit list short; lowercase spelled-number rule eats prose like "found one district in St. Joseph County"; fuzz innocent titles chosen circularly) and one pre-existing major found by probe: quadratic backtracking on a whitespace run after an address (16,000 spaces → 0.8 s, same on main). Final pass sent with all of it, incl. the whitespace fix under AC3.
- 2026-12-21 final pass done; merged into main as a89e1e5 (`--no-ff`); branch and worktree removed; `justus_m1_11_test` dropped; main check queued.
