/** Change detection over stored rows, for the dry-run writer and the partial-bill fast path. Pure. */
import { isDeepStrictEqual } from 'node:util';

function propertyOf(row: object, key: string): unknown {
  const value: unknown = Reflect.get(row, key);
  return value;
}

function valuesEqual(stored: unknown, incoming: unknown): boolean {
  const storedValue = stored === undefined ? null : stored;
  const incomingValue = incoming === undefined ? null : incoming;
  if (storedValue instanceof Date || incomingValue instanceof Date) {
    return (
      storedValue instanceof Date &&
      incomingValue instanceof Date &&
      storedValue.getTime() === incomingValue.getTime()
    );
  }
  return isDeepStrictEqual(storedValue, incomingValue);
}

/**
 * True when every key in `keys` (default: every key `incoming` carries) is equal: Dates by epoch ms,
 * undefined ≡ null, everything else by `util.isDeepStrictEqual` (so jsonb read back equals what was
 * written, whatever its key order).
 */
export function isStoredRowEqual(
  stored: object,
  incoming: object,
  keys: readonly string[] = Object.keys(incoming),
): boolean {
  return keys.every((key) => valuesEqual(propertyOf(stored, key), propertyOf(incoming, key)));
}

/** True when both sets hold the same keys (`key` names the key field) with equal rows. */
export function isStoredChildSetEqual(
  stored: readonly object[],
  incoming: readonly object[],
  key: string,
  compareKeys?: readonly string[],
): boolean {
  if (stored.length !== incoming.length) {
    return false;
  }
  const storedByKey = new Map(stored.map((row) => [propertyOf(row, key), row]));
  return incoming.every((row) => {
    const match = storedByKey.get(propertyOf(row, key));
    return match !== undefined && isStoredRowEqual(match, row, compareKeys);
  });
}
