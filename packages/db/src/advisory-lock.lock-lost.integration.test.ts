/**
 * M2-18 review: the connection holding a session advisory lock (the migration lock's pattern) dies
 * while the locked work runs. The work must fail with DB_ADVISORY_LOCK_LOST, not succeed unprotected.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withSessionAdvisoryLock } from './advisory-lock.js';
import { AdvisoryLockLostError, DB_ERROR_CODES } from './errors.js';
import { connectTestDatabase, type TestDatabase } from './testing/test-database.js';

/** Distinct from every lock key the project uses. */
const PROBE_KEY = 0x4a55_1819;
const WAIT = { timeoutMillis: 5_000, lockName: 'the probe lock', remedy: 'release it' } as const;

describe('withSessionAdvisoryLock when its connection dies', () => {
  let database: TestDatabase | undefined;
  let killer: pg.Client | undefined;

  beforeAll(async () => {
    database = await connectTestDatabase();
    killer = new pg.Client({ connectionString: database.connectionString });
    await killer.connect();
  });

  afterAll(async () => {
    await killer?.end();
    await database?.close();
  });

  it('fails with AdvisoryLockLostError even though the work itself returned', async () => {
    if (database === undefined || killer === undefined) {
      throw new Error('connected in beforeAll');
    }
    const lockClient = await database.pool.connect();
    const ended = new Promise<void>((resolve) => lockClient.once('end', () => resolve()));
    const holder = killer;
    const failure = await withSessionAdvisoryLock(lockClient, PROBE_KEY, WAIT, async () => {
      await holder.query(
        `select pg_terminate_backend(pid) from pg_locks
          where locktype = 'advisory' and classid = 0 and objid = $1 and objsubid = 1 and granted`,
        [PROBE_KEY],
      );
      await ended;
      return 'migrated';
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AdvisoryLockLostError);
    expect((failure as AdvisoryLockLostError).code).toBe(DB_ERROR_CODES.advisoryLockLost);
    // The pool recovers.
    await expect(database.pool.query('select 1 as one')).resolves.toMatchObject({
      rows: [{ one: 1 }],
    });
  });
});
