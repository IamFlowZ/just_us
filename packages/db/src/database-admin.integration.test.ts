/**
 * M1-09 A20 against a real server: the helpers behind `just db-clean-test` drop an idle throwaway
 * database and leave one with a session alone, never terminating it. Every database here is one
 * this file created, named like `withFreshDatabase`'s, and a `finally` drops it whatever happens.
 */
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import {
  dropDatabase,
  dropDatabaseIfIdle,
  listDatabaseSessionCounts,
  parseDatabaseConnectionString,
  recreateDatabase,
} from './database-admin.js';
import { buildFreshDatabaseConnectionString } from './testing/fresh-database.js';
import {
  connectTestDatabase,
  resolveTestDatabaseConnectionString,
} from './testing/test-database.js';
import { isThrowawayDatabaseName } from './throwaway-databases.js';

async function sessionsOn(connectionString: string): Promise<number | undefined> {
  const { databaseName } = parseDatabaseConnectionString(connectionString);
  const databases = await listDatabaseSessionCounts(connectionString);
  return databases.find(({ name }) => name === databaseName)?.sessions;
}

/** Creates a throwaway database for one test and drops it (with FORCE) afterwards, always. */
async function withThrowawayDatabase(use: (connectionString: string) => Promise<void>) {
  // Fails fast with an actionable error when the server is unreachable.
  const probe = await connectTestDatabase();
  await probe.close();
  const connectionString = buildFreshDatabaseConnectionString(
    resolveTestDatabaseConnectionString(),
  );
  expect(
    isThrowawayDatabaseName(parseDatabaseConnectionString(connectionString).databaseName),
  ).toBe(true);
  await recreateDatabase(connectionString);
  try {
    await use(connectionString);
  } finally {
    await dropDatabase(connectionString);
  }
}

describe('listDatabaseSessionCounts and dropDatabaseIfIdle (M1-09 A20)', () => {
  it('lists the server databases with session counts, sorted by name, templates left out', async () => {
    await withThrowawayDatabase(async (connectionString) => {
      const databases = await listDatabaseSessionCounts(connectionString);
      const names = databases.map(({ name }) => name);

      expect(names).toContain(parseDatabaseConnectionString(connectionString).databaseName);
      expect(names).not.toContain('template0');
      expect(names).not.toContain('template1');
      expect(names).toEqual([...names].sort());
      expect(await sessionsOn(connectionString)).toBe(0);
    });
  });

  it('drops an idle throwaway database', async () => {
    await withThrowawayDatabase(async (connectionString) => {
      expect(
        await dropDatabaseIfIdle(
          connectionString,
          parseDatabaseConnectionString(connectionString).databaseName,
        ),
      ).toBe('dropped');
      expect(await sessionsOn(connectionString)).toBeUndefined();
    });
  });

  it('reports a database with a session as in use and leaves the session connected', async () => {
    await withThrowawayDatabase(async (connectionString) => {
      const { databaseName } = parseDatabaseConnectionString(connectionString);
      const holder = new pg.Client({ connectionString });
      await holder.connect();
      try {
        expect(await sessionsOn(connectionString)).toBe(1);

        expect(await dropDatabaseIfIdle(connectionString, databaseName)).toBe('in-use');

        // Not terminated (no FORCE): the session still answers, and the database still exists.
        const answer = await holder.query<{ readonly one: number }>('select 1 as one');
        expect(answer.rows[0]?.one).toBe(1);
        expect(await sessionsOn(connectionString)).toBe(1);
      } finally {
        await holder.end();
      }
    });
  });

  it('is idempotent: a database that is already gone counts as dropped', async () => {
    await withThrowawayDatabase(async (connectionString) => {
      const { databaseName } = parseDatabaseConnectionString(connectionString);
      await dropDatabaseIfIdle(connectionString, databaseName);
      expect(await dropDatabaseIfIdle(connectionString, databaseName)).toBe('dropped');
    });
  });
});
