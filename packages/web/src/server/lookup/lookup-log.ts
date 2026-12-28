/**
 * The one log line per lookup request. Only this file, postmark-webhook/webhook-log.ts and
 * subscribe/subscribe-log.ts call a logger in packages/web/src.
 * Its record is a closed vocabulary: outcome words, benchmark words, district codes and counts. Never
 * the address, the matched address, the client address or anything derived from it, the user agent,
 * the ZIP check, the URL query or any request header.
 */
import { isRosterComplete, listCurrentLegislators, listRepresentations } from '@just-us/geo';
import { assertNever, createLogger, type Logger } from '@just-us/shared';
import {
  type LookupOutcome,
  type LookupOutcomeKind,
  lookupOutcomeKindOf,
} from './lookup-outcome.js';

export const LOOKUP_REQUEST_FINISHED_MESSAGE = 'address lookup request finished';

/** The warning when every visitor shares one rate-limit bucket (design §6.1). */
export const SHARED_BUCKET_WARNING_MESSAGE =
  'every client shares one rate-limit bucket; set security.allowedDomains';

/** Every key the request line may carry (besides pino's envelope and the `component` binding). */
export const LOOKUP_LOG_KEYS = [
  'outcome',
  'benchmark',
  'benchmarksTried',
  'seat',
  'matchCount',
  'districtCodes',
  'legislatorCount',
  'rosterComplete',
  'httpStatus',
  'durationMs',
  'err',
] as const;

export type LookupLogKey = (typeof LOOKUP_LOG_KEYS)[number];

export type LookupLogLevel = 'info' | 'warn' | 'error';

/** The request line's fields. */
export interface LookupLogRecord {
  readonly outcome: LookupOutcomeKind;
  readonly benchmark?: string;
  readonly benchmarksTried?: readonly string[];
  readonly seat?: string;
  readonly matchCount?: number;
  readonly districtCodes?: readonly string[];
  readonly legislatorCount?: number;
  readonly rosterComplete?: boolean;
  readonly httpStatus: number;
  readonly durationMs: number;
  readonly err?: unknown;
}

const ERROR_LEVEL_KINDS: ReadonlySet<LookupOutcomeKind> = new Set([
  'census-contract-violation',
  'district-reference',
  'failed',
]);

/** info, or warn for layer-missing, or error for the contract, reference and failed kinds. */
export function lookupLogLevel(kind: LookupOutcomeKind): LookupLogLevel {
  if (kind === 'layer-missing') {
    return 'warn';
  }
  return ERROR_LEVEL_KINDS.has(kind) ? 'error' : 'info';
}

/** Pure: the fields of the request line, picked one by one (never a spread of input). */
export function toLookupLogRecord(
  outcome: LookupOutcome,
  httpStatus: number,
  durationMs: number,
): LookupLogRecord {
  const common = { outcome: lookupOutcomeKindOf(outcome), httpStatus, durationMs };
  switch (outcome.kind) {
    case 'resolved': {
      const { resolution, legislators } = outcome.lookup;
      return {
        ...common,
        benchmark: resolution.benchmark,
        districtCodes: listRepresentations(legislators).map(({ district }) => district.code),
        legislatorCount: listCurrentLegislators(legislators).length,
        rosterComplete: isRosterComplete(legislators),
      };
    }
    case 'miss': {
      const { miss } = outcome;
      switch (miss.kind) {
        case 'no-match':
          return { ...common, benchmarksTried: [...miss.benchmarksTried] };
        case 'ambiguous':
          return { ...common, benchmark: miss.benchmark, matchCount: miss.matchCount };
        case 'outside-indiana':
          return { ...common, benchmark: miss.benchmark };
        case 'layer-missing':
        case 'placeholder-district':
          return { ...common, benchmark: miss.benchmark, seat: miss.seat };
        default:
          return assertNever(miss, 'Unhandled resolution miss');
      }
    }
    case 'census-unavailable':
    case 'census-contract-violation':
    case 'district-reference':
    case 'failed':
    case 'client-gone':
      return { ...common, err: outcome.error };
    default:
      return common;
  }
}

/** Writes the request line at its level. */
export function writeLookupLog(logger: Logger, record: LookupLogRecord): void {
  const level = lookupLogLevel(record.outcome);
  if (level === 'error') {
    logger.error(record, LOOKUP_REQUEST_FINISHED_MESSAGE);
  } else if (level === 'warn') {
    logger.warn(record, LOOKUP_REQUEST_FINISHED_MESSAGE);
  } else {
    logger.info(record, LOOKUP_REQUEST_FINISHED_MESSAGE);
  }
}

/** Once per process, in production, on the first loopback client address (design §6.1). No address. */
export function writeSharedBucketWarning(logger: Logger): void {
  logger.warn(SHARED_BUCKET_WARNING_MESSAGE);
}

/** The message of the line written when the read-only pool reports an idle-client error. */
export const DATABASE_POOL_ERROR_MESSAGE = 'web database pool error';

/** The pool-error line's fields: the error's class and code, never its message. */
export interface DatabasePoolErrorRecord {
  readonly errorName: string;
  readonly errorCode: string | null;
}

/** Pure: a pool error → its closed-vocabulary record (pg messages can quote the connection). */
export function toDatabasePoolErrorRecord(error: unknown): DatabasePoolErrorRecord {
  if (!(error instanceof Error)) {
    return { errorName: 'non-error', errorCode: null };
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : null;
  return { errorName: error.name, errorCode: code };
}

/**
 * Logs an error the pg pool emits for an idle client (the server lost its connection). pg requires a
 * listener in long-running processes: an unhandled 'error' event would end the server (db client.ts).
 */
export function writeDatabasePoolError(logger: Logger, error: unknown): void {
  logger.error(toDatabasePoolErrorRecord(error), DATABASE_POOL_ERROR_MESSAGE);
}

/** Written when the services cannot even be built (a bad environment), so there is no logger yet. */
let fallbackLogger: Logger | undefined;

/** The request line for a request that failed before the services existed. */
export function writeServicesUnavailable(record: LookupLogRecord): void {
  fallbackLogger ??= createLogger({ bindings: { component: 'web-lookup' } });
  writeLookupLog(fallbackLogger, record);
}
