/**
 * Typed errors for the db package. Each carries a stable `code` so callers can branch without
 * string-matching messages. These will be re-based on the shared error base once
 * `@just-us/shared` ships one (card M1-03).
 */

export const DB_ERROR_CODES = {
  configuration: 'DB_CONFIGURATION',
  invalidLoaderArgument: 'DB_INVALID_LOADER_ARGUMENT',
  duplicateKeyInBatch: 'DB_DUPLICATE_KEY_IN_BATCH',
  childParentMismatch: 'DB_CHILD_PARENT_MISMATCH',
  upsertRowMissing: 'DB_UPSERT_ROW_MISSING',
  testDatabaseUnavailable: 'DB_TEST_DATABASE_UNAVAILABLE',
  unsafeTestDatabase: 'DB_UNSAFE_TEST_DATABASE',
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

/** Base class of every error thrown by this package. */
export class DbError extends Error {
  readonly code: DbErrorCode;

  constructor(code: DbErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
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
