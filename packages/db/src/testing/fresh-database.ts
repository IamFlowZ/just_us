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
} from '../database-admin.js';
import { connectTestDatabase, resolveTestDatabaseConnectionString } from './test-database.js';

const FRESH_DATABASE_SUFFIX_BYTES = 6;
const FRESH_POOL_SIZE = 2;
const FRESH_CONNECTION_TIMEOUT_MILLIS = 3_000;

/** A connected, never-migrated database created by `withFreshDatabase`. */
export interface FreshDatabase {
  readonly handle: DatabaseHandle;
  readonly connectionString: string;
  readonly databaseName: string;
}

/**
 * Creates an empty database named `<test database>_fresh_<random>` on the test server, runs
 * `use` against it, and drops it afterwards (also on failure). Fails fast, like
 * `connectTestDatabase`, when the server is unreachable.
 */
export async function withFreshDatabase<T>(use: (fresh: FreshDatabase) => Promise<T>): Promise<T> {
  const probe = await connectTestDatabase();
  await probe.close();

  const baseConnectionString = resolveTestDatabaseConnectionString();
  const base = parseDatabaseConnectionString(baseConnectionString);
  const databaseName = `${base.databaseName}_fresh_${randomBytes(FRESH_DATABASE_SUFFIX_BYTES).toString('hex')}`;
  const url = new URL(baseConnectionString);
  url.pathname = `/${databaseName}`;
  const connectionString = url.toString();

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
