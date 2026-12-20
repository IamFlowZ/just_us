/**
 * Vitest wiring for integration files too slow to share the test database: one call at the top of
 * a `describe` (or file) gives the file its own migrated throwaway database, truncated before every
 * test and dropped when the file ends.
 *
 * Why not `useTestDatabase()`: that helper serializes every integration file on one advisory lock
 * with a 100 s wait budget. Files that run real `astro build`s hold it for minutes, so the files
 * queued behind them timed out (`AdvisoryLockTimeoutError`, M2-19). A database per file takes no
 * shared lock: it neither waits for nor delays the cheap files that keep `useTestDatabase()`.
 */
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import type { Database } from '../client.js';
import { applyMigrations } from '../migrations.js';
import { createFreshDatabase, type DisposableFreshDatabase } from './fresh-database.js';
import { truncateAllTables } from './test-database.js';

/** Same pool size as the shared test database: suites query while a build reads. */
const FRESH_TEST_DATABASE_POOL_SIZE = 4;

/** Lazy access to the file's own database, available inside tests and hooks after `beforeAll`. */
export interface FreshTestDatabaseAccess {
  readonly db: Database;
  readonly pool: pg.Pool;
  /** The owner connection string of this file's database, for roles and child processes. */
  readonly connectionString: string;
  /** `<test database>_fresh_<12 hex>`, the shape `just db-clean-test` sweeps after a killed run. */
  readonly databaseName: string;
}

/**
 * Registers `beforeAll` (fail fast if the server is unreachable, create
 * `<test database>_fresh_<12 hex>`, migrate), `beforeEach` (truncate every table) and `afterAll`
 * (disconnect, drop). Takes no shared lock. The database is new and private to the file, so nothing
 * else can be migrating or truncating it.
 */
export function useFreshTestDatabase(): FreshTestDatabaseAccess {
  let fresh: DisposableFreshDatabase | undefined;

  const current = (): DisposableFreshDatabase => {
    if (fresh === undefined) {
      throw new Error(
        'useFreshTestDatabase(): the database is only available inside tests and hooks, after beforeAll has run',
      );
    }
    return fresh;
  };

  beforeAll(async () => {
    // Assigned before migrating, so afterAll drops the database even when the migration fails.
    fresh = await createFreshDatabase({ maxConnections: FRESH_TEST_DATABASE_POOL_SIZE });
    await applyMigrations(fresh.handle);
  });

  beforeEach(async () => {
    await truncateAllTables(current().handle.db);
  });

  afterAll(async () => {
    const created = fresh;
    fresh = undefined;
    await created?.dispose();
  });

  return {
    get db(): Database {
      return current().handle.db;
    },
    get pool(): pg.Pool {
      return current().handle.pool;
    },
    get connectionString(): string {
      return current().connectionString;
    },
    get databaseName(): string {
      return current().databaseName;
    },
  };
}
