/**
 * M2-18 U4 (AC3) against a real server: a backend terminated in the middle of a transaction. The
 * caller gets the error the body saw (as the cause of TransactionRollbackFailedError), not Drizzle's
 * "Failed query: rollback"; no unhandled `error` event reaches the process (vitest fails a run on
 * one); the dead client leaves the pool and the next transaction opens a fresh connection.
 * Uses its own small pool and takes no test-database lock: it creates no tables.
 */
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseExecutor, type DatabaseHandle } from './client.js';
import { DB_ERROR_CODES, TransactionRollbackFailedError } from './errors.js';
import {
  assertTestDatabaseName,
  resolveTestDatabaseConnectionString,
} from './testing/test-database.js';
import { withTransaction } from './with-transaction.js';

/** SQLSTATE admin_shutdown: what pg_terminate_backend sends the terminated session. */
const ADMIN_SHUTDOWN_SQLSTATE = '57P01';
const POLL_INTERVAL_MILLIS = 20;
const POLL_LIMIT = 100;

describe('withTransaction when the connection dies (M2-18 AC3)', () => {
  let handle: DatabaseHandle | undefined;
  let killer: pg.Client | undefined;

  beforeAll(async () => {
    const connectionString = resolveTestDatabaseConnectionString();
    assertTestDatabaseName(connectionString);
    handle = createDatabase({ connectionString, maxConnections: 2 });
    killer = new pg.Client({ connectionString });
    await killer.connect();
  });

  afterAll(async () => {
    await killer?.end();
    await handle?.close();
  });

  function database(): DatabaseHandle {
    if (handle === undefined) {
      throw new Error('connected in beforeAll');
    }
    return handle;
  }

  async function backendPid(executor: DatabaseExecutor): Promise<number> {
    const result = await executor.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
    const pid = result.rows[0]?.pid;
    if (typeof pid !== 'number') {
      throw new Error('pg_backend_pid() returned no row');
    }
    return pid;
  }

  async function terminate(pid: number): Promise<void> {
    if (killer === undefined) {
      throw new Error('connected in beforeAll');
    }
    const result = await killer.query<{ terminated: boolean }>(
      'select pg_terminate_backend($1) as terminated',
      [pid],
    );
    expect(result.rows[0]?.terminated).toBe(true);
  }

  /** A statement on the dead session: it rejects, and that rejection is what the body sees. */
  async function statementAfterKill(executor: DatabaseExecutor): Promise<never> {
    for (let attempt = 0; attempt < POLL_LIMIT; attempt += 1) {
      await executor.execute(sql`select 1`);
      // The termination notice can arrive a moment after pg_terminate_backend returns.
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MILLIS));
    }
    throw new Error('the terminated session kept answering');
  }

  async function expectPoolRecovers(): Promise<void> {
    const { db } = database();
    await expect(
      withTransaction(db, async (transaction) => backendPid(transaction)),
    ).resolves.toEqual(expect.any(Number));
  }

  it('outer transaction: surfaces the body error, not "Failed query: rollback"', async () => {
    const { db, pool } = database();
    let seenByBody: unknown;
    const failure = await withTransaction(db, async (transaction) => {
      await terminate(await backendPid(transaction));
      try {
        return await statementAfterKill(transaction);
      } catch (error) {
        seenByBody = error;
        throw error;
      }
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(TransactionRollbackFailedError);
    const wrapped = failure as TransactionRollbackFailedError;
    expect(wrapped.code).toBe(DB_ERROR_CODES.transactionRollbackFailed);
    expect(seenByBody).toBeInstanceOf(Error);
    expect(wrapped.cause).toBe(seenByBody);
    expect(wrapped.message).not.toMatch(/^Failed query: rollback/);
    expect(wrapped.message).toMatch(/^Transaction failed \(/);
    expect(wrapped.message).toContain('rollback also failed');
    // The root cause is the termination (57P01) or the client's own "not queryable" error that it
    // raises once it has seen that termination: both name the connection loss.
    expect(wrapped.message).toMatch(
      new RegExp(`${ADMIN_SHUTDOWN_SQLSTATE}|terminat|not queryable|Connection`, 'i'),
    );
    expect(pool.totalCount).toBeLessThanOrEqual(1);
    await expectPoolRecovers();
  });

  it('nested savepoint: the outer level re-throws the inner error unchanged (one wrap)', async () => {
    const { db } = database();
    let innerFailure: unknown;
    const failure = await withTransaction(db, async (outer) => {
      try {
        return await withTransaction(outer, async (inner) => {
          await terminate(await backendPid(inner));
          return await statementAfterKill(inner);
        });
      } catch (error) {
        innerFailure = error;
        throw error;
      }
    }).catch((error: unknown) => error);

    expect(innerFailure).toBeInstanceOf(TransactionRollbackFailedError);
    expect(failure).toBe(innerFailure);
    expect((failure as Error).cause).not.toBeInstanceOf(TransactionRollbackFailedError);
    await expectPoolRecovers();
  });

  it('an idle checked-out client whose backend dies: no crash, next query rejects, release drops it', async () => {
    const { pool } = database();
    const client = await pool.connect();
    const before = pool.totalCount;
    const pidResult = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
    const pid = pidResult.rows[0]?.pid;
    if (pid === undefined) {
      throw new Error('pg_backend_pid() returned no row');
    }
    // The socket closes a moment after the FATAL notice. Wait for it: released before then, the
    // client would go back to the idle list and its late 'end' would be the pool's idle-error case.
    const ended = new Promise<void>((resolve) => client.once('end', () => resolve()));
    await terminate(pid);
    await ended;

    const rejection = await client.query('select 1').then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(rejection).toBeInstanceOf(Error);
    client.release();
    expect(pool.totalCount).toBe(before - 1);
    await expectPoolRecovers();
  });
});
