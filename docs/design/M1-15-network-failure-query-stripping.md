# M1-15: Strip request query strings from network-failure errors for private hosts (design v0.1, 2026-12-21)

Status: **proposal, awaiting design approval (Gate 1).** Card: `kanban/cards/M1-15-network-failure-query-stripping.md`.
Research: `docs/research/M1-15-network-failure-query-stripping.md`. Depends on M1-12 (merged). Read with
`docs/design/M1-03-http-client.md` and `docs/design/M1-14-geocoder-benchmark-fallback.md` §5.1 item 8.
Packages: `packages/shared` (the change) and `packages/geo` (one test replaces an `it.todo`).

## 1. Context and scope

Today a transport error thrown inside `fetch` reaches callers unchanged. For a host with `logQueryString: false`
(the Census geocoder, and every unregistered host), the client already keeps the query out of everything it
builds itself: `endpoint`, redirect `location`, `meta`. The transport's own error text is the one thing it does not
control. Node 24.21's undici names only host:port (verified live in the research, and pinned by
`transport-error-shape.acceptance.test.ts`), so nothing leaks today. This card makes sure that a transport or proxy
that *does* put the URL in its message cannot carry an address or a coordinate pair into:

- the thrown error's `message`, `stack`, `context.attempts[].outcome.message`, or any link of its `cause` chain;
- the client's own `HTTP attempt failed; retrying` warn line;
- a caller's log line that logs the thrown error (`err: error`, which `serializeError` expands with `stack` and the
  `cause` chain).

Orchestrator decisions on the research's open questions, treated as given here:

1. Stripping applies on **every** failure path of a `logQueryString: false` host: `network`, `timeout`, `aborted`
   (`HttpAbortedError.cause`, including a caller's arbitrary `signal.reason`) and `unknown` (today rethrown raw).
2. The `cause` chain is **replaced with sanitised copies** that keep `name`, `code` and the sanitised `message`.
   Foreign Error objects are never mutated.
3. The strings removed ("secrets") are: the request's raw `search`, its percent-decoded form, and each parameter
   value, raw and decoded. Values shorter than 3 characters are skipped so messages are not shredded.
4. `stack` is in scope: the copy's `stack` is the original's with the same secrets removed.
5. The log line is protected because the sanitised error is what reaches the logger. The redaction hook does not
   change.

**Non-goals.**
- General query-string stripping in the log redaction hook (`redaction.ts`). Logs of `logQueryString: true` hosts
  stay as they are.
- Fixture mode: `HttpFixtureMissingError` embeds `url.href` (`http-errors.ts:278`), and fixture files store the
  full URL. That is test tooling, not a network path (§2.2 explains why it passes through unchanged).
- URL fragments. `fetch` never sends `#…`, the geocoder never builds one, and `describeEndpoint` already drops it.
- Changing how undici errors are classified (`classifyFetchFailure`). `unknown` errors are still rethrown and never
  retried; the only change is that a sanitised copy is rethrown.
- AggregateError's `errors` array (undici's happy-eyeballs wrapper). A copy carries `name`, `code`, `message`,
  `stack` and `cause` only, so `errors` is dropped. `serializeError` never emitted it anyway.

## 2. Module layout

| File | Purpose |
|---|---|
| `packages/shared/src/http/transport-error-sanitizer.ts` (new) | Pure. Collects a request's query secrets, strips them from text, and builds sanitised copies of thrown values and their cause chains. |
| `packages/shared/src/http/transport-error-sanitizer.test.ts` (new) | Exhaustive unit tests of the pure module. |
| `packages/shared/src/http/http-client.transport-error-query.test.ts` (new) | Client-level unit tests: an injected `fetch` whose error embeds the full URL, on the `network`, `unknown` and `aborted` paths, with captured log lines. |
| `packages/shared/src/http/http-client.ts` (edit) | `executeRequest` builds one per-request sanitiser; `performAttempt`, `abortable` and `acquireSlot`, and the loop-top abort, pass every failure through it. |
| `packages/geo/src/command/lookup-fallback-reporting.acceptance.test.ts` (edit) | The `it.todo` (design §5.1 item 8) becomes a passing test. The comment on the neighbouring multi-line test is updated. |
| `packages/geo/src/census/transport-error-shape.acceptance.test.ts` (edit, comment only) | The header says the transport's text is now also stripped by the client. The loopback pin stays as the live guard. |

Nothing is added to the `@just-us/shared` package index. The module is internal to `http/`, and tests import it by
relative path.

### 2.1 Where it hooks into `performAttempt`

Classification stays on the **raw** error, because `timeout` is recognised by identity (`error === timeoutReason`)
and `network` by `instanceof TypeError`. Sanitising happens right after classification:

```ts
} catch (error) {
  const failureKind = classifyFetchFailure(error, timeoutReason, callerSignal);
  switch (failureKind) {
    case 'timeout':
      return { kind: 'failure', outcome: Object.freeze({ kind: 'timeout', timeoutMs }), error: sanitizeFailure(error) };
    case 'network': {
      const sanitized = sanitizeFailure(error);
      // The outcome (attempts, retry-exhausted message, retry warn line) is built from the copy.
      return { kind: 'failure', outcome: describeNetworkFailure(sanitized), error: sanitized };
    }
    case 'aborted':
      throw new HttpAbortedError({ endpoint, cause: sanitizeFailure(error) });
    case 'unknown':
      // Our own typed errors keep their identity so callers' hasErrorCode / instanceof checks hold (§2.2).
      throw isJustUsError(error) ? error : sanitizeFailure(error);
    default:
      return assertNever(failureKind, 'Unhandled fetch failure kind');
  }
}
```

`performAttempt` receives `sanitizeFailure: (error: unknown) => unknown` as a new parameter. It is built once per
request in `executeRequest`:

```ts
const sanitizeFailure = createFailureSanitizer(url, policy);
```

The other three places that put a foreign value into `HttpAbortedError.cause` use the same function:
`abortable(...)` (budget wait and backoff sleep), `acquireSlot(...)` (limiter wait), and the loop-top
`signal.aborted` check (`cause: signal.reason`). `abortable` and `acquireSlot` take `sanitizeFailure` as a parameter.
They also rethrow non-abort errors raw (`throw error`), and those get the same JustUsError-or-copy rule as `unknown`.

`describeNetworkFailure` is unchanged. It reads the copy's `message`, `cause.message` and `cause.code`, then applies
`scrubStreetAddresses` as before. `decideAfterAttempt` already passes `result.error` through as `decision.cause`, so
`HttpRetryExhaustedError.cause` is the copy and needs no further change.

### 2.2 Why JustUsError instances thrown by the transport keep their identity

`replayFetch` throws `HttpFixtureMissingError` from inside `fetch`. Today that error is classified `unknown` and
reaches callers unchanged, and several geo, ingest and web tests assert on it by class or code. Replacing it with a
copy would break `hasErrorCode`. JustUsError messages and context are already bound by the base-class contract
("never URLs with sensitive query strings", `just-us-error.ts`). The one known exception is fixture-only and a
non-goal. So the rule is: **at the top level of a rethrow, a `JustUsError` keeps its identity. Inside a cause chain,
every link is copied, JustUsErrors included.** The client applies the rule (`isJustUsError` at the rethrow sites),
so the pure module needs no special case.

## 3. Public interfaces

```ts
// packages/shared/src/http/transport-error-sanitizer.ts
import type { HostPolicy } from './host-policy.js';

/** Replaces every query secret found in a transport error's text. Contains no `?` and no `=`. */
export const QUERY_WITHHELD_MARKER = '[query withheld]' as const;

/** Parameter values shorter than this are not treated as secrets (a `1` or `en` would shred messages). */
export const MIN_QUERY_VALUE_SECRET_LENGTH = 3;

/** Cause chains deeper than this are cut on copy (also how a cyclic `cause` terminates); matches the logger. */
export const MAX_SANITIZED_CAUSE_DEPTH = 8;

/**
 * A log-safe stand-in for a foreign error from a private host's transport: the original's `name`, string `code`
 * (e.g. `ECONNREFUSED`), message and stack with the query secrets removed, and a sanitised `cause`. Not a
 * JustUsError: its `code` is the runtime's, not one of ours.
 */
export class SanitizedTransportError extends Error {
  readonly code: string | undefined;

  constructor(input: {
    readonly name: string;
    readonly code: string | undefined;
    readonly message: string;
    /** Already sanitised; undefined means no cause. */
    readonly cause: unknown;
    /** Already sanitised. When the original had no string stack: `${name}: ${message}`, with no frames. */
    readonly stack: string;
  });
}

/**
 * The strings a transport error must not contain for `url`, longest first, deduplicated, never empty strings:
 * - `url.search` raw (`?x=-86.1&y=39.7`) and without its `?`;
 * - the same, percent-decoded with `+` read as a space (skipped if decoding throws URIError);
 * - for each parameter of length >= MIN_QUERY_VALUE_SECRET_LENGTH: the raw value as written in the search, the
 *   decoded value (URLSearchParams semantics), and `encodeURIComponent(decoded)` (the `%20` spelling, since
 *   URLSearchParams writes `+`).
 * Parameter names are not secrets. No query means [].
 */
export function collectQuerySecrets(url: URL): readonly string[];

/**
 * `text` with every case-insensitive occurrence of any secret replaced by QUERY_WITHHELD_MARKER. Longest secrets are
 * matched first, in one left-to-right pass (a single alternation of escaped literals, flags `gi`). Case-insensitive
 * because percent-escapes vary in case (`%2C` / `%2c`). With no secrets, `text` comes back unchanged.
 */
export function stripQuerySecrets(text: string, secrets: readonly string[]): string;

/**
 * Pure; never mutates `thrown` or any link of its chain.
 * - Error → SanitizedTransportError (name, string code, stripped message and stack, sanitised cause, recursively
 *   up to MAX_SANITIZED_CAUSE_DEPTH; a revisited link ends the chain);
 * - string → stripped string;
 * - other objects → SanitizedTransportError named 'NonError' with the stripped String(value) (Object.prototype
 *   toString fallback, as in serializeError);
 * - undefined, null, number, boolean, bigint, symbol → returned as is (they cannot carry a query).
 * With no secrets, every value comes back by reference (nothing to hide, nothing copied).
 */
export function sanitizeThrownValue(thrown: unknown, secrets: readonly string[]): unknown;

/**
 * The per-request sanitiser the client uses: the identity function when `policy.logQueryString` is true or the
 * URL has no query, else `(thrown) => sanitizeThrownValue(thrown, collectQuerySecrets(url))` with the secrets
 * collected once.
 */
export function createFailureSanitizer(
  url: URL,
  policy: Pick<HostPolicy, 'logQueryString'>,
): (thrown: unknown) => unknown;
```

Internal helpers (not exported): `escapeRegExpLiteral(text): string` (the `lib` is ES2023, so there is no
`RegExp.escape`), `safePercentDecode(text): string | null`, `readStringCode(error): string | undefined`.

A secret can never be the empty string, and `QUERY_WITHHELD_MARKER` contains no `?`, so after stripping no text
from the query follows a `?` that came from the request. Each error is sanitised exactly once, on its way out of
the client, so idempotence under repeated application is not required.

## 4. Data flow

Main path, Census host (`logQueryString: false`), a transport whose error message embeds `url.href`:

1. `executeRequest` resolves the host policy and builds `endpoint` (origin + pathname, as today) and
   `sanitizeFailure = createFailureSanitizer(url, policy)`. Secrets are collected once.
2. `performAttempt` calls `fetch`, which rejects. `classifyFetchFailure(rawError, …)` decides the kind.
3. `network`: `sanitized = sanitizeFailure(rawError)`. That is `SanitizedTransportError{name:'TypeError',
   message:'fetch failed', cause: SanitizedTransportError{name:'Error', code:'ECONNREFUSED', message:'connect
   ECONNREFUSED … [query withheld]'}}`. `describeNetworkFailure(sanitized)` builds the outcome from the copy.
4. Retry: the warn line logs that outcome. Final attempt: `HttpRetryExhaustedError({…, attempts, cause: sanitized})`.
   Its message (`… last: network error ECONNREFUSED (fetch failed: connect ECONNREFUSED … [query withheld])`),
   `context.attempts` and `cause` chain are all free of the query.
5. geo's `runLookupCommand` logs `err: error`. `serializeError` walks the sanitised chain, and every `stack` is a
   stripped one. stderr gets the first line of the message, which is clean.

`unknown` path (e.g. `new Error('proxy refused the request\nfor ' + url.search)`): step 3 instead throws
`sanitizeFailure(rawError)`, a `SanitizedTransportError` named `Error` with the stripped message. It is not retried,
as today.

`aborted` path: the `HttpAbortedError` cause is the sanitised copy of the raw error or `signal.reason`.

`logQueryString: true` hosts (congress.gov, govinfo, Open States, senate.gov): `sanitizeFailure` is the identity, so
behaviour is byte-for-byte as today, raw error objects included.

There is no `--since` or incremental aspect.

## 5. Error taxonomy

- **No new error codes and no new JustUsError subclass.** `HttpRetryExhaustedError`, `HttpAbortedError` and their
  codes are unchanged. Only their `cause` (and, for `network`, `attempts[].outcome.message`) differ, and only for
  `logQueryString: false` hosts.
- `SanitizedTransportError` is a plain `Error` subclass. It keeps the foreign runtime `code`
  (`ECONNREFUSED`, `UND_ERR_SOCKET`). It is deliberately not a JustUsError, so `isJustUsError` / `hasErrorCode` never
  mistake a runtime failure for one of ours.
- `unknown`-path behaviour: still thrown (a programmer error or impossible state, never retried, never a typed
  result). For private hosts the thrown value is the sanitised copy. `instanceof TypeError` and other foreign-class
  checks on it no longer hold. Nothing in `packages/` checks them on errors leaving the client (verified with `rg`).
  JustUsErrors keep their identity (§2.2).
- The sanitiser never throws for any input. `String(value)` failures fall back to `Object.prototype.toString`, and
  URIError from decoding means the decoded form is skipped.

## 6. Idempotency, rate limits, and retries

- Pure, synchronous and allocation-only. It sends no requests, uses no rate-limit tokens, and does not change retry
  decisions, because classification runs on the raw error before sanitising.
- Re-running a request gives the same sanitised output for the same transport error (a deterministic function of
  the URL and the error).
- Cost is bounded: the secret count is linear in the number of query parameters, and stripping is one regex pass
  per string in a chain of at most 8 links.

## 7. Configuration

None. The behaviour follows the existing `HostPolicy.logQueryString` (default `false` for unregistered hosts,
`host-policy.ts:139`). The policy's JSDoc gains: "… and, for transport errors, query values are stripped from the
thrown error, its cause chain and stack (M1-15)." No env vars and no CLI flags.

## 8. Test plan

No new recorded fixtures. Transport errors are synthesised in the shapes the research recorded live (§3: outer
`TypeError('fetch failed')` with an `Error` cause carrying `code`), with the URL added to the text. The geo test
reuses the existing recorded cascade fixtures (`loadCascadeRecordings`). Query values in the shared tests are
invented (`x=-86.1581`, `y=39.7684`, `address=200 Example Ave`, `benchmark=Public_AR_Current`).

| Acceptance criterion | Test | Tier | File |
|---|---|---|---|
| AC1: strips the query, raw and decoded, from every network-failure message and cause chain for `logQueryString: false` | `collectQuerySecrets`: no query → `[]`; raw and `?`-less search; decoded search with `+` read as a space; per-value raw, decoded and `%20` forms; values < 3 chars skipped; malformed `%E0%A4` → raw only, no throw; deduplicated, longest first | unit | `transport-error-sanitizer.test.ts` |
| AC1 | `stripQuerySecrets`: full href; search only; `?`-less fragment `x=-86.1581&y=39.7684`; decoded address; `%2c` vs `%2C`; overlapping secrets (longest wins); no secrets → same string | unit | same |
| AC1 | `sanitizeThrownValue`: copies name, code, message, stack (stack stripped); recursive cause; cyclic cause ends; depth cap at 8; string and object and primitive inputs; frozen original not mutated (no throw, deep-equal before and after); no secrets → same reference; AggregateError → copy without `errors` | unit | same |
| AC1 | `createFailureSanitizer`: identity for `logQueryString: true` (returns the same object); identity for a URL with no query | unit | same |
| AC1, AC2 | **network path**: injected `fetch` rejects with `TypeError('fetch failed', {cause: Object.assign(new Error('connect ECONNREFUSED via proxy ' + url.href), {code:'ECONNREFUSED'})})` on every attempt against `geocoding.geo.census.gov`. Assert on `HttpRetryExhaustedError`: `message`, `attempts[*].outcome.message`, `JSON.stringify(serializeError(thrown))` (all `stack`s and causes), every captured log line (retry warn plus a caller-style `logger.error({err})`): no secret from §3 appears, no request text follows a `?`, `[query withheld]` appears, and `errorCode` is still `ECONNREFUSED` with `errorName` `TypeError` | unit (fake fetch, virtual clock, capturing destination) | `http-client.transport-error-query.test.ts` |
| AC1, AC2 | **unknown path**: `fetch` rejects with `new Error('proxy refused the request\nfor ' + url.href)`, then (each) with `decodeURIComponent(url.search)` in the message, and with the `?`-less query. Thrown value is a `SanitizedTransportError` named `Error`; same leak assertions on message, stack and log line; first line `proxy refused the request` intact; not retried (one fetch call) | unit | same |
| AC1 | **aborted path**: caller aborts with `reason = new Error('cancelled ' + url.href)`. `HttpAbortedError.cause` is sanitised; code `HTTP_ABORTED` unchanged | unit | same |
| AC1 (scope guard) | same transports against a `logQueryString: true` host: `HttpRetryExhaustedError.cause` is the **same** raw object (`toBe`), and the unknown-path error is rethrown by reference | unit | same |
| AC1 (§2.2) | transport throwing `HttpFixtureMissingError` on the Census host: rethrown by reference (`toBe`), `hasErrorCode(..., HTTP_FIXTURE_MISSING)` | unit | same |
| AC3: M1-14's `it.todo` becomes a passing test | Replace the todo with `it('a transport whose error message embeds the request URL leaks nothing to stdout, stderr or the log')`. For both `fallbackLocations` and `pointGeographies`: (a) `inOrder` of two network-shaped rejections whose cause message embeds `url.href`; (b) one unknown-shaped `new Error('proxy refused …\nfor ' + url.href)`. Assert `run.code === failure` and `expectNoLocationInAnyChannel(run)`, which already covers stdout, stderr and the log records. Update the comment of the neighbouring "prints one line" test, which still says the URL "reaches the log". | acceptance (no I/O) | `lookup-fallback-reporting.acceptance.test.ts` |
| regression | existing `transport-error-shape.acceptance.test.ts` loopback pin, the `http-client.*` suites, and the geo cascade suites pass unchanged | existing | — |

## 9. Alternatives considered

- **Strip only in `describeNetworkFailure`.** It misses the `unknown` path (the existing geo test's shape), the
  `cause` chain, and `stack`, so it fails the decisions and AC2.
- **Mutate the foreign error in place** (rewrite `message`, `stack`, `cause`). This was rejected by decision 2.
  `message` can be non-writable on some host objects, and mutating an object the runtime may reuse is a hidden
  side effect.
- **Generic query stripping in the log redaction hook.** It protects only the log line, not the thrown error,
  `attempts` (stored in run errors) or stderr. It would also strip query strings we deliberately log for public
  hosts (`contract-and-privacy` test at `:356`).
- **Wrap the error (new error whose `cause` is the original)** instead of copying. That keeps the leak one level
  down.
- **Regex "everything after `?` up to whitespace".** It misses decoded echoes and `?`-less fragments, and would cut
  unrelated `?` in proxy prose. Matching the request's own secrets is precise and covers both forms. It is used
  alone rather than combined.
- **Make `SanitizedTransportError` a JustUsError with a new code.** That would make runtime failures look like our
  typed errors to `hasErrorCode`, and needs a code nobody branches on.

## 10. Open questions for Dakota

None. The research's five questions were answered by the orchestrator (§1). The two judgement calls made here are
flagged in case you disagree: JustUsErrors thrown by a transport keep their identity at the top level (§2.2), and
public parameter values ≥ 3 characters, such as `benchmark=Public_AR_Current`, are also withheld from private-host
transport errors (over-stripping is harmless).

## Amendments at fix pass (2026-12-21)

1. Partly decoded echoes: every text (`message`, `stack`, `name`, `code`, thrown strings) is first stripped of the raw secrets, then normalised (`+` as space, two tolerant percent-decoding rounds) and stripped again. The copy carries the normalised text only when that second pass removed a secret. `name` and string `code` are stripped like `message`.
2. Hostile thrown values: classification is wrapped, so a throw during it classifies as `unknown`. Every property read in the sanitiser is guarded. An unreadable `message` becomes `transport error (unreadable)` with a frameless stack.
3. A `JustUsError` thrown by the transport keeps its identity, but its `cause` is replaced by the sanitised chain. Mutating it is acceptable because it is our own class, built for this request. When `cause` is not configurable, a clone with the same prototype and own properties is thrown instead (class and code kept, identity not).
4. Prefix rule: in every text, raw and escape-normalised, an occurrence of the request's path followed by `?` has everything from the `?` to the next whitespace, quote, `)` or `>` replaced by `[query withheld]`. The `?` is withheld too, as when a whole raw search is stripped, so no `path?` remains for the geo leak scans to flag. This catches truncated echoes such as `…?address=200+Exam…` that match no whole secret.
