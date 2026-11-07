/**
 * Building blocks for integration tests: connect to TEST_DATABASE_URL, migrate once, truncate
 * between tests. Fails fast with actionable messages instead of hanging or trashing the wrong
 * database.
 */
import { getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import type pg from 'pg';
import { acquireSessionAdvisoryLock } from '../advisory-lock.js';
import { createDatabase, type DatabaseExecutor, type DatabaseHandle } from '../client.js';
import { parseDatabaseConnectionString } from '../database-admin.js';
import { TestDatabaseUnavailableError, UnsafeTestDatabaseError } from '../errors.js';
import * as schema from '../schema/index.js';

/** The environment variable integration tests read. */
export const TEST_DATABASE_URL_VARIABLE = 'TEST_DATABASE_URL';
/** Integration tests truncate every table, so the database name has to say it is a test one. */
export const TEST_DATABASE_NAME_SUFFIX = '_test';
/** Session-level advisory lock that serializes integration test files sharing one database. */
export const TEST_DATABASE_ADVISORY_LOCK_KEY = 726_020_002;
/**
 * How long a test file waits in beforeAll for the shared test database. This is the long wait in
 * practice: files queue behind each other on this lock, up to one file per Vitest worker ahead.
 */
export const TEST_DATABASE_LOCK_TIMEOUT_MILLIS = 100_000;
/**
 * How long a test file waits for the migration lock. It is short because the file already holds
 * the test-database lock, so only a process outside the suite (a manual `db-migrate` against the
 * test database) can be migrating it.
 */
export const TEST_MIGRATION_LOCK_TIMEOUT_MILLIS = 10_000;
// 3 s connection + 100 s + 10 s = 113 s, under vitest's hookTimeout (120 s) with room for the
// migration itself. A wait that runs out surfaces as AdvisoryLockTimeoutError naming the lock,
// never as a bare "Hook timed out". A queued file still gets about as long as the 120 s stopgap gave.
const TEST_CONNECTION_TIMEOUT_MILLIS = 3_000;
const TEST_POOL_SIZE = 4;

/** A connected test database. */
export interface TestDatabase extends DatabaseHandle {
  readonly connectionString: string;
  readonly databaseName: string;
}

/** Options of `connectTestDatabase`. */
export interface ConnectTestDatabaseOptions {
  /**
   * The connection string to use instead of TEST_DATABASE_URL. Tests that probe failure modes
   * inject it, so nothing mutates process.env (M1-09 A18). It is still required to name a `_test`
   * database.
   */
  readonly connectionString?: string;
}

/** Throws `UnsafeTestDatabaseError` unless the database name ends with TEST_DATABASE_NAME_SUFFIX. */
export function assertTestDatabaseName(connectionString: string): void {
  const { databaseName } = parseDatabaseConnectionString(connectionString);
  if (!databaseName.endsWith(TEST_DATABASE_NAME_SUFFIX)) {
    throw new UnsafeTestDatabaseError(databaseName, TEST_DATABASE_NAME_SUFFIX);
  }
}

/**
 * Reads and validates TEST_DATABASE_URL from `environment` (default `process.env`) without
 * connecting: `TestDatabaseUnavailableError` when it is unset or blank, `UnsafeTestDatabaseError`
 * when it does not name a `_test` database.
 */
export function resolveTestDatabaseConnectionString(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const connectionString = environment[TEST_DATABASE_URL_VARIABLE];
  if (connectionString === undefined || connectionString.trim().length === 0) {
    throw new TestDatabaseUnavailableError(
      `${TEST_DATABASE_URL_VARIABLE} is not set. Integration tests need Postgres: run \`just up\`, copy .env.example to .env, and run tests through \`just test\` so .env is loaded.`,
    );
  }
  assertTestDatabaseName(connectionString);
  return connectionString;
}

/**
 * Node reports a refused connection to `localhost` as an AggregateError (one error per resolved
 * address) with an empty message, so dig out something a human can act on.
 */
function describeFailure(cause: unknown): string {
  if (cause instanceof AggregateError) {
    const inner = cause.errors.map(describeFailure).filter((message) => message.length > 0);
    if (inner.length > 0) {
      return [...new Set(inner)].join('; ');
    }
  }
  if (cause instanceof Error) {
    const code = 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined;
    return cause.message.length > 0 ? cause.message : (code ?? cause.name);
  }
  return String(cause);
}

/**
 * Connects to TEST_DATABASE_URL (or the injected `connectionString`, which must also name a `_test`
 * database) and proves the connection with a round trip. Throws `TestDatabaseUnavailableError`
 * within a few seconds when the database cannot be reached.
 */
export async function connectTestDatabase(
  options: ConnectTestDatabaseOptions = {},
): Promise<TestDatabase> {
  const connectionString = options.connectionString ?? resolveTestDatabaseConnectionString();
  assertTestDatabaseName(connectionString);
  const { databaseName, description } = parseDatabaseConnectionString(connectionString);
  const handle = createDatabase({
    connectionString,
    maxConnections: TEST_POOL_SIZE,
    connectionTimeoutMillis: TEST_CONNECTION_TIMEOUT_MILLIS,
  });
  try {
    await handle.pool.query('select 1');
  } catch (cause) {
    // The connection failure is the error that matters; a failure while draining an unusable
    // pool would only hide it.
    await handle.close().catch(() => undefined);
    throw new TestDatabaseUnavailableError(
      `Cannot reach the test database at ${description}: ${describeFailure(cause)}. Start Postgres with \`just up\`.`,
      { cause },
    );
  }
  return { ...handle, connectionString, databaseName };
}

/** Options of `acquireTestDatabaseLock`. */
export interface TestDatabaseLockOptions {
  /** Defaults to TEST_DATABASE_LOCK_TIMEOUT_MILLIS. */
  readonly timeoutMillis?: number;
  /** `host:port/database`, for the timeout message. */
  readonly databaseDescription: string;
  /** Abandons the wait (the file is closing, or its hook budget ran out). */
  readonly signal?: AbortSignal;
}

/**
 * Takes the test-database advisory lock on a dedicated connection, waiting at most
 * `timeoutMillis` (`acquireSessionAdvisoryLock`). Vitest runs test files in parallel workers;
 * holding this lock for the life of a file keeps two files from truncating each other's data. A
 * wait that runs out throws `AdvisoryLockTimeoutError`, whose remedy says that another test file (a
 * slow one, or another worktree pointed at the same TEST_DATABASE_URL) holds the database. A wait
 * abandoned through `signal` (or the client-side deadline) terminates the queued backend through
 * `pool` and destroys its client, so it can never take the lock later with nobody to release it.
 * Returns the release function.
 */
export async function acquireTestDatabaseLock(
  pool: pg.Pool,
  options: TestDatabaseLockOptions,
): Promise<() => Promise<void>> {
  const client = await pool.connect();
  // On failure acquireSessionAdvisoryLock destroys the client itself: it is never pooled again.
  await acquireSessionAdvisoryLock(client, TEST_DATABASE_ADVISORY_LOCK_KEY, {
    timeoutMillis: options.timeoutMillis ?? TEST_DATABASE_LOCK_TIMEOUT_MILLIS,
    lockName: `the test-database lock on ${options.databaseDescription}`,
    remedy:
      'another test file holds it (a slow suite, or another worktree using the same TEST_DATABASE_URL); give each worktree its own test database',
    control: pool,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  let released = false;
  return async () => {
    if (released) {
      return;
    }
    released = true;
    try {
      await client.query('select pg_advisory_unlock($1)', [TEST_DATABASE_ADVISORY_LOCK_KEY]);
    } finally {
      client.release();
    }
  };
}

/** Names of every table in the Drizzle schema, so truncation never misses a new table. */
export function listSchemaTableNames(): ReadonlyArray<string> {
  const exported: ReadonlyArray<unknown> = Object.values(schema);
  return exported
    .filter((value): value is PgTable => is(value, PgTable))
    .map((table) => getTableName(table));
}

/** Empties every schema table in one statement, cascading through foreign keys. */
export async function truncateAllTables(executor: DatabaseExecutor): Promise<void> {
  const tables = sql.join(
    listSchemaTableNames().map((name) => sql.identifier(name)),
    sql`, `,
  );
  await executor.execute(sql`truncate table ${tables} restart identity cascade`);
}
