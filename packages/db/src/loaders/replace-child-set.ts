/**
 * Set replacement for child collections (sponsorships, bill actions, bill versions, vote
 * positions): the parent's children become exactly the given rows.
 */
import { and, eq, getTableName, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgInsertValue, PgTable } from 'drizzle-orm/pg-core';
import type { DatabaseExecutor } from '../client.js';
import { ChildParentMismatchError, InvalidLoaderArgumentError } from '../errors.js';
import { chunkArray, computeMaxRowsPerStatement } from './batching.js';
import { lockChildSet } from './child-set-lock.js';
import { columnMatchesAny } from './column-matches-any.js';
import { sortByConflictKey } from './conflict-key-order.js';
import { buildConflictUpdate } from './conflict-update.js';
import { assertNoDuplicateKeys } from './duplicate-keys.js';
import {
  assertRowsCarryManagedColumns,
  type ManagedColumnKey,
  resolveManagedColumns,
} from './managed-columns.js';
import { orderRowsByKey } from './order-rows-by-key.js';
import { findColumnEntry, listTableColumns, readRowValue } from './table-columns.js';
import type { UpsertOutcome } from './upsert-outcome.js';

/** Any table with a uuid `id`; the parent and key columns are named per call. */
export type ChildTable = PgTable & {
  readonly id: AnyPgColumn<{ data: string; notNull: true }>;
};

/** Arguments of `replaceChildSet`. */
export interface ReplaceChildSetInput<TTable extends ChildTable> {
  readonly table: TTable;
  /** The column holding the parent's id, e.g. `sponsorships.billId`. */
  readonly parentColumn: AnyPgColumn<{ data: string; notNull: true }>;
  /**
   * The natural key that is unique within a parent, e.g. `sponsorships.sourceKey` or
   * `votePositions.voterKey`. `(parentColumn, childKeyColumn)` must be a unique constraint.
   */
  readonly childKeyColumn: AnyPgColumn<{ data: string; notNull: true }>;
  readonly parentId: string;
  /** The complete new set of children. Every row must carry `parentId` in `parentColumn`. */
  readonly rows: ReadonlyArray<PgInsertValue<TTable>>;
  /**
   * The columns this call owns, as TypeScript keys. On conflict only these are overwritten from the
   * incoming row; every other column of a surviving child keeps its stored value (omitted =
   * untouched), e.g. `bill_versions.text_content` fetched by a later stage. Every row must carry a
   * value for each (`null` clears the column). The parent and key columns may be listed and are
   * ignored; an empty list leaves surviving children exactly as stored. Required, so each call
   * decides what its source owns.
   */
  readonly managedColumns: ReadonlyArray<ManagedColumnKey<TTable>>;
  /** Rows per INSERT statement; defaults to what fits Postgres's bind-parameter limit. */
  readonly maxRowsPerStatement?: number;
}

/** One child row after replacement. */
export interface ReplacedChildRow {
  readonly id: string;
  readonly childKey: string;
  /** `inserted` (new child), `updated` (a managed column changed), or `unchanged` (not written). */
  readonly outcome: UpsertOutcome;
}

/** Result of `replaceChildSet`. */
export interface ChildSetReplacement {
  /** One entry per input row, in input order (rows are written in child-key order). */
  readonly rows: ReadonlyArray<ReplacedChildRow>;
  /** Children of the parent that were not in the new set and were deleted. */
  readonly deletedCount: number;
}

/**
 * Makes the parent's children exactly `rows`, inside a transaction.
 *
 * Contract:
 * - Keyed by the parent id: only rows whose `parentColumn` equals `parentId` are touched.
 * - Idempotent and id-stable: rows are matched on `(parentColumn, childKeyColumn)` and updated
 *   in place, so re-running the same load keeps every child's id and writes nothing; children
 *   absent from the new set are deleted (withdrawn cosponsors, corrected actions), so no
 *   tombstones are needed.
 * - Omitted = untouched: on conflict only `managedColumns` take the incoming values. New children
 *   are inserted from everything the row carries.
 * - Skip unchanged: a surviving child is rewritten only when a managed column is distinct from
 *   the stored value; then `updated_at`, when the table has one, is set to `now()` and the outcome
 *   is `updated`. Otherwise nothing is written and the outcome is `unchanged` (its id comes from a
 *   follow-up SELECT in the same transaction; see `upsertBySourceKey` for the trade-off).
 * - An empty `rows` deletes every child of the parent.
 * - Fails fast before any statement on an unknown or loader-owned managed column, a row naming
 *   another parent (`ChildParentMismatchError`), a missing or empty key, a row with no value for a
 *   managed column (both `InvalidLoaderArgumentError`), or a repeated key
 *   (`DuplicateKeyInBatchError`).
 * - Pass the parent's transaction as `executor` so the parent upsert and its children commit
 *   together; with a plain database a transaction is opened for this call.
 * - Concurrency: calls for the same table and parent run one after the other. Each first takes a
 *   transaction-scoped advisory lock on (table, parent), held until the enclosing transaction
 *   ends. Sorting rows cannot prevent this deadlock: the stale-row DELETE locks rows the other call
 *   keeps while the upsert needs rows the other call deletes, so two overlapping replacements lock
 *   in crossing orders however each statement is ordered (deleting after the upsert only moves the
 *   crossing). Serializing also leaves exactly one call's set, never a union of both. Locking the
 *   parent row would serialize too, but needs the parent table, which this call does not take.
 *   The new set is still written sorted by child key, so other writers of the same children lock
 *   them in the same order (lock order must match across concurrent writers; see
 *   `upsertBySourceKey`). As there, callers that run loaders concurrently for overlapping keys must
 *   be prepared to retry the enclosing transaction on SQLSTATE 40P01 or 40001; ingest commands
 *   avoid that with their per-scope advisory lock (M1-04).
 */
export async function replaceChildSet<TTable extends ChildTable>(
  executor: DatabaseExecutor,
  input: ReplaceChildSetInput<TTable>,
): Promise<ChildSetReplacement> {
  const { table, parentColumn, childKeyColumn, parentId, rows } = input;
  const tableName = getTableName(table);
  const parentEntry = findColumnEntry(table, parentColumn);
  const childKeyEntry = findColumnEntry(table, childKeyColumn);
  const managed = resolveManagedColumns(table, input.managedColumns, [
    parentEntry.key,
    childKeyEntry.key,
  ]);

  const keyedRows = rows.map((row) => {
    const rowParentId = readRowValue(row, parentEntry.key);
    if (rowParentId !== parentId) {
      throw new ChildParentMismatchError(tableName, parentId, rowParentId);
    }
    const key = readRowValue(row, childKeyEntry.key);
    if (typeof key !== 'string' || key.length === 0) {
      throw new InvalidLoaderArgumentError(
        `Every row for "${tableName}" needs a non-empty string in "${childKeyEntry.key}", got ${JSON.stringify(key)}`,
      );
    }
    return { row, key };
  });
  const childKeys = keyedRows.map(({ key }) => key);
  assertNoDuplicateKeys(tableName, childKeys);
  assertRowsCarryManagedColumns(tableName, rows, managed);

  const conflictUpdate = buildConflictUpdate(table, managed, [parentEntry, childKeyEntry]);
  const maxRowsPerStatement =
    input.maxRowsPerStatement ?? computeMaxRowsPerStatement(listTableColumns(table).length);
  // Lock order must match across concurrent writers, so rows go in sorted by child key. Every row
  // has the same parent, so that is the order of the full conflict key (parent, child key).
  const rowsInLockOrder = sortByConflictKey(keyedRows, ({ key }) => [key]);

  return executor.transaction(async (transaction) => {
    // Before touching any child, so a concurrent replacement of this parent's children waits for
    // this transaction to end instead of crossing its row locks (see Concurrency above).
    await lockChildSet(transaction, tableName, parentId);
    // The new set's keys travel as one array parameter, so a set of any size stays within
    // Postgres's bind-parameter limit; with no keys, every child of the parent is stale.
    const staleRows = and(
      eq(parentColumn, parentId),
      sql`not (${columnMatchesAny(childKeyColumn, childKeys)})`,
    );
    const deleted = await transaction.delete(table).where(staleRows).returning({ id: table.id });

    const replacedByKey = new Map<string, ReplacedChildRow>();
    for (const chunk of chunkArray(rowsInLockOrder, maxRowsPerStatement)) {
      const chunkKeys = chunk.map(({ key }) => key);
      const written = await transaction
        .insert(table)
        .values(chunk.map(({ row }) => row))
        .onConflictDoUpdate({
          target: [parentColumn, childKeyColumn],
          set: conflictUpdate.set,
          setWhere: conflictUpdate.setWhere,
        })
        .returning({
          id: table.id,
          childKey: childKeyColumn,
          wasInserted: sql<boolean>`(xmax = 0)`,
        });
      const writtenByKey = new Map(
        written.map(({ wasInserted, ...row }) => [
          row.childKey,
          { ...row, outcome: wasInserted ? ('inserted' as const) : ('updated' as const) },
        ]),
      );
      const skippedKeys = chunkKeys.filter((key) => !writtenByKey.has(key));
      const unchanged =
        skippedKeys.length === 0
          ? []
          : await transaction
              .select({ id: table.id, childKey: childKeyColumn })
              .from(table as PgTable)
              .where(
                and(eq(parentColumn, parentId), columnMatchesAny(childKeyColumn, skippedKeys)),
              );
      const unchangedByKey = new Map(
        unchanged.map((row) => [row.childKey, { ...row, outcome: 'unchanged' as const }]),
      );
      for (const [key, replaced] of [...unchangedByKey, ...writtenByKey]) {
        replacedByKey.set(key, replaced);
      }
    }
    // Back in the caller's order. Inside the transaction, so an impossible missing row rolls the
    // whole replacement back.
    return {
      rows: orderRowsByKey(tableName, childKeys, replacedByKey),
      deletedCount: deleted.length,
    };
  });
}
