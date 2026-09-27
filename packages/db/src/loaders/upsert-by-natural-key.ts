/**
 * Upsert on an arbitrary natural key (a unique constraint other than `(source, source_id)`):
 * reference data such as districts and legislative sessions, and ingested tables without a source
 * key such as `terms` and `legislator_identifiers`.
 */
import { getTableName, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgInsertValue, PgTable } from 'drizzle-orm/pg-core';
import type { DatabaseExecutor } from '../client.js';
import { InvalidLoaderArgumentError } from '../errors.js';
import { chunkArray, computeMaxRowsPerStatement } from './batching.js';
import { sortByConflictKey } from './conflict-key-order.js';
import { buildConflictUpdate } from './conflict-update.js';
import { assertNoDuplicateKeys } from './duplicate-keys.js';
import {
  assertRowsCarryManagedColumns,
  type ManagedColumnKey,
  resolveManagedColumns,
} from './managed-columns.js';
import { findColumnEntry, listTableColumns, readRowValue } from './table-columns.js';
import type { UpsertOutcomeCounts } from './upsert-outcome.js';

/** Options of `upsertByNaturalKey`. */
export interface UpsertByNaturalKeyOptions<TTable extends PgTable> {
  /**
   * The natural key: exactly the columns of one unique constraint or unique index, e.g.
   * `[districts.code, districts.cycle]`. Every row must carry a value for each. Rows are written
   * sorted by these values in this order, so list them in the constraint's order: two writers of a
   * table share a lock order only when they name its key the same way.
   */
  readonly conflictTarget: readonly [AnyPgColumn, ...ReadonlyArray<AnyPgColumn>];
  /**
   * The columns this call owns, as TypeScript keys. On conflict only these are overwritten from the
   * incoming row; every other column keeps its stored value (omitted = untouched). Every row must
   * carry a value for each (`null` clears the column). Natural-key columns may be listed and are
   * ignored; an empty list makes the call insert-only. Required, so each call decides what it owns.
   */
  readonly managedColumns: ReadonlyArray<ManagedColumnKey<TTable>>;
  /** Rows per INSERT statement; defaults to what fits Postgres's bind-parameter limit. */
  readonly maxRowsPerStatement?: number;
}

/**
 * `insert ... on conflict (<natural key>) do update`, returning how many rows were inserted,
 * updated, and left unchanged. It returns counts, not ids, because it also serves tables without
 * a surrogate id (`legislator_identifiers`); select the ids afterwards when they are needed.
 *
 * Contract (the same as `upsertBySourceKey`, on a caller-named key):
 * - Idempotent: loading the same rows twice leaves the table as it was and reports every row
 *   `unchanged` the second time.
 * - Omitted = untouched: on conflict only `options.managedColumns` are overwritten; columns other
 *   writers own (e.g. `legislative_sessions.is_active`, maintained by ingest) keep their values.
 * - Skip unchanged: a conflicting row is rewritten, and its `updated_at` (when the table has one)
 *   set to `now()`, only when a managed column is distinct from the stored value.
 * - A new row is inserted from everything the incoming row carries, managed or not.
 * - Fails fast with `InvalidLoaderArgumentError` before any statement on an empty conflict target,
 *   a conflict-target column of another table, an unknown or loader-owned managed column, or a
 *   row with no value (`undefined`) for a natural-key or managed column; rows repeating a natural
 *   key throw `DuplicateKeyInBatchError`.
 * - Runs in a transaction (a savepoint when `executor` is already a transaction), chunked to stay
 *   under Postgres's bind-parameter limit; the whole batch commits or none of it does.
 * - Concurrency: rows are written sorted by their conflict-target values (in `conflictTarget`
 *   order), whatever order the caller passed them in, so concurrent calls that share keys lock the
 *   shared rows in the same order and queue instead of deadlocking. As with `upsertBySourceKey`,
 *   callers that run loaders concurrently for overlapping keys must be prepared to retry the
 *   enclosing transaction on SQLSTATE 40P01 or 40001; ingest commands avoid that with their
 *   per-scope advisory lock (M1-04).
 */
export async function upsertByNaturalKey<TTable extends PgTable>(
  executor: DatabaseExecutor,
  table: TTable,
  rows: ReadonlyArray<PgInsertValue<TTable>>,
  options: UpsertByNaturalKeyOptions<TTable>,
): Promise<UpsertOutcomeCounts> {
  const tableName = getTableName(table);
  const [firstTarget, ...otherTargets] = options.conflictTarget.map((column) =>
    findColumnEntry(table, column),
  );
  if (firstTarget === undefined) {
    throw new InvalidLoaderArgumentError(
      `upsertByNaturalKey on "${tableName}" needs at least one conflict-target column`,
    );
  }
  const naturalKey = [firstTarget, ...otherTargets] as const;
  const managed = resolveManagedColumns(
    table,
    options.managedColumns,
    naturalKey.map(({ key }) => key),
  );
  if (rows.length === 0) {
    return { inserted: 0, updated: 0, unchanged: 0 };
  }
  const keyedRows = rows.map((row, index) => {
    const naturalKeyValues = naturalKey.map(({ key }) => {
      const value = readRowValue(row, key);
      if (value === undefined) {
        throw new InvalidLoaderArgumentError(
          `Row ${index} for "${tableName}" has no value for natural-key column "${key}"`,
        );
      }
      return value;
    });
    return { row, naturalKeyValues };
  });
  assertNoDuplicateKeys(
    tableName,
    keyedRows.map(({ naturalKeyValues }) => JSON.stringify(naturalKeyValues)),
  );
  assertRowsCarryManagedColumns(tableName, rows, managed);

  const conflictUpdate = buildConflictUpdate(table, managed, naturalKey);
  const maxRowsPerStatement =
    options.maxRowsPerStatement ?? computeMaxRowsPerStatement(listTableColumns(table).length);
  // Lock order must match across concurrent writers, so rows go in sorted by their conflict key,
  // not in the caller's order (the result is counts, so order is not observable).
  const rowsInLockOrder = sortByConflictKey(
    keyedRows,
    ({ naturalKeyValues }) => naturalKeyValues,
  ).map(({ row }) => row);

  return executor.transaction(async (transaction) => {
    const written: Array<{ readonly wasInserted: boolean }> = [];
    for (const chunk of chunkArray(rowsInLockOrder, maxRowsPerStatement)) {
      const writtenInChunk = await transaction
        .insert(table)
        .values([...chunk])
        .onConflictDoUpdate({
          target: [...options.conflictTarget],
          set: conflictUpdate.set,
          setWhere: conflictUpdate.setWhere,
        })
        // xmax is 0 for a freshly inserted row and the updating transaction's id otherwise; rows
        // the guard skipped are not returned at all.
        .returning({ wasInserted: sql<boolean>`(xmax = 0)` });
      written.push(...writtenInChunk);
    }
    const inserted = written.filter((row) => row.wasInserted).length;
    return {
      inserted,
      updated: written.length - inserted,
      unchanged: rows.length - written.length,
    };
  });
}
