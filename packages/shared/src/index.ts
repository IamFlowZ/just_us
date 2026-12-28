// Public surface of @just-us/shared. Source clients (M1-04..07) import everything from here.

export { assertNever } from './assert-never.js';
export {
  blankToUndefined,
  type Env,
  type EnvVariableName,
  envSchema,
  POSTGRES_URL_PROBLEM,
  postgresUrlSecret,
} from './env/env-schema.js';
export {
  EMPTY_ENV_PROBLEM,
  type EnvIssue,
  EnvValidationError,
  loadEnv,
  loadEnvironment,
  MISSING_ENV_PROBLEM,
} from './env/load-env.js';
export { createSecret, isSecret, type Secret } from './env/secret.js';
export {
  hasErrorCode,
  isJustUsError,
  JustUsError,
  type JustUsErrorOptions,
  SHARED_ERROR_CODES,
  type SharedErrorCode,
} from './errors/just-us-error.js';
export {
  DEFAULT_SCHEMA_ISSUE_LIMIT,
  formatSchemaIssuePath,
  formatSchemaIssues,
  ROOT_SCHEMA_ISSUE_PATH,
  type SchemaIssueSource,
  type SchemaIssueSummary,
  summarizeSchemaIssues,
} from './errors/schema-issues.js';
export { type Clock, instantClock, systemClock } from './http/clock.js';
export {
  type DailyBudgetExhaustion,
  type DailyBudgetState,
  type DailyBudgetUsage,
  describeDailyBudgetUsage,
  nextUtcMidnight,
  takeFromDailyBudget,
  utcDayKey,
} from './http/daily-budget.js';
export {
  createDailyBudgetTracker,
  type DailyBudgetPersistence,
  type DailyBudgetTracker,
  LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE,
} from './http/daily-budget-tracker.js';
export {
  FIXTURE_BODY_ENCODINGS,
  FIXTURE_FORMAT_VERSION,
  fixtureFileName,
  type RecordedExchange,
  type RecordingFetchOptions,
  type ReplayFetchOptions,
  recordedExchangeSchema,
  recordingFetch,
  replayFetch,
} from './http/fixtures.js';
export {
  assertValidHostPolicy,
  CONGRESS_GOV_REQUESTS_PER_HOUR,
  DEFAULT_HOST_POLICIES,
  DEFAULT_HOST_POLICY,
  DEFAULT_RETRY_POLICY,
  GITHUB_ANONYMOUS_REQUESTS_PER_HOUR,
  GOVINFO_REQUESTS_PER_HOUR,
  type HostPolicy,
  isKnownHost,
  isRegisteredHost,
  KNOWN_HOSTS,
  type KnownHost,
  MAX_TIMER_DELAY_MS,
  OPENSTATES_REQUESTS_PER_DAY,
  OPENSTATES_REQUESTS_PER_MINUTE,
  POLITE_REQUESTS_PER_SECOND,
  POSTMARK_REQUESTS_PER_SECOND,
  perHour,
  perMinute,
  perSecond,
  type RateLimitPolicy,
  type RetryPolicy,
  resolveHostPolicy,
} from './http/host-policy.js';
export {
  ACCEPT_HEADERS,
  createHttpClient,
  DEFAULT_USER_AGENT,
  describeEndpoint,
  type HttpClient,
  type HttpClientOptions,
  type RequestOptions,
  requireHttpSuccess,
  type XmlRequestOptions,
} from './http/http-client.js';
export {
  HttpAbortedError,
  type HttpAttempt,
  type HttpAttemptOutcome,
  HttpDailyBudgetExhaustedError,
  HttpFixtureInvalidError,
  HttpFixtureMissingError,
  HttpHostPausedError,
  HttpMissError,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
  RETRY_EXHAUSTION_REASONS,
  type RetryExhaustionReason,
} from './http/http-errors.js';
export {
  CAPTURED_RESPONSE_HEADERS,
  type CapturedHeaders,
  type CapturedResponseHeader,
  type FetchFunction,
  HTTP_MISS_KINDS,
  type HttpMiss,
  type HttpMissKind,
  type HttpPostResult,
  type HttpRejection,
  type HttpResponseMeta,
  type HttpResult,
  type HttpSuccess,
  type PostJsonRequest,
} from './http/http-types.js';
export { createRateLimiter, type RateLimiter } from './http/rate-limiter.js';
export {
  BODY_PREVIEW_MAX_CHARACTERS,
  BODY_PREVIEW_WITHHELD,
  createBodyPreview,
  sha256Hex,
} from './http/response-body.js';
export {
  classifyFetchFailure,
  classifyStatus,
  computeBackoffDelayMs,
  computeStatusBackoffDelayMs,
  FETCH_FAILURE_KINDS,
  type FetchFailureKind,
  NOT_FOUND_STATUSES,
  parseRetryAfterMs,
  RETRYABLE_STATUSES,
  SERVER_PUSHBACK_STATUSES,
  STATUS_CLASSES,
  type StatusClass,
  THROTTLE_STATUSES,
} from './http/retry.js';
export {
  createTokenBucketState,
  pauseTokenBucket,
  returnReservedTokens,
  TOKENS_AT_PAUSE_END,
  type TokenBucketState,
  takeToken,
} from './http/token-bucket.js';
export {
  parseXml,
  XML_ATTRIBUTE_PREFIX,
  XML_TEXT_NODE_NAME,
  type XmlParseOptions,
  type XmlSyntaxError,
  xmlTextContent,
} from './http/xml.js';
export {
  type CreateLoggerOptions,
  createLogger,
  LOG_STREAMS,
  type Logger,
  type LogStream,
  NON_ERROR_TYPE,
  type SerializedError,
  serializeError,
} from './logging/create-logger.js';
export { LOG_LEVELS, type LogLevel } from './logging/log-level.js';
export {
  isLocationKey,
  LOCATION_KEY_PATTERN,
  MAX_REDACTION_DEPTH,
  REDACTED_ADDRESS_PLACEHOLDER,
  REDACTED_DEPTH_PLACEHOLDER,
  redactLogRecord,
  redactSerializedLogLine,
  STREET_ADDRESS_PATTERN,
  scrubStreetAddresses,
} from './logging/redaction.js';
export type { WorkMeter, WorkOperation, WorkTotals } from './logging/work-meter.js';
export {
  createOperationalEvent,
  OPERATIONAL_EVENT_KIND_PATTERN,
  OPERATIONAL_EVENT_SEVERITIES,
  type OperationalEvent,
  type OperationalEventInput,
  type OperationalEventSeverity,
} from './operations/operational-event.js';
export {
  createOperationalEventHook,
  type OperationalEventHook,
  type OperationalEventSink,
} from './operations/operational-event-hook.js';
export {
  createLoggingOperationalEventSink,
  createRecordingOperationalEventSink,
  OPERATIONAL_EVENT_LOG_MESSAGE,
  type RecordingOperationalEventSink,
} from './operations/operational-event-sinks.js';
export { type Err, err, isErr, isOk, type Ok, ok, type Result, unwrapOrThrow } from './result.js';
export {
  HTTP_URL_REJECTION_REASONS,
  HTTP_URL_SCHEMES,
  type HttpUrlRejection,
  type HttpUrlRejectionReason,
  type HttpUrlScheme,
  httpUrlSchema,
  parseHttpUrl,
  parseOptionalHttpUrl,
} from './url/http-url.js';
