import { DuplicateKeyInBatchError } from '../errors.js';

/** Returns each key that appears more than once, in first-occurrence order. */
export function findDuplicateKeys(keys: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) {
      duplicates.add(key);
    }
    seen.add(key);
  }
  return [...duplicates];
}

/** Throws `DuplicateKeyInBatchError` when a batch repeats a natural key. */
export function assertNoDuplicateKeys(tableName: string, keys: ReadonlyArray<string>): void {
  const duplicates = findDuplicateKeys(keys);
  if (duplicates.length > 0) {
    throw new DuplicateKeyInBatchError(tableName, duplicates);
  }
}
