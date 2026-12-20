/**
 * M1-09 A14 against a real server, timed with the real clock (no fake timers):
 * - a bounded advisory-lock wait fails with AdvisoryLockTimeoutError when Postgres ends it at
 *   `lock_timeout`, and the transaction-local setting does not outlive the wait;
 * - a waiter abandoned on the client side (its deadline signal fired) leaves the lock queue and
 *   never becomes the holder once the first holder releases, with or without a control connection
 *   to terminate it. That is the failure that wedged whole suites: a test hook gave up while its
 *   `pg_advisory_lock` stayed queued, took the lock later, and nobody ever released it.
 * Uses its own lock key and takes no test-database lock: advisory locks need no tables.
 */
import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ADVISORY_LOCK_CONNECTION_CHECK_MILLIS,
  acquireSessionAdvisoryLock,
  LOCK_NOT_AVAILABLE_SQLSTATE,
} from './advisory-lock.js';
import { AdvisoryLockTimeoutError } from './errors.js';
import { findPostgresError } from './testing/postgres-errors.js';
import { connectTestDatabase, type TestDatabase } from './testing/test-database.js';

/** Distinct from every lock key the project uses (726020001, 726020002, 0x4a550104, 0x4a550106). */
const PROBE_LOCK_KEY = 0x4a55_0909;
const WAIT_TEXT = { lockName: 'the probe lock', remedy: 'release it on the holding connection' };
const TWO_SECONDS = 2_000;
/** A lock_timeout far beyond the test, so only the client-side abandonment can end the wait. */
const LONG_LOCK_TIMEOUT_MILLIS = 60_000;
const ABANDON_AFTER_MILLIS = 500;

describe('acquireSessionAdvisoryLock against Postgres (M1-09 A14)', () => {
  let database: TestDatabase | undefined;

  beforeAll(async () => {
    database = await connectTestDatabase();
  });

  afterAll(async () => {
    await database?.close();
  });

  function pool(): pg.Pool {
    if (database === undefined) {
      throw new Error('the database is connected in beforeAll');
    }
    return database.pool;
  }

  /** Sessions holding (granted) or queued for (not granted) the probe lock, by pid. */
  async function probeLockSessions(): Promise<{
    readonly holders: ReadonlyArray<number>;
    readonly waiters: ReadonlyArray<number>;
  }> {
    const rows = await pool().query<{ readonly pid: number; readonly granted: boolean }>(
      `select pid, granted from pg_locks
        where locktype = 'advisory' and classid = 0 and objid = $1 and objsubid = 1
          and database = (select oid from pg_database where datname = current_database())`,
      [PROBE_LOCK_KEY],
    );
    return {
      holders: rows.rows.filter(({ granted }) => granted).map(({ pid }) => pid),
      waiters: rows.rows.filter(({ granted }) => !granted).map(({ pid }) => pid),
    };
  }

  async function waitForQueuedWaiter(): Promise<number> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [waiter] = (await probeLockSessions()).waiters;
      if (waiter !== undefined) {
        return waiter;
      }
      await delay(20);
    }
    throw new Error('the waiter never queued for the probe lock');
  }

  it('a 2 s wait for a lock another session holds rejects with AdvisoryLockTimeoutError after about 2 s', async () => {
    const holder = await pool().connect();
    try {
      await holder.query('select pg_advisory_lock($1)', [PROBE_LOCK_KEY]);
      const waiter = await pool().connect();
      // Wall-clock by nature (M2-20): asserts when a timeout or deadline fires, not how fast code
      // runs, so it cannot be calibrated; the bounds sit well clear of the configured time.
      const startedAt = performance.now();

      const failure: unknown = await acquireSessionAdvisoryLock(waiter, PROBE_LOCK_KEY, {
        ...WAIT_TEXT,
        timeoutMillis: TWO_SECONDS,
        control: pool(),
      }).catch((error: unknown) => error);
      const elapsed = performance.now() - startedAt;

      expect(failure).toBeInstanceOf(AdvisoryLockTimeoutError);
      // Postgres ended the wait (lock_timeout), not the client-side deadline.
      expect(findPostgresError(failure)?.code).toBe(LOCK_NOT_AVAILABLE_SQLSTATE);
      expect(elapsed).toBeGreaterThanOrEqual(TWO_SECONDS - 50);
      expect(elapsed).toBeLessThan(TWO_SECONDS + 1_500);
      expect((await probeLockSessions()).waiters).toEqual([]);
    } finally {
      await holder.query('select pg_advisory_unlock($1)', [PROBE_LOCK_KEY]);
      holder.release();
    }
  });

  it('the setting does not outlive the wait: a later acquisition holds the lock with lock_timeout back at 0', async () => {
    const next = await pool().connect();
    try {
      await acquireSessionAdvisoryLock(next, PROBE_LOCK_KEY, {
        ...WAIT_TEXT,
        timeoutMillis: TWO_SECONDS,
      });
      const setting = await next.query<{ readonly lock_timeout: string }>('show lock_timeout');
      expect(setting.rows[0]?.lock_timeout).toBe('0');
      const self = await next.query<{ readonly pid: number }>('select pg_backend_pid() as pid');
      expect((await probeLockSessions()).holders).toEqual([self.rows[0]?.pid]);
      await next.query('select pg_advisory_unlock($1)', [PROBE_LOCK_KEY]);
    } finally {
      next.release();
    }
  });

  it.each([
    ['terminated through a control connection', true],
    ['with only its socket destroyed', false],
  ])(
    'a waiter abandoned by its deadline (%s) never becomes the holder after the first holder releases',
    async (_label, withControl) => {
      const holder = await pool().connect();
      const holderPid = (
        await holder.query<{ readonly pid: number }>('select pg_backend_pid() as pid')
      ).rows[0]?.pid;
      await holder.query('select pg_advisory_lock($1)', [PROBE_LOCK_KEY]);
      let holderReleased = false;
      try {
        const waiter = await pool().connect();
        // Wall-clock by nature (M2-20): asserts when a timeout or deadline fires, not how fast code
        // runs, so it cannot be calibrated; the bounds sit well clear of the configured time.
        const startedAt = performance.now();
        const abandoned = acquireSessionAdvisoryLock(waiter, PROBE_LOCK_KEY, {
          ...WAIT_TEXT,
          timeoutMillis: LONG_LOCK_TIMEOUT_MILLIS,
          signal: AbortSignal.timeout(ABANDON_AFTER_MILLIS),
          ...(withControl ? { control: pool() } : {}),
        }).catch((error: unknown) => error);
        const waiterPid = await waitForQueuedWaiter();

        const failure = await abandoned;
        expect(failure).toBeInstanceOf(AdvisoryLockTimeoutError);
        expect(performance.now() - startedAt).toBeLessThan(ABANDON_AFTER_MILLIS + 1_500);
        if (!withControl) {
          // Postgres notices the closed socket within client_connection_check_interval.
          await delay(ADVISORY_LOCK_CONNECTION_CHECK_MILLIS * 4);
        }

        // The abandoned backend has left the queue before the holder lets go: nothing is left that
        // could be granted the lock.
        expect((await probeLockSessions()).waiters).toEqual([]);
        const stillThere = await pool().query('select 1 from pg_stat_activity where pid = $1', [
          waiterPid,
        ]);
        expect(stillThere.rowCount).toBe(0);

        await holder.query('select pg_advisory_unlock($1)', [PROBE_LOCK_KEY]);
        holderReleased = true;
        // Watch the lock right after the release, so even a momentary grant would be seen.
        for (let poll = 0; poll < 20; poll += 1) {
          expect((await probeLockSessions()).holders).not.toContain(waiterPid);
        }
        expect(await probeLockSessions()).toEqual({ holders: [], waiters: [] });
        expect(holderPid).not.toBe(waiterPid);
      } finally {
        if (!holderReleased) {
          await holder.query('select pg_advisory_unlock($1)', [PROBE_LOCK_KEY]);
        }
        holder.release();
      }
    },
  );
});
