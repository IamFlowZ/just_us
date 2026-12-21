---
id: M1-15
title: Strip request query strings from network-failure messages for private hosts
milestone: M1
status: done
depends_on: [M1-12]
branch: card/M1-15-query-stripping
approvals:
  design:
    by: Dakota
    date: 2026-12-21
    note: "'consider everything approved' (2026-12-19) blanket approval; both judgement calls (JustUsErrors keep identity at top level; values ≥ 3 chars withheld) taken as designed."
  final:
    by: Dakota
    date: 2026-12-21
    note: "'consider everything approved' (2026-12-19) blanket approval; tester defects and all reviewer minors fixed; just check green first run."
created: 2026-10-03
updated: 2026-12-21
---
## Goal
A transport error whose message embeds the request URL would put a geocoder query (an address, or the point on the
coordinates path) on stderr and in the log. Node 24's undici names only host:port today (pinned by an M1-14 loopback
test), so this is hardening, not a live leak.

## Acceptance criteria
- [ ] For hosts with `logQueryString: false`, the shared HTTP client strips the request's query string, raw and
  percent-decoded, from every network-failure message and `cause` chain before the error leaves the client.
- [ ] A unit test feeds a transport whose error message embeds the full URL and asserts nothing after `?` survives in
  the thrown error, its `cause`, or the log line.
- [ ] M1-14's `it.todo` for this case (`packages/geo`, tester defect 3) becomes a passing test.

## Research
M1-14 test report (tester defect 3) and review follow-ups, 2026-10-03.

2026-12-21 `docs/research/M1-15-network-failure-query-stripping.md`: Node 24.21 undici transport errors name only host:port (hardening, not a live leak); catch site `performAttempt`/`describeNetworkFailure` in `http-client.ts`, raw fetch error kept as `cause`; only `fetch failed`/`terminated` TypeErrors classify as `network`, other transport errors are rethrown raw (the existing test uses that path); the M1-03 hook does not strip query strings, so both the thrown error (incl. `stack`) and the log line need protection.

## Design
`docs/design/M1-15-network-failure-query-stripping.md` (2026-12-21): pure `transport-error-sanitizer.ts` (collect query secrets raw/decoded/per-value, strip with `[query withheld]`, copy the cause chain into `SanitizedTransportError` keeping name/code), hooked into `performAttempt` after classification on every path and into `HttpAbortedError.cause`; no schema change, no dependency, no new code.

## Implementation log
2026-12-21 three commits (9d04ee1, e513d90, b0b46db): `transport-error-sanitizer.ts` (28 unit tests), `http-client.transport-error-query.test.ts` (11), sanitiser applied in `performAttempt` on every path, `abortable`, `acquireSlot` and the loop-top abort; own error types keep identity via `toRethrowable`; geo `it.todo` → passing test for both fallback stages. Deviations: 3-char minimum applies per candidate form, raw `?…` always withheld; one existing retry test's embedded address changed to a public building the request never sent; timeouts copied too. `just check` green (one web-build contention failure rerun clean). No dependency, no new code.

## Test report

## Review
2026-12-21 reviewer: approve, five minors, all fixed in the final pass (a325a15, f33c88e): guarded `withSanitizedCause`; normalised strip on the original text; prefix rule `path?…` → `path[query withheld]`; client tests at the sleep/limiter/timeout hook sites and a public-host identity test; lazy compile. `just check` green first run (node 7,678, web 2,448, web-build 71).

## Log
- 2026-10-03 created from the M1-14 review follow-ups.
- 2026-12-21 moved to research: Dakota (2026-12-21, launch questions file) chose to run the hardening cards now.
- 2026-12-21 research handed back; moved to design (designer agent). Orchestrator's answers to the open questions: strip on every classified path incl. `unknown`; replace the cause chain with sanitised copies that keep name/code/message; match raw and decoded `search` and each parameter value; `stack` is in scope; `HttpAbortedError.cause` is in scope.
- 2026-12-21 design handed back and approved under the blanket; worktree `.claude/worktrees/M1-15-query-stripping`, test db `justus_m1_15_test`; implementer started.
- 2026-12-21 implementation handed back; commit trailers normalised; moved to testing (tester agent).
- 2026-12-21 tester: ACs 1–3 pass; four minor defects left as 7 failing adversarial tests (40c9d9d): partially decoded echoes survive; `name`/`code` copied unstripped; throwing `message` getter / Proxy escapes raw via `classifyFetchFailure`; a `JustUsError` keeps a URL-echoing `cause`. Fix pass sent to the implementer (normalise haystack, strip name/code, classify in try/catch, replace our own error's cause).
- 2026-12-21 fix pass done (a7e2a00, 76eddb9): raw strip, then normalised (+→space, two tolerant decode rounds) strip; name/code stripped; classification wrapped and every property read guarded; our own error's cause replaced by the sanitised chain (clone when not configurable). Tester's 7 tests pass unchanged; `just check` green (web-build rerun after the usual contention). Design amendments appended by the orchestrator. Moved to review (reviewer agent).
- 2026-12-21 reviewer: APPROVE, five minors (unguarded `cause` read in `withSanitizedCause`; raw-first strip can split a longer normalised match; truncated echoes survive vs AC2 wording; no client-level tests at the sleep/limiter/timeout hook sites; regex/decoder rebuilt per call and secrets collected on successful requests). Final pass sent with all five, incl. a prefix rule (`<path>?…` to the next delimiter withheld) for AC2.
- 2026-12-21 final pass done; merged into main (`--no-ff`); branch and worktree removed; `justus_m1_15_test` dropped; main check queued.
