/**
 * The ingest package's integration-test database: one throwaway database per test file on the
 * TEST_DATABASE_URL server, migrated once, truncated before every test, dropped afterwards.
 *
 * Why not `useTestDatabase()`: that helper serializes every integration file of the whole run on one
 * advisory lock and waits in `beforeAll` under the 30 s hook timeout. With the db package's files and
 * these together, files queued behind the lock time out on a busy machine. A database per file keeps
 * these files out of that queue: they neither wait for nor delay the db package's files.
 */
import { randomBytes } from 'node:crypto';
import {
  applyMigrations,
  createDatabase,
  type Database,
  type DatabaseHandle,
  dropDatabase,
  parseDatabaseConnectionString,
  recreateDatabase,
} from '@just-us/db';
import {
  connectTestDatabase,
  resolveTestDatabaseConnectionString,
  TEST_DATABASE_NAME_SUFFIX,
  truncateAllTables,
} from '@just-us/db/testing';
import { afterAll, beforeAll, beforeEach } from 'vitest';

const DATABASE_NAME_RANDOM_BYTES = 6;
const POOL_SIZE = 4;
const CONNECTION_TIMEOUT_MILLIS = 3_000;

/** Lazy access to the file's database, available inside tests and hooks. */
export interface IsolatedTestDatabase {
  readonly db: Database;
  readonly pool: DatabaseHandle['pool'];
  /** For code under test that opens its own connection (the CLI command). */
  readonly connectionString: string;
}

/**
 * Registers `beforeAll` (fail fast if the server is unreachable, create `<base>_ingest_<hex>_test`,
 * migrate), `beforeEach` (truncate every table), and `afterAll` (disconnect, drop).
 */
export function useIsolatedTestDatabase(): IsolatedTestDatabase {
  let handle: DatabaseHandle | undefined;
  let connectionString: string | undefined;

  const current = (): { readonly handle: DatabaseHandle; readonly connectionString: string } => {
    if (handle === undefined || connectionString === undefined) {
      throw new Error(
        'useIsolatedTestDatabase(): only available inside tests and hooks, after beforeAll has run',
      );
    }
    return { handle, connectionString };
  };

  beforeAll(async () => {
    const base = resolveTestDatabaseConnectionString();
    const probe = await connectTestDatabase();
    await probe.close();
    const baseName = parseDatabaseConnectionString(base).databaseName;
    const stem = baseName.slice(0, baseName.length - TEST_DATABASE_NAME_SUFFIX.length);
    const url = new URL(base);
    url.pathname = `/${stem}_ingest_${randomBytes(DATABASE_NAME_RANDOM_BYTES).toString('hex')}${TEST_DATABASE_NAME_SUFFIX}`;
    connectionString = url.toString();
    await recreateDatabase(connectionString);
    handle = createDatabase({
      connectionString,
      maxConnections: POOL_SIZE,
      connectionTimeoutMillis: CONNECTION_TIMEOUT_MILLIS,
    });
    await applyMigrations(handle);
  });

  beforeEach(async () => {
    await truncateAllTables(current().handle.db);
  });

  afterAll(async () => {
    await handle?.close();
    if (connectionString !== undefined) {
      await dropDatabase(connectionString);
    }
  });

  return {
    get db(): Database {
      return current().handle.db;
    },
    get pool(): DatabaseHandle['pool'] {
      return current().handle.pool;
    },
    get connectionString(): string {
      return current().connectionString;
    },
  };
}
