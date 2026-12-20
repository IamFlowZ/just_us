/**
 * Set replacement for child collections (sponsorships, bill actions, bill versions, vote
 * positions): the parent's live children become exactly the given rows. Children missing from the
 * set are marked removed, never deleted, and restored in place if they reappear (design rule 6).
 */
import { and, eq, getTableName, isNotNull, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgInsertValue, PgTable } from 'drizzle-orm/pg-core';
import type { DatabaseExecutor } from '../client.js';
import { ChildParentMismatchError, InvalidLoaderArgumentError } from '../errors.js';
import { notRemoved, type RemovableTable } from '../removable-table.js';
import { withTransaction } from '../with-transaction.js';
import { chunkArray, computeMaxRowsPerStatement } from './batching.js';
import { lockChildSet } from './child-set-lock.js';
import { columnMatchesAny } from './column-matches-any.js';
import { sortByConflictKey } from './conflict-key-order.js';
import { buildConflictUpdate } from './conflict-update.js';
import { assertNoDuplicateKeys } from './duplicate-keys.js';
import {
  assertRowsCarryManagedColumns,
  assertRowsLeaveRemovedAtUnset,
  type ManagedColumnKey,
  resolveManagedColumns,
} from './managed-columns.js';
import { assertRemovableTable, markRowsRemoved } from './mark-rows-removed.js';
import { orderRowsByKey } from './order-rows-by-key.js';
import { findColumnEntry, listTableColumns, readRowValue } from './table-columns.js';
import { classifyWrittenRow, type UpsertOutcome } from './upsert-outcome.js';

/**
 * Any removable table with a uuid `id`; the parent and key columns are named per call. Requiring
 * `removed_at` makes breaking design rule 6 a compile error: a table that cannot mark rows removed
 * cannot be set-replaced.
 */
export type ChildTable = RemovableTable & {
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
  /**
   * The complete new set of children. Every row must carry `parentId` in `parentColumn`, and none
   * may set `removedAt`: the loader maintains it.
   */
  readonly rows: ReadonlyArray<PgInsertValue<TTable>>;
  /**
   * The columns this call owns, as TypeScript keys. On conflict only these are overwritten from the
   * incoming row; every other column of a surviving child keeps its stored value (omitted =
   * untouched), e.g. `bill_versions.text_content` fetched by a later stage. Every row must carry a
   * value for each (`null` clears the column). The parent and key columns may be listed and are
   * ignored; an empty list leaves surviving children exactly as stored (a removed one is still
   * restored). Required, so each call decides what its source owns. Row locks: managing a column of
   * a unique constraint locks every conflicting row FOR UPDATE; see `buildConflictUpdate`.
   */
  readonly managedColumns: ReadonlyArray<ManagedColumnKey<TTable>>;
  /** Rows per INSERT statement; defaults to what fits Postgres's bind-parameter limit. */
  readonly maxRowsPerStatement?: number;
}

/** One incoming child after replacement. */
export interface ReplacedChildRow {
  readonly id: string;
  readonly childKey: string;
  /**
   * `inserted` (new child), `updated` (a managed column changed), `unchanged` (not written), or
   * `restored` (it had been removed; same id, live again).
   */
  readonly outcome: UpsertOutcome;
}

/** Result of `replaceChildSet`. */
export interface ChildSetReplacement {
  /** One entry per input row, in input order. Rows are written in child-key order. */
  readonly rows: ReadonlyArray<ReplacedChildRow>;
  /**
   * Live children of the parent missing from the new set, now marked removed. Children already
   * removed are not counted again.
   */
  readonly removedCount: number;
  /** How many `rows` are `restored`. */
  readonly restoredCount: number;
}

/**
 * The keys among `childKeys` whose rows exist under `parentId` but are removed: the rows the
 * write is about to restore. See TODO(PG18) in upsert-outcome.ts.
 */
async function selectRemovedChildKeys(
  transaction: DatabaseExecutor,
  input: Pick<ReplaceChildSetInput<ChildTable>, 'table' | 'parentColumn' | 'childKeyColumn'> & {
    readonly parentId: string;
    readonly childKeys: ReadonlyArray<string>;
  },
): Promise<ReadonlySet<string>> {
  const { table, parentColumn, childKeyColumn, parentId, childKeys } = input;
  // Reads removed rows on purpose (the loaders' job, design §4.6 item 3).
  const removed = await transaction
    .select({ childKey: childKeyColumn })
    .from(table as PgTable)
    .where(
      and(
        eq(parentColumn, parentId),
        isNotNull(table.removedAt),
        columnMatchesAny(childKeyColumn, childKeys),
      ),
    );
  return new Set(removed.map((row) => row.childKey));
}

/**
 * Makes the parent's live children exactly `rows`, inside a transaction.
 *
 * Contract:
 * - Keyed by the parent id: only rows whose `parentColumn` equals `parentId` are touched.
 * - The parent's live children become exactly `rows`. Children missing from the set are marked
 *   removed (`removed_at = now()`, the transaction's start) and kept, so withdrawals and
 *   corrections keep their history; nothing is deleted. Children in the set are inserted,
 *   updated, left unchanged, or restored in place with the same id (`removed_at = null`).
 * - An empty `rows` marks every live child of the parent removed.
 * - Removed rows keep the time they first vanished: only rows still live are marked, so a repeat
 *   of the same replacement writes nothing at all, removed rows included.
 * - Idempotent and id-stable: rows are matched on `(parentColumn, childKeyColumn)` and updated
 *   in place, so re-running the same load keeps every child's id and writes nothing.
 * - Omitted = untouched: on conflict only `managedColumns` take the incoming values. New children
 *   are inserted from everything the row carries.
 * - Skip unchanged: a live child is rewritten only when a managed column is distinct from the
 *   stored value; then `updated_at`, when the table has one, is set to `now()` and the outcome is
 *   `updated`. Otherwise nothing is written and the outcome is `unchanged` (its id comes from a
 *   follow-up SELECT in the same transaction; see `upsertBySourceKey` for the trade-off). A
 *   removed child that reappears is always written, even with unchanged managed columns and in
 *   insert-only mode: it is restored, `updated_at` is stamped, and the outcome is `restored`.
 * - Outcomes are exact: the rows about to be restored are read under the child-set lock, and only
 *   this function writes the marks of its child tables (`markRowsRemoved` must not be called on
 *   them).
 * - Fails fast before any statement on a table without `removed_at`, an unknown or loader-owned
 *   managed column (`removedAt` included), a row naming another parent
 *   (`ChildParentMismatchError`), a missing or empty key, a row with no value for a managed
 *   column, a row that sets `removedAt` (all `InvalidLoaderArgumentError`), or a repeated key
 *   (`DuplicateKeyInBatchError`).
 * - Pass the parent's transaction as `executor` so the parent upsert and its children commit
 *   together; with a plain database a transaction is opened for this call. A failure at any step
 *   rolls back the marks and the restorations with the writes.
 * - Concurrency: calls for the same table and parent run one after the other. Each first takes a
 *   transaction-scoped advisory lock on (table, parent), held until the enclosing transaction
 *   ends. Sorting rows cannot prevent this deadlock: the stale-row UPDATE locks rows the other
 *   call keeps while the upsert needs rows the other call marks, so two overlapping replacements
 *   lock in crossing orders however each statement is ordered (marking after the upsert only
 *   moves the crossing). Serializing also leaves exactly one call's set live, never a union of
 *   both. Locking the parent row would serialize too, but needs the parent table, which this call
 *   does not take. The new set is still written sorted by child key, restorations included, so
 *   other writers of the same children lock them in the same order (lock order must match across
 *   concurrent writers; see `upsertBySourceKey`). As there, callers that run loaders concurrently
 *   for overlapping keys must be prepared to retry the enclosing transaction on SQLSTATE 40P01 or
 *   40001, or serialize them (for example with an advisory lock held for the whole run).
 * - Isolation: these guarantees assume READ COMMITTED, Postgres's default. There each statement
 *   sees every row committed before it starts, including rows a concurrent replacement committed
 *   while this call waited for the child-set lock. Under REPEATABLE READ or SERIALIZABLE the
 *   transaction's snapshot can predate that wait. The stale-row UPDATE then cannot see the other
 *   call's new children, so they stay live beside this call's set (a union, not exactly one set),
 *   or a write fails with SQLSTATE 40001. Call it under READ COMMITTED.
 */
export async function replaceChildSet<TTable extends ChildTable>(
  executor: DatabaseExecutor,
  input: ReplaceChildSetInput<TTable>,
): Promise<ChildSetReplacement> {
  const { table, parentColumn, childKeyColumn, parentId, rows } = input;
  const tableName = getTableName(table);
  // The type already requires removed_at; this catches a table passed through a cast.
  assertRemovableTable(table);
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
  assertRowsLeaveRemovedAtUnset(tableName, rows);

  const conflictUpdate = buildConflictUpdate(table, managed, [parentEntry, childKeyEntry]);
  const maxRowsPerStatement =
    input.maxRowsPerStatement ?? computeMaxRowsPerStatement(listTableColumns(table).length);
  // Lock order must match across concurrent writers, so rows go in sorted by child key. Every row
  // has the same parent, so that is the order of the full conflict key (parent, child key).
  const rowsInLockOrder = sortByConflictKey(keyedRows, ({ key }) => [key]);

  return withTransaction(executor, async (transaction) => {
    // Before touching any child, so a concurrent replacement of this parent's children waits for
    // this transaction to end instead of crossing its row locks (see Concurrency above).
    await lockChildSet(transaction, tableName, parentId);
    // Live children missing from the new set; with no keys, every live child is stale.
    const { removedKeys } = await markRowsRemoved(transaction, {
      table,
      scope: [{ column: parentColumn, value: parentId }],
      keyColumn: childKeyColumn,
      keepKeys: childKeys,
    });
    // Which incoming children the write will restore. Exact: read under the child-set lock, and
    // only this function marks this table's rows. Disjoint from the rows just marked.
    const removedBeforeWrite: ReadonlySet<string> =
      childKeys.length === 0
        ? new Set<string>()
        : await selectRemovedChildKeys(transaction, {
            table,
            parentColumn,
            childKeyColumn,
            parentId,
            childKeys,
          });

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
          {
            ...row,
            outcome: classifyWrittenRow({
              wasInserted,
              wasRemovedBeforeWrite: removedBeforeWrite.has(row.childKey),
            }),
          },
        ]),
      );
      const skippedKeys = chunkKeys.filter((key) => !writtenByKey.has(key));
      // A removed row is always written, so a skipped row is live; the filter turns a broken
      // invariant into UpsertRowMissingError instead of a removed row reported `unchanged`.
      const unchanged =
        skippedKeys.length === 0
          ? []
          : await transaction
              .select({ id: table.id, childKey: childKeyColumn })
              .from(table as PgTable)
              .where(
                and(
                  eq(parentColumn, parentId),
                  columnMatchesAny(childKeyColumn, skippedKeys),
                  notRemoved(table),
                ),
              );
      const unchangedByKey = new Map(
        unchanged.map((row) => [row.childKey, { ...row, outcome: 'unchanged' as const }]),
      );
      for (const [key, replaced] of [...unchangedByKey, ...writtenByKey]) {
        replacedByKey.set(key, replaced);
      }
    }
    // Back in the caller's order. Inside the transaction, so an impossible missing row rolls the
    // whole replacement back, marks and restorations included.
    const replacedRows = orderRowsByKey(tableName, childKeys, replacedByKey);
    return {
      rows: replacedRows,
      removedCount: removedKeys.length,
      restoredCount: replacedRows.filter((row) => row.outcome === 'restored').length,
    };
  });
}
