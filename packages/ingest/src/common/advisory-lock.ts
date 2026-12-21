/**
 * The per-command advisory lock: two runs of the same ingest family would race partial-vs-hydrated
 * writes and read the same watermark, so the second one stops before writing anything.
 */
import type { DatabaseHandle } from '@just-us/db';
import type { Logger } from '@just-us/shared';
import { INGEST_ERROR_CODES, IngestAlreadyRunningError, IngestRunLockLostError } from './errors.js';

/** The warn line when `pg_advisory_unlock` fails at the end of a run. */
export const RUN_LOCK_RELEASE_FAILED_LOG_MESSAGE =
  'Could not release the ingest run lock; ending its session instead';

/** Optional collaborators of {@link withTryAdvisoryLock}. */
export interface TryAdvisoryLockOptions {
  /** Receives the coded warn line when the unlock fails. */
  readonly logger?: Logger | undefined;
}

/**
 * Runs `run` while this process holds session advisory lock `key` on a dedicated pooled connection
 * (`pg_try_advisory_lock`, so a held lock fails fast with `IngestAlreadyRunningError` instead of
 * waiting). `run`'s error always surfaces; a failed unlock is logged (INGEST_RUN_LOCK_RELEASE_FAILED)
 * and destroys the connection, which releases the lock with the session.
 *
 * Lock loss (M2-18 review): if the lock connection emits `error` while `run` works (its backend was
 * terminated), Postgres has already released the lock. `run` receives an AbortSignal that aborts at
 * that moment with IngestRunLockLostError as its reason, for work that can stop early; when `run`
 * resolves anyway, IngestRunLockLostError is thrown instead of its result, so the command fails.
 */
export async function withTryAdvisoryLock<T>(
  pool: DatabaseHandle['pool'],
  key: number,
  run: (lockLost: AbortSignal) => Promise<T>,
  options: TryAdvisoryLockOptions = {},
): Promise<T> {
  const client = await pool.connect();
  let acquired = false;
  try {
    const result = await client.query<{ readonly acquired: boolean }>(
      'select pg_try_advisory_lock($1) as acquired',
      [key],
    );
    acquired = result.rows[0]?.acquired === true;
  } catch (error) {
    client.release(true);
    throw error;
  }
  if (!acquired) {
    client.release();
    throw new IngestAlreadyRunningError(key);
  }
  const lockLost = new AbortController();
  const onConnectionError = (error: Error): void => {
    lockLost.abort(new IngestRunLockLostError(key, error));
  };
  client.once('error', onConnectionError);
  try {
    const result = await run(lockLost.signal);
    if (lockLost.signal.aborted) {
      throw lockLost.signal.reason;
    }
    return result;
  } catch (error) {
    // A run that failed after its lock was lost reports the lost lock, with its own error kept.
    if (lockLost.signal.aborted && !(error instanceof IngestRunLockLostError)) {
      const lost: unknown = lockLost.signal.reason;
      throw lost instanceof IngestRunLockLostError ? lost.withRunError(error) : error;
    }
    throw error;
  } finally {
    client.removeListener('error', onConnectionError);
    try {
      await client.query('select pg_advisory_unlock($1)', [key]);
      client.release();
    } catch (unlockError) {
      // Ending the session releases the lock; the work's own outcome is what the caller needs.
      options.logger?.warn(
        {
          code: INGEST_ERROR_CODES.INGEST_RUN_LOCK_RELEASE_FAILED,
          lockKey: key,
          lockLost: lockLost.signal.aborted,
          err: unlockError,
        },
        RUN_LOCK_RELEASE_FAILED_LOG_MESSAGE,
      );
      client.release(true);
    }
  }
}
