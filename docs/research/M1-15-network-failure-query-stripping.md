# M1-15 research: network-failure messages and query strings

Date: 2026-12-21. Node `v24.21.0` (`node --version`). Tags: `verified live` (I ran it), `from code` (read in this checkout), `from docs`. No external requests were made; experiments used loopback ports and a `.invalid` host with invented query values.

## 1. Summary

- Real undici (Node 24.21.0) never puts the path, query or fragment in a transport error. `error.message` is the constant `fetch failed` (or `terminated`); the cause names host:port or hostname only. verified live.
- The only place a URL query reaches errors today is the endpoint string, and `describeEndpoint` already drops it when `logQueryString` is false (`http-client.ts:193-195`). from code.
- Transport failures are caught in one place: `performAttempt` (`http-client.ts:~518-533`), which calls `describeNetworkFailure` (`:339-352`). The raw fetch error is kept as `cause` of `HttpRetryExhaustedError` (`:832-837`, `http-errors.ts:88`) with its whole chain untouched.
- `describeNetworkFailure` reads one cause level only (message plus `cause.message`, `cause.code`) and passes it through `scrubStreetAddresses`, which knows street addresses, not coordinate pairs or arbitrary query text. Result is stored in `attempts[].outcome.message`, in `HttpRetryExhaustedError.message` (via `describeAttemptOutcome`, `http-errors.ts:51`), and in `context.attempts`.
- The retry warn log (`http-client.ts:~852`) logs `outcome` (which has `.message`); the final failure is logged by geo with `err: error` (`run-lookup-command.ts:154-157`), serialised by `serializeError` with full `cause` chain and `stack`.
- `classifyFetchFailure` (`retry.ts:130-145`) treats only `TypeError` with message `fetch failed` or `terminated` as `network`. Any other thrown error from a transport is `unknown` and rethrown raw (`http-client.ts:~529-531`), never passing through `describeNetworkFailure`. A transport whose error message embeds the URL and is not one of those two messages therefore bypasses any stripping placed only in `describeNetworkFailure`. Flag.
- Redaction hook does not strip query strings generally (section 5). It scrubs street-address-shaped text and location-named keys only.
- `http-url.ts` (M2-18) has no redaction helper. The only existing query stripper is private `stripQueryAndFragment` in `http-client.ts:319-321` (splits on first `?` or `#`; raw only, no decoded handling).
- Other URL-embedding sites: `HttpFixtureMissingError` message embeds `url.href` in full (`http-errors.ts:278`, thrown from `fixtures.ts:173`); fixture files store `request.url: url.href` (`fixtures.ts:131`). Fixture transport only; not a production network path.

## 2. The shared HTTP client (from code, cited file:line in `packages/shared/src/http/`)

- `host-policy.ts:45` `readonly logQueryString: boolean;` with doc "false => endpoints (and redirect locations) in logs, errors and meta are origin + pathname only". Default `host-policy.ts:139` `logQueryString: false` (unregistered hosts too). Census geocoder `:191` false. congress.gov, govinfo, Open States etc. true (`:150-198`).
- Consumed at: `http-client.ts:775` (`describeEndpoint(GET, url, policy.logQueryString)`), `:706` and `:323-331` (`captureHeaders` strips query/fragment from `location` when false). Nowhere else.
- Catch site: `performAttempt` `http-client.ts:~500-540`: `catch (error)` -> `classifyFetchFailure` -> `timeout` | `network` (`describeNetworkFailure(error)`, result `{kind:'failure', outcome, error}`) | `aborted` (`HttpAbortedError({endpoint, cause: error})`) | `unknown` (throw raw).
- `describeNetworkFailure` (`:339-352`): `errorName`, `errorCode` = `cause.code`, `message = scrubStreetAddresses(cause ? "${error.message}: ${cause.message}" : error.message)`.
- Final throw: `HttpRetryExhaustedError({endpoint, reason:'max-attempts', attempts, cause: decision.cause})` (`:832-837`); `decision.cause = result.error`, the raw fetch error (`:690-695`). Message: `${endpoint} failed after N attempts (reason); last: network error CODE (message)` (`http-errors.ts:87`, `:51`). `context` carries `endpoint`, `attempts` (which include `outcome.message`).
- Other cause holders: `HttpAbortedError` cause = raw error or `signal.reason` (`http-client.ts:485,527,578,787`; `http-errors.ts:172-176`); `HttpFixtureInvalidError` (`http-errors.ts:296`). Abort/timeout paths: timeout outcome has no message (`{kind:'timeout', timeoutMs}`), but the timeout `DOMException` is not attached anywhere on the thrown error (decision cause is `result.error`, which for timeouts is the DOMException `Request timed out after N ms`, no URL).
- Error classes: `JustUsError` subclasses `HttpRetryExhaustedError`, `HttpAbortedError`, `HttpHostPausedError`, `HttpDailyBudgetExhaustedError`, `HttpStatusError`, `HttpSchemaError`, `HttpFixtureMissingError`, `HttpFixtureInvalidError`. Cause chain on a network failure: `HttpRetryExhaustedError` -> `TypeError('fetch failed')` -> undici/Node `Error` with `code`.

## 3. Undici experiment (verified live, 2026-12-21, Node v24.21.0)

Script: `/private/tmp/claude-501/s/943160150287/scratchpad/exp.mjs` (global `fetch`, URL `.../path?x=-86.1&y=39.7&address=1%20Main%20St&benchmark=B`, invented values). For each case I dumped the whole `.cause` chain and checked for `?`, `/path`, `x=`: none present in any case.

| Case | error.message | error.cause | code |
|---|---|---|---|
| ECONNREFUSED (closed loopback port) | `fetch failed` | `Error: connect ECONNREFUSED 127.0.0.1:49556` (errno -61, syscall connect, address, port) | `ECONNREFUSED` on cause |
| DNS (`nohost.invalid`) | `fetch failed` | `Error: getaddrinfo ENOTFOUND nohost.invalid` (hostname) | `ENOTFOUND` |
| ECONNRESET (server `resetAndDestroy` after request) | `fetch failed` | `Error: read ECONNRESET` | `ECONNRESET` |
| Server closes mid-body | `terminated` | `SocketError: other side closed` | `UND_ERR_SOCKET` |
| Body stall, aborted by our signal with `DOMException TimeoutError` | `Request timed out` (the reason itself, `code` 23) | none | none |
| Caller abort, default reason | `This operation was aborted` (`AbortError`, code 20) | none | none |

Not reproduced: undici's own `UND_ERR_BODY_TIMEOUT` / `HEADERS_TIMEOUT` (default 300 s) and TLS errors; they would be `fetch failed`/`terminated` with a cause naming no URL by the same construction, but this is not verified live. In the client the per-attempt timer (`timeoutMs`) aborts first.

Trimmed sample (ECONNREFUSED):
```json
[{"name":"TypeError","message":"fetch failed"},
 {"name":"Error","message":"connect ECONNREFUSED 127.0.0.1:49556","code":"ECONNREFUSED","errno":-61,"syscall":"connect","address":"127.0.0.1","port":49556}]
```

## 4. Existing tests and the M1-14 todo (from code)

- `packages/geo/src/command/lookup-fallback-reporting.acceptance.test.ts:886-888`:
  `it.todo('KNOWN RESIDUAL (design §5.1 item 8): a transport whose error message embeds the request URL would carry the point through the retry-exhausted message to stderr and the log; real undici names the host and port only, and the shared scrubber knows street addresses, not coordinate pairs')`.
  A sibling todo at `:883-885` (non-JSON body digest, M1-12 AC6) is a different case, not this card.
- Adjacent test at `:866-882` (`prints one line for a failure`): a transport rejecting `new Error("proxy refused the request\nfor ${url.search}")` is asserted to give stderr `lookup failed: proxy refused the request\n`; the comment at `:867-868` says the URL-bearing message "reaches the log". That `Error` (not `TypeError('fetch failed')`) is classified `unknown` and rethrown raw.
- Loopback pin: `packages/geo/src/census/transport-error-shape.acceptance.test.ts:86-121` ("the runtime's own connection error names the host and port, not the request"): real fetch to a freshly closed port, asserts no point/`?x=`/`&y=`/`benchmark=`/`coordinates?` anywhere in `describeThrown(thrown)`, `attempts[0].outcome` matches `{kind:'network', errorCode:'ECONNREFUSED'}`, and the text contains `127.0.0.1:${port}`. Skipped when loopback listen is denied.
- Existing unit-level tests for the privacy contract: `http-client.contract-and-privacy.acceptance.test.ts` (`:356` shows a `logQueryString:true` host's encoded address in the log line is not scrubbed), `http-client.retry.acceptance.test.ts:226` (Census-style host, no query in endpoint).
- Geo's stderr path prints only the first line of the failure message (`renderFailureText`, per the test at `:866`); the log record gets `err` with cause chain and stack.

## 5. Places in shared and geo where a URL could reach a message, log or cause (from code, `rg`)

Production (non-test) hits:
- `http-client.ts:194` `describeEndpoint` (query only if `includeQuery`).
- `http-client.ts:274` unsupported-protocol `TypeError` names `url.protocol` only.
- `http-client.ts:339-352` network message = `error.message` + one `cause.message`, scrubbed for street addresses only.
- `http-client.ts:832-837` raw fetch error as `cause`; `:485,527,578,787` raw errors as `HttpAbortedError` cause.
- `http-errors.ts:87,121,153,175,226,242,243,245` all interpolate `endpoint` (already policy-stripped) ; `:242` also `miss.location` (stripped by `captureHeaders` when false); `:245` a body preview (`BODY_PREVIEW_WITHHELD` for `captureBodyPreview:false`).
- `http-errors.ts:278` and `fixtures.ts:65,68,131,173,191,194`: `url.href` incl. query; fixture mode only.
- `geo/src/census/geocoder-client.ts:37,39,77-79,112-115` build the URL with `searchParams.append` (address, x, y); no string interpolation of the URL into errors found. No `request.url`, `.href` or `url.toString()` hits in `packages/geo/src` outside tests.
- Request URL is passed as a `URL` object to `fetchFunction(url, ...)` (`http-client.ts:~510`); a custom `fetch` is injectable (`createHttpClient({fetch})`), which is the seam a test transport uses.

`http-url.ts` (M2-18): exports `parseHttpUrl`, `parseOptionalHttpUrl`, `httpUrlSchema`, rejection types. Validates stored URLs; rejection objects carry scheme/host only. No query redaction helper.

## 6. Redaction hook today (from code, `packages/shared/src/logging/`)

- `create-logger.ts:118` `serializers: { err: serializeError }`; `hooks.streamWrite = redactSerializedLogLine` (JSDoc `:104-106`). `serializeError` (`:63-88`) emits `message`, `code`, `context` (for `JustUsError`), `stack`, and a `cause` chain up to `MAX_SERIALIZED_CAUSE_DEPTH`. `stack` repeats the message text.
- `redaction.ts`: `LOCATION_KEY_PATTERN` (`:27`) removes keys named like address/street/coordinates/latitude/longitude/lat/lng/zip etc.; `scrubStreetAddresses` (`:497`) removes street-address-shaped strings after decoding percent-encoding, `+`, `%uXXXX`, HTML refs; doc at `:491-493`: `?q=200%20W%20Washington%20St` loses the address and keeps the rest of the URL byte for byte. The pattern also has query-field breaks (`&city=`, `&zip=` etc., `:206-213`).
- Consequence: the hook does not strip query strings as such. A street address in a URL query in a log line is removed; a coordinate pair (`x=-86.1&y=39.7`) or any non-address parameter survives. So the log line is only protected for address-shaped text, not for the coordinates-path query, and the thrown error is not protected by the hook at all (its message goes to stderr first line and to `attempts`/`context`, which the hook scans only when logged).
- `describeNetworkFailure` also calls `scrubStreetAddresses` before storing (`:347`, comment: "attempt histories also end up in stored run errors").

## 7. Gaps and risks

- Stripping scope per AC: message, `cause` chain, log line. The cause chain is the raw fetch error (not a copy); `cause` message/stack are immutable-ish strings on foreign Error objects, so stripping them means replacing or wrapping the cause. Flag for design.
- `unknown`-classified errors (not `TypeError` `fetch failed`/`terminated`) are rethrown raw and never reach `describeNetworkFailure`; the existing `proxy refused the request\nfor ?...` test at `lookup-fallback-reporting...:866` is of that kind. AC2 says "a transport whose error message embeds the full URL"; which message shape the unit test uses determines whether the network path or the unknown path is covered. Open.
- `stack` strings contain the original message (and, in V8, may embed it for the cause); log serialisation includes `stack` for every link of the chain.
- Decoded form: the AC says "raw and percent-decoded". An error message may embed the query percent-decoded (e.g. a proxy reformatting) or re-encoded differently (`+` vs `%20`); a literal split-at-`?` handles only text that still contains `?`. Fragments of the query without the `?` (e.g. `x=-86.1`) would need matching against the request's actual `url.search` / `searchParams` values (raw and decoded).
- The timeout/abort `DOMException` reasons are client-created and carry no URL; a caller-supplied `signal.reason` is arbitrary and is attached as `HttpAbortedError.cause`.
- Only `host:port` leaks today (verified), so stripping is hardening. Port 5433 etc. is not sensitive.
- The loopback pin test is skipped in sandboxes that deny listen; its assertions would still be the real-undici guard.
- Hosts: only the Census geocoder and unregistered hosts have `logQueryString:false` in `DEFAULT_HOST_POLICIES`; unregistered hosts default to false, so any new host without a policy gets the stripping behaviour.

## 8. Open questions for the designer (not decided here)

1. Does the strip apply to errors the client classifies `unknown` (raw rethrow), or only to `network`?
2. Replace/wrap the raw `cause` chain with sanitised copies, or sanitise in place?
3. How to cover query text that appears without `?` (match against the request's raw and decoded `url.search` and parameter values)?
4. Where does the `stack` string fall under "the thrown error, its cause, or the log line"?
5. Should `HttpAbortedError` causes (arbitrary `signal.reason`) be in scope?
