/**
 * M2-18 review: the run-lock connection's backend dies mid-run (pg_terminate_backend). Postgres
 * releases the session lock, so the run must fail with INGEST_RUN_LOCK_LOST instead of finishing as
 * if it were still protected, and the failed unlock is logged with INGEST_RUN_LOCK_RELEASE_FAILED.
 */
import { createLogger } from '@just-us/shared';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { RUN_LOCK_RELEASE_FAILED_LOG_MESSAGE, withTryAdvisoryLock } from './advisory-lock.js';
import { INGEST_ERROR_CODES, IngestRunLockLostError } from './errors.js';

const database = useIsolatedTestDatabase();
/** Distinct from every lock key the project uses. */
const PROBE_KEY = 0x4a55_1818;
const POLL_INTERVAL_MILLIS = 20;
const POLL_LIMIT = 250;

let killer: pg.Client | undefined;
let lines: string[] = [];

beforeEach(async () => {
  lines = [];
  killer = new pg.Client({ connectionString: database.connectionString });
  await killer.connect();
});

afterEach(async () => {
  await killer?.end();
});

function logger() {
  return createLogger({ level: 'info', destination: { write: (line) => lines.push(line) } });
}

async function terminateLockHolder(): Promise<void> {
  if (killer === undefined) {
    throw new Error('connected in beforeEach');
  }
  const result = await killer.query<{ terminated: boolean }>(
    `select pg_terminate_backend(pid) as terminated from pg_locks
      where locktype = 'advisory' and classid = 0 and objid = $1 and objsubid = 1 and granted`,
    [PROBE_KEY],
  );
  expect(result.rows.map((row) => row.terminated)).toEqual([true]);
}

async function waitFor(signal: AbortSignal): Promise<void> {
  for (let attempt = 0; attempt < POLL_LIMIT && !signal.aborted; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MILLIS));
  }
  expect(signal.aborted).toBe(true);
}

describe('withTryAdvisoryLock when the lock connection dies', () => {
  it('fails a run that completes anyway with INGEST_RUN_LOCK_LOST and logs the failed unlock', async () => {
    const failure = await withTryAdvisoryLock(
      database.pool,
      PROBE_KEY,
      async (lockLost) => {
        await terminateLockHolder();
        await waitFor(lockLost);
        expect(lockLost.reason).toBeInstanceOf(IngestRunLockLostError);
        return 'finished unlocked';
      },
      { logger: logger() },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    expect((failure as IngestRunLockLostError).code).toBe(INGEST_ERROR_CODES.INGEST_RUN_LOCK_LOST);
    expect((failure as IngestRunLockLostError).runError).toBeUndefined();
    const warnings = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(warnings).toEqual([
      expect.objectContaining({
        level: 40,
        msg: RUN_LOCK_RELEASE_FAILED_LOG_MESSAGE,
        code: INGEST_ERROR_CODES.INGEST_RUN_LOCK_RELEASE_FAILED,
        lockKey: PROBE_KEY,
        lockLost: true,
      }),
    ]);

    // The lock is free again (released with the dead session), and the pool still works.
    await expect(
      withTryAdvisoryLock(database.pool, PROBE_KEY, async () => 'next run'),
    ).resolves.toBe('next run');
  });

  it('a run that throws after the loss reports the loss, keeping its own error', async () => {
    const runError = new Error('a statement failed later');
    const failure = await withTryAdvisoryLock(database.pool, PROBE_KEY, async (lockLost) => {
      await terminateLockHolder();
      await waitFor(lockLost);
      throw runError;
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    expect((failure as IngestRunLockLostError).runError).toBe(runError);
  });

  it('a healthy run releases the lock without a warning', async () => {
    await expect(
      withTryAdvisoryLock(database.pool, PROBE_KEY, async (lockLost) => lockLost.aborted, {
        logger: logger(),
      }),
    ).resolves.toBe(false);
    expect(lines).toEqual([]);
  });
});
