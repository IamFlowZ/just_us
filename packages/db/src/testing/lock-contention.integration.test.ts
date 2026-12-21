import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Database, DatabaseExecutor } from '../client.js';
import { legislativeSessions } from '../schema/legislation.js';
import { withTransaction } from '../with-transaction.js';
import { runWritersBehindLocks } from './lock-contention.js';
import { singleRow } from './rows.js';
import { resolveTestDatabaseConnectionString } from './test-database.js';
import { useTestDatabase } from './use-test-database.js';

/** A short wait for the failure cases, so they fail in well under the test timeout. */
const SHORT_LOCK_WAIT_TIMEOUT_MILLIS = 500;
/** A failing stage must surface in moments, not after the test timeout (it used to hang). */
const STAGE_FAILURE_UPPER_BOUND_MILLIS = 5_000;

describe('runWritersBehindLocks', () => {
  const testDatabase = useTestDatabase();

  async function createSession(identifier: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'state', identifier, name: `${identifier} Regular Session` })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
  }

  const lockSession = (sessionId: string) => (transaction: DatabaseExecutor) =>
    transaction
      .select({ id: legislativeSessions.id })
      .from(legislativeSessions)
      .where(eq(legislativeSessions.id, sessionId))
      .for('update');

  const renameSession = (sessionId: string, name: string) => async (database: Database) => {
    await database
      .update(legislativeSessions)
      .set({ name })
      .where(eq(legislativeSessions.id, sessionId));
    return name;
  };

  it('holds writers behind the locks until every one is blocked, then returns their results in writer order', async () => {
    const sessionId = await createSession('2026');

    const results = await runWritersBehindLocks({
      connectionString: resolveTestDatabaseConnectionString(),
      lockStages: [lockSession(sessionId)],
      writers: [renameSession(sessionId, 'first'), renameSession(sessionId, 'second')],
    });

    expect(results).toEqual(['first', 'second']);
    const stored = singleRow(
      await testDatabase.db
        .select({ name: legislativeSessions.name })
        .from(legislativeSessions)
        .where(eq(legislativeSessions.id, sessionId)),
      'session',
    );
    expect(['first', 'second']).toContain(stored.name);
  });

  it('opens the stages one at a time, waiting for the writers to block again or finish in between', async () => {
    const firstSessionId = await createSession('2025');
    const secondSessionId = await createSession('2026');
    const finishedInOrder: string[] = [];
    const renameAndRecord = (sessionId: string, name: string) => async (database: Database) => {
      const renamed = await renameSession(sessionId, name)(database);
      finishedInOrder.push(renamed);
      return renamed;
    };

    // The second writer is listed first and needs only the row stage 2 holds; the other writer
    // needs only the row stage 1 holds. Stage 2 opens only once that writer has finished.
    const results = await runWritersBehindLocks({
      connectionString: resolveTestDatabaseConnectionString(),
      lockStages: [lockSession(firstSessionId), lockSession(secondSessionId)],
      writers: [
        renameAndRecord(secondSessionId, 'released by stage 2'),
        renameAndRecord(firstSessionId, 'released by stage 1'),
      ],
    });

    expect(results).toEqual(['released by stage 2', 'released by stage 1']);
    expect(finishedInOrder).toEqual(['released by stage 1', 'released by stage 2']);
  });

  it('fails loudly when a writer never blocks, instead of passing without contention', async () => {
    const sessionId = await createSession('2026');

    await expect(
      runWritersBehindLocks({
        connectionString: resolveTestDatabaseConnectionString(),
        lockStages: [lockSession(sessionId)],
        writers: [
          renameSession(sessionId, 'blocked'),
          async (database: Database) => {
            await database.execute(sql`select 1`);
            return 'never blocked';
          },
        ],
        lockWaitTimeoutMillis: SHORT_LOCK_WAIT_TIMEOUT_MILLIS,
      }),
    ).rejects.toThrow(/finished before any lock stage was released, so they never contended/);
  });

  it("rejects with a writer's own failure rather than the choreography's", async () => {
    const sessionId = await createSession('2026');

    await expect(
      runWritersBehindLocks({
        connectionString: resolveTestDatabaseConnectionString(),
        lockStages: [lockSession(sessionId)],
        writers: [
          renameSession(sessionId, 'blocked'),
          async () => {
            throw new Error('writer failed before contending');
          },
        ],
        lockWaitTimeoutMillis: SHORT_LOCK_WAIT_TIMEOUT_MILLIS,
      }),
    ).rejects.toThrow('writer failed before contending');
  });

  it('a failing later stage surfaces at once and frees earlier holders (M1-09 A3)', async () => {
    const sessionId = await createSession('2026');
    const stageFailure = new Error('stage 2 could not take its locks');
    // Wall-clock by nature (M2-20): a hang guard, asserting the failure arrives at once rather than
    // after a timeout; the bound is orders of magnitude above the expected cost, not a performance
    // budget.
    const startedAt = Date.now();

    const failure: unknown = await runWritersBehindLocks({
      connectionString: resolveTestDatabaseConnectionString(),
      lockStages: [
        lockSession(sessionId),
        async () => {
          throw stageFailure;
        },
      ],
      writers: [renameSession(sessionId, 'never written')],
      lockWaitTimeoutMillis: SHORT_LOCK_WAIT_TIMEOUT_MILLIS,
    }).catch((error: unknown) => error);

    expect(failure).toBe(stageFailure);
    expect(Date.now() - startedAt).toBeLessThan(STAGE_FAILURE_UPPER_BOUND_MILLIS);
    // Stage 1's holder committed: its row lock is gone, so NOWAIT gets it at once.
    const locked = await withTransaction(testDatabase.db, (transaction) =>
      transaction
        .select({ name: legislativeSessions.name })
        .from(legislativeSessions)
        .where(eq(legislativeSessions.id, sessionId))
        .for('update', { noWait: true }),
    );
    // The writer never started.
    expect(locked).toEqual([{ name: '2026 Regular Session' }]);
  });
});
