/**
 * Session-level advisory locks held on a dedicated pooled connection for the length of one
 * operation (e.g. applying migrations), with a bounded wait: a lock another session holds for too
 * long fails with `AdvisoryLockTimeoutError`, naming the lock, instead of hanging.
 *
 * Two bounds, because an abandoned waiter is worse than a slow one. Postgres cancels the wait at
 * `timeoutMillis` (a transaction-local `lock_timeout`). If that answer does not arrive by
 * `timeoutMillis + ADVISORY_LOCK_DEADLINE_GRACE_MILLIS`, or the caller aborts `wait.signal`, the
 * waiter is abandoned: its backend is terminated through `wait.control` (so it leaves the lock
 * queue at once and can never become the holder later) and its client is destroyed, never pooled.
 * Without that, a test hook that timed out while its `pg_advisory_lock` was still queued left a
 * session that took the lock later and never released it.
 */
import { AdvisoryLockLostError, AdvisoryLockTimeoutError } from './errors.js';

/** SQLSTATE lock_not_available: a lock wait ran past `lock_timeout`. */
export const LOCK_NOT_AVAILABLE_SQLSTATE = '55P03';

/** How long after `lock_timeout` the client-side deadline abandons a wait the server has not ended. */
export const ADVISORY_LOCK_DEADLINE_GRACE_MILLIS = 1_000;

/**
 * `client_connection_check_interval` during the wait: if the client's socket goes away (a killed
 * test worker), Postgres notices within this long and drops the waiter, instead of granting it the
 * lock when the holder releases.
 */
export const ADVISORY_LOCK_CONNECTION_CHECK_MILLIS = 250;

/** Something that can run one statement on another connection, e.g. the client's own pool. */
export interface AdvisoryLockControl {
  query(text: string, values: unknown[]): Promise<unknown>;
}

/** How long to wait for an advisory lock, and what the timeout error says. */
export interface AdvisoryLockWait {
  /** A positive integer. Applied as a transaction-local `lock_timeout` around the lock call only. */
  readonly timeoutMillis: number;
  /** What the lock guards, for the message, e.g. 'the migration lock'. */
  readonly lockName: string;
  /** What to do about it, for the message. */
  readonly remedy: string;
  /** Abandons the wait early (e.g. the test file is closing). */
  readonly signal?: AbortSignal;
  /**
   * Another connection used to terminate an abandoned waiter's backend (`pg_terminate_backend`),
   * so it leaves the lock queue at once. Without it the destroyed socket is noticed within
   * ADVISORY_LOCK_CONNECTION_CHECK_MILLIS.
   */
  readonly control?: AdvisoryLockControl;
}

/** The part of a pooled `pg` client the lock helper uses. */
export interface AdvisoryLockClient {
  query(text: string, values: unknown[]): Promise<unknown>;
  /** `true` destroys the connection instead of returning it to the pool. */
  release(destroy?: boolean): void;
  /** pg's client events: `error` means the session (and its lock) is gone (M2-18 review). */
  once?(event: 'error', listener: (error: Error) => void): unknown;
  removeListener?(event: 'error', listener: (error: Error) => void): unknown;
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

/** The backend pid from the setup statement's result, when the client returned one. */
function readBackendPid(result: unknown): number | undefined {
  if (typeof result !== 'object' || result === null || !('rows' in result)) {
    return undefined;
  }
  const rows: unknown = result.rows;
  const [first]: ReadonlyArray<unknown> = Array.isArray(rows) ? rows : [];
  if (typeof first === 'object' && first !== null && 'pid' in first) {
    return Number.isSafeInteger(first.pid) ? Number(first.pid) : undefined;
  }
  return undefined;
}

/** Why a wait was abandoned on the client side, and whether the caller aborted it early. */
class WaitAbandoned {
  readonly reason: unknown;
  readonly aborted: boolean;
  constructor(reason: unknown, aborted: boolean) {
    this.reason = reason;
    this.aborted = aborted;
  }
}

/**
 * Takes session advisory lock `lockKey` on `client`, waiting at most `wait.timeoutMillis`:
 *   begin;
 *   select pg_backend_pid(), set_config('lock_timeout', $1, true),
 *          set_config('client_connection_check_interval', $2, true);
 *   select pg_advisory_lock($3); commit
 * The session lock outlives the transaction; both settings do not, so the pooled connection keeps
 * its defaults for everything after. A wait the server ends throws `AdvisoryLockTimeoutError`
 * with the 55P03 error as `cause`. A wait abandoned on the client side (the deadline above, or
 * `wait.signal`) terminates the backend through `wait.control` and throws
 * `AdvisoryLockTimeoutError` with the abandonment reason as `cause`.
 *
 * Owns `client` on failure: on any error, RangeError included, the client is destroyed
 * (`release(true)`) before the rejection, so a failed waiter never returns to a pool. On success
 * the caller keeps it, holding the lock. Throws `RangeError` before any statement for a
 * non-positive or fractional timeout.
 */
export async function acquireSessionAdvisoryLock(
  client: AdvisoryLockClient,
  lockKey: number,
  wait: AdvisoryLockWait,
): Promise<void> {
  if (!Number.isSafeInteger(wait.timeoutMillis) || wait.timeoutMillis <= 0) {
    client.release(true);
    throw new RangeError(
      `An advisory-lock wait needs a positive whole number of milliseconds, got ${wait.timeoutMillis}`,
    );
  }
  let backendPid: number | undefined;
  let clientDestroyed = false;
  const destroyClient = (): void => {
    if (!clientDestroyed) {
      clientDestroyed = true;
      client.release(true);
    }
  };
  const startedAt = performance.now();
  const sequence = (async (): Promise<void> => {
    await client.query('begin', []);
    backendPid = readBackendPid(
      await client.query(
        "select pg_backend_pid() as pid, set_config('lock_timeout', $1, true), set_config('client_connection_check_interval', $2, true)",
        [String(wait.timeoutMillis), String(ADVISORY_LOCK_CONNECTION_CHECK_MILLIS)],
      ),
    );
    await client.query('select pg_advisory_lock($1)', [lockKey]);
    await client.query('commit', []);
  })();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const abandoned = new Promise<WaitAbandoned>((resolve) => {
    const abandon = (reason: unknown, aborted: boolean): void =>
      resolve(new WaitAbandoned(reason, aborted));
    deadline = setTimeout(
      () =>
        abandon(
          new Error(
            `No answer from the server ${ADVISORY_LOCK_DEADLINE_GRACE_MILLIS} ms after lock_timeout`,
          ),
          false,
        ),
      wait.timeoutMillis + ADVISORY_LOCK_DEADLINE_GRACE_MILLIS,
    );
    if (wait.signal?.aborted === true) {
      abandon(wait.signal.reason, true);
    }
    onAbort = () => abandon(wait.signal?.reason, true);
    wait.signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const outcome = await Promise.race([sequence.then(() => undefined), abandoned]);
    if (outcome === undefined) {
      return;
    }
    // The losing lock call fails once its backend is gone; that failure is the expected end of an
    // abandoned wait, already reported through the rejection below.
    sequence.catch(() => undefined);
    const terminated =
      backendPid === undefined || wait.control === undefined
        ? undefined
        : await settle(
            () =>
              wait.control?.query('select pg_terminate_backend($1)', [backendPid]) ??
              Promise.resolve(),
          );
    destroyClient();
    const timeout = new AdvisoryLockTimeoutError(
      lockKey,
      wait,
      outcome.reason,
      outcome.aborted ? performance.now() - startedAt : undefined,
    );
    if (terminated !== undefined && !terminated.ok) {
      throw new AggregateError(
        [timeout, terminated.error],
        `The wait for advisory lock ${lockKey} was abandoned, and terminating its backend failed`,
      );
    }
    throw timeout;
  } catch (error) {
    // Every failure path ends the session exactly once; the abandonment path above already did.
    destroyClient();
    if (error instanceof AdvisoryLockTimeoutError || error instanceof AggregateError) {
      throw error;
    }
    if (isLockNotAvailable(error)) {
      throw new AdvisoryLockTimeoutError(lockKey, wait, error);
    }
    throw error;
  } finally {
    clearTimeout(deadline);
    if (onAbort !== undefined) {
      wait.signal?.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * Runs `work` while `client`'s session holds advisory lock `lockKey`, then unlocks and releases
 * the client. The lock wait is bounded by `wait` (see `acquireSessionAdvisoryLock`).
 *
 * - `work`'s own error always surfaces. If unlocking fails too, both are thrown together as an
 *   `AggregateError` (work first), so an unlock failure can never hide why the work failed.
 * - A client whose lock or unlock call failed is destroyed rather than returned to the pool: its
 *   session may still hold the lock, be queued for it, or hold an aborted transaction, and ending
 *   the session is what releases it.
 */
export async function withSessionAdvisoryLock<T>(
  client: AdvisoryLockClient,
  lockKey: number,
  wait: AdvisoryLockWait,
  work: () => Promise<T>,
): Promise<T> {
  // acquireSessionAdvisoryLock destroys the client itself when it fails.
  await acquireSessionAdvisoryLock(client, lockKey, wait);
  // M2-18 review: a lock connection that dies mid-work releases the lock; the work then ran
  // unserialised, so the operation fails with AdvisoryLockLostError even when the work succeeded.
  let lostWith: { readonly error: Error } | undefined;
  const onConnectionError = (error: Error): void => {
    lostWith = { error };
  };
  client.once?.('error', onConnectionError);
  const worked = await settle(work);
  client.removeListener?.('error', onConnectionError);
  const result: Settled<T> =
    lostWith === undefined
      ? worked
      : { ok: false, error: new AdvisoryLockLostError(lockKey, wait.lockName, lostWith.error) };
  const unlocked = await settle(() => client.query('select pg_advisory_unlock($1)', [lockKey]));
  client.release(!unlocked.ok);
  if (lostWith !== undefined) {
    // The unlock on the dead session fails by construction; the loss is the error that matters.
    throw result.ok
      ? new AdvisoryLockLostError(lockKey, wait.lockName, lostWith.error)
      : result.error;
  }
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
