/**
 * An executor that must never be used: package-internal support for tests proving that a loader
 * validates its arguments before it runs any statement.
 */
import type { DatabaseExecutor } from '../client.js';

/** Throws on any property access, proving a loader never touches the executor before validating. */
export function untouchableExecutor(): DatabaseExecutor {
  return new Proxy(
    {},
    {
      get(_target, property): never {
        throw new Error(`executor.${String(property)} was accessed before validation ran`);
      },
    },
  ) as DatabaseExecutor;
}
