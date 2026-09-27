/**
 * Managed columns: the columns one loader call owns. On conflict a loader overwrites only these;
 * every other column keeps its stored value ("omitted = untouched"), so a partial payload (a list
 * endpoint, a re-sync that does not carry enrichment) cannot erase data it never had.
 */
import { getTableName } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { InvalidLoaderArgumentError } from '../errors.js';
import { REMOVED_AT_COLUMN_KEY } from '../removable-table.js';
import { listTableColumns, readRowValue, type TableColumnEntry } from './table-columns.js';

/** TypeScript property keys of a table's columns, e.g. `'sourceId'`. */
export type TableColumnKey<TTable extends PgTable> = keyof TTable['_']['columns'] & string;

/** The TypeScript key of the timestamp the loaders stamp whenever they write a row. */
export const UPDATED_AT_COLUMN_KEY = 'updatedAt';

/**
 * Columns the loaders maintain themselves, so no call may manage them: the surrogate key, the row
 * timestamps, and the soft-delete mark. Set membership decides `removedAt`, not column ownership:
 * a row a call writes is present in its source, so the loaders clear the mark whatever
 * `managedColumns` says, and only `markRowsRemoved` sets it.
 */
export const LOADER_OWNED_COLUMN_KEYS = [
  'id',
  'createdAt',
  UPDATED_AT_COLUMN_KEY,
  REMOVED_AT_COLUMN_KEY,
] as const;
/** One of `LOADER_OWNED_COLUMN_KEYS`. */
export type LoaderOwnedColumnKey = (typeof LOADER_OWNED_COLUMN_KEYS)[number];

/** A column key a loader call may list in `managedColumns`. */
export type ManagedColumnKey<TTable extends PgTable> = Exclude<
  TableColumnKey<TTable>,
  LoaderOwnedColumnKey
>;

const LOADER_OWNED_KEYS: ReadonlySet<string> = new Set(LOADER_OWNED_COLUMN_KEYS);

/**
 * Derives `managedColumns` from a payload whose shape is exactly what the call owns: every key the
 * payload carries a value for (`null` counts, `undefined` does not), minus the loader-owned columns
 * and `excludedKeys`. Natural-key columns may stay in the list; the loaders ignore them because
 * their values cannot differ on conflict. Derive from one representative payload: the loader then
 * requires every row of the batch to carry the same columns.
 *
 * @example
 * // Own everything the member mapper emits except the slug, which is set on insert only.
 * const managedColumns = managedColumnsFromPayload(mappedMember, ['slug']);
 */
export function managedColumnsFromPayload<
  TPayload extends object,
  TExcludedKey extends keyof TPayload & string = never,
>(
  payload: TPayload,
  excludedKeys: ReadonlyArray<TExcludedKey> = [],
): ReadonlyArray<Exclude<keyof TPayload & string, LoaderOwnedColumnKey | TExcludedKey>> {
  const excluded: ReadonlySet<string> = new Set(excludedKeys);
  return Object.keys(payload).filter(
    (key): key is Exclude<keyof TPayload & string, LoaderOwnedColumnKey | TExcludedKey> =>
      readRowValue(payload, key) !== undefined && !LOADER_OWNED_KEYS.has(key) && !excluded.has(key),
  );
}

/**
 * Validates a call's `managedColumns` against `table` and returns the columns to overwrite on
 * conflict, in declaration order. `conflictKeys` (the natural key the statement targets) are
 * dropped because their values are equal on conflict by definition. An empty result makes the
 * call insert-only: existing rows are left exactly as they are. Throws
 * `InvalidLoaderArgumentError` for a key that is not a column of the table or a loader-owned key.
 */
export function resolveManagedColumns(
  table: PgTable,
  managedColumns: ReadonlyArray<string>,
  conflictKeys: ReadonlyArray<string>,
): ReadonlyArray<TableColumnEntry> {
  const tableName = getTableName(table);
  const columns = listTableColumns(table);
  const columnKeys: ReadonlySet<string> = new Set(columns.map(({ key }) => key));
  for (const key of managedColumns) {
    if (!columnKeys.has(key)) {
      throw new InvalidLoaderArgumentError(
        `"${key}" in managedColumns is not a column of "${tableName}"`,
      );
    }
    if (LOADER_OWNED_KEYS.has(key)) {
      throw new InvalidLoaderArgumentError(
        `"${key}" in managedColumns is maintained by the loader itself and cannot be managed`,
      );
    }
  }
  const managedKeys: ReadonlySet<string> = new Set(managedColumns);
  const naturalKeys: ReadonlySet<string> = new Set(conflictKeys);
  return columns.filter(({ key }) => managedKeys.has(key) && !naturalKeys.has(key));
}

/**
 * Fails fast with `InvalidLoaderArgumentError` when a row sets `removedAt`, with any value, null
 * included (`undefined` is no value, as everywhere in the loaders). A row handed to a loader is
 * live by definition, and removal and restoration are the loaders' job. Without this check, a
 * mapper that copied a stored row could insert a row already removed, or pin a stale mark.
 */
export function assertRowsLeaveRemovedAtUnset(
  tableName: string,
  rows: ReadonlyArray<object>,
): void {
  rows.forEach((row, index) => {
    if (readRowValue(row, REMOVED_AT_COLUMN_KEY) !== undefined) {
      throw new InvalidLoaderArgumentError(
        `Row ${index} for "${tableName}" sets "${REMOVED_AT_COLUMN_KEY}", which the loaders maintain: leave it out (a row passed to a loader is live)`,
      );
    }
  });
}

/**
 * Fails fast when a row carries no value for a managed column. Drizzle writes a column's DEFAULT
 * for an `undefined` field, which the conflict update would then copy over the stored value,
 * silently erasing it. `null` is a value (it clears the column); `undefined` is not.
 */
export function assertRowsCarryManagedColumns(
  tableName: string,
  rows: ReadonlyArray<object>,
  managed: ReadonlyArray<TableColumnEntry>,
): void {
  rows.forEach((row, index) => {
    const missing = managed.find(({ key }) => readRowValue(row, key) === undefined);
    if (missing !== undefined) {
      throw new InvalidLoaderArgumentError(
        `Row ${index} for "${tableName}" has no value for managed column "${missing.key}": pass null to clear it, or leave it out of managedColumns to keep the stored value`,
      );
    }
  });
}
