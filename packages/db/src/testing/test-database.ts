/**
 * Building blocks for integration tests: connect to TEST_DATABASE_URL, migrate once, truncate
 * between tests. Fails fast with actionable messages instead of hanging or trashing the wrong
 * database.
 */
import { getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import type pg from 'pg';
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
const TEST_CONNECTION_TIMEOUT_MILLIS = 3_000;
const TEST_POOL_SIZE = 4;

/** A connected test database. */
export interface TestDatabase extends DatabaseHandle {
  readonly connectionString: string;
  readonly databaseName: string;
}

/** Reads and validates TEST_DATABASE_URL without connecting. */
export function resolveTestDatabaseConnectionString(): string {
  const connectionString = process.env[TEST_DATABASE_URL_VARIABLE];
  if (connectionString === undefined || connectionString.trim().length === 0) {
    throw new TestDatabaseUnavailableError(
      `${TEST_DATABASE_URL_VARIABLE} is not set. Integration tests need Postgres: run \`just up\`, copy .env.example to .env, and run tests through \`just test\` so .env is loaded.`,
    );
  }
  const { databaseName } = parseDatabaseConnectionString(connectionString);
  if (!databaseName.endsWith(TEST_DATABASE_NAME_SUFFIX)) {
    throw new UnsafeTestDatabaseError(databaseName, TEST_DATABASE_NAME_SUFFIX);
  }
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
 * Connects to TEST_DATABASE_URL and proves the connection with a round trip. Throws
 * `TestDatabaseUnavailableError` within a few seconds when the database cannot be reached.
 */
export async function connectTestDatabase(): Promise<TestDatabase> {
  const connectionString = resolveTestDatabaseConnectionString();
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

/**
 * Takes the test-database advisory lock on a dedicated connection. Vitest runs test files in
 * parallel workers; holding this lock for the life of a file keeps two files from truncating
 * each other's data. Returns the release function.
 */
export async function acquireTestDatabaseLock(pool: pg.Pool): Promise<() => Promise<void>> {
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [TEST_DATABASE_ADVISORY_LOCK_KEY]);
  } catch (error) {
    client.release();
    throw error;
  }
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
