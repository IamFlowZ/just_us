---
id: M1-12
title: Shared HTTP client follow-ups from the M1-03 review
milestone: M1
status: done
depends_on: [M1-03]
branch: card/M1-12-shared-followups
approvals:
  design:
    by: Dakota
    date: 2026-10-07
    note: "'approve 14 and 09, 12, 13 with recommendations'. Q1 no refund, Q2 log-only alerts (design §11)."
  final:
    by: Dakota
    date: 2026-12-08
    note: "'m1-12 and m1-09 lgtm'."
created: 2026-09-27
updated: 2026-12-08
---
## Goal
Small `packages/shared` refinements the M1-03 reviewer judged out of scope for that card.

## Acceptance criteria
- [ ] A `Retry-After` above the 120 s cap pauses the host until that time (or a configured maximum) instead of giving up silently, so the next request does not burn an attempt and Open States budget.
- [ ] A 429 without `Retry-After` never retries below a configured floor (e.g. 1 s).
- [ ] Budget `consume()` honours the caller's AbortSignal so a hung `onConsumed` cannot outlive an abort; decide and document whether an aborted-while-queued attempt refunds its budget slot (M1-06 relies on the answer).
- [ ] `packages/shared` JSDoc states the budget-before-limiter ordering.
- [ ] Return an aborted waiter's reserved token to the bucket (10 aborted Open States waiters currently add ~60 s for the next caller); decide whether a host pause should empty the bucket or let up to `burst` callers leave together when it ends.
- [ ] Drop `meta.bodySha256` from miss context when the host policy has `captureBodyPreview: false` (a Census redirect/HTML body can contain the address, so the hash is address-derived) — M1-07 review.
- [ ] Daily budget rollover: a run that crosses midnight UTC must reset its consumed count for the new day (M1-06 review).

- [ ] Operational alerting hook for `SourceDataError` invariants (`menu-lost-votes`, `menu-unavailable`) so a refused Senate pass is noticed (M1-05 review round 2).

- [ ] Indiana: a run spanning two UTC midnights undercounts the budget; a bill that keeps failing holds the incremental window open until fixed or `--full` (M1-06 review round 2).
- [ ] Senate: QA should keep a record (or alert) when a watermark hold expires rather than forgetting after one run; expose a Senate `--refresh` on `ingest federal` so a closed session can get a full pass (M1-08 review).

## Research
M1-03 review round 1 findings 4 and 5 (see that card).

## Design
`docs/design/M1-12-shared-followups.md` (v0.1, 2026-10-03). No DDL, no new dependency. Reconciled with M1-13 (§1.3,
§1.6): M1-12 owns `packages/shared`; M1-13 changes nothing there.
- **AC1** a 429/503 `Retry-After` over the 120 s cap ends the request (the error carries `hostPausedUntil`) and pauses
  the host for up to 1 h (`maxHostPauseMs`); while more than 120 s of pause remains, requests fail fast with the new
  `HttpHostPausedError` (nothing counted, nothing sent, queued callers released) (§4.2).
- **AC2** `retry.throttleRetryFloorMs` (1 s default, no host overrides it): a 429 without a usable `Retry-After` waits
  max(floor, jitter) (§4.3). **AC5** an abandoned wait returns its token and later waiters move up (woken early, FIFO
  kept); a pause ends with one probe request (`TOKENS_AT_PAUSE_END = 1`) (§4.5, randomised limiter harness §8.2).
- **AC3** `consume(signal)` ends at once on abort; a late `onConsumed` rejection is logged; no refund (Q1). **AC4** one
  "attempt lifecycle" JSDoc on `createHttpClient`, five symbols point to it (§3.8).
- **AC6** misses from `captureBodyPreview: false` hosts carry `bodySha256: null` (§4.6). **AC7/AC9** fake-timer tests
  across two UTC midnights; `DailyBudgetUsage` gains `utcDay`; the request meter persists the step's last UTC day and
  count (§4.7); the failing-bill hold was already capped by M1-08.
- **AC8** shared operational-event hook: `createOperationalEventHook({ sinks, clock? }).emit({ kind, severity, source,
  subject, summary, context? })`, synchronous sinks (`createLoggingOperationalEventSink`,
  `createRecordingOperationalEventSink`); the Senate session emits `menu-lost-votes` and `menu-unavailable` (§3.9,
  §4.8). **AC10** QA keeps expired holds on record (`holdsExpiredOldestAt`, data source
  `run.unresolvedExpiredHolds`) (§3.12); `--refresh` stays with M1-13.
- **M1-13's requests:** R1 adopted (`OPENSTATES_BURST = 1`; pacing tests updated here, §8.3); R2 aligned (Open States
  keeps the 1 s floor; the minute window is M1-13's 61 s wait); R3 aligned. Both cards edit `expiredWatermarkHolds`:
  M1-12 the data source, M1-13 the remedy sentence; whichever merges second rebases the one function.
- **Call sites that change** (ingest only): `request-meter`, `ingest-run-requests`, `ingest-run-store`,
  `commands/indiana`, Senate deps and session, `step-runner`, `item-results`, `failure-kinds`, `watermark`, Indiana
  `bills-step`, four `qa/` files, two test-support files. M1-04, M1-07 and geo untouched.
- **Open questions for Dakota** (§10, recommendations in bold):
  - **Q1** budget refund on abort (AC3; M1-06 relies on it)? **No refund**: budget-before-limiter stays and a slot taken
    before the rate-limit wait stays counted; over-counts at most one attempt per Ctrl-C in M1's sequential ingest.
    Alternatives: refund attempts that never left the queue (exact, every persistence handles decrements), or take the
    slot after the wait (exact, exhaustion surfaces late, documented ordering reverses).
  - **Q2** where alerts go in M1 (AC8)? **Structured log lines only** (`msg: "operational event"` at warn/error), email
    or webhook delivery in M5 with hosting. Alternative: an `ALERT_WEBHOOK_URL` sink now (needs a destination and a
    buffered sink flushed at CLI exit).

- **Gate 1 (Dakota, 2026-10-07): approved with recommendations.** Q1 no budget refund on abort: budget-before-limiter
  stays and a slot taken before the rate-limit wait stays counted. Q2 alerts are structured log lines only in M1
  (`msg: "operational event"` at warn/error); email or webhook delivery comes in M5 with hosting. M1-13 now depends on
  this card. Addendum in the design (§11).

## Implementation log
Implementer (started 2026-10-07, stalled with the API stream that evening, resumed 2026-11-07), 9 commits on
`card/M1-12-shared-followups`, rebased onto `main` 3a781ea; clean tree; `packages/shared` and `packages/ingest` only;
no new dependency; no DDL. Tests 5,381 → 5,531 passed, 3 skipped, 2 todo (implementer's run; the tester re-runs).
- `abb8aa1` 429 retry floor, host-pause cap (`maxHostPauseMs`), `HttpHostPausedError`, `hostPausedUntil` (AC1, AC2).
  `a6d8096` one probe after a pause; abandoned waits return their token with FIFO re-planning; `pausedUntil()`; the
  3,000-trial seeded simulation I1–I6, ≈ 4.5 s, identical outcomes in two processes (AC5). `75f92fd` `consume(signal)`,
  late `onConsumed` failure logged, no refund; `utcDay`; two-midnight tests (AC3, AC7). `630943e` client: attempt-lifecycle
  JSDoc (AC4), host-pause check, queued callers released, 429 floor, `bodySha256: null` on Census misses (AC6).
  `30bf1be` `OPENSTATES_BURST = 1` with the pacing tests in shared and ingest (M1-13 R1). `d18e2bd` operations module:
  hook, logging sink, recording sink (AC8). `82f1f37` request meter persists the step's last UTC day;
  `sumApiRequestsOnUtcDay` (AC9). `f7a1968` Senate session emits `menu-lost-votes` and `menu-unavailable` (AC8).
  `0a84bbe` QA record of expired holds: `holdsExpiredOldestAt`, `run.unresolvedExpiredHolds` (AC10).
- Ingest files changed (M1-13 rebases onto these): `common/{ingest-run-requests,ingest-run-store,watermark,failure-kinds,
  item-results,operational-events*}.ts`, `commands/indiana.ts`, `indiana/command/{request-meter,bills-step,indiana-report}.ts`,
  `federal/steps/step-runner.ts`, `federal/senate/{senate-votes-dependencies,senate-votes-session,menu-refusal-event*}.ts`,
  `qa/{qa-report,evaluate-qa-checks,render-qa-report,unresolved-expired-holds*}.ts`, `qa/sections/ingest-runs.ts`; test
  support `indiana/test-support/{fake-open-states,ingest-harness}.ts`, `federal/senate/testing/step-harness.ts`,
  `qa/testing/qa-report-builders.ts`; matching tests.
- Deviations: (1) the client checks for a long host pause a second time right after the budget step, so a request still
  waiting on `onConsumed` when a long pause starts fails fast instead of waiting up to an hour in the limiter (its budget
  slot stays counted); (2) the limiter rejects a caller whose signal had already aborted before it takes a token and
  re-checks the signal after each sleep; (3) the fake Open States client and harness callback take a
  `FakeOpenStatesMeter` (`onConsumed` plus the run clock) so usages carry the right `utcDay`; (4) the event summary says
  "continued incrementally from …" for incremental runs; event `source` and `subject` are address-scrubbed like
  `summary`; event context must be plain data; (5) the AC4 test expects the third request at +12 s (burst 1).
- Undone: the `docs/design/schema.md` note on the new `counts` keys (orchestrator, at merge); the two-midnight case in
  the Indiana harness (fixed clock) — covered by the meter unit test and the run-store integration test instead.
- Implementer's attack suggestions for the tester: releasing queued waiters when a long pause starts; the re-plan after
  an aborted wait.

**Fix pass** (implementer, 2026-11-07): `7b1f346` the §12 rule — the expiring run stores `expiredHolds: [{ key, at }]`
beside `holdsExpired`; every run that is not a full pass stores `retriedKeys` (sorted keys of the items it fetched and
stored or found unchanged: Senate vote source ids, federal item keys, Open States bill ids; empty when nothing was
retried); a hold clears only with a later successful full pass (no `since`, no `retriedKeys`) or a later successful run
whose `retriedKeys` holds its key; rows from before §12 clear only on a full pass; pure-rule tests cover the 304 run,
the window that missed the item and the failed run for all three paths. `095eb7e` the logging sink writes `scope` at
the top level unless the logger already carries one. Two tester tests were changed to the §12 rule (the `since`-clears
cases now assert the hold stays; the Senate "`--since` after the instant" case keeps upstream broken so the retry fails
and the hold stays) — flagged for the reviewer. `just check`: 5,768 passed, 3 skipped, 2 todo.

**Fix pass 2** (implementer, 2026-11-07, code complete; database-backed run pending the server): `684937a` a federal bill
that discovery only lists is no longer counted as retried (a retried key is a loaded item whose request actually went
out: refresh, hydration, discovery's own loads; the already-hydrated short-circuit is marked not fetched), with a tally
unit test and a new integration test (hold expires, incremental run past the bill, QA still `warn`, not yet run);
`fdc7576` QA parses each run's counts once, House-votes list size noted as a known cost; `a2914bb` the AC4 test file is a
documented no-I/O exception. Ingest unit tests 2,065 green; shared 1,505. Load-sensitive failures reproduced under
`tsc` load: wall-clock performance budgets in `logging/redaction.test.ts`, `text-normalisation.test.ts`,
`create-logger.test.ts` (pre-date M1-12, failed in the October baseline too) — left unchanged; follow-up for M1-11:
count work instead of timing it. Follow-up: the QA hold scan is O(runs × holds × keys).

## Test report
Tester (2026-11-07), commits `1cdef06` (shared) and `8326747` (ingest), 212 new tests in 13 acceptance files.
`just check`: 5,742 passed, **1 failed**, 3 skipped, 2 todo (baseline 5,531); typecheck and lint clean.
- AC1–AC9 PASS (AC4 checked by reading the sources). **AC10 FAIL** (defect 1); the `--refresh` half is M1-13's.
- **Defect 1, major (AC10):** QA forgets an expiry after one clean incremental run. Repro
  `federal/senate/senate-expired-hold-record.acceptance.integration.test.ts` > "a clean incremental run afterwards does
  NOT make QA forget it": after vote 244's hold expires, the next run gets a 304 menu and stores `since` = watermark − 1
  day ≤ the held instant; `unresolvedExpiredHolds` treats that as covered and `expired-watermark-holds` goes back to
  `pass`, although vote 244 was neither fetched nor stored. Cause: design §3.12's rule "a later run's `since` ≤ the held
  instant" does not mean the item was retried; the federal-bills and Indiana-bills paths use the same rule.
- **Defect 2, minor (design §4.8):** the default logging hook is built over the parent logger, so `operational event`
  lines carry no top-level `scope` (it is present as `operationalEvent.context.scope`).
- Observations: a transport error that embeds a URL keeps the query keys with the address value scrubbed (M1-15, not
  this card); a throwing sink on the refusal path is absorbed into a failed run row while on the outage path the error
  propagates after the row is written — neither leaves a row `running`; both pinned.
- Limiter simulation, seeds 3001–3600 with the tester's own generator and conformance checker: 600 trials, 0
  violations across termination, conformance, pause hold, one probe, FIFO, no stale timer, abort transparency against a
  twin run; hand-built schedules (all abort at once, abort at a pause end, abort of the probe); timers return to 0;
  termination on `fixedNowReplayClock` and `instantClock()`; queued callers released with `HttpHostPausedError` and
  another host unaffected.
- **Privacy: clean.** No address, query string or body digest in any error, cause chain, event or log line on the
  Census paths (host-pause, retry-exhausted, released callers, every miss kind); Senate events address-scrubbed; an
  address in a redirect Location never reached an event or log line.
- Gaps: Indiana-bills and federal-bills hold expiry not run end to end (pure rule + Senate path only); the AC4 test
  reads source files; test bodies embed the Statehouse address in HTML strings (inputs, not fixtures).
- Verdict: not ready for review until defect 1 is fixed or the rule is explicitly accepted. Orchestrator: the rule is
  replaced (design §12 addendum); fix pass to the implementer, then review.

## Review
Reviewer (2026-11-07), read-only on 13 commits. **Verdict: request changes (one major).** Privacy: clean. The four
fix-pass test edits all follow from §12 and none loosens anything (`watermark-hold-cap`, `bills-policies`: additions
only; `expired-holds-record`: since-only cases now assert the hold stays with exact `{count, oldestAt}`, new (b) cases;
the Senate case runs with upstream broken because a never-stored vote is retried by every menu fetch). Limiter re-plan,
FIFO, wake-early, termination on a frozen clock, queued callers released on a long pause, the second pause check after
the budget step, AC1–AC9, `bodySha256: null` on private-host misses, top-level `scope`, throwing-sink behaviour per §5:
all read and found correct.
1. **major, must fix** `federal/steps/bills-step.ts:156-160` with `common/item-results.ts:172`: discovery records a
   `loaded/unchanged` result for every hydrated tracked bill without fetching it, and `tallyCounts` puts every loaded key
   into `retriedKeys`, so a federal-bills hold (refresh path C, `:238`) clears when the next incremental run's feed
   window has moved past the bill — defect 1 again on this path. Fix: only items that actually went out (C, D, and
   discovery's `processItem` loads) count as retried (flag those results or have the step return its own retried set).
   Add an integration test: a federal-bills hold expires, the next incremental run follows, QA still warns. Senate (only
   fetched votes), House votes (`unchanged` checked against the listed update date) and Indiana (only fetched records)
   are correct.
2. **minor** `qa/sections/ingest-runs.ts:93-101`: jsonb growth — federal-bills `retriedKeys` lists thousands of bills
   (≈ 60–90 KB per daily row), House votes every roll call of the session (≈ 10 KB); QA loads every `ingest_runs` row
   and parses `counts` twice. Fix 1 shrinks the list; parse once. `unresolvedExpiredHolds` is O(expiring runs × holds ×
   runs × keys): fine now; follow-up (Set, or read only scopes with expiries).
3. **minor** `shared/src/http/token-bucket.pause-end.acceptance.test.ts:140`: the AC4 test reads source files from a
   unit test (no-I/O rule); deterministic, will not flake. Orchestrator decision: keep as a documented exception with a
   file-level comment (M1-14 precedent).
4. **minor** a `vitest run packages/shared` under machine load failed 7 tests in 3 files (names not captured); two later
   clean runs passed 1,505/1,505. Timing-sensitive, load-dependent; one reproduction attempt in the fix pass, else a
   follow-up note.
- For M1-13's rebase: `--refresh` must yield `mode.kind === 'full-pass'` with no refusal (row has `since` null and no
  `retriedKeys`) or it will not clear holds; the remedy sentence should say holds clear by a full pass or a retry of the
  item, not by `--since` alone; conflicting files `qa/evaluate-qa-checks.ts`, `senate-votes-session.ts` (`fullPass`),
  `indiana/command/bills-step.ts`, `common/failure-kinds.ts`.
- Full `just check` deferred (server lock cascade, see M1-09 incident); semgrep not installed.

**Re-review** (2026-11-07, read-only on the three fix-pass-2 commits): **approve.** The major is closed on every path that
produces `retriedKeys` (federal bills: discovery's already-hydrated skip marked not fetched and excluded; holds only
arise from refresh, which runs only on hydrated bills; Senate: only votes whose detail was requested; House: `unchanged`
requires the stored update date to equal the listed one, which a never-written held vote cannot meet; Indiana: only
fetched and loaded bills). `fdc7576` and `a2914bb` introduce nothing new; the new integration test pins the bug
scenario. Full `just check`: two implementer runs green except the pre-existing timing budgets (M1-11).

## Log
- 2026-09-27 created from the M1-03 review.
- 2026-10-03 Dakota: run backlog cards in parallel with M1-14; research done (review findings); moved to design (designer agent).
- 2026-10-03 design v0.1 handed back, reconciled with M1-13 (R1 adopted, R2/R3 aligned); moved to design-approval (gate 1).
- 2026-10-07 gate 1 approved with recommendations (Q1, Q2); worktree and branch created; moved to implementation (implementer agent).
- 2026-11-07 implementation complete after the resume (5,531 green per implementer); moved to testing (tester agent).
- 2026-11-07 testing found a major AC10 defect (coverage rule); design §12 replaces the rule; back to implementation for the fix pass (defects 1–2).
- 2026-11-07 fix pass complete (5,768 green); moved to review (reviewer agent).
- 2026-11-07 review: request changes (federal-bills `retriedKeys` counts unfetched discovery items); fix pass 2 to the implementer; DB suites held until the server is clear.
- 2026-11-07 fix pass 2 code complete; `just check` held until the hung review run on `justus_m1_12_test` is cleared and M1-09's rerun finishes.
- 2026-11-07 fix pass 2 `just check`: 5,769 passed, 1 failed (pre-existing redaction timing budget, filed on M1-11), new federal-bills integration test passed; one quiet rerun requested.
- 2026-11-07 quiet rerun: 5,766 passed, 4 failed — all pre-existing redaction/logger timing budgets (285/191/103 ms vs 100 ms; 219 vs 200 ms) under macOS post-upgrade indexing load (~30 on 8 cores); nothing else failed. Treated as a machine-state flake (M1-11); moved to review for the fix-pass-2 re-check.
- 2026-11-07 re-review approve; moved to final-approval (gate 2).
- 2026-12-08 Dakota approved; merged to main first (93bea3a, --no-ff); schema.md `counts` note applied by the orchestrator; branch and worktree deleted; `justus_m1_12_test` dropped. M1-13 and M1-15 unblocked.
