# M1-13 design — Ingest operations follow-ups from the backfill (v0.1 — 2026-10-03)

Status: **proposal, awaiting Gate 1.** Inputs: the card (five acceptance criteria), `docs/research/backfill-2026-10.md`
(§2.1, §6.3, §7.2), `docs/design/M1-08-backfill-qa.md` with both addenda (P1 hold cap, P5 menu-guard fallback, S1
`source_modified_at`, the `--since` correction), `docs/design/M1-06-open-states.md` §4.6 and §6.3 (daily budget, clean
stop, exit 75), `docs/design/M1-03-http-client.md` and `packages/shared/src/http` (read only), the M1-08 review rounds
on its card, and `main` at `0097473`: `indiana/client/*`, `indiana/command/*`, `commands/{indiana,federal}.ts`,
`federal/congress-gov/*`, `federal/steps/{bills-step,hydrate-bill,step-runner,hydration-queue}.ts`,
`federal/senate/{senate-votes-session,senate-votes-step,senate-votes-federal-step,plan-vote-fetches,menu-loss-guard}.ts`,
`federal/federal-options.ts`, `qa/evaluate-qa-checks.ts`, `qa/parse-ingest-scope.ts`, `common/watermark.ts`,
`common/errors.ts`, the justfile, `.gitignore`, `docker-compose.yml`. No network call was made for this design.

## 1. Context and scope

### 1.1 What this card delivers

Five units, each its own commit series on `card/M1-13-ingest-ops-followups`. Acceptance criteria are numbered
**AC1–AC4** for the card's first four bullets and **AC5a–AC5d** for the four items of its fifth bullet, in card order.

| Unit | Delivers | AC |
|---|---|---|
| U1 Open States minute window | A request whose shared retries end on 429 waits 61 s (a later server minute, whatever the clock skew) and is sent once more. Only a 429 that survives that wait is the daily-quota stop (exit 75), with a message that says so | AC1 |
| U2 Congress.gov pacing | `ingest federal --rate <requests/hour>` sets the api.congress.gov pacing for the run; the key's `x-ratelimit-limit` is read from the run's first ordinary response (fail fast when `--rate` exceeds it; an info hint when the key allows more than the default). Bounded concurrency (4 bills at a time) in the bills step's refresh and hydration phases makes the run rate-bound, so `--hydrate all --rate 15000` takes ≈ 52 min instead of 2 h 41 min | AC2 |
| U3 Senate `--refresh` | `ingest federal --refresh`: a full pass of every Senate session of the congress, closed sessions included, through the `refresh` option the Senate stack already has | AC3 |
| U4 `just dump-production` | `pg_dump -Fc` of `justus_production` through the Postgres container into `.claude/dumps/<db>-<UTC stamp>.dump`, a table-of-contents check, file mode 0600, and the reminder to copy it off the laptop | AC4 |
| U5 QA and hygiene | expired-hold remedy per scope kind (Senate: `--refresh`, or a recent `--since` for a vote never stored); failing rates rounded up; the `plan-vote-fetches.ts` JSDoc; the START+20d test retitled and a seam test for `If-Modified-Since` under `--since` | AC5a–AC5d |

Order of work: U5 (small, independent), U3, U1, U2, U4. U2 is the largest; §10 question 1 lets Dakota cut its
concurrency half at Gate 1.

### 1.2 Non-goals

- **No change in `packages/shared`.** Everything here uses the client as it is (`hosts` overrides, the exported
  `DEFAULT_HOST_POLICIES`, `perHour`, `Clock`, the HTTP error classes). Two shared changes are worth having and are
  filed as requests to M1-12 (§2.3); M1-13 is correct without them.
- No schema change (§1.3), no new dependency, no new exit code.
- No QA record of expired holds across runs and no alerting hook (both M1-12). No Indiana run-level lock (M1-09):
  concurrent Indiana runs stay unsupported, and the stop message names that case (§4.2).
- No automatic adoption of `x-ratelimit-limit` as the pacing and no environment variable for the rate (§9 A5, A7).
  The default pacing stays 5,000/h.
- No concurrency outside the bills step's phases C (refresh) and D (hydrate). Discovery's `/cosponsors` loop (F-3:
  46 min, latency-bound on uncached member lists) and the House votes step stay sequential; both are candidates for a
  later card if M5's measured schedule needs them.
- `--rate` covers api.congress.gov only. GovInfo shares the api.data.gov key, but ingest sends it no request yet.
- No restore recipe and no automatic off-laptop copy: the recipe prints the restore command and the reminder.
- `docs/research/backfill-2026-10.md` and M1-08's runbook (§4.6) are not edited here. After this card, exit 75 within a
  minute of another Indiana command no longer happens, so the research's interim advice ("run it again after a
  minute") becomes unnecessary; the stop message carries the advice that remains true.
- Research §7.2 item 2 is already done on `main`: `.gitignore` lists `.claude/dumps/`.

### 1.3 Schema changes

None. Every new fact is either transient (a minute-window wait, a pacing verdict: logged), an option (`--rate`,
`--refresh`), or already stored (a forced full pass is an `ingest_runs` row with `since` null, which is what
`lastSuccessfulFullPass` reads). `ingest_runs.counts` gains no key.

### 1.4 Telling Open States' per-minute 429 from its daily cap: the evidence and the rule

The card asks for a rule that tells a 429 with a per-minute signature from the daily cap, although Open States sends no
`Retry-After`. What the repository knows:

| # | Fact | Source | Status |
|---|---|---|---|
| E1 | Open States counts per key in **fixed minutes of its own clock** (bucket keyed on the current minute) and per **UTC date** for the day; tiers `default` 10/min and 250/day | research `open-states-indiana.md` §1 (`api/auth.py`, `api/rate_limiter.py`) | from source |
| E2 | A 429 carries no `Retry-After` | research §Gotchas 10; M1-06 §6.3 | from source and docs |
| E3 | Since 2025-09-10 a refused request does not count against the day | research §1 (commit history) | from source |
| E4 | The 429 body reads `exceeded limit of 10/min: 11` or `exceeded limit of 250/day: 251` | research §1 | from source, **never observed by us** |
| E5 | Production I-4 re-run: four attempts at the first `/people` page, all 429, with 375 ms, 2 ms and 1.9 s of backoff, then exit 75; I-5, started 65 s after I-1's first request, ran clean | backfill §6.3 | observed |
| E6 | Single processes also met the minute limit: dev I-3 (one 429, retried), dev I-5 re-run (two, retried) | backfill §2.1, §6.1 | observed |
| E7 | Our request meter is per **database**, the quota per **key**: on 2026-10-02 dev (67) and production (144) spent 211 of 250 together, while each database's meter saw only its own share | backfill §2.1 | observed |
| E8 | No recorded fixture contains a 429. The shared client keeps no body for a retryable status (`HttpAttemptOutcome` is `{ status, retryAfterMs }`), and the backfill recorded nothing | `rg '"status": 429' packages`; `http-client.ts` `decideAfterAttempt` | checked |

So the body text (E4) is unverified and unreachable without a shared change, and our own meter (E7) cannot be trusted
to say "the day is not spent". Timing can: by E1, a server minute that refused us is over 60 s later, whatever the
offset between our clock and theirs.

**The rule (U1).** When a request to v3.openstates.org ends in `HttpRetryExhaustedError` whose last attempt was a 429
(`reason: 'max-attempts'`), the Open States client sleeps `OPENSTATES_MINUTE_WINDOW_WAIT_MS` = **61 s** and sends the
request once more, through the same shared client and its normal retries.

- The retried request then arrives at least 60 s after the refused one, so it falls in a later server minute (the
  extra second covers the refused response's transit). The Indiana ingest is sequential, so it is this process's first
  request of that minute.
- If it succeeds, the 429 was the minute limit: the run continues, having lost ≤ 70 s.
- If its retries end on 429 again, the minute limit cannot be the cause for a single process: the client throws
  `OpenStatesRateLimitPersistedError`, and `classifyIngestStop` makes it the **`server-daily-quota`** stop (exit 75,
  "resets at 00:00 UTC"). The one exception, two Indiana processes on one key keeping each fresh minute full, is
  unsupported (M1-09) and is named in the message.
- Every other error, before or after the wait, propagates unchanged; our own `HttpDailyBudgetExhaustedError` stays the
  `client-daily-budget` stop.

This is M1-06 §6.3's own reasoning ("a fixed-minute server bucket clears within 60 s, so a *persisting* 429 means the
day is spent"), with "persisting" now measured across a minute instead of across four attempts that end within
≈ 7 s. Fixtures: the tests synthesize status-only 429 responses (no body; the rule never reads one), as the federal
harness already does with `faults`. Recording one real per-minute 429 is optional (§8.2).

## 2. Module layout

The client → mapper → loader → command layering holds: U1 lives in the Open States client and the stop classifier,
U2 in the Congress.gov client, the command and the bills step's loop, U3 is option plumbing to the Senate session
runner that already supports a forced full pass, U5 in pure QA code.

```
packages/ingest/src
  indiana/
    constants.ts                          + OPENSTATES_MINUTE_WINDOW_WAIT_MS (U1)
    errors.ts                             + OPENSTATES_RATE_LIMIT_PERSISTED, OpenStatesRateLimitPersistedError (U1)
    client/minute-window-wait.ts          NEW: rateLimitedEndpoint, sendWithMinuteWindowWait (U1)
    client/open-states-client.ts          options + clock, logger; both getJson calls go through the wait (U1)
    command/daily-budget.ts               IngestStop 'server-daily-quota' replaces 'server-rate-limited';
                                          classifyIngestStop reads the new error, the raw-429 branch goes (U1)
    command/indiana-report.ts             the STOPPED line for 'server-daily-quota' (U1)
  commands/
    indiana.ts                            passes systemClock and the logger to the Open States client (U1)
    federal.ts                            --rate, --refresh; hosts override; pacing and concurrency wiring (U2, U3)
  common/
    errors.ts                             + INGEST_RATE_ABOVE_KEY_LIMIT, RateAboveKeyLimitError (U2)
  federal/
    federal-options.ts                    + congressGovRequestsPerHour (--rate), refreshSenateSessions (--refresh) (U2, U3)
    congress-gov/congress-gov-pacing.ts   NEW: CongressGovPacing, congressGovPacing, congressGovHostOverrides,
                                          judgeCongressGovPacing (U2)
    congress-gov/congress-gov-client.ts   options + pacing, logger; judges the first x-ratelimit-limit (U2)
    create-federal-dependencies.ts        passes pacing, logger and hydrationConcurrency (U2)
    steps/for-each-concurrently.ts        NEW: bounded worker pool (U2)
    steps/step-runner.ts                  FederalDependencies.hydrationConcurrency? (U2)
    steps/bills-step.ts                   BILL_HYDRATION_CONCURRENCY; phases C and D through the pool (U2)
    senate/senate-votes-step.ts           SenateCongressOptions.refresh → every session (U3)
    senate/senate-votes-federal-step.ts   forwards options.refreshSenateSessions (U3)
    senate/plan-vote-fetches.ts           JSDoc names findMenuLoss and the P5 fallback (AC5b)
    senate/senate-step-policies.acceptance.integration.test.ts
                                          START+20d test retitled and moved; seam test for If-Modified-Since (AC5c)
  qa/
    expired-hold-remedy.ts                NEW: describeExpiredHoldRemedy (AC5a)
    format-ratio-as-percent.ts            NEW: formatRatioAsPercent, PERCENT_ROUNDINGS (AC5d)
    evaluate-qa-checks.ts                 remedy per scope; a failing rate printed rounded up (AC5a, AC5d)
justfile                                  + production_database, dumps_directory, dump-production (U4; text in §3.7)
tools/dump-production-recipe.integration.test.ts   NEW (U4)
```

`packages/ingest/src/index.ts` is unchanged: nothing here is needed by M2–M5 beyond the commands, which keep their
signatures (`runFederalCommand` accepts the two new option keys from commander's bag).

### 2.1 Placement notes

- `minute-window-wait.ts` sits beside the Open States client, not in `common/`: the fixed-minute semantics are Open
  States facts (E1), and no other source has them. The Congress.gov key's limit is a rolling hour (research
  `congress-gov-api.md` line 386), for which a minute wait would be wrong.
- `for-each-concurrently.ts` is federal-only today (`federal/steps/`), per M1-08's placement rule. It moves to
  `common/` the day a second family uses it.
- `congress-gov-pacing.ts` holds the pure parts of U2 (verdict, host override) so the client keeps only the side
  effect (log or throw).

### 2.2 The justfile

Two top-level variables and one recipe (§3.7). The variables exist so the recipe's integration test can point it at a
throwaway database and a temporary directory with `just --set …`, the pattern `tools/justfile-arguments` already uses
for `node_ts`; nobody needs to override them in operation. No existing recipe changes.

### 2.3 Requests to M1-12 (designed concurrently; M1-13 depends on none of them)

**R1 — Open States burst 1 (recommended).** In `packages/shared/src/http/host-policy.ts`, `OPENSTATES_BURST = 2` → `1`.
Open States counts in fixed minutes (E1). A full bucket of 2 at 10/min lets one process send **11** requests inside one
server minute (at 0, 0, 6, 12, …, 54 s; M1-06's pacing acceptance test pins exactly these instants), and the 11th is
refused: the per-minute 429s that dev I-3 and the dev I-5 re-run retried (E6). With burst 1 the instants are 0, 6, …,
54 s: ten per minute. Cost: the first two requests of a run leave 6 s apart instead of together. Tests to update:
shared's pacing tests for v3.openstates.org and ingest's `open-states-client-rate-limit.acceptance.test.ts`
(`0, 0, 6, 12, …` → `0, 6, 12, …`). It also settles M1-12's own question for this host ("should a host pause empty the
bucket or let up to `burst` callers leave together"): with burst 1 only one leaves. Without R1, M1-13 stays correct; a
self-inflicted 429 costs at most one minute-window wait.

**R2 — keep Open States' 429 retries short in shared.** If M1-12's "a 429 without `Retry-After` never retries below a
floor" becomes a per-host setting, v3.openstates.org's floor should stay at a few seconds (the proposed 1 s default is
fine). M1-13 waits for the minute above the shared retries; a 60 s floor in shared would duplicate that wait and stretch
a daily-quota stop to four minutes.

**R3 — ownership and one shared function.** M1-12's card also lists "expose a Senate `--refresh` on `ingest federal`";
M1-13 delivers it (U3), so that M1-12 item shrinks to the QA record of expired holds. Both cards edit
`qa/evaluate-qa-checks.ts` → `expiredWatermarkHolds`: M1-13 changes only its remedy sentence, through the new
`qa/expired-hold-remedy.ts` (§3.6), so whichever card merges second rebases one function and keeps the other's data
source.

Not requested: exposing the 429 body in `HttpAttemptOutcome` (§9 A1). The timing rule does not need it.

## 3. Public interfaces

Signatures are the contract; bodies are the implementer's. Every exported function has an explicit return type and
JSDoc; no `enum`, no parameter properties; `.js` relative imports; `readonly` throughout.

### 3.1 Open States: the minute window and the daily stop (U1)

```ts
// indiana/constants.ts (addition)
/**
 * Open States counts requests per key in fixed minutes of its own clock (research §1). When a request's
 * retries end on 429, the client waits this long and sends it once more: a full minute after the refused
 * attempt, plus a second for its transit, lands in a later server minute whatever the clock skew.
 */
export const OPENSTATES_MINUTE_WINDOW_WAIT_MS = 61_000;
```

```ts
// indiana/errors.ts (additions)
export const OPENSTATES_ERROR_CODES = {
  // …the existing codes
  /** Open States still answered 429 after a minute-window wait: the daily quota is presumed spent. */
  RATE_LIMIT_PERSISTED: 'OPENSTATES_RATE_LIMIT_PERSISTED',
} as const;

/**
 * Thrown by the Open States client when a request's retries end on 429 a second time, after a
 * minute-window wait. The refused request was this process's first of a fresh server minute, so the
 * per-minute limit is not the cause: the daily quota (250 per key per UTC day) is spent, or another
 * process is using the key. `classifyIngestStop` turns it into the 'server-daily-quota' stop (exit 75).
 * Message: `${endpoint} still answered 429 after a ${seconds} s wait for a new minute window: the Open
 * States daily quota is probably spent, or another process is using the key`.
 */
export class OpenStatesRateLimitPersistedError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.RATE_LIMIT_PERSISTED
> {
  /** 'GET https://v3.openstates.org/people?…' (the key travels in a header, never in the endpoint). */
  readonly endpoint: string;
  /** The minute-window wait that preceded the second refusal. */
  readonly waitedMs: number;

  constructor(input: {
    readonly endpoint: string;
    readonly waitedMs: number;
    /** The second exhaustion, with its attempt history. */
    readonly cause: HttpRetryExhaustedError;
  });
}
```

```ts
// indiana/client/minute-window-wait.ts (NEW)
import type { Clock, Logger } from '@just-us/shared';

/** The warn line of a minute-window wait. Fields: endpoint, waitMs, attempts. */
export const MINUTE_WINDOW_WAIT_LOG_MESSAGE =
  'Open States per-minute limit reached; waiting for a new minute window';

/** What the wait needs; injected so tests drive it with fake timers or an instant clock. */
export interface MinuteWindowWaitDependencies {
  readonly clock: Pick<Clock, 'sleep'>;
  readonly logger: Logger;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Pure. The endpoint of an HttpRetryExhaustedError that ran out of attempts on 429 (reason
 * 'max-attempts', last attempt outcome { kind: 'status', status: 429 }), else null. A 429 whose
 * Retry-After exceeded the shared cap ('retry-after-exceeds-cap') is not a minute window: null.
 */
export function rateLimitedEndpoint(error: unknown): string | null;

/**
 * Calls `send`. When it throws a 429 exhaustion (rateLimitedEndpoint ≠ null): logs
 * MINUTE_WINDOW_WAIT_LOG_MESSAGE, sleeps OPENSTATES_MINUTE_WINDOW_WAIT_MS on `clock`, calls `send` once
 * more. A second 429 exhaustion throws OpenStatesRateLimitPersistedError (cause: that exhaustion). Any
 * other error, before or after the wait, propagates unchanged. An abort while waiting throws
 * HttpAbortedError (the endpoint; the abort reason as cause).
 */
export function sendWithMinuteWindowWait<T>(
  send: () => Promise<T>,
  dependencies: MinuteWindowWaitDependencies,
): Promise<T>;
```

```ts
// indiana/client/open-states-client.ts (the options gain two optional fields; OpenStatesClient is unchanged)
export interface OpenStatesClientOptions {
  /** The process's single HttpClient (one rate-limit bucket per host). */
  readonly http: HttpClient;
  readonly apiKey: Secret<'OPENSTATES_API_KEY'> | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Sleeps through a minute-window wait. Default systemClock (vi fake timers control it). */
  readonly clock?: Pick<Clock, 'sleep'> | undefined;
  /** Receives the minute-window warn line. Default createLogger({ level: 'silent' }). */
  readonly logger?: Logger | undefined;
}
```

Each page request in `listPages` and the request in `getJurisdiction` runs as
`sendWithMinuteWindowWait(() => http.getJson(…), { clock, logger, signal })`. The JSDoc of `getJurisdiction`,
`listPeople` and `listBills` gains: "throws OpenStatesRateLimitPersistedError when a 429 outlasts a minute-window wait".
`commands/indiana.ts` passes `clock: systemClock` and the command's logger.

```ts
// indiana/command/daily-budget.ts (changed)
/** Why the run stopped early and cleanly. */
export type IngestStop =
  /** Our counter is spent; no request was sent. */
  | { readonly kind: 'client-daily-budget'; readonly resetsAt: string }
  /** Open States refused a request again after a minute-window wait (OpenStatesRateLimitPersistedError). */
  | { readonly kind: 'server-daily-quota'; readonly endpoint: string };

/**
 * A stop for our exhausted daily counter (HttpDailyBudgetExhaustedError) or for Open States' persisting
 * 429 (OpenStatesRateLimitPersistedError); null for every other error, which is then a failure. A raw
 * HttpRetryExhaustedError on 429 is no longer a stop: the client converts every such exhaustion, so one
 * reaching here bypassed the client and fails loudly (exit 1).
 */
export function classifyIngestStop(error: unknown): IngestStop | null;

/**
 * 'client-daily-budget; resets at 2026-09-28T00:00:00.000Z' or
 * 'server-daily-quota on GET https://v3.openstates.org/bills?…; resets at 2026-09-28T00:00:00.000Z'.
 */
export function describeIngestStop(stop: IngestStop, resetsAt: string): string;
```

The report's STOPPED line for the new kind (`indiana-report.ts`):
`  STOPPED   Open States still answered 429 on <endpoint> after a minute's wait: the daily quota is probably spent
(or another process uses the key); run again after <budget.resetsAt> (exit 75)`. The `client-daily-budget` line is
unchanged.

### 3.2 `ingest federal` options (U2, U3)

```ts
// federal/federal-options.ts (two optional fields; existing literals keep compiling and meaning)
export interface FederalIngestOptions {
  readonly congress: number;
  readonly explicitSince: Date | undefined;
  readonly only: FederalStep | undefined;
  readonly hydrationBudget: number;
  readonly dryRun: boolean;
  readonly maxVanishedVotes?: number | undefined;
  readonly allowStaleMenu?: boolean | undefined;
  /** `--rate <n>`: api.congress.gov requests per hour for this process. Absent: CONGRESS_GOV_REQUESTS_PER_HOUR (5,000). */
  readonly congressGovRequestsPerHour?: number | undefined;
  /** `--refresh`: a full pass of every Senate session of the congress, closed sessions included. */
  readonly refreshSenateSessions?: boolean | undefined;
}
```

commander's bag gains `rate: z.string().optional()` and `refresh: z.boolean().optional()`. Validation, with every
other flag and before any I/O (exit 2, all problems listed at once):

| Flag | Rule | Problem text |
|---|---|---|
| `--rate <n>` | a positive safe integer (digits only) | `must be a positive integer (requests per hour), got "<value>"` |
| `--refresh` | needs the votes step (`--only` absent or `votes`), like `--max-vanished` and `--allow-stale-menu` | `needs the votes step, but --only is <step>` |

`--rate` combines with every step (members, House votes and bills all call Congress.gov). `--refresh` combines with
`--since`: the Senate sessions ignore the window (a forced full pass has none) while House votes and bills use it; with
`--dry-run` (the pass is fetched and compared, nothing is written); and with `--max-vanished` / `--allow-stale-menu`,
which govern what the forced pass may mark. Both keys are omitted from the parsed options when the flags are absent.

Help text: `--rate <n>` — "api.congress.gov requests per hour for this run (default 5000; at most the key's
x-ratelimit-limit; leave headroom for other processes on the same key)". `--refresh` — "full pass of every Senate
session of the congress, closed sessions included (votes the menu no longer lists are marked removed, within
--max-vanished)".

### 3.3 Congress.gov pacing (U2)

```ts
// federal/congress-gov/congress-gov-pacing.ts (NEW; pure)
import type { HostPolicy } from '@just-us/shared';

/** Where a run's api.congress.gov pacing came from. */
export const CONGRESS_GOV_PACING_SOURCES = ['default', 'flag'] as const;
/** One of {@link CONGRESS_GOV_PACING_SOURCES}. */
export type CongressGovPacingSource = (typeof CONGRESS_GOV_PACING_SOURCES)[number];

/** How this process paces api.congress.gov: what its HttpClient was built with. */
export interface CongressGovPacing {
  readonly requestsPerHour: number;
  readonly source: CongressGovPacingSource;
}

/** `--rate` (source 'flag') or CONGRESS_GOV_REQUESTS_PER_HOUR (source 'default'). @throws RangeError for a non-positive or unsafe integer. */
export function congressGovPacing(requestsPerHour: number | undefined): CongressGovPacing;

/**
 * HttpClient `hosts` overrides: for source 'flag', api.congress.gov at perHour(requestsPerHour, burst) with
 * the burst of DEFAULT_HOST_POLICIES[api.congress.gov] (10); `{}` for the default, so M1-03's policy applies
 * untouched. Every other host keeps its policy.
 */
export function congressGovHostOverrides(
  pacing: CongressGovPacing,
): Readonly<Record<string, Partial<HostPolicy>>>;

/** What the run's first x-ratelimit-limit says about the pacing. */
export type CongressGovPacingVerdict =
  | { readonly kind: 'within-key-limit' }
  /** Default pacing below the key's limit: an info line names --rate. Never for source 'flag'. */
  | { readonly kind: 'key-allows-more'; readonly keyLimitPerHour: number }
  /** Pacing above the key's limit: RateAboveKeyLimitError for 'flag', a warning for 'default'. */
  | { readonly kind: 'above-key-limit'; readonly keyLimitPerHour: number }
  /** No parsable header (fixtures recorded without it, a proxy that strips it). */
  | { readonly kind: 'key-limit-unknown' };

/** limit null → key-limit-unknown; requestsPerHour > limit → above-key-limit; default and limit > requestsPerHour → key-allows-more; else within-key-limit. */
export function judgeCongressGovPacing(
  pacing: CongressGovPacing,
  keyLimitPerHour: number | null,
): CongressGovPacingVerdict;
```

```ts
// federal/congress-gov/congress-gov-client.ts (the options gain two optional fields; CongressGovClient is unchanged)
export interface CongressGovClientOptions {
  readonly http: HttpClient;
  readonly apiKey: Secret<'CONGRESS_API_KEY'>;
  readonly pageSize?: number | undefined;
  /** The pacing the HttpClient was built with. Default congressGovPacing(undefined). */
  readonly pacing?: CongressGovPacing | undefined;
  /** Receives the pacing hint or warning. Default createLogger({ level: 'silent' }). */
  readonly logger?: Logger | undefined;
}
```

Behaviour added to the client (its only state grows from "last quota headers" to "last quota headers and the pacing
verdict"): `remember(meta)` already parses `x-ratelimit-limit` from every successful response. On the first response
whose limit parses, the client calls `judgeCongressGovPacing` once and acts: `key-allows-more` → info
`Congress.gov key allows more requests per hour than this run paces` (`keyLimitPerHour`, `requestsPerHour`, and the
advice to pass `--rate` with headroom); `above-key-limit` with source `default` → warn
`x-ratelimit-limit is below the default pacing; long runs will be refused` (advice `--rate <limit>`); `above-key-limit`
with source `flag` → throws `RateAboveKeyLimitError` for that call and, before sending anything, for every later call.
`key-limit-unknown` does nothing and leaves the verdict pending for the next response.

```ts
// common/errors.ts (additions)
export const INGEST_ERROR_CODES = {
  // …the existing codes
  /** --rate paces api.congress.gov above the key's own x-ratelimit-limit. */
  INGEST_RATE_ABOVE_KEY_LIMIT: 'INGEST_RATE_ABOVE_KEY_LIMIT',
} as const;

/**
 * `--rate` asks for more api.congress.gov requests per hour than the key allows; every request past the
 * key's limit would be refused (429 OVER_RATE_LIMIT, rolling hour). Fatal for the step
 * (classifyItemError's default branch). Message: `--rate ${requestsPerHour} exceeds this key's
 * x-ratelimit-limit of ${keyLimitPerHour} requests per hour; rerun with --rate ${keyLimitPerHour} or less,
 * leaving headroom for any other process using the key`.
 */
export class RateAboveKeyLimitError extends JustUsError<
  typeof INGEST_ERROR_CODES.INGEST_RATE_ABOVE_KEY_LIMIT
> {
  readonly requestsPerHour: number;
  readonly keyLimitPerHour: number;

  constructor(input: { readonly requestsPerHour: number; readonly keyLimitPerHour: number });
}
```

### 3.4 Bounded hydration concurrency (U2)

```ts
// federal/steps/for-each-concurrently.ts (NEW)
/**
 * Calls `work` for each item with at most `concurrency` calls pending, starting them in input order.
 * `work` reports item failures as values (processItem's results), so a rejection means the step must end
 * (a fatal error, the transport breaker): no further item starts, the pending calls settle, and the first
 * rejection is rethrown. concurrency 1 is exactly the sequential loop it replaces; [] resolves at once.
 * @throws RangeError when concurrency is not a positive safe integer.
 */
export function forEachConcurrently<TItem>(
  items: readonly TItem[],
  concurrency: number,
  work: (item: TItem) => Promise<void>,
): Promise<void>;
```

```ts
// federal/steps/step-runner.ts (FederalDependencies gains one optional field; literal doubles keep compiling)
export interface FederalDependencies {
  readonly congressGov: CongressGovClient;
  readonly houseClerk: HouseClerkClient;
  readonly reader: FederalReader;
  readonly writer: FederalWriter;
  readonly runs: IngestRunStore;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Bills hydrated at once in the bills step's refresh and hydration phases. Default 1 (sequential). */
  readonly hydrationConcurrency?: number | undefined;
}

// federal/steps/bills-step.ts (addition)
/**
 * Production hydration concurrency. Four workers keep about four requests in flight, which keeps a
 * full hydration rate-bound (not latency-bound) up to ≈ 0.9 s per request at --rate 15000 (§4.4).
 */
export const BILL_HYDRATION_CONCURRENCY = 4;

// federal/create-federal-dependencies.ts (FederalDependencyInputs gains two optional fields)
export interface FederalDependencyInputs {
  // …db, http, apiKey, clock, logger, dryRun, pageSize
  /** Default congressGovPacing(undefined); passed to the Congress.gov client. */
  readonly pacing?: CongressGovPacing | undefined;
  /** Default 1; commands/federal.ts passes BILL_HYDRATION_CONCURRENCY. */
  readonly hydrationConcurrency?: number | undefined;
}
```

Tests that build dependencies through the factory or the federal harness stay sequential unless they ask for more;
the production command always runs with `BILL_HYDRATION_CONCURRENCY`, and §8 runs the hydration, breaker and re-run
tests at that value too.

### 3.5 Senate `--refresh` (U3)

```ts
// federal/senate/senate-votes-step.ts
export interface SenateCongressOptions {
  readonly congress: number;
  readonly since?: Date | undefined;
  readonly maxVanishedVotesPerFullPass?: number | undefined;
  readonly allowStaleMenu?: boolean | undefined;
  /** `--refresh`: every session runs as a full pass (runSenateVotesSession's existing `refresh`). */
  readonly refresh?: boolean | undefined;
}
```

`runSenateVotesForCongress` passes `refresh` to each `runSenateVotesSession` call; `senateVotesStep` (the seam
adapter) passes `refresh: options.refreshSenateSessions`. `SenateVotesSessionOptions.refresh`, `shouldRunFullPass` and
`menuIfModifiedSince` already implement the rest (a forced pass is a full pass: menu unconditional, every listed vote
re-fetched and hash-compared, vanished votes marked within the guard, row written with `since` null).

### 3.6 QA (AC5a, AC5d)

```ts
// qa/expired-hold-remedy.ts (NEW; pure)
import type { IngestScopeRef } from './parse-ingest-scope.js';

/**
 * What to run after fixing the cause of an expired watermark hold (M1-08 P1), by scope kind; `generatedAt`
 * dates the Senate's cheap alternative (the UTC calendar day before the report):
 *  - senate-votes c:  'after the fix: just ingest federal --congress c --only votes --refresh (a full pass
 *                     of every Senate session); for a vote that was never stored, --since <yesterday> also
 *                     works (an older date re-fetches House roll calls too)'
 *  - federal-bills c: 'after the fix: just ingest federal --congress c --only bills --since <the hold date
 *                     in the run's "watermark hold expired" log line>'
 *  - house-votes:     'the next run retries it (House lists are walked whole)'
 *  - indiana-bills s: 'after the fix: just ingest indiana --session s --full'
 *  - any other kind:  'after the fix, rerun the scope with --since the hold date' (today's sentence)
 */
export function describeExpiredHoldRemedy(scope: IngestScopeRef, generatedAt: Date): string;
```

`expiredWatermarkHolds` lists `${scope}: ${n} — ${describeExpiredHoldRemedy(parseIngestScope(scope), generatedAt)}`
per scope instead of one generic sentence at the end; `generatedAt` is the report's.

```ts
// qa/format-ratio-as-percent.ts (NEW; pure; the observed rates move here, the bar keeps evaluate-qa-checks.ts's percent())
/** How a displayed percentage is rounded. */
export const PERCENT_ROUNDINGS = ['nearest', 'up'] as const;
/** One of {@link PERCENT_ROUNDINGS}. */
export type PercentRounding = (typeof PERCENT_ROUNDINGS)[number];

/**
 * numerator / denominator as a percentage with three decimals, computed in integer thousandths of a
 * percent (numerator × 100,000 / denominator) so no binary fraction leaks in. 'up' takes the ceiling, so a
 * rate above its bar always prints above it (5,004 of 1,000,000 → '0.501%', never '0.500%'); 'nearest'
 * rounds half up (50 of 10,000 → '0.500%'). A zero denominator prints '0.000%'.
 * @throws RangeError for a negative or non-integer count.
 */
export function formatRatioAsPercent(
  numerator: number,
  denominator: number,
  rounding: PercentRounding,
): string;
```

In `evaluate-qa-checks.ts`, `rateCheck` decides the status first (the comparison `ratio <= maximum` is unchanged) and
formats the observed counts with `'up'` when it fails, `'nearest'` when it passes; the bar, a ratio constant, keeps the
private `percent()` rendering (`≤ 0.500%`). A passing rate cannot print above the bar: the bar has three decimals, so
rounding a value at or below it never exceeds it.

### 3.7 The `dump-production` recipe (U4), proposed text for the justfile

Placed after `db-seed`. Verified on this machine: `just` 1.58.0 supports `quote()`, `--set` overrides the variables in a
shebang recipe, `date -u +%Y-%m-%dT%H%M%SZ` works on macOS, there is **no local `pg_dump`** (`command -v pg_dump`
fails), the container's is 17.11 (the server's own), its custom-format output through `docker exec` is binary-clean
(starts `PGDMP`), `pg_restore --list` reads it from stdin, and both a missing database and a garbled file exit 1.

```just
# Production stand-in (M1-08 gate 1, option a) and where its dumps go; `--set` overrides them for the recipe test
production_database := "justus_production"
dumps_directory := ".claude/dumps"

# Dump justus_production (pg_dump -Fc, via the container) into .claude/dumps/, then copy it off this laptop
dump-production:
    #!/usr/bin/env bash
    set -euo pipefail
    umask 077
    database={{quote(production_database)}}
    directory={{quote(dumps_directory)}}
    target="$directory/$database-$(date -u +%Y-%m-%dT%H%M%SZ).dump"
    partial="$target.partial"
    if [[ -e "$target" ]]; then echo "$target already exists; not overwriting it" >&2; exit 1; fi
    mkdir -p "$directory"
    trap 'rm -f "$partial"' EXIT
    # The container's pg_dump is the server's own version (Postgres 17); the host needs none.
    docker exec just_us_postgres pg_dump --username=justus --format=custom --dbname="$database" > "$partial"
    # Read the archive's table of contents back: an empty or garbled file fails here, not at restore time.
    docker exec -i just_us_postgres pg_restore --list < "$partial" > /dev/null
    mv "$partial" "$target"
    trap - EXIT
    echo "Wrote $target ($(du -h "$target" | cut -f1))"
    echo "Restore: docker exec just_us_postgres createdb -U justus <name> && docker exec -i just_us_postgres pg_restore -U justus --no-owner -d <name> < $target"
    echo "REMINDER: copy $target off this laptop now."
```

The reminder matters because the Docker volume and `.claude/dumps/` sit on the same disk. `tools/justfile-arguments.integration.test.ts`
keeps passing: the recipe has no parameters, and the two variable lines do not match its recipe pattern (an underscore
ends the name match).

### 3.8 Text fixes (AC5b, AC5c)

`federal/senate/plan-vote-fetches.ts`, the `planVoteFetches` JSDoc: "(weekly for the latest session, on refresh, and on a
scope's first run)" becomes "(weekly for the latest session, on `--refresh`, and on a scope's first run)", and the last
sentence of the removal bullet is replaced:

```ts
 *   restores the same row. Before acting on the plan, the session checks the menu with
 *   `findMenuLoss` (menu-loss-guard.ts): a menu that would lose stored votes (empty, older than the
 *   last trusted menu, or more vanished votes than the run allows) is refused, and the session
 *   re-plans it as a non-marking incremental run (M1-08 P5), so a truncated menu never marks.
```

`senate-step-policies.acceptance.integration.test.ts`: the test now titled "a failure older than the cap that an old
--since re-covers is reported at once, not held" moves, unchanged in body, into the `describe` block "the 7-day hold cap
on the Senate scope, at its exact boundary" as **"at START + 20 d the weekly full pass, not --since, re-covers a failure
older than the cap: reported at once, not held"**. The new seam test joins the `--since` block as **"an explicit --since
fetches both session menus without If-Modified-Since; the next routine run is conditional again"** (§4.6).

## 4. Data flow

### 4.1 An Open States request, with the minute window (U1)

```
send() ── http.getJson ── [daily budget slot] → [10/min limiter] → attempt ─┬─ 2xx ───────────────────────► page
                                                                            ├─ 429 → backoff 0–1 s, 0–2 s, 0–4 s (shared, ×3)
                                                                            │        └─ still 429 → HttpRetryExhaustedError
                                                                            └─ 5xx / network / 4xx → as today (shared)
sendWithMinuteWindowWait:
  HttpRetryExhaustedError on 429 ── warn MINUTE_WINDOW_WAIT_LOG_MESSAGE ── sleep 61 s ── send() again
       ├─ 2xx ──────────────────────────────────► page (the run continues)
       ├─ 429 exhaustion again ─────────────────► OpenStatesRateLimitPersistedError ──► stop 'server-daily-quota'
       └─ any other error ──────────────────────► propagates unchanged (budget stop, failure, abort)
```

The production I-4 re-run (E5) under the new rule:

| t | Today | With U1 |
|---|---|---|
| 0–47 s | I-1 (6 requests) and I-3 (5) | same |
| ≈ 47 s | I-4: jurisdiction 200; `/people` p1: 429, then 429 after 375 ms, 2 ms, 1.9 s | same |
| ≈ 50 s | `HttpRetryExhaustedError` → `server-rate-limited` → exit 75, "resets at 00:00 UTC" | warn, sleep 61 s |
| ≈ 111 s | — | `/people` p1 in a later server minute → 200; people, then bills; exit 0 |

What the wait costs and spends:

- **Time**: ≤ 61 s plus the shared backoff (≤ 7 s at `random() = 1`) per incident. With R1 (burst 1), a single process
  meets the minute limit only after another process's requests (the back-to-back case) or under rare latency
  compression; without R1, also at the start of a full bucket (E6).
- **Our daily meter**: the refused attempts are counted (the shared tracker counts every attempt before it is sent):
  at most 4 + 4 per incident. The server does not count refused requests against the day (E3), so the meter
  over-counts slightly, which is the conservative direction (M1-06 §4.6).
- **Writes**: none. The wait happens between pages; every page is still its own unit of work, so a stop after the
  wait leaves exactly what a stop before it would have left.

### 4.2 The daily stop, after this card

1. The second 429 exhaustion of one request (§4.1) → `OpenStatesRateLimitPersistedError { endpoint, waitedMs: 61000 }`.
2. The running step's existing catch (`sessions-step.ts`, `people-step.ts`, `bills-step.ts`) calls `classifyIngestStop`
   → `{ kind: 'server-daily-quota', endpoint }`.
3. As M1-06 §4.6 already does for any stop: the step's run row is finished `failed` with
   `OPENSTATES_QUOTA_STOP: server-daily-quota on <endpoint>; resets at <ISO>` and no watermark; remaining API work is
   skipped; the database-only re-resolution still runs; the report prints the new STOPPED line; exit **75**.
4. The next run resumes from the last successful watermark, as today.

A daily stop now takes ≈ 75 s instead of ≈ 7 s; that is the price of never mistaking the minute for the day. Our own
counter (`HttpDailyBudgetExhaustedError`) still stops before any request, as today. Two Indiana processes on one key
(unsupported, M1-09) can keep a fresh minute full and end here too; the message names that possibility.

### 4.3 `ingest federal --rate 15000` (U2)

1. `parseFederalOptions` → `congressGovRequestsPerHour: 15000` (exit 2 on an invalid value, before any I/O).
2. `pacing = congressGovPacing(15000)` → `{ requestsPerHour: 15000, source: 'flag' }`.
3. `createHttpClient({ logger, fetch, clock, hosts: congressGovHostOverrides(pacing) })`: api.congress.gov gets
   `perHour(15000, 10)` (4.17 requests per second, burst 10); every other host keeps M1-03's policy. One client per
   process, as M1-03 §4 requires.
4. `createFederalDependencies({ …, pacing, hydrationConcurrency: BILL_HYDRATION_CONCURRENCY })` →
   `createCongressGovClient({ http, apiKey, pageSize, pacing, logger })`.
5. **Reading `x-ratelimit-limit` without a dedicated request.** The shared client captures `x-ratelimit-limit` on
   every response (`CAPTURED_RESPONSE_HEADERS`), and the Congress.gov client already parses it into
   `rateLimitStatus()` for the run report. The run's first ordinary response (the members list in a full run, the
   first member-legislation page under `--only bills`, the first house-vote page under `--only votes`) therefore
   carries the key's limit, and the client judges the pacing there, once:

| Pacing | Key limit | Verdict | Effect |
|---|---|---|---|
| flag 15,000 | 20,000 | within-key-limit | nothing |
| flag 25,000 | 20,000 | above-key-limit | `RateAboveKeyLimitError` on that call and, without a request, on every later Congress.gov call: each Congress.gov step fails, exit 1; one request spent |
| default 5,000 | 20,000 | key-allows-more | info line naming `--rate` (this is the hint the backfill lacked) |
| default 5,000 | below 5,000 | above-key-limit | warn line advising `--rate <limit>`; today's runs keep working (short runs never reach the limit). Below 1,000 the existing DEMO_KEY warning fires as well |
| any | header absent | key-limit-unknown | nothing; judged on the next response |

   The existing DEMO_KEY warning (`x-ratelimit-limit` below 1,000 after a step, `run-federal-ingest.ts`) is unchanged.
6. The steps run as before; the bills step's refresh and hydration phases go through the pool (§4.4). The Senate
   step's senate.gov and GitHub Pages traffic is unaffected by `--rate`.

### 4.4 Hydration with bounded concurrency (U2)

Phases C (refresh: bills the feed or a new tracked pair says changed) and D (hydrate: up to `--hydrate` bills from the
queue) each become one `forEachConcurrently(keys, deps.hydrationConcurrency ?? 1, async (key) => record(await
processItem({ … run: () => hydrateBill(deps, …) })))`. C finishes before D starts (D excludes what C refreshed). Inside
a bill nothing changes: one detail request, then each announced sub-resource, mapped purely, written in one
transaction.

Why this is safe to run four at a time:

- **Disjoint writes.** `loadHydratedBill` upserts one `bills` row and replaces that bill's sponsorships, actions,
  versions and summaries; `touchBillDetailFetchedAt` updates one row. Two bills share no written row. The rows they
  share (`legislators`, `legislative_sessions`) are only referenced, so the foreign-key checks take `FOR KEY SHARE`
  locks, which never conflict with each other. Each key occurs once: C's keys are a `Map`'s, D's come from
  `mergeHydrationQueue` ("each key once"); the step asserts uniqueness before starting (a duplicate is a programmer
  error and throws).
- **Same results.** `results`, `examined` and `seen` are appended from one JavaScript thread; counts are sums, failure
  kinds sorted, holds partitioned, the watermark a max/min fold: none depends on completion order.
- **Breaker unchanged in meaning.** `processItem` still throws `SourceUnavailableError` when the results end in five
  transport failures, now counted in completion order. The pool then starts nothing new, lets the (at most three)
  pending bills settle and record their results, and rethrows into the step's existing catch (`stepError`).
- **Limiter built for it.** The shared limiter queues concurrent callers in order and re-plans them after a 429/503
  pause (M1-03); the database pool has 10 connections, of which the run uses 1 (advisory lock) + 4.

Time model for a full hydration of the 119th (≈ 13,100 Congress.gov requests, backfill F-4):

| `--rate` | Sequential (today) | Concurrency 4 |
|---|---|---|
| 5,000 (default) | 2 h 41 min, observed (rate-bound: 0.73 s per request vs the 0.72 s floor) | ≈ 2 h 37 min (still rate-bound) |
| 15,000 | ≈ 1.8 h (latency-bound at ≈ 0.5 s per request, research §7.2 item 3) | **≈ 52 min** |
| 18,000 | ≈ 1.8 h | ≈ 44 min |
| 20,000 (the whole key; only when nothing else uses it) | ≈ 1.8 h | ≈ 39 min |

Four workers keep the run rate-bound while a request takes at most about 4 ÷ (rate/3,600) seconds, a bill's write
included: ≈ 0.9 s at 15,000/h, ≈ 0.7 s at 20,000/h. Slower than that, the run takes ≈ 13,100 × latency ÷ 4 (≈ 55 min
at 1 s). The recommended backfill
invocation, with no other process on the key, is
`just ingest federal --congress 119 --only bills --hydrate all --rate 15000` (≈ 52 min, leaving 5,000/h for anything
else on the key). Two processes on one 20,000/h key must split it (10,000 each ≈ 79 min): no setting gets two
concurrent full hydrations under an hour on one key.

### 4.5 `ingest federal --refresh` (U3)

1. `parseFederalOptions` → `refreshSenateSessions: true` (exit 2 with `--only members|bills`).
2. Members and House votes run as before. `senateVotesStep` → `runSenateVotesForCongress({ …, refresh: true })`: the
   crosswalk once, then every begun session newest first (119-2, then 119-1).
3. Per session, `runSenateVotesSession({ refresh: true })`: `shouldRunFullPass` is true → `since` undefined → mode
   `full-pass` → `menuIfModifiedSince` null (unconditional menu) → `planVoteFetches` fetches every listed vote with
   data, and `keepVoteNumbers` is the menu's numbers → `findMenuLoss` guards the pass (empty, stale, more than
   `--max-vanished` vanished) → each vote is fetched; a hash-equal vote is not rewritten → an accepted pass marks the
   stored votes the menu no longer lists, a refused one falls back (P5) → relink → the row is written with `since`
   null, so it is a full pass for `lastSuccessfulFullPass` and resets the latest session's weekly timer.
4. A vote that failed earlier and whose hold expired is retried here whether or not it was ever stored: never stored,
   it is "new"; stored, the full pass re-fetches it. This is the remedy QA names for Senate scopes (§4.7).

Cost for the 119th: ≈ 920 senate.gov requests (two menus, 659 + 256 roll calls) at 2 per second ≈ 8 min, plus the
House list pages; no Congress.gov hydration. A repeat is a no-op (every vote hash-equal, nothing vanished).

### 4.6 `--since` (incremental), unchanged: what the new seam test pins (AC5c)

M1-08's fix: an explicit `--since` fetches every session's menu without `If-Modified-Since`, so a vote never stored
is still "new"; a routine incremental run (no `--since`, no full pass due) sends the last watermark. Unit tests cover
`menuIfModifiedSince`, and seam tests (`runFederalIngest` → `senateVotesStep`) already pin the weekly full pass (none
sent) and the routine run (sent), but not the `--since` case, which is what the M1-08 review asked for. The new test runs at START (first runs: full passes), at START + 1 h with `--since 2026-01-01` (both sessions
incremental: the last full pass is an hour old), then at START + 2 h without `--since`, and reads the recorded menu
requests: both menus without `If-Modified-Since` in the second run, both with it in the third.

The START+20d test ("a failure older than the cap that an old --since re-covers is reported at once, not held") is
retitled because at START + 20 d the latest session's weekly full pass is due, so the full pass, not `--since`
(ignored by a full pass), re-covers the vote. Its body stays; its new title and block are in §3.8.

### 4.7 QA: the remedy and the rounding (AC5a, AC5d)

`evaluateQaChecks` stays pure. For each scope whose latest run has `holdsExpired > 0`, `expiredWatermarkHolds` asks
`describeExpiredHoldRemedy(parseIngestScope(scope), new Date(report.generatedAt))`. With the production report of
2026-10-02T05:12:55Z, a Senate hold in 119-1 would read:

`senate:votes:119-1: 1 — after the fix: just ingest federal --congress 119 --only votes --refresh (a full pass of every
Senate session); for a vote that was never stored, --since 2026-10-01 also works (an older date re-fetches House roll
calls too)`

`rateCheck` computes `ratio <= maximum` as today; a failing rate is printed with `formatRatioAsPercent(…, 'up')`:
269 of 53,732 → `0.501%` (unchanged), 5,004 of 1,000,000 → `0.501%` (was `0.500%`), 50,001 of 10,000,000 → `0.501%`.

### 4.8 `just dump-production` (U4)

1. Resolve `database` and `directory` from the justfile variables (`justus_production`, `.claude/dumps`); compute
   `<directory>/<database>-<UTC yyyy-mm-ddThhmmssZ>.dump`; refuse to overwrite an existing file.
2. `umask 077` (the dump will hold subscriber e-mails from M4 on; owner-only from the start).
3. `docker exec just_us_postgres pg_dump --format=custom` into `<target>.partial`; a failure (container down, database
   missing) exits non-zero and the trap removes the partial file.
4. `pg_restore --list` reads the archive back inside the container; an empty or garbled archive fails here.
5. Rename to the final name; print the path and size, the restore command, and the reminder to copy it off the laptop.

The recipe never writes to any database. A full restore check (restore into a scratch database, compare the table
counts with `just qa`'s TABLES, drop it, as research §9 did) stays a manual step for the operator after copying.

## 5. Error taxonomy

**Typed results and expected outcomes (never thrown past their owner):**

| Outcome | Type | Handling |
|---|---|---|
| A 429 that the minute window explains | none: the wait succeeds and returns the page | warn `Open States per-minute limit reached; waiting for a new minute window` |
| The pacing compared with the key's limit | `CongressGovPacingVerdict` from `judgeCongressGovPacing` | nothing, an info hint, a warning, or (flag above the limit) the error below |
| A clean Indiana stop | `IngestStop` `client-daily-budget` \| `server-daily-quota` from `classifyIngestStop` | the step `stopped`, its run row `failed` with `OPENSTATES_QUOTA_STOP: …`, exit 75 |
| An invalid `--rate`, or `--refresh` without the votes step | `Result<FederalIngestOptions, InvalidIngestArgumentError>` | exit 2, every problem listed |
| A QA remedy sentence | `string` from `describeExpiredHoldRemedy` | report content |

**Thrown:**

| Error | Code | Thrown by | Classified / effect |
|---|---|---|---|
| `OpenStatesRateLimitPersistedError` (new) | `OPENSTATES_RATE_LIMIT_PERSISTED` | the Open States client, after a second 429 exhaustion | `classifyIngestStop` → `server-daily-quota` → exit 75. Never escapes `ingest indiana` |
| `HttpRetryExhaustedError` on 429 from v3.openstates.org | `HTTP_RETRY_EXHAUSTED` | no longer escapes the Open States client | if one ever reaches `classifyIngestStop`, it bypassed the client: null → the step fails, exit 1 (a programmer error surfaces instead of passing as a quota stop) |
| `HttpAbortedError` | `HTTP_ABORTED` | `sendWithMinuteWindowWait` when the caller's signal fires during the wait | as any abort today (not a stop; production passes no signal) |
| `RateAboveKeyLimitError` (new) | `INGEST_RATE_ABOVE_KEY_LIMIT` | the Congress.gov client, on the first response carrying the key's limit, then before every later call | `classifyItemError` → `fatal` (default branch) → the step fails; each later Congress.gov step fails at its first call without a request; exit 1 |
| `RangeError` | — | `forEachConcurrently` (bad concurrency), `congressGovPacing` (bad rate), `formatRatioAsPercent` (bad counts), the bills step on a duplicate key | programmer errors; inside a step they surface as `stepError` (step failed, exit 1) |
| `InvalidIngestArgumentError` | `INGEST_INVALID_ARGUMENT` | `parseFederalOptions` (returned as a `Result`, printed by the command) | exit 2 |
| shell failure in `dump-production` | exit status of `pg_dump`, `pg_restore --list`, `docker` | the recipe (`set -euo pipefail`) | non-zero exit, the partial file removed, nothing renamed |

**Exit codes: unchanged.** `ingest indiana` 0 / 1 / 75; `ingest federal` 0 / 1 / 2 / 3; `qa` 0 / 1 / 2 / 3.
`RateAboveKeyLimitError` uses the existing "a step failed" code (1); a configuration mistake discovered from the first
response cannot be a usage error (2), which by contract is decided before any I/O.

**New log lines** (structured, stderr, no personal data):

| Message | Level | Fields |
|---|---|---|
| `Open States per-minute limit reached; waiting for a new minute window` | warn | `endpoint`, `waitMs`, `attempts` |
| `Congress.gov key allows more requests per hour than this run paces` | info | `keyLimitPerHour`, `requestsPerHour`, `advice` |
| `x-ratelimit-limit is below the default pacing; long runs will be refused` | warn | `keyLimitPerHour`, `requestsPerHour`, `advice` |

## 6. Idempotency, rate limits, and retries

**Idempotency.**
- The minute-window wait writes nothing; the retried page is processed exactly as a first-try page would be.
- Concurrency changes when bills are written, not what: each bill is still one transaction over rows no other bill
  touches (§4.4), so a re-run after a concurrent hydration is the same no-op as after a sequential one. §8 proves it
  with a hydration run repeated at `BILL_HYDRATION_CONCURRENCY` (the QA no-op test covers federal members and votes
  only, so it cannot).
- `--refresh` is a full pass: unchanged votes are hash-equal and not rewritten; votes the menu no longer lists are
  marked removed, never deleted, within the guard; a second `--refresh` finds nothing to change.
- QA stays a read-only snapshot; the remedy and the rounding are pure functions of the report.
- `dump-production` only reads the database and writes a new, uniquely named file each time; it never overwrites.

**Rate limits and quotas.**

| Host | Before | After |
|---|---|---|
| v3.openstates.org | 10/min, burst 2 (M1-03), 250/day metered through `ingest_runs` | same (burst 1 if M1-12 takes R1); a minute-window incident costs ≤ 61 s and ≤ 8 counted attempts, of which Open States counts only the accepted ones (E3) |
| api.congress.gov | 5,000/h per process, burst 10 | 5,000/h unless `--rate`; `--rate` above the key's `x-ratelimit-limit` stops the run at the first response. Two processes on one key must split it: the client cannot see the other process |
| www.senate.gov | 2/s | 2/s; `--refresh` costs ≈ 920 requests ≈ 8 min for the 119th |

**Retries.**
- The shared retries (M1-03: four attempts, full jitter, host pause on 429/503) are unchanged and run inside each send.
- Open States adds exactly one more send per request, only after a 429 exhaustion, only after the 61 s wait. No loop:
  a second refusal is the stop.
- The bills step does not retry a failed bill within a run (as today); concurrency only overlaps independent bills.
- The transport breaker keeps its threshold of five consecutive failures.

## 7. Configuration

| Name | Kind | Default | Notes |
|---|---|---|---|
| `--rate <n>` | `ingest federal` flag | 5,000 (`CONGRESS_GOV_REQUESTS_PER_HOUR`) | api.congress.gov requests per hour for this process; positive integer; must not exceed the key's `x-ratelimit-limit` (checked at the first response). Backfill: `--rate 15000` when nothing else uses the key |
| `--refresh` | `ingest federal` flag | off | full pass of every Senate session of the congress; needs the votes step; overrides `--since` for the Senate sessions only |
| `OPENSTATES_MINUTE_WINDOW_WAIT_MS` | constant, `indiana/constants.ts` | 61,000 | not configurable: it follows from Open States' fixed minutes (E1) |
| `BILL_HYDRATION_CONCURRENCY` | constant, `federal/steps/bills-step.ts` | 4 | the rate limiter, not this number, governs the request rate; tests default to 1 through the factory |
| `production_database` | justfile variable | `justus_production` | `--set` for the recipe test only |
| `dumps_directory` | justfile variable | `.claude/dumps` | gitignored on `main`; `--set` for the recipe test only |
| `CONGRESS_API_KEY`, `OPENSTATES_API_KEY`, `DATABASE_URL`, `LOG_LEVEL` | env | `.env` | unchanged; no new variable (§9 A7) |

The recipe line `just dump-production` is the "documented command" of AC4: `just --list` shows its comment, and its
output prints the restore command and the reminder.

## 8. Test plan

Unit tests (`*.test.ts`) do no I/O and use fake timers or an instant clock; integration tests
(`*.integration.test.ts`) need `TEST_DATABASE_URL` (and, for the recipe test only, the compose container). Nothing
touches the network: Open States and Congress.gov traffic is a fake fetch or a replay of recorded fixtures.

### 8.1 Acceptance criteria → tests

| AC | Unit | Integration | Review / operator |
|---|---|---|---|
| **AC1** per-minute 429 waits; only a persisting one is the daily stop | `indiana/client/minute-window-wait.test.ts` (recording clock, fake `send`): `rateLimitedEndpoint` (429 max-attempts → endpoint; 503, 429 retry-after-exceeds-cap, budget error, TypeError → null); success → no sleep, no log; 429 then success → exactly one `sleep(61000)`, one warn with `endpoint`/`waitMs`/`attempts`, the value returned; 429 twice → `OpenStatesRateLimitPersistedError` (endpoint, `waitedMs` 61,000, cause the second error), `send` called twice; 429 then a 503 exhaustion → that error unchanged; budget error first → propagated, no sleep; abort during the wait → `HttpAbortedError`, no second send. `indiana/client/open-states-client-minute-window.test.ts` (real `createHttpClient` + real `createOpenStatesClient`, a fake fetch modelling Open States' fixed minutes and day count, vi fake timers, `random: () => 1`): **back to back** — the model's server minute m already holds the previous command's 10 requests (a second variant lets a real process A, with its own HttpClient, send them); process B starts at m + 30 s, its first request is refused through all four attempts (all inside minute m whatever the jitter or an M1-12 floor), B waits 61 s, its retry lands in minute m + 1 and succeeds, B yields every page with no error and exactly one warn line; **daily cap** — every request refused → `OpenStatesRateLimitPersistedError` after exactly 8 fetch calls and ≈ 61 s plus backoff; **no 429** — the 12 pages keep M1-06's instants, no extra request or wait. `indiana/command/daily-budget.test.ts`: the persisted error → `{ kind: 'server-daily-quota', endpoint }`; a raw 429 exhaustion → null; `describeIngestStop` for both kinds. `indiana/command/indiana-report.test.ts`: the new STOPPED line | `indiana/command/stops-and-failures.integration.test.ts`: the persisted error at request 3 → exit 75, stop `server-daily-quota`, bills `stopped`, run row `failed` with `OPENSTATES_QUOTA_STOP: server-daily-quota on …; resets at …` and no watermark; the next run resumes from the last successful watermark | the warn line carries no key (the endpoint never contains it) |
| **AC2** `--rate`, the header, under an hour | `federal/federal-options.test.ts`: `--rate 15000` → 15000; `0`, `-1`, `1.5`, `1e4`, `abc` → one issue each; absent → key omitted; any `--only`. `federal/congress-gov/congress-gov-pacing.test.ts`: `congressGovPacing` (default 5,000 / flag; RangeError for 0 and 1.5); `congressGovHostOverrides` (default → `{}`; flag 15,000 → api.congress.gov `{ tokensPerSecond: 15000/3600, burst: 10 }`); `judgeCongressGovPacing`, every row of §4.3's table. `federal/congress-gov/congress-gov-client.test.ts` (fake HttpClient, recorded bodies, header set per test): flag 25,000 vs 20,000 → first call rejects with `RateAboveKeyLimitError` after one fetch, the next rejects with none; flag 15,000 vs 20,000 → silent; default vs 20,000 → one info line over many calls; default vs 1,000 → one warn line; header absent, then present → judged on the second. `federal/steps/for-each-concurrently.test.ts`: concurrency 1 strictly sequential; 3 over 10 items never more than 3 pending, started in input order; a rejection starts nothing new, lets pending settle, rethrows the first; `[]`; RangeError for 0, −1, 1.5, NaN. `federal/steps/hydration-throughput.test.ts` (real `createHttpClient` with `congressGovHostOverrides(congressGovPacing(15000))`, fake fetch answering after 500 ms, fake timers): 200 bills × 4 sequential requests through `forEachConcurrently(…, 4)` finish within 800 ÷ (15,000/3,600) s × 1.05 ≈ 202 s, concurrency 1 takes ≥ 400 s, and no 60 s window carries more than 10 + 250 requests; §4.4 scales the result to 13,100 requests (≈ 52 min) | `federal/steps/bills-step.integration.test.ts`: the existing hydration scenario parameterised over concurrency 1 and 4 → identical counts, rows and run row; every bill detail answering 503 at concurrency 4 → the step fails with `INGEST_SOURCE_UNAVAILABLE`, no detail request starts after the fifth consecutive failure, at most three settle after it; a duplicate key in the queue throws; the hydration scenario's second run at concurrency 4 inserts, updates, removes and restores nothing (feed-listed hydrated bills short-circuit as unchanged, M1-04's unchanged-detail rule) and every bill and child row keeps its id and `updated_at`. `commands/federal.integration.test.ts`: `--rate 3600` through the real command → a recording clock shows ≈ 1,000 ms limiter sleeps on api.congress.gov after the burst of 10; `--rate 0` exits 2 before the environment is read | optional operator measurement at the next real full hydration (§8.5) |
| **AC3** closed Senate sessions get a full pass on demand | `federal-options` tests: `--refresh` → `refreshSenateSessions: true`; absent → omitted; with `--only bills` / `--only members` → the votes-step issue; `--help` lists `--refresh` and `--rate`. That the flag reaches every session is proven through the seam (integration column), without module mocks | `federal/senate/senate-votes-step.refresh.integration.test.ts` (production seam, recorded senate.gov fixtures, `conditionalFetch`): (1) START first runs; START + 1 h `--refresh` → both rows `since` null, both menus without `If-Modified-Since`, 119-1 fetched = its recorded votes with data, all unchanged, `lastSuccessfulFullPass` moved for both; START + 2 h without the flag → 119-1 incremental and conditional. (2) The M1-08 review scenario on the closed session: a fresh 119-1 load where its recorded vote (00015) answers 500 → `holdsExpired` 1 at once (a 2025 date); a routine run (304 menu) does not request it; a `--refresh` run, the vote served normally, inserts it with `failed` 0 and the row's `since` null. (3) The flag forces full-pass semantics: at START + 1 h (no weekly pass due) a 119-2 menu derived from the recorded one minus one stored vote marks nothing without `--refresh` (incremental) and marks that vote removed with it (`removed` 1). The 119-1 fixtures hold a single roll call, so a 119-1 menu without it would be refused as empty; marking is therefore shown on 119-2 | — |
| **AC4** `just dump-production` | — | `tools/dump-production-recipe.integration.test.ts` (spawns `just` and `docker`; fails fast with "start Postgres with `just up`" if `docker exec just_us_postgres true` fails; imports nothing from the packages, like the other `tools/` tests): (1) a throwaway database `justus_dump_check_<random hex>` made with `docker exec just_us_postgres createdb` (one table, one row, through `psql`) and dropped with `dropdb` in a `finally` → `just --set production_database <it> --set dumps_directory <tmp> dump-production` exits 0; one `<it>-YYYY-MM-DDTHHMMSSZ.dump`, mode 0600, starts `PGDMP`, no `.partial`; stdout has the path, `Restore:` and `REMINDER: copy`. (2) A missing database → non-zero exit, `<tmp>` empty. (3) `just --evaluate production_database` = `justus_production`, `dumps_directory` = `.claude/dumps`. (4) `git check-ignore .claude/dumps/x.dump` succeeds | operator check (§8.5) |
| **AC5a** Senate hold remedy | `qa/expired-hold-remedy.test.ts`: every kind's sentence; Senate names `--congress 119 --only votes --refresh` and `--since 2026-10-01` for `generatedAt` 2026-10-02T05:12:55Z; UTC day boundary (00:00:00Z → the previous day); `--congress` follows the scope (120); unknown scope → today's sentence. `qa/evaluate-qa-checks.test.ts`: a Senate and a federal-bills scope each listed with its own remedy, status warn | — | — |
| **AC5b** JSDoc | — | — | `rg -n "assertMenuKeepsStoredVotes" packages` empty; the comment names `findMenuLoss` and the P5 fallback (M1-08's design keeps its historical mention) |
| **AC5c** retitle + seam test | — | `senate-step-policies.acceptance.integration.test.ts`: the START+20d test retitled and moved into the hold-cap block, body unchanged and green; new test: `--since` at START + 1 h → both menus without `If-Modified-Since`; START + 2 h without it → both with it (§4.6) | — |
| **AC5d** rounding | `qa/format-ratio-as-percent.test.ts`: 501 of 100,000 → `0.501%` either way; just above a thousandth → ceiling with `'up'`; zero denominator → `0.000%`; RangeError for negative or fractional counts. `evaluate-qa-checks.test.ts`: failing 5,004 of 1,000,000 → `0.501% (5,004 of 1,000,000 live positions)`; 50,001 of 10,000,000 → `0.501%`; 269 of 53,732 → `0.501%`; passing 50 of 10,000 → `0.500%`; the bar stays `≤ 0.500%` | — | — |

### 8.2 Fixtures

**None to record.** The tests reuse what the repository has: the recorded senate.gov menus and roll calls (both
sessions), the Congress.gov member, bill and house-vote fixtures, the Open States replay fixtures and the bulk zip.
Error statuses (429, 500, 503) are status-only responses with empty bodies, made in test code exactly as the federal
harness's `faults` and the policies test's `serveStatus` already do; the minute-window rule never reads a 429 body, so
none is pretended. The Open States minute model in the back-to-back test answers 200 pages with empty `results`, as
M1-06's pacing acceptance test does.

Optional, if the orchestrator wants the body on file: one real per-minute 429 from v3.openstates.org, recorded with
eleven `xh` requests inside one minute (outside our client, which cannot exceed its own pacing), trimmed, as
`indiana/client/fixtures/v3-openstates-org-429-per-minute.json`. Cost: 10 of the day's 250 requests (the refused one is
not counted, E3); not on a day production syncs. It would confirm E2 and E4; no test depends on it. A daily-cap 429
cannot be recorded without spending the whole day's quota.

### 8.3 Existing tests whose contract changes

The implementer updates these deliberately and names each in the implementation log:

| Test | Change |
|---|---|
| `indiana/command/daily-budget.test.ts`, `daily-budget.acceptance.test.ts` | a raw 429 exhaustion from v3.openstates.org is no longer a stop (null); the persisted error is the `server-daily-quota` stop; `describeIngestStop` text |
| `indiana/command/indiana-report.test.ts`, `indiana-report.acceptance.test.ts` | the STOPPED line for the server-side stop |
| `indiana/command/stops-and-failures.integration.test.ts` ("a 429 through every retry … is a clean stop too") | injects `OpenStatesRateLimitPersistedError`, which is what the client now throws; expects `server-daily-quota` |
| `federal/senate/senate-step-policies.acceptance.integration.test.ts` | the START+20d test's title and block (AC5c) |
| `open-states-client-rate-limit.acceptance.test.ts` | only if M1-12 takes R1: `0, 0, 6, …` → `0, 6, 12, …` (M1-12's change, not this card's) |

Count shapes, natural keys and content hashes are untouched, so no loader or QA digest test changes.

### 8.4 Review checks

`just check` green; lockfile unchanged; `rg -n "server-rate-limited" packages` empty (the old stop kind is gone
everywhere); `rg -n "assertMenuKeepsStoredVotes" packages` empty; no new import of `pino` outside `shared`; no change
under `packages/shared`; `semgrep scan` on the diff; the recipe never writes to a database (`pg_dump` and
`pg_restore --list` only).

### 8.5 Operator checks (recorded on the card; not automated)

1. **Dump** (Dakota or the orchestrator, after merge): `just dump-production`; restore it into a scratch database
   (`docker exec just_us_postgres createdb -U justus justus_restore_check && docker exec -i just_us_postgres pg_restore
   -U justus --no-owner -d justus_restore_check < <file>`); compare the table totals with
   `DATABASE_URL=…/justus_production just qa`'s TABLES; drop the scratch database; copy the dump off the laptop. This is
   also the fresh dump M1-08 §4.6.5 asks for after its merge.
2. **Hydration time** (optional, at the next real full hydration, e.g. the 120th Congress backfill): run with
   `--rate 15000` and record the wall time against §4.4's model.

## 9. Alternatives considered

| # | Alternative | Why not |
|---|---|---|
| A1 | Classify the 429 by its body (`exceeded limit of 10/min` vs `…250/day`), research §7.2 item 6's proposal | the text is from Open States' source, never observed by us (E4, E8); the shared client keeps no body for retryable statuses, so it needs a shared change; and a reworded body would silently turn every daily stop into minute waits or the reverse. Timing needs no text. A later refinement could stop on a `/day` body without the wait if shared ever exposes it; not requested now |
| A2 | Classify by our own meter (`used < 250` → minute) | the meter is per database, the quota per key (E7: 211 of 250 spent across two databases on 2026-10-02); it would call a spent day "the minute" exactly when two databases share the key |
| A3 | A large 429 floor for Open States in shared (M1-12's floor set to 60 s for this host) | every one of the four attempts would wait a minute, so a daily stop would take four; the fixed-minute fact belongs to Open States, not to the generic client (R2) |
| A4 | Wait until the next local minute boundary plus 2 s instead of a fixed 61 s | ≈ 30 s faster on average, but correct only while our clock is within 2 s of Open States'; a skewed clock would wake in the same server minute and turn a minute limit into a false daily stop, the defect this card fixes |
| A5 | Adopt `x-ratelimit-limit` automatically as the pacing | needs a re-ratable limiter in shared; the key is shared by every process that holds it (the backfill ran two at once), so the full limit per process overruns it and any fraction is arbitrary; an explicit `--rate` puts the operator, who knows what else runs, in charge |
| A6 | A probe request at startup to read the header | the run's first ordinary response carries the same header at no cost; a probe would add a request per run forever |
| A7 | An env variable beside the key (`CONGRESS_API_REQUESTS_PER_HOUR`) | a shared env-schema change for a need the steady state does not have (hourly runs use a few hundred requests); backfills are explicit operator runs, and M5's in-process scheduler can pass `congressGovRequestsPerHour` directly |
| A8 | Raise the pacing only (no concurrency) | ≈ 1.8 h at any rate: sequential requests at ≈ 0.5 s each are the floor (research §7.2 item 3); misses AC2's "under an hour" |
| A9 | Parallel sub-resources inside `hydrateBill` instead of parallel bills | per bill ≈ detail + slowest sub-resource + write ≈ 1.2 s at 0.5 s latency → ≈ 60 min for 2,990 bills: latency-bound, so any slowdown upstream misses the target; four parallel bills stay rate-bound up to ≈ 0.9 s per request |
| A10 | Pipelining (fetch bill n + 1 while writing bill n) to keep writes strictly sequential | more control flow for no safety gain: hydration transactions write disjoint rows and only share-lock referenced ones (§4.4) |
| A11 | Concurrency as a CLI flag (`--concurrency`) | the limiter governs the request rate; four workers only hide latency, and a constant is one less thing to get wrong |
| A12 | `--full-pass <congress>-<session>` instead of `--refresh` | the card offers both. A per-session value duplicates `--congress` and needs cross-checks, and "full pass" also describes House scopes in QA. `--refresh` reuses the `refresh` option already threaded through `runSenateVotesStep` and `runSenateVotesSession`, and applies to every Senate session of the run like `--max-vanished` and `--allow-stale-menu`; re-passing the latest session as well costs ≈ 2 min |
| A13 | Keep the old `server-rate-limited` stop as a fallback for a raw 429 exhaustion | dead once the client converts every such exhaustion; one arriving anyway means a request bypassed the client, which should fail loudly, not pass as a quota stop |
| A14 | Burst 1 for Open States as a `hosts` override in `commands/indiana.ts` | splits one host's policy across two packages; filed as R1 for the owner of the policy table |
| A15 | Plain SQL `.sql.gz` dumps (what M1-08 took) or a local `pg_dump` | the AC asks for `-Fc` (compressed, restorable selectively, checkable with `pg_restore --list`); no `pg_dump` is installed on this machine, and a host client older than the server would refuse to dump it |
| A16 | Verify each dump by a full scratch restore inside the recipe | doubles the recipe and its runtime for a check worth doing periodically, not every time; the table-of-contents check catches the empty and garbled files a broken pipe produces |
| A17 | QA remedy: keep suggesting `--since <hold date>` for the Senate | an old date also re-fetches House roll calls from Congress.gov (M1-08 review round 2), and a recent date retries only votes never stored; `--refresh` retries both kinds and touches no other step's window |

## 10. Open questions for Dakota

1. **AC2's "under an hour" needs concurrency.** Sequential requests (≈ 0.5 s each) make a full hydration ≈ 1.8 h at
   any rate. The design hydrates four bills at a time (≈ 52 min at `--rate 15000`; §3.4, §4.4). Approve it, or drop it
   and accept ≈ 1.8 h with `--rate` alone?

## 11. Orchestrator addendum (2026-10-07): gate 1 decisions and M1-09's requests

**Decisions.** Dakota approved the design with its recommendation: **Q1** hydrate four bills at a time (§3.4, §4.4).
Through M1-09 Q3, Dakota also approved M1-09's two requests of this card (M1-09 design §1.3), restated here so the
implementer needs no second document. §1.1's "no exit-code change" is amended: the lock-held path below exits 1.

**R1 — a run-level advisory lock for `ingest indiana`.**
- Add `INDIANA_INGEST_ADVISORY_LOCK_KEY = 0x4a55_0106` beside `FEDERAL_INGEST_ADVISORY_LOCK_KEY` (0x4a55_0104). It is a
  single `bigint` key; Postgres keeps single-key and two-key advisory locks in separate spaces, so it does not collide
  with the per-bill lock `pg_advisory_xact_lock(INDIANA_BILL_ADVISORY_LOCK_NAMESPACE, hashtext(source_id))`.
- Wrap all of `runIndianaIngest` (sessions, people, bills, hydration and the DB-only re-resolution) in
  `withTryAdvisoryLock(pool, INDIANA_INGEST_ADVISORY_LOCK_KEY, …)`. A second run fails fast with
  `IngestAlreadyRunningError` and exit code 1, as `ingest federal` does. Whether a `--dry-run` takes the lock follows the
  federal command.
- Keep the per-bill transaction lock; it also serializes writers outside the command (tests, future tools).
- Test: with the lock held on another connection, `runIndianaCommand` returns exit 1, names the lock, and writes no
  `ingest_runs` row (mirror `run-federal-ingest.integration.test.ts:110`).

**R2 — exact-scope stale-run abandonment.**
- `IngestRunStore.abandonStaleRuns` takes an explicit match:
  `type StaleRunMatch = { readonly scope: string } | { readonly scopePrefix: \`${string}:\` }` and the signature becomes
  `abandonStaleRuns(source: SourceSystem, match: StaleRunMatch): Promise<number>`. SQL: `scope = $1` for an exact match,
  `starts_with(scope, $1)` for a family. The template-literal type makes a prefix without a trailing `:` a compile error;
  a runtime check (`InvalidIngestOptionsError` or a plain `RangeError`) catches casts.
- Migrate the callers: federal `{ scopePrefix: 'federal:' }`, crosswalk `{ scope: 'federal:identifiers' }`, Senate
  session `{ scope: 'senate:votes:{c}-{s}' }`.
- Indiana, under R1's lock, calls `abandonStaleRuns('openstates', { scopePrefix: 'indiana:' })` right after acquiring
  it: every `running` Indiana row is stale at that point. A family sweep also closes a killed run's row for another
  session (`indiana:bills:2025` while 2026 runs).
- Replace the `ingest-run-store` JSDoc paragraph ("The match is a plain prefix … needs exact matching first (M1-09)")
  with the contract: "`{ scope }` closes exactly that scope; `{ scopePrefix }` closes a family and must end in ':'. Call
  only while holding the advisory lock that covers every scope matched."
- Tests: `indiana:bills:2018` and `indiana:bills:2018ss1` both `running`; an exact match on the first closes only the
  first; `{ scopePrefix: 'indiana:' }` closes both; a prefix without `:` is rejected.

**Sequencing.** This card now depends on M1-12 and starts from the `main` that contains it. Rebase points: the
`expiredWatermarkHolds` function (M1-12 changes its data source; this card changes only the remedy sentence through
`qa/expired-hold-remedy.ts`), the Senate session file (M1-12 adds two emits), and the Open States pacing tests (M1-12
moves them to burst 1, so U1's timing tests assume instants 0, 6, 12, … s). One sentence for the remedy text, from
M1-12 §1.3: for a Senate vote that was never stored, `--since <yesterday>` re-fetches the vote but does not re-cover
the hold's instant, so QA keeps listing that hold until the next full pass; `--refresh` is the primary remedy.
