/**
 * Typed errors shared by every ingest command (federal, senate, indiana), and the classifier that
 * decides how far a failure reaches: one item, or the whole step.
 */
import { DuplicateKeyInBatchError } from '@just-us/db';
import {
  HttpAbortedError,
  HttpMissError,
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
  JustUsError,
  serializeError,
} from '@just-us/shared';

/** Stable codes of the ingest errors, `INGEST_` prefixed so they stay globally unique. */
export const INGEST_ERROR_CODES = {
  /** Bad CLI input, including a congress a step does not support. */
  INGEST_INVALID_ARGUMENT: 'INGEST_INVALID_ARGUMENT',
  /** CONGRESS_API_KEY is absent. */
  INGEST_MISSING_API_KEY: 'INGEST_MISSING_API_KEY',
  /** Another ingest run of the same family holds the advisory lock. */
  INGEST_ALREADY_RUNNING: 'INGEST_ALREADY_RUNNING',
  /** A step needs tracked legislators and there are none yet. */
  INGEST_NO_TRACKED_MEMBERS: 'INGEST_NO_TRACKED_MEMBERS',
  /** A payload passed its schema but breaks an invariant we rely on. */
  INGEST_SOURCE_DATA: 'INGEST_SOURCE_DATA',
  /** Too many consecutive transport failures in one step: the source is down. */
  INGEST_SOURCE_UNAVAILABLE: 'INGEST_SOURCE_UNAVAILABLE',
} as const;
/** One of {@link INGEST_ERROR_CODES}. */
export type IngestErrorCode = (typeof INGEST_ERROR_CODES)[keyof typeof INGEST_ERROR_CODES];

/** One problem with one CLI option. */
export interface IngestArgumentIssue {
  /** The flag, e.g. `--since`. */
  readonly option: string;
  readonly problem: string;
}

function formatArgumentIssues(issues: readonly IngestArgumentIssue[]): string {
  const noun = issues.length === 1 ? 'problem' : 'problems';
  return [
    `Invalid arguments (${issues.length} ${noun}):`,
    ...issues.map((issue) => `  - ${issue.option}: ${issue.problem}`),
  ].join('\n');
}

/** Every invalid CLI option at once, like `EnvValidationError`. Exit code 2. */
export class InvalidIngestArgumentError extends JustUsError<
  typeof INGEST_ERROR_CODES.INGEST_INVALID_ARGUMENT
> {
  readonly issues: readonly IngestArgumentIssue[];

  constructor(issues: readonly IngestArgumentIssue[]) {
    super({
      code: INGEST_ERROR_CODES.INGEST_INVALID_ARGUMENT,
      message: formatArgumentIssues(issues),
      context: { options: issues.map((issue) => issue.option) },
    });
    this.issues = Object.freeze(issues.map((issue) => Object.freeze({ ...issue })));
  }
}

/** The environment has no value for an API key the command needs. Exit code 2. */
export class MissingApiKeyError extends JustUsError<
  typeof INGEST_ERROR_CODES.INGEST_MISSING_API_KEY
> {
  readonly variable: 'CONGRESS_API_KEY';

  constructor(variable: 'CONGRESS_API_KEY') {
    super({
      code: INGEST_ERROR_CODES.INGEST_MISSING_API_KEY,
      message: `${variable} is not set. Register a key at https://api.congress.gov/sign-up/ and put it in .env.`,
      context: { variable },
    });
    this.variable = variable;
  }
}

/** `pg_try_advisory_lock` said another run holds the lock. Nothing was written. Exit code 1. */
export class IngestAlreadyRunningError extends JustUsError<
  typeof INGEST_ERROR_CODES.INGEST_ALREADY_RUNNING
> {
  readonly lockKey: number;

  constructor(lockKey: number) {
    super({
      code: INGEST_ERROR_CODES.INGEST_ALREADY_RUNNING,
      message: `Another ingest run holds advisory lock ${lockKey}; wait for it to finish`,
      context: { lockKey },
    });
    this.lockKey = lockKey;
  }
}

/** A step for the current congress found no tracked legislators. */
export class NoTrackedMembersError extends JustUsError<
  typeof INGEST_ERROR_CODES.INGEST_NO_TRACKED_MEMBERS
> {
  readonly congress: number;

  constructor(congress: number, hint = 'run `just ingest federal --only members` first') {
    super({
      code: INGEST_ERROR_CODES.INGEST_NO_TRACKED_MEMBERS,
      message: `No tracked legislators for the ${congress} congress: ${hint}`,
      context: { congress },
    });
    this.congress = congress;
  }
}

/** Sources a `SourceDataError` can name. */
export const SOURCE_DATA_SOURCES = [
  'congress.gov',
  'house-clerk',
  'senate.gov',
  'congress-legislators',
] as const;
/** One of {@link SOURCE_DATA_SOURCES}. */
export type SourceDataSource = (typeof SOURCE_DATA_SOURCES)[number];

/** Entities a `SourceDataError` can name. The last four are senate.gov's (M1-05). */
export const SOURCE_DATA_ENTITIES = [
  'member',
  'member-legislation',
  'bill',
  'bill-action',
  'bill-text',
  'house-vote',
  'roll-call',
  'senate-vote',
  'senate-vote-menu',
  'cvc-member-data',
  'current-legislators',
] as const;
/** One of {@link SOURCE_DATA_ENTITIES}. */
export type SourceDataEntity = (typeof SOURCE_DATA_ENTITIES)[number];

/** Constructor input of {@link SourceDataError}. */
export interface SourceDataErrorInput {
  readonly source: SourceDataSource;
  readonly entity: SourceDataEntity;
  /** The item: '119-hr-1234', 'B001299', '119-2-123'. */
  readonly key: string;
  /** What is wrong, without source values that could be personal data. */
  readonly problem: string;
  /** Log-safe detail, e.g. `{ invariant: 'tally-mismatch' }` for senate.gov. */
  readonly context?: Readonly<Record<string, unknown>> | undefined;
  readonly cause?: unknown;
}

/**
 * A payload passed zod but breaks an invariant the mapping relies on (a House term with district 0,
 * a text URL naming another bill). Fails that item only. Message:
 * `congress.gov bill 119-hr-1234: text format URL names BILLS-119hr1235ih`.
 */
export class SourceDataError extends JustUsError<typeof INGEST_ERROR_CODES.INGEST_SOURCE_DATA> {
  readonly source: SourceDataSource;
  readonly entity: SourceDataEntity;
  readonly key: string;

  constructor(input: SourceDataErrorInput) {
    super({
      code: INGEST_ERROR_CODES.INGEST_SOURCE_DATA,
      message: `${input.source} ${input.entity} ${input.key}: ${input.problem}`,
      cause: input.cause,
      context: { source: input.source, entity: input.entity, key: input.key, ...input.context },
    });
    this.source = input.source;
    this.entity = input.entity;
    this.key = input.key;
  }
}

/** The breaker: this many consecutive transport failures end the step. `cause` is the last one. */
export class SourceUnavailableError extends JustUsError<
  typeof INGEST_ERROR_CODES.INGEST_SOURCE_UNAVAILABLE
> {
  readonly consecutiveFailures: number;
  readonly lastItemKey: string;

  constructor(input: {
    readonly consecutiveFailures: number;
    readonly lastItemKey: string;
    readonly cause: unknown;
  }) {
    super({
      code: INGEST_ERROR_CODES.INGEST_SOURCE_UNAVAILABLE,
      message: `${input.consecutiveFailures} consecutive items failed in transport (last: ${input.lastItemKey}); the source looks unavailable`,
      cause: input.cause,
      context: {
        consecutiveFailures: input.consecutiveFailures,
        lastItemKey: input.lastItemKey,
      },
    });
    this.consecutiveFailures = input.consecutiveFailures;
    this.lastItemKey = input.lastItemKey;
  }
}

/** How far a thrown error reaches: one item, one item that counts toward the breaker, or the step. */
export const ITEM_ERROR_CLASSES = ['item', 'transport', 'fatal'] as const;
/** One of {@link ITEM_ERROR_CLASSES}. */
export type ItemErrorClass = (typeof ITEM_ERROR_CLASSES)[number];

/** Statuses that mean the key is bad or blocked: every item would fail, so the step stops. */
const FATAL_HTTP_STATUSES: ReadonlySet<number> = new Set([401, 403]);
/** SQLSTATE class 23: integrity constraint violations, local to one item's transaction. */
const INTEGRITY_VIOLATION_SQLSTATE = /^23[0-9A-Z]{3}$/;
/** Cause chains longer than this are not followed (and cyclic chains end). */
const MAX_CAUSE_DEPTH = 8;

function readStringCode(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('code' in value)) {
    return undefined;
  }
  return typeof value.code === 'string' ? value.code : undefined;
}

/** True when `error` or its cause chain holds a Postgres integrity-constraint violation. */
export function hasIntegrityViolationCause(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH && current !== undefined; depth += 1) {
    const code = readStringCode(current);
    if (code !== undefined && INTEGRITY_VIOLATION_SQLSTATE.test(code)) {
      return true;
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

/**
 * `processItem`'s classifier (design §5):
 * - `HttpRetryExhaustedError` → `transport` (an item failure that counts toward the breaker);
 * - `HttpStatusError` 401/403 and `HttpAbortedError` → `fatal` (every item would fail);
 * - other `HttpStatusError`, `HttpMissError`, `HttpSchemaMismatchError`, `SourceDataError`,
 *   `DuplicateKeyInBatchError`, and Postgres integrity violations (SQLSTATE 23…) → `item`;
 * - everything else, programmer errors and lost connections included → `fatal`.
 */
export function classifyItemError(error: unknown): ItemErrorClass {
  if (error instanceof HttpRetryExhaustedError) {
    return 'transport';
  }
  if (error instanceof HttpAbortedError) {
    return 'fatal';
  }
  if (error instanceof HttpStatusError) {
    return FATAL_HTTP_STATUSES.has(error.status) ? 'fatal' : 'item';
  }
  if (
    error instanceof HttpMissError ||
    error instanceof HttpSchemaMismatchError ||
    error instanceof SourceDataError ||
    error instanceof DuplicateKeyInBatchError
  ) {
    return 'item';
  }
  return hasIntegrityViolationCause(error) ? 'item' : 'fatal';
}

/** `${code}: ${message}` for `ingest_runs.error`; errors without a code use their name. */
export function describeErrorForRun(error: unknown): string {
  if (error instanceof Error) {
    const code = readStringCode(error) ?? error.name;
    return `${code}: ${error.message}`;
  }
  return `non-error: ${serializeError(error).message}`;
}
