/**
 * Upsert for ingested root entities keyed by `(source, source_id)`: legislators, bills, votes.
 */
import { and, eq, getTableName, isNotNull, or, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgInsertValue, PgTable } from 'drizzle-orm/pg-core';
import type { DatabaseExecutor } from '../client.js';
import { isRemovableTable, notRemoved, type RemovableTable } from '../removable-table.js';
import type { SourceSystem } from '../schema/enums.js';
import { withTransaction } from '../with-transaction.js';
import { chunkArray, computeMaxRowsPerStatement } from './batching.js';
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
import { orderRowsByKey } from './order-rows-by-key.js';
import { findColumnEntry, listTableColumns } from './table-columns.js';
import { classifyWrittenRow, type UpsertOutcome } from './upsert-outcome.js';

/** A root table with the stable source key of design rule 1. */
export type SourceKeyedTable = PgTable & {
  readonly id: AnyPgColumn<{ data: string; notNull: true }>;
  readonly source: AnyPgColumn<{ data: SourceSystem; notNull: true }>;
  readonly sourceId: AnyPgColumn<{ data: string; notNull: true }>;
  readonly updatedAt: AnyPgColumn;
};

/** The natural-key fields every row passed to `upsertBySourceKey` must carry. */
export interface SourceKeyFields {
  readonly source: SourceSystem;
  readonly sourceId: string;
}

/** One row after `upsertBySourceKey`. */
export interface UpsertedRow {
  readonly id: string;
  readonly source: SourceSystem;
  readonly sourceId: string;
  /**
   * `inserted` (new row), `updated` (a managed column changed), `unchanged` (not written), or
   * `restored` (a removed row is live again, with the same id; removable tables only).
   */
  readonly outcome: UpsertOutcome;
}

/** Options of `upsertBySourceKey`. */
export interface UpsertBySourceKeyOptions<TTable extends SourceKeyedTable> {
  /**
   * The columns this call owns, as TypeScript keys. On conflict only these are overwritten from the
   * incoming row; every other column keeps its stored value (omitted = untouched). Every row must
   * carry a value for each (`null` clears the column). `source` and `sourceId` may be listed and are
   * ignored; an empty list makes the call insert-only. Required, so each call decides what its
   * source owns; `managedColumnsFromPayload` derives the list when the payload's shape is the
   * ownership. Row locks: managing a column of a unique constraint, such as `slug`, locks every
   * conflicting row FOR UPDATE; see `buildConflictUpdate`.
   */
  readonly managedColumns: ReadonlyArray<ManagedColumnKey<TTable>>;
  /** Rows per INSERT statement; defaults to what fits Postgres's bind-parameter limit. */
  readonly maxRowsPerStatement?: number;
}

/** The natural key of every source-keyed table, as TypeScript keys. */
const SOURCE_KEY_COLUMN_KEYS = ['source', 'sourceId'] as const;

/** Joins `source` and `source_id` in a rendered source key. */
const SOURCE_KEY_SEPARATOR = ':';

/**
 * Renders a source key as `source:source_id` (e.g. `congress_gov:B001`), the form used in error
 * messages and to match returned rows to input rows. Unambiguous because `source` is a closed
 * vocabulary whose values never contain `:`.
 */
export function formatSourceKey(source: SourceSystem, sourceId: string): string {
  return `${source}${SOURCE_KEY_SEPARATOR}${sourceId}`;
}

/**
 * `(source = $1 and source_id = any($2)) or ...`: true for a row whose source key is one of `keys`,
 * one array parameter per source. No keys match nothing.
 */
function matchesAnySourceKey(table: SourceKeyedTable, keys: ReadonlyArray<SourceKeyFields>): SQL {
  const sources = [...new Set(keys.map((key) => key.source))];
  return (
    or(
      ...sources.map((source) =>
        and(
          eq(table.source, source),
          columnMatchesAny(
            table.sourceId,
            keys.filter((key) => key.source === source).map((key) => key.sourceId),
          ),
        ),
      ),
    ) ?? sql`false`
  );
}

/**
 * The formatted source keys among `keys` whose rows exist but are removed: the rows the upsert is
 * about to restore. Read before the write, in the same transaction. See TODO(PG18) in
 * upsert-outcome.ts.
 */
async function selectRemovedSourceKeys(
  transaction: DatabaseExecutor,
  table: SourceKeyedTable & RemovableTable,
  keys: ReadonlyArray<SourceKeyFields>,
): Promise<ReadonlySet<string>> {
  // Reads removed rows on purpose (the loaders' job, design §4.6 item 3).
  const removed = await transaction
    .select({ source: table.source, sourceId: table.sourceId })
    .from(table as PgTable)
    .where(and(isNotNull(table.removedAt), matchesAnySourceKey(table, keys)));
  return new Set(removed.map((row) => formatSourceKey(row.source, row.sourceId)));
}

/**
 * Looks up the rows the conflict guard skipped. They conflicted, so they exist, and ON CONFLICT DO
 * UPDATE locked them for the rest of the transaction even though it wrote nothing. On a removable
 * table a removed row is always written, so a skipped row is live; filtering on that turns a broken
 * invariant into `UpsertRowMissingError` instead of a removed row reported `unchanged`.
 */
async function selectUnchangedRows(
  transaction: DatabaseExecutor,
  table: SourceKeyedTable,
  keys: ReadonlyArray<SourceKeyFields>,
): Promise<ReadonlyMap<string, UpsertedRow>> {
  const found = await transaction
    .select({ id: table.id, source: table.source, sourceId: table.sourceId })
    .from(table as PgTable)
    .where(
      and(
        matchesAnySourceKey(table, keys),
        isRemovableTable(table) ? notRemoved(table) : undefined,
      ),
    );
  return new Map(
    found.map((row) => [
      formatSourceKey(row.source, row.sourceId),
      { ...row, outcome: 'unchanged' as const },
    ]),
  );
}

/**
 * `insert ... on conflict (source, source_id) do update`, returning an id and an outcome per row.
 *
 * Contract:
 * - Idempotent: loading the same rows twice yields the same ids and row count; the second run
 *   reports every row `unchanged` and writes nothing.
 * - Omitted = untouched: on conflict only `options.managedColumns` are overwritten with the
 *   incoming values, so a corrected upstream record replaces what the call owns (including `raw`
 *   when managed) while columns other writers own (hydration, enrichment, runtime flags) keep
 *   their stored values. `source_updated_at` is an ordinary column: written only when managed.
 *   `id`, `source`, `source_id`, and `created_at` never change.
 * - Skip unchanged: a conflicting row is rewritten only when a managed column is distinct from
 *   the stored value; then `updated_at` is set to `now()` and the outcome is `updated`. Otherwise
 *   nothing is written (no `updated_at` bump) and the outcome is `unchanged`.
 * - A new row is inserted from everything the incoming row carries, managed or not.
 * - Upserting a key asserts that the row is present in its source (design rule 6). On a removable
 *   table (`votes`), a removed row the call touches is restored in place with the same id:
 *   `removed_at` is cleared and `updated_at` stamped, even when its managed columns are unchanged
 *   and even in insert-only mode, and the outcome is `restored`. Non-removable tables
 *   (`legislators`, `bills`) never report `restored` and run no extra statement.
 * - How `restored` is known: in the same transaction, before the write, one SELECT per call finds
 *   which incoming keys are removed; a row the upsert writes that the read saw as removed is
 *   `restored`. This is exact when no other transaction removes or restores the same keys at the
 *   same time, which holds when the caller serializes writers of those keys. Otherwise a row can be
 *   reported `updated` instead of `restored`, or the reverse, but the stored data is right either
 *   way. PostgreSQL 18 makes the read unnecessary: see TODO(PG18) in upsert-outcome.ts.
 * - Results are returned in input order, one per input row, although rows are written in key
 *   order (see Concurrency).
 * - Fails fast with `InvalidLoaderArgumentError` before any statement when `managedColumns` names
 *   an unknown or loader-owned column (`removedAt` included), a row has no value (`undefined`) for
 *   a managed column, or a row sets `removedAt` (the loader maintains it).
 * - Rows that repeat a `(source, source_id)` within one call throw `DuplicateKeyInBatchError`
 *   before any statement runs: dedupe in the mapper, do not let the last one silently win.
 * - Runs in a transaction (a savepoint when `executor` is already a transaction), chunked to
 *   stay under Postgres's bind-parameter limit; the whole batch commits or none of it does.
 * - Concurrency: rows are written sorted by `(source, source_id)`, whatever order the caller passed
 *   them in. Each conflicting row stays locked until the transaction ends, so two concurrent calls
 *   that share keys lock the shared rows in the same order, and the later call waits for the
 *   earlier one instead of deadlocking with it (SQLSTATE 40P01). That covers one call against
 *   another, not everything the enclosing transactions do: transactions that also write the same
 *   rows through other statements, in another order, can still deadlock, and under REPEATABLE READ
 *   or SERIALIZABLE a row a concurrent transaction changed fails the call with SQLSTATE 40001.
 *   Callers that run loaders concurrently for overlapping keys must be prepared to retry the whole
 *   enclosing transaction on 40P01 or 40001. Serializing the writers instead (for example with an
 *   advisory lock held for the whole run) avoids the situation; the loaders take no such lock
 *   themselves.
 *
 * How outcomes are known: RETURNING reports `xmax = 0` for inserted rows and a transaction id for
 * updated ones, and it returns nothing for rows the guard skipped. Their ids come from one
 * follow-up SELECT per chunk, in the same transaction. The trade-off is that extra round trip for
 * chunks with unchanged rows, in exchange for not rewriting them: re-runs, the common case,
 * create no dead row versions, no WAL, and no `updated_at` churn.
 */
export async function upsertBySourceKey<TTable extends SourceKeyedTable>(
  executor: DatabaseExecutor,
  table: TTable,
  rows: ReadonlyArray<PgInsertValue<TTable> & SourceKeyFields>,
  options: UpsertBySourceKeyOptions<TTable>,
): Promise<ReadonlyArray<UpsertedRow>> {
  const tableName = getTableName(table);
  const managed = resolveManagedColumns(table, options.managedColumns, SOURCE_KEY_COLUMN_KEYS);
  if (rows.length === 0) {
    return [];
  }
  const batchKeys = rows.map((row) => formatSourceKey(row.source, row.sourceId));
  assertNoDuplicateKeys(tableName, batchKeys);
  assertRowsCarryManagedColumns(tableName, rows, managed);
  assertRowsLeaveRemovedAtUnset(tableName, rows);

  const conflictUpdate = buildConflictUpdate(table, managed, [
    findColumnEntry(table, table.source),
    findColumnEntry(table, table.sourceId),
  ]);
  const maxRowsPerStatement =
    options.maxRowsPerStatement ?? computeMaxRowsPerStatement(listTableColumns(table).length);
  // Lock order must match across concurrent writers, so rows go in sorted by their conflict key,
  // not in the caller's order; results are put back in the caller's order below.
  const rowsInLockOrder = sortByConflictKey(rows, (row) => [row.source, row.sourceId]);

  return withTransaction(executor, async (transaction) => {
    // Before any write, which restores: the incoming keys whose rows are removed right now.
    const removedBeforeWrite: ReadonlySet<string> = isRemovableTable(table)
      ? await selectRemovedSourceKeys(transaction, table, rows)
      : new Set<string>();
    const upsertedByKey = new Map<string, UpsertedRow>();
    for (const chunk of chunkArray(rowsInLockOrder, maxRowsPerStatement)) {
      const written = await transaction
        .insert(table)
        .values([...chunk])
        .onConflictDoUpdate({
          target: [table.source, table.sourceId],
          set: conflictUpdate.set,
          setWhere: conflictUpdate.setWhere,
        })
        .returning({
          id: table.id,
          source: table.source,
          sourceId: table.sourceId,
          // xmax is 0 for a freshly inserted row and the updating transaction's id otherwise.
          wasInserted: sql<boolean>`(xmax = 0)`,
        });
      const writtenByKey = new Map(
        written.map(({ wasInserted, ...row }) => {
          const key = formatSourceKey(row.source, row.sourceId);
          const wasRemovedBeforeWrite = removedBeforeWrite.has(key);
          return [
            key,
            { ...row, outcome: classifyWrittenRow({ wasInserted, wasRemovedBeforeWrite }) },
          ];
        }),
      );
      const skipped = chunk.filter(
        (row) => !writtenByKey.has(formatSourceKey(row.source, row.sourceId)),
      );
      const unchangedByKey: ReadonlyMap<string, UpsertedRow> =
        skipped.length === 0
          ? new Map<string, UpsertedRow>()
          : await selectUnchangedRows(transaction, table, skipped);
      for (const [key, upserted] of [...unchangedByKey, ...writtenByKey]) {
        upsertedByKey.set(key, upserted);
      }
    }
    // Back in the caller's order. Inside the transaction, so an impossible missing row rolls the
    // whole batch back.
    return orderRowsByKey(tableName, batchKeys, upsertedByKey);
  });
}
