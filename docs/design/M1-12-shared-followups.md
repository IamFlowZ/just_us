# M1-12 — Shared HTTP client follow-ups (design v0.1 — 2026-10-03)

Status: **proposal, awaiting design approval (Gate 1).** Card: `kanban/cards/M1-12-shared-followups.md`.
Depends on M1-03 (merged). Packages: `packages/shared` (most of it) and `packages/ingest` (three contained changes:
the persisted budget count, the Senate invariant events and QA's record of expired holds; see §2, §3.10, §3.12).
Reconciled with the M1-13 design (`docs/design/M1-13-ingest-ops-followups.md`, §2.3 requests R1–R3): see §1.6. Read with `docs/design/M1-03-http-client.md`, including its gate-1
addendum and the post-review note that superseded §3.7, and with `CLAUDE.md`.

## 1. Context and scope

M1-03 shipped the shared HTTP client. Its review (round 1 findings 4 and 5, round 2 follow-ups) and the M1-05,
M1-06, M1-07 and M1-08 reviews left ten refinements on this card. This card delivers the `shared` side of all of
them, plus the three contained `ingest` changes that AC8, AC9 and AC10 cannot be met without.

| # | Acceptance criterion (card) | Chosen approach | Package |
|---|---|---|---|
| AC1 | A `Retry-After` above the 120 s cap pauses the host instead of giving up silently | On a 429/503 whose `Retry-After` exceeds `retry.maxRetryAfterMs` (120 s), the request still ends with `HttpRetryExhaustedError` (`reason: 'retry-after-exceeds-cap'`), which now also carries `hostPausedUntil`. The host's limiter is paused until `min(Retry-After, retry.maxHostPauseMs)` (new, default 1 h) and a warn line names the pause. While more than `maxRetryAfterMs` of the pause remains, every request to that host fails at once with the new `HttpHostPausedError`: **before** a budget slot is taken and before anything is sent. Callers already queued in the limiter are released with the same error. Once the remainder is within `maxRetryAfterMs`, requests wait it out, and one probe request goes out when the pause ends. | shared |
| AC2 | A 429 without `Retry-After` never retries below a configured floor | `retry.throttleRetryFloorMs` (new, default 1,000 ms). For a 429 whose `Retry-After` is absent or unparseable, the delay is `max(floor, full jitter)`. The host pause uses the same delay. | shared |
| AC3 | `consume()` honours the caller's AbortSignal; refund decided and documented | `consume(signal)` checks the signal before counting. It then races `onConsumed` against the signal: on abort it rejects with the signal's reason at once. If that `onConsumed` later rejects, the failure is logged at error and is never left unhandled. **Decision: no refund.** The slot stays taken, so the count is conservative (open question 1 lists the alternatives). | shared |
| AC4 | JSDoc states the budget-before-limiter ordering | One canonical "attempt lifecycle" paragraph on `createHttpClient` (§3.8). The five public symbols that touch the ordering restate their part of it and point to that paragraph. | shared |
| AC5 | An aborted waiter's token returns to the bucket; post-pause burst decided | A caller that abandons its wait returns its token. Every waiter behind it is re-planned one slot earlier and woken early, so an abandoned wait delays nobody and FIFO order holds. **Decision: a pause ends with one probe.** The bucket holds at most one token at the instant a pause ends (`TOKENS_AT_PAUSE_END = 1`), and the rest follow at bucket spacing. With Open States at burst 1 (M1-13's R1, adopted in §1.6), this is moot for that host. | shared |
| AC6 | Drop `meta.bodySha256` from miss context when `captureBodyPreview: false` | A miss (`not-modified`, `not-found`, `unexpected-content`) from such a host carries `meta.bodySha256: null`. Successes keep their digest (§9). | shared |
| AC7 | Daily budget: a run that crosses midnight UTC resets its count for the new day | `takeFromDailyBudget` already rolls over at each UTC midnight. This card pins that with fake-timer tests, including a run that spans two midnights. `DailyBudgetUsage` gains `utcDay`, so persistence attributes each consumption to the tracker's own day rather than re-reading a clock. | shared |
| AC8 | Operational alerting hook for `SourceDataError` invariants (`menu-lost-votes`, `menu-unavailable`) | A new shared `operations` module. `OperationalEventHook.emit(input)` returns a validated, address-scrubbed, frozen `OperationalEvent` and fans it out to synchronous sinks: a logging sink (warn/error, message `operational event`) and a recording sink. The Senate session emits `menu-lost-votes` (warning) and `menu-unavailable` (critical). Its default hook logs through the step's logger. | shared + ingest |
| AC9 | Indiana: a run spanning two UTC midnights undercounts the budget; a failing bill holds the incremental window open | **Two midnights:** the request meter persists the UTC day of the step's latest request and the step's count on that day. The budget reader sums today's counts over runs of any start day; legacy rows are read by the M1-06 rule. **Failing bill:** already bounded on `main` by M1-08 P1 (7-day hold cap, `counts.holdsExpired`, warn `watermark hold expired`), so the window no longer stays open. What remained was telling the operator after the cap. The QA record of §3.12 (AC10) applies to every scope, Indiana bills included, so it keeps the expired bill listed until a run re-covers it (`--full`). | ingest |
| AC10 | Senate: QA keeps a record or alerts when a watermark hold expires; `ingest federal --refresh` | **QA record: this card** (§3.12). Each run already counts `holdsExpired`; it now also stores the instant of its oldest expired hold. QA keeps a run's expired holds on record until a later succeeded run of the same scope re-covers that instant: a full pass, or a `since` at or before it. `expiredWatermarkHolds` therefore stops forgetting after one run. **`--refresh`: M1-13** (its U3), which reuses the `refresh` option the Senate session already has. | ingest |

### 1.1 Already true on `main` (verified while designing)

- `takeFromDailyBudget` reads a counter from an earlier UTC day as 0 (`usedToday`), and the tracker's seed applies
  only to its creation day. So the in-memory budget already resets at every UTC midnight. What was missing:
  tests for a two-midnight run, and ingest's persisted count (`sumApiRequestsSince` looks back one day only, and
  `apiRequestsAfterStartDay` lumps every day after the start day together).
- The budget-before-limiter ordering is documented (commit ae52ff0) on `DailyBudgetPersistence.onConsumed`,
  `DailyBudgetTracker.consume`, `HttpClientOptions.dailyBudgets`, `RequestOptions.signal`, and a code comment that
  still says "abort and refund: M1-12". All of these are rewritten in §3.8.
- M1-08 P1 caps every watermark hold at 7 days (`MAX_WATERMARK_HOLD_AGE_MS`, `partitionWatermarkHolds`). It logs
  `watermark hold expired` at warn and counts `holdsExpired`, in the federal steps and in the Indiana bills step
  (`bills-step.ts` `partitionBillHolds`).
- `runSenateVotesSession` already accepts `options.refresh` (the CLI flag is M1-13's AC).
- The M1-03 reviewer's randomised harness (3,000 virtual-clock trials) was never committed. It ran from
  `/tmp/m1-03-r2/limiter-sim.mts` in the review session, and I recovered its source from that session's
  transcript. This card commits it as a unit test with two new properties (§8.2).

### 1.2 Non-goals

- **No cross-process host pause.** A pause lives in one process's client. Another process learns the same thing
  from its own 429.
- **No body-aware 429 classification** (Open States' `exceeded limit of 10/min` vs `250/day`). M1-13 owns the
  minute-vs-day distinction (its U1). When the shared retries end on a 429, the Open States client waits 61 s and
  sends once more, and only a second 429 is the daily-quota stop. The shared 429 floor stays at the 1 s default for
  every host, as M1-13's R2 asks (§1.6).
- **No alert delivery beyond logs** (email or webhook). See open question 2. M5 "monitoring" is the natural home.
- **No `--refresh` flag** (M1-13 U3), and **no hold-expiry operational event**. The card asks QA to "keep a record
  (or alert)", and the QA record of §3.12 is the record. A later card can emit `watermark-hold-expired` through
  the hook if a push alert is wanted.
- **No change to `classifyItemError` or `classifyIngestStop`.** `HttpHostPausedError` falls into their existing
  default, `fatal`: the step stops and the run fails with `HTTP_HOST_PAUSED`. That is correct, because every item
  would fail until the pause ends. Mapping it to an exit-75 "stop" for Open States is an M1-13 option (§5).
- **No reordering of budget and limiter.** Budget-before-limiter stays (AC4). The only new step in the order is
  the host-pause check, and it comes before both.
- **Success responses keep `meta.bodySha256`**, including the Census host (§9).

### 1.3 Coordination with M1-13 (for the orchestrator)

M1-13's design has landed. It depends on none of M1-12's items, and M1-12 depends on none of its items. The two
touch neighbouring code in four places, and each place has one owner:

- **`packages/shared`**: M1-12 only. M1-13 changes nothing in `shared`. Its two requests are taken here:
  R1 (Open States burst 1) is adopted, and R2 (keep the Open States 429 floor short) holds by default (§1.6).
- **`qa/evaluate-qa-checks.ts` → `expiredWatermarkHolds`**: both cards edit this one function. M1-12 changes only
  its **data source**: `run.unresolvedExpiredHolds` replaces `run.latest.counts.holdsExpired` (§3.12). M1-13 changes
  only its **remedy sentence**, through its new `qa/expired-hold-remedy.ts`. Whichever card merges second rebases
  the function to keep both: one line per scope, `${scope}: ${count} since ${oldest date} —
  ${describeExpiredHoldRemedy(…)}`. One interplay is worth a sentence in M1-13's remedy text. For a Senate vote
  that was never stored, the "`--since <yesterday>` also works" alternative re-fetches the vote, but under §3.12's
  rule it does not re-cover the hold's instant. QA therefore keeps listing that hold until the next full pass:
  weekly for the latest session, or `--refresh`, which is M1-13's primary remedy.
- **`federal/senate/senate-votes-session.ts`**: M1-12 adds two emits (the refusal and the failure catch) and passes
  the oldest expired hold into the counts. M1-13's `--refresh` reuses the session's existing `refresh` option and
  works at the step and CLI level. Any overlap is line-level.
- **Open States pacing tests** (`open-states-client.test.ts`, `open-states-client-rate-limit.acceptance.test.ts`):
  M1-12 changes them for R1. M1-13's design lists them as "M1-12's change, not this card's".

### 1.4 Schema changes

**No DDL.** One doc-only delta: in `docs/design/schema.md`, the `ingest_runs.counts` comment gains the request-meter
keys `apiRequests`, `apiRequestsLastUtcDay`, `apiRequestsOnLastUtcDay` (M1-12; legacy `apiRequestsAfterStartDay`
is read, no longer written) and `holdsExpiredOldestAt?` (M1-12; written only with `holdsExpired`). `counts` is
`jsonb`, so nothing migrates.

### 1.5 Dependency changes

None. Everything uses Node 24 built-ins (`AbortController`, `AbortSignal.any`) and existing packages (pino, zod).

### 1.6 Requests from M1-13 (its §2.3) and how they are settled

| Request | Disposition |
|---|---|
| **R1** Open States burst 2 → 1 | **Adopted.** `OPENSTATES_BURST = 1` in `host-policy.ts` (§3.1). Open States counts in fixed server minutes. At 10/min a full bucket of 2 lets one process send 11 requests inside one minute (at 0, 0, 6, …, 54 s), and the 11th is refused: the per-minute 429s that dev I-3 and the dev I-5 re-run retried. With burst 1, any window shorter than a minute holds at most 1 + ⌊10 · Δt/60 s⌋ = 10 departures. The cost is that the first two requests of a run leave 6 s apart instead of together. Tests to update are listed in §8.3. |
| **R2** keep Open States' 429 retries short in shared | **Aligned.** No host overrides `throttleRetryFloorMs`, so Open States keeps the 1 s default. With burst 1, its bucket spaces any retry at least 6 s from the refused request anyway (§4.3). The minute window is M1-13's 61 s wait above the shared retries. A 60 s shared floor would repeat that wait on each of the four attempts and stretch a daily-quota stop to about four minutes (§9). |
| **R3** ownership | **Aligned.** `--refresh` is M1-13's (U3). The QA record of expired holds is this card's (§3.12), and the shared function is handled as §1.3 describes. |

## 2. Module layout

The client → mapper → loader → command layering does not apply inside `shared`, which is what the client layer of
`ingest` and `geo` is built from. In `ingest` the changes sit in the command layer (request meter, Senate session)
and its support module (`common/`).

**`packages/shared/src/` — modified**

```
errors/just-us-error.ts            SHARED_ERROR_CODES.HTTP_HOST_PAUSED
http/host-policy.ts                RetryPolicy.throttleRetryFloorMs + .maxHostPauseMs, DEFAULT_RETRY_POLICY, validation; OPENSTATES_BURST 2 → 1 (M1-13 R1)
http/retry.ts                      THROTTLE_STATUSES, computeStatusBackoffDelayMs (429 floor)
http/token-bucket.ts               TOKENS_AT_PAUSE_END; takeToken caps the refill at the instant a pause ends
http/rate-limiter.ts               abandoned waits return their token and pull later waiters forward (wake early); pausedUntil()
http/daily-budget.ts               DailyBudgetUsage.utcDay
http/daily-budget-tracker.ts       consume(signal): abortable onConsumed, late-failure log; logger input; JSDoc
http/http-errors.ts                HttpHostPausedError; HttpRetryExhaustedError.hostPausedUntil
http/http-types.ts                 HttpResponseMeta.bodySha256 doc (withheld in misses on private hosts)
http/http-client.ts                attempt-lifecycle JSDoc; host-pause check; long-pause give-up; queued-waiter release; 429 floor; abortable consume; miss digest
index.ts                           new exports (§3.11)
```

**`packages/shared/src/` — new**

```
operations/operational-event.ts         OPERATIONAL_EVENT_SEVERITIES, OperationalEvent(Input), createOperationalEvent (pure: validate, scrub, freeze)
operations/operational-event-hook.ts    OperationalEventSink, OperationalEventHook, createOperationalEventHook
operations/operational-event-sinks.ts   createLoggingOperationalEventSink, createRecordingOperationalEventSink, OPERATIONAL_EVENT_LOG_MESSAGE
http/testing/virtual-clock.ts           test-only: the review harness's virtual clock + seeded LCG (not exported from index.ts)
```

**`packages/ingest/src/` — modified** (the only call sites outside `shared` that change)

```
common/ingest-run-requests.ts                    meter keys apiRequestsLastUtcDay / apiRequestsOnLastUtcDay; sumApiRequestsOnUtcDay replaces sumApiRequestsSince
common/ingest-run-store.ts                       progress/finish writes keep every meter-only key (METER_ONLY_COUNT_KEYS)
indiana/command/request-meter.ts                 onConsumed(usage) counts by usage.utcDay; persists the step's last UTC day and its count on it
commands/indiana.ts                              seeds the budget with sumApiRequestsOnUtcDay(db, 'openstates', utcDayKey(now))
federal/senate/senate-votes-dependencies.ts      SenateVotesContext.operationalEvents? (default: logging hook); SenateVotesDependencies.operationalEvents
federal/senate/senate-votes-session.ts           emits 'menu-lost-votes' at the refusal and 'menu-unavailable' in the failure catch; passes holdsExpiredOldestAt to its counts
indiana/test-support/fake-open-states.ts         passes a DailyBudgetUsage to meter.onConsumed (test support)
indiana/test-support/ingest-harness.ts           reads the new meter keys (test support)
common/watermark.ts                              earliestHoldAt(holds) (pure helper for the QA record)
common/failure-kinds.ts                          optionalRunCounts writes holdsExpiredOldestAt beside holdsExpired
common/item-results.ts                           passes holdsExpiredOldestAt through to optionalRunCounts
federal/steps/step-runner.ts                     partitionAndLogHolds also returns oldestExpiredAt; the federal steps pass it on
indiana/command/bills-step.ts                    partitionBillHolds also returns oldestExpiredAt; withOptionalCounts passes it on
qa/qa-report.ts                                  QaRunCounts.holdsExpiredOldestAt; QaScopeRuns.unresolvedExpiredHolds
qa/sections/ingest-runs.ts                       reads holdsExpiredOldestAt; summarizeScopeRuns computes unresolvedExpiredHolds
qa/evaluate-qa-checks.ts                         expiredWatermarkHolds reads unresolvedExpiredHolds (data source only; M1-13 owns its remedy)
qa/render-qa-report.ts                           the runs line also shows unresolved expired holds
```

**`packages/ingest/src/` — new**

```
common/operational-events.ts                INGEST_OPERATIONAL_EVENT_KINDS, ALERTING_SOURCE_INVARIANT_SEVERITIES, sourceInvariantEvent (pure)
federal/senate/menu-refusal-event.ts        menuRefusalEvent (pure): the 'menu-lost-votes' event for a MenuLossRefusal
qa/unresolved-expired-holds.ts              unresolvedExpiredHolds (pure): which runs' expired holds are still on record
```

The Senate-specific builder lives under `federal/senate/` so that `common/` never imports a `federal` type.

No changes in `packages/db` or `packages/geo`. Geo picks up AC6 and AC1 through the client without code changes.

## 3. Public interfaces

The TypeScript below targets the installed toolchain (TS strict, `erasableSyntaxOnly`, NodeNext). It uses `.js`
relative imports, `readonly` throughout and explicit return types. There are no `enum`s and no parameter
properties. Bodies are shown where the behaviour is the contract, and elided elsewhere.

### 3.1 Retry policy (`http/host-policy.ts`)

```ts
/** Retry schedule for retryable statuses, network errors and timeouts. */
export interface RetryPolicy {
  /** Total attempts including the first. */
  readonly maxAttempts: number;
  /** Full-jitter backoff base. */
  readonly baseDelayMs: number;
  /** Backoff cap. */
  readonly maxDelayMs: number;
  /**
   * The longest one request waits for server pushback. A `Retry-After` up to this is slept and
   * retried. A longer one ends the request and pauses the host (see `maxHostPauseMs`). While a host
   * pause has more than this left, requests to the host fail at once (HttpHostPausedError) instead
   * of being held: a CLI must not hang for an hour.
   */
  readonly maxRetryAfterMs: number;
  /**
   * M1-12. The least a 429 without a usable `Retry-After` waits before its retry, and how long it
   * holds the host. An immediate retry is certain to be throttled again, and it still costs an
   * attempt (and a daily-budget slot on a budgeted host). Full jitter above the floor is kept.
   */
  readonly throttleRetryFloorMs: number;
  /**
   * M1-12. The longest pause a `Retry-After` beyond `maxRetryAfterMs` can put on the host. A longer
   * one is clamped to this, so a misbehaving server cannot shut a host for days. When the pause
   * ends, one probe request goes out, and the server may pause the host again.
   */
  readonly maxHostPauseMs: number;
}

/** The least wait after a 429 without Retry-After (card: "e.g. 1 s"). */
const THROTTLE_RETRY_FLOOR_MS = 1_000;
/** api.data.gov lifts a blocked key "by waiting an hour" (docs/research/congress-gov-api.md). */
const MAX_HOST_PAUSE_MS = 60 * 60 * MILLISECONDS_PER_SECOND;

/** 4 attempts; full jitter from 1 s capped at 30 s; Retry-After honoured up to 120 s; 429 floor 1 s; host pause ≤ 1 h. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = Object.freeze({
  maxAttempts: 4,
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
  maxRetryAfterMs: 120_000,
  throttleRetryFloorMs: THROTTLE_RETRY_FLOOR_MS,
  maxHostPauseMs: MAX_HOST_PAUSE_MS,
});
```

`describePolicyProblems` gains two checks. A bad policy is still a programmer error, reported as a `RangeError` by
`assertValidHostPolicy` when the client is created:

```ts
[
  isDelay(retry.throttleRetryFloorMs) && retry.throttleRetryFloorMs <= retry.maxRetryAfterMs,
  'retry.throttleRetryFloorMs must be in 0..retry.maxRetryAfterMs',
],
[
  isDelay(retry.maxHostPauseMs) && retry.maxHostPauseMs >= retry.maxRetryAfterMs,
  `retry.maxHostPauseMs must be in retry.maxRetryAfterMs..${MAX_TIMER_DELAY_MS}`,
],
```

One constant changes, adopting M1-13's R1:

```ts
/**
 * 1, not 2 (M1-12, adopting M1-13 R1): Open States counts in fixed minutes of its own clock, and a
 * full bucket of 2 at 10/min lets 11 requests into one server minute (0, 0, 6, …, 54 s). At burst 1
 * no window shorter than a minute holds more than 10.
 */
const OPENSTATES_BURST = 1;
```

`HostPolicy.captureBodyPreview`'s JSDoc becomes: "false ⇒ error and miss body previews are withheld, and misses carry
no body digest (the Census geocoder echoes the address)". The Census policy (`{ ...DEFAULT_RETRY_POLICY, maxAttempts:
2 }`) inherits both new fields. No host overrides the new retry fields in this card. In particular, Open States keeps the 1 s floor (§1.6 R2).

### 3.2 Retry helpers (`http/retry.ts`)

```ts
/** "Too many requests": retrying at once is certain to be refused again. A subset of SERVER_PUSHBACK_STATUSES. */
export const THROTTLE_STATUSES: ReadonlySet<number> = new Set([429]);

/**
 * The delay before retrying a retryable status that carried no usable `Retry-After`: full jitter
 * ({@link computeBackoffDelayMs}), raised to `policy.throttleRetryFloorMs` for a
 * {@link THROTTLE_STATUSES} status. A `Retry-After` that is present and parses (even `0`) is the
 * server's answer and is used as is; this function is not consulted for it.
 */
export function computeStatusBackoffDelayMs(
  status: number,
  attempt: number,
  policy: RetryPolicy,
  random: () => number,
): number {
  const jitteredMs = computeBackoffDelayMs(attempt, policy, random);
  return THROTTLE_STATUSES.has(status)
    ? Math.max(policy.throttleRetryFloorMs, jitteredMs)
    : jitteredMs;
}
```

Network errors and timeouts keep `computeBackoffDelayMs` unchanged: they have no status, and full jitter from 0 is
the standard answer to transient faults.

### 3.3 Token bucket (`http/token-bucket.ts`)

```ts
/**
 * M1-12 decision: the most tokens the bucket holds at the instant a server pause ends. One probe
 * request leaves when the pause ends and the rest follow at the refill spacing. A server that is
 * not ready yet therefore costs one attempt (and one daily-budget slot), not `burst` of them. The
 * price is at most (burst − 1) / tokensPerSecond of extra wait: none on Open States (burst 1),
 * 6.5 s on Congress.gov (burst 10), 0.5 s on the polite hosts (burst 2).
 */
export const TOKENS_AT_PAUSE_END = 1;

/**
 * Refills by elapsed time (capped at burst), reserves one token, and reports how long the caller
 * must sleep. A pause defers the take to its end. A refill that crosses the end of a pause is cut
 * to TOKENS_AT_PAUSE_END at that instant and continues normally after it (rate = tokens per ms):
 *   takeAt  = max(now, pausedUntil)
 *   tokens' = pausedUntil > updatedAt
 *             ? min(burst, min(TOKENS_AT_PAUSE_END, tokens + (pausedUntil − updatedAt) · rate)
 *                          + (takeAt − pausedUntil) · rate)
 *             : min(burst, tokens + max(0, takeAt − updatedAt) · rate)
 *   readyAt = tokens' ≥ 1 ? takeAt : takeAt + (1 − tokens') / rate
 *   waitMs  = max(0, ceil(readyAt − now − WAIT_ROUNDING_TOLERANCE_MS))
 * Concurrent callers each reserve (tokens go below zero), so they get strictly later slots.
 * `pausedUntil > updatedAt` holds exactly for the first take whose refill interval crosses the
 * end of a pause. That take moves `updatedAt` to at least `pausedUntil`, so the cut applies once
 * per pause; a later, longer pause cuts again at its own end.
 */
export function takeToken(
  state: TokenBucketState,
  policy: RateLimitPolicy,
  now: number,
): { readonly state: TokenBucketState; readonly waitMs: number };
```

`createTokenBucketState`, `pauseTokenBucket` and `returnReservedTokens` keep their signatures. The JSDoc of
`returnReservedTokens` adds: "also used when a waiting caller abandons its wait (rate-limiter.ts)".

### 3.4 Rate limiter (`http/rate-limiter.ts`)

```ts
/** One host's limiter: the stateful edge around the pure token bucket. */
export interface RateLimiter {
  /**
   * Reserves a slot and sleeps until it; resolves with the ms actually waited. Rejects with the
   * signal's reason when the signal aborts first (or already has). A caller that leaves before it
   * resumes gives its token back. Every caller still waiting behind it is re-planned in order (one
   * slot earlier) and woken early, so an abandoned wait delays nobody (M1-12).
   */
  readonly acquire: (signal?: AbortSignal) => Promise<number>;
  /**
   * Server pushback (429/503): nobody leaves before `epochMs`. Callers already waiting re-enter the
   * bucket in their original order. One leaves when the pause ends and the rest follow at the
   * refill spacing (TOKENS_AT_PAUSE_END). Never shortens a pause.
   */
  readonly pauseUntil: (epochMs: number) => void;
  /** M1-12. Epoch ms at which the latest pause ends (in the past once it has ended); 0 if never paused. */
  readonly pausedUntil: () => number;
}

/** Creates a limiter with a full bucket. One per host per client. */
export function createRateLimiter(policy: RateLimitPolicy, clock: Clock): RateLimiter;
```

Private shape, which the implementer should follow. The algorithm is in §4.5.

```ts
/** A sleeping caller: when it is due, and how to wake it early when a re-plan moves it earlier. */
interface Waiter {
  readonly dueAt: number;
  readonly wake: AbortController;
}

/** Abort reason meaning "your slot moved earlier": the waiter re-reads its due time and sleeps again. Never escapes `acquire`. */
const SLOT_MOVED_EARLIER = Symbol('rate-limit slot moved earlier');
```

### 3.5 Daily budget (`http/daily-budget.ts`, `http/daily-budget-tracker.ts`)

```ts
// http/daily-budget.ts
/** Live view of a host's daily budget, for run reports and persistence hooks. */
export interface DailyBudgetUsage {
  readonly host: string;
  /** M1-12. The UTC day ('YYYY-MM-DD') this count belongs to: the day the consumption was counted on. */
  readonly utcDay: string;
  readonly limit: number;
  readonly used: number;
  readonly remaining: number;
  /** ISO-8601 instant of the next 00:00 UTC. */
  readonly resetsAt: string;
}
// describeDailyBudgetUsage(host, state, limit, now) sets utcDay: utcDayKey(now). takeFromDailyBudget is unchanged.
```

```ts
// http/daily-budget-tracker.ts
import type { Logger } from 'pino';

/**
 * Cross-process persistence hooks for one host's daily budget. The client itself stores nothing:
 * the caller seeds what earlier processes consumed today and records each new consumption.
 */
export interface DailyBudgetPersistence {
  /** Requests already consumed on the current UTC day (as of client creation). Default 0. Applies to that day only. */
  readonly consumedToday?: number | undefined;
  /**
   * Called with the updated usage after every counted attempt (retries included): after its slot
   * is taken and before its rate-limit wait (budget before limiter; see createHttpClient, "attempt
   * lifecycle"). `usage.utcDay` is the day the attempt counts on. Awaited, but never past the
   * request's AbortSignal: on abort the request ends at once as HttpAbortedError and the callback
   * carries on. If it then rejects, the failure is logged at error
   * (LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE) and never left unhandled. A callback that throws
   * or rejects before any abort fails that request with its error, so a lost write is never
   * silent. In every case the attempt stays counted: slots are never refunded.
   */
  readonly onConsumed?: ((usage: DailyBudgetUsage) => void | Promise<void>) | undefined;
}

/** One host's live daily budget. */
export interface DailyBudgetTracker {
  /**
   * Counts one attempt, then awaits `onConsumed` (abortable; see DailyBudgetPersistence). Rejects
   * with the signal's reason when the signal had already aborted, and throws
   * HttpDailyBudgetExhaustedError when the day's budget is used up; nothing is counted in either
   * case. Never refunds: an attempt that is then aborted, released by a host pause, or fails still
   * counts.
   */
  readonly consume: (signal?: AbortSignal) => Promise<DailyBudgetUsage>;
  /** Current usage; a counter from an earlier UTC day reads as 0 used. */
  readonly usage: () => DailyBudgetUsage;
}

/** The `msg` logged at error when an `onConsumed` callback rejects after its request was aborted. */
export const LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE =
  'Daily-budget onConsumed failed after its request was aborted' as const;

/** Creates the tracker the client consults before every attempt to a budgeted host, ahead of the rate limiter. */
export function createDailyBudgetTracker(input: {
  readonly host: string;
  readonly limit: number;
  readonly clock: Clock;
  /** M1-12. Where a late `onConsumed` failure is reported; the client passes its own logger. */
  readonly logger: Logger;
  readonly persistence?: DailyBudgetPersistence | undefined;
}): DailyBudgetTracker;
```

The late-failure line is `logger.error({ err, host, usage }, LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE)`. It is the
only outlet left, because the request has already ended. It is not log-and-continue: nothing continues on the
strength of that write.

### 3.6 Errors (`errors/just-us-error.ts`, `http/http-errors.ts`)

```ts
// errors/just-us-error.ts: SHARED_ERROR_CODES gains
HTTP_HOST_PAUSED: 'HTTP_HOST_PAUSED',
```

```ts
// http/http-errors.ts
/** The exact error for "retries exhausted": every attempt, in order, with what happened and how long we slept. */
export class HttpRetryExhaustedError extends JustUsError<
  typeof SHARED_ERROR_CODES.HTTP_RETRY_EXHAUSTED
> {
  readonly endpoint: string;
  readonly reason: RetryExhaustionReason;
  readonly attempts: readonly HttpAttempt[];
  /**
   * M1-12. ISO end of the host pause set by the outcome that gave up ('retry-after-exceeds-cap' on
   * a 429/503), so the caller can say when to run again; null otherwise.
   */
  readonly hostPausedUntil: string | null;

  constructor(input: {
    readonly endpoint: string;
    readonly reason: RetryExhaustionReason;
    readonly attempts: readonly HttpAttempt[];
    /** Default null. */
    readonly hostPausedUntil?: string | null | undefined;
    readonly cause?: unknown;
  });
  // message: `GET https://api.congress.gov/v3/bill/119?… failed after 1 attempt (retry-after-exceeds-cap);
  //           last: HTTP 429, Retry-After 3600000 ms; host paused until 2026-10-03T13:00:00.000Z`
  // context: { endpoint, reason, attempts, hostPausedUntil }
}

/**
 * M1-12. The request was not sent: a server pause on its host ends more than
 * `retry.maxRetryAfterMs` from now. Thrown before the attempt's daily-budget slot is taken and
 * before anything is sent. Also thrown to a caller queued in the rate limiter when such a pause
 * releases it; that caller's slot was already counted. Run again after `pausedUntil`.
 */
export class HttpHostPausedError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_HOST_PAUSED> {
  readonly host: string;
  readonly endpoint: string;
  /** ISO-8601 instant the pause ends. */
  readonly pausedUntil: string;
  /** Attempts this request made before it met the pause (it was retrying); [] if nothing went out. */
  readonly attempts: readonly HttpAttempt[];

  constructor(input: {
    readonly host: string;
    readonly endpoint: string;
    readonly pausedUntil: string;
    readonly attempts: readonly HttpAttempt[];
  }) {
    const attempts = Object.freeze([...input.attempts]);
    super({
      code: SHARED_ERROR_CODES.HTTP_HOST_PAUSED,
      message: `${input.endpoint} was not sent: ${input.host} is paused by server pushback until ${input.pausedUntil}`,
      context: { host: input.host, endpoint: input.endpoint, pausedUntil: input.pausedUntil, attempts },
    });
    this.host = input.host;
    this.endpoint = input.endpoint;
    this.pausedUntil = input.pausedUntil;
    this.attempts = attempts;
  }
}
```

`RetryExhaustionReason` is unchanged (`'max-attempts' | 'retry-after-exceeds-cap'`). A request that meets a long pause
while it is retrying throws `HttpHostPausedError` with its attempts, not a third exhaustion reason. One class
therefore means "the host is closed", whether or not this request had already tried.

### 3.7 Response metadata (`http/http-types.ts`)

```ts
export interface HttpResponseMeta {
  // … unchanged fields …
  /**
   * Hex sha256 over the decoded (post-gzip) bytes. null when the response had no body (304), and
   * in every miss from a host whose policy has `captureBodyPreview: false` (M1-12). Such a body can
   * echo the resident's address (a Census redirect or HTML error page), so its digest is
   * address-derived and must not reach an error's context or a log line. Successes keep their digest.
   */
  readonly bodySha256: string | null;
}
```

No type changes. `HttpMiss` and `HttpMissError` are unchanged: the null arrives through `meta`.

### 3.8 The attempt lifecycle: exact JSDoc (AC4)

This replaces the `createHttpClient` JSDoc. It is the one place that states the order in full:

```ts
/**
 * Creates the process's HTTP client. One instance per process (two clients to one host would each
 * hold a full bucket); source clients receive it by injection. URLs only, never strings, so encoding
 * is never ambiguous. Invalid host overrides or budget hooks throw here, at startup.
 *
 * Attempt lifecycle. Every attempt of every request runs these steps, in this order:
 * 1. Host pause. If a server pause on the host ends more than `retry.maxRetryAfterMs` from now,
 *    the request fails with HttpHostPausedError: this attempt is neither counted nor sent.
 * 2. Daily budget (budgeted hosts only), BEFORE the rate limiter. One slot is taken and
 *    `onConsumed` awaited before the rate-limit wait. An exhausted budget therefore fails at once
 *    (HttpDailyBudgetExhaustedError) instead of after a wait, and the persisted count is never
 *    behind what went out. Slots are never refunded: an attempt aborted while queued, released by
 *    a host pause, or failed still counts (a conservative count).
 * 3. Rate limit. The caller waits for its token-bucket slot. A wait abandoned through an abort or a
 *    host pause returns its token, so nobody behind it is delayed.
 * 4. One fetch, under the per-attempt timeout.
 * 5. Decide. The attempt is done (success or miss), or it is retried after `Retry-After` or backoff,
 *    or it gives up. A 429/503 also pauses the host for every caller, and a 429 without
 *    `Retry-After` waits at least `retry.throttleRetryFloorMs`. A `Retry-After` beyond
 *    `retry.maxRetryAfterMs` pauses the host for up to `retry.maxHostPauseMs` and ends this request.
 * The caller's AbortSignal interrupts steps 2 to 5 and the sleeps between attempts (HttpAbortedError).
 */
export function createHttpClient(options?: HttpClientOptions): HttpClient;
```

The other public symbols restate their part of the order and point here:

| Symbol | New JSDoc (substance) |
|---|---|
| `RequestOptions.signal` | "Caller cancellation (Ctrl-C). Aborts the daily-budget `onConsumed` wait, the rate-limit wait (returning its token), the request, and backoff sleeps, ending the call with HttpAbortedError. A daily-budget slot already taken for the attempt is not refunded. See createHttpClient, 'attempt lifecycle'." |
| `HttpClientOptions.dailyBudgets` | "Per-host daily-budget persistence: a consumed-today seed and a consumption callback. Each attempt to a budgeted host (retries included) takes its slot before its rate-limit wait (budget before limiter) and keeps it whatever happens next. `onConsumed` is awaited at that point, but never past the caller's AbortSignal. One that throws or rejects before an abort fails only that request. See createHttpClient, 'attempt lifecycle'." |
| `DailyBudgetPersistence.onConsumed`, `DailyBudgetTracker.consume` | As in §3.5. |
| `RateLimiter.acquire` | As in §3.4. |
| code comment at the budget call in `executeRequest` | "Steps 1 to 3 of the attempt lifecycle (createHttpClient JSDoc): pause check, budget before limiter, limiter." This replaces "(abort and refund: M1-12)". |

### 3.9 Operational events (`operations/*`, AC8)

```ts
// operations/operational-event.ts
/**
 * How urgently a human must look. 'warning': within days (an expired hold, a refusal that heals
 * itself once the source does). 'critical': now (a step could not run).
 */
export const OPERATIONAL_EVENT_SEVERITIES = ['warning', 'critical'] as const;
/** One of {@link OPERATIONAL_EVENT_SEVERITIES}. */
export type OperationalEventSeverity = (typeof OPERATIONAL_EVENT_SEVERITIES)[number];

/** Kinds are kebab-case and emitter-defined ('menu-lost-votes', 'watermark-hold-expired'); alert rules key on them. */
export const OPERATIONAL_EVENT_KIND_PATTERN: RegExp = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** What an emitter supplies. Log-safe by contract, like JustUsError context: never addresses, keys or user input. */
export interface OperationalEventInput {
  readonly kind: string;
  readonly severity: OperationalEventSeverity;
  /** The external system concerned: 'senate.gov', 'openstates', 'congress.gov'. */
  readonly source: string;
  /** What the event is about: 'menu 119-2', '119-2-00244', 'ocd-bill/…'. */
  readonly subject: string;
  /** One line for a human: what happened and what to do about it. */
  readonly summary: string;
  /** Plain, log-safe data: scope, reason, counts, ISO instants. */
  readonly context?: Readonly<Record<string, unknown>> | undefined;
}

/** Something a human must notice although the process carried on, or stopped cleanly. Deep-frozen. */
export interface OperationalEvent {
  readonly kind: string;
  readonly severity: OperationalEventSeverity;
  /** ISO-8601, from the hook's clock. */
  readonly occurredAt: string;
  readonly source: string;
  readonly subject: string;
  readonly summary: string;
  readonly context: Readonly<Record<string, unknown>>;
}

/**
 * Pure. Validates the input and throws a RangeError naming every problem (kind not kebab-case,
 * unknown severity, empty source/subject/summary, context not a plain object, a non-finite
 * instant). Returns a deep-frozen event: the summary has street addresses scrubbed
 * (scrubStreetAddresses), and the context has been through redactLogRecord. That is the same
 * defence in depth as attempt histories, because events may be printed or persisted without
 * passing through the logger.
 */
export function createOperationalEvent(
  input: OperationalEventInput,
  occurredAtMs: number,
): OperationalEvent;
```

```ts
// operations/operational-event-hook.ts
/**
 * Receives every event a hook emits. Synchronous and side-effect-light by contract (a log line, an
 * in-memory append). It must not do I/O, so emitting can never stall or reorder an ingest step. A
 * sink that throws is a bug, and the error propagates out of `emit`. To persist events, record
 * them and write them with the run's own row.
 */
export type OperationalEventSink = (event: OperationalEvent) => void;

/** The alerting hook a component emits to. Injected like a logger. */
export interface OperationalEventHook {
  /** Builds the event (createOperationalEvent, stamped by the hook's clock), hands it to every sink in order, and returns it. */
  readonly emit: (input: OperationalEventInput) => OperationalEvent;
}

/** @throws RangeError when `sinks` is empty: a hook nobody hears would swallow alerts. */
export function createOperationalEventHook(options: {
  readonly sinks: readonly OperationalEventSink[];
  /** Default systemClock. */
  readonly clock?: Clock | undefined;
}): OperationalEventHook;
```

```ts
// operations/operational-event-sinks.ts
/** The `msg` of every operational-event log line: the one string a log-based alert rule matches. */
export const OPERATIONAL_EVENT_LOG_MESSAGE = 'operational event' as const;

/**
 * Logs each event as `{ operationalEvent: event }` with OPERATIONAL_EVENT_LOG_MESSAGE: at warn for
 * 'warning' and at error for 'critical'. The logger's redaction still applies.
 */
export function createLoggingOperationalEventSink(logger: Logger): OperationalEventSink;

/** Keeps every event in memory, in order: for run reports, QA and tests. */
export interface RecordingOperationalEventSink {
  readonly sink: OperationalEventSink;
  /** A frozen snapshot, oldest first. */
  readonly events: () => readonly OperationalEvent[];
}
export function createRecordingOperationalEventSink(): RecordingOperationalEventSink;
```

Usage (the Senate refusal of §4.8):

```ts
const operationalEvents = createOperationalEventHook({
  clock: systemClock,
  sinks: [createLoggingOperationalEventSink(logger)],
});
operationalEvents.emit({
  kind: 'menu-lost-votes',
  severity: 'warning',
  source: 'senate.gov',
  subject: 'menu 119-2',
  summary:
    'Senate menu 119-2 refused (empty-menu): the menu lists no votes, yet the scope has 412 stored live votes; nothing was marked removed and the full pass did not run',
  context: { scope: 'senate:votes:119-2', reason: 'empty-menu', storedLiveVotes: 412, fallbackSince: '2026-10-02T00:00:00.000Z' },
});
// stderr: {"level":40,"time":"…","msg":"operational event","operationalEvent":{"kind":"menu-lost-votes","severity":"warning",…}}
```

**Emitters in M1.** The only emitter is the Senate session (§3.10, §4.8). M1-13 emits nothing; none of its units
needs an alert. The hold-expiry half of AC10 is met by a QA record (§3.12), not an event. A later card that wants a
push alert for expired holds can emit `watermark-hold-expired` (`severity: 'warning'`, `subject` = the item key,
`context: { scope, heldSince, maxHoldAgeMs }`) where the steps log `watermark hold expired` today. It should take
any persistence from the step's own data, written with the run row, never from a sink.

### 3.10 Ingest call sites

```ts
// packages/ingest/src/common/operational-events.ts (new; pure)
import type { OperationalEventInput, OperationalEventSeverity } from '@just-us/shared';

/** Operational-event kinds ingest emits. Each matches the invariant or failure kind it reports. */
export const INGEST_OPERATIONAL_EVENT_KINDS = {
  /** A Senate menu refused (empty, stale, too many vanished): nothing marked, no full pass. */
  menuLostVotes: 'menu-lost-votes',
  /** A Senate menu missing although the scope has stored live votes: the run failed. */
  menuUnavailable: 'menu-unavailable',
} as const;
/** One of the values of {@link INGEST_OPERATIONAL_EVENT_KINDS}. */
export type IngestOperationalEventKind =
  (typeof INGEST_OPERATIONAL_EVENT_KINDS)[keyof typeof INGEST_OPERATIONAL_EVENT_KINDS];

/** SourceDataError invariants that alert when thrown, and how urgently. Any other invariant stays a counted failure. */
export const ALERTING_SOURCE_INVARIANT_SEVERITIES: Readonly<
  Record<IngestOperationalEventKind, OperationalEventSeverity>
> = {
  [INGEST_OPERATIONAL_EVENT_KINDS.menuLostVotes]: 'warning',
  [INGEST_OPERATIONAL_EVENT_KINDS.menuUnavailable]: 'critical',
};

/**
 * The event for a SourceDataError whose invariant is in ALERTING_SOURCE_INVARIANT_SEVERITIES, with
 * the error's source, key (as subject), message (as summary) and context plus `scope`. null for any
 * other error, which stays a plain run failure.
 */
export function sourceInvariantEvent(error: unknown, scope: string): OperationalEventInput | null;
```

```ts
// packages/ingest/src/federal/senate/menu-refusal-event.ts (new; pure)
/** The 'menu-lost-votes' event (warning) for a menu the guard refused: context = the refusal's log context plus scope and fallbackSince. */
export function menuRefusalEvent(input: {
  readonly scope: string;
  /** voteMenuKey(congress, session): 'menu 119-2'. */
  readonly menuKey: string;
  readonly refusal: MenuLossRefusal;
  readonly fallbackSince: Date;
}): OperationalEventInput;
```

```ts
// packages/ingest/src/federal/senate/senate-votes-dependencies.ts
export interface SenateVotesDependencies {
  // … unchanged …
  /** M1-12. Where invariant refusals are announced (menu-lost-votes, menu-unavailable). */
  readonly operationalEvents: OperationalEventHook;
}
export interface SenateVotesContext {
  readonly db: Database;
  readonly http: HttpClient;
  readonly logger: Logger;
  readonly clock: Clock;
  /** M1-12. Default: a hook with one logging sink over `logger`, stamped by `clock`. */
  readonly operationalEvents?: OperationalEventHook | undefined;
}
// createSenateVotesDependencies: operationalEvents: context.operationalEvents
//   ?? createOperationalEventHook({ clock, sinks: [createLoggingOperationalEventSink(logger)] })
```

The context field is optional so that the four existing callers of `createSenateVotesDependencies`
(`senate-votes-step.ts`, `senate-votes-federal-step.ts` and two crosswalk integration tests) compile unchanged and
log their events. The deps field is required, so the session never has to ask whether a hook exists.

```ts
// packages/ingest/src/common/ingest-run-requests.ts
/** What the request meter persists for the running step. */
export interface StepRequestCounts {
  /** Every request of the step. */
  readonly apiRequests: number;
  /** UTC day ('YYYY-MM-DD') of the step's latest request (its DailyBudgetUsage.utcDay). */
  readonly lastUtcDay: string;
  /** The step's requests on `lastUtcDay`. */
  readonly onLastUtcDay: number;
}

/** Written by the request meter only: the UTC day of the step's latest request. */
export const REQUESTS_LAST_UTC_DAY_KEY = 'apiRequestsLastUtcDay';
/** Written by the request meter only: the step's requests on that day. */
export const REQUESTS_ON_LAST_UTC_DAY_KEY = 'apiRequestsOnLastUtcDay';
/** Legacy (rows from M1-06 to M1-08): read, never written again. */
export const REQUESTS_AFTER_START_DAY_KEY = 'apiRequestsAfterStartDay';
/** Keys the run store's progress and finish writes keep from the row (they replace the rest of `counts`). */
export const METER_ONLY_COUNT_KEYS = [
  REQUESTS_LAST_UTC_DAY_KEY,
  REQUESTS_ON_LAST_UTC_DAY_KEY,
  REQUESTS_AFTER_START_DAY_KEY,
] as const;
/** How far back a run may have started and still be sending requests today: a week (no step runs that long). */
export const API_REQUEST_LOOKBACK_MS = 7 * 86_400_000;

/** Sets the three meter keys on the run's counts (absolute values, so a repeat is a no-op). */
export async function recordIngestRunApiRequests(
  executor: DatabaseExecutor,
  runId: string,
  requests: StepRequestCounts,
): Promise<void>;

/**
 * Requests of `source` counted on `utcDay` ('YYYY-MM-DD'), whatever the runs' status. This is
 * Σ apiRequestsOnLastUtcDay over runs whose apiRequestsLastUtcDay is `utcDay`. A run started any
 * number of days earlier counts its requests on that day, which fixes the two-midnight undercount.
 * Rows written before M1-12 are read by their own rule: apiRequests of runs started on `utcDay`,
 * apiRequestsAfterStartDay of runs started the day before. Rows started more than
 * API_REQUEST_LOOKBACK_MS earlier are not read. A missing or malformed count is 0.
 */
export async function sumApiRequestsOnUtcDay(
  executor: DatabaseExecutor,
  source: SourceSystem,
  utcDay: string,
): Promise<number>;
// replaces sumApiRequestsSince(executor, source, since); its one caller is commands/indiana.ts
```

```ts
// packages/ingest/src/indiana/command/request-meter.ts
export interface RequestMeter {
  /** The daily-budget hook: counts one request on `usage.utcDay` and persists the running step's counts. */
  readonly onConsumed: (usage: DailyBudgetUsage) => Promise<void>;
  // beginStep, stepRequests, totalRequests, requestsToday: unchanged
}
// PersistStepRequests = (runId: string, requests: StepRequestCounts) => Promise<void>; StepRequestCounts moves to common/.
```

### 3.11 Public surface and compatibility

New runtime exports from `@just-us/shared`: `HttpHostPausedError`, `THROTTLE_STATUSES`,
`computeStatusBackoffDelayMs`, `TOKENS_AT_PAUSE_END`, `LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE`,
`OPERATIONAL_EVENT_SEVERITIES`, `OPERATIONAL_EVENT_KIND_PATTERN`, `OPERATIONAL_EVENT_LOG_MESSAGE`,
`createOperationalEvent`, `createOperationalEventHook`, `createLoggingOperationalEventSink`,
`createRecordingOperationalEventSink`. New types: `OperationalEvent`, `OperationalEventInput`,
`OperationalEventSeverity`, `OperationalEventSink`, `OperationalEventHook`, `RecordingOperationalEventSink`.
`index.test.ts`'s `RUNTIME_EXPORTS` list gains the runtime names.

| Change | Kind | Who is affected (grep of `packages/` on `main`) |
|---|---|---|
| `RetryPolicy.throttleRetryFloorMs`, `.maxHostPauseMs` (required) | type + values | Full `RetryPolicy` literals: 5 in shared tests (`host-policy.test.ts`, `retry.acceptance.test.ts`, `http-client.retry.test.ts` ×2, plus the invalid-policy case). None in `ingest` or `geo`. |
| `DailyBudgetUsage.utcDay` | additive field | Readers unaffected. Built only by `describeDailyBudgetUsage` (plus shared test literals, if any). |
| `DailyBudgetTracker.consume(signal?)` | additive parameter | Called only by `http-client.ts`. |
| `createDailyBudgetTracker({ logger })` | new required input | Called only by `http-client.ts` and shared tests. |
| `RateLimiter.pausedUntil` | additive member | No implementations outside `shared`. |
| `HttpRetryExhaustedError.hostPausedUntil` | additive field, optional constructor input | Ingest tests construct this error (`daily-budget*.test.ts`, `stops-and-failures.integration.test.ts`); they compile unchanged. |
| `HttpHostPausedError`, `HTTP_HOST_PAUSED` | new | Ingest classifies it by the existing default (`fatal`); no ingest code change. |
| `takeToken`: one token at a pause end | behaviour | Shared tests pinning "up to burst after a pause" (§8.3). |
| 429 floor | behaviour | None found on `main`: every scripted 429 carries `Retry-After`, except the malformed-header case, which pins `random 1` → 1,000 ms (unchanged). |
| Miss digest withheld on private hosts | behaviour | Only the Census host and unregistered hosts. Geo never reads `bodySha256`. Every ingest host has `captureBodyPreview: true`. |
| `OPENSTATES_BURST` 2 → 1 (M1-13 R1) | behaviour | Tests that pin the default Open States pacing: shared `http-client.requests.test.ts` ("spaces Open States requests at 10/min with a burst of 2"), ingest `open-states-client.test.ts` ("starts 12 page requests at 0, 0, 6, 12 … 60 s") and `open-states-client-rate-limit.acceptance.test.ts` (§8.3). Limiter tests that pass `perMinute(10, 2)` explicitly are unaffected. |
| `counts.holdsExpiredOldestAt`, `QaScopeRuns.unresolvedExpiredHolds` | additive key and field | The three hold-partition sites and `optionalRunCounts` (§3.12). QA builders (`qa/testing/qa-report-builders.ts`) gain the field. The QA JSON gains a field, which is a compatible change, so `QA_REPORT_SCHEMA_VERSION` stays 1. |
| An abandoned wait returns its token | behaviour | Checked: "forgets an aborted caller…" keeps its 2,000 ms expectation; the abort-and-budget acceptance cases still pass (§8.3). |

**Ingest call sites that change**, by originating card. M1-04: none. M1-05: Senate deps and session (two emits).
M1-06: `request-meter.ts`, `commands/indiana.ts`, `fake-open-states.ts`, `ingest-harness.ts`. M1-07: none.
M1-08: `common/ingest-run-requests.ts`, `common/ingest-run-store.ts`, and for the QA record `common/watermark.ts`,
`common/failure-kinds.ts`, `common/item-results.ts`, `federal/steps/step-runner.ts`, the Indiana `bills-step.ts`
and the four `qa/` files of §2. Tests referencing `apiRequestsAfterStartDay`, `sumApiRequestsSince`, the
expired-holds check or the Open States default pacing change with them (§8.3).

### 3.12 QA record of expired holds (AC10, first half)

M1-08 P1 caps a hold at seven days. Once it expires, the watermark moves past the failed item, and the item is no
longer retried by the default window. QA's `expiredWatermarkHolds` reads only the latest run's `holdsExpired`, so the
next clean run hides the failure, although nothing fixed it. The fix keeps every expiry on record until a later
successful run of the same scope covers the hold's instant again.

```ts
// packages/ingest/src/common/watermark.ts
/** The earliest instant among `holds`; null for none. Pure. */
export function earliestHoldAt(holds: readonly WatermarkHold[]): Date | null;
```

```ts
// packages/ingest/src/common/failure-kinds.ts
export interface OptionalRunCounts {
  readonly failedByKind?: Readonly<Record<string, number>>;
  readonly holdsExpired?: number;
  /** M1-12. ISO instant of the run's oldest expired hold: present exactly when holdsExpired is. */
  readonly holdsExpiredOldestAt?: string;
  readonly votesMoved?: number;
}
export function optionalRunCounts(input: {
  readonly failureKinds?: readonly string[] | undefined;
  readonly holdsExpired?: number | undefined;
  /** M1-12. Written (as ISO) only when holdsExpired > 0 and this is not null. */
  readonly holdsExpiredOldestAt?: Date | null | undefined;
  readonly votesMoved?: number | undefined;
}): OptionalRunCounts;
```

The three hold-partition sites keep their existing `expired` count and also return `oldestExpiredAt:
earliestHoldAt(expired)`. Those sites are `partitionAndLogHolds` (federal steps and the Senate session) and the
Indiana `partitionBillHolds`. Each caller passes the instant to `optionalRunCounts` beside `holdsExpired`. The warn
line `watermark hold expired` is unchanged.

```ts
// packages/ingest/src/qa/qa-report.ts
export interface QaRunCounts {
  // … unchanged …
  /** M1-12. ISO instant of the run's oldest expired hold; null when none, or for a row written before M1-12. */
  readonly holdsExpiredOldestAt: string | null;
}
export interface QaScopeRuns {
  // … unchanged …
  /**
   * M1-12. Expired holds still on record: Σ holdsExpired over the scope's runs whose expiry no
   * later succeeded run has re-covered, and the oldest such instant.
   */
  readonly unresolvedExpiredHolds: { readonly count: number; readonly oldestAt: string | null };
}
```

```ts
// packages/ingest/src/qa/unresolved-expired-holds.ts (new; pure)
/** The fields of a run the record needs (QaRunRow's subset, counts already read). */
export interface ExpiredHoldRun {
  readonly status: RunStatus;
  readonly startedAt: string;          // ISO
  readonly since: string | null;       // ISO; null = a full pass
  readonly holdsExpired: number;
  readonly holdsExpiredOldestAt: string | null;
}

/**
 * A run's expired holds stay on record until a LATER run of the same scope that SUCCEEDED either
 * is a full pass (`since` null) or started with `since` at or before the run's
 * holdsExpiredOldestAt. Its window then covers the held items again: they were retried, and a
 * renewed failure would raise a fresh hold. A row without the instant (written before M1-12) is
 * cleared only by a full pass. Returns Σ holdsExpired and the minimum instant over the runs still
 * on record.
 */
export function unresolvedExpiredHolds(runs: readonly ExpiredHoldRun[]): {
  readonly count: number;
  readonly oldestAt: string | null;
};
```

`summarizeScopeRuns` fills `unresolvedExpiredHolds` from each scope's rows (it already reads them all).
`expiredWatermarkHolds` warns on `unresolvedExpiredHolds.count > 0`, listing `${scope}: ${count} since ${date of
oldestAt}`; its pass condition reads "no expired watermark hold is still on record". The remedy sentence is
M1-13's (§1.3). The check stays a `warn`, as today.

## 4. Data flow

Timelines use a virtual clock that starts at `T0 = 2026-10-03T12:00:00.000Z`, with fetches answering instantly
unless stated otherwise. That is how the fake-timer tests in §8 drive them. Host figures: Congress.gov 5,000/h
(spacing 720 ms, burst 10), Open States 10/min (spacing 6 s, burst 1 after R1, 250/day). Retry policy defaults:
`maxRetryAfterMs` 120 s, `throttleRetryFloorMs` 1 s, `maxHostPauseMs` 1 h.

### 4.1 The attempt loop after M1-12 (`executeRequest`)

```
for attempt = 1, 2, …:
  0. caller signal aborted → throw HttpAbortedError                                    (unchanged)
  1. pausedUntil = limiter.pausedUntil()
     if pausedUntil − clock.now() > policy.retry.maxRetryAfterMs
        → throw HttpHostPausedError({ host, endpoint, pausedUntil: ISO, attempts })     (NEW: nothing counted, nothing sent)
  2. await abortable(() => dailyBudget?.consume(signal))                               (NEW: consume honours the signal)
  3. waitedMs += await acquire(limiter, AbortSignal.any([pauseReleases.signal(), signal?]))
       rejection: caller signal aborted → HttpAbortedError
                  reason instanceof HostPauseRelease → HttpHostPausedError({ …, attempts })   (NEW)
                  anything else → rethrow
  4. result = performAttempt(…)                                                        (unchanged)
  5. decideAfterAttempt:
       network / timeout                → retry after computeBackoffDelayMs(attempt)   (unchanged)
       non-retryable status             → done; a miss on a captureBodyPreview:false host has meta.bodySha256 = null (NEW)
       retryable status:
         retryAfterMs = parseRetryAfterMs(header)
         if retryAfterMs !== null && retryAfterMs > maxRetryAfterMs:
            hostPausedUntil = SERVER_PUSHBACK_STATUSES.has(status)
                              ? pauseHostBeyondCap(attemptEndedAt, retryAfterMs)       (NEW)
                              : null
            → give up
         delayMs = retryAfterMs ?? computeStatusBackoffDelayMs(status, attempt, policy, random)   (NEW: 429 floor)
         if SERVER_PUSHBACK_STATUSES.has(status): limiter.pauseUntil(attemptEndedAt + delayMs)   (unchanged)
         → retry
  6. give up → throw HttpRetryExhaustedError({ reason: 'retry-after-exceeds-cap', attempts, hostPausedUntil })
     last attempt → throw HttpRetryExhaustedError({ reason: 'max-attempts', … })        (unchanged)
     else warn + clock.sleep(delayMs, signal)                                          (unchanged)

pauseHostBeyondCap(attemptEndedAt, retryAfterMs):
  pauseMs = min(retryAfterMs, policy.retry.maxHostPauseMs)
  until   = attemptEndedAt + pauseMs
  limiter.pauseUntil(until)                 // queued waiters re-planned behind it …
  if until − clock.now() > policy.retry.maxRetryAfterMs:
     pauseReleases.release(until)           // … then released: their acquire rejects with HostPauseRelease(until)
                                            // (false only when maxHostPauseMs == maxRetryAfterMs: they wait, as in step 1)
  logger.warn({ host, endpoint, status, retryAfterMs, pauseMs, pausedUntil: ISO(until) },
              'HTTP host paused by server pushback beyond the retry cap')
  return ISO(until)
```

`pauseReleases` is per host and private to the client. It holds one `AbortController` that every rate-limit wait of
that host also listens to. `release(until)` swaps in a fresh controller and aborts the old one with a frozen
`HostPauseRelease { pausedUntil }`, a module-private class. The released waits leave the limiter through its normal
abort path (§4.5), so their tokens return. Requests that reach step 3 afterwards use the fresh signal, and new
requests stop at step 1 anyway. This and the limiter are the client's only mutable state, as before.

Step 1 compares against `clock.now()`. On the fixed-now replay clock (`now` never moves), a pause beyond the cap
therefore never ends, and every later request to that host fails at once instead of hanging. That is the right
behaviour for a replay of a long `Retry-After`, and it is pinned in `http-client.clocks.test.ts`. A pause within
the cap still ends there in exactly one sleep (the existing 503 → 200 test).

### 4.2 AC1: a `Retry-After` beyond the cap pauses the host

```
T0          R1 attempt 1 → 429, Retry-After: 3600
            3,600,000 > 120,000 and 429 is pushback → pauseMs = min(3,600,000, 3,600,000)
            limiter.pauseUntil(T0 + 3,600,000); no waiters to release
            warn "HTTP host paused by server pushback beyond the retry cap" { pausedUntil: 13:00:00.000Z }
            R1 throws HttpRetryExhaustedError(reason 'retry-after-exceeds-cap', attempts: 1,
                                             hostPausedUntil '2026-10-03T13:00:00.000Z')
T0+5 s      R2: step 1 → 3,595,000 ms left > 120,000 → HttpHostPausedError(attempts: [])
            no fetch, and on a budgeted host no slot taken             ← before M1-12: a second 429, a lost attempt and slot
T0+58:00    R3: step 1 → 120,000 left ≤ 120,000 → step 2 → step 3: takeAt = 13:00:00.000;
            the refill crosses the pause end → tokens' = min(1, 9 + …) = 1 → waits 120,000 ms
T0+58:20    R4: 100,000 left → waits; updatedAt is now the pause end, so no second cut: tokens 0 → 13:00:00.720
T0+60:00    R3 is the probe (fetch at 13:00:00.000). If it gets 429 Retry-After 3600 again: a new pause to 14:00:00;
            R4 is still queued (due 13:00:00.720), so it is released: HttpHostPausedError; its slot stays counted
```

- **Clamping.** `Retry-After: 7200` pauses for `maxHostPauseMs` (1 h). The warn line carries both `retryAfterMs:
  7200000` and `pauseMs: 3600000`. An HTTP-date `Retry-After` behaves the same way (`parseRetryAfterMs` already
  turns it into a delay).
- **Queued caller released** (Congress.gov overridden to `perSecond(10, 1)`). R1 takes the only token at T0. R2
  arrives at T0 and is due at +100 ms. R1's 429 `Retry-After: 3600` lands at +50 ms. The pause re-plans R2 behind
  13:00, then releases it: R2 rejects at +50 ms with `HttpHostPausedError`. There is one fetch in total.
- **A retry meets a long pause.** R1 gets a 503 with no `Retry-After` and sleeps its backoff, which also pauses the
  host for that long. Meanwhile R2, whose request was already in flight, gets a 429 `Retry-After: 3600`. R1 wakes,
  and its attempt 2 stops at step 1 with `HttpHostPausedError(attempts: [503 attempt])`.
- **Non-pushback statuses** (408, 425, 500, 502, 504) with a long `Retry-After` give up as today, without pausing
  the host (`hostPausedUntil: null`). Only 429/503 pause the host within the cap today, and the same rule applies
  beyond it.

### 4.3 AC2: the 429 floor

```
Congress.gov (429 OVER_RATE_LIMIT, no Retry-After), random() = 0:
T0          R1 attempt 1 → 429; the bucket still holds 9 tokens
            delayMs = max(1,000, floor(0 · 1,000)) = 1,000            ← before: 0 ms, straight back into the throttle
            limiter.pauseUntil(T0 + 1,000); R1 sleeps 1,000
T0+1 s      attempt 2: step 1 (0 left) → acquire: the refill crosses the pause end → tokens' = min(1, 9 + 1.39) = 1
            → fetch at T0+1,000
            a second 429 → delayMs = max(1,000, U[0, 2,000)); a third → max(1,000, U[0, 4,000))
```

A `Retry-After: 0`, or a past HTTP-date, is the server's explicit answer: no floor applies, as today. A malformed
`Retry-After` (`'soon-ish, please try again'`) parses to null and gets the floor.

**Open States** sends no `Retry-After`. At burst 1, its bucket already spaces a retry 6 s after the refused request:
the refill to the pause end at +1 s gives 1/6 of a token, so the slot is +6 s. The 1 s floor therefore changes nothing
there. The fixed server minute is M1-13's: when the shared retries end on a 429, its Open States client waits 61 s and
sends once more, and only a second 429 is the `server-daily-quota` stop (M1-13 §1.4, U1). The shared floor
deliberately stays at 1 s for that host (§1.6 R2).

### 4.4 AC3: `consume()` under an abort

```
Open States, seed 240, onConsumed = the M1-06 meter's UPDATE, which hangs (database stall):
T0          R: step 1 ok → consume(signal): counted (used 241, utcDay 2026-10-03) → onConsumed(usage) pending
T0+3 s      Ctrl-C: the signal aborts → consume rejects with signal.reason → abortable() → HttpAbortedError at T0+3 s
            no fetch; budgetUsage().used stays 241 (no refund)       ← before M1-12: hung until onConsumed settled
T0+30 s     the UPDATE rejects (connection reset) → logger.error({ err, host, usage },
            'Daily-budget onConsumed failed after its request was aborted'); had it resolved, nothing is logged
```

The race is a small promise combinator inside the tracker. Its listener is removed when either side settles. A
rejection of `onConsumed` that arrives after the abort goes to the logger, so it is never unhandled (Vitest fails a
test on an unhandled rejection, and §8 relies on that). A rejection that arrives first rejects `consume` with the
callback's own error, unchanged from today. A synchronous throw from the callback propagates directly, also as today.

An abort while queued in the limiter (step 3): R1 leaves at T0, R2 is due at +6 s and R3 at +12 s (burst 1). R3's
caller aborts at +2 s. R3 ends with `HttpAbortedError`; its slot stays counted, and its token returns (§4.5). R4,
arriving at +3 s, is due at +12 s instead of +18 s.

### 4.5 AC5: abandoned waits return their token; one probe after a pause

The limiter keeps its M1-03 structure: the pure bucket with reservation debt, and a private `Map<symbol, Waiter>`
in reservation order. There are three changes. An abandoned wait returns its token and re-plans the waiters behind
it. A waiter can be woken early when a re-plan moves it earlier. `takeToken` cuts the refill to one token at a
pause end.

```
acquire(signal):
  startedAt = clock.now()
  { state, waitMs } = takeToken(bucket, policy, startedAt); bucket = state
  if waitMs === 0: return 0
  reservation = Symbol(); waiters.set(reservation, { dueAt: startedAt + waitMs, wake: new AbortController() })
  sleptUntil = startedAt
  try:
    loop:
      { dueAt, wake } = waiterOf(reservation)
      if dueAt <= sleptUntil: break
      try:
        await clock.sleep(dueAt − sleptUntil, signal ? AbortSignal.any([signal, wake.signal]) : wake.signal)
        sleptUntil = dueAt                                   // never re-reads the clock after a full sleep (M1-03 fix)
      catch (error):
        if signal?.aborted: throw signal.reason             // the caller's reason wins, even if a wake landed first
        if error !== SLOT_MOVED_EARLIER: throw error        // a clock failure: propagate
        sleptUntil = max(sleptUntil, min(clock.now(), waiterOf(reservation).dueAt))   // woken early
  catch (error):
    leaveEarly(reservation)                                 // NEW: the token goes back, later waiters move up
    throw error
  waiters.delete(reservation)
  return clock.now() − startedAt

leaveEarly(reservation):
  behind = the reservations after `reservation`, in order
  waiters.delete(reservation)
  replan(clock.now(), behind, 1)                            // its own token plus those of everyone behind it

replan(now, reservations, extraTokens):                     // shared by leaveEarly and pauseUntil
  bucket = returnReservedTokens(bucket, policy, reservations.length + extraTokens)
  for r in reservations:
    previous = waiterOf(r)
    { state, waitMs } = takeToken(bucket, policy, now); bucket = state
    dueAt = now + waitMs
    if dueAt < previous.dueAt: previous.wake.abort(SLOT_MOVED_EARLIER); waiters.set(r, { dueAt, wake: new AbortController() })
    else:                      waiters.set(r, { dueAt, wake: previous.wake })

pauseUntil(epochMs):                                        // unchanged apart from sharing replan
  now = clock.now()
  if epochMs <= max(now, bucket.pausedUntil): return
  bucket = pauseTokenBucket(bucket, epochMs)
  replan(now, every waiting reservation, 0)

pausedUntil(): bucket.pausedUntil
```

**The card's example: ten abandoned Open States waits** (10/min, burst 1). Twelve callers arrive at T0. c1 leaves at
once, and c2 to c12 are due at +6 s, +12 s, …, +66 s (the bucket is at −11 tokens). c3 to c12 abort at +1 s. The first
abort (c3) returns ten tokens (back to −1 as of T0, which is c2's debt) and re-takes c4 to c12 at +1 s. The refill
gives 1/6 of a token, so c4 is due at +12 s (c3's old slot), c5 at +18 s, …, c12 at +60 s, each woken early. Every
later abort repeats this one step shorter. Once all ten have left, the bucket holds −5/6 of a token at +1 s, and c2
is still due at +6 s. c13 arrives at +2 s: tokens' = −5/6 + 1/6 = −2/3, so it is due at
+2 s + (5/3) × 6 s = **+12 s**, right behind c2. Before M1-12 it was due at +72 s (−11 + 1/3 tokens). The saving is
the card's "~60 s".

**FIFO.** c1 leaves at T0, and c2, c3 and c4 are due at +6, +12 and +18 s. c3 aborts at +1 s: `behind = [c4]`, so two
tokens return and the bucket is back to −1 (c2's debt). c4 is re-taken at +1 s with tokens' = −1 + 1/6, which puts
it at +12 s (c3's old slot), and it is woken early. c2 is untouched at +6 s.

**One probe after a pause** (`TOKENS_AT_PAUSE_END = 1`). Congress.gov: R1 gets a 429 `Retry-After: 10` at T0, and
four callers c2 to c5 arrive between +100 and +400 ms. c2's take is the first to cross the pause end:
tokens' = min(1, 9 + 10 × 1.39) = 1, so c2 is the probe at +10,000. c3 finds `updatedAt` = the pause end, so there
is no cut and 0 tokens: it is due at +10,720. c4 follows at +11,440 and c5 at +12,160. R1's retry acquires after
its own 10 s sleep, at +12,880. Before M1-12, all five left at +10,000. The existing test with one concurrent caller
moves from `[0, 10_000, 10_000]` to `[0, 10_000, 10_720]`. A caller arriving long after a pause ended sees a full
bucket again: the cut applies only at the pause-end instant, and the refill after it is normal.

**Why the limiter invariants still hold.** The §8.2 harness checks all six.

- *I2 Conformance* (any window holds at most burst + rate·Δt departures). The cut lowers the refill. A wake-early
  moves a sleeper to a slot that `takeToken` computes from the same state a new arrival would see. Neither can add
  a departure.
- *I6 Abort transparency* (survivors leave as if the leaver had never arrived). While a reservation is pending, the
  bucket including its debt is below zero, so the burst cap cannot bind. Returning the tokens of a suffix of
  pending reservations therefore restores exactly the state without them. Re-taking the survivors in order then
  gives the slots they would have had: a slot depends only on the cumulative token count, not on when it was
  reserved. One bounded exception remains, the same one `returnReservedTokens` already documents: a caller whose
  slot passed a moment ago but who has not resumed. The burst cap bounds it. On the virtual clock it cannot occur,
  because a sleeper whose slot has passed has already resumed.
- *I4 FIFO.* Re-plans re-take in reservation order, and `takeToken` hands out non-decreasing slots.
- *I3 Pause hold and I5 one probe.* Every take during a pause is deferred to its end, and the bucket holds at most
  one token there.
- *I1 Termination.* Each loop pass either completes a sleep, which sets `sleptUntil` to the slept-to due time, or
  is woken early. A completed sleep is followed by another pass only if a pause moved the due time later, which is
  bounded by the number of pauses. A wake-early is bounded by the number of re-plans. A woken waiter takes
  `max(sleptUntil, min(clock.now(), dueAt))` and otherwise never re-reads the clock. So a clock whose `now` never
  moves still ends: the next sleep completes and sets `sleptUntil = dueAt`.

### 4.6 AC6: no body digest in misses from private hosts

When `decideAfterAttempt` builds the meta for a non-success class (304, 3xx, 404/410) on a host with
`captureBodyPreview: false`, it sets `bodySha256: null` and skips hashing. `unexpectedContent` (a 2xx with the wrong
body) uses `withholdBodyDigest(exchange.meta)` on such hosts. Example: a Census 302 to an HTML page whose body may
echo the address. The miss is `{ kind: 'not-found', reason: 'redirect', location (query stripped, as today),
meta: { …, bodySha256: null } }`. Geo's `requireHttpSuccess` turns it into an `HttpMissError` whose `context.miss`
carries no digest, and the serialised log line contains no 64-hex string. A success from the same host still has its
digest. On hosts with `captureBodyPreview: true` nothing changes; ingest stores those digests as `content_sha256`.

### 4.7 AC7 and AC9: a run spanning two UTC midnights

**Shared tracker** (`limit 250`, created `2026-10-03T23:00:00Z` with `consumedToday: 240`):

```
2026-10-03T23:30:00Z     consume → used 241, utcDay 2026-10-03, resetsAt 2026-10-04T00:00:00.000Z
… nine more by 23:59     used 250; the next consume → HttpDailyBudgetExhaustedError(used 250, resetsAt 2026-10-04T00:00Z)
2026-10-04T00:00:00.000Z consume → used 1, utcDay 2026-10-04, resetsAt 2026-10-05T00:00:00.000Z (seed forgotten)
2026-10-04T23:59:59.999Z consume → still day 2026-10-04
2026-10-05T00:00:00.000Z consume → used 1, utcDay 2026-10-05
```

No code changes here apart from `utcDay`. The tests pin the behaviour that already exists.

**Ingest meter and reader.** One Indiana step begins at `2026-10-03T23:00Z` and makes 10 requests on 10-03, 5 on
10-04 and 3 on 10-05. The meter's `onConsumed(usage)` keeps a per-step counter keyed by `usage.utcDay`. When the day
changes, the counter restarts at 0 for the new day. After every request it persists `{ apiRequests: 18,
apiRequestsLastUtcDay: '2026-10-05', apiRequestsOnLastUtcDay: 3 }` (absolute values). A run starting at
`2026-10-05T01:00Z` seeds its budget with `sumApiRequestsOnUtcDay(db, 'openstates', '2026-10-05')`, which includes
those 3. Before M1-12, `sumApiRequestsSince(2026-10-05T00:00Z)` read only runs started on or after 10-04, so the long
step was invisible: an undercount of 3. Had the step started on 10-04, its `apiRequestsAfterStartDay` would have
lumped 10-04 and 10-05 together. A legacy row, with `apiRequestsAfterStartDay` and no new keys, is read by the old
rule, so the deploy day stays exact. The run store's progress and finish writes merge `METER_ONLY_COUNT_KEYS` from
the row, exactly as they keep `apiRequestsAfterStartDay` today (`countsKeepingMeterOnlyCount`).

The meter's `requestsToday()` is unchanged in meaning (the process's requests on today's UTC day). It now follows
`usage.utcDay` instead of re-deriving the day from its own clock, so the tracker and the meter can never disagree
about which side of midnight a request fell on.

### 4.8 AC8: the Senate invariants reach the hook

- **`menu-lost-votes`** (the P5 refusal, which is not thrown). Immediately after the existing
  `logger.warn(…, MENU_REFUSED_LOG_MESSAGE)`, the session calls `deps.operationalEvents.emit(menuRefusalEvent({
  scope, menuKey: voteMenuKey(congress, session), refusal, fallbackSince }))` with `severity: 'warning'`. The run then
  continues as today: a non-marking incremental plan, `succeeded`, `failedByKind['menu-lost-votes'] = 1`, exit 3.
- **`menu-unavailable`** (thrown as `SourceDataError`). In the failure catch, after `deps.runs.finish(…'failed'…)`,
  the session runs `const event = sourceInvariantEvent(error, scope); if (event !== null)
  deps.operationalEvents.emit(event);` with `severity: 'critical'`. It emits after the row is written, so a
  (buggy) throwing sink cannot leave the row `running`. Any other error emits nothing.
- **Default wiring.** `createSenateVotesDependencies` builds a logging hook over the step's logger (which already
  carries the `scope` binding) unless the context supplies one. Production `ingest federal` therefore prints, at
  error:

```json
{"level":50,"msg":"operational event","scope":"senate:votes:119-2","operationalEvent":{"kind":"menu-unavailable","severity":"critical","occurredAt":"2026-10-03T12:00:00.000Z","source":"senate.gov","subject":"menu 119-2","summary":"senate.gov senate-vote-menu menu 119-2: menu-unavailable: the menu is not found (HTTP 302 to https://www.senate.gov/…), yet the scope has 412 stored live votes","context":{"scope":"senate:votes:119-2","invariant":"menu-unavailable","reason":"redirect","storedLiveVotes":412}}}
```

The existing warn and error lines stay, because their messages are pinned by M1-05 and M1-08 tests. The operational
event line is the one machine-matchable signature for "a human must look" (`msg: "operational event"`). M5 can route
it to email or a webhook without touching the emitters.

### 4.9 AC10: QA keeps expired holds on record

```
senate:votes:119-2 (the Senate step logs and counts holds as today; the instant is the hold's Eastern midnight):
09-20  vote 00244 fails (tally-mismatch); it holds the watermark at 2026-09-20T04:00Z
09-27  run: the hold is now older than 7 days → expires: counts { failed 1, holdsExpired 1,
       holdsExpiredOldestAt '2026-09-20T04:00:00.000Z' }; warn 'watermark hold expired'
09-28  run (incremental, since 09-26): vote 00244 is outside the window, so it is not retried and does not fail
       → a clean run: holdsExpired absent
       before M1-12: QA reads only the latest run → expired-watermark-holds PASS (the failure is forgotten)
       M1-12: the 09-27 expiry has no later succeeded run with since null or since ≤ 09-20T04:00Z
              → WARN "senate:votes:119-2: 1 since 2026-09-20 — <M1-13's remedy: --refresh …>"
10-01  `just ingest federal --congress 119 --only votes --refresh` → a succeeded full pass (since null)
       → the 09-27 run is re-covered → PASS
       (had 00244 failed again in that pass, it would hold the watermark afresh and, a week later, expire again)
```

Federal bills follow the same rule: after a fix, M1-13's remedy `--since <the hold date>` starts at or before the
instant, so a succeeded run clears the record. A row written before M1-12 has `holdsExpired` but no instant, and only
a full pass clears it. That is conservative, and it affects at most the expiries already on `main` at deploy time.
The record is computed from rows QA already reads (`summarizeScopeRuns` loads every `ingest_runs` row), so it adds no
query.

## 5. Error taxonomy

The M1-03 rule stands. A typed result is used when the caller has a sensible branch at the call site, and a
thrown `JustUsError` when the only sane response is to stop this unit of work and report it. M1-12 adds no new
miss kinds. It adds one error class, extends one, and changes when two existing errors are thrown.

| Situation | Modelled as | Code / field | How ingest treats it (no ingest code change) |
|---|---|---|---|
| A host pause ends more than `maxRetryAfterMs` from now, at step 1 of an attempt (a new request, or a retry's next attempt) | throw before the budget is touched and before any send | `HTTP_HOST_PAUSED` (`host`, `endpoint`, `pausedUntil`, `attempts`) | `classifyItemError` default → `fatal`: the step stops and the run fails with `HTTP_HOST_PAUSED: … paused until …`. Correct, because every item would fail until then. `classifyIngestStop` → null (exit 1). M1-13 may map it to an exit-75 stop with `resetsAt = pausedUntil`. |
| A caller queued in the limiter is released by such a pause | throw at the release instant; its slot stays counted; its token returns | `HTTP_HOST_PAUSED` | as above |
| A 429/503 `Retry-After` beyond `maxRetryAfterMs` | throw after that attempt; the host is paused (clamped to `maxHostPauseMs`) | `HTTP_RETRY_EXHAUSTED`, `reason: 'retry-after-exceeds-cap'`, `hostPausedUntil` set | `transport` (unchanged): counts toward the breaker; the next item meets the pause → `fatal` |
| A `Retry-After` beyond the cap on another retryable status | throw after that attempt; no pause | `HTTP_RETRY_EXHAUSTED`, `hostPausedUntil: null` | `transport` (unchanged) |
| A 429 without `Retry-After` until `maxAttempts` | throw | `HTTP_RETRY_EXHAUSTED`, `reason: 'max-attempts'` (delays ≥ the floor) | `transport`; on Open States `classifyIngestStop` → `server-rate-limited` (exit 75), unchanged |
| The caller aborts while `onConsumed` is pending | throw at the abort; the slot stays counted | `HTTP_ABORTED` (`cause` = the signal's reason) | `fatal` (unchanged) |
| `onConsumed` rejects after that abort | an error log line; nothing is thrown, because the request has already ended | `LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE` | — |
| `onConsumed` throws or rejects before any abort | throw the callback's error (unchanged) | the callback's | unchanged |
| The caller aborts during the rate-limit wait | throw; its token returns; its slot stays counted | `HTTP_ABORTED` | `fatal` (unchanged) |
| An invalid operational event (kind not kebab-case, unknown severity, empty summary, context not a plain object) | `RangeError`: a programmer error, thrown by `emit` | — | `fatal` |
| `createOperationalEventHook({ sinks: [] })` | `RangeError` at construction | — | — |
| A sink throws | propagates out of `emit`: a bug, never swallowed | — | in the Senate session's try block → that run fails; in the failure path → after the row is written |
| An invalid policy (`throttleRetryFloorMs > maxRetryAfterMs`, `maxHostPauseMs < maxRetryAfterMs`, out of timer range) | `RangeError` from `createHttpClient` (`assertValidHostPolicy`), naming every field | — | startup failure |
| The limiter finds a waiter without its reservation | `Error` (an impossible state, unchanged) | — | `fatal` |

`HttpHostPausedError.context` holds only log-safe data: the endpoint (query string per the host policy, as for every
error), the host, an ISO instant, and plain attempt records. `HttpRetryExhaustedError`'s message gains the clause
`; host paused until <ISO>` only when `hostPausedUntil` is set.

## 6. Idempotency, rate limits, and retries

- **Idempotency.** The client still issues only GETs, so every retry is safe. The ingest meter writes absolute
  counts (`jsonb ||` with the step's totals), so persisting the same counts twice is a no-op. That keeps M1-06's
  "a killed run leaves its count behind" property. Operational events have no persistent side effect in M1: a
  re-run that hits the same refusal emits it again. That is the intended reminder, one event per occurrence per run,
  and no dedup.
- **Pushback, end to end.** A 429/503 within the cap pauses the host for the delay, as today. A 429 without
  `Retry-After` now pauses it for at least `throttleRetryFloorMs`. A `Retry-After` beyond the cap pauses it for
  up to `maxHostPauseMs` and makes the host fail fast while more than `maxRetryAfterMs` remains. No request now
  sleeps longer than `maxRetryAfterMs` for pushback. Ordinary bucket spacing (for example, the 60th caller in an
  Open States queue) is not pushback and is not capped, as in M1-03.
- **One probe after every pause.** At the end of a pause, one request leaves, and the rest follow at the refill
  spacing. If the server is still not ready, the probe's 429 pauses the host again, and only that one attempt (and
  slot) was spent.
- **Budget accounting stays conservative.** A slot is taken per attempt, before the limiter, and never refunded.
  Over-count happens only for attempts that never reach the network: aborted or released while queued. In M1's
  sequential ingest that is at most one per Ctrl-C. Open States does not count a 429 against its daily bucket
  (`docs/research/open-states-indiana.md`, "Gaps and risks", item 10), so every 429 attempt is also an over-count. The floor and the
  probe reduce how many 429 attempts happen; refunding them is not proposed, because the count is meant to err
  on the safe side.
- **`utcDay` makes the day boundary exact.** The tracker and the persisted meter now agree on which side of
  midnight each attempt fell. Previously they read the clock separately.
- **Open States: ten per server minute.** At burst 1 (R1), any window shorter than a minute holds at most ten
  departures, so a single process cannot exceed Open States' fixed-minute bucket by itself. Collisions now come only
  from other processes on the same key. M1-13's 61 s wait covers those, above the shared retries, and the shared floor
  stays at 1 s so that a daily-quota stop is not stretched (§1.6 R2).
- **Two midnights in the persisted count.** See §4.7. The one-week read lookback (`API_REQUEST_LOOKBACK_MS`) is far
  longer than any step. `abandonStaleRuns` keeps `running` rows from accumulating, and their counts still count.

## 7. Configuration

No new environment variables or CLI flags. Everything is host policy, which can be overridden through
`createHttpClient({ hosts })`, or wired by injection.

| Setting | Where | Default | Meaning / validation |
|---|---|---|---|
| `retry.maxRetryAfterMs` | `RetryPolicy` (existing) | 120,000 | The longest one request sleeps for pushback; also the fail-fast threshold for host pauses |
| `retry.throttleRetryFloorMs` | `RetryPolicy` (new) | 1,000 (every host, Census included) | The least delay after a 429 without a usable `Retry-After`; 0 ≤ value ≤ `maxRetryAfterMs` |
| `retry.maxHostPauseMs` | `RetryPolicy` (new) | 3,600,000 | The longest pause a beyond-cap `Retry-After` puts on a host; `maxRetryAfterMs` ≤ value ≤ `MAX_TIMER_DELAY_MS` |
| `TOKENS_AT_PAUSE_END` | `token-bucket.ts` constant | 1 | A decision (§1, AC5), not a knob |
| `operationalEvents` | `SenateVotesContext` (optional) | a logging hook over the step logger | Pass a hook with a recording sink to collect events (CLI report, QA, tests) |
| `API_REQUEST_LOOKBACK_MS` | `ingest/common/ingest-run-requests.ts` | 7 days | How far back a run may have started and still count today |

No host overrides the new fields in M1. Open States in particular keeps the 1 s floor (§1.6 R2), and its burst
changes in the policy table itself (§3.1). An override replaces the whole `retry` object (M1-03 semantics), so a future
override spreads the base:

```ts
createHttpClient({
  logger,
  hosts: {
    'api.example.org': { retry: { ...DEFAULT_RETRY_POLICY, maxHostPauseMs: 15 * 60 * 1_000 } },
  },
});
```

## 8. Test plan

Unit tests (`*.test.ts`) have no I/O and run under `vi.useFakeTimers()` with `advanceTimersByTimeAsync` /
`runAllTimersAsync` and `vi.setSystemTime` (the default clock, the timeout timer and the tracker's clock all use the
global timer and `Date`). `fetch` is the injected `scriptedFetch` from `http/testing/fake-http.ts`. Integration tests
(`*.integration.test.ts`) need `TEST_DATABASE_URL` and fail fast without it. Vitest's unhandled-rejection failure
stays on, because the AC3 tests rely on it. No network, and no new recorded fixtures (§8.4).

### 8.1 Acceptance criteria → tests

| AC | Tests (file → cases) | Tier |
|---|---|---|
| **AC1** `Retry-After` beyond the cap pauses the host | `http/http-client.retry.test.ts`, new `describe('Retry-After beyond the cap pauses the host')`: (1) 429 `Retry-After: 3600` → `HttpRetryExhaustedError` with `reason 'retry-after-exceeds-cap'`, `hostPausedUntil` = ISO(T0 + 3,600,000) and the message clause; exactly one warn line `HTTP host paused by server pushback beyond the retry cap` with `pausedUntil`, `retryAfterMs`, `pauseMs`. (2) A second request at +5 s → `HttpHostPausedError` (`attempts: []`); one fetch in total; no sleep recorded. (3) The same on an Open States URL with a daily budget → `budgetUsage().used` is unchanged by the failed-fast request, and `onConsumed` is not called (pins "before the budget"). (4) A request at +3,480,000 is sent at exactly +3,600,000 (the probe), and one at +3,500,000 at +3,600,720. (5) `Retry-After: 7200` → paused until T0 + 3,600,000 (clamped); the warn line has both numbers. (6) An HTTP-date beyond the cap → the same. (7) 503 beyond the cap → the same. (8) 502 with `Retry-After: 600` → gives up with `hostPausedUntil: null`, and the next request is sent at once. (9) A queued caller is released: host override `perSecond(10, 1)`, R1's 429 `Retry-After: 3600` answered at +50 ms while R2 waits → R2 rejects with `HttpHostPausedError` at +50 ms; one fetch. (10) A retry meets a long pause: R1's 503 (backoff 500 ms with `random 0.5`) and R2's 429 `Retry-After: 3600` in flight together → R1's attempt 2 throws `HttpHostPausedError` with its one 503 attempt. `http/http-client.clocks.test.ts`: on `fixedNowReplayClock` and on `instantClock()`, a 429 `Retry-After: 3600` and then a second request → the second fails at once (`SLEEP_LOOP_GUARD` never trips); the existing 503 `Retry-After: 30` → 200 cases still take two fetches. `http/host-policy.test.ts`: `maxHostPauseMs` below `maxRetryAfterMs` or above `MAX_TIMER_DELAY_MS` → `RangeError` naming it. `http/http-errors.test.ts`: `HttpHostPausedError` name, code, message, frozen context; `HttpRetryExhaustedError.hostPausedUntil` defaults to null and the clause appears only when it is set. `http/rate-limiter.test.ts`: `pausedUntil()` is 0, then the pause end, unchanged by a shorter pause. | unit |
| **AC2** 429 without `Retry-After`: floor | `http/retry.test.ts`, `computeStatusBackoffDelayMs` table: (429, attempt 1, random 0) → 1,000; (429, 1, 1) → 1,000; (429, 2, 0.25) → 1,000; (429, 3, 1) → 4,000 (jitter above the floor is kept); (503, 1, 0) → 0; (500, 2, 1) → 2,000; floor 60,000 → 60,000; floor 0 → plain jitter. `http/http-client.retry.test.ts`: 429 with no `Retry-After` and `random 0` → sleeps `[1_000]`, second fetch at +1,000 (was +0); a concurrent request issued at +100 goes out at +1,000, the probe (the host pause uses the floored delay), and R1's retry at +1,720; a malformed `Retry-After` gets the floor; `Retry-After: 0` and a past HTTP-date do not (fetch at +0). `http/host-policy.test.ts`: floor above `maxRetryAfterMs`, or negative → `RangeError`. | unit |
| **AC3** `consume()` honours the signal; no refund | `http/daily-budget-tracker.test.ts`: (1) an already-aborted signal → rejects with its reason, `usage().used` unchanged, `onConsumed` never called. (2) `onConsumed` never settles, abort at +3 s → `consume` rejects at +3 s with the reason and `used` is +1. (3) As (2), then `onConsumed` rejects at +30 s → exactly one error line (`LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE`, `host`, `usage`, `err`); no unhandled rejection. (4) As (2), then it resolves → no line. (5) It rejects before any abort → `consume` rejects with that error (unchanged), `used` +1. (6) Without a signal → awaits as today. (7) 100 completed consumes on one long-lived signal, then abort it → nothing logged, nothing rejected (listeners removed). `http/http-client.budget-and-concurrency.acceptance.test.ts`, new cases: an Open States request whose `onConsumed` hangs is aborted at +3 s → `HttpAbortedError` at +3 s, zero fetches, `budgetUsage().used` incremented (no refund pinned); an Open States request aborted while queued in the limiter → `HttpAbortedError`, its slot kept, and the next request is not delayed by it. The existing cases "a slot is consumed even for an attempt that is later aborted" and "an abort landing during onConsumed" keep passing (the latter now reaches zero fetches). | unit |
| **AC4** JSDoc states budget-before-limiter | Review checklist: the six sites of §3.8 carry the text, and the stale "(abort and refund: M1-12)" comment is gone. Behaviour pins: `http-client.budget-and-concurrency` — `onConsumed` for the third Open States request at T0 runs at T0, while its fetch is at +6 s (add if absent); the AC1(3) case pins the host-pause check before the budget. | review + unit |
| **AC5** an abandoned wait returns its token; one probe after a pause | `http/token-bucket.test.ts` (pure): a full burst-10 bucket paused to +10 s → the first take waits 10 s and the next take at the same instant 10 s + 720 ms; a take long after a pause sees a full bucket; a second, longer pause cuts again at its own end; debt across a pause end (tokens −3) spaces takes from the end; with no pause the M1-03 vectors are unchanged. `http/rate-limiter.test.ts` (fake timers): (1) the card's example — 12 acquires at T0 with `perMinute(10, 1)` (Open States after R1), c3 to c12 abort at +1 s, c13 at +2 s resolves at +12 s (waited 10,000; was 70,000). (2) FIFO — abort the middle of three waiters, and the last resolves at the aborted slot, +12 s, not +18 s. (3) An abort during a pause → the next waiter is the probe at the pause end. (4) An acquire whose signal has already aborted and that must wait rejects at once and returns its token. (5) A woken waiter's old timer is cleared (`vi.getTimerCount()` drops). (6) Abort re-plans terminate on `fixedNowReplayClock` and on `instantClock()`. `http/rate-limiter.simulation.test.ts` (new, §8.2): 3,000 seeded trials, properties I1 to I6. `http/http-client.retry.test.ts`: "pauses the whole host…" now expects `[0, 10_000, 10_720]`. | unit |
| **AC6** no `bodySha256` in misses from private hosts | `http/http-client.contract-and-privacy.acceptance.test.ts`, the "Census Geocoder privacy paths" block gains: a Census URL built from `STATEHOUSE_ADDRESS` answered by a 302 with an HTML body → `not-found` miss with `meta.bodySha256 === null`; `requireHttpSuccess` → `HttpMissError` whose `JSON.stringify(context)` matches no `/[0-9a-f]{64}/`, and neither does the `logCapture` line of `logger.error({ err })`; a 404 with a body → null; a 200 `text/html` (unexpected-content) → null; a 200 `GEOCODER_STATEHOUSE_JSON` success keeps `sha256Hex(body)`; the same 302 on `www.senate.gov` keeps its digest. | unit |
| **AC7** daily budget rolls over at midnight UTC, including two midnights | `http/daily-budget-tracker.test.ts`: the §4.7 timeline with `vi.setSystemTime` — every usage's `used`, `utcDay` and `resetsAt`; exhaustion on 10-03 at 250; recovery at exactly `2026-10-04T00:00:00.000Z`; `23:59:59.999Z` still the old day; a third day resets again; the seed counts on the creation day only. `http/daily-budget.test.ts`: `describeDailyBudgetUsage` sets `utcDay` on either side of midnight. `http/http-client.budget-and-concurrency.acceptance.test.ts`: an Open States client making requests at 10-03 23:59:59, 10-04 00:00:01 and 10-05 00:00:01 → the `onConsumed` usages' `utcDay` are `[10-03, 10-04, 10-05]`, each with `used` restarting. | unit |
| **AC8** alerting hook for `menu-lost-votes` / `menu-unavailable` | `operations/operational-event.test.ts`: the validation table (each invalid field → `RangeError` naming it; several → all named); kinds `menu-lost-votes` and `watermark-hold-expired` accepted, `Menu`, `menu_lost`, `-x`, `x-` rejected; `STATEHOUSE_ADDRESS` inside a summary becomes `[redacted-address]`; `address` and `zip` context keys dropped; deep-frozen; `occurredAt` ISO. `operations/operational-event-hook.test.ts`: stamps from the injected clock; sinks called in order with the same frozen event, which is returned; empty `sinks` → `RangeError`; a throwing sink propagates and later sinks are not called. `operations/operational-event-sinks.test.ts`: logging sink → level 40 for warning, 50 for critical, `msg 'operational event'`, `operationalEvent` equal to the event, redaction still applied; the recorder returns frozen snapshots in order. Ingest `common/operational-events.test.ts` (pure): `sourceInvariantEvent` → critical for `menu-unavailable`, warning for a thrown `menu-lost-votes`, null for `tally-mismatch` and for non-`SourceDataError`s. Ingest `federal/senate/menu-refusal-event.test.ts` (pure): the `menuRefusalEvent` mapping for each refusal reason (`empty-menu`, `stale-menu`, `too-many-vanished`). Ingest Senate integration tests (extending `senate-votes-step.menu-guard.integration.test.ts` and `senate-step-policies.acceptance.integration.test.ts`, with a recording hook passed through `SenateVotesContext`): an empty menu with stored votes → exactly one `menu-lost-votes` warning (subject `menu 119-2`, `context.reason 'empty-menu'`, `context.scope`), with the existing counts and exit assertions unchanged; a redirecting menu with stored live votes → one `menu-unavailable` critical event, and the run failed as before; a clean run → no events; with no hook supplied, the step's log capture holds one `operational event` line. | unit + integration |
| **AC9** Indiana: two-midnight undercount; failing bill | Ingest `indiana/command/request-meter.test.ts`: one step from 10-03 23:59 to 10-05 00:01 driven by usages carrying `utcDay` → persisted counts `{ apiRequests, lastUtcDay, onLastUtcDay }` after each request, restarting `onLastUtcDay` at each day; `beginStep` resets; `requestsToday()` follows `utcDay`. Ingest `common/ingest-run-requests.integration.test.ts` (new, or folded into `ingest-run-store.integration.test.ts`): rows for 10-05 — (a) new keys, last day 10-05, 3 requests, started 10-03 → counted; (b) last day 10-04 → not counted; (c) legacy row started 10-05 with `apiRequests 7` → counted; (d) legacy row started 10-04 with `apiRequestsAfterStartDay 4` → counted; (e) a row started 10-05 − 8 days → not read; (f) malformed counts → 0; the total is 14. `common/ingest-run-store.integration.test.ts`: progress and finish writes keep all three meter keys. `indiana/command/run-indiana-ingest.acceptance.integration.test.ts`: the budget-seed case uses the new keys, including a step that spans two midnights. Failing bill: no new test; the M1-08 P1 suite (`bills-policies.acceptance.integration.test.ts`, `watermark-hold-cap.acceptance.test.ts`) is the pin, and the tester re-runs it. | unit + integration |
| **AC10** Senate QA record (this card) / `--refresh` (M1-13) | Ingest `qa/unresolved-expired-holds.test.ts` (pure), a table of run histories: an expiry and then a clean incremental run → still on record (the regression); then a succeeded full pass → cleared; a succeeded run with `since` ≤ the instant → cleared, and with `since` > it → not; a failed covering run → not cleared; two expiries with one covered → the other's count and instant remain; a legacy row (no instant) → cleared only by a full pass; the minimum instant across runs. `common/failure-kinds.test.ts`: `holdsExpiredOldestAt` is written exactly with `holdsExpired`. `common/watermark.test.ts`: `earliestHoldAt`. `qa/sections/pure-sections.test.ts`: `summarizeScopeRuns` fills `unresolvedExpiredHolds`. `qa/evaluate-qa-checks.test.ts`: `expired-watermark-holds` warns for a scope whose latest run is clean but whose earlier expiry is uncovered, and passes after a covering run. Integration: the hold-cap suites (`watermark-hold-cap.acceptance.test.ts`, `house-votes-step.hold-cap.acceptance.integration.test.ts`, `senate-votes-step.failures.integration.test.ts`, `bills-policies.acceptance.integration.test.ts`) also assert the stored `holdsExpiredOldestAt`. `qa/collect-qa-report.integration.test.ts` covers a three-run history end to end. `--refresh` is tested by M1-13. | unit + integration |
| **R1** (M1-13 request) Open States burst 1 | Shared `http-client.requests.test.ts`: four Open States requests at `[0, 6_000, 12_000, 18_000]`; `host-policy.test.ts`: `DEFAULT_HOST_POLICIES['v3.openstates.org'].rateLimit` is `perMinute(10, 1)`. Ingest pacing tests updated (§8.3). A new shared case: 20 sequential Open States requests never put more than 10 in any 60 s window. | unit |
| `just check` green | Not a test. The implementer runs it, and the tester re-runs it. | — |

### 8.2 The randomised limiter harness (`http/rate-limiter.simulation.test.ts`)

This commits the M1-03 reviewer's harness (recovered from the review session's transcript; it was never in the
repo) as a unit test with the generator unchanged and two new properties.

**Helper `http/testing/virtual-clock.ts`** (test-only, not exported from `index.ts`):

```ts
export interface VirtualClock {
  /** now() = virtual ms; sleep(ms, signal) resolves when run() reaches now + ms, rejects with signal.reason on abort (its timer removed). */
  readonly clock: Clock;
  /** Schedules `action` at a virtual instant. */
  readonly at: (epochMs: number, action: () => void) => void;
  /**
   * Fires timers in (time, insertion) order, setting now to each timer's time. It always flushes
   * (setImmediate) before moving to a later instant, and also between same-instant timers when
   * `flushBetweenTimers`. Ends when no timer is left after a flush; throws past 200,000 steps.
   */
  readonly run: (options: { readonly flushBetweenTimers: boolean }) => Promise<void>;
}
export function createVirtualClock(startAt: number): VirtualClock;
/** The review harness's LCG (s = s · 1664525 + 1013904223 mod 2^32): deterministic per seed. */
export function seededRandom(seed: number): () => number;
```

**Generator, per trial `t` = 0 to 2,999** (seed `t + 1`, as in the review): burst uniform in 1 to 4; rate one of
0.5, 1, 2 or 10 per second; 5 to 44 events at uniform instants over 20 s; 70 % acquires, of which 15 % abort 0 to 5 s
after arriving; 30 % pauses of 0 to 15 s from the moment they are set; `flushBetweenTimers = t % 2 === 0`. The event
list is generated first, as plain data, so the twin run of I6 can replay it minus the aborted callers.

**Properties** (each failure prints trial, policy and offending ids, as the review harness did):

| | Property | Origin |
|---|---|---|
| I1 | Termination: every non-aborted caller departs; no aborted caller does | review |
| I2 | Conformance: for every pair of departures, the count in `[t1, t2]` is ≤ burst + rate·(t2 − t1) + 1e-6 | review |
| I3 | Pause hold: no departure strictly inside `(setAt, until)` of any pause, for a caller that arrived before it departed | review |
| I4 | FIFO by arrival order; ties at the same instant are allowed | review (as amended in the session) |
| I5 | **One probe:** for every end E of a maximal pause interval (the union of overlapping pauses), and every departure t before the next pause starts, the departures in `[E, t]` number ≤ 1 + rate·(t − E) + 1e-6 | new (AC5) |
| I6 | **Abort transparency:** re-running the trial without the callers that aborted in the first run, every surviving caller departs within 1 ms of its first-run instant | new (AC5) |

The trial count stays at 3,000 (the review's figure). The implementer records the suite's runtime in the
implementation log. If it exceeds 10 s on the dev machine, raise the test's timeout rather than cut trials, and
say so in the hand-back.

### 8.3 Existing tests whose expectations change

- `http/token-bucket.test.ts` "keeps refilling through a pause, capped at burst" → rewritten as "holds at most one
  token when a pause ends".
- `http/rate-limiter.test.ts` "keeps refilling through the pause, so at most burst callers leave together when it
  ends" → "one caller leaves when a pause ends, the rest at the bucket spacing". "forgets an aborted caller, so a
  later pause re-plans only those still waiting" keeps its expectation (2,000 ms). I checked it by hand under the
  new rules.
- `http/http-client.retry.test.ts` "pauses the whole host so a concurrent caller also waits out the pushback" →
  `[0, 10_000, 10_720]`. "releases the callers held by the pushback at the host spacing" (burst 1) is unchanged.
- `http/http-client.budget-and-concurrency.acceptance.test.ts` "a 429 seen by one request pauses the shared host
  bucket…" (burst 1) is unchanged. "an abort landing during onConsumed" still passes, now with zero fetches; its
  coverage note can be updated.
- Full `RetryPolicy` literals in shared tests gain the two fields (5 places, §3.11). Tracker constructions gain
  `logger`. Whole-object assertions on `DailyBudgetUsage` gain `utcDay` (`daily-budget.test.ts`,
  `daily-budget.acceptance.test.ts`, `http-client.requests.test.ts`). Ingest's `open-states-client.test.ts` maps
  fields and is unaffected.
- R1 (Open States burst 1): shared `http-client.requests.test.ts` "spaces Open States requests at 10/min with a
  burst of 2" → "… with a burst of 1", `[0, 6_000, 12_000, 18_000]`. Ingest `open-states-client.test.ts` "starts 12
  page requests at 0, 0, 6, 12 … 60 s" → `0, 6, 12, …, 66`. Ingest `open-states-client-rate-limit.acceptance.test.ts`
  ("10 requests/minute with a burst of 2"; `timestamps[1]` 0 → 6,000; `0, 0, 6, 12, …` → `0, 6, 12, …`). The limiter
  tests that pass `perMinute(10, 2)` explicitly are unchanged.
- QA record: `qa/evaluate-qa-checks.test.ts` (the expired-holds detail and pass text), `qa/testing/qa-report-builders.ts`
  (the new fields), `qa/render-qa-report.test.ts` (the runs line), and `qa-checks.boundaries.acceptance.test.ts` where
  it builds `holdsExpired`.
- Ingest: `request-meter.test.ts`, `ingest-run-store(.acceptance).integration.test.ts`,
  `run-indiana-ingest.acceptance.integration.test.ts`, `test-support/ingest-harness.ts` and
  `test-support/fake-open-states.ts` move from `apiRequestsAfterStartDay` / `sumApiRequestsSince` to the new keys
  and reader.

### 8.4 Fixtures

None to record: nothing here needs the network. Tests use the recorded strings already in
`http/testing/research-samples.ts` (`CONGRESS_OVER_RATE_LIMIT_JSON` for 429 bodies, `GEOCODER_STATEHOUSE_JSON`,
`STATEHOUSE_ADDRESS`, `SENATE_VOTE_NOT_AVAILABLE_LOCATION`) and the existing Census privacy cases. The client never
reads a 429 body, so no Open States 429 body needs recording. The Senate integration tests reuse M1-05's recorded
menu fixtures, exactly as the menu-guard suites do today.

## 9. Alternatives considered

**AC1: what a long `Retry-After` does to later requests.**
- *Later requests wait out the whole pause (bounded by `maxHostPauseMs`).* Rejected. A CLI that waits up to an hour,
  silently, is the hang the 120 s cap was introduced to prevent, and CLAUDE.md says fail fast. Requests in the last
  `maxRetryAfterMs` of a pause do wait, so a pause that ends soon costs nothing.
- *Retry the same request after the pause.* Rejected for the same reason.
- *Give up without pausing (status quo).* This is what the AC removes: each next request burns an attempt, and a
  budget slot on Open States.
- *A third `RetryExhaustionReason` (`'host-paused'`) instead of a new class.* Rejected. "Retries exhausted" with zero
  attempts misleads, and ingest would classify it as `transport` and churn through the breaker, one instant failure
  per item. One class meaning "the host is closed" is clearer and stops the step at once.
- *Release queued callers inside the limiter (a `maxPauseWaitMs` option).* Rejected in favour of the client-side
  release signal. The limiter stays policy-agnostic (rate, burst, clock), and the release reuses the abort path,
  which already returns tokens.

**AC5: tokens and pauses.**
- *Return an abandoned token without re-planning.* Rejected. A newcomer would take the freed slot ahead of older
  waiters, which breaks FIFO (the harness's I4 fails), and the waiters already queued would keep their late slots.
- *A queue-based limiter (tokens taken at release time; one timer for the head of the queue).* Rejected. It is a
  rewrite of a design that passed 3,000 trials and a fixed replay-clock hang. The debt and re-plan path already
  exists for pauses, and this card only reuses it.
- *Keep up to `burst` leaving together after a pause (status quo).* Rejected. If the server is not ready, `burst`
  attempts and budget slots are spent. The saving is at most (burst − 1) / rate.
- *Empty the bucket at the pause end (0 tokens).* Rejected. It delays even the probe by a full refill interval and
  gains nothing over one token.

**AC2 and AC3.**
- *Apply the floor to every retryable status.* Rejected. The AC names 429. Full jitter from 0 is the right answer to
  transient 5xx and network faults, and a 503 with `Retry-After` already follows the header.
- *A 60 s floor for Open States in shared,* to wait out the fixed minute inside the shared retries. Rejected, in
  line with M1-13's A3 and R2. Every one of the four attempts would wait a minute, which stretches a genuine
  daily-quota stop to about four minutes. The fixed-minute fact is Open States', and M1-13's ingest-side 61 s wait
  applies it once.
- *A body-aware 429 hook in `shared` (minute vs day).* Not needed. M1-13 tells the two apart by timing (its A1), and a
  function-valued host policy would make policies non-data.
- *Keep Open States at burst 2 (M1-03).* Rejected (R1). It lets 11 requests into one server minute, the
  self-inflicted 429s of the backfill.
- *Pass the AbortSignal to `onConsumed`.* Rejected. It invites persistence code to cancel its own write, turning a
  harmless over-count into an under-count. The request no longer waits for the callback anyway.
- *A timeout on `onConsumed`.* Not needed for the AC. The caller's signal is the control, and adding a timeout would
  invent a policy no card asked for.
- *Refund on abort, or budget after the limiter.* See open question 1.

**AC6.**
- *Withhold the digest on successes too.* Rejected for now. The AC scopes misses. Success meta goes only to the
  caller: geo neither logs nor stores it, and every ingest host that stores digests has `captureBodyPreview: true`.
  M1-11 (privacy hardening) can revisit it.
- *A separate "withheld" flag or a new meta field.* Rejected. null already means "no digest to give", and one doc
  line says why.

**AC7 and AC9.**
- *Accept the two-midnight undercount* (the M1-06 reviewer called it acceptable). Rejected. The card lists it as a
  criterion, and the fix is two scalar keys and one reader.
- *A per-day map (`apiRequestsByUtcDay`).* Rejected. Only today's count is ever read, and a map grows with every day
  a step spans.
- *Let the meter keep re-deriving the day from its own clock* (no `utcDay`). Rejected. The tracker and the meter
  could then disagree about a request made at midnight.

**AC10 (the QA record).**
- *Count expiries since the scope's last full pass* (no new key). Rejected. Federal bills and House votes rarely or
  never run a full pass, so their records would never clear, even after M1-13's `--since <hold date>` remedy.
- *Record the expired item keys and resolve each against the stored rows.* Rejected. "Stored" does not mean "fixed"
  for an item whose update keeps failing, and each scope kind would need its own resolution query.
- *Emit a `watermark-hold-expired` event instead.* The card allows "a record (or alert)". The record is what
  `just qa` shows, it survives log rotation, and it clears itself when the item is retried. An event is left to a
  later card (§3.9).
- *Let M1-13 own the record.* M1-13's design disclaims it (its §1.2 and R3) and edits only the remedy sentence of the
  same check. Taking the data source here leaves no gap between the two cards.

**AC8.**
- *Async sinks (`emit` returns a Promise).* Rejected. An alert must not stall or fail a step through I/O.
  Persistence belongs with the run row, inside the step's own transaction boundary. M5 can add a delivery sink that
  queues and exposes an explicit `flush()`.
- *Logger only, with a conventional `alert: true` field.* Rejected. That gives no typed contract for M1-13 or M5, no
  recorder for reports and tests, and no validation of kinds.
- *Alert on every `SourceDataError`* (from `classifyItemError`). Rejected. Most are per-item data defects that
  `failedByKind` already counts, and alerting on each would be noise. The two named invariants are step-level
  refusals.
- *A no-op default hook.* Rejected. A hook nobody hears swallows alerts, so the default is the logging sink.

## 10. Open questions for Dakota

1. **Budget refund on abort (AC3; M1-06 relies on it).** Recommendation: no refund. Budget-before-limiter stays, and a
   slot taken before the rate-limit wait stays counted. That over-counts only attempts that never reached the
   network: at most one per Ctrl-C in M1's sequential ingest. Alternatives: refund attempts that never left the
   queue (exact, but every persistence must then handle decrements), or take the slot after the wait (exact, but
   exhaustion surfaces late and the documented ordering reverses).
2. **Where alerts go in M1 (AC8).** Recommendation: structured log lines only (`msg: "operational event"`, at warn or
   error), with email or webhook delivery in M5 alongside hosting. Alternative: an `ALERT_WEBHOOK_URL` sink now,
   which needs a destination you choose and a buffered sink flushed at CLI exit.

## 11. Orchestrator addendum (2026-10-07): gate 1 decisions

Dakota approved the design with both §10 recommendations: **Q1** no budget refund on abort (budget-before-limiter stays;
a slot taken before the rate-limit wait stays counted; document the over-count as at most one attempt per interrupted
run); **Q2** alerts are structured log lines only in M1 (`msg: "operational event"` at warn or error), with email or
webhook delivery in M5 alongside hosting. R1 (`OPENSTATES_BURST = 1`) stands as designed in §1.6.

M1-13 now depends on this card and starts after it merges, so the `expiredWatermarkHolds` data-source change and the
Senate session emits land first; M1-13 rebases its remedy sentence onto them (§1.3).

## 12. Orchestrator addendum (2026-11-07): the expired-hold coverage rule is replaced

Testing showed §3.12's rule — an expired hold counts as covered once a later run of the scope has `since` ≤ the held
instant — is wrong: a Senate run that receives a 304 menu stores such a `since` and fetches nothing, and the same holds
for the federal-bills and Indiana-bills paths whenever the window reaches back without the item being fetched.

**Replacement rule.** An expired hold is resolved only by a later *successful* run of the same scope that either
(a) completed a full pass covering the scope after the hold expired (`--full`, `--refresh`, or an equivalent full
rescan), or (b) retried the held item itself: the item's key (Senate vote number, bill id) appears among the items that
run fetched and stored or confirmed unchanged. A run that fetched nothing for the item (a 304 menu, an incremental
window that did not include it, a run that failed) never resolves it. Until then QA keeps the hold on record with
`holdsExpiredOldestAt` and the `expired-watermark-holds` check stays `warn`.

The run row must therefore carry enough to evaluate (b) for every expired hold: the keys the run retried (or the
held keys it resolved) in the existing jsonb payload, no DDL. The implementer chooses the representation; the tester's
failing test (`senate-expired-hold-record.acceptance.integration.test.ts`) is the acceptance test, and the pure rule's
unit tests in `qa/` must gain the three cases above (304 run, non-covering window, failed run) for each of the three
paths. The default logging hook also puts `scope` at the top level of the `operational event` line (§4.8), in
addition to `context.scope`.
