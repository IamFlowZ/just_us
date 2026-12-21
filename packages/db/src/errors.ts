/**
 * Typed errors for the db package. Each carries a stable `code` so callers can branch without
 * string-matching messages. Every one is a `JustUsError` (the shared error base, M1-03), so
 * `isJustUsError`, `hasErrorCode`, `serializeError` and every CLI's formatter treat them like any
 * other project error.
 */
import { JustUsError } from '@just-us/shared';

export const DB_ERROR_CODES = {
  configuration: 'DB_CONFIGURATION',
  invalidLoaderArgument: 'DB_INVALID_LOADER_ARGUMENT',
  duplicateKeyInBatch: 'DB_DUPLICATE_KEY_IN_BATCH',
  childParentMismatch: 'DB_CHILD_PARENT_MISMATCH',
  upsertRowMissing: 'DB_UPSERT_ROW_MISSING',
  testDatabaseUnavailable: 'DB_TEST_DATABASE_UNAVAILABLE',
  unsafeTestDatabase: 'DB_UNSAFE_TEST_DATABASE',
  advisoryLockTimeout: 'DB_ADVISORY_LOCK_TIMEOUT',
  resetRefused: 'DB_RESET_REFUSED',
  scriptUsage: 'DB_SCRIPT_USAGE',
  transactionRollbackFailed: 'DB_TRANSACTION_ROLLBACK_FAILED',
  advisoryLockLost: 'DB_ADVISORY_LOCK_LOST',
} as const;
/** Stable machine-readable codes carried by every `DbError`. */
export type DbErrorCode = (typeof DB_ERROR_CODES)[keyof typeof DB_ERROR_CODES];

const FIRST_PRINTABLE_CODE_POINT = 0x20;
const DELETE_CODE_POINT = 0x7f;
const HEXADECIMAL_RADIX = 16;
const UNICODE_ESCAPE_DIGITS = 4;

/**
 * Replaces control characters with `\uXXXX` escapes so a value copied from a source can never put
 * a raw control character into an error message. Postgres `text` cannot store NUL, so a message
 * containing one could not be saved to `ingest_runs.error`.
 */
function escapeControlCharacters(text: string): string {
  return Array.from(text, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint < FIRST_PRINTABLE_CODE_POINT || codePoint === DELETE_CODE_POINT
      ? `\\u${codePoint.toString(HEXADECIMAL_RADIX).padStart(UNICODE_ESCAPE_DIGITS, '0')}`
      : character;
  }).join('');
}

/** Options every `DbError` accepts: the underlying cause and log-safe context. */
export interface DbErrorOptions {
  readonly cause?: unknown;
  /** Log-safe detail only: never credentials, connection strings, or addresses. */
  readonly context?: Readonly<Record<string, unknown>>;
}

/**
 * Base class of every error thrown by this package. A `JustUsError`, so `isJustUsError`,
 * `hasErrorCode`, `serializeError` and every CLI's formatter treat db errors like any other project
 * error. Codes keep their `DB_` prefix; `name` is the concrete class; `context` defaults to `{}`.
 */
export class DbError extends JustUsError<DbErrorCode> {
  constructor(code: DbErrorCode, message: string, options?: DbErrorOptions) {
    super({ code, message, cause: options?.cause, context: options?.context });
  }
}

/** A connection string or environment variable is missing or malformed. */
export class DatabaseConfigurationError extends DbError {
  constructor(message: string, options?: ErrorOptions) {
    super(DB_ERROR_CODES.configuration, message, options);
  }
}

/** A loader primitive was called with arguments it cannot work with (programmer error). */
export class InvalidLoaderArgumentError extends DbError {
  constructor(message: string) {
    super(DB_ERROR_CODES.invalidLoaderArgument, message);
  }
}

/**
 * Two rows in one batch share a natural key. Postgres would reject the statement with
 * "ON CONFLICT DO UPDATE command cannot affect row a second time"; failing before the query
 * names the offending keys instead. Keys appear in the message with control characters escaped,
 * so the message is always safe to store and log; `duplicateKeys` holds them verbatim.
 */
export class DuplicateKeyInBatchError extends DbError {
  readonly tableName: string;
  readonly duplicateKeys: ReadonlyArray<string>;

  constructor(tableName: string, duplicateKeys: ReadonlyArray<string>) {
    super(
      DB_ERROR_CODES.duplicateKeyInBatch,
      `Batch for "${tableName}" contains duplicate keys (${duplicateKeys.map(escapeControlCharacters).join(', ')}); deduplicate rows before loading`,
    );
    this.tableName = tableName;
    this.duplicateKeys = duplicateKeys;
  }
}

/** A child row passed to replaceChildSet names a different parent than the call. */
export class ChildParentMismatchError extends DbError {
  readonly tableName: string;
  readonly expectedParentId: string;
  readonly actualParentId: unknown;

  constructor(tableName: string, expectedParentId: string, actualParentId: unknown) {
    super(
      DB_ERROR_CODES.childParentMismatch,
      `Row for "${tableName}" belongs to parent ${JSON.stringify(actualParentId)} but the set is being replaced for parent "${expectedParentId}"`,
    );
    this.tableName = tableName;
    this.expectedParentId = expectedParentId;
    this.actualParentId = actualParentId;
  }
}

/**
 * An upsert statement succeeded but no row came back for one of its input keys, neither from
 * RETURNING nor from the follow-up lookup. This is an impossible state (a loader bug), so it is
 * thrown inside the loader's transaction and the whole batch rolls back.
 */
export class UpsertRowMissingError extends DbError {
  readonly tableName: string;
  readonly key: string;

  constructor(tableName: string, key: string) {
    super(
      DB_ERROR_CODES.upsertRowMissing,
      `Upsert into "${tableName}" produced no row for key ${escapeControlCharacters(key)}; the batch was rolled back`,
    );
    this.tableName = tableName;
    this.key = key;
  }
}

/** TEST_DATABASE_URL is missing or the database does not answer. */
export class TestDatabaseUnavailableError extends DbError {
  constructor(message: string, options?: ErrorOptions) {
    super(DB_ERROR_CODES.testDatabaseUnavailable, message, options);
  }
}

/** Refuses to truncate a database whose name does not mark it as a test database. */
export class UnsafeTestDatabaseError extends DbError {
  readonly databaseName: string;

  constructor(databaseName: string, requiredSuffix: string) {
    super(
      DB_ERROR_CODES.unsafeTestDatabase,
      `Refusing to use "${databaseName}" as the test database: its name must end with "${requiredSuffix}" because integration tests truncate every table`,
    );
    this.databaseName = databaseName;
  }
}

const MILLISECONDS_PER_SECOND = 1_000;

/**
 * A lock wait ran past its timeout (SQLSTATE 55P03, `lock_timeout`): another session holds the
 * lock. Thrown instead of letting the wait run into a test hook's timeout, so the failure names the
 * lock and what to do. Lock timeouts are not retried: a wait this long means the lock is held for
 * longer than a whole hook budget, and a retry would hide that.
 */
export class AdvisoryLockTimeoutError extends DbError {
  readonly lockKey: number;
  readonly timeoutMillis: number;

  /**
   * `wait` is the `AdvisoryLockWait` that ran out; `cause` is the 55P03 error or the abandonment
   * reason. `abortedAfterMillis` is set when the caller gave the wait up before its limit, so the
   * message says so instead of claiming a timeout.
   */
  constructor(
    lockKey: number,
    wait: { readonly timeoutMillis: number; readonly lockName: string; readonly remedy: string },
    cause: unknown,
    abortedAfterMillis?: number,
  ) {
    const limitSeconds = wait.timeoutMillis / MILLISECONDS_PER_SECOND;
    const headline =
      abortedAfterMillis === undefined
        ? `Timed out after ${limitSeconds} s waiting for ${wait.lockName}`
        : `Gave up waiting for ${wait.lockName} after ${(abortedAfterMillis / MILLISECONDS_PER_SECOND).toFixed(1)} s, before its ${limitSeconds} s limit`;
    super(
      DB_ERROR_CODES.advisoryLockTimeout,
      `${headline} (advisory lock ${lockKey}): ${wait.remedy}`,
      {
        cause,
        context: {
          lockKey,
          timeoutMillis: wait.timeoutMillis,
          ...(abortedAfterMillis === undefined ? {} : { abortedAfterMillis }),
        },
      },
    );
    this.lockKey = lockKey;
    this.timeoutMillis = wait.timeoutMillis;
  }
}

/**
 * The connection holding a session advisory lock (the migration lock) emitted `error` while the
 * locked work ran: the session, and the lock with it, was gone, so the work was not serialised
 * (M2-18 review). `cause` is the connection error.
 */
export class AdvisoryLockLostError extends DbError {
  readonly lockKey: number;

  constructor(lockKey: number, lockName: string, cause: unknown) {
    super(
      DB_ERROR_CODES.advisoryLockLost,
      `Lost ${lockName} (advisory lock ${lockKey}) while holding it: its connection failed, so the work ran unprotected; re-run it`,
      { cause, context: { lockKey } },
    );
    this.lockKey = lockKey;
  }
}

/** Why `db-reset` refused a database. */
export const DATABASE_RESET_REFUSAL_REASONS = ['remote-host', 'protected-name'] as const;
/** One of `DATABASE_RESET_REFUSAL_REASONS`. */
export type DatabaseResetRefusalReason = (typeof DATABASE_RESET_REFUSAL_REASONS)[number];

/**
 * What each refusal says after `Refusing to reset <variable> (<description>): `. The flag and the
 * suffix are spelled out here because `reset-guard.ts` (which owns them) imports this module;
 * `reset-guard.test.ts` pins that the two stay in step.
 */
const DATABASE_RESET_REFUSAL_EXPLANATIONS: Readonly<Record<DatabaseResetRefusalReason, string>> = {
  'remote-host':
    'it is not on this machine. db-reset only resets local databases (localhost, 127.0.0.1, ::1, or a Unix socket); pass --i-know-this-is-remote to reset a remote one.',
  'protected-name':
    'databases named *_production are never reset. Drop it by hand if you really mean to.',
};

/** `db-reset` refused a database before running any statement (see `assertDatabaseResettable`). */
export class DatabaseResetRefusedError extends DbError {
  readonly reason: DatabaseResetRefusalReason;
  /** `host:port/database`, never credentials. */
  readonly databaseDescription: string;

  constructor(reason: DatabaseResetRefusalReason, variable: string, databaseDescription: string) {
    super(
      DB_ERROR_CODES.resetRefused,
      `Refusing to reset ${variable} (${databaseDescription}): ${DATABASE_RESET_REFUSAL_EXPLANATIONS[reason]}`,
      { context: { reason, variable, databaseDescription } },
    );
    this.reason = reason;
    this.databaseDescription = databaseDescription;
  }
}

/** A script was called with arguments it does not accept. The message ends with the usage line. */
export class ScriptUsageError extends DbError {
  constructor(problem: string, usage: string) {
    super(DB_ERROR_CODES.scriptUsage, `${problem}\n${usage}`);
  }
}

/** How deep `rootCauseOf` follows `cause` links before it stops (guards against cycles). */
const MAX_CAUSE_DEPTH = 8;

/** The message and code of the deepest `Error` in a cause chain. */
export interface RootCause {
  readonly message: string;
  /** SQLSTATE, pg/Node error code, or project code; null when the root carries none. */
  readonly code: string | null;
}

function errorCodeOf(error: Error): string | null {
  const code: unknown = (error as { readonly code?: unknown }).code;
  return typeof code === 'string' && code.length > 0 ? code : null;
}

/**
 * The deepest `Error` in a cause chain (bounded at depth 8) and its string `code`, if any. Pure.
 * Drizzle wraps a failed statement in `DrizzleQueryError` ("Failed query: … params: …") whose
 * `cause` is the pg error; the root is the pg error, so its SQLSTATE and message come back here
 * and the SQL text and bind parameters of the wrapper do not.
 */
export function rootCauseOf(error: unknown): RootCause {
  if (!(error instanceof Error)) {
    return { message: String(error), code: null };
  }
  let deepest: Error = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    const next: unknown = deepest.cause;
    if (!(next instanceof Error) || next === deepest) {
      break;
    }
    deepest = next;
  }
  return { message: escapeControlCharacters(deepest.message), code: errorCodeOf(deepest) };
}

function describeRootCause(cause: RootCause): string {
  return cause.code === null ? cause.message : `${cause.code}: ${cause.message}`;
}

/**
 * A transaction body failed and so did its rollback (the connection was lost). `cause` is the body's
 * error. The message leads with the root cause's SQLSTATE and message, for example
 * "Transaction failed (57P01: terminating connection due to administrator command); rollback also failed
 * (Connection terminated unexpectedly)". The root cause is the deepest `Error` in the cause chain, so
 * Drizzle's "Failed query: … params: …" wrapper text, and the SQL parameters in it, stay out of the message.
 */
export class TransactionRollbackFailedError extends DbError {
  /** The error the rollback (or rollback to savepoint) itself raised. */
  readonly rollbackError: unknown;

  constructor(input: { readonly original: unknown; readonly rollbackError: unknown }) {
    const original = rootCauseOf(input.original);
    const rollback = rootCauseOf(input.rollbackError);
    super(
      DB_ERROR_CODES.transactionRollbackFailed,
      `Transaction failed (${describeRootCause(original)}); rollback also failed (${describeRootCause(rollback)})`,
      {
        cause: input.original,
        context: { originalCode: original.code, rollbackCode: rollback.code },
      },
    );
    this.rollbackError = input.rollbackError;
  }
}
