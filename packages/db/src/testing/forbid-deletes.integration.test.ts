import { eq, sql } from 'drizzle-orm';
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { legislativeSessions } from '../schema/legislation.js';
import { votePositions, votes } from '../schema/votes.js';
import {
  FORBID_DELETES_TRIGGER_NAME,
  FORBIDDEN_DELETE_MESSAGE,
  withDeletesForbidden,
} from './forbid-deletes.js';
import { findPostgresError } from './postgres-errors.js';
import { singleRow } from './rows.js';
import { useTestDatabase } from './use-test-database.js';

/** SQLSTATE of a plpgsql `raise exception` without an explicit code. */
const RAISE_EXCEPTION_SQLSTATE = 'P0001';
/** A well-formed id that names no row. */
const NONEXISTENT_ID = '00000000-0000-0000-0000-000000000000';

describe('withDeletesForbidden', () => {
  const testDatabase = useTestDatabase();

  /** Triggers and functions this helper created that still exist, by name. */
  async function leftovers(pool: pg.Pool): Promise<{
    readonly triggers: number;
    readonly functions: number;
  }> {
    const triggers = await pool.query<{ count: number }>(
      'select count(*)::int as count from pg_trigger where tgname = $1',
      [FORBID_DELETES_TRIGGER_NAME],
    );
    const functions = await pool.query<{ count: number }>(
      'select count(*)::int as count from pg_proc where proname = $1',
      [FORBID_DELETES_TRIGGER_NAME],
    );
    return { triggers: triggers.rows[0]?.count ?? -1, functions: functions.rows[0]?.count ?? -1 };
  }

  async function captureError(run: () => Promise<unknown>): Promise<unknown> {
    try {
      await run();
    } catch (error) {
      return error;
    }
    throw new Error('expected the call to fail, but it succeeded');
  }

  it('makes a DELETE that matches no row fail, and names the table', async () => {
    const failure = await withDeletesForbidden(testDatabase.pool, ['votes', 'terms'], () =>
      captureError(() => testDatabase.db.delete(votes).where(eq(votes.id, NONEXISTENT_ID))),
    );

    expect(findPostgresError(failure)).toMatchObject({ code: RAISE_EXCEPTION_SQLSTATE });
    expect(findPostgresError(failure)?.message).toContain(FORBIDDEN_DELETE_MESSAGE);
    expect(findPostgresError(failure)?.message).toContain('votes');
  });

  it('also stops a delete that cascades into a named table from its parent', async () => {
    const sessionId = singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'federal', identifier: '119', name: '119th Congress' })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
    const voteId = singleRow(
      await testDatabase.db
        .insert(votes)
        .values({
          level: 'federal',
          chamber: 'senate',
          source: 'senate_gov',
          sourceId: '119-2-00001',
          sessionId,
          votedOn: '2026-01-20',
          question: 'On Passage',
          result: 'Passed',
        })
        .returning({ id: votes.id }),
      'vote',
    ).id;
    await testDatabase.db.insert(votePositions).values({
      voteId,
      voterKey: 'S391',
      voterName: 'Young',
      option: 'yes',
      rawOption: 'Yea',
    });

    // Only vote_positions is named; deleting the vote cascades into it (on delete cascade).
    const failure = await withDeletesForbidden(testDatabase.pool, ['vote_positions'], () =>
      captureError(() => testDatabase.db.delete(votes).where(eq(votes.id, voteId))),
    );

    expect(findPostgresError(failure)?.message).toContain('vote_positions');
    const [remaining] = await testDatabase.db
      .select({ value: sql<number>`count(*)::int` })
      .from(votePositions);
    expect(remaining?.value).toBe(1);
  });

  it('forbids only the named tables', async () => {
    const deleted = await withDeletesForbidden(testDatabase.pool, ['votes'], async () => {
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'federal', identifier: '119', name: '119th Congress' });
      return testDatabase.db
        .delete(legislativeSessions)
        .returning({ identifier: legislativeSessions.identifier });
    });

    expect(deleted).toEqual([{ identifier: '119' }]);
  });

  it('lets TRUNCATE, the per-test cleanup, through', async () => {
    await withDeletesForbidden(testDatabase.pool, ['votes'], async () => {
      await testDatabase.db.execute(sql`truncate table ${votes} cascade`);
    });
  });

  it('returns the result of the code it runs', async () => {
    const result = await withDeletesForbidden(testDatabase.pool, ['votes'], async () => 'done');

    expect(result).toBe('done');
  });

  it('drops its triggers and function after returning', async () => {
    await withDeletesForbidden(testDatabase.pool, ['votes', 'terms'], async () => {
      expect(await leftovers(testDatabase.pool)).toEqual({ triggers: 2, functions: 1 });
    });

    expect(await leftovers(testDatabase.pool)).toEqual({ triggers: 0, functions: 0 });
    // DELETE works again.
    await expect(
      testDatabase.db.delete(votes).where(eq(votes.id, NONEXISTENT_ID)),
    ).resolves.toBeDefined();
  });

  it('drops its triggers and function after the code throws, and rethrows that error', async () => {
    const thrown = new Error('the code under test failed');

    const failure = await captureError(() =>
      withDeletesForbidden(testDatabase.pool, ['votes'], async () => {
        throw thrown;
      }),
    );

    expect(failure).toBe(thrown);
    expect(await leftovers(testDatabase.pool)).toEqual({ triggers: 0, functions: 0 });
  });

  it('rejects an empty table list, which would prove nothing', async () => {
    await expect(withDeletesForbidden(testDatabase.pool, [], async () => 'never')).rejects.toThrow(
      /at least one table name/,
    );
    expect(await leftovers(testDatabase.pool)).toEqual({ triggers: 0, functions: 0 });
  });

  it('keeps the database usable: a session inserted inside is still there afterwards', async () => {
    await withDeletesForbidden(testDatabase.pool, ['votes'], async () => {
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'state', identifier: '2026', name: '2026 Regular Session' });
    });

    const stored = singleRow(
      await testDatabase.db
        .select({ identifier: legislativeSessions.identifier })
        .from(legislativeSessions),
      'session',
    );
    expect(stored.identifier).toBe('2026');
  });
});
