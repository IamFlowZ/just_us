/**
 * The guard around every database call that binds an address or a token. DrizzleQueryError puts its
 * bound parameters in its message and pg puts the key in its detail, so neither may reach a logger.
 */
import { SubscriberStoreError } from '../errors.js';

const MAX_CAUSE_DEPTH = 8;
/** An SQLSTATE ('23505') or a driver code ('ECONNREFUSED'): closed shapes that cannot hold an address. */
const DATABASE_CODE_PATTERN = /^(?:[0-9A-Z]{5}|E[A-Z_]{2,30})$/;
const NON_ERROR_NAME = 'non-error';

/** The first database code in `error` or its causes. */
function findDatabaseCode(error: unknown, depth = 0): string | null {
  if (!(error instanceof Error) || depth > MAX_CAUSE_DEPTH) {
    return null;
  }
  if ('code' in error && typeof error.code === 'string' && DATABASE_CODE_PATTERN.test(error.code)) {
    return error.code;
  }
  return findDatabaseCode(error.cause, depth + 1);
}

/**
 * Runs `work`; anything it throws leaves as a SubscriberStoreError naming the operation and the code,
 * without a cause. Every error is converted, not only the driver's: a wrapper we do not recognise
 * (a failed rollback, a new Drizzle class) must not leak what it wraps.
 */
export async function withSubscriberStoreErrors<T>(
  operation: string,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof SubscriberStoreError) {
      throw error;
    }
    throw new SubscriberStoreError(
      operation,
      findDatabaseCode(error),
      error instanceof Error ? error.name : NON_ERROR_NAME,
    );
  }
}
