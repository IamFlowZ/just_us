/**
 * Vitest wiring for integration tests: one call at the top of a `describe` (or file) gives a
 * migrated, locked test database whose tables are truncated before every test.
 */
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import type { Database } from '../client.js';
import { describeConnectionString } from '../database-admin.js';
import { applyMigrations } from '../migrations.js';
import { dropLeftoverDeleteGuards } from './forbid-deletes.js';
import {
  acquireTestDatabaseLock,
  connectTestDatabase,
  TEST_MIGRATION_LOCK_TIMEOUT_MILLIS,
  type TestDatabase,
  truncateAllTables,
} from './test-database.js';

/** Lazy access to the database `useTestDatabase` connects in `beforeAll`. */
export interface TestDatabaseAccess {
  /** Available inside tests and hooks once `beforeAll` has run. */
  readonly db: Database;
  readonly pool: pg.Pool;
}

/**
 * Registers `beforeAll` (connect, take the file lock, drop delete guards a killed run left
 * behind, migrate), `beforeEach` (truncate every table), and `afterAll` (release, disconnect).
 * Migration is idempotent, so every file can call this and the schema is only applied once per
 * database. Both lock waits are bounded
 * (TEST_DATABASE_LOCK_TIMEOUT_MILLIS, then TEST_MIGRATION_LOCK_TIMEOUT_MILLIS), so a stuck wait
 * fails with an error naming the lock before Vitest's hook timeout.
 */
export function useTestDatabase(): TestDatabaseAccess {
  let connected: TestDatabase | undefined;
  let releaseLock: (() => Promise<void>) | undefined;

  const current = (): TestDatabase => {
    if (connected === undefined) {
      throw new Error(
        'useTestDatabase(): the database is only available inside tests and hooks, after beforeAll has run',
      );
    }
    return connected;
  };

  beforeAll(async () => {
    const testDatabase = await connectTestDatabase();
    connected = testDatabase;
    releaseLock = await acquireTestDatabaseLock(testDatabase.pool, {
      databaseDescription: describeConnectionString(testDatabase.connectionString),
    });
    // Holding the file lock, so no other file can be inside withDeletesForbidden right now.
    await dropLeftoverDeleteGuards(testDatabase.pool);
    await applyMigrations(testDatabase, { lockTimeoutMillis: TEST_MIGRATION_LOCK_TIMEOUT_MILLIS });
  });

  beforeEach(async () => {
    await truncateAllTables(current().db);
  });

  afterAll(async () => {
    await releaseLock?.();
    await connected?.close();
  });

  return {
    get db(): Database {
      return current().db;
    },
    get pool(): pg.Pool {
      return current().pool;
    },
  };
}
