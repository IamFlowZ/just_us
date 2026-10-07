/**
 * M1-09 A14 against a real server: a bounded advisory-lock wait fails with AdvisoryLockTimeoutError
 * instead of hanging, and its transaction-local `lock_timeout` does not outlive the wait. Uses its
 * own lock key and takes no test-database lock: advisory locks need no tables.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acquireSessionAdvisoryLock, LOCK_NOT_AVAILABLE_SQLSTATE } from './advisory-lock.js';
import { AdvisoryLockTimeoutError } from './errors.js';
import { findPostgresError } from './testing/postgres-errors.js';
import { connectTestDatabase, type TestDatabase } from './testing/test-database.js';

/** Distinct from every lock key the project uses (726020001, 726020002, 0x4a550104, 0x4a550106). */
const PROBE_LOCK_KEY = 0x4a55_0909;
const SHORT_WAIT = {
  timeoutMillis: 200,
  lockName: 'the probe lock',
  remedy: 'release it on the holding connection',
} as const;
/** Generous bound on a 200 ms wait, so a slow machine does not flake the timing check. */
const TIMEOUT_UPPER_BOUND_MILLIS = 2_000;

describe('acquireSessionAdvisoryLock against Postgres (M1-09 A14)', () => {
  let database: TestDatabase | undefined;

  beforeAll(async () => {
    database = await connectTestDatabase();
  });

  afterAll(async () => {
    await database?.close();
  });

  function pool(): TestDatabase['pool'] {
    if (database === undefined) {
      throw new Error('the database is connected in beforeAll');
    }
    return database.pool;
  }

  it('times out with AdvisoryLockTimeoutError while another session holds the lock, then a later wait succeeds without a lingering lock_timeout', async () => {
    const holder = await pool().connect();
    const waiter = await pool().connect();
    try {
      await holder.query('select pg_advisory_lock($1)', [PROBE_LOCK_KEY]);
      const startedAt = Date.now();

      const failure: unknown = await acquireSessionAdvisoryLock(
        waiter,
        PROBE_LOCK_KEY,
        SHORT_WAIT,
      ).catch((error: unknown) => error);

      expect(Date.now() - startedAt).toBeLessThan(TIMEOUT_UPPER_BOUND_MILLIS);
      expect(failure).toBeInstanceOf(AdvisoryLockTimeoutError);
      expect(findPostgresError(failure)?.code).toBe(LOCK_NOT_AVAILABLE_SQLSTATE);
      expect((failure as Error).message).toBe(
        `Timed out after 0.2 s waiting for the probe lock (advisory lock ${PROBE_LOCK_KEY}): release it on the holding connection`,
      );
    } finally {
      // The waiter's session holds an aborted transaction: end it, as the helpers do.
      waiter.release(true);
      await holder.query('select pg_advisory_unlock($1)', [PROBE_LOCK_KEY]);
      holder.release();
    }

    const next = await pool().connect();
    try {
      await acquireSessionAdvisoryLock(next, PROBE_LOCK_KEY, {
        ...SHORT_WAIT,
        timeoutMillis: TIMEOUT_UPPER_BOUND_MILLIS,
      });
      const setting = await next.query<{ readonly lock_timeout: string }>('show lock_timeout');
      expect(setting.rows[0]?.lock_timeout).toBe('0');
      const held = await next.query<{ readonly count: number }>(
        `select count(*)::int as count from pg_locks
          where locktype = 'advisory' and pid = pg_backend_pid() and objid = $1 and granted`,
        [PROBE_LOCK_KEY],
      );
      expect(held.rows[0]?.count).toBe(1);
      await next.query('select pg_advisory_unlock($1)', [PROBE_LOCK_KEY]);
    } finally {
      next.release();
    }
  });
});
