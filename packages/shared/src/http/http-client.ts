import pino, { type Logger } from 'pino';
import type { ZodType } from 'zod';
import { assertNever } from '../assert-never.js';
import { isJustUsError, type JustUsError } from '../errors/just-us-error.js';
import { scrubStreetAddresses } from '../logging/redaction.js';
import { err, ok, type Result } from '../result.js';
import { type Clock, systemClock } from './clock.js';
import type { DailyBudgetUsage } from './daily-budget.js';
import {
  createDailyBudgetTracker,
  type DailyBudgetPersistence,
  type DailyBudgetTracker,
} from './daily-budget-tracker.js';
import {
  assertValidHostPolicy,
  DEFAULT_HOST_POLICY,
  type HostPolicy,
  isRegisteredHost,
  MAX_TIMER_DELAY_MS,
  resolveHostPolicy,
} from './host-policy.js';
import {
  HttpAbortedError,
  type HttpAttempt,
  type HttpAttemptOutcome,
  HttpHostPausedError,
  HttpMissError,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
} from './http-errors.js';
import {
  CAPTURED_RESPONSE_HEADERS,
  type CapturedHeaders,
  type CapturedResponseHeader,
  type FetchFunction,
  type HttpMiss,
  type HttpPostResult,
  type HttpResponseMeta,
  type HttpResult,
  type HttpSuccess,
  type PostJsonRequest,
} from './http-types.js';
import { createRateLimiter, type RateLimiter } from './rate-limiter.js';
import {
  BODY_PREVIEW_WITHHELD,
  contentTypeIncludes,
  createBodyPreview,
  decodeUtf8,
  looksLikeHtmlDocument,
  looksLikeMarkup,
  sha256Hex,
} from './response-body.js';
import {
  classifyFetchFailure,
  classifyStatus,
  computeBackoffDelayMs,
  computeStatusBackoffDelayMs,
  parseRetryAfterMs,
  SERVER_PUSHBACK_STATUSES,
  type StatusClass,
} from './retry.js';
import { createFailureSanitizer } from './transport-error-sanitizer.js';
import { parseXml, type XmlParseOptions } from './xml.js';

/** Per-call options shared by every helper. */
export interface RequestOptions {
  /** Merged over the defaults; the caller wins (e.g. Accept, or an API key header). */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Sent as `If-Modified-Since: date.toUTCString()`. */
  readonly ifModifiedSince?: Date | undefined;
  /** Sent as `If-None-Match`. */
  readonly ifNoneMatch?: string | undefined;
  /** Overrides the host policy's per-attempt timeout for this call. */
  readonly timeoutMs?: number | undefined;
  /** Overrides the host policy's `retry.maxAttempts` for this call (`postJson`: overrides 1). */
  readonly maxAttempts?: number | undefined;
  /**
   * Caller cancellation (Ctrl-C). Aborts the daily-budget `onConsumed` wait, the rate-limit wait
   * (returning its token), the request, and backoff sleeps, ending the call with HttpAbortedError.
   * A daily-budget slot already taken for the attempt is not refunded. See createHttpClient,
   * "attempt lifecycle".
   */
  readonly signal?: AbortSignal | undefined;
}

/** {@link RequestOptions} plus XML parse options for `getXml`. */
export interface XmlRequestOptions extends RequestOptions {
  readonly xml?: XmlParseOptions | undefined;
}

/** HTTP client with per-host rate limits, retries, timeouts and parsed bodies. */
export interface HttpClient {
  /** Accept: application/json. Body must be JSON (by content-type and sniffing, then by parse); then schema.safeParse. */
  readonly getJson: <T>(
    url: URL,
    schema: ZodType<T>,
    options?: RequestOptions,
  ) => Promise<HttpResult<T>>;
  /** Accept: application/xml, text/xml;q=0.9, *\/*;q=0.1. Body validated as XML, parsed, then schema.safeParse. */
  readonly getXml: <T>(
    url: URL,
    schema: ZodType<T>,
    options?: XmlRequestOptions,
  ) => Promise<HttpResult<T>>;
  /** Accept: *\/*. UTF-8 decoded, no content-type check (GovInfo /htm is text/html by design). */
  readonly getText: (url: URL, options?: RequestOptions) => Promise<HttpResult<string>>;
  /** Accept: *\/*. Raw bytes (Open States bulk zips). */
  readonly getBytes: (url: URL, options?: RequestOptions) => Promise<HttpResult<Uint8Array>>;
  /**
   * POSTs a JSON body and reads a JSON answer (M4-02). `maxAttempts` defaults to 1 whatever the host
   * policy says, because a POST is not safe to repeat; a caller whose call is idempotent passes a
   * number. A refusal whose body matches `rejectionSchema` is returned as data (HttpRejection), any
   * other non-retryable status throws HttpStatusError. Neither body ever reaches an error or a log.
   */
  readonly postJson: <T, E>(
    url: URL,
    request: PostJsonRequest<T, E>,
    options?: RequestOptions,
  ) => Promise<HttpPostResult<T, E>>;
  /** Live view of a host's daily budget, or null when the host has none. For run reports. */
  readonly budgetUsage: (host: string) => DailyBudgetUsage | null;
}

/**
 * User-Agent sent when `createHttpClient` is not given one. Deliberately unset (gate-1 decision:
 * no custom User-Agent for now), so requests carry only the runtime's default. The `userAgent`
 * option is the slot to fill once there is a project contact.
 */
export const DEFAULT_USER_AGENT: string | undefined = undefined;

/** Accept header per helper. */
export const ACCEPT_HEADERS = {
  json: 'application/json',
  xml: 'application/xml, text/xml;q=0.9, */*;q=0.1',
  any: '*/*',
} as const;

/** Options for {@link createHttpClient}. Every field is optional. */
export interface HttpClientOptions {
  /** Default: globalThis.fetch. Swap in recordingFetch / replayFetch for fixtures. */
  readonly fetch?: FetchFunction | undefined;
  /** Default: systemClock. */
  readonly clock?: Clock | undefined;
  /** Default: Math.random. Tests pass () => 0 / () => 1 to pin the jitter. */
  readonly random?: (() => number) | undefined;
  /** Default: a silent logger. */
  readonly logger?: Logger | undefined;
  /** Default: {@link DEFAULT_USER_AGENT} (none, so the runtime default is sent). */
  readonly userAgent?: string | undefined;
  /** Host policy overrides and additions (see resolveHostPolicy), e.g. `{ 'v3.openstates.org': { dailyBudget: 120 } }`. */
  readonly hosts?: Readonly<Record<string, Partial<HostPolicy>>> | undefined;
  /** Policy for hosts that are neither known nor in `hosts`. Default DEFAULT_HOST_POLICY. */
  readonly unknownHostPolicy?: HostPolicy | undefined;
  /**
   * Per-host daily-budget persistence: a consumed-today seed and a consumption callback. Each
   * attempt to a budgeted host (retries included) takes its slot before its rate-limit wait (budget
   * before limiter) and keeps it whatever happens next. `onConsumed` is awaited at that point, but
   * never past the caller's AbortSignal. One that throws or rejects before an abort fails only
   * that request. See createHttpClient, "attempt lifecycle".
   */
  readonly dailyBudgets?: Readonly<Record<string, DailyBudgetPersistence>> | undefined;
}

const HTTP_METHOD_GET = 'GET';
const HTTP_METHOD_POST = 'POST';
const JSON_CONTENT_TYPE = 'application/json';
/** A POST may have been acted on when its answer is lost, so it is never repeated by default. */
const DEFAULT_POST_MAX_ATTEMPTS = 1;
const HTTP_URL_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);
const TIMEOUT_ERROR_NAME = 'TimeoutError';
const QUERY_OR_FRAGMENT_PATTERN = /[?#]/;
/** The warn line of a host paused for longer than one request may wait (M1-12). */
const HOST_PAUSED_LOG_MESSAGE = 'HTTP host paused by server pushback beyond the retry cap';

/**
 * The abort reason a long host pause gives the callers it releases from the rate limiter (M1-12).
 * Module-private: it never escapes the client, which turns it into HttpHostPausedError.
 */
class HostPauseRelease {
  /** Epoch ms the pause ends. */
  readonly pausedUntil: number;

  constructor(pausedUntil: number) {
    this.pausedUntil = pausedUntil;
    Object.freeze(this);
  }
}

/**
 * One host's release signal. Every rate-limit wait of the host also listens to it. `release`
 * aborts it with a HostPauseRelease and swaps in a fresh one, so later waits are unaffected.
 */
interface PauseReleases {
  readonly signal: () => AbortSignal;
  readonly release: (pausedUntil: number) => void;
}

function createPauseReleases(): PauseReleases {
  let controller = new AbortController();
  return Object.freeze({
    signal: (): AbortSignal => controller.signal,
    release: (pausedUntil: number): void => {
      const released = controller;
      controller = new AbortController();
      released.abort(new HostPauseRelease(pausedUntil));
    },
  });
}

/** 'GET https://host/path' or with '?query' when includeQuery. Used for every log line, error and meta.endpoint. */
export function describeEndpoint(method: string, url: URL, includeQuery: boolean): string {
  return `${method} ${url.origin}${url.pathname}${includeQuery ? url.search : ''}`;
}

/** For call sites where any miss is a bug: throws HttpMissError carrying the miss. */
export function requireHttpSuccess<T>(result: HttpResult<T>): HttpSuccess<T> {
  if (result.ok) {
    return result.value;
  }
  throw new HttpMissError(result.error);
}

interface HostState {
  readonly host: string;
  readonly policy: HostPolicy;
  readonly registered: boolean;
  readonly limiter: RateLimiter;
  readonly dailyBudget: DailyBudgetTracker | null;
  /** Ends the host's queued rate-limit waits when a pause beyond the retry cap starts. */
  readonly pauseReleases: PauseReleases;
}

/** A 2xx exchange whose body the helper still has to decode and parse. */
interface CompletedExchange {
  readonly response: Response;
  readonly bytes: Uint8Array;
  readonly meta: HttpResponseMeta;
  readonly captureBodyPreview: boolean;
}

type ExchangeOutcome =
  | { readonly kind: 'success'; readonly exchange: CompletedExchange }
  | { readonly kind: 'miss'; readonly miss: HttpMiss };

/** A non-retryable refusal: `get*` turns it into HttpStatusError, `postJson` reads its body first. */
interface RefusedExchange {
  readonly kind: 'refused';
  readonly exchange: CompletedExchange;
}

/** What one request sends besides its headers. */
interface RequestShape {
  readonly method: typeof HTTP_METHOD_GET | typeof HTTP_METHOD_POST;
  readonly accept: string;
  /** Serialised JSON; null sends no body. */
  readonly jsonBody: string | null;
}

type AttemptResult =
  | { readonly kind: 'response'; readonly response: Response; readonly bytes: Uint8Array }
  | { readonly kind: 'failure'; readonly outcome: HttpAttemptOutcome; readonly error: unknown };

/** What the retry loop does after one attempt. */
type AttemptDecision =
  | { readonly kind: 'done'; readonly exchangeOutcome: ExchangeOutcome | RefusedExchange }
  | {
      readonly kind: 'retry';
      readonly outcome: HttpAttemptOutcome;
      readonly delayMs: number;
      readonly cause: unknown;
    }
  /** Retry-After beyond the policy cap: stop now rather than hang the CLI. */
  | {
      readonly kind: 'give-up';
      readonly outcome: HttpAttemptOutcome;
      /** ISO end of the host pause this outcome set (a 429/503); null for other statuses. */
      readonly hostPausedUntil: string | null;
    };

function createSilentLogger(): Logger {
  return pino({ level: 'silent' }, { write: (): void => undefined });
}

function normalizeHostKeys<Value>(
  record: Readonly<Record<string, Value>>,
  optionName: string,
): Readonly<Record<string, Value>> {
  const entries = Object.entries(record).map(([host, value]): [string, Value] => [
    host.toLowerCase(),
    value,
  ]);
  const hosts = new Set(entries.map(([host]) => host));
  if (hosts.size !== entries.length) {
    throw new RangeError(
      `${optionName} lists the same host twice (host keys are case-insensitive)`,
    );
  }
  return Object.freeze(Object.fromEntries(entries));
}

function assertHttpUrl(url: URL): void {
  if (!(url instanceof URL)) {
    throw new TypeError('HttpClient: pass a URL object, not a string');
  }
  if (!HTTP_URL_PROTOCOLS.has(url.protocol)) {
    throw new TypeError(`HttpClient: unsupported protocol ${url.protocol}`);
  }
}

function assertRequestOptions(options: RequestOptions): void {
  const { maxAttempts, timeoutMs, ifModifiedSince } = options;
  if (maxAttempts !== undefined && (!Number.isInteger(maxAttempts) || maxAttempts < 1)) {
    throw new RangeError(`HttpClient: maxAttempts must be an integer >= 1, got ${maxAttempts}`);
  }
  if (
    timeoutMs !== undefined &&
    (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMER_DELAY_MS)
  ) {
    throw new RangeError(
      `HttpClient: timeoutMs must be in 1..${MAX_TIMER_DELAY_MS}, got ${timeoutMs}`,
    );
  }
  if (ifModifiedSince !== undefined && Number.isNaN(ifModifiedSince.getTime())) {
    throw new RangeError('HttpClient: ifModifiedSince is an invalid Date');
  }
}

function buildRequestHeaders(
  shape: RequestShape,
  options: RequestOptions,
  userAgent: string | undefined,
): Headers {
  const headers = new Headers();
  if (userAgent !== undefined) {
    headers.set('user-agent', userAgent);
  }
  headers.set('accept', shape.accept);
  if (shape.jsonBody !== null) {
    headers.set('content-type', JSON_CONTENT_TYPE);
  }
  if (options.ifModifiedSince !== undefined) {
    headers.set('if-modified-since', options.ifModifiedSince.toUTCString());
  }
  if (options.ifNoneMatch !== undefined) {
    headers.set('if-none-match', options.ifNoneMatch);
  }
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    headers.set(name, value);
  }
  return headers;
}

/** Cuts the query and fragment off a URL-ish header value (a redirect Location on a private host). */
function stripQueryAndFragment(value: string): string {
  return value.split(QUERY_OR_FRAGMENT_PATTERN, 1)[0] ?? '';
}

function captureHeaders(headers: Headers, logQueryString: boolean): CapturedHeaders {
  const captured = CAPTURED_RESPONSE_HEADERS.flatMap(
    (name): readonly (readonly [CapturedResponseHeader, string])[] => {
      const value = headers.get(name);
      if (value === null) {
        return [];
      }
      return [
        [name, name === 'location' && !logQueryString ? stripQueryAndFragment(value) : value],
      ];
    },
  );
  return Object.freeze(Object.fromEntries(captured));
}

function describeNetworkFailure(error: unknown): HttpAttemptOutcome {
  const errorName = error instanceof Error ? error.name : typeof error;
  const cause = error instanceof Error ? error.cause : undefined;
  const causeCode =
    cause instanceof Error && 'code' in cause && typeof cause.code === 'string' ? cause.code : null;
  const causeMessage = cause instanceof Error ? cause.message : null;
  const message = error instanceof Error ? error.message : String(error);
  // Scrubbed here, not only by the logger: attempt histories also end up in stored run errors.
  return Object.freeze({
    kind: 'network',
    errorName,
    errorCode: causeCode,
    message: scrubStreetAddresses(causeMessage === null ? message : `${message}: ${causeMessage}`),
  });
}

/**
 * The meta of a miss from a host whose bodies may echo the resident's address
 * (`captureBodyPreview: false`): no body digest, which would be address-derived (M1-12).
 */
function withholdBodyDigest(meta: HttpResponseMeta): HttpResponseMeta {
  return Object.freeze({ ...meta, bodySha256: null });
}

/** Strips a private host's query from a foreign thrown value before it leaves the client (M1-15). */
type FailureSanitizer = (thrown: unknown) => unknown;

/**
 * What a non-abort failure is rethrown as: our own typed errors keep their identity, so callers'
 * `hasErrorCode` / `instanceof` checks hold (their messages are log-safe by contract); anything foreign
 * leaves as its sanitised copy (design M1-15 §2.2).
 */
function toRethrowable(error: unknown, sanitizeFailure: FailureSanitizer): unknown {
  let ownError: JustUsError | null;
  try {
    ownError = isJustUsError(error) ? error : null;
  } catch {
    // A Proxy whose getPrototypeOf trap throws is certainly not one of ours.
    ownError = null;
  }
  return ownError === null ? sanitizeFailure(error) : withSanitizedCause(ownError, sanitizeFailure);
}

/**
 * Our own error keeps its identity, but its `cause` may be foreign and echo the URL (fix-pass amendment 4),
 * so the cause is replaced by its sanitised copy. Mutating `cause` is acceptable here, unlike on a foreign
 * error: the object is an instance of our own class, built by our code (or a test transport) for this
 * request, and nothing else holds a reference that relies on the raw cause. When `cause` cannot be
 * redefined (non-configurable), a clone with the same prototype and own properties carries the sanitised
 * cause instead, so `instanceof` and `hasErrorCode` still hold. If reading `cause` or redefining it throws
 * (a hostile getter or a Proxy around our class), the error leaves as its sanitised copy instead.
 */
function withSanitizedCause(error: JustUsError, sanitizeFailure: FailureSanitizer): unknown {
  try {
    const cause = error.cause;
    if (cause === undefined) {
      return error;
    }
    const sanitizedCause = sanitizeFailure(cause);
    if (sanitizedCause === cause) {
      return error;
    }
    const causeDescriptor = {
      value: sanitizedCause,
      writable: true,
      enumerable: false,
      configurable: true,
    } as const;
    if (Reflect.defineProperty(error, 'cause', causeDescriptor)) {
      return error;
    }
    const { cause: _rawCause, ...otherDescriptors } = Object.getOwnPropertyDescriptors(error);
    const clone: JustUsError = Object.create(Object.getPrototypeOf(error), otherDescriptors);
    Object.defineProperty(clone, 'cause', causeDescriptor);
    return clone;
  } catch {
    // Never the raw error: whatever threw may have been about to hand back a URL-echoing cause.
    return sanitizeFailure(error);
  }
}

/**
 * {@link classifyFetchFailure}, but a thrown value whose properties throw when read (a hostile getter or
 * Proxy) is `unknown` rather than an exception that escapes the client raw (fix-pass amendment 3).
 */
function classifyFetchFailureSafely(
  error: unknown,
  timeoutReason: unknown,
  callerSignal: AbortSignal | undefined,
): ReturnType<typeof classifyFetchFailure> {
  try {
    return classifyFetchFailure(error, timeoutReason, callerSignal);
  } catch {
    return 'unknown';
  }
}

/** The error of a refusal whose body the caller does not read. */
function toStatusError(exchange: CompletedExchange, bodyPreview: string): HttpStatusError {
  return new HttpStatusError({
    endpoint: exchange.meta.endpoint,
    status: exchange.meta.status,
    headers: exchange.meta.headers,
    bodyPreview,
  });
}

/** The refusal body under the caller's error schema, or null when it is not JSON or does not match. */
function parseRejectionBody<E>(
  bytes: Uint8Array,
  rejectionSchema: ZodType<E>,
): { readonly body: E } | null {
  let json: unknown;
  try {
    json = JSON.parse(decodeUtf8(bytes));
  } catch (error) {
    if (error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
  const parsed = rejectionSchema.safeParse(json);
  return parsed.success ? { body: parsed.data } : null;
}

/** Reads the whole body, but gives up with `signal.reason` as soon as the signal aborts. */
function readBodyUnderSignal(response: Response, signal: AbortSignal): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    response.arrayBuffer().then(
      (buffer) => {
        signal.removeEventListener('abort', onAbort);
        resolve(new Uint8Array(buffer));
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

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
export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const fetchFunction: FetchFunction =
    options.fetch ?? ((url, init): Promise<Response> => globalThis.fetch(url, init));
  const clock = options.clock ?? systemClock;
  const random = options.random ?? Math.random;
  const logger = options.logger ?? createSilentLogger();
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const hostOverrides = normalizeHostKeys(options.hosts ?? {}, 'hosts');
  const unknownHostPolicy = options.unknownHostPolicy ?? DEFAULT_HOST_POLICY;
  const budgetPersistence = normalizeHostKeys(options.dailyBudgets ?? {}, 'dailyBudgets');
  assertValidHostPolicy('unregistered hosts', unknownHostPolicy);

  // The one piece of mutable state: per-host limiters, budgets and pause releases, created on first use.
  const hostStates = new Map<string, HostState>();
  const warnedUnregisteredHosts = new Set<string>();

  const getHostState = (hostname: string): HostState => {
    const host = hostname.toLowerCase();
    const existing = hostStates.get(host);
    if (existing !== undefined) {
      return existing;
    }
    const policy = resolveHostPolicy(host, hostOverrides, unknownHostPolicy);
    assertValidHostPolicy(host, policy);
    const persistence = budgetPersistence[host];
    if (policy.dailyBudget === null && persistence !== undefined) {
      throw new RangeError(`dailyBudgets lists ${host}, but its host policy has no dailyBudget`);
    }
    const state: HostState = Object.freeze({
      host,
      policy,
      registered: isRegisteredHost(host, hostOverrides),
      limiter: createRateLimiter(policy.rateLimit, clock),
      dailyBudget:
        policy.dailyBudget === null
          ? null
          : createDailyBudgetTracker({
              host,
              limit: policy.dailyBudget,
              clock,
              logger,
              persistence,
            }),
      pauseReleases: createPauseReleases(),
    });
    hostStates.set(host, state);
    return state;
  };

  // Fail fast on bad overrides and budget hooks instead of on the first request to that host.
  for (const host of new Set([...Object.keys(hostOverrides), ...Object.keys(budgetPersistence)])) {
    getHostState(host);
  }

  const warnOnceIfUnregistered = (hostState: HostState): void => {
    if (hostState.registered || warnedUnregisteredHosts.has(hostState.host)) {
      return;
    }
    warnedUnregisteredHosts.add(hostState.host);
    logger.warn(
      {
        host: hostState.host,
        tokensPerSecond: hostState.policy.rateLimit.tokensPerSecond,
        timeoutMs: hostState.policy.timeoutMs,
      },
      'HTTP request to an unregistered host; applying the conservative default policy',
    );
  };

  /** Runs `operation`; if the caller's signal fired meanwhile, rethrows as HttpAbortedError. */
  const abortable = async <T>(
    operation: () => Promise<T>,
    signal: AbortSignal | undefined,
    endpoint: string,
    sanitizeFailure: FailureSanitizer,
  ): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (signal?.aborted === true) {
        throw new HttpAbortedError({ endpoint, cause: sanitizeFailure(error) });
      }
      throw toRethrowable(error, sanitizeFailure);
    }
  };

  const performAttempt = async (
    url: URL,
    shape: RequestShape,
    headers: Headers,
    timeoutMs: number,
    callerSignal: AbortSignal | undefined,
    endpoint: string,
    sanitizeFailure: FailureSanitizer,
  ): Promise<AttemptResult> => {
    // Our own reason object, so a timeout is recognised by identity rather than by message.
    const timeoutReason = new DOMException(
      `Request timed out after ${timeoutMs} ms`,
      TIMEOUT_ERROR_NAME,
    );
    const timeoutController = new AbortController();
    // Global setTimeout (not AbortSignal.timeout) so fake timers control it.
    const timer = setTimeout(() => timeoutController.abort(timeoutReason), timeoutMs);
    const signal =
      callerSignal === undefined
        ? timeoutController.signal
        : AbortSignal.any([timeoutController.signal, callerSignal]);
    try {
      const response = await fetchFunction(url, {
        method: shape.method,
        headers,
        ...(shape.jsonBody === null ? {} : { body: shape.jsonBody }),
        redirect: 'manual',
        signal,
      });
      const bytes = await readBodyUnderSignal(response, signal);
      return { kind: 'response', response, bytes };
    } catch (error) {
      // Classified on the raw error: a timeout is recognised by identity, a network failure by class.
      const failureKind = classifyFetchFailureSafely(error, timeoutReason, callerSignal);
      switch (failureKind) {
        case 'timeout':
          return {
            kind: 'failure',
            outcome: Object.freeze({ kind: 'timeout', timeoutMs }),
            error: sanitizeFailure(error),
          };
        case 'network': {
          const sanitized = sanitizeFailure(error);
          // The outcome (attempts, retry-exhausted message, retry warn line) is built from the copy.
          return { kind: 'failure', outcome: describeNetworkFailure(sanitized), error: sanitized };
        }
        case 'aborted':
          throw new HttpAbortedError({ endpoint, cause: sanitizeFailure(error) });
        case 'unknown':
          // Not a transport failure: a programmer error or an impossible state. Never retried.
          throw toRethrowable(error, sanitizeFailure);
        default:
          return assertNever(failureKind, 'Unhandled fetch failure kind');
      }
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * Step 1 of the attempt lifecycle: a pause that ends more than `retry.maxRetryAfterMs` from now
   * closes the host. Nothing is counted or sent; `attempts` are the request's earlier ones.
   */
  const assertHostNotPaused = (
    hostState: HostState,
    endpoint: string,
    attempts: readonly HttpAttempt[],
  ): void => {
    const pausedUntil = hostState.limiter.pausedUntil();
    if (pausedUntil - clock.now() > hostState.policy.retry.maxRetryAfterMs) {
      throw new HttpHostPausedError({
        host: hostState.host,
        endpoint,
        pausedUntil: new Date(pausedUntil).toISOString(),
        attempts,
      });
    }
  };

  /**
   * Step 3 of the attempt lifecycle: the rate-limit wait, which the caller's signal and a long host
   * pause both end (the wait's token goes back to the bucket either way). A long pause that started
   * while this attempt awaited its budget slot ends it here too; that slot stays counted.
   */
  const acquireSlot = async (
    hostState: HostState,
    signal: AbortSignal | undefined,
    endpoint: string,
    attempts: readonly HttpAttempt[],
    sanitizeFailure: FailureSanitizer,
  ): Promise<number> => {
    assertHostNotPaused(hostState, endpoint, attempts);
    const release = hostState.pauseReleases.signal();
    try {
      return await hostState.limiter.acquire(
        signal === undefined ? release : AbortSignal.any([release, signal]),
      );
    } catch (error) {
      if (signal?.aborted === true) {
        throw new HttpAbortedError({ endpoint, cause: sanitizeFailure(error) });
      }
      if (error instanceof HostPauseRelease) {
        throw new HttpHostPausedError({
          host: hostState.host,
          endpoint,
          pausedUntil: new Date(error.pausedUntil).toISOString(),
          attempts,
        });
      }
      throw toRethrowable(error, sanitizeFailure);
    }
  };

  /**
   * A 429/503 whose `Retry-After` exceeds `retry.maxRetryAfterMs`: pauses the host for it, clamped
   * to `retry.maxHostPauseMs`, and, when more than `maxRetryAfterMs` of the pause remains, releases
   * the callers queued in the limiter (they fail with HttpHostPausedError instead of waiting it
   * out). Warns once and returns the ISO pause end (never earlier than a pause already set).
   */
  const pauseHostBeyondCap = (input: {
    readonly hostState: HostState;
    readonly endpoint: string;
    readonly status: number;
    readonly attemptEndedAt: number;
    readonly retryAfterMs: number;
  }): string => {
    const { hostState, endpoint, status, attemptEndedAt, retryAfterMs } = input;
    const { limiter, policy } = hostState;
    const pauseMs = Math.min(retryAfterMs, policy.retry.maxHostPauseMs);
    limiter.pauseUntil(attemptEndedAt + pauseMs);
    const pausedUntil = Math.max(attemptEndedAt + pauseMs, limiter.pausedUntil());
    if (pausedUntil - clock.now() > policy.retry.maxRetryAfterMs) {
      hostState.pauseReleases.release(pausedUntil);
    }
    const pausedUntilIso = new Date(pausedUntil).toISOString();
    logger.warn(
      {
        host: hostState.host,
        endpoint,
        status,
        retryAfterMs,
        pauseMs,
        pausedUntil: pausedUntilIso,
      },
      HOST_PAUSED_LOG_MESSAGE,
    );
    return pausedUntilIso;
  };

  const finishExchange = (input: {
    readonly hostState: HostState;
    readonly statusClass: Exclude<StatusClass, 'retryable'>;
    readonly response: Response;
    readonly bytes: Uint8Array;
    readonly meta: HttpResponseMeta;
  }): ExchangeOutcome | RefusedExchange => {
    const { hostState, statusClass, response, bytes, meta } = input;
    const exchange: CompletedExchange = Object.freeze({
      response,
      bytes,
      meta,
      captureBodyPreview: hostState.policy.captureBodyPreview,
    });
    switch (statusClass) {
      case 'success':
        return { kind: 'success', exchange };
      case 'not-modified':
        return { kind: 'miss', miss: Object.freeze({ kind: 'not-modified', meta }) };
      case 'redirect':
        return {
          kind: 'miss',
          miss: Object.freeze({
            kind: 'not-found',
            reason: 'redirect',
            location: meta.headers.location ?? null,
            meta,
          }),
        };
      case 'not-found':
        return {
          kind: 'miss',
          miss: Object.freeze({ kind: 'not-found', reason: 'status', location: null, meta }),
        };
      case 'fatal':
        return { kind: 'refused', exchange };
      default:
        return assertNever(statusClass, 'Unhandled status class');
    }
  };

  /** Classifies one attempt: a final exchange (success or miss), a retry with its delay, or give up. */
  const decideAfterAttempt = (input: {
    readonly hostState: HostState;
    readonly endpoint: string;
    readonly result: AttemptResult;
    readonly attempt: number;
    readonly requestStartedAt: number;
    readonly attemptEndedAt: number;
    readonly waitedMs: number;
  }): AttemptDecision => {
    const { hostState, endpoint, result, attempt, requestStartedAt, attemptEndedAt } = input;
    const { policy } = hostState;
    if (result.kind === 'failure') {
      return {
        kind: 'retry',
        outcome: result.outcome,
        delayMs: computeBackoffDelayMs(attempt, policy.retry, random),
        cause: result.error,
      };
    }
    const { response, bytes } = result;
    const statusClass = classifyStatus(response.status);
    if (statusClass !== 'retryable') {
      // A miss from a private host may echo the address in its body: no digest of it (M1-12).
      const withholdDigest = !policy.captureBodyPreview && statusClass !== 'success';
      const meta: HttpResponseMeta = Object.freeze({
        endpoint,
        status: response.status,
        headers: captureHeaders(response.headers, policy.logQueryString),
        fetchedAt: new Date(attemptEndedAt).toISOString(),
        bodySha256: response.body === null || withholdDigest ? null : sha256Hex(bytes),
        bodyBytes: bytes.byteLength,
        attempts: attempt,
        totalDurationMs: attemptEndedAt - requestStartedAt,
      });
      logger.debug(
        {
          endpoint,
          status: meta.status,
          attempts: attempt,
          durationMs: meta.totalDurationMs,
          bodyBytes: meta.bodyBytes,
          waitedMs: input.waitedMs,
        },
        'HTTP request completed',
      );
      return {
        kind: 'done',
        exchangeOutcome: finishExchange({ hostState, statusClass, response, bytes, meta }),
      };
    }
    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'), attemptEndedAt);
    const outcome: HttpAttemptOutcome = Object.freeze({
      kind: 'status',
      status: response.status,
      retryAfterMs,
    });
    const isPushback = SERVER_PUSHBACK_STATUSES.has(response.status);
    if (retryAfterMs !== null && retryAfterMs > policy.retry.maxRetryAfterMs) {
      return {
        kind: 'give-up',
        outcome,
        hostPausedUntil: isPushback
          ? pauseHostBeyondCap({
              hostState,
              endpoint,
              status: response.status,
              attemptEndedAt,
              retryAfterMs,
            })
          : null,
      };
    }
    // A Retry-After that parses (even 0) is the server's answer; otherwise backoff, floored for a 429.
    const delayMs =
      retryAfterMs ?? computeStatusBackoffDelayMs(response.status, attempt, policy.retry, random);
    if (isPushback) {
      // Every caller to this host waits out the pushback, not just the one that saw it.
      hostState.limiter.pauseUntil(attemptEndedAt + delayMs);
    }
    return { kind: 'retry', outcome, delayMs, cause: undefined };
  };

  /**
   * The retry loop: the attempt lifecycle of createHttpClient (host pause → daily budget → rate limit
   * → one timed attempt → decide), once per attempt. Returns a 2xx exchange, a miss or a refusal;
   * throws the other typed errors of design M1-03 §6 and M1-12 §5.
   */
  const executeRequest = async (
    url: URL,
    shape: RequestShape,
    requestOptions: RequestOptions,
  ): Promise<ExchangeOutcome | RefusedExchange> => {
    assertHttpUrl(url);
    assertRequestOptions(requestOptions);
    const hostState = getHostState(url.hostname);
    const { policy } = hostState;
    const endpoint = describeEndpoint(shape.method, url, policy.logQueryString);
    // One per request, secrets collected once; the identity for hosts that may log their query.
    const sanitizeFailure = createFailureSanitizer(url, policy);
    const signal = requestOptions.signal;
    warnOnceIfUnregistered(hostState);
    const headers = buildRequestHeaders(shape, requestOptions, userAgent);
    const maxAttempts = requestOptions.maxAttempts ?? policy.retry.maxAttempts;
    const timeoutMs = requestOptions.timeoutMs ?? policy.timeoutMs;
    const requestStartedAt = clock.now();
    let attempts: readonly HttpAttempt[] = [];
    let waitedMs = 0;

    for (let attempt = 1; ; attempt += 1) {
      if (signal?.aborted === true) {
        throw new HttpAbortedError({ endpoint, cause: sanitizeFailure(signal.reason) });
      }
      // Steps 1 to 3 of the attempt lifecycle (createHttpClient JSDoc): pause check, budget before
      // limiter, limiter.
      assertHostNotPaused(hostState, endpoint, attempts);
      const { dailyBudget } = hostState;
      if (dailyBudget !== null) {
        await abortable(() => dailyBudget.consume(signal), signal, endpoint, sanitizeFailure);
      }
      waitedMs += await acquireSlot(hostState, signal, endpoint, attempts, sanitizeFailure);

      const attemptStartedAt = clock.now();
      const result = await performAttempt(
        url,
        shape,
        headers,
        timeoutMs,
        signal,
        endpoint,
        sanitizeFailure,
      );
      const attemptEndedAt = clock.now();
      const decision = decideAfterAttempt({
        hostState,
        endpoint,
        result,
        attempt,
        requestStartedAt,
        attemptEndedAt,
        waitedMs,
      });
      if (decision.kind === 'done') {
        return decision.exchangeOutcome;
      }
      const recordAttempt = (delayBeforeNextMs: number | null): HttpAttempt =>
        Object.freeze({
          attempt,
          startedAt: new Date(attemptStartedAt).toISOString(),
          durationMs: attemptEndedAt - attemptStartedAt,
          outcome: decision.outcome,
          delayBeforeNextMs,
        });
      if (decision.kind === 'give-up') {
        throw new HttpRetryExhaustedError({
          endpoint,
          reason: 'retry-after-exceeds-cap',
          attempts: [...attempts, recordAttempt(null)],
          hostPausedUntil: decision.hostPausedUntil,
        });
      }
      const isFinalAttempt = attempt >= maxAttempts;
      attempts = [...attempts, recordAttempt(isFinalAttempt ? null : decision.delayMs)];
      if (isFinalAttempt) {
        throw new HttpRetryExhaustedError({
          endpoint,
          reason: 'max-attempts',
          attempts,
          cause: decision.cause,
        });
      }
      logger.warn(
        { endpoint, attempt, outcome: decision.outcome, delayMs: decision.delayMs },
        'HTTP attempt failed; retrying',
      );
      await abortable(
        () => clock.sleep(decision.delayMs, signal),
        signal,
        endpoint,
        sanitizeFailure,
      );
    }
  };

  /** A GET: a refusal is an error. */
  const executeGet = async (
    url: URL,
    accept: string,
    requestOptions: RequestOptions,
  ): Promise<ExchangeOutcome> => {
    const outcome = await executeRequest(
      url,
      { method: HTTP_METHOD_GET, accept, jsonBody: null },
      requestOptions,
    );
    if (outcome.kind === 'refused') {
      const { exchange } = outcome;
      throw toStatusError(
        exchange,
        exchange.captureBodyPreview ? createBodyPreview(exchange.bytes) : BODY_PREVIEW_WITHHELD,
      );
    }
    return outcome;
  };

  const unexpectedContent = (
    exchange: CompletedExchange,
    expected: 'json' | 'xml',
  ): Result<never, HttpMiss> =>
    err(
      Object.freeze({
        kind: 'unexpected-content',
        expected,
        contentType: exchange.response.headers.get('content-type'),
        bodyPreview: exchange.captureBodyPreview
          ? createBodyPreview(exchange.bytes)
          : BODY_PREVIEW_WITHHELD,
        meta: exchange.captureBodyPreview ? exchange.meta : withholdBodyDigest(exchange.meta),
      }),
    );

  const parseWithSchema = <T>(
    exchange: CompletedExchange,
    schema: ZodType<T>,
    value: unknown,
  ): HttpResult<T> => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new HttpSchemaMismatchError({
        endpoint: exchange.meta.endpoint,
        schemaError: parsed.error,
      });
    }
    return ok(Object.freeze({ value: parsed.data, meta: exchange.meta }));
  };

  const getBytes = async (
    url: URL,
    requestOptions: RequestOptions = {},
  ): Promise<HttpResult<Uint8Array>> => {
    const outcome = await executeGet(url, ACCEPT_HEADERS.any, requestOptions);
    if (outcome.kind === 'miss') {
      return err(outcome.miss);
    }
    return ok(Object.freeze({ value: outcome.exchange.bytes, meta: outcome.exchange.meta }));
  };

  const getText = async (
    url: URL,
    requestOptions: RequestOptions = {},
  ): Promise<HttpResult<string>> => {
    const outcome = await executeGet(url, ACCEPT_HEADERS.any, requestOptions);
    if (outcome.kind === 'miss') {
      return err(outcome.miss);
    }
    const { bytes, meta } = outcome.exchange;
    return ok(Object.freeze({ value: decodeUtf8(bytes), meta }));
  };

  const getJson = async <T>(
    url: URL,
    schema: ZodType<T>,
    requestOptions: RequestOptions = {},
  ): Promise<HttpResult<T>> => {
    const outcome = await executeGet(url, ACCEPT_HEADERS.json, requestOptions);
    return outcome.kind === 'miss'
      ? err(outcome.miss)
      : parseJsonExchange(outcome.exchange, schema);
  };

  const parseJsonExchange = <T>(exchange: CompletedExchange, schema: ZodType<T>): HttpResult<T> => {
    const contentType = exchange.response.headers.get('content-type');
    const text = decodeUtf8(exchange.bytes);
    if (
      contentTypeIncludes(contentType, 'html') ||
      contentTypeIncludes(contentType, 'xml') ||
      looksLikeMarkup(text)
    ) {
      return unexpectedContent(exchange, 'json');
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError) {
        return unexpectedContent(exchange, 'json');
      }
      throw error;
    }
    return parseWithSchema(exchange, schema, json);
  };

  const postJson = async <T, E>(
    url: URL,
    request: PostJsonRequest<T, E>,
    requestOptions: RequestOptions = {},
  ): Promise<HttpPostResult<T, E>> => {
    const jsonBody = JSON.stringify(request.body);
    if (typeof jsonBody !== 'string') {
      throw new TypeError('HttpClient: the POST body is not JSON-serialisable');
    }
    const outcome = await executeRequest(
      url,
      { method: HTTP_METHOD_POST, accept: ACCEPT_HEADERS.json, jsonBody },
      { ...requestOptions, maxAttempts: requestOptions.maxAttempts ?? DEFAULT_POST_MAX_ATTEMPTS },
    );
    if (outcome.kind === 'miss') {
      return err(outcome.miss);
    }
    const { exchange } = outcome;
    if (outcome.kind === 'success') {
      return parseJsonExchange(exchange, request.schema);
    }
    const rejection = parseRejectionBody(exchange.bytes, request.rejectionSchema);
    if (rejection === null) {
      // Withheld on every host: a refusal can quote what was posted.
      throw toStatusError(exchange, BODY_PREVIEW_WITHHELD);
    }
    return err(
      Object.freeze({
        kind: 'rejected',
        status: exchange.meta.status,
        body: rejection.body,
        meta: exchange.meta,
      }),
    );
  };

  const getXml = async <T>(
    url: URL,
    schema: ZodType<T>,
    requestOptions: XmlRequestOptions = {},
  ): Promise<HttpResult<T>> => {
    const outcome = await executeGet(url, ACCEPT_HEADERS.xml, requestOptions);
    if (outcome.kind === 'miss') {
      return err(outcome.miss);
    }
    const { exchange } = outcome;
    const contentType = exchange.response.headers.get('content-type');
    const text = decodeUtf8(exchange.bytes);
    if (contentTypeIncludes(contentType, 'html') || looksLikeHtmlDocument(text)) {
      return unexpectedContent(exchange, 'xml');
    }
    const parsedXml = parseXml(text, requestOptions.xml);
    if (!parsedXml.ok) {
      logger.debug(
        { endpoint: exchange.meta.endpoint, xmlError: parsedXml.error },
        'HTTP response is not well-formed XML',
      );
      return unexpectedContent(exchange, 'xml');
    }
    return parseWithSchema(exchange, schema, parsedXml.value);
  };

  const budgetUsage = (host: string): DailyBudgetUsage | null =>
    getHostState(host).dailyBudget?.usage() ?? null;

  return Object.freeze({ getJson, getXml, getText, getBytes, postJson, budgetUsage });
}
