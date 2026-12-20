/**
 * M2-19: `useFreshTestDatabase()` gives a file its own migrated throwaway database, truncates it
 * before every test, takes no shared test-database lock, and drops the database when the file ends.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { parseDatabaseConnectionString } from '../database-admin.js';
import { legislators } from '../schema/index.js';
import { isThrowawayDatabaseName } from '../throwaway-databases.js';
import { connectTestDatabase, resolveTestDatabaseConnectionString } from './test-database.js';
import { insertTestLegislator } from './test-rows.js';
import { useFreshTestDatabase } from './use-fresh-test-database.js';

const ADVISORY_LOCK_TYPE = 'advisory';

describe('useFreshTestDatabase (M2-19)', () => {
  const createdDatabaseNames: string[] = [];

  afterAll(async () => {
    // Runs after the inner describe's afterAll, which must have dropped the database.
    const probe = await connectTestDatabase();
    try {
      const { rows } = await probe.pool.query<{ datname: string }>(
        'select datname from pg_database where datname = any($1)',
        [createdDatabaseNames],
      );
      expect(createdDatabaseNames).toHaveLength(1);
      expect(rows).toEqual([]);
    } finally {
      await probe.close();
    }
  });

  describe('one file', () => {
    const freshDatabase = useFreshTestDatabase();

    it('is a migrated throwaway database beside TEST_DATABASE_URL, named for db-clean-test', async () => {
      createdDatabaseNames.push(freshDatabase.databaseName);
      const baseName = parseDatabaseConnectionString(
        resolveTestDatabaseConnectionString(),
      ).databaseName;
      expect(freshDatabase.databaseName.startsWith(`${baseName}_fresh_`)).toBe(true);
      expect(isThrowawayDatabaseName(freshDatabase.databaseName)).toBe(true);
      expect(parseDatabaseConnectionString(freshDatabase.connectionString).databaseName).toBe(
        freshDatabase.databaseName,
      );
      const { rows } = await freshDatabase.pool.query<{ current: string; table: string | null }>(
        "select current_database() as current, to_regclass('public.legislators')::text as table",
      );
      expect(rows).toEqual([{ current: freshDatabase.databaseName, table: 'legislators' }]);
    });

    it('holds no advisory lock (no shared test-database lock, no migration lock left behind)', async () => {
      const { rows } = await freshDatabase.pool.query<{ held: string }>(
        `select count(*)::text as held from pg_locks l
         join pg_stat_activity a on a.pid = l.pid
         where l.locktype = $1 and a.datname = $2`,
        [ADVISORY_LOCK_TYPE, freshDatabase.databaseName],
      );
      expect(rows).toEqual([{ held: '0' }]);
    });

    it('keeps rows within a test', async () => {
      await insertTestLegislator(freshDatabase.db, {
        slug: 'fresh-database-probe',
        displayName: 'Fresh Database Probe',
        level: 'state',
      });
      expect(await freshDatabase.db.$count(legislators)).toBe(1);
    });

    it('truncates before the next test', async () => {
      expect(await freshDatabase.db.$count(legislators)).toBe(0);
    });
  });
});
