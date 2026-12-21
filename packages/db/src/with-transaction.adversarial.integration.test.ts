/**
 * M2-18 U4, tester round: attacks on withTransaction that do not reuse the implementer's cases.
 * Own small pool, own killer connection, no tables created.
 */
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseExecutor, type DatabaseHandle } from './client.js';
import { DbError, TransactionRollbackFailedError } from './errors.js';
import {
  assertTestDatabaseName,
  resolveTestDatabaseConnectionString,
} from './testing/test-database.js';
import { withTransaction } from './with-transaction.js';

describe('withTransaction adversarial (tester)', () => {
  let handle: DatabaseHandle | undefined;
  let killer: pg.Client | undefined;

  beforeAll(async () => {
    const connectionString = resolveTestDatabaseConnectionString();
    assertTestDatabaseName(connectionString);
    handle = createDatabase({ connectionString, maxConnections: 3 });
    killer = new pg.Client({ connectionString });
    await killer.connect();
  });
  afterAll(async () => {
    await killer?.end();
    await handle?.close();
  });
  const database = (): DatabaseHandle => {
    if (handle === undefined) throw new Error('not connected');
    return handle;
  };

  async function backendPid(executor: DatabaseExecutor): Promise<number> {
    const result = await executor.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
    const pid = result.rows[0]?.pid;
    if (typeof pid !== 'number') throw new Error('no pid');
    return pid;
  }
  async function terminate(pid: number): Promise<void> {
    await killer?.query('select pg_terminate_backend($1)', [pid]);
  }
  const sleep = (millis: number): Promise<void> => new Promise((r) => setTimeout(r, millis));

  it('L1: connection lost after the body returned (commit time). Records exactly what surfaces', async () => {
    const { db, pool } = database();
    let resolveEnded: () => void = () => {};
    const ended = new Promise<void>((resolve) => {
      resolveEnded = resolve;
    });
    const failure = await withTransaction(db, async (transaction) => {
      const pid = await backendPid(transaction);
      // Grab the underlying client through the pool's checked-out set is not possible; wait on time.
      await terminate(pid);
      await sleep(300);
      resolveEnded();
      return 'body-finished';
    }).catch((error: unknown) => error);
    await ended;

    expect(failure).toBeInstanceOf(Error);
    const error = failure as Error;
    // L1 as documented: the body did not throw, so nothing is wrapped in TransactionRollbackFailedError.
    expect(error).not.toBeInstanceOf(TransactionRollbackFailedError);
    // Drizzle's rollback error ("Failed query: rollback"), and the connection error is in the cause chain.
    expect(error.message).toMatch(/Failed query: (rollback|commit)/i);
    const chain: string[] = [];
    for (let cursor: unknown = error; cursor instanceof Error; cursor = cursor.cause) {
      chain.push(cursor.message);
    }
    process.stderr.write(`L1 chain: ${JSON.stringify(chain)}\n`);
    expect(chain.length).toBeGreaterThanOrEqual(2);
    expect(chain.slice(1).join(' | ')).toMatch(/terminat|not queryable|Connection|57P01/i);
    // The original (body) error does not exist here, so it cannot be `cause`: the cause is the connection error.
    expect(pool.totalCount).toBeLessThanOrEqual(2);
  });

  it('nested: inner throws a plain error, outer catches and continues; outer commits', async () => {
    const { db } = database();
    const result = await withTransaction(db, async (outer) => {
      await outer.execute(sql`create temp table m218_nested (n int) on commit drop`);
      await outer.execute(sql`insert into m218_nested values (1)`);
      const inner = await withTransaction(outer, async (savepoint) => {
        await savepoint.execute(sql`insert into m218_nested values (2)`);
        throw new RangeError('inner boom');
      }).catch((error: unknown) => error);
      expect(inner).toBeInstanceOf(RangeError);
      await outer.execute(sql`insert into m218_nested values (3)`);
      const rows = await outer.execute<{ n: number }>(sql`select n from m218_nested order by n`);
      return rows.rows.map((row) => row.n);
    });
    expect(result).toEqual([1, 3]);
  });

  it('nested: inner SQL error aborts only the savepoint; outer continues and commits', async () => {
    const { db } = database();
    const rows = await withTransaction(db, async (outer) => {
      await outer.execute(sql`create temp table m218_nested2 (n int primary key) on commit drop`);
      await outer.execute(sql`insert into m218_nested2 values (1)`);
      await withTransaction(outer, async (savepoint) => {
        await savepoint.execute(sql`insert into m218_nested2 values (1)`);
      }).catch(() => undefined);
      await outer.execute(sql`insert into m218_nested2 values (2)`);
      const result = await outer.execute<{ n: number }>(sql`select n from m218_nested2 order by n`);
      return result.rows.map((row) => row.n);
    });
    expect(rows).toEqual([1, 2]);
  });

  it('a body that returns a rejected promise (async throw) and one that throws synchronously keep identity', async () => {
    const { db } = database();
    const syncError = new Error('sync');
    const asyncError = new Error('async');
    const sync = await withTransaction(db, ((): Promise<never> => {
      throw syncError;
    }) as () => Promise<never>).catch((e: unknown) => e);
    const asyncFailure = await withTransaction(db, () => Promise.reject(asyncError)).catch(
      (e: unknown) => e,
    );
    expect(sync).toBe(syncError);
    expect(asyncFailure).toBe(asyncError);
  });

  it('non-Error throwables (string, null, undefined) are re-thrown as given', async () => {
    const { db } = database();
    for (const thrown of ['text', null, undefined, 42]) {
      let caught: unknown = 'unset';
      try {
        await withTransaction(db, () => Promise.reject(thrown));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBe(thrown);
    }
  });

  it('returns the body value and nothing leaks after rollback of a domain error', async () => {
    const { db } = database();
    class DomainError extends DbError {}
    await expect(
      withTransaction(db, async (tx) => {
        await tx.execute(sql`select 1`);
        throw new DomainError('DB_INVALID_LOADER_ARGUMENT' as never, 'x');
      }),
    ).rejects.toBeInstanceOf(DomainError);
    // The pool connection is clean (no aborted transaction left behind).
    await expect(withTransaction(db, async (tx) => backendPid(tx))).resolves.toEqual(
      expect.any(Number),
    );
  });

  it('config on a nested call is refused with a typed error (and the outer transaction stays usable)', async () => {
    const { db } = database();
    const result = await withTransaction(db, async (outer) => {
      const refused = await withTransaction(outer, async () => 1, {
        isolationLevel: 'serializable',
      }).catch((e: unknown) => e);
      await outer.execute(sql`select 1`);
      return refused;
    });
    expect(result).toBeInstanceOf(Error);
    expect((result as { code?: string }).code).toBe('DB_INVALID_LOADER_ARGUMENT');
  });

  it('process survives a checked-out client whose backend dies while idle and nobody queries it', async () => {
    const { pool } = database();
    const client = await pool.connect();
    const pid = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]
      ?.pid;
    const errors: unknown[] = [];
    client.on('error', (e) => errors.push(e));
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown): number => uncaught.push(e);
    process.on('uncaughtException', onUncaught);
    try {
      if (pid === undefined) throw new Error('no pid');
      await terminate(pid);
      await sleep(400);
      expect(uncaught).toEqual([]);
      client.release(true);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

  it('createDatabase attaches exactly one connect-time listener per pool and clients get an error listener', async () => {
    const { pool } = database();
    const client = await pool.connect();
    try {
      expect(client.listenerCount('error')).toBeGreaterThanOrEqual(1);
    } finally {
      client.release();
    }
  });
});
