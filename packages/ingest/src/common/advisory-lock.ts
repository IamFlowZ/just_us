/**
 * The per-command advisory lock: two runs of the same ingest family would race partial-vs-hydrated
 * writes and read the same watermark, so the second one stops before writing anything.
 */
import type { DatabaseHandle } from '@just-us/db';
import { IngestAlreadyRunningError } from './errors.js';

/**
 * Runs `run` while this process holds session advisory lock `key` on a dedicated pooled connection
 * (`pg_try_advisory_lock`, so a held lock fails fast with `IngestAlreadyRunningError` instead of
 * waiting). `run`'s error always surfaces; a failed unlock destroys the connection, which releases
 * the lock with the session.
 */
export async function withTryAdvisoryLock<T>(
  pool: DatabaseHandle['pool'],
  key: number,
  run: () => Promise<T>,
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
  try {
    return await run();
  } finally {
    try {
      await client.query('select pg_advisory_unlock($1)', [key]);
      client.release();
    } catch {
      // Ending the session releases the lock; the work's own outcome is what the caller needs.
      client.release(true);
    }
  }
}
