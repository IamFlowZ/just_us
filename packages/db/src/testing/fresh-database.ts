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

/**
 * Creates an empty database named `<test database>_fresh_<random>` on the test server, runs
 * `use` against it, and drops it afterwards (also on failure). Fails fast, like
 * `connectTestDatabase`, when the server is unreachable.
 */
export async function withFreshDatabase<T>(use: (fresh: FreshDatabase) => Promise<T>): Promise<T> {
  const probe = await connectTestDatabase();
  await probe.close();

  const connectionString = buildFreshDatabaseConnectionString(
    resolveTestDatabaseConnectionString(),
  );
  const { databaseName } = parseDatabaseConnectionString(connectionString);

  await recreateDatabase(connectionString);
  const handle = createDatabase({
    connectionString,
    maxConnections: FRESH_POOL_SIZE,
    connectionTimeoutMillis: FRESH_CONNECTION_TIMEOUT_MILLIS,
  });
  try {
    return await use({ handle, connectionString, databaseName });
  } finally {
    await handle.close();
    await dropDatabase(connectionString);
  }
}
