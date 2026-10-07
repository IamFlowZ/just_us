/**
 * Session-level advisory locks held on a dedicated pooled connection for the length of one
 * operation (e.g. applying migrations), with a bounded wait: a lock another session holds for too
 * long fails with `AdvisoryLockTimeoutError`, naming the lock, instead of hanging.
 */
import { AdvisoryLockTimeoutError } from './errors.js';

/** SQLSTATE lock_not_available: a lock wait ran past `lock_timeout`. */
export const LOCK_NOT_AVAILABLE_SQLSTATE = '55P03';

/** How long to wait for an advisory lock, and what the timeout error says. */
export interface AdvisoryLockWait {
  /** A positive integer. Applied as a transaction-local `lock_timeout` around the lock call only. */
  readonly timeoutMillis: number;
  /** What the lock guards, for the message, e.g. 'the migration lock'. */
  readonly lockName: string;
  /** What to do about it, for the message. */
  readonly remedy: string;
}

/** The part of a pooled `pg` client the lock helper uses. */
export interface AdvisoryLockClient {
  query(text: string, values: unknown[]): Promise<unknown>;
  /** `true` destroys the connection instead of returning it to the pool. */
  release(destroy?: boolean): void;
}

type Settled<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

async function settle<T>(run: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  }
}

function isLockNotAvailable(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === LOCK_NOT_AVAILABLE_SQLSTATE
  );
}

/**
 * Takes session advisory lock `lockKey` on `client`, waiting at most `wait.timeoutMillis`:
 *   begin; select set_config('lock_timeout', $1, true); select pg_advisory_lock($2); commit
 * The session lock outlives the transaction; the `lock_timeout` setting does not, so the pooled
 * connection keeps its default for everything after. A wait that runs out throws
 * `AdvisoryLockTimeoutError`, with the 55P03 error as `cause`. On any failure the session may hold
 * an aborted transaction, so the caller destroys the client (`release(true)`). Throws `RangeError`
 * before any statement for a non-positive or fractional timeout.
 */
export async function acquireSessionAdvisoryLock(
  client: AdvisoryLockClient,
  lockKey: number,
  wait: AdvisoryLockWait,
): Promise<void> {
  if (!Number.isSafeInteger(wait.timeoutMillis) || wait.timeoutMillis <= 0) {
    throw new RangeError(
      `An advisory-lock wait needs a positive whole number of milliseconds, got ${wait.timeoutMillis}`,
    );
  }
  try {
    await client.query('begin', []);
    await client.query("select set_config('lock_timeout', $1, true)", [String(wait.timeoutMillis)]);
    await client.query('select pg_advisory_lock($1)', [lockKey]);
    await client.query('commit', []);
  } catch (error) {
    if (isLockNotAvailable(error)) {
      throw new AdvisoryLockTimeoutError(lockKey, wait, error);
    }
    throw error;
  }
}

/**
 * Runs `work` while `client`'s session holds advisory lock `lockKey`, then unlocks and releases
 * the client. The lock wait is bounded by `wait` (see `acquireSessionAdvisoryLock`).
 *
 * - `work`'s own error always surfaces. If unlocking fails too, both are thrown together as an
 *   `AggregateError` (work first), so an unlock failure can never hide why the work failed.
 * - A client whose lock or unlock call failed is destroyed rather than returned to the pool: its
 *   session may still hold the lock (or an aborted transaction), and ending the session is what
 *   releases it.
 */
export async function withSessionAdvisoryLock<T>(
  client: AdvisoryLockClient,
  lockKey: number,
  wait: AdvisoryLockWait,
  work: () => Promise<T>,
): Promise<T> {
  const locked = await settle(() => acquireSessionAdvisoryLock(client, lockKey, wait));
  if (!locked.ok) {
    client.release(true);
    throw locked.error;
  }
  const result = await settle(work);
  const unlocked = await settle(() => client.query('select pg_advisory_unlock($1)', [lockKey]));
  client.release(!unlocked.ok);
  if (!result.ok && !unlocked.ok) {
    throw new AggregateError(
      [result.error, unlocked.error],
      `The operation holding advisory lock ${lockKey} failed, and releasing the lock failed too`,
    );
  }
  if (!result.ok) {
    throw result.error;
  }
  if (!unlocked.ok) {
    throw unlocked.error;
  }
  return result.value;
}
