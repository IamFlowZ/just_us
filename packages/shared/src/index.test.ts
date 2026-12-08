import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  Clock,
  DailyBudgetPersistence,
  DailyBudgetUsage,
  Env,
  HttpAttempt,
  HttpClient,
  HttpMiss,
  HttpResponseMeta,
  HttpResult,
  HttpSuccess,
  Logger,
  Result,
  SchemaIssueSummary,
  Secret,
  XmlParseOptions,
} from './index.js';
import * as shared from './index.js';

/** Runtime names the M1-04..07 designs import from '@just-us/shared'. */
const RUNTIME_EXPORTS = [
  'assertNever',
  'ok',
  'err',
  'isOk',
  'isErr',
  'unwrapOrThrow',
  'JustUsError',
  'SHARED_ERROR_CODES',
  'isJustUsError',
  'hasErrorCode',
  'summarizeSchemaIssues',
  'formatSchemaIssues',
  'createSecret',
  'isSecret',
  'loadEnv',
  'EnvValidationError',
  'createLogger',
  'serializeError',
  'LOG_LEVELS',
  'scrubStreetAddresses',
  'redactLogRecord',
  'systemClock',
  'createHttpClient',
  'requireHttpSuccess',
  'describeEndpoint',
  'DEFAULT_USER_AGENT',
  'KNOWN_HOSTS',
  'DEFAULT_HOST_POLICIES',
  'DEFAULT_HOST_POLICY',
  'OPENSTATES_REQUESTS_PER_DAY',
  'perSecond',
  'perMinute',
  'perHour',
  'resolveHostPolicy',
  'HttpRetryExhaustedError',
  'HttpStatusError',
  'HttpAbortedError',
  'HttpDailyBudgetExhaustedError',
  'HttpSchemaMismatchError',
  'HttpMissError',
  'HttpFixtureMissingError',
  'HttpFixtureInvalidError',
  'parseXml',
  'xmlTextContent',
  'recordingFetch',
  'replayFetch',
  'fixtureFileName',
  'recordedExchangeSchema',
  'utcDayKey',
  'nextUtcMidnight',
  // M1-12
  'HttpHostPausedError',
  'THROTTLE_STATUSES',
  'computeStatusBackoffDelayMs',
  'TOKENS_AT_PAUSE_END',
  'LATE_BUDGET_PERSISTENCE_FAILURE_LOG_MESSAGE',
  'OPERATIONAL_EVENT_SEVERITIES',
  'OPERATIONAL_EVENT_KIND_PATTERN',
  'OPERATIONAL_EVENT_LOG_MESSAGE',
  'createOperationalEvent',
  'createOperationalEventHook',
  'createLoggingOperationalEventSink',
  'createRecordingOperationalEventSink',
  // M2-04
  'loadEnvironment',
  'postgresUrlSecret',
  'blankToUndefined',
] as const;

const EXPORTED_NAMES: ReadonlySet<string> = new Set(Object.keys(shared));

describe('@just-us/shared public surface', () => {
  it.each(RUNTIME_EXPORTS)('exports %s', (name) => {
    expect(EXPORTED_NAMES.has(name)).toBe(true);
  });

  it('exports instantClock for fixture replays, a clock whose sleep resolves at once', async () => {
    const clock = shared.instantClock(Date.parse('2026-09-27T12:00:00.000Z'));
    await clock.sleep(30_000);
    expect(clock.now()).toBe(Date.parse('2026-09-27T12:00:30.000Z'));
  });

  it('leaves the User-Agent slot empty by decision (runtime default only)', () => {
    expect(shared.DEFAULT_USER_AGENT).toBeUndefined();
  });

  it('exports the types source clients are written against', () => {
    expectTypeOf<Clock['now']>().returns.toEqualTypeOf<number>();
    expectTypeOf<HttpClient['budgetUsage']>().returns.toEqualTypeOf<DailyBudgetUsage | null>();
    expectTypeOf<HttpResult<string>>().toEqualTypeOf<Result<HttpSuccess<string>, HttpMiss>>();
    expectTypeOf<HttpResponseMeta['bodySha256']>().toEqualTypeOf<string | null>();
    expectTypeOf<HttpAttempt['delayBeforeNextMs']>().toEqualTypeOf<number | null>();
    expectTypeOf<Env['CONGRESS_API_KEY']>().toEqualTypeOf<Secret<'CONGRESS_API_KEY'> | undefined>();
    expectTypeOf<Env['DATABASE_URL']>().toEqualTypeOf<Secret<'DATABASE_URL'>>();
    expectTypeOf<SchemaIssueSummary['path']>().toEqualTypeOf<string>();
    expectTypeOf<XmlParseOptions['arrayPaths']>().toEqualTypeOf<readonly string[] | undefined>();
    expectTypeOf<DailyBudgetPersistence['consumedToday']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<Logger['info']>().toBeFunction();
  });
});
