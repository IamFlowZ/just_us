import { UpsertRowMissingError } from '../errors.js';

/**
 * Returns one row per input key, in input order, looked up in `rowsByKey`. A key without a row is
 * an impossible state after a successful upsert, so it throws `UpsertRowMissingError`; loaders
 * call this inside their transaction so the throw rolls the batch back.
 */
export function orderRowsByKey<TRow>(
  tableName: string,
  inputKeys: ReadonlyArray<string>,
  rowsByKey: ReadonlyMap<string, TRow>,
): ReadonlyArray<TRow> {
  return inputKeys.map((key) => {
    const row = rowsByKey.get(key);
    if (row === undefined) {
      throw new UpsertRowMissingError(tableName, key);
    }
    return row;
  });
}
