import { eq, sql } from 'drizzle-orm';
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { quotePostgresIdentifier } from '../database-admin.js';
import { legislativeSessions } from '../schema/legislation.js';
import { votePositions, votes } from '../schema/votes.js';
import {
  dropLeftoverDeleteGuards,
  FORBID_DELETES_FUNCTION_PREFIX,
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

  /** Triggers and functions this helper created that still exist, by name prefix. */
  async function leftovers(pool: pg.Pool): Promise<{
    readonly triggers: number;
    readonly functions: number;
  }> {
    const triggers = await pool.query<{ count: number }>(
      'select count(*)::int as count from pg_trigger where starts_with(tgname, $1)',
      [FORBID_DELETES_FUNCTION_PREFIX],
    );
    const functions = await pool.query<{ count: number }>(
      'select count(*)::int as count from pg_proc where starts_with(proname, $1)',
      [FORBID_DELETES_FUNCTION_PREFIX],
    );
    return { triggers: triggers.rows[0]?.count ?? -1, functions: functions.rows[0]?.count ?? -1 };
  }

  /** Runs a DELETE that matches no row and reports whether a guard refused it. */
  async function deleteIsForbidden(table: 'votes' | 'terms'): Promise<boolean> {
    try {
      await testDatabase.pool.query(`delete from ${quotePostgresIdentifier(table)} where id = $1`, [
        NONEXISTENT_ID,
      ]);
      return false;
    } catch (error) {
      if (findPostgresError(error)?.code === RAISE_EXCEPTION_SQLSTATE) {
        return true;
      }
      throw error;
    }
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

  describe('one guard per call (M1-09 A7b)', () => {
    it('a nested call on another table leaves the outer guard in place after its cleanup', async () => {
      const observed = await withDeletesForbidden(testDatabase.pool, ['votes'], async () => {
        const inner = await withDeletesForbidden(testDatabase.pool, ['terms'], async () => ({
          votes: await deleteIsForbidden('votes'),
          terms: await deleteIsForbidden('terms'),
          guards: await leftovers(testDatabase.pool),
        }));
        return {
          inner,
          afterInner: {
            votes: await deleteIsForbidden('votes'),
            terms: await deleteIsForbidden('terms'),
            guards: await leftovers(testDatabase.pool),
          },
        };
      });

      expect(observed.inner).toEqual({
        votes: true,
        terms: true,
        guards: { triggers: 2, functions: 2 },
      });
      // The inner cleanup dropped only its own function: votes is still guarded.
      expect(observed.afterInner).toEqual({
        votes: true,
        terms: false,
        guards: { triggers: 1, functions: 1 },
      });
      expect(await leftovers(testDatabase.pool)).toEqual({ triggers: 0, functions: 0 });
      expect(await deleteIsForbidden('votes')).toBe(false);
    });

    it('a nested call on the same table keeps the outer guard after the inner one ends', async () => {
      const afterInner = await withDeletesForbidden(testDatabase.pool, ['votes'], async () => {
        await withDeletesForbidden(testDatabase.pool, ['votes'], async () => {
          expect(await leftovers(testDatabase.pool)).toEqual({ triggers: 2, functions: 2 });
        });
        return deleteIsForbidden('votes');
      });

      expect(afterInner).toBe(true);
      expect(await leftovers(testDatabase.pool)).toEqual({ triggers: 0, functions: 0 });
    });

    it('a failing inner call still leaves the outer guard in place', async () => {
      const thrown = new Error('the inner code failed');

      const outerStillGuards = await withDeletesForbidden(
        testDatabase.pool,
        ['votes'],
        async () => {
          const failure = await captureError(() =>
            withDeletesForbidden(testDatabase.pool, ['votes'], async () => {
              throw thrown;
            }),
          );
          expect(failure).toBe(thrown);
          return deleteIsForbidden('votes');
        },
      );

      expect(outerStillGuards).toBe(true);
      expect(await leftovers(testDatabase.pool)).toEqual({ triggers: 0, functions: 0 });
    });
  });

  describe('dropLeftoverDeleteGuards', () => {
    /** What a killed process leaves behind: a guard function and its trigger, never dropped. */
    async function simulateCrashedGuard(functionName: string): Promise<void> {
      const quoted = quotePostgresIdentifier(functionName);
      await testDatabase.pool.query(
        `create function ${quoted}() returns trigger language plpgsql as $f$
           begin raise exception 'left behind'; end $f$;
         create trigger ${quoted} before delete on votes for each statement execute function ${quoted}()`,
      );
    }

    it('drops a guard a crashed run left behind, with its trigger, and reports how many', async () => {
      await simulateCrashedGuard(`${FORBID_DELETES_FUNCTION_PREFIX}0123456789ab`);
      expect(await deleteIsForbidden('votes')).toBe(true);

      expect(await dropLeftoverDeleteGuards(testDatabase.pool)).toBe(1);

      expect(await leftovers(testDatabase.pool)).toEqual({ triggers: 0, functions: 0 });
      expect(await deleteIsForbidden('votes')).toBe(false);
      expect(await dropLeftoverDeleteGuards(testDatabase.pool)).toBe(0);
    });

    it('leaves alone a function that shares the prefix but not the exact name shape', async () => {
      const lookalike = `${FORBID_DELETES_FUNCTION_PREFIX}not_hex_at_all`;
      await simulateCrashedGuard(lookalike);
      try {
        expect(await dropLeftoverDeleteGuards(testDatabase.pool)).toBe(0);
        expect(await leftovers(testDatabase.pool)).toEqual({ triggers: 1, functions: 1 });
      } finally {
        await testDatabase.pool.query(
          `drop function if exists ${quotePostgresIdentifier(lookalike)}() cascade`,
        );
      }
    });
  });
});
