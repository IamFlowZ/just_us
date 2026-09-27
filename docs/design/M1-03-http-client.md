# M1-03 design — shared HTTP client, env config, logger, error base (v0.1 — 2026-09-26)

Status: **proposal, awaiting design approval (Gate 1).** Card: `kanban/cards/M1-03-http-client.md`.
Package: `packages/shared`. Read with `CLAUDE.md` (conventions) and `docs/plan/milestone-1.md`
(tooling table: native `fetch` + in-house limiter/retry, zod, pino, fast-xml-parser).

## 1. Context and scope

M1-03 is the layer every source client in M1-04 to M1-07 stands on. It delivers, in `@just-us/shared`:

1. **Env config** — one zod schema for `DATABASE_URL`, `TEST_DATABASE_URL`, `CONGRESS_API_KEY`,
   `OPENSTATES_API_KEY`, `ANTHROPIC_API_KEY`, `LOG_LEVEL`; `loadEnv()` parses once at startup and
   throws listing every problem. Secrets are wrapped in an opaque `Secret` whose value is reachable only
   through `reveal()`; JSON, template literals and `util.inspect` all print a placeholder.
2. **Error base** — `JustUsError` with a stable `code` (an `as const` registry), optional `cause`,
   frozen `context`; and a five-function `Result<T, E>`.
3. **Logger** — a pino factory (level from env, pretty when stdout is a TTY) with a redaction layer
   that runs on the final serialised line, so it covers child bindings, error messages and stacks.
4. **HttpClient** — GET-only, per-host token bucket with an optional daily budget, retries with
   exponential backoff and full jitter honouring `Retry-After`, per-attempt timeouts, `If-Modified-Since`
   / `If-None-Match`, `redirect: 'manual'`, zod-parsed JSON / XML / text / bytes helpers with response
   metadata (status, header subset, fetchedAt, sha256), and record / replay fetch decorators for fixtures.

Facts the design relies on, **verified today on Node 24.21 / pino 10.3.1 / fast-xml-parser 5.11.1 /
zod 4.6.5** with throwaway scripts against a local HTTP server (nothing written to the repo):

- `fetch(url, { redirect: 'manual' })` returns the real 3xx response (`status: 302`, `type: 'basic'`,
  `Location` readable). This is what lets senate.gov's redirect-to-HTML become a typed not-found.
- A 304 passes through with its `ETag` / `Last-Modified` headers; `Response.prototype.bytes()` exists.
- `new Response(null, { status: 304 })` and `new Response(null, { status: 302, headers })` construct
  fine; `new Response('body', { status: 304 })` throws — replayed fixtures for bodiless statuses use `null`.
- Aborting an `AbortController` with a `DOMException('…', 'TimeoutError')` reason makes `fetch` reject
  with **that same object**, so timeouts are classified by identity, not by message sniffing.
- Network failures are `TypeError('fetch failed')` with `cause.code` sometimes present (`ENOTFOUND`)
  and sometimes not (connection refused) — classification cannot depend on `cause.code`.
- pino: `hooks.logMethod` and `formatters.log` see only the per-call merge object; **child bindings
  bypass both** (`logger.child({ address })` leaked). The built-in `redact` option misses deep paths
  (`deep.deeper.address` leaked). `hooks.streamWrite(line)` sees the fully serialised record (bindings,
  `err`, `msg`) and runs before pino-pretty. Serializers run after `formatters.log`.
- fast-xml-parser: repeated elements become arrays only when >1 unless `isArray(name, jpath)` says so
  (jpath is dotted, e.g. `roll_call_vote.members.member`); `parseTagValue: false` preserves `"00001"`;
  mixed content such as `<question>On the Nomination <b>PN999-1</b></question>` becomes
  `{ b: 'PN999-1', '#text': 'On the Nomination' }`; `ignoreDeclaration: true` drops the `?xml` node.
- zod 4: `z.url({ protocol: /^postgres(ql)?$/ })`, `z.preprocess`, `.transform(...).optional()` and
  `.default()` behave as used below; issues carry `path: PropertyKey[]`, `code`, `message`.

HTTP behaviours per source that the client must absorb (from `docs/research/*.md`):

| Source | Behaviour the client handles |
|---|---|
| Congress.gov / GovInfo (api.data.gov) | key via `X-Api-Key` header (keeps URLs and fixture keys clean); 5,000/hr and 36,000/hr per key; 429 `OVER_RATE_LIMIT`; `x-ratelimit-remaining` header; default format is XML so `format=json` is mandatory — a forgotten parameter yields 200 XML `<api-root>` (typed `unexpected-content`); GovInfo returns `503` + `Retry-After: 30` while packages are generated; GovInfo `/htm` is `text/html` by design (fetched with `getText`); `pagination.next` contains an unencoded space (callers build `URL`s locally; `new URL()` encodes) |
| senate.gov LIS XML | `text/xml`; menu supports `If-Modified-Since` → 304 (`If-None-Match` is ignored); absence is a 301/302 to an HTML page, never 404; gzip; no published limit (≤ 2 req/s, identifying User-Agent) |
| Open States v3 | `X-API-KEY` header; 403 no key, 401 bad key; 429 with **no `Retry-After`**; default tier 10/min + 250/day resetting 00:00 UTC; `per_page` 20 → multi-MB pages (longer timeout) |
| Census Geocoder | no key; `format=json` mandatory (else HTML); 400 JSON for validation errors; ~0.3 s, tail 1.2 s; **the address is in the query string**, so the client must never log query strings for this host |
| clerk.house.gov | `text/xml`, real 404 for not-yet-published rolls |

**Non-goals.** No POST/PUT (all sources are read-only). No response caching (Congress.gov's 30-minute edge cache
is respected by scheduling, not by the client). No cross-process persistence of the Open States daily counter
(open question 3). No body-size cap. No CLI in this package. No changes to `packages/db`.

### Schema changes

None. Nothing in `docs/design/schema.md` is touched.

### Dependency changes (no new packages)

- `fast-xml-parser ^5.11.1`: **add** to `packages/shared/package.json` `dependencies` (the XML helper lives
  here), **remove** from `packages/ingest/package.json` (ingest receives parsed objects; `parseXml` is
  exported for anything else). Same version, already hoisted → lockfile content unchanged.
- `pino-pretty ^13.1.3`: **move** from `devDependencies` to `dependencies` in `packages/shared`. It is used
  synchronously (`pinoPretty({ sync: true })`) when stdout is a TTY; a static import from a
  devDependency would break a production `npm ci --omit=dev`. Alternative (dynamic import, async
  `createLogger`) is in §10.

## 2. Module layout

All under `packages/shared/src/`. Tests are colocated `*.test.ts` (unit, no I/O). No integration tests.

```
index.ts                          public surface (re-exports below; keeps `assertNever`)
result.ts                         Result<T, E>: ok, err, isOk, isErr, unwrapOrThrow
errors/just-us-error.ts           JustUsError base, SHARED_ERROR_CODES registry, isJustUsError, hasErrorCode
env/secret.ts                     Secret<Label> opaque holder: createSecret, isSecret
env/env-schema.ts                 envSchema (zod) and the derived Env type
env/load-env.ts                   loadEnv(), EnvValidationError, EnvIssue
logging/log-level.ts              LOG_LEVELS as const, LogLevel
logging/redaction.ts              STREET_ADDRESS_PATTERN, LOCATION_KEY_PATTERN, redactLogRecord, redactSerializedLogLine
logging/create-logger.ts          createLogger(), serializeError, Logger type re-export
http/clock.ts                     Clock { now, sleep }, systemClock
http/host-policy.ts               HostPolicy, RateLimitPolicy, RetryPolicy, KNOWN_HOSTS, DEFAULT_HOST_POLICIES, perSecond/perMinute/perHour
http/token-bucket.ts              pure token bucket: createTokenBucketState, takeToken, pauseTokenBucket
http/rate-limiter.ts              createRateLimiter(policy, clock): acquire(), pauseUntil()
http/daily-budget.ts              pure UTC-day counter: takeFromDailyBudget, utcDayKey, nextUtcMidnight
http/retry.ts                     classifyStatus, parseRetryAfterMs, computeBackoffDelayMs, classifyFetchFailure
http/http-types.ts                HttpResponseMeta, HttpSuccess, HttpMiss, HttpResult, CAPTURED_RESPONSE_HEADERS, FetchFunction
http/http-errors.ts               HttpAttempt, HttpRetryExhaustedError, HttpStatusError, HttpAbortedError, HttpDailyBudgetExhaustedError, HttpSchemaMismatchError, HttpMissError, HttpFixtureMissingError
http/response-body.ts             readBody (bytes + sha256), decode helpers, HTML sniffing, bodyPreview
http/xml.ts                       parseXml (fast-xml-parser), XmlParseOptions, xmlTextContent
http/http-client.ts               createHttpClient(), requireHttpSuccess(), describeEndpoint()
http/fixtures.ts                  recordedExchangeSchema, fixtureFileName, recordingFetch, replayFetch
```

The client → mapper → loader → command layering does not apply inside `shared`; `shared` is what the
`client` layer of `ingest` and `geo` is built from.

## 3. Public interfaces

Real TypeScript, written against the installed versions. `.js` relative imports, `readonly` by default,
explicit return types on exports, no `enum`, no parameter properties.

### 3.1 Secret and env

```ts
// env/secret.ts
import { inspect } from 'node:util';

/**
 * Opaque holder for a sensitive string (API key, connection string). The value is reachable only
 * through reveal(); JSON.stringify, template literals and util.inspect all yield a placeholder, so a
 * Secret that lands in a log line or an error context cannot leak its value.
 */
export interface Secret<Label extends string = string> {
  readonly label: Label;
  readonly reveal: () => string;
  readonly toJSON: () => string;
  readonly toString: () => string;
  readonly [inspect.custom]: () => string;
}

export function createSecret<Label extends string>(label: Label, value: string): Secret<Label> {
  const placeholder = `[redacted ${label}]`;
  return Object.freeze({
    label,
    reveal: (): string => value,
    toJSON: (): string => placeholder,
    toString: (): string => placeholder,
    [inspect.custom]: (): string => placeholder,
  });
}

export function isSecret(value: unknown): value is Secret;
```

```ts
// env/env-schema.ts
import { z } from 'zod';
import { LOG_LEVELS } from '../logging/log-level.js';
import { createSecret } from './secret.js';

/** `just` loads .env, so unset keys arrive as '' (see .env.example); blank means absent. */
const blankToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// URL' });

const secretString = <Label extends string>(label: Label) =>
  z.string().min(1, 'must not be empty').transform((value) => createSecret(label, value));

export const envSchema = z.object({
  DATABASE_URL: postgresUrl.transform((value) => createSecret('DATABASE_URL', value)),
  TEST_DATABASE_URL: z.preprocess(
    blankToUndefined,
    postgresUrl.transform((value) => createSecret('TEST_DATABASE_URL', value)).optional(),
  ),
  CONGRESS_API_KEY: secretString('CONGRESS_API_KEY'),
  OPENSTATES_API_KEY: secretString('OPENSTATES_API_KEY'),
  ANTHROPIC_API_KEY: z.preprocess(blankToUndefined, secretString('ANTHROPIC_API_KEY').optional()),
  LOG_LEVEL: z.preprocess(blankToUndefined, z.enum(LOG_LEVELS).default('info')),
});

/** { DATABASE_URL: Secret<'DATABASE_URL'>; TEST_DATABASE_URL?: Secret | undefined; …; LOG_LEVEL: LogLevel } */
export type Env = Readonly<z.output<typeof envSchema>>;
```

```ts
// env/load-env.ts
import { JustUsError, SHARED_ERROR_CODES } from '../errors/just-us-error.js';
import { type Env, envSchema } from './env-schema.js';

export interface EnvIssue {
  readonly variable: string;
  readonly problem: string; // 'missing' when unset, otherwise the zod message
}

export class EnvValidationError extends JustUsError<typeof SHARED_ERROR_CODES.ENV_INVALID> {
  readonly issues: readonly EnvIssue[];

  constructor(issues: readonly EnvIssue[]) {
    super({
      code: SHARED_ERROR_CODES.ENV_INVALID,
      message: formatEnvIssues(issues),
      context: { variables: issues.map((issue) => issue.variable) },
    });
    this.issues = issues;
  }
}

/**
 * Parses process.env (or an injected source) once at startup. Throws EnvValidationError naming every
 * missing or invalid variable; never returns a partial Env. Unknown variables are ignored.
 */
export function loadEnv(source: Readonly<Record<string, string | undefined>> = process.env): Env;

// Message shape (one line per issue, deterministic order = schema order):
//   Invalid environment (3 problems). Copy .env.example to .env and fill in:
//     - DATABASE_URL: must be a postgres:// URL
//     - OPENSTATES_API_KEY: missing
//     - LOG_LEVEL: Invalid option: expected one of "fatal"|"error"|"warn"|"info"|"debug"|"trace"|"silent"
```

### 3.2 Error base

```ts
// errors/just-us-error.ts
export const SHARED_ERROR_CODES = {
  ENV_INVALID: 'ENV_INVALID',
  HTTP_STATUS: 'HTTP_STATUS',
  HTTP_RETRY_EXHAUSTED: 'HTTP_RETRY_EXHAUSTED',
  HTTP_ABORTED: 'HTTP_ABORTED',
  HTTP_DAILY_BUDGET_EXHAUSTED: 'HTTP_DAILY_BUDGET_EXHAUSTED',
  HTTP_SCHEMA_MISMATCH: 'HTTP_SCHEMA_MISMATCH',
  HTTP_UNEXPECTED_MISS: 'HTTP_UNEXPECTED_MISS',
  HTTP_FIXTURE_MISSING: 'HTTP_FIXTURE_MISSING',
} as const;
export type SharedErrorCode = (typeof SHARED_ERROR_CODES)[keyof typeof SHARED_ERROR_CODES];

export interface JustUsErrorOptions<Code extends string> {
  readonly code: Code;
  readonly message: string;
  readonly cause?: unknown;
  /** Log-safe detail. Never addresses, coordinates, keys, or URLs with query strings. */
  readonly context?: Readonly<Record<string, unknown>>;
}

export class JustUsError<Code extends string = string> extends Error {
  readonly code: Code;
  readonly context: Readonly<Record<string, unknown>>;

  constructor(options: JustUsErrorOptions<Code>) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.code = options.code;
    this.context = Object.freeze({ ...options.context });
  }
}

export function isJustUsError(value: unknown): value is JustUsError;
export function hasErrorCode<Code extends string>(value: unknown, code: Code): value is JustUsError<Code>;
```

Other packages extend the same way, with a package prefix so codes stay globally unique and greppable:

```ts
// e.g. packages/ingest/src/errors.ts (illustration for M1-04..06, not part of this card)
export const INGEST_ERROR_CODES = { INGEST_SESSION_NOT_FOUND: 'INGEST_SESSION_NOT_FOUND' } as const;
export class SessionNotFoundError extends JustUsError<typeof INGEST_ERROR_CODES.INGEST_SESSION_NOT_FOUND> { … }
```

### 3.3 Result

```ts
// result.ts
export interface Ok<T> { readonly ok: true; readonly value: T }
export interface Err<E> { readonly ok: false; readonly error: E }
export type Result<T, E> = Ok<T> | Err<E>;

export function ok<T>(value: T): Ok<T>;
export function err<E>(error: E): Err<E>;
export function isOk<T, E>(result: Result<T, E>): result is Ok<T>;
export function isErr<T, E>(result: Result<T, E>): result is Err<E>;

/** For call sites where the Err case is a programmer error or has already been ruled out. */
export function unwrapOrThrow<T, E extends Error>(result: Result<T, E>): T;
export function unwrapOrThrow<T, E>(result: Result<T, E>, toError: (error: E) => Error): T;
```

That is the whole helper. No `map`/`andThen` until a card needs them.

### 3.4 Logger and redaction

```ts
// logging/log-level.ts
export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
```

```ts
// logging/redaction.ts
export const REDACTED_ADDRESS_PLACEHOLDER = '[redacted-address]' as const;

/** Keys removed wholesale (case-insensitive): anything containing address/street, plus exact location keys. */
export const LOCATION_KEY_PATTERN: RegExp =
  /address|street|^(?:lat|lng|lon|latitude|longitude|coordinates|coords|geometry|zip|zipcode|postal_?code)$/i;

const STREET_SUFFIXES =
  'St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Ct|Court|Cir|Circle|Way|Pl|Place|Ter|Terrace|Trl|Trail|Pkwy|Parkway|Hwy|Highway|Pike';

/**
 * A US street address anywhere in a string: house number (optional letter), optional direction,
 * one to four name words, a street-type suffix, optional unit, and an optional ", City, ST 12345" tail so
 * the whole line goes, not just the street; or a PO Box. Deliberately greedy: a false positive costs a
 * log field, a false negative leaks a resident's address.
 */
export const STREET_ADDRESS_PATTERN: RegExp = new RegExp(
  String.raw`\b\d{1,6}[A-Za-z]?\s+(?:(?:[NSEW]|North|South|East|West)\.?\s+)?(?:[A-Za-z0-9'.-]+\s+){1,4}(?:${STREET_SUFFIXES})\b\.?` +
    String.raw`(?:,?\s+(?:Apt|Suite|Ste|Unit|#)\s*[\w-]+)?(?:\s*,\s*[A-Za-z][A-Za-z .'-]*){0,2}(?:\s*,?\s*\d{5}(?:-\d{4})?)?` +
    String.raw`|\bP\.?\s?O\.?\s+Box\s+\d+(?:\s*,\s*[A-Za-z][A-Za-z .'-]*){0,2}(?:\s*,?\s*\d{5}(?:-\d{4})?)?`,
  'gi',
);

export function isLocationKey(key: string): boolean;
/** Replaces every match (not the whole string) so stacks and messages keep their useful remainder. */
export function scrubStreetAddresses(text: string): string;
/** Pure. Drops location keys at any depth, scrubs every string, recurses arrays; depth capped at 16. */
export function redactLogRecord(value: unknown): unknown;
/** pino hooks.streamWrite: JSON.parse → redactLogRecord → JSON.stringify + '\n'. Unparseable input falls back to scrubStreetAddresses(line). */
export function redactSerializedLogLine(line: string): string;
```

Pattern test vectors (all from the research docs, i.e. real strings the system will see):

| Must redact | Must keep |
|---|---|
| `200 W Washington St, Indianapolis, IN 46204` (whole string → placeholder) | `119th Congress` |
| `200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204` (Census echo, upper case) | `HB 1032 - Smaltz - 3rd Reading` |
| `resolving 2405 N Wells St, Fort Wayne` (mid-sentence; only the address part replaced) | `Roll Call 28: Bill Passed` |
| `100 MAIN ST, NASHVILLE, IN, 47448` (directional dropped by Census) | `vote_menu_119_2.xml`, `S391`, `IN-CD-07` |
| `101 w ohio st` (lower case, no tail) | `2026-09-26T00:00:00Z`, `5000 requests per hour` |
| `PO Box 7083, Indianapolis, IN 46207` | `On the Cloture Motion S.Amdt. 4308 to H.R. 6644` |
| `303 Hart Senate Office Building` is **not** matched (no suffix) — covered by the `address` key rule where it appears (`addressInformation`, `<address>`) | `Indianapolis, IN 46204` alone (city/ZIP without a street is not redacted by the pattern; callers must not log raw user input — redaction is the safety net, not the control) |

```ts
// logging/create-logger.ts
import pino, { type DestinationStream, type Logger } from 'pino';
export type { Logger } from 'pino';

export interface CreateLoggerOptions {
  readonly level?: LogLevel;                 // default 'info'; CLIs pass env.LOG_LEVEL
  readonly pretty?: boolean;                 // default process.stdout.isTTY === true
  readonly destination?: DestinationStream;  // tests pass an in-memory stream; wins over `pretty`
  readonly bindings?: Readonly<Record<string, unknown>>; // e.g. { component: 'ingest' }
}

/**
 * pino with: numeric levels (pino default, pino-pretty friendly), ISO timestamps, base: null (no
 * pid/hostname in single-process CLIs), serializers.err = serializeError, and
 * hooks.streamWrite = redactSerializedLogLine — the one place that sees bindings, msg and err together.
 * Pretty mode uses pinoPretty({ sync: true, colorize: true }); JSON mode uses pino.destination({ dest: 1, sync: true }).
 */
export function createLogger(options?: CreateLoggerOptions): Logger;

export interface SerializedError {
  readonly type: string;
  readonly message: string;
  readonly code?: string;
  readonly context?: Readonly<Record<string, unknown>>;
  readonly stack?: string;
  readonly cause?: SerializedError;
}
/** JustUsError → { type, message, code, context, stack, cause }, Error → { type, message, stack, cause }, other → { type: 'non-error', message: String(value) }. */
export function serializeError(error: unknown): SerializedError;
```

### 3.5 Clock

```ts
// http/clock.ts
export interface Clock {
  readonly now: () => number;                                       // epoch ms
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>; // rejects with signal.reason on abort
}
/** Date.now + the *global* setTimeout (looked up at call time), so vi.useFakeTimers() controls it. */
export const systemClock: Clock;
```

Per-attempt timeouts are built the same way (`AbortController` + global `setTimeout`), **not**
`AbortSignal.timeout()`, whose internal timer is not reliably controlled by fake timers.

### 3.6 Host policies

```ts
// http/host-policy.ts
export interface RateLimitPolicy { readonly tokensPerSecond: number; readonly burst: number }
export interface RetryPolicy {
  readonly maxAttempts: number;      // total attempts including the first
  readonly baseDelayMs: number;      // full-jitter backoff base
  readonly maxDelayMs: number;       // backoff cap
  readonly maxRetryAfterMs: number;  // a larger Retry-After ends the request instead of sleeping
}
export interface HostPolicy {
  readonly rateLimit: RateLimitPolicy;
  readonly dailyBudget: number | null;  // requests per UTC day; null = none
  readonly timeoutMs: number;           // per attempt, covers connect + headers + body
  readonly retry: RetryPolicy;
  readonly logQueryString: boolean;     // false ⇒ endpoints in logs/errors/meta are origin + pathname only
}

export function perSecond(requests: number, burst: number): RateLimitPolicy;
export function perMinute(requests: number, burst: number): RateLimitPolicy;
export function perHour(requests: number, burst: number): RateLimitPolicy;

export const KNOWN_HOSTS = {
  congressGov: 'api.congress.gov',
  govInfo: 'api.govinfo.gov',
  openStates: 'v3.openstates.org',
  openStatesData: 'data.openstates.org',     // bulk session zips (public-read S3)
  senateGov: 'www.senate.gov',
  houseClerk: 'clerk.house.gov',
  censusGeocoder: 'geocoding.geo.census.gov',
} as const;
export type KnownHost = (typeof KNOWN_HOSTS)[keyof typeof KNOWN_HOSTS];

export const CONGRESS_GOV_REQUESTS_PER_HOUR = 5_000;
export const GOVINFO_REQUESTS_PER_HOUR = 36_000;
export const OPENSTATES_REQUESTS_PER_MINUTE = 10;
export const OPENSTATES_REQUESTS_PER_DAY = 250;
export const POLITE_REQUESTS_PER_SECOND = 2;

export const DEFAULT_RETRY_POLICY: RetryPolicy = { maxAttempts: 4, baseDelayMs: 1_000, maxDelayMs: 30_000, maxRetryAfterMs: 120_000 };
/** Applied to hosts nobody registered: conservative, and logged once per host at warn. */
export const DEFAULT_HOST_POLICY: HostPolicy = {
  rateLimit: perSecond(1, 1), dailyBudget: null, timeoutMs: 30_000, retry: DEFAULT_RETRY_POLICY, logQueryString: false,
};
export const DEFAULT_HOST_POLICIES: Readonly<Record<KnownHost, HostPolicy>> = {
  [KNOWN_HOSTS.congressGov]:    { ...DEFAULT_HOST_POLICY, rateLimit: perHour(CONGRESS_GOV_REQUESTS_PER_HOUR, 10), logQueryString: true },
  [KNOWN_HOSTS.govInfo]:        { ...DEFAULT_HOST_POLICY, rateLimit: perHour(GOVINFO_REQUESTS_PER_HOUR, 10), logQueryString: true },
  [KNOWN_HOSTS.openStates]:     { ...DEFAULT_HOST_POLICY, rateLimit: perMinute(OPENSTATES_REQUESTS_PER_MINUTE, 2), dailyBudget: OPENSTATES_REQUESTS_PER_DAY, timeoutMs: 60_000, logQueryString: true },
  [KNOWN_HOSTS.openStatesData]: { ...DEFAULT_HOST_POLICY, rateLimit: perSecond(POLITE_REQUESTS_PER_SECOND, 2), timeoutMs: 300_000 },
  [KNOWN_HOSTS.senateGov]:      { ...DEFAULT_HOST_POLICY, rateLimit: perSecond(POLITE_REQUESTS_PER_SECOND, 2), logQueryString: true },
  [KNOWN_HOSTS.houseClerk]:     { ...DEFAULT_HOST_POLICY, rateLimit: perSecond(POLITE_REQUESTS_PER_SECOND, 2), logQueryString: true },
  [KNOWN_HOSTS.censusGeocoder]: { ...DEFAULT_HOST_POLICY, rateLimit: perSecond(POLITE_REQUESTS_PER_SECOND, 2), timeoutMs: 10_000, retry: { ...DEFAULT_RETRY_POLICY, maxAttempts: 2 }, logQueryString: false },
};

/** DEFAULT_HOST_POLICY ← DEFAULT_HOST_POLICIES[host] ← overrides[host], shallow per key (a supplied `retry` replaces the whole object). */
export function resolveHostPolicy(hostname: string, overrides: Readonly<Record<string, Partial<HostPolicy>>>): HostPolicy;
```

Bursts are small on purpose: Open States enforces fixed-minute buckets, api.data.gov a rolling hour, and
neither is helped by a client that fires 50 requests at once. `logQueryString` is `false` for the Census
Geocoder because the query string *is* the resident's address.

### 3.7 Token bucket, rate limiter, daily budget

```ts
// http/token-bucket.ts — pure; the unit-testable core
export interface TokenBucketState {
  readonly tokens: number;       // may go negative: a reservation by a caller that is now sleeping
  readonly updatedAt: number;    // epoch ms of the last refill
  readonly pausedUntil: number;  // epoch ms; set from a server 429/503 so every caller waits
}
export function createTokenBucketState(policy: RateLimitPolicy, now: number): TokenBucketState; // full bucket
/**
 * Refill by elapsed time (capped at burst), reserve one token, and report how long the caller must sleep:
 *   readyAt = tokens ≥ 1 ? now : now + (1 − tokens) / tokensPerSecond · 1000
 *   readyAt = max(readyAt, pausedUntil);  waitMs = readyAt − now
 * Concurrent callers each reserve (tokens decrements below zero), so they get strictly later slots.
 */
export function takeToken(state: TokenBucketState, policy: RateLimitPolicy, now: number): { readonly state: TokenBucketState; readonly waitMs: number };
export function pauseTokenBucket(state: TokenBucketState, until: number): TokenBucketState;

// http/rate-limiter.ts — the thin stateful edge around takeToken
export interface RateLimiter {
  readonly acquire: (signal?: AbortSignal) => Promise<number>; // resolves with the ms actually waited
  readonly pauseUntil: (epochMs: number) => void;
}
export function createRateLimiter(policy: RateLimitPolicy, clock: Clock): RateLimiter;

// http/daily-budget.ts — pure
export interface DailyBudgetState { readonly dayKey: string; readonly used: number } // dayKey 'YYYY-MM-DD' in UTC
export interface DailyBudgetUsage { readonly host: string; readonly limit: number; readonly used: number; readonly remaining: number; readonly resetsAt: string } // ISO
export function utcDayKey(now: number): string;
export function nextUtcMidnight(now: number): number;
/** Rolls the counter when the UTC day changes; Err when `used >= limit`. Every attempt (including retries) counts. */
export function takeFromDailyBudget(state: DailyBudgetState, limit: number, now: number): Result<DailyBudgetState, { readonly used: number; readonly resetsAt: number }>;
```

### 3.8 Retry helpers (pure)

```ts
// http/retry.ts
export const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([408, 425, 429, 500, 502, 503, 504]);
export const NOT_FOUND_STATUSES: ReadonlySet<number> = new Set([404, 410]);

export type StatusClass = 'success' | 'not-modified' | 'redirect' | 'not-found' | 'retryable' | 'fatal';
/** 2xx → success; 304 → not-modified; other 3xx → redirect; 404/410 → not-found; RETRYABLE_STATUSES → retryable; else fatal. */
export function classifyStatus(status: number): StatusClass;

/** "30" → 30_000; an HTTP-date → max(0, date − now); absent or unparseable → null. */
export function parseRetryAfterMs(headerValue: string | null, now: number): number | null;

/** Full jitter: floor(random() · min(maxDelayMs, baseDelayMs · 2^(attempt − 1))); attempt is 1-based. */
export function computeBackoffDelayMs(attempt: number, policy: RetryPolicy, random: () => number): number;

export type FetchFailureKind = 'network' | 'timeout' | 'aborted' | 'unknown';
/**
 * error === timeoutReason → 'timeout'; callerSignal?.aborted → 'aborted';
 * TypeError with message 'fetch failed' (undici's wrapper for DNS/connect/reset/TLS) → 'network'; else 'unknown' (rethrown).
 */
export function classifyFetchFailure(error: unknown, timeoutReason: unknown, callerSignal: AbortSignal | undefined): FetchFailureKind;
```

### 3.9 HttpClient

```ts
// http/http-types.ts
import type { Result } from '../result.js';

export const CAPTURED_RESPONSE_HEADERS = [
  'content-type', 'content-length', 'date', 'etag', 'last-modified', 'cache-control', 'location',
  'retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'cf-cache-status', 'x-cache',
] as const;
export type CapturedResponseHeader = (typeof CAPTURED_RESPONSE_HEADERS)[number];
export type CapturedHeaders = Readonly<Partial<Record<CapturedResponseHeader, string>>>;

export interface HttpResponseMeta {
  readonly endpoint: string;         // 'GET https://host/path' (+ query only when policy.logQueryString) — safe to log
  readonly status: number;
  readonly headers: CapturedHeaders; // allow-listed subset; never Set-Cookie or auth
  readonly fetchedAt: string;        // ISO-8601 from the injected clock
  readonly bodySha256: string | null;// hex over the decoded (post-gzip) bytes; null for a bodiless 304
  readonly bodyBytes: number;
  readonly attempts: number;         // attempts used, including the successful one
  readonly totalDurationMs: number;  // wall time including rate-limit waits and backoff
}

export interface HttpSuccess<T> { readonly value: T; readonly meta: HttpResponseMeta }

/** A completed exchange that yielded no usable body. Expected outcomes, hence a Result, not a throw. */
export type HttpMiss =
  | { readonly kind: 'not-modified'; readonly meta: HttpResponseMeta }
  | { readonly kind: 'not-found'; readonly reason: 'status' | 'redirect'; readonly location: string | null; readonly meta: HttpResponseMeta }
  | { readonly kind: 'unexpected-content'; readonly expected: 'json' | 'xml'; readonly contentType: string | null; readonly bodyPreview: string; readonly meta: HttpResponseMeta };

export type HttpResult<T> = Result<HttpSuccess<T>, HttpMiss>;

/** What the client needs from fetch. globalThis.fetch, recordingFetch and replayFetch all satisfy it. */
export type FetchFunction = (url: URL, init: RequestInit) => Promise<Response>;
```

```ts
// http/http-client.ts
import type { ZodType } from 'zod';

export interface RequestOptions {
  readonly headers?: Readonly<Record<string, string>>; // merged over defaults; caller wins (e.g. Accept)
  readonly ifModifiedSince?: Date;                     // → If-Modified-Since: date.toUTCString()
  readonly ifNoneMatch?: string;                       // → If-None-Match
  readonly timeoutMs?: number;                         // overrides policy.timeoutMs for this call
  readonly maxAttempts?: number;                       // overrides policy.retry.maxAttempts for this call
  readonly signal?: AbortSignal;                       // caller cancellation (Ctrl-C); aborts sleeps too
}
export interface XmlRequestOptions extends RequestOptions { readonly xml?: XmlParseOptions }

export interface HttpClient {
  /** Accept: application/json. Body must be JSON (by content-type, else by parse); then schema.safeParse. */
  readonly getJson: <T>(url: URL, schema: ZodType<T>, options?: RequestOptions) => Promise<HttpResult<T>>;
  /** Accept: application/xml, text/xml;q=0.9, *\/*;q=0.1. Body validated as XML, parsed (see 3.10), then schema.safeParse. */
  readonly getXml: <T>(url: URL, schema: ZodType<T>, options?: XmlRequestOptions) => Promise<HttpResult<T>>;
  /** Accept: *\/*. UTF-8 decoded, no content-type check (GovInfo /htm is text/html by design). */
  readonly getText: (url: URL, options?: RequestOptions) => Promise<HttpResult<string>>;
  /** Accept: *\/*. Raw bytes (Open States bulk zips). getText is getBytes + decode. */
  readonly getBytes: (url: URL, options?: RequestOptions) => Promise<HttpResult<Uint8Array>>;
  /** Live view of a host's daily budget, or null when the host has none. For run reports (M1-06). */
  readonly budgetUsage: (host: string) => DailyBudgetUsage | null;
}

export const DEFAULT_USER_AGENT = 'just-us/0.1 (+CONTACT_TBD; civic digest for Indiana residents)'; // see open question 1

export interface HttpClientOptions {
  readonly fetch?: FetchFunction;                 // default globalThis.fetch
  readonly clock?: Clock;                         // default systemClock
  readonly random?: () => number;                 // default Math.random; tests pass () => 0 / () => 1
  readonly logger?: Logger;                       // default: a silent pino instance
  readonly userAgent?: string;                    // default DEFAULT_USER_AGENT
  readonly hosts?: Readonly<Record<string, Partial<HostPolicy>>>; // overrides/additions, see resolveHostPolicy
  readonly unknownHostPolicy?: HostPolicy;        // default DEFAULT_HOST_POLICY
}

/** One instance per process (see §7); source clients receive it by injection. URLs only — no strings — so encoding is never ambiguous. */
export function createHttpClient(options?: HttpClientOptions): HttpClient;

/** For call sites where any miss is a bug: throws HttpMissError carrying the miss. */
export function requireHttpSuccess<T>(result: HttpResult<T>): HttpSuccess<T>;

/** 'GET https://host/path' or with '?query' when includeQuery. Used for every log line, error and meta.endpoint. */
export function describeEndpoint(method: string, url: URL, includeQuery: boolean): string;
```

```ts
// http/http-errors.ts
export type HttpAttemptOutcome =
  | { readonly kind: 'status'; readonly status: number; readonly retryAfterMs: number | null }
  | { readonly kind: 'network'; readonly errorName: string; readonly errorCode: string | null; readonly message: string }
  | { readonly kind: 'timeout'; readonly timeoutMs: number };

export interface HttpAttempt {
  readonly attempt: number;                  // 1-based
  readonly startedAt: string;                // ISO-8601 from the injected clock
  readonly durationMs: number;
  readonly outcome: HttpAttemptOutcome;
  readonly delayBeforeNextMs: number | null; // the sleep that followed; null on the final attempt
}

export type RetryExhaustionReason = 'max-attempts' | 'retry-after-exceeds-cap';

/** The exact error for "retries exhausted": every attempt, in order, with what happened and how long we slept. */
export class HttpRetryExhaustedError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_RETRY_EXHAUSTED> {
  readonly endpoint: string;
  readonly reason: RetryExhaustionReason;
  readonly attempts: readonly HttpAttempt[];
  constructor(input: { readonly endpoint: string; readonly reason: RetryExhaustionReason; readonly attempts: readonly HttpAttempt[]; readonly cause?: unknown });
  // message: `GET https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml failed after 4 attempts (max-attempts); last: HTTP 503, Retry-After 30000 ms`
  // context: { endpoint, reason, attempts } (attempts are plain data, safe to log)
}

/** Non-retryable status (400, 401, 403, 405…, 422, 451, …). Thrown after exactly one attempt. */
export class HttpStatusError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_STATUS> {
  readonly endpoint: string; readonly status: number; readonly headers: CapturedHeaders; readonly bodyPreview: string; // ≤ 200 chars, whitespace-collapsed, address-scrubbed
}
export class HttpAbortedError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_ABORTED> { readonly endpoint: string }
export class HttpDailyBudgetExhaustedError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_DAILY_BUDGET_EXHAUSTED> {
  readonly host: string; readonly limit: number; readonly used: number; readonly resetsAt: string;
}
export interface SchemaIssueSummary { readonly path: string; readonly code: string; readonly message: string } // path 'members[0].bioguideId'
export class HttpSchemaMismatchError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH> {
  readonly endpoint: string; readonly issueCount: number; readonly issues: readonly SchemaIssueSummary[]; // first 5
  // message: `Response from GET https://api.congress.gov/v3/member/congress/119/IN did not match schema (3 issues): members[0].bioguideId: Invalid input: expected string, received number; …`
}
export class HttpMissError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS> { readonly endpoint: string; readonly miss: HttpMiss }
export class HttpFixtureMissingError extends JustUsError<typeof SHARED_ERROR_CODES.HTTP_FIXTURE_MISSING> { readonly method: string; readonly url: string; readonly file: string }
```

### 3.10 XML

```ts
// http/xml.ts
export const XML_TEXT_NODE_NAME = '#text' as const;
export const XML_ATTRIBUTE_PREFIX = '@_' as const;

export interface XmlParseOptions {
  /** Dotted paths (from the root element, declaration excluded) that must always parse as arrays, even with one child. */
  readonly arrayPaths?: readonly string[]; // e.g. ['vote_summary.votes.vote', 'roll_call_vote.members.member', 'roll_call_vote.document']
}
export interface XmlSyntaxError { readonly message: string; readonly line: number; readonly col: number }

/**
 * XMLValidator.validate then XMLParser with: ignoreDeclaration: true, ignoreAttributes: false,
 * attributeNamePrefix: '@_', textNodeName: '#text', parseTagValue: false, parseAttributeValue: false,
 * trimValues: true, isArray: (_, jpath) => arrayPaths.includes(jpath). Everything is a string; zod coerces.
 */
export function parseXml(text: string, options?: XmlParseOptions): Result<unknown, XmlSyntaxError>;

/** Flattens mixed content: string → itself; { '#text', …children } → concatenated text; else ''. For senate <question>. */
export function xmlTextContent(node: unknown): string;
```

### 3.11 Fixtures (record / replay)

```ts
// http/fixtures.ts
import { z } from 'zod';

export const FIXTURE_FORMAT_VERSION = 1;
export const recordedExchangeSchema = z.object({
  version: z.literal(FIXTURE_FORMAT_VERSION),
  recordedAt: z.string(),                               // ISO-8601
  request: z.object({ method: z.string(), url: z.string() }), // no request headers are ever recorded (keys live there)
  response: z.object({
    status: z.number().int(),
    headers: z.record(z.string(), z.string()),          // CAPTURED_RESPONSE_HEADERS only
    bodyEncoding: z.enum(['utf8', 'base64', 'none']),   // 'none' for 204/205/304
    body: z.string(),
  }),
});
export type RecordedExchange = z.output<typeof recordedExchangeSchema>;

/**
 * `${slug}.${hash}.json` where hash = first 12 hex chars of sha256(`${METHOD} ${url.href}`) and slug is
 * host + pathname lower-cased with runs of non [a-z0-9] → '-', trimmed, ≤ 80 chars. Both are pure functions
 * of method + URL, so replay needs no index and humans can still find a file by eye:
 *   api-congress-gov-v3-member-congress-119-in.3f9a1c2b4d5e.json
 */
export function fixtureFileName(method: string, url: URL): string;

export interface RecordingFetchOptions {
  readonly directory: string;                                   // created if missing; overwrites existing files
  readonly fetch?: FetchFunction;                               // default globalThis.fetch
  readonly trim?: (exchange: RecordedExchange) => RecordedExchange; // caller-supplied body trimming before write
}
/** Real fetch, then clone → read → write fixture; the caller still receives the original Response. Never used in tests or production. */
export function recordingFetch(options: RecordingFetchOptions): FetchFunction;

export interface ReplayFetchOptions { readonly directory: string }
/** Reads the fixture for method + URL and builds a Response (null body for 'none'); throws HttpFixtureMissingError otherwise. Never touches the network. */
export function replayFetch(options: ReplayFetchOptions): FetchFunction;
```

Fixtures live at `packages/<pkg>/src/<area>/fixtures/*.json` (Biome already ignores `**/fixtures`).
Conditional request headers are **not** part of the key (card: method + URL); a 304 path is unit-tested
with an injected fake fetch, not a fixture (§10 for the alternative).

## 4. How M1-04 to M1-07 should use this

Rules that keep the guarantees intact:

1. **One `HttpClient` per process**, created in the CLI command and injected into every source client. Two
   clients to the same host would each hold a full bucket and double the rate.
2. **Pass URLs, not strings**, and put keys in **headers**, never the query string. URLs appear in fixture
   file hashes and (for hosts with `logQueryString: true`) in logs.
3. **Register hosts you add** (`hosts: { 'unitedstates.github.io': { rateLimit: perSecond(2, 2) } }`);
   unknown hosts get 1 req/s and a warning.
4. **Never log request headers, `url.href`, or user input.** Log `meta.endpoint`. The Census host has
   `logQueryString: false`; leave it.
5. Recording is a dev flag on your CLI (`--record-fixtures <dir>`) that swaps `fetch:`; tests use
   `replayFetch` plus a clock whose `sleep` resolves immediately so rate limits do not slow the suite.

**(a) JSON API with a key header — Congress.gov (M1-04); Open States is identical with `X-API-KEY`.**

```ts
import { createHttpClient, createLogger, loadEnv, requireHttpSuccess } from '@just-us/shared';
import { z } from 'zod';

const env = loadEnv();
const logger = createLogger({ level: env.LOG_LEVEL, bindings: { component: 'ingest' } });
const http = createHttpClient({ logger });

const memberListSchema = z.object({
  members: z.array(z.object({ bioguideId: z.string(), name: z.string() }).loose()),
  pagination: z.object({ count: z.number(), next: z.string().optional() }),
});

const url = new URL('https://api.congress.gov/v3/member/congress/119/IN');
url.searchParams.set('currentMember', 'true');
url.searchParams.set('limit', '250');
url.searchParams.set('format', 'json'); // mandatory: the API defaults to XML, which surfaces as an unexpected-content miss

const result = await http.getJson(url, memberListSchema, {
  headers: { 'X-Api-Key': env.CONGRESS_API_KEY.reveal() },
});
const { value, meta } = requireHttpSuccess(result); // a miss here is a bug: this list must exist
logger.info({ endpoint: meta.endpoint, remaining: meta.headers['x-ratelimit-remaining'], count: value.pagination.count }, 'listed members');
// Following pagination: new URL(value.pagination.next) re-encodes the unencoded space in `sort=updateDate desc`.
// Open States: after a run, http.budgetUsage('v3.openstates.org') → { used, remaining, resetsAt } for the ingest_runs counts.
```

**(b) XML with a conditional request — senate.gov vote menu (M1-05).**

```ts
const menuUrl = new URL('https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml');
const result = await http.getXml(menuUrl, voteMenuSchema, {
  ifModifiedSince: lastMenuFetchedAt,            // Date | undefined — omit on the first run
  xml: { arrayPaths: ['vote_summary.votes.vote'] }, // one vote in a fresh session must still be an array
});

if (!result.ok) {
  switch (result.error.kind) {
    case 'not-modified':
      return { changed: false };                                 // 304: nothing new since lastMenuFetchedAt
    case 'not-found':
      return { missing: true, location: result.error.location }; // 30x to roll-call-vote-not-available.htm, never parsed
    case 'unexpected-content':
      throw new HttpMissError(result.error);                     // HTML with a 200 would be a senate.gov outage: stop, do not guess
    default:
      return assertNever(result.error);
  }
}
const { value, meta } = result.value;
// Persist meta.headers['last-modified'] as the next ifModifiedSince and meta.bodySha256 as content_sha256.
// For detail files: getXml(detailUrl, rollCallSchema, { xml: { arrayPaths: ['roll_call_vote.members.member', 'roll_call_vote.document'] } })
// and xmlTextContent(value.roll_call_vote.question) for the mixed-content <question>.
```

**(c) Census geocoder (M1-07) — the only place an address leaves the process.**

```ts
const url = new URL('https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress');
url.searchParams.set('address', address);          // resident input; lives only in this URL object
url.searchParams.set('benchmark', 'Public_AR_Current');
url.searchParams.set('vintage', 'Current_Current');
url.searchParams.set('layers', '54,56,58');
url.searchParams.set('format', 'json');            // mandatory: without it the service returns HTML

const result = await http.getJson(url, geocoderResponseSchema); // policy: 2 req/s, 10 s timeout, 2 attempts, logQueryString: false
const { value } = requireHttpSuccess(result);       // meta.endpoint is 'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress' — no query
// value.result.addressMatches.length === 0 → the domain-level no-match Result (M1-07), not an HTTP miss.
// Return matchedAddress to the caller for confirmation; never log it or the input. If it is ever logged by
// mistake, the logger's address pattern and the `address*` key rule remove it — that is the safety net, not the plan.
```

Recording fixtures for any of the above: `createHttpClient({ fetch: recordingFetch({ directory: 'packages/ingest/src/congress-gov/fixtures' }) })`,
then hand-trim list bodies (or pass `trim`). Replaying in tests:
`createHttpClient({ fetch: replayFetch({ directory }), clock: { now: () => FIXED_NOW, sleep: () => Promise.resolve() } })`.

## 5. Data flow

### 5.1 Main path — `getJson` / `getXml` / `getText` / `getBytes`

1. `policy = resolveHostPolicy(url.hostname, options.hosts)`; unknown host → `unknownHostPolicy` + one
   `warn` per host per client. `endpoint = describeEndpoint('GET', url, policy.logQueryString)`.
2. Build headers once: `User-Agent`, `Accept` (per helper), `If-Modified-Since` / `If-None-Match` from
   options, then caller `headers` (caller wins). `Accept-Encoding` is undici's (gzip/br, decoded transparently).
3. For `attempt = 1 … maxAttempts`:
   1. If the host has a `dailyBudget`: `takeFromDailyBudget` → `Err` ⇒ throw `HttpDailyBudgetExhaustedError`
      before any network call.
   2. `waited = await limiter.acquire(options.signal)` (sleeps per `takeToken`).
   3. `controller = new AbortController()`; `timer = setTimeout(() => controller.abort(timeoutReason), timeoutMs)`;
      `signal = AbortSignal.any([controller.signal, ...(options.signal ? [options.signal] : [])])`.
   4. `response = await fetch(url, { method: 'GET', headers, redirect: 'manual', signal })`, then
      `bytes = new Uint8Array(await response.arrayBuffer())` under the same signal; `clearTimeout(timer)`.
      A rejection is classified by `classifyFetchFailure`: `aborted` ⇒ throw `HttpAbortedError`;
      `unknown` ⇒ rethrow (programmer error); `network` / `timeout` ⇒ record the attempt and go to 3.6.
   5. `classifyStatus(response.status)`:
      - `success` → parse (step 4); `not-modified` → `err({ kind: 'not-modified', meta })`;
      - `redirect` → `err({ kind: 'not-found', reason: 'redirect', location, meta })`;
      - `not-found` → `err({ kind: 'not-found', reason: 'status', location: null, meta })`;
      - `fatal` → throw `HttpStatusError` (one attempt, no sleep);
      - `retryable` → `retryAfterMs = parseRetryAfterMs(header, now)`; if `retryAfterMs > policy.retry.maxRetryAfterMs`
        ⇒ throw `HttpRetryExhaustedError(reason: 'retry-after-exceeds-cap')`; on 429/503 also
        `limiter.pauseUntil(now + delay)` so concurrent callers to the host back off too; record the attempt; 3.6.
   6. If `attempt === maxAttempts` ⇒ throw `HttpRetryExhaustedError(reason: 'max-attempts', attempts)`.
      Else `delay = retryAfterMs ?? computeBackoffDelayMs(attempt, policy.retry, random)`; log at `warn`
      `{ endpoint, attempt, outcome, delayMs }`; `await clock.sleep(delay, options.signal)`.
4. Parse (2xx only). `meta = { endpoint, status, headers: pick(CAPTURED_RESPONSE_HEADERS), fetchedAt, bodySha256: sha256(bytes), bodyBytes, attempts, totalDurationMs }`.
   - `getBytes` → `ok({ value: bytes, meta })`; `getText` → UTF-8 decode.
   - `getJson`: content-type containing `html` or `xml`, or a body that starts (after whitespace) with `<`
     ⇒ `err({ kind: 'unexpected-content', expected: 'json', contentType, bodyPreview })`; `JSON.parse`
     `SyntaxError` ⇒ same miss; `schema.safeParse` failure ⇒ throw `HttpSchemaMismatchError(endpoint, first 5 issues)`;
     else `ok`.
   - `getXml`: content-type containing `html` ⇒ unexpected-content; `parseXml` `Err` ⇒ unexpected-content
     (`expected: 'xml'`); then `schema.safeParse` as above.
5. Log at `debug`: `{ endpoint, status, attempts, durationMs, bodyBytes, waitedMs }`.

### 5.2 Incremental / conditional path

Caller supplies `ifModifiedSince` (and/or `ifNoneMatch`) from its watermark. 304 arrives as
`Err<{ kind: 'not-modified' }>` with `meta.headers['last-modified']`/`etag` when the server sends them;
200 arrives as `Ok` whose `meta.headers['last-modified']` and `meta.bodySha256` the caller persists. The
client keeps no state between calls — watermarks belong to `ingest_runs` (M1-04/05/06 designs).

### 5.3 Record / replay path

`recordingFetch` wraps the real fetch: on every *completed* response (any status) it clones the response,
reads the bytes, builds a `RecordedExchange` (UTF-8 text when decodable with `TextDecoder(…, { fatal: true })`,
else base64; `'none'` for bodiless statuses), applies `trim`, writes `directory/fixtureFileName(method, url)`
(overwriting), and returns the untouched original. Network failures are not recorded. `replayFetch` reads
that file, validates it with `recordedExchangeSchema`, and returns `new Response(body | null, { status, headers })`;
a missing file throws `HttpFixtureMissingError` naming the URL and the expected file. Because both are
plain `FetchFunction`s, the client's limiter, retries and parsing run unchanged over replayed responses,
which is exactly what parser tests want.

## 6. Error taxonomy

Rule: **a typed result when the caller has a sensible branch for it at the call site; a thrown
`JustUsError` when the only sane response is to stop this unit of work and report.** Per-item failures
inside an ingest run are caught by the command layer around each item (M1-04 AC: one bill never aborts the run).

| Situation | Modelled as | Code / kind |
|---|---|---|
| 2xx, body decodes, schema passes | `Ok<HttpSuccess<T>>` | — |
| 304 | `Err` miss | `not-modified` |
| 404 / 410 | `Err` miss | `not-found` (`reason: 'status'`) |
| 301/302/303/307/308 (senate.gov absence; any redirect) | `Err` miss | `not-found` (`reason: 'redirect'`, `location`) |
| 2xx but HTML/XML where JSON was expected, invalid JSON, invalid XML, HTML where XML expected | `Err` miss | `unexpected-content` |
| 2xx JSON/XML that fails the caller's zod schema | throw | `HTTP_SCHEMA_MISMATCH` — the data contract is broken; fix the schema or the source, do not skip silently |
| 400, 401, 403, 405–407, 409–428 (except 425), 431, 451, other 4xx | throw after one attempt | `HTTP_STATUS` |
| 408, 425, 429, 500, 502, 503, 504, network errors, timeouts — retried; still failing at `maxAttempts` | throw | `HTTP_RETRY_EXHAUSTED` (`reason: 'max-attempts'`, full `attempts`) |
| `Retry-After` longer than `maxRetryAfterMs` (120 s) | throw immediately | `HTTP_RETRY_EXHAUSTED` (`reason: 'retry-after-exceeds-cap'`) |
| Caller's `signal` aborted (Ctrl-C) during a request or a sleep | throw | `HTTP_ABORTED` |
| Host daily budget used up (Open States 250/day) | throw before the network call | `HTTP_DAILY_BUDGET_EXHAUSTED` (`resetsAt`) |
| `requireHttpSuccess` on a miss | throw | `HTTP_UNEXPECTED_MISS` (carries the miss) |
| Replay fixture absent | throw | `HTTP_FIXTURE_MISSING` |
| Env missing/invalid | throw at startup | `ENV_INVALID` (every variable listed) |
| `fetch` rejects with something that is not a `TypeError('fetch failed')`, a timeout, or an abort | rethrow as-is | programmer error / impossible state |

Every thrown class extends `JustUsError`, has `name === constructor name`, a stable `code`, frozen
`context` that is safe to log (endpoints without query strings unless the host policy allows it, plain-data
attempt histories, summarised zod issues without input values), and `cause` where there is an underlying error.

## 7. Idempotency, rate limits, and retries

- **Idempotency.** The client only issues GETs, so retrying is always safe. `recordingFetch` is idempotent
  by construction: the same method + URL maps to the same file, which is overwritten. Nothing in `shared`
  writes to Postgres.
- **One limiter per host per client; one client per process.** Buckets are keyed by `url.hostname`
  (lower-cased by `URL`). Defaults: Congress.gov 5,000/hr (1.39 tokens/s, burst 10); GovInfo 36,000/hr
  (10/s, burst 10 — also inside its 1,200/min and 40/s limits); Open States 10/min (burst 2) **and**
  250/UTC-day counted per attempt with `budgetUsage()` for reports; senate.gov, clerk.house.gov,
  data.openstates.org and the Census Geocoder 2/s (burst 2); anything else 1/s (burst 1) with a warning.
  Bucket debt makes concurrent callers queue into strictly later slots instead of stampeding.
- **Server pushback.** On 429/503 the host bucket is paused until the computed delay elapses, so every
  in-flight caller to that host waits, not just the one that saw the status. 429 without `Retry-After`
  (Open States) falls back to jittered backoff; the fixed-minute server bucket clears within 60 s anyway.
- **Retry schedule.** `maxAttempts` 4 (Census: 2). Delay = `Retry-After` when present (seconds or HTTP-date,
  capped by `maxRetryAfterMs = 120 s`, beyond which we fail fast rather than hang a CLI), otherwise full
  jitter `random() · min(30 s, 1 s · 2^(attempt−1))`: attempt 1 → 0–1 s, 2 → 0–2 s, 3 → 0–4 s. Worst case
  without `Retry-After` ≈ 7 s per request. Timeouts count as attempts (30 s default, 60 s Open States,
  300 s bulk zips, 10 s Census).
- **What is never retried.** Non-retryable 4xx, schema mismatches, unexpected content, redirects, aborts —
  retrying cannot change them and would burn quota.
- **Freshness note for consumers.** Congress.gov responses are edge-cached 30 minutes; polling faster
  buys nothing (scheduling concern for M1-04/M5, not a client feature).

## 8. Configuration

Environment (validated by `loadEnv()`; `.env.example` already lists all of them):

| Variable | Required | Type | Notes |
|---|---|---|---|
| `DATABASE_URL` | yes | `Secret` (postgres:// URL) | contains a password → `reveal()` at the pg client only |
| `TEST_DATABASE_URL` | no | `Secret` (postgres:// URL) | integration tests fail fast themselves when absent |
| `CONGRESS_API_KEY` | yes | `Secret` | api.data.gov key; also GovInfo. Sent as `X-Api-Key` |
| `OPENSTATES_API_KEY` | yes | `Secret` | sent as `X-API-KEY` |
| `ANTHROPIC_API_KEY` | no (M3) | `Secret` | blank in `.env.example` → `undefined` |
| `LOG_LEVEL` | no | one of `LOG_LEVELS` | default `info` |

No CLI flags are defined in `shared`. Consumers pass `env.LOG_LEVEL` to `createLogger`, and may expose
`--record-fixtures <dir>` to swap in `recordingFetch`. Host policy defaults are in §3.6; overrides go
through `createHttpClient({ hosts })`; per-call `timeoutMs` / `maxAttempts` through `RequestOptions`.
Pretty logging is automatic on a TTY and can be forced with `createLogger({ pretty })`.

## 9. Test plan

All unit (`*.test.ts`, no I/O, no network). Fake timers = `vi.useFakeTimers()` with
`advanceTimersByTimeAsync` / `runAllTimersAsync`; the default clock and the timeout timer both use the
global `setTimeout`, so they are controlled. `fetch` is an injected fake returning constructed `Response`
objects. Inline XML/JSON samples are trimmed copies of the live responses quoted in `docs/research/*.md`
(senate vote 241 detail, `cvc_member_data.xml`, the 119/IN member list item, the Statehouse geocoder
response) — recorded, not fabricated. `shared` records no network fixtures itself; the first recorded
fixture directories are produced by M1-04..07 with `recordingFetch`.

| Acceptance criterion | Tests (file → cases) |
|---|---|
| Env parsing fails fast naming every missing/invalid variable | `env/load-env.test.ts`: empty source → one `EnvValidationError` listing `DATABASE_URL`, `CONGRESS_API_KEY`, `OPENSTATES_API_KEY` (each `missing`), message has one line per variable; `mysql://` URL + `LOG_LEVEL=loud` → both named, nothing else; blank optional → `undefined`; blank required → `must not be empty`; unknown variables ignored; happy path frozen. `env/secret.test.ts`: `reveal()`; `JSON.stringify(env)`, `${secret}`, `util.inspect` never contain the value. |
| Fake-timer coverage: token bucket refill and burst | `http/token-bucket.test.ts` (pure): burst-many take with `waitMs 0`; the next take waits `1000 / tokensPerSecond`; refill caps at burst; `pausedUntil` dominates; three concurrent takes get 0, 1×, 2× spacing (debt). `http/rate-limiter.test.ts` (fake timers): 12 acquires at 10/min burst 2 resolve at 0, 0, 6 s, 12 s, …; `pauseUntil` delays all pending acquires. |
| 429 with `Retry-After` (seconds and HTTP-date) | `http/http-client.test.ts`: fake fetch → 429 `Retry-After: 7` then 200 → exactly one sleep of 7,000 ms, `meta.attempts === 2`; `Retry-After: <HTTP-date now+45 s>` → 45,000 ms; past date → 0 ms; `Retry-After: 3600` → throws `HttpRetryExhaustedError` with `reason 'retry-after-exceeds-cap'` after one attempt. `http/retry.test.ts`: `parseRetryAfterMs` table. |
| 5xx backoff with jitter bounds | `http-client.test.ts`: 503×3 then 200 with `random: () => 0` → delays 0, 0, 0; with `random: () => 1` → 1,000, 2,000, 4,000; with `() => 0.5` → 500, 1,000, 2,000 (read from `attempts[].delayBeforeNextMs` on a forced 4th failure and from recorded sleeps). `retry.test.ts`: `computeBackoffDelayMs` cap at `maxDelayMs`. |
| Network error retry | `http-client.test.ts`: fetch rejects `TypeError('fetch failed')` (with and without `cause.code`) then 200 → `Ok`, `attempts 2`, attempt 1 `outcome.kind 'network'`. |
| Non-retryable 4xx | `http-client.test.ts`: 400 → `HttpStatusError` with `status`, `bodyPreview`, one fetch call, no sleep; 401/403 same; 404 → `Err not-found (status)`, no throw. |
| Timeout abort | `http-client.test.ts`: fetch that never resolves but rejects with `signal.reason` on abort; `timeoutMs 5_000`, `maxAttempts 2` → advance 5 s twice → `HttpRetryExhaustedError` with two `outcome.kind 'timeout'` attempts; caller `AbortController.abort()` during a sleep → `HttpAbortedError`. |
| Max-attempts exhaustion producing a typed error with attempt history | `http-client.test.ts`: 503×4 → `HttpRetryExhaustedError`: `code 'HTTP_RETRY_EXHAUSTED'`, `reason 'max-attempts'`, `attempts.length 4`, each `{ attempt, startedAt, durationMs, outcome: { kind: 'status', status: 503 }, delayBeforeNextMs }`, last `delayBeforeNextMs null`, `endpoint` without query for a Census URL and with query for Congress.gov; `context.attempts` deep-equals `attempts`. |
| Responses parsed through a caller-supplied zod schema; parse failure → typed error with endpoint and first issues | `http-client.test.ts`: valid JSON, wrong shape → `HttpSchemaMismatchError` with `endpoint`, `issueCount`, `issues` (≤ 5, `path 'members[0].bioguideId'`), message contains both; 7 issues → 5 kept; success returns the schema's *output* type (transform applied). |
| XML parsed (fast-xml-parser) into a zod-validated object | `http/xml.test.ts`: `arrayPaths` forces arrays for single children; multiple children unchanged; `parseTagValue: false` keeps `'00001'`; declaration dropped; `@_lis_member_id` attribute; `trimValues` trims `'Jim '`; `xmlTextContent` on mixed `<question>`; HTML and `{"json":true}` → `Err` with line/col. `http-client.test.ts`: `getXml` happy path with the vote-241 sample; `text/html` body → `unexpected-content expected 'xml'`; `getJson` on `<api-root>` XML → `unexpected-content expected 'json'`. |
| Recording mode writes trimmed fixtures to a caller-supplied path; replay serves them | `http/fixtures.test.ts` (tmp dir via `fs.mkdtemp`): `fixtureFileName` deterministic and differs by query; `recordingFetch` writes a file validating against `recordedExchangeSchema`, with only `CAPTURED_RESPONSE_HEADERS` (no `set-cookie`), no request headers, `trim` applied, original `Response` still readable; 304 and 302 recorded as `'none'` and replay as `null` bodies with status + `location`; binary → `base64`; `replayFetch` round-trips status/headers/body and `createHttpClient({ fetch: replayFetch })` yields the same `bodySha256` as the recording client; missing file → `HttpFixtureMissingError` naming URL and file. |
| Logger never emits a field named `address` or a value matching a street-address pattern | `logging/redaction.test.ts`: the table in §3.4 (positives fully or partially replaced, negatives byte-identical); key rule at depth 0/3/inside arrays (`address`, `matchedAddress`, `addressComponents`, `streetName`, `lat`, `lng`, `coordinates`, `zip`); depth cap; unparseable line falls back to scrubbing. `logging/create-logger.test.ts` (in-memory destination, parse JSON lines): `logger.info({ address, nested: { street } }, 'at 200 W Washington St')` → no such keys anywhere, `msg` scrubbed; `child({ address })` bindings removed; `new Error('boom at 101 W Ohio St')` → `err.message` and `err.stack` scrubbed, `err.type`/`code`/`context` present for a `JustUsError`; `level` honoured; pretty mode smoke (`pretty: true` with a destination is ignored → JSON). |
| `just check` green | not a test; implementer runs `just check`; tester re-runs. |

Also covered: `result.test.ts` (`unwrapOrThrow` both overloads), `errors/just-us-error.test.ts`
(`name`, `code`, `cause`, frozen `context`, `hasErrorCode`), `http/daily-budget.test.ts` (251st request →
`Err` with `resetsAt` = next UTC midnight; counter rolls over at midnight under fake `Date`),
`http-client.test.ts` extras (`If-Modified-Since` sent as `toUTCString()`; 304 → `not-modified` with
`etag`/`last-modified` in `meta.headers`; `Accept` defaults; `User-Agent` set; caller `Accept` wins;
unknown host warned once; `budgetUsage`; `requireHttpSuccess` throws `HttpMissError`; `bodySha256`
equals `createHash('sha256')` of the body).

## 10. Alternatives considered

- **bottleneck / p-retry / got / ky / undici retry interceptor.** Rejected (plan tooling table): rate
  limiting and retry are core concerns we want to own, the whole thing is ~300 lines, and injected
  `clock`/`random`/`fetch` give deterministic tests without library-specific mocking.
- **pino `redact` paths only.** Rejected: fast-redact wildcards are depth-limited (verified: `deep.deeper.address`
  leaked) and it cannot scan values. **`formatters.log` / `hooks.logMethod`.** Rejected as the sole layer:
  neither sees child bindings (verified leak). `hooks.streamWrite` sees the final record; the JSON
  parse/stringify per line is irrelevant at ingest volumes.
- **`AbortSignal.timeout()`.** Rejected in favour of `AbortController` + global `setTimeout` so fake
  timers control it and the timeout reason is our own object.
- **Follow redirects and sniff content-type.** Rejected: `redirect: 'manual'` is simpler, cheaper (no HTML
  download) and Node returns the real 3xx (verified). None of our sources needs a legitimate redirect.
- **Exceptions for 404 / 304 / unexpected content.** Rejected: senate.gov absence and 304 are routine
  control flow (CLAUDE.md: expected outcomes are results). Schema mismatch stays an exception because the
  caller cannot do anything useful with a half-parsed payload.
- **Bespoke `FetchOutcome` union instead of `Result`.** Rejected: one `Result` type across `shared`, `geo`
  (no-match, ambiguous match) and `ingest` (unresolved names) is less to learn.
- **Recorder inside `HttpClient` (`mode: 'record' | 'replay'`).** Rejected: fetch decorators keep the client
  unaware of fixtures, replay still exercises limiter/retry/parsing, and tests compose them freely.
- **Conditional headers in the fixture key.** Deferred: the card specifies method + URL; 304 paths are
  unit-tested with a fake fetch. Revisit if a consumer wants replayable 304 fixtures.
- **Persisting the Open States daily counter to disk.** Deferred (open question 3): several CLI runs per UTC
  day would share the 250 budget more accurately, but it adds a file format and locking for M1.
- **`pino-pretty` via `pino.transport` worker or dynamic import.** Rejected: worker transports can lose
  the last lines on CLI exit; dynamic import makes `createLogger` async. A sync stream from a runtime
  dependency is the boring option.
- **Env libraries (`znv`, `t3-env`).** Rejected: 30 lines of zod do it and the `Secret` wrapper is specific to us.
- **Branded string type for API keys.** Rejected: a branded string is still a string at runtime and logs
  itself. The opaque `Secret` object gives the runtime guarantee the card asks for.

## 11. Open questions for Dakota

1. **User-Agent contact.** senate.gov etiquette and congress.gov's robots policy both favour an identifying
   UA. Proposed `just-us/0.1 (+<contact>; civic digest for Indiana residents)` — should `<contact>` be the
   GitHub repo URL, an email, or the eventual site URL? (`DEFAULT_USER_AGENT` is a constant either way.)
2. **`DATABASE_URL` as a `Secret`.** This design wraps both database URLs (they carry a password) so
   `packages/db` must call `env.DATABASE_URL.reveal()` when it adopts `loadEnv()`. M1-02 is in
   implementation and presumably reads `process.env` directly; should M1-02 adopt `loadEnv()` before merge,
   or a follow-up card switch `db` over once M1-03 lands?
3. **Open States daily budget across processes.** The 250/day counter is in-memory for M1, so two `ingest
   indiana` runs in one UTC day each believe they have 250; the server's 429 (no `Retry-After`) plus our
   backoff is the backstop. Acceptable for M1, or do you want the counter persisted (e.g. a JSON file
   under `.cache/`) now?
4. **Required keys for every CLI.** `loadEnv()` requires `CONGRESS_API_KEY` and `OPENSTATES_API_KEY` even for
   `just lookup`, which needs neither. Simplest rule (one env, fail fast); the alternative is
   `loadEnv({ require: [...] })`. Keep it simple?

---

## Addendum (orchestrator, 2026-09-27): decisions and cross-card requests

Dakota's answers to §11 (gate 1):
1. **No custom User-Agent for now.** Send no `User-Agent` header beyond the runtime default; keep
   `DEFAULT_USER_AGENT` as an optional config slot so it can be set later without a code change.
2. `loadEnv()` adoption by `packages/db` is a follow-up card (M1-09); `db` stays env-agnostic.
3. **Persist the Open States daily budget.** Keep the rate limiter free of database code: expose an
   injectable "already consumed today" seed and a consumption callback, and honour the `dailyBudget`
   override. M1-06 sums today's request count from `ingest_runs` and seeds the limiter (its design R3).
4. **API keys are optional in the env schema.** Each client fails fast at construction with a typed
   error naming the missing variable.

Requests from the other designs, all accepted:
- M1-05: register host `unitedstates.github.io` in the per-host limiter table (polite default rate).
- M1-06: export the zod-issue summariser used in error messages; honour the `dailyBudget` override.
- M1-07: no response-body previews in errors or logs for the Census host (bodies echo the address);
  `createLogger({ stream: 'stderr' })` so CLIs keep stdout for data; `Secret` documentation covers
  resident-supplied input, not only credentials.
- Dependency moves stand: `fast-xml-parser` to `shared` dependencies (remove from `ingest`),
  `pino-pretty` to dependencies.

Post-review note (orchestrator, 2026-09-27): §3.7's `takeToken` formula is superseded by the implementation on
`card/M1-03-http-client` (commit 6ae3b8f): after a host pause, waiting callers re-take tokens in queue order at
the bucket spacing measured from the pause end (`returnReservedTokens`), so a pause releases at most `burst` callers together (the bucket refills during the pause) and the rest at bucket spacing.
Pause waits count their own slept time and never re-read `clock.now()` (commit 719a1be), so replay clocks whose
`now` does not move still terminate; `instantClock()` is exported for tests.
