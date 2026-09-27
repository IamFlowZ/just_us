/**
 * Session-level advisory locks held on a dedicated pooled connection for the length of one
 * operation (e.g. applying migrations).
 */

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

/**
 * Runs `work` while `client`'s session holds advisory lock `lockKey`, then unlocks and releases
 * the client.
 *
 * - `work`'s own error always surfaces. If unlocking fails too, both are thrown together as an
 *   `AggregateError` (work first), so an unlock failure can never hide why the work failed.
 * - A client whose lock or unlock call failed is destroyed rather than returned to the pool: its
 *   session may still hold the lock, and ending the session is what releases it.
 */
export async function withSessionAdvisoryLock<T>(
  client: AdvisoryLockClient,
  lockKey: number,
  work: () => Promise<T>,
): Promise<T> {
  const locked = await settle(() => client.query('select pg_advisory_lock($1)', [lockKey]));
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
