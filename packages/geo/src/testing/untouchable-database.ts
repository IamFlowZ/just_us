/**
 * A database that must never be used: any property access throws, so a test passing it proves the
 * code under test returned (or failed) before touching the database.
 */
import type { DatabaseExecutor } from '@just-us/db';

/** What the untouchable database throws. */
export const UNTOUCHABLE_DATABASE_MESSAGE = 'The database was touched';

/** Throws on any property access. */
export function untouchableDatabase(): DatabaseExecutor {
  return new Proxy(
    {},
    {
      get(_target, property): never {
        throw new Error(`${UNTOUCHABLE_DATABASE_MESSAGE}: database.${String(property)}`);
      },
    },
  ) as DatabaseExecutor;
}
