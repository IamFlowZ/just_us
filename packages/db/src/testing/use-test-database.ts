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
 * How long `beforeAll` may spend in total before its waits are abandoned: under Vitest's
 * hookTimeout (120 s) with room for the error to surface, so a slow file fails with
 * `AdvisoryLockTimeoutError` instead of a bare "Hook timed out" that leaves its lock request queued.
 */
export const TEST_DATABASE_SETUP_BUDGET_MILLIS = 110_000;

/**
 * Registers `beforeAll` (connect, take the file lock, drop delete guards a killed run left
 * behind, migrate), `beforeEach` (truncate every table), and `afterAll` (release, disconnect).
 * Migration is idempotent, so every file can call this and the schema is only applied once per
 * database.
 *
 * Every wait is bounded and abandonable. The lock waits are bounded by
 * TEST_DATABASE_LOCK_TIMEOUT_MILLIS and TEST_MIGRATION_LOCK_TIMEOUT_MILLIS, and the whole setup by
 * TEST_DATABASE_SETUP_BUDGET_MILLIS; `afterAll` aborts anything still waiting. An abandoned lock
 * request is terminated on the server and its client destroyed, so a file that gives up can never
 * become the holder later with nobody left to release the lock (which, before M1-09's fix pass,
 * wedged every later file behind an idle holder, one hook timeout at a time).
 *
 * Operational rule: run one full suite per Postgres server at a time until this is on `main`
 * (main's harness waits without bounds). After it, a slow neighbour costs a clear
 * `AdvisoryLockTimeoutError` naming the lock, never a hang; each worktree still needs its own test
 * database.
 */
export function useTestDatabase(): TestDatabaseAccess {
  let connected: TestDatabase | undefined;
  let releaseLock: (() => Promise<void>) | undefined;
  let closing = false;
  const closed = new AbortController();

  const current = (): TestDatabase => {
    if (connected === undefined) {
      throw new Error(
        'useTestDatabase(): the database is only available inside tests and hooks, after beforeAll has run',
      );
    }
    return connected;
  };

  beforeAll(async () => {
    const signal = AbortSignal.any([
      closed.signal,
      AbortSignal.timeout(TEST_DATABASE_SETUP_BUDGET_MILLIS),
    ]);
    const testDatabase = await connectTestDatabase();
    connected = testDatabase;
    const release = await acquireTestDatabaseLock(testDatabase.pool, {
      databaseDescription: describeConnectionString(testDatabase.connectionString),
      signal,
    });
    if (closing) {
      // afterAll already ran (this hook overran its timeout): never keep a lock nobody will release.
      await release();
      throw new Error('useTestDatabase(): the file closed before its database lock was granted');
    }
    releaseLock = release;
    // Holding the file lock, so no other file can be inside withDeletesForbidden right now.
    await dropLeftoverDeleteGuards(testDatabase.pool);
    await applyMigrations(testDatabase, {
      lockTimeoutMillis: TEST_MIGRATION_LOCK_TIMEOUT_MILLIS,
      signal,
    });
  });

  beforeEach(async () => {
    await truncateAllTables(current().db);
  });

  afterAll(async () => {
    closing = true;
    // Abandons a lock wait still queued in Postgres; its client is destroyed, so close() can end.
    closed.abort(new Error('useTestDatabase(): the test file is closing'));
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
