/**
 * A throwaway empty database beside the test database, for tests that need to prove behaviour
 * on a database that has never been migrated.
 */
import { randomBytes } from 'node:crypto';
import { createDatabase, type DatabaseHandle } from '../client.js';
import {
  dropDatabase,
  parseDatabaseConnectionString,
  recreateDatabase,
  reencodeLikeNodePostgres,
} from '../database-admin.js';
import { buildFreshDatabaseName, THROWAWAY_DATABASE_RANDOM_BYTES } from '../throwaway-databases.js';
import { connectTestDatabase, resolveTestDatabaseConnectionString } from './test-database.js';

const FRESH_POOL_SIZE = 2;
const FRESH_CONNECTION_TIMEOUT_MILLIS = 3_000;

/** A connected, never-migrated database created by `withFreshDatabase`. */
export interface FreshDatabase {
  readonly handle: DatabaseHandle;
  readonly connectionString: string;
  readonly databaseName: string;
}

/**
 * `baseConnectionString` (TEST_DATABASE_URL) pointed at a new fresh name on the same server:
 * `<test database>_fresh_<12 hex>` (`buildFreshDatabaseName`), the shape `just db-clean-test`
 * recognizes when a killed run leaves the database behind. Derived from the string node-postgres
 * parses, so the credentials and server are the ones the base reaches. Creates nothing.
 */
export function buildFreshDatabaseConnectionString(baseConnectionString: string): string {
  const base = parseDatabaseConnectionString(baseConnectionString);
  const databaseName = buildFreshDatabaseName(
    base.databaseName,
    randomBytes(THROWAWAY_DATABASE_RANDOM_BYTES).toString('hex'),
  );
  const url = new URL(reencodeLikeNodePostgres(baseConnectionString));
  url.pathname = `/${databaseName}`;
  return url.toString();
}

/** A fresh database from `createFreshDatabase`, with the function that disconnects and drops it. */
export interface DisposableFreshDatabase extends FreshDatabase {
  /** Closes the pool and drops the database. Safe to call once; the caller owns that rule. */
  readonly dispose: () => Promise<void>;
}

/** Options of `createFreshDatabase`. */
export interface CreateFreshDatabaseOptions {
  /** Pool size of the returned handle (default 2: enough for one test's own queries). */
  readonly maxConnections?: number;
}

/**
 * Creates an empty database named `<test database>_fresh_<random>` on the test server and connects
 * to it; the caller must `dispose()` it. Fails fast, like `connectTestDatabase`, when the server is
 * unreachable. For a scope that spans hooks (`useFreshTestDatabase`); prefer `withFreshDatabase`
 * when one callback covers the whole use.
 */
export async function createFreshDatabase(
  options: CreateFreshDatabaseOptions = {},
): Promise<DisposableFreshDatabase> {
  const probe = await connectTestDatabase();
  await probe.close();

  const connectionString = buildFreshDatabaseConnectionString(
    resolveTestDatabaseConnectionString(),
  );
  const { databaseName } = parseDatabaseConnectionString(connectionString);

  await recreateDatabase(connectionString);
  const handle = createDatabase({
    connectionString,
    maxConnections: options.maxConnections ?? FRESH_POOL_SIZE,
    connectionTimeoutMillis: FRESH_CONNECTION_TIMEOUT_MILLIS,
  });
  const dispose = async (): Promise<void> => {
    try {
      await handle.close();
    } finally {
      await dropDatabase(connectionString);
    }
  };
  return { handle, connectionString, databaseName, dispose };
}

/**
 * Creates an empty database named `<test database>_fresh_<random>` on the test server, runs
 * `use` against it, and drops it afterwards (also on failure). Fails fast, like
 * `connectTestDatabase`, when the server is unreachable.
 */
export async function withFreshDatabase<T>(use: (fresh: FreshDatabase) => Promise<T>): Promise<T> {
  const { dispose, ...fresh } = await createFreshDatabase();
  try {
    return await use(fresh);
  } finally {
    await dispose();
  }
}
