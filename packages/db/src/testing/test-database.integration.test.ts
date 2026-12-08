/**
 * M1-09 A14 and A18: the test helpers' lock waits fail with an error that names the lock instead of
 * running into Vitest's hook timeout, and `connectTestDatabase` takes an injected connection string.
 * This file holds the test-database lock (useTestDatabase), so a second wait for it must time out.
 */
import { describe, expect, it } from 'vitest';
import { describeConnectionString } from '../database-admin.js';
import { AdvisoryLockTimeoutError } from '../errors.js';
import { applyMigrations, MIGRATION_ADVISORY_LOCK_KEY } from '../migrations.js';
import {
  acquireTestDatabaseLock,
  connectTestDatabase,
  resolveTestDatabaseConnectionString,
  TEST_DATABASE_ADVISORY_LOCK_KEY,
} from './test-database.js';
import { useTestDatabase } from './use-test-database.js';

const SHORT_TIMEOUT_MILLIS = 200;

describe('test-database lock waits (M1-09 A14)', () => {
  const testDatabase = useTestDatabase();

  it('a second wait for the test-database lock times out, naming the lock, the database and the remedy', async () => {
    const databaseDescription = describeConnectionString(resolveTestDatabaseConnectionString());
    const other = await connectTestDatabase();
    try {
      const failure: unknown = await acquireTestDatabaseLock(other.pool, {
        timeoutMillis: SHORT_TIMEOUT_MILLIS,
        databaseDescription,
      }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(AdvisoryLockTimeoutError);
      expect((failure as Error).message).toBe(
        `Timed out after 0.2 s waiting for the test-database lock on ${databaseDescription} (advisory lock ${TEST_DATABASE_ADVISORY_LOCK_KEY}): another test file holds it (a slow suite, or another worktree using the same TEST_DATABASE_URL); give each worktree its own test database`,
      );
    } finally {
      await other.close();
    }
  });

  it('applyMigrations waits at most lockTimeoutMillis for another session holding the migration lock', async () => {
    const holder = await testDatabase.pool.connect();
    try {
      await holder.query('select pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
      const other = await connectTestDatabase();
      try {
        const failure: unknown = await applyMigrations(other, {
          lockTimeoutMillis: SHORT_TIMEOUT_MILLIS,
        }).catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(AdvisoryLockTimeoutError);
        const message = (failure as Error).message;
        expect(message).toMatch(
          new RegExp(
            `^Timed out after 0\\.2 s waiting for the migration lock \\(advisory lock ${MIGRATION_ADVISORY_LOCK_KEY}\\): another session is applying migrations`,
          ),
        );
        // The remedy names the query that finds the holder.
        expect(message).toContain(`objid = ${MIGRATION_ADVISORY_LOCK_KEY} and objsubid = 1`);
      } finally {
        await other.close();
      }
    } finally {
      await holder.query('select pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
      holder.release();
    }
  });
});

describe('connectTestDatabase with an injected connection string (M1-09 A18)', () => {
  it('connects to the injected database, not through process.env', async () => {
    const connectionString = resolveTestDatabaseConnectionString();
    const injected = await connectTestDatabase({ connectionString });
    try {
      const current = await injected.pool.query<{ readonly name: string }>(
        'select current_database() as name',
      );
      expect(current.rows[0]?.name).toBe(injected.databaseName);
      expect(injected.connectionString).toBe(connectionString);
    } finally {
      await injected.close();
    }
  });
});
