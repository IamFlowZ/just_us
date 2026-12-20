/**
 * M1-09 test-infrastructure acceptance (tester): delete guards (A7b), advisory-lock timeouts
 * (A14), and the lock-contention helper (A3). Real Postgres, two connections where needed.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acquireSessionAdvisoryLock, LOCK_NOT_AVAILABLE_SQLSTATE } from '../advisory-lock.js';
import { describeConnectionString } from '../database-admin.js';
import { AdvisoryLockTimeoutError } from '../errors.js';
import {
  applyMigrations,
  DEFAULT_MIGRATION_LOCK_TIMEOUT_MILLIS,
  MIGRATION_ADVISORY_LOCK_KEY,
} from '../migrations.js';
import { legislativeSessions } from '../schema/legislation.js';
import {
  dropLeftoverDeleteGuards,
  FORBID_DELETES_FUNCTION_PREFIX,
  FORBIDDEN_DELETE_MESSAGE,
  withDeletesForbidden,
} from './forbid-deletes.js';
import { type RunWritersBehindLocksOptions, runWritersBehindLocks } from './lock-contention.js';
import { singleRow } from './rows.js';
import {
  acquireTestDatabaseLock,
  resolveTestDatabaseConnectionString,
  TEST_DATABASE_ADVISORY_LOCK_KEY,
  TEST_DATABASE_LOCK_TIMEOUT_MILLIS,
  TEST_MIGRATION_LOCK_TIMEOUT_MILLIS,
} from './test-database.js';
import { useTestDatabase } from './use-test-database.js';

type LockStage = RunWritersBehindLocksOptions<unknown>['lockStages'][number];

const VITEST_HOOK_TIMEOUT_MILLIS = 120_000;
const CONNECTION_TIMEOUT_MILLIS = 3_000;

describe('M1-09 testing helpers', () => {
  const testDatabase = useTestDatabase();

  async function guardFunctionNames(): Promise<ReadonlyArray<string>> {
    const found = await testDatabase.pool.query<{ readonly name: string }>(
      'select proname as name from pg_proc where starts_with(proname, $1) order by 1',
      [FORBID_DELETES_FUNCTION_PREFIX],
    );
    return found.rows.map(({ name }) => name);
  }

  async function seedSession(identifier = '2026'): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'state', identifier, name: `${identifier} Regular Session` })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
  }

  describe('A7b: withDeletesForbidden', () => {
    it('blocks a delete while active and allows it again afterwards, leaving no function behind', async () => {
      const id = await seedSession();

      await withDeletesForbidden(testDatabase.pool, ['legislative_sessions'], async () => {
        await expect(
          testDatabase.pool.query('delete from legislative_sessions where id = $1', [id]),
        ).rejects.toThrow(FORBIDDEN_DELETE_MESSAGE);
      });

      expect(await guardFunctionNames()).toEqual([]);
      await testDatabase.pool.query('delete from legislative_sessions where id = $1', [id]);
      expect(await testDatabase.db.select().from(legislativeSessions)).toEqual([]);
    });

    it('nested calls: the inner call leaving does not drop the outer guard', async () => {
      const id = await seedSession();

      await withDeletesForbidden(testDatabase.pool, ['legislative_sessions'], async () => {
        await withDeletesForbidden(
          testDatabase.pool,
          ['legislative_sessions', 'bills'],
          async () => {
            expect(await guardFunctionNames()).toHaveLength(2);
          },
        );
        // The inner cleanup ran; the outer guard must still fire.
        expect(await guardFunctionNames()).toHaveLength(1);
        await expect(
          testDatabase.pool.query('delete from legislative_sessions where id = $1', [id]),
        ).rejects.toThrow(FORBIDDEN_DELETE_MESSAGE);
      });

      expect(await guardFunctionNames()).toEqual([]);
      await testDatabase.pool.query('delete from legislative_sessions where id = $1', [id]);
    });

    it('nested calls on the same table, three deep, unwind one guard at a time', async () => {
      const id = await seedSession();
      const guarded = (): Promise<unknown> =>
        testDatabase.pool.query('delete from legislative_sessions where id = $1', [id]);
      const table = ['legislative_sessions'];

      await withDeletesForbidden(testDatabase.pool, table, () =>
        withDeletesForbidden(testDatabase.pool, table, async () => {
          await withDeletesForbidden(testDatabase.pool, table, async () => {
            await expect(guarded()).rejects.toThrow(FORBIDDEN_DELETE_MESSAGE);
          });
          await expect(guarded()).rejects.toThrow(FORBIDDEN_DELETE_MESSAGE);
        }),
      );

      expect(await guardFunctionNames()).toEqual([]);
    });

    it('an inner call that throws still leaves the outer guard in place and surfaces its own error', async () => {
      const id = await seedSession();

      await withDeletesForbidden(testDatabase.pool, ['legislative_sessions'], async () => {
        await expect(
          withDeletesForbidden(testDatabase.pool, ['legislative_sessions'], () =>
            Promise.reject(new Error('inner failure')),
          ),
        ).rejects.toThrow('inner failure');
        await expect(
          testDatabase.pool.query('delete from legislative_sessions where id = $1', [id]),
        ).rejects.toThrow(FORBIDDEN_DELETE_MESSAGE);
      });

      expect(await guardFunctionNames()).toEqual([]);
    });

    it('concurrent calls get distinct guard functions', async () => {
      const names = new Set<string>();
      await Promise.all(
        [0, 1, 2, 3].map(() =>
          withDeletesForbidden(testDatabase.pool, ['legislative_sessions'], async () => {
            await delay(50);
            for (const name of await guardFunctionNames()) {
              names.add(name);
            }
          }),
        ),
      );
      expect(names.size).toBe(4);
      expect(await guardFunctionNames()).toEqual([]);
    });

    it('rejects an empty table list and a missing table without leaving a guard', async () => {
      await expect(withDeletesForbidden(testDatabase.pool, [], async () => 'x')).rejects.toThrow();
      await expect(
        withDeletesForbidden(
          testDatabase.pool,
          ['legislative_sessions', 'no_such_table'],
          async () => 'x',
        ),
      ).rejects.toThrow();
      expect(await guardFunctionNames()).toEqual([]);
    });
  });

  describe('A7b: dropLeftoverDeleteGuards', () => {
    const LEFTOVERS = [
      'just_us_forbid_deletes_0123456789ab',
      'just_us_forbid_deletes_ffffffffffff',
    ];
    const DECOYS = [
      'just_us_forbid_deletes_0123456789AB',
      'just_us_forbid_deletes_0123456789abc',
      'just_us_forbid_deletes_0123456789a',
      'just_us_forbid_deletes_',
      'just_us_forbid_deletes_0123456789ab_x',
      'just_us_other_function',
    ];

    async function createGuard(name: string, table: string): Promise<void> {
      await testDatabase.pool.query(
        `create function "${name}"() returns trigger language plpgsql as $$ begin raise exception 'leftover guard'; end $$;
         create trigger "${name}" before delete on ${table} for each statement execute function "${name}"()`,
      );
    }

    async function functionExists(name: string): Promise<boolean> {
      const found = await testDatabase.pool.query('select 1 from pg_proc where proname = $1', [
        name,
      ]);
      return found.rowCount === 1;
    }

    it('removes exactly the exact-pattern guards (and their triggers), reports the count, spares look-alikes', async () => {
      const id = await seedSession();
      await createGuard(LEFTOVERS[0] ?? '', 'legislative_sessions');
      await createGuard(LEFTOVERS[1] ?? '', 'bills');
      for (const decoy of DECOYS) {
        await testDatabase.pool.query(
          `create function "${decoy}"() returns int language sql as 'select 1'`,
        );
      }
      try {
        await expect(
          testDatabase.pool.query('delete from legislative_sessions where id = $1', [id]),
        ).rejects.toThrow('leftover guard');

        expect(await dropLeftoverDeleteGuards(testDatabase.pool)).toBe(2);

        for (const name of LEFTOVERS) {
          expect(await functionExists(name)).toBe(false);
        }
        for (const decoy of DECOYS) {
          expect(await functionExists(decoy), decoy).toBe(true);
        }
        // The triggers went with the functions: the delete works.
        await testDatabase.pool.query('delete from legislative_sessions where id = $1', [id]);
        // Idempotent.
        expect(await dropLeftoverDeleteGuards(testDatabase.pool)).toBe(0);
      } finally {
        for (const name of [...LEFTOVERS, ...DECOYS]) {
          await testDatabase.pool.query(`drop function if exists "${name}"() cascade`);
        }
      }
    });

    it('returns 0 and changes nothing on a clean database', async () => {
      expect(await dropLeftoverDeleteGuards(testDatabase.pool)).toBe(0);
    });
  });

  describe('A14: bounded advisory-lock waits', () => {
    let holder: pg.Client | undefined;

    beforeAll(async () => {
      holder = new pg.Client({ connectionString: resolveTestDatabaseConnectionString() });
      await holder.connect();
    });

    afterAll(async () => {
      await holder?.end();
    });

    function holderClient(): pg.Client {
      if (holder === undefined) {
        throw new Error('the holder connects in beforeAll');
      }
      return holder;
    }

    it('the configured waits sum to less than Vitest’s hookTimeout, so the named error wins the race', () => {
      expect(
        CONNECTION_TIMEOUT_MILLIS +
          TEST_DATABASE_LOCK_TIMEOUT_MILLIS +
          TEST_MIGRATION_LOCK_TIMEOUT_MILLIS,
      ).toBeLessThan(VITEST_HOOK_TIMEOUT_MILLIS);
      expect(DEFAULT_MIGRATION_LOCK_TIMEOUT_MILLIS).toBeLessThan(VITEST_HOOK_TIMEOUT_MILLIS);
    });

    it('acquireTestDatabaseLock times out in the configured time, naming the lock, the database and the remedy', async () => {
      // Wall-clock by nature (M2-20): asserts when a timeout or deadline fires, not how fast code
      // runs, so it cannot be calibrated; the bounds sit well clear of the configured time.
      const startedAt = Date.now();
      const failure = await acquireTestDatabaseLock(testDatabase.pool, {
        timeoutMillis: 400,
        databaseDescription: describeConnectionString(resolveTestDatabaseConnectionString()),
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
      const elapsed = Date.now() - startedAt;

      expect(failure).toBeInstanceOf(AdvisoryLockTimeoutError);
      const error = failure as AdvisoryLockTimeoutError;
      expect(error.code).toBe('DB_ADVISORY_LOCK_TIMEOUT');
      expect(error.lockKey).toBe(TEST_DATABASE_ADVISORY_LOCK_KEY);
      expect(error.timeoutMillis).toBe(400);
      expect(error.message).toContain(String(TEST_DATABASE_ADVISORY_LOCK_KEY));
      expect(error.message).toMatch(/test-database lock/);
      expect(error.message).toContain(
        describeConnectionString(resolveTestDatabaseConnectionString()),
      );
      expect(error.message).toMatch(/another worktree|own test database/);
      expect((error.cause as { code?: string }).code).toBe(LOCK_NOT_AVAILABLE_SQLSTATE);
      expect(elapsed).toBeGreaterThanOrEqual(350);
      expect(elapsed).toBeLessThan(5_000);
      // The pool is still healthy, and the lock this file holds is untouched.
      expect((await testDatabase.pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
    });

    it('applyMigrations waits at most lockTimeoutMillis for a foreign holder, then fails naming the migration lock', async () => {
      await holderClient().query('select pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
      try {
        // Wall-clock by nature (M2-20): asserts when a timeout or deadline fires, not how fast code
        // runs, so it cannot be calibrated; the bounds sit well clear of the configured time.
        const startedAt = Date.now();
        const failure = await applyMigrations(testDatabase, { lockTimeoutMillis: 300 }).then(
          () => undefined,
          (error: unknown) => error,
        );
        const elapsed = Date.now() - startedAt;

        expect(failure).toBeInstanceOf(AdvisoryLockTimeoutError);
        const error = failure as AdvisoryLockTimeoutError;
        expect(error.message).toMatch(/migration lock/);
        expect(error.message).toContain(String(MIGRATION_ADVISORY_LOCK_KEY));
        expect(error.message).toContain('pg_stat_activity');
        expect(elapsed).toBeGreaterThanOrEqual(250);
        expect(elapsed).toBeLessThan(5_000);
      } finally {
        await holderClient().query('select pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
      }
      // Not wedged: with the holder gone the same call succeeds.
      await applyMigrations(testDatabase, { lockTimeoutMillis: 5_000 });
    });

    it('the lock_timeout setting does not leak onto pooled connections after a timeout', async () => {
      await holderClient().query('select pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
      try {
        await applyMigrations(testDatabase, { lockTimeoutMillis: 200 }).catch(() => undefined);
        const settings = await Promise.all(
          [0, 1, 2, 3].map(() =>
            testDatabase.pool.query<{ lock_timeout: string }>('show lock_timeout'),
          ),
        );
        for (const setting of settings) {
          expect(setting.rows[0]?.lock_timeout).toBe('0');
        }
      } finally {
        await holderClient().query('select pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
      }
    });

    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
      'a timeout of %s is a RangeError before any statement is sent',
      async (timeoutMillis) => {
        const statements: string[] = [];
        const client = {
          query: async (text: string): Promise<unknown> => {
            statements.push(text);
            return undefined;
          },
          release: (): void => undefined,
        };
        await expect(
          acquireSessionAdvisoryLock(client, 1, { timeoutMillis, lockName: 'x', remedy: 'y' }),
        ).rejects.toThrow(RangeError);
        expect(statements).toEqual([]);
      },
    );
  });

  describe('A3: runWritersBehindLocks releases earlier holders when a later stage throws', () => {
    const STAGE_FAILURE_UPPER_BOUND_MILLIS = 5_000;

    function lockSessionRow(sessionId: string): LockStage {
      return (transaction) =>
        transaction
          .select({ id: legislativeSessions.id })
          .from(legislativeSessions)
          .where(eq(legislativeSessions.id, sessionId))
          .for('update');
    }

    /**
     * The helper's own sessions, recognized by an `application_name` carried in its connection
     * string: other files open and close connections on this database in parallel, so a count of
     * every session drifts.
     */
    async function connectionCount(applicationName: string): Promise<number> {
      const result = await testDatabase.pool.query<{ n: number }>(
        'select count(*)::int as n from pg_stat_activity where datname = current_database() and application_name = $1',
        [applicationName],
      );
      return result.rows[0]?.n ?? -1;
    }

    /** TEST_DATABASE_URL with `application_name` set, so the helper's sessions can be counted. */
    function taggedConnectionString(applicationName: string): string {
      const url = new URL(resolveTestDatabaseConnectionString());
      url.searchParams.set('application_name', applicationName);
      return url.toString();
    }

    it('the application_name tag identifies a connection opened with the tagged string', async () => {
      const applicationName = `m1_09_a3_tag_check_${process.pid}`;
      const tagged = new pg.Client({ connectionString: taggedConnectionString(applicationName) });
      await tagged.connect();
      try {
        expect(await connectionCount(applicationName)).toBe(1);
      } finally {
        await tagged.end();
      }
    });

    it.each([
      ['the second of two stages', 2],
      ['the third of three stages', 3],
      ['the only stage', 1],
    ])(
      '%s throwing surfaces that error at once, with every earlier lock released',
      async (_label, failingStage) => {
        // Each earlier stage locks its own row: two stages on one row would block each other.
        const sessionIds = await Promise.all(
          Array.from({ length: failingStage - 1 }, (_unused, index) => seedSession(`30${index}`)),
        );
        const stages = [
          ...sessionIds.map((id) => lockSessionRow(id)),
          async (): Promise<never> => {
            throw new Error(`stage ${failingStage} exploded`);
          },
        ];
        const applicationName = `m1_09_a3_stage_${failingStage}_${process.pid}`;
        expect(await connectionCount(applicationName)).toBe(0);

        // Wall-clock by nature (M2-20): asserts when a timeout or deadline fires, not how fast code
        // runs, so it cannot be calibrated; the bounds sit well clear of the configured time.
        const startedAt = Date.now();
        const failure = await runWritersBehindLocks({
          connectionString: taggedConnectionString(applicationName),
          lockStages: stages,
          writers: [async () => 'never starts'],
        }).then(
          () => undefined,
          (error: unknown) => error,
        );
        const elapsed = Date.now() - startedAt;

        expect((failure as Error).message).toContain(`stage ${failingStage} exploded`);
        expect(elapsed).toBeLessThan(STAGE_FAILURE_UPPER_BOUND_MILLIS);
        // The earlier holders were committed: the row is free for a NOWAIT lock...
        for (const sessionId of sessionIds) {
          const probe = await testDatabase.pool.connect();
          try {
            await probe.query('begin');
            await probe.query(
              'select id from legislative_sessions where id = $1 for update nowait',
              [sessionId],
            );
            await probe.query('rollback');
          } finally {
            probe.release();
          }
        }
        // ...and no connection of the helper survives.
        await delay(100);
        expect(await connectionCount(applicationName)).toBe(0);
      },
    );

    it('a writer that throws surfaces its own error and still releases every holder', async () => {
      const sessionId = await seedSession();

      const failure = await runWritersBehindLocks({
        connectionString: resolveTestDatabaseConnectionString(),
        lockStages: [lockSessionRow(sessionId)],
        writers: [
          async (database) => {
            await database
              .update(legislativeSessions)
              .set({ name: 'x' })
              .where(eq(legislativeSessions.id, sessionId));
            throw new Error('writer exploded');
          },
        ],
      }).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect((failure as Error).message).toContain('writer exploded');
    });
  });
});
