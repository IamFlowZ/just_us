---
id: M1-03
title: Shared HTTP client, env config, logger, error base
milestone: M1
status: done
depends_on: [M1-01]
branch: card/M1-03-http-client
approvals:
  design:
    by: Dakota
    date: 2026-09-27
    note: "Answers inline: no User-Agent for now; loadEnv adoption on a follow-up card; persist the Open States daily budget; keys optional with per-client fail-fast; wants key registration instructions."
  final:
    by: Dakota
    date: 2026-09-27
    note: "'3 and 10 look good. merge them in and proceed with 4-7' Squash-merged to main by the orchestrator."
created: 2026-09-26
updated: 2026-09-26
---
## Goal
`packages/shared`: zod-validated env config, pino logger with address redaction, a base error class
with stable codes, typed Result helpers, and an `HttpClient` with per-host rate limiting (token
bucket), retries with exponential backoff and jitter honouring `Retry-After`, timeouts, zod-parsed
JSON/XML/text responses, and a fixture-recording mode for tests.

## Acceptance criteria
- [ ] Env parsing fails fast with a message naming every missing/invalid variable.
- [ ] Unit tests with fake timers cover: token bucket refill and burst; 429 with `Retry-After` (seconds and HTTP-date); 5xx backoff with jitter bounds; network error retry; non-retryable 4xx; timeout abort; max-attempts exhaustion producing a typed error carrying the attempt history.
- [ ] Responses are parsed through a caller-supplied zod schema; a parse failure produces a typed error that includes the endpoint and the first issues.
- [ ] XML responses can be parsed (fast-xml-parser) into a zod-validated object.
- [ ] Recording mode writes trimmed fixtures to a caller-supplied path; replay mode serves them.
- [ ] Logger never emits a field named `address` or a value matching a street-address pattern.
- [ ] `just check` green.

## Research
No external source; conventions in CLAUDE.md. Rate limits to honour: Congress.gov 5,000/hr,
GovInfo 36k/hr, Open States 10/min & 250/day (default tier), senate.gov and Census undocumented
(be polite: ≤ 2 req/s), congress.gov scraping ≤ 10/min (avoid; use GovInfo).

## Design
`docs/design/M1-03-http-client.md` (designer hand-back, 2026-09-26):
- Env: zod schema → frozen `Env`; secrets as opaque `Secret` (`reveal()` only; JSON/inspect print placeholders); `loadEnv()` throws `EnvValidationError` naming every variable.
- Errors: `JustUsError<Code>` with `as const` `SHARED_ERROR_CODES`, frozen log-safe `context`, `cause`; five-function `Result` (`ok/err/isOk/isErr/unwrapOrThrow`).
- Logger: pino factory; redaction in `hooks.streamWrite` drops address/street/lat/lng/zip keys at any depth and scrubs a street-address regex from every string.
- HttpClient: pure per-host token bucket (+ Open States 250/day budget), full-jitter retry honouring `Retry-After` (120 s cap), AbortController timeouts, `redirect: 'manual'` → typed not-found, `HttpResult<T> = Result<HttpSuccess<T>, HttpMiss>` (`not-modified | not-found | unexpected-content`), `getJson/getXml/getText/getBytes` with meta (status, headers subset, fetchedAt, sha256); `HttpRetryExhaustedError` carries `attempts[]`.
- Fixtures: `recordingFetch`/`replayFetch` decorators keyed `${slug}.${sha256(method+URL)[0:12]}.json`; response headers allow-listed, request headers never recorded.
- Dependency moves (no new packages): `fast-xml-parser` → shared; `pino-pretty` → dependencies.

**Open questions for Dakota** (orchestrator's recommendation in brackets):
1. User-Agent contact string: repo URL, email, or site URL? [Not the personal email; a project mailbox or the repo URL once public.]
a. no user-agent for now if possible. future problem
2. Should M1-02 adopt `loadEnv()` before merge, or a follow-up card switch `db` over? [Follow-up card; keep `db` env-agnostic.]
a. follow up card
3. Open States 250/day counter is in-memory; persist now? [Accept for M1; server 429 + backoff is the backstop.]
a. yes persist
4. `loadEnv()` requires both API keys even for `just lookup`. [Make keys optional in the schema; each client fails fast at construction when its key is missing.]
a. yes and give me instructions for registering to get keys
   → 2026-09-27: keys registered and verified live (Congress.gov 200 with 11 members; Open States 200); `.env` has CONGRESS_API_KEY and OPENSTATES_API_KEY; ANTHROPIC_API_KEY stays empty until M3.

## Implementation log
Implementer (opus, 2026-09-27), 12 commits on `card/M1-03-http-client`: `result.ts`, `errors/` (JustUsError,
schema-issue summariser), `env/` (Secret, schema, loadEnv), `logging/` (level, redaction, createLogger),
`http/` (clock, host-policy, token-bucket, rate-limiter, daily-budget(+tracker), retry, types, errors,
response-body, xml, http-client, fixtures, testing/). Public surface: Result helpers, `JustUsError`,
`SHARED_ERROR_CODES`, `summarizeSchemaIssues`, `loadEnv`/`Env`/`Secret`, `createLogger`/`serializeError`,
`createHttpClient`/`HttpClient`/`requireHttpSuccess`/`HttpResult`, `KNOWN_HOSTS`, `perSecond/perMinute/perHour`,
`DailyBudgetPersistence`, typed Http*Error classes, `parseXml`/`xmlTextContent`, `recordingFetch`/`replayFetch`.
314 new unit tests (fake timers, injected fetch/clock, no network); suite 629 green. Deps: fast-xml-parser and
pino-pretty moved to shared; nothing new. Deviations (all judged acceptable by the orchestrator): no UA by
default with a `userAgent` option slot (Dakota's answer); keys optional with per-client fail-fast delegated to
M1-04/M1-06; budget persistence via `dailyBudgets[host] = { consumedToday, onConsumed }`; `captureBodyPreview`
host flag (false for Census); `unitedstates.github.io` registered; undici `terminated` treated as network
error; body reads race the timeout; `getXml` sniffs HTML; `HTTP_FIXTURE_INVALID` code; option fields accept
explicit `undefined`; network error messages address-scrubbed.

## Fix pass (2026-09-27, opus; commits 5a78756, 87f44e6)
Redaction now matches the original string and up to two percent-decoded rounds (`%XX` as UTF-8, `+` as space),
replacing only the original characters behind each match; malformed escapes stay literal. Pattern consumes the
whole tail: pre/post-directionals, full street-type list, State Road/SR/US routes and county grids, units,
city/state/ZIP+4/country, PO boxes, rural routes, `&city=&state=&zip=` query fields; typeless streets only with a
capitalised state and ZIP. False-positive guards: no house number after bill/roll-call prefixes or inside
dashed/timed numbers; Run/Pass/Way streets need capitals or state+ZIP; bare "SR 37" needs a direction or hyphen.
Case-insensitivity via an `anyCase()` helper (V8 mis-scoped `(?-i:)`). Vector table: 92 whole addresses + 15
in-context positives, 81 negatives (old pattern failed 50/5/3). Deliberately unmatched: all-lowercase typeless
addresses, "2026 SR 37", spelled-out house numbers, triple encoding, military PSC/APO; cities over three words leak
the tail. Suite 1,302 green.

## Test report
Tester round 1 (sonnet, 2026-09-27, commit 5432b55): 18 acceptance files, 360 cases. AC 1–5 PASS (env fail-fast;
token bucket; 429 Retry-After seconds/date/cap; 5xx jitter bounds; network retry; non-retryable 4xx; timeout
abort; exhaustion history; schema-mismatch typed error; XML; record/replay). **AC 6 FAIL** — two majors in
`logging/redaction.ts` `STREET_ADDRESS_PATTERN`: (1) URL-encoded addresses are not redacted (`%20` is not
`\s`), confirmed end to end through a real logger; (2) post-directional addresses ("1600 Pennsylvania Ave NW,
Washington, DC 20500", "500 Main St NW Apt 2") leak city/state/ZIP tail and unit. Key-based redaction and the
Census host's structural guards (no query string, no body preview) are solid, so neither is a blocker, but the
AC is unconditional. 4 tests left red as repros; 985/989 pass; typecheck and lint clean. Gaps: pino-pretty TTY
rendering untested; regex not fuzzed beyond the design vectors plus the two attacks.

Tester round 2 (sonnet, 2026-09-27, commit ba61b09): redaction fuzz, 59 cases (37 green, 22 red by design);
suite 1,361 (1,339 pass). **Three majors, one root cause each:** (1) the legislative-prefix guard fires on
"Sr"/"Bill" (and "Law"/"Vote"/"Call"/"No.") immediately before a house number, suppressing redaction of the
whole address ("John Smith Sr 200 W Washington St, Indianapolis, IN 46204" leaks end to end); (2) HTML entities
standing in for spaces (`&nbsp;`, `&#32;`) defeat `\s+`; (3) double-JSON-serialised strings turn a newline
into the two characters `\n`, splitting the address so the whole thing leaks. Minor: `%uXXXX` never decoded.
No false positives across the full negative battery. Performance fine (256 KiB in 10–60 ms).

## Fix pass 2 (2026-09-27, opus; commits dc51b0b, 8e18f7e)
Street evidence beats prefix evidence: a legislative prefix protects a number only when no strong street follows
(abbreviated type any case; capitalised spelled-out type; route or county grid right after the number; any street
followed by state+ZIP); `SR` counts only in capitals. `percent-decoding.ts` became `text-normalisation.ts`: also
decodes `%uXXXX`, named/numeric HTML entities, and JSON `\n`/`\r`/`\t` escapes; two rounds max; never throws.
All 22 round-2 reds green; suite 1,484 green. Accepted false positives (privacy over log readability): a prefix
plus number directly followed by a street-shaped title loses the number ("SB 5 state road 37 relinquishment",
"H.R. 1234 Pennsylvania Avenue Act"). Decision (orchestrator): an escaped line break joins street parts but does
not pull in a city/unit on the next line; the bare tail is not an address. Performance: realistic 256 KiB lines
10–38 ms; worst cases 156–313 ms (bare-number floods) and 74 ms (bill-number floods). Residual hardening → M1-11.

## Review
Reviewer round 1 (opus, 2026-09-27): **REQUEST CHANGES.** Suite 1,484 green, lockfile and both dependency moves
fine, all ten deviations acceptable, Secret/redaction/normalisation/XML/abort/redirect behaviour verified.
1. **major** `http/rate-limiter.ts:30-32`: the pause loop re-reads `clock.now()` after sleeping; with the replay
   clock the designs prescribe (`sleep` resolves without advancing `now`) any 429/503 with a positive delay loops
   forever in microtasks (verified: 503 `Retry-After: 30` then 200 never reaches the second fetch). Fix: local
   cursor advanced by the sleep amount; instant-clock 503→200 test; optionally export `instantClock()`.
2. **minor** same loop + `token-bucket.ts:44,57`: a pause releases all queued waiters at once (burst violated
   after a pause); fix with 1.
3. **minor** `logging/redaction.ts:508-510,:22`: object keys are never scrubbed; `zip_code`/`postcode`/`latLng`
   keys pass. Folded into the fix pass.
4. **minor** `daily-budget-tracker.ts:66`, `http-client.ts:593`: budget `consume()` ignores the caller signal
   (a hung `onConsumed` survives abort); budget taken before the limiter wait and never refunded — safe and
   test-pinned; document in JSDoc (folded) and note for M1-06.
5. **minor** `http-client.ts:555-563`: Retry-After above the 120 s cap gives up without pausing the host, so
   the next request burns an attempt and budget; a 429 without Retry-After can retry at ~0 ms. → M1-12.
Follow-ups: M1-09 (`packages/db` still reads `process.env`), M1-11 (residual redaction), M1-12 (retry policy).

## Fix pass 3 (2026-09-27, opus; commits 719a1be, 6ae3b8f, e7224e3, ae52ff0)
Pause waits count their own slept time (no `clock.now()` re-read); `instantClock()` exported; new
`http-client.clocks.test.ts` proves 503→200 terminates on both the fixed-now replay clock and `instantClock()`
(the replay clock trips a 1,000-sleep guard on regression instead of hanging). Paused callers leave at bucket
spacing (`returnReservedTokens`). Log record keys scrubbed (same-text keys numbered); key list widened
(`zip_code`, `postcode`, `latLng`, `_`/`-` variants, compound keys). Budget JSDoc states the before-limiter,
no-refund, awaited-`onConsumed` contract. Suite 1,540 green. Design §3.7 note appended by the orchestrator.

Reviewer round 2 (opus, 2026-09-27): **APPROVE.** All four round-1 findings fixed (3,000 randomised virtual-clock
trials: 0 overruns, 0 departures during a pause, 0 out-of-order, 0 hangs; the 1,000-sleep guard lives only in the
unexported test helper). One new minor to fold in before merge: `redaction.ts:525-531` `firstFreeKey` is O(n²) in
same-text keys (11.7k address keys → 10.3 s). Nits: design note said "never releases a burst" (corrected: at most
`burst` callers leave together); a second redaction pass drops placeholder keys (document; production redacts once).
Follow-ups: M1-11 — location-key rule misses `zip5`, `zip4`, `zipPlus4`, `residentZip`, `postal`, `userLat`,
`homeLng`; M1-12 — return an aborted waiter's token; decide post-pause burst behaviour; round-1 finding 5.

Fold-in fix (2026-09-27, commit f6eaafe): `withDistinctKeys` numbers duplicates via a per-record
`Map<base, nextNumber>`; literal `(n)` keys and `__proto__` still handled; `redactLogRecord` JSDoc states
non-idempotence. Timing through the pino hook: 20k same-text keys 32.7 s → 45–52 ms. Suite 1,543 green.

## Log
- 2026-09-26 created; research folded from docs/research; moved to design.
- 2026-09-26 designer started; output expected at docs\/design\/M1-03-http-client.md.
- 2026-09-26 design delivered; moved to design-approval (gate 1).
- 2026-09-27 Dakota answered the open questions inline (lines starting 'a.'); design approved (gate 1).
- 2026-09-27 moved to implementation on branch card/M1-03-http-client.
- 2026-09-27 implementation complete (629 green); moved to testing (sonnet).
- 2026-09-27 tester round 1: AC 6 fails (2 redaction majors); looped back to implementation for a focused fix.
- 2026-09-27 redaction fix complete (1,302 green); moved to testing round 2 (sonnet, redaction fuzz).
- 2026-09-27 tester round 2: three redaction majors; looped back to implementation (fix pass 2). Orchestrator rule: after this pass, residual exotic encodings go to a follow-up card rather than blocking M1-03.
- 2026-09-27 fix pass 2 complete (1,484 green); moved to review (opus). Residual redaction hardening tracked on M1-11.
- 2026-09-27 reviewer round 1: REQUEST CHANGES (rate-limiter hang with replay clock); looped back for a fix pass; reviewer re-check follows directly since the fix carries its own tests.
- 2026-09-27 fix pass 3 complete (1,540 green); moved to review round 2 (opus).
- 2026-09-27 reviewer round 2: APPROVE with one fold-in minor (quadratic key dedup); tiny fix pass before gate 2.
- 2026-09-27 fold-in fix landed (1,543 green); moved to final-approval (gate 2).
- 2026-09-27 Dakota approved at gate 2; squash-merged to main; worktree removed; done.
