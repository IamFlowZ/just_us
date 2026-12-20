---
id: M1-11
title: Address-redaction hardening (residuals from M1-03 fuzzing)
milestone: M1
status: backlog
depends_on: [M1-03]
branch: null
approvals:
  design: null
  final: null
created: 2026-09-27
updated: 2026-09-27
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

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-09-27 created from M1-03 fuzz residuals.
- 2026-11-07 added the load-sensitive timing budgets from the M1-12 fix pass.
- 2026-12-20 the wall-clock budget item moved to card M2-20 (deterministic budgets); the residual redaction forms stay here.
