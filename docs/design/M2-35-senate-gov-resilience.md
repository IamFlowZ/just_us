# M2-35: senate.gov 403s, congress.gov timeouts, and stale scopes

Input: `kanban/cards/M2-35-senate-gov-403-from-the-box.md`, `docs/research/M2-35-senate-gov-403.md` (cited as R§n).
Status: design, 2026-12-28.

## 1. Context and scope

senate.gov sits behind Akamai Bot Manager. In week 52 the box got ten 403s in six of about 149 hourly runs. Every scope
succeeded again on the next run; the longest gap between successes was about two hours (R "Box results"). Nothing was
lost, but each 403 failed the whole `ingest federal` unit, skipped that hour's site release, and nothing would have
flagged a block that lasted.

This card delivers:

1. An identifying `User-Agent` on every request the shared HTTP client sends.
2. One delayed retry for a senate.gov 403 whose body is Akamai's "Access Denied" page.
3. A site release after a federal run whose bills step completed, even if another scope failed. The unit still fails.
4. A 24-hour staleness rule in `just-us-status` and the operator digest.
5. Two load cuts on senate.gov: the crosswalk about once a day, the closed session once a week.
6. A 90 s timeout for congress.gov member legislation lists, and one unreadable list no longer stops the bills step.
7. A draft message to the Senate webmaster (§11).

**Non-goals.** Browser-like headers, cookies, proxies, an alternative source of Senate votes, push alerts, changes to QA
checks, the House votes poll of a closed session, and the re-fetch window in a recess (§9, last row).

### What the evidence does and does not show

- **The "0–10 fetches" finding does not rule out rate.** Query 4 counts details fetched *before* a failure, and a 403
  stops the session. Failed hours therefore have low counts because they failed. The 142 clean hours have 11–50 because
  they finished. The table cannot separate the two explanations.
- **What does argue against rate:** two of the six hours failed at or near the start. On Dec 24 21:18 the run's first
  senate.gov request (the crosswalk file) was refused; on Dec 25 19:19 the first vote detail was.
- **The blocks can be very short.** In three of the six hours (Dec 24 21:18, Dec 25 00:18, Dec 25 19:19) a later scope
  of the same run succeeded. In the other three, the next scope was still refused 2 to 4 seconds later.
- **The cause is not proven.** The design holds up whether it is client scoring, IP reputation or rate.
- **Timeout counts differ.** The card says 14 congress.gov timeouts on one URL. Query 6 returns 7, across five members and
  both list types. The design uses the query's result.

### What already works

`runFederalIngest` already runs members → House votes → Senate votes → bills, writes a row per scope, and continues
after a failed step (M1-16). Decision 3 therefore needs only a new exit code and a unit change, not a new sequence.

## 2. Module layout

```
packages/shared/src/http/
  user-agent.ts                     NEW  JUST_US_VERSION, DEFAULT_USER_AGENT
  edge-denial.ts                    NEW  EdgeDenialPolicy, AKAMAI_ACCESS_DENIED, isEdgeDenial (pure)
  fixtures/akamai-access-denied.quoted.html   NEW  body as quoted in R§3.2, labelled (see §8)
  host-policy.ts                    EDIT HostPolicy.edgeDenial (null by default; set for senate.gov); validation
  http-client.ts                    EDIT decideAfterAttempt: the edge-denial branch; import DEFAULT_USER_AGENT
packages/ingest/src/
  common/errors.ts                  EDIT INGEST_MEMBER_LISTS_SKIPPED, MemberListsSkippedError
  common/item-results.ts            EDIT SkipReason 'member-list-unavailable'
  freshness/stale-scopes.ts         NEW  query + pure rule, shared by the command and the digest
  commands/freshness.ts             NEW  `ingest freshness`; registered in cli.ts
  crosswalk/crosswalk-schedule.ts   NEW  isCrosswalkDue (pure)
  federal/calendar.ts               EDIT isSettledSession (pure)
  federal/senate/session-schedule.ts NEW isSessionPollDue (pure)
  federal/senate/senate-votes-step.ts  EDIT runSenateVotesForCongress applies both schedules
  federal/senate/senate-votes-federal-step.ts EDIT a crosswalk that was not due has no report
  federal/congress-gov/congress-gov-client.ts EDIT 90 s timeout for listMemberLegislation
  federal/steps/discover-member-lists.ts NEW reads the lists with per-list isolation
  federal/steps/bills-step.ts       EDIT uses it; protects partial bills; fails at the end if any list was skipped
  federal/run-federal-ingest.ts     EDIT exit code 4
  operator-digest/{digest-model,collect-operator-digest,render-operator-digest}.ts,
    sections/ingest-runs.ts         EDIT stale scopes in INGEST RUNS and "Needs a look"
deploy/
  systemd/just-us-ingest-federal.service  EDIT ExecStopPost releases the site on exit 4
  bin/just-us-status                EDIT freshness section; exit 1 when stale or unknown
package.json, package-lock.json     EDIT root version 0.0.0 → 0.1.0
```

## 3. Public interfaces

### 3.1 User agent (`shared/http/user-agent.ts`)

```ts
/** The root package.json version (a test compares them). A constant: the build cannot import a file above `src`. */
export const JUST_US_VERSION = '0.1.0';
/** Sent on every request to every host. Names the project and a page about it; never an e-mail address. */
export const DEFAULT_USER_AGENT = `just-us/${JUST_US_VERSION} (+https://just-us.fyi/methodology)`;
```

`HttpClientOptions.userAgent` stays as an override; `undefined` now means this default. `buildRequestHeaders` takes a
`string`. The root version moves to 0.1.0 because `just-us/0.0.0` reads like a placeholder. The workspace packages stay
at 0.0.0, since five of them pin `@just-us/shared` to exactly that version.

### 3.2 Edge denial (`shared/http/edge-denial.ts`)

```ts
/** How a host's CDN refuses a request it may accept a minute later. */
export interface EdgeDenialPolicy {
  readonly status: number;
  /** Every pattern must match the first EDGE_DENIAL_SNIFF_BYTES of the body. */
  readonly bodyPatterns: readonly RegExp[];
  /** The fixed wait before the one retry; the host is paused for it. */
  readonly retryDelayMs: number;
}
export const EDGE_DENIAL_SNIFF_BYTES = 512;
export const EDGE_DENIAL_RETRY_DELAY_MS = 60_000;
/** `code` of both log lines (§5). Not an error code: the thrown error stays HttpStatusError. */
export const EDGE_DENIAL_LOG_CODE = 'HTTP_EDGE_DENIED';

export const AKAMAI_ACCESS_DENIED: EdgeDenialPolicy = Object.freeze({
  status: 403,
  bodyPatterns: [
    /<title>\s*access denied\s*<\/title>/i,
    /you don(?:'|’|&#39;|&#x27;)t have permission to access/i,
  ],
  retryDelayMs: EDGE_DENIAL_RETRY_DELAY_MS,
});

export function isEdgeDenial(status: number, body: Uint8Array, policy: EdgeDenialPolicy): boolean;
```

`HostPolicy` gains `readonly edgeDenial: EdgeDenialPolicy | null`. It is `null` in `DEFAULT_HOST_POLICY` and
`AKAMAI_ACCESS_DENIED` for `www.senate.gov` only. `describePolicyProblems` rejects a `retryDelayMs` outside
`1..retry.maxRetryAfterMs`, because a longer pause would turn the retry into `HttpHostPausedError`. The patterns carry no
`g` or `y` flag, so `test()` keeps no state.

**Why 60 s.** Refusals were seen lasting 2 to 4 s and never as long as the next hourly run, so there is no evidence for
a precise figure. 60 s is far beyond the seconds-long cases, sits inside the 120 s pause limit, and costs a fully
blocked run at most three waits (crosswalk, latest session, closed session): three minutes with the federal lock held.
45 s would save 45 seconds a run at best, and 90 s adds waiting with no evidence that it helps.

### 3.3 Federal exit codes (`run-federal-ingest.ts`)

```ts
export const EXIT_CODES = {
  ok: 0,
  stepFailed: 1,
  invalidUsage: 2,
  completedWithItemFailures: 3,
  /** A scope failed, but the bills step completed: the run is a failure and the site may still be released. */
  stepFailedBillsCompleted: 4,
} as const;

/** True when the bills report succeeded, or failed only because member lists were skipped. */
export function isBillsStepCompleted(reports: readonly StepReport[]): boolean;
```

| Reports | Exit | Unit | Site release |
|---|---|---|---|
| none failed, no failed items | 0 | success | yes (`OnSuccess`) |
| none failed, some failed items | 3 | success | yes (`OnSuccess`) |
| some failed, bills completed | **4** | failed, `OnFailure` alert | yes (`ExecStopPost`) |
| some failed, bills failed or did not run | 1 | failed, `OnFailure` alert | no; the daily 04:00 release still runs |
| lock held or lost, crash | 1 | failed, `OnFailure` alert | no |

**Deviation from decision 3.** The brief says the release needs the bills step to have *succeeded*. Under decision 6 a
run that skipped one member's list is recorded as `failed`, so the literal rule would block the release in exactly the
Dec 26 situation. Everything such a run wrote is committed and consistent (§4.4), so it counts as completed.

### 3.4 Schedules (pure)

```ts
/** 20 h, not 24: an hourly timer then succeeds about once a day without drifting later each day. */
export const CROSSWALK_INTERVAL_MS = 20 * 3_600_000;
export function isCrosswalkDue(input: {
  readonly refresh: boolean;
  readonly lastSuccessStartedAt: Date | null;
  /** False when no legislator has a 'lis' identifier: Senate votes cannot run without one. */
  readonly hasLisIdentifiers: boolean;
  readonly now: Date;
}): boolean;

/** calendar.ts. Days after the next session begins during which the old one is still polled every hour. */
export const SESSION_SETTLING_DAYS = 7;
/** True for session 1 from January 10 (Eastern) of the congress's second year. Session 2 is never settled. */
export function isSettledSession(congress: number, session: CongressSession, now: Date): boolean;

/** session-schedule.ts. Reuses REFRESH_INTERVAL_DAYS (7). */
export function isSessionPollDue(input: {
  readonly isSettled: boolean;
  /** `--refresh` or an explicit `--since`. */
  readonly isForced: boolean;
  readonly lastSuccessStartedAt: Date | null;
  readonly now: Date;
}): boolean;
```

`SenateCongressOutcome.crosswalk` becomes `StepReport<CrosswalkRunCounts> | null`; `null` means it was not due.
`runSenateVotesStep` (one session, dev use) still always runs both.

### 3.5 Member lists (`steps/discover-member-lists.ts`)

```ts
export interface SkippedMemberList {
  readonly bioguideId: string;
  readonly relation: MemberLegislationRelation;
  readonly error: SerializedError;
  readonly transport: boolean;
}
export interface MemberListsResult {
  readonly lists: readonly MemberLegislationList[];
  readonly skipped: readonly SkippedMemberList[];
}
export function readMemberLists(
  deps: Pick<FederalDependencies, 'congressGov' | 'logger' | 'lockLost'>,
  tracked: readonly TrackedMember[],
): Promise<MemberListsResult>;

/** Pure. True when the stored partial bill has a live sponsorship that a skipped list would have named. */
export function dependsOnSkippedList(
  stored: StoredBill | undefined,
  skipped: readonly SkippedMemberList[],
): boolean;
```

```ts
/** common/errors.ts. Step-level; `ingest_runs.error` names every skipped list. */
export class MemberListsSkippedError
  extends JustUsError<typeof INGEST_ERROR_CODES.INGEST_MEMBER_LISTS_SKIPPED> {
  constructor(skipped: readonly { readonly bioguideId: string; readonly relation: string; readonly cause: string }[]);
}
// "2 member legislation lists were not read: B001299 cosponsored (HTTP_RETRY_EXHAUSTED), M001214 sponsored (…)"
```

In `congress-gov-client.ts`: `export const MEMBER_LEGISLATION_TIMEOUT_MS = 90_000;`, passed as `timeoutMs` for both
relations of `listMemberLegislation` and nothing else.

### 3.6 Freshness (`freshness/stale-scopes.ts`)

```ts
export const STALE_AFTER_MS = 24 * 3_600_000;
export interface ScopeFreshness {
  readonly scope: string;
  readonly firstStartedAt: Date;
  readonly lastSucceededAt: Date | null;
}
export interface StaleScope {
  readonly scope: string;
  readonly lastSucceededAt: Date | null;
}
/** One row per scope of source congress_gov or senate_gov, over all of `ingest_runs`. */
export function readScopeFreshness(executor: DatabaseExecutor): Promise<readonly ScopeFreshness[]>;
/** Pure. For each kind, the scope with the highest (congress, session). */
export function latestSessionScopes(rows: readonly ScopeFreshness[]): readonly ScopeFreshness[];
/** Pure. Stale: more than 24 h since the last success, or since the first run when there was never one. */
export function findStaleScopes(rows: readonly ScopeFreshness[], now: Date): readonly StaleScope[];
```

`latestSessionScopes` uses the existing `parseIngestScope` and keeps four kinds: `federal-members`, `federal-bills`,
`house-votes`, `senate-votes`. These run every hour.

- **The latest session comes from the rows, not the calendar.** On 2027-01-03 the first `120-1` run creates its row and
  takes over. A block that starts that day is still caught, because failed rows count and `firstStartedAt` starts the clock.
- **`federal:identifiers` is left out.** It belongs to no session, and its 20 h schedule would leave only about four
  hours of slack. The daily QA check still reports its latest failure.
- **Indiana scopes are left out.** They run once a day, so a 24 h limit would raise false alarms.

`IngestSection` gains `readonly staleScopes: readonly { readonly scope: DigestText; readonly lastSucceededAt: string | null }[]`.

## 4. Data flow

### 4.1 One senate.gov request

1. Rate-limit slot, then one attempt, as today.
2. `decideAfterAttempt` first asks whether the host has an `edgeDenial` policy and `isEdgeDenial` matches.
3. First match in this request, with attempts left: pause the host's limiter for 60 s, log, return `retry` with a 60 s
   delay. This is the same path a 429 takes, so other callers wait too and the retry still takes a limiter slot.
4. Second match, or no attempts left (`maxAttempts: 1`): log, then fall through to `fatal` → `HttpStatusError`, as today.
5. Any other 403, or a 403 from any other host, is `fatal` at once, as today.

`decideAfterAttempt` needs two more inputs: the earlier attempts and `maxAttempts`. "One retry" is per request. The
number of retries in a run needs no separate cap, because the first request refused twice ends its session.

### 4.2 Hourly federal run

1. Members, then House votes, unchanged.
2. Senate: if `isCrosswalkDue`, run the crosswalk; otherwise log at info and write no row.
3. For each begun session, newest first: skip it with an info line and no row unless `isSessionPollDue`; otherwise run it.
   - `lastSuccessStartedAt` comes from the existing `runs.lastSuccessfulRunStart`. Failures do not count, so a failed
     crosswalk or weekly poll is tried again the next hour.
   - The settled session keeps today's mode: one menu request with `If-Modified-Since`, and details only for changes.
4. Bills (§4.3), then the exit code (§3.3).

**Reading of decision 5.** The brief says to keep `119-1` "in the weekly full pass". Today a closed session has no weekly
full pass, only the hourly menu check. Adding one would fetch several hundred details a week, the opposite of a load cut.
So "weekly" here means the light menu check. `--refresh` still does a real full pass.

The seven-day settling period keeps the hourly poll while late votes can still appear. It also covers the longest
watermark hold (7 days), so a weekly schedule cannot let a live hold expire untried.

**Expected effect.** This removes 2 of at least 14 senate.gov requests in a typical week-52 hour. It is good manners
rather than a cure.

### 4.3 Bills step

1. `readMemberLists` reads each (member, relation) through the shared `processItem`, then `assertSourceAvailable`.
   - An `item` or `transport` failure skips that list. `fatal` (401, 403, lost lock) still fails the step at once.
   - Five transport failures in a row stop the step with `SourceUnavailableError`. At 4 × 90 s plus at most 7 s of
     backoff each, that takes about 31 minutes, inside the unit's 2 h limit.
2. Group the lists that were read. For each discovered bill that is not hydrated, if `dependsOnSkippedList` is true,
   record it as skipped (`member-list-unavailable`) and do not write it. All others load as today.
3. Feed, refresh and hydration, unchanged.
4. If any list was skipped, append one failed item per list (no watermark hold) and return
   `stepError: MemberListsSkippedError`. `runStep` then records `failed`, the real counts, and no watermark. The items are
   appended last so that they do not count towards the breaker of the bill items.

### 4.4 Why step 2 is needed

A partial bill's sponsorships are replaced as a set. If B001299's cosponsored list is missing and the bill is still in
another member's list, a normal write would mark B001299's sponsorship removed. Leaving that one bill alone for the hour
avoids it. Hydrated bills are safe because their sponsorships come from the bill's own endpoint. A bill seen for the
first time is inserted with the members that were read, and the next run adds the rest.

With no new watermark, the next run repeats the same update window. Already refreshed bills are skipped by date.

### 4.5 Site release

`just-us-ingest-federal.service` gains:

```ini
# 4 = a scope failed but the bills step completed: still a failure (OnFailure records it), but release the site (M2-35).
ExecStopPost=/bin/sh -c 'if [ "$$EXIT_STATUS" = 4 ]; then systemctl start --no-block just-us-site-release.service; fi'
```

systemd sets `EXIT_STATUS` for `ExecStopPost`. `SuccessExitStatus` stays `3`, so exit 4 still fails the unit and writes
the alert. Exits 0 and 3 do not match, so the release never starts twice.

### 4.6 Status script and digest

`just-us-status` adds a section after "last ten ingest runs", then finishes every other section before exiting:

```bash
section "federal ingest freshness"
freshness=0
"$JUST_US_BIN_DIR/just-us-job" ingest freshness || freshness=$?
case "$freshness" in
  0 | 3) ;;
  *) echo "UNKNOWN: the freshness check did not run (exit $freshness)" ;;
esac
# ... disk and memory ...
[[ "$freshness" -eq 0 ]] || exit 1
```

`ingest freshness` prints one line per latest-session scope:

```
STALE  senate:votes:119-2     last success 2026-12-26T14:18:02Z
ok     federal:bills:119      last success 2026-12-28T22:19:40Z
```

A check that cannot run also exits 1, so a broken check never looks like a healthy box. The command reads one table and
writes nothing.

The digest reads the same rows at collection time ("now", like its QA section) and prints stale scopes above the table,
so a scope with no run that week still shows:

```
INGEST RUNS
  STALE senate:votes:119-2: no success in 24 h, last Sat Dec 26 09:18
```

"Needs a look" gains `1 stale ingest scope`.

## 5. Error taxonomy

| Failure | Handling | Code |
|---|---|---|
| senate.gov Akamai 403, first in the request | warn log, retried after 60 s | log `code: HTTP_EDGE_DENIED`, `retrying: true` |
| the same, second time | warn log, then thrown; the scope fails | log `HTTP_EDGE_DENIED`, `retrying: false`; error `HTTP_STATUS` |
| any other 403 | thrown at once, as today | `HTTP_STATUS` |
| one member list unreadable | failed item; the step goes on | the item's own code in `failedByKind` |
| any list skipped, at the end of the step | step `failed`, exit 4 | `INGEST_MEMBER_LISTS_SKIPPED` (new) |
| five lists in a row unreachable | step `failed`, exit 1 | `INGEST_SOURCE_UNAVAILABLE` |
| stale scope | typed result, not an error | `ingest freshness` exit 3; `just-us-status` exit 1 |
| freshness cannot be read | thrown | `ingest freshness` exit 1; `just-us-status` exit 1 |

Both `HTTP_EDGE_DENIED` lines carry `endpoint`, `status`, `attempt`, `delayMs` and `retrying`, never the body. The final
error keeps its body preview. That is capped at 200 characters, so Akamai's reference number is probably cut off.

## 6. Idempotency, rate limits and retries

- Skipping a scope or a list writes nothing that a later run must undo. Schedules are read from `ingest_runs`, so
  re-running by hand within the interval does nothing for those scopes; `--refresh` overrides both.
- senate.gov stays at 2 requests/s, burst 2. The 60 s wait pauses the shared limiter.
- congress.gov keeps 4 attempts and its hourly quota. The page size stays 250, so the request count is unchanged.
- A list that fails forever (say, a 404 for one member) keeps the bills scope `failed` and its window growing. That is
  deliberate: it shows as STALE after 24 h, while other members' data keeps flowing.
- A run where most pages take close to 90 s could still reach the 2 h unit limit. It then ends as any killed run does
  today: the next run marks the row abandoned and starts again.

## 7. Configuration

No new environment variables or flags. Fixed constants: retry delay 60 s, sniff 512 bytes, list timeout 90 s, crosswalk
interval 20 h, settling period 7 days, closed-session interval 7 days, stale after 24 h.
New subcommand: `ingest freshness` (exit 0 fresh, 3 stale, 1 error, 2 usage). It needs `DATABASE_URL` only. The jobs
entrypoint already passes any `ingest` arguments through.

### Schema changes

None. `ingest_runs` already holds everything needed.

### New dependencies

None.

### Text for the orchestrator to apply elsewhere

- **CLAUDE.md, senate.gov row, append:** "Behind Akamai Bot Manager: intermittent 403 'Access Denied' HTML from the box
  (M2-35); one retry after 60 s, then the scope fails. Every host gets `User-Agent: just-us/<version>
  (+https://just-us.fyi/methodology)`. Crosswalk about daily; a closed session is polled weekly."
- **CLAUDE.md, Commands:** `just ingest freshness` — latest federal scopes with no success in 24 h (exit 3 when stale).
- **`docs/design/M1-03-http-client.md`:** a dated note that M2-35 replaces addendum decision 1 (no custom User-Agent).

## 8. Test plan

Unit tests (`*.test.ts`) do no I/O. Integration tests need Postgres. Container tests follow `tools/deploy/*.container.test.ts`.

| Criterion | Tests |
|---|---|
| **AC1** documented cause or correlation | R "Box results" plus the limits in §1. No code test. |
| **AC2** a sustained block is visible within a day (status) | `stale-scopes.test.ts`: exactly 24 h is fresh, 1 ms more is stale; never succeeded; `120-1` replaces `119-2`; closed session, identifiers and Indiana ignored. `freshness.integration.test.ts`: real rows, exits 0 and 3, output. `just-us-status.container.test.ts`: stubbed `just-us-job` exiting 0, 3 and 1 → script exits 0, 1 and 1, with every later section still printed. |
| **AC2** (digest) | `render-operator-digest.test.ts`: STALE line, "Needs a look" count, 80 columns, ASCII. `collect-operator-digest.integration.test.ts`: a stale scope with no run that week. |
| D1 user agent | `user-agent.test.ts`: version equals the root `package.json`; format; no `@`. Client test: sent on GET and POST. Replace the assertions that it is undefined (`index.test.ts`, `http-client.requests.test.ts`, two acceptance files). |
| D2 retry | `edge-denial.test.ts`: fixture matches; other 403 body, 200 with the same body, and a match after byte 512 do not. `http-client.edge-denial.test.ts` with fake timers: no request at 59,999 ms, one at 60,000; 403→200 succeeds; 403→403 throws `HttpStatusError` after exactly 2 requests; 403→503→403 stops; `maxAttempts: 1` does not retry; a second caller waits out the pause; abort during the wait; the same body from another host is not retried; both log lines carry the code. |
| D3 isolation | `run-federal-ingest` integration: Senate fails and bills succeed → rows for every scope, exit 4; bills fail → 1; `--only votes` failure → 1; skipped list → 4; lost lock → 1. Update existing tests that expect 1 where bills succeeded. `systemd-units.test.ts`: the `ExecStopPost` line; `SuccessExitStatus` still `3`. |
| D5 load cuts | Pure tests of the three schedule functions, including January 9 and 10 Eastern. Integration with a counting fetch: second run within 20 h makes no crosswalk request; `119-1` not requested until 7 days; retried the hour after a failure; `--refresh` and `--since` force it; no LIS identifiers forces the crosswalk. |
| D6 congress.gov | Client test: 90 s for both relations, 30 s elsewhere. Bills integration: one list times out → other members' bills load, error names the list, watermark null, exit 4; **a partial bill shared with the skipped member keeps that member's sponsorship live**; next run recovers; five failures in a row → `INGEST_SOURCE_UNAVAILABLE`. |

Manual check on staging after deploy: `systemctl show -p ExecStopPost just-us-ingest-federal.service`, one hourly run,
then `sudo just-us-status; echo $?`.

**Fixture.** `akamai-access-denied.quoted.html` must use the wording quoted in R§3.2. That quote is shortened with an
ellipsis, so the file's header comment says it is quoted from research and not a recorded response. Before
implementation, the orchestrator should copy one `ingest_runs.error` from the box (read-only SQL, no request to
senate.gov). It holds only the first 200 characters of the body, which should be enough to cover both patterns; use that
text in the fixture and label it as a recorded preview. This matters: if the real markup differs from the quote, the
patterns will not match and the retry will never happen. Put the comment in a sidecar or strip it in the test, so it does not use up the 512 bytes.

## 9. Alternatives considered

| Alternative | Why not |
|---|---|
| Page size 100 instead of a 90 s timeout | No evidence that smaller pages are faster (R§4). The slow responses reported upstream are cache misses on several endpoints, and failures hit `offset=0` as well as `offset=3250`. It would mean 2.5 times the requests on long lists, each a new chance of a miss. |
| A 120 s timeout | Upstream reports 60 to 120 s, so 90 s will not cover every case. 120 s adds two minutes per failing page and lengthens the breaker to about 41 minutes. List isolation limits the damage of the rest. |
| Retry a 403 after 15 minutes | Holds the federal lock and delays bills; the next hourly run already covers it. |
| Treat every 403 as retryable | A 403 from congress.gov or Open States means a bad key. |
| `SuccessExitStatus=3 4` | Simplest way to release, but the unit would look healthy and the alert would disappear. |
| Release from `OnFailure` | It cannot tell exit 4 from a crash. |
| Staleness SQL inside the bash script | Two copies of the rule, one hard to test. The cost of sharing it is starting the jobs container. |
| A new QA check | The brief keeps QA as it is, and `latest-runs-succeeded` already fails daily while a block lasts. |
| Fewer repeat fetches in a recess | Probably the largest saving: clean hours re-fetch 11–50 votes, many unchanged. It touches the watermark overlap that made these failures harmless, so it deserves its own card. |

## 10. Open questions for Dakota

1. **User-Agent.** In the M1-03 review you chose to send no custom User-Agent for now. This design reverses that and
   sends `just-us/0.1.0 (+https://just-us.fyi/methodology)` to every source, including the Census Geocoder and Postmark.
   Is that what you want?
2. **The link in it.** Will `https://just-us.fyi/methodology` be publicly reachable when this deploys? The marketing notes
   suggest the main domain opens at launch. If not, should we use the public GitHub repository address until then?
3. **The message in §11.** Will you send it, and from which address? It should go out after the new User-Agent is live
   and the link works.

## 11. Draft message to the Senate webmaster

For Dakota to send through <https://www.senate.gov/general/contacting.htm>. Fill in the brackets.

> **Subject: Occasional 403 responses when reading the roll-call vote XML**
>
> Hello,
>
> I run just us (https://just-us.fyi), a free website that shows Indiana residents how their legislators voted. For
> Senate votes, it reads the XML files you publish at www.senate.gov/legislative/LIS.
>
> Some of our requests get a 403 "Access Denied" page. Between December 23 and 27, 2026, this affected 6 of our hourly
> updates. The next update worked each time.
>
> This is how our program works:
>
> - It identifies itself as: just-us/0.1.0 (+https://just-us.fyi/methodology)
> - It runs once an hour from one address: [server IP address]
> - It sends at most 2 requests per second, usually a few dozen an hour or fewer. Once a week it re-reads every vote of
>   the current session.
> - It reads only the vote list, the individual vote files, and the senator list (cvc_member_data.xml).
>
> Could you allow this program, or tell me how you would prefer that we get this data? I am happy to change the timing or
> the rate.
>
> Thank you,
> [name]
> [contact address]
