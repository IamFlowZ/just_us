/**
 * Upsert on an arbitrary natural key (a unique constraint other than `(source, source_id)`):
 * reference data such as districts and legislative sessions, and ingested tables without a source
 * key such as `terms` and `legislator_identifiers`.
 */
import { and, getTableName, isNotNull, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgInsertValue, PgTable } from 'drizzle-orm/pg-core';
import type { DatabaseExecutor } from '../client.js';
import { InvalidLoaderArgumentError } from '../errors.js';
import { isRemovableTable, type RemovableTable } from '../removable-table.js';
import { withTransaction } from '../with-transaction.js';
import { chunkArray, computeMaxRowsPerStatement } from './batching.js';
import { sortByConflictKey } from './conflict-key-order.js';
import { buildConflictUpdate } from './conflict-update.js';
import { assertNoDuplicateKeys } from './duplicate-keys.js';
import {
  assertRowsCarryManagedColumns,
  assertRowsLeaveRemovedAtUnset,
  type ManagedColumnKey,
  resolveManagedColumns,
} from './managed-columns.js';
import { findColumnEntry, listTableColumns, readRowValue } from './table-columns.js';
import {
  classifyWrittenRow,
  countUpsertOutcomes,
  type UpsertOutcome,
  type UpsertOutcomeCounts,
} from './upsert-outcome.js';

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
   * ignored; an empty list makes the call insert-only (a removed row is still restored). Required,
   * so each call decides what it owns. Row locks: managing a column of a unique constraint, such as
   * a district's seat columns, locks every conflicting row FOR UPDATE; see `buildConflictUpdate`.
   */
  readonly managedColumns: ReadonlyArray<ManagedColumnKey<TTable>>;
  /** Rows per INSERT statement; defaults to what fits Postgres's bind-parameter limit. */
  readonly maxRowsPerStatement?: number;
}

/** One incoming row, with its natural-key values in conflict-target order. */
interface NaturalKeyedRow<TRow> {
  readonly row: TRow;
  readonly naturalKeyValues: ReadonlyArray<unknown>;
}

/**
 * A row's natural key rendered by Postgres as JSON text, e.g. `["<uuid>", "<uuid>", "2025-01-03"]`.
 * The pre-write read and RETURNING render the same stored values with the same function in the
 * same session, so equal keys give equal text whatever the column types.
 */
function naturalKeyText(conflictTarget: ReadonlyArray<AnyPgColumn>): SQL<string> {
  return sql<string>`json_build_array(${sql.join([...conflictTarget], sql`, `)})::text`;
}

/**
 * The natural keys (as `naturalKeyText`) among `chunk` whose rows exist but are removed: the rows
 * the chunk's write is about to restore. One SELECT per chunk; `(key columns) in ((...), ...)`
 * can use the constraint's index, and each value is bound through its column so column encoders
 * apply. A key with a null part never matches (only possible on a `nulls not distinct` key; no
 * removable table has one), so such a row would be reported `updated` instead of `restored`. See
 * TODO(PG18) in upsert-outcome.ts.
 */
async function selectRemovedNaturalKeys<TRow>(
  transaction: DatabaseExecutor,
  table: RemovableTable,
  conflictTarget: readonly [AnyPgColumn, ...ReadonlyArray<AnyPgColumn>],
  chunk: ReadonlyArray<NaturalKeyedRow<TRow>>,
): Promise<ReadonlySet<string>> {
  const keyColumns = sql.join([...conflictTarget], sql`, `);
  const keyTuples = sql.join(
    chunk.map(({ naturalKeyValues }) => {
      const boundValues = conflictTarget.map((column, index) =>
        sql.param(naturalKeyValues[index], column),
      );
      return sql`(${sql.join(boundValues, sql`, `)})`;
    }),
    sql`, `,
  );
  // Reads removed rows on purpose (the loaders' job, design §4.6 item 3).
  const removed = await transaction
    .select({ naturalKey: naturalKeyText(conflictTarget) })
    .from(table as PgTable)
    .where(and(isNotNull(table.removedAt), sql`(${keyColumns}) in (${keyTuples})`));
  return new Set(removed.map((row) => row.naturalKey));
}

/**
 * `insert ... on conflict (<natural key>) do update`, returning how many rows were inserted,
 * updated, left unchanged, and restored. It returns counts, not ids, because it also serves tables
 * without a surrogate id (`legislator_identifiers`); select the ids afterwards when they are
 * needed.
 *
 * Contract (the same as `upsertBySourceKey`, on a caller-named key):
 * - Idempotent: loading the same rows twice leaves the table as it was and reports every row
 *   `unchanged` the second time.
 * - Omitted = untouched: on conflict only `options.managedColumns` are overwritten; columns other
 *   writers own (e.g. `legislative_sessions.is_active`, maintained by ingest) keep their values.
 * - Skip unchanged: a conflicting row is rewritten, and its `updated_at` (when the table has one)
 *   set to `now()`, only when a managed column is distinct from the stored value.
 * - A new row is inserted from everything the incoming row carries, managed or not.
 * - Upserting a key asserts that the row is present in its source (design rule 6). On a removable
 *   table (`terms`, `subscriber_districts`), a removed row the call touches is restored in place
 *   with the same id, even when its managed columns are unchanged and even in insert-only mode,
 *   and is counted `restored`. Non-removable tables always count 0 `restored` and run no extra
 *   statement.
 * - How `restored` is known: in the same transaction, before each chunk's write, one read finds
 *   which of the chunk's keys are removed; a written row the read saw as removed is `restored`.
 *   This is exact when no other transaction removes or restores the same keys at the same time,
 *   which holds when the caller serializes writers of those keys. Otherwise a row can be counted
 *   `updated` instead of `restored`, or the reverse, but the stored data is right either way.
 * - Fails fast with `InvalidLoaderArgumentError` before any statement on an empty conflict target,
 *   a conflict-target column of another table, an unknown or loader-owned managed column
 *   (`removedAt` included), a row with no value (`undefined`) for a natural-key or managed column,
 *   or a row that sets `removedAt`; rows repeating a natural key throw `DuplicateKeyInBatchError`.
 * - Runs in a transaction (a savepoint when `executor` is already a transaction), chunked to stay
 *   under Postgres's bind-parameter limit; the whole batch commits or none of it does.
 * - Concurrency: rows are written sorted by their conflict-target values (in `conflictTarget`
 *   order), whatever order the caller passed them in, so concurrent calls that share keys lock the
 *   shared rows in the same order and queue instead of deadlocking. Restorations happen inside the
 *   same sorted statement, and the pre-write reads take no row locks. As with `upsertBySourceKey`,
 *   callers that run loaders concurrently for overlapping keys must be prepared to retry the
 *   enclosing transaction on SQLSTATE 40P01 or 40001, or serialize them (for example with an
 *   advisory lock held for the whole run).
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
    return { inserted: 0, updated: 0, unchanged: 0, restored: 0 };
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
  assertRowsLeaveRemovedAtUnset(tableName, rows);

  const conflictUpdate = buildConflictUpdate(table, managed, naturalKey);
  const maxRowsPerStatement =
    options.maxRowsPerStatement ?? computeMaxRowsPerStatement(listTableColumns(table).length);
  // Lock order must match across concurrent writers, so rows go in sorted by their conflict key,
  // not in the caller's order (the result is counts, so order is not observable).
  const rowsInLockOrder = sortByConflictKey(keyedRows, ({ naturalKeyValues }) => naturalKeyValues);

  return withTransaction(executor, async (transaction) => {
    const outcomes: Array<{ readonly outcome: UpsertOutcome }> = [];
    for (const chunk of chunkArray(rowsInLockOrder, maxRowsPerStatement)) {
      // Before the chunk's write, which restores: its keys whose rows are removed right now.
      const removedBeforeWrite: ReadonlySet<string> = isRemovableTable(table)
        ? await selectRemovedNaturalKeys(transaction, table, options.conflictTarget, chunk)
        : new Set<string>();
      const written = await transaction
        .insert(table)
        .values(chunk.map(({ row }) => row))
        .onConflictDoUpdate({
          target: [...options.conflictTarget],
          set: conflictUpdate.set,
          setWhere: conflictUpdate.setWhere,
        })
        // xmax is 0 for a freshly inserted row and the updating transaction's id otherwise; rows
        // the guard skipped are not returned at all.
        .returning({
          wasInserted: sql<boolean>`(xmax = 0)`,
          naturalKey: naturalKeyText(options.conflictTarget),
        });
      const writtenOutcomes = written.map(({ wasInserted, naturalKey: writtenKey }) => ({
        outcome: classifyWrittenRow({
          wasInserted,
          wasRemovedBeforeWrite: removedBeforeWrite.has(writtenKey),
        }),
      }));
      const skippedOutcomes = Array.from({ length: chunk.length - written.length }, () => ({
        outcome: 'unchanged' as const,
      }));
      outcomes.push(...writtenOutcomes, ...skippedOutcomes);
    }
    return countUpsertOutcomes(outcomes);
  });
}
