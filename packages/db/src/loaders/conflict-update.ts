import { isNotNull, type SQL, sql } from 'drizzle-orm';
import type { PgTable, PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { isRemovableTable, REMOVED_AT_COLUMN_KEY } from '../removable-table.js';
import { UPDATED_AT_COLUMN_KEY } from './managed-columns.js';
import { listTableColumns, type TableColumnEntry } from './table-columns.js';
import { listUniqueKeyColumnNames } from './unique-key-columns.js';

/** The `set` and `setWhere` of `insert ... on conflict (...) do update`. */
export interface ConflictUpdate<TTable extends PgTable> {
  /**
   * Managed columns from `excluded`, `removed_at = null` when the table is removable, and
   * `updated_at = now()` when the table has one. For an insert-only call on a non-removable table,
   * only the never-executed placeholder (`selectInsertOnlyPlaceholder`).
   */
  readonly set: PgUpdateSetSource<TTable>;
  /** True only when a managed column differs from the stored row, or the stored row is removed. */
  readonly setWhere: SQL;
}

function excludedValue(column: TableColumnEntry['column']): SQL {
  return sql`excluded.${sql.identifier(column.name)}`;
}

/**
 * The column an insert-only conflict update on a non-removable table assigns only because SQL needs
 * one assignment. Its WHERE is `false`, so the assignment never runs, and the column's only effect
 * is the row-lock strength. So it is a non-key column:
 * 1. `updated_at`, when the table has it (every source-keyed table does; pinned by
 *    unique-key-columns.test.ts);
 * 2. else the first column, in declaration order, outside every primary key, unique constraint and
 *    unique index;
 * 3. else the first conflict-target column. That happens only on a table whose every column is a
 *    key column (`legislator_identifiers` today). It takes FOR UPDATE, which blocks nothing because
 *    no foreign key references such a table (pinned by unique-key-columns.test.ts).
 */
export function selectInsertOnlyPlaceholder(
  table: PgTable,
  conflictTarget: readonly [TableColumnEntry, ...ReadonlyArray<TableColumnEntry>],
): TableColumnEntry {
  const keyColumnNames = listUniqueKeyColumnNames(table);
  const nonKeyColumns = listTableColumns(table).filter(
    ({ column }) => !keyColumnNames.has(column.name),
  );
  const [firstConflictTargetColumn] = conflictTarget;
  return (
    nonKeyColumns.find(({ key }) => key === UPDATED_AT_COLUMN_KEY) ??
    nonKeyColumns[0] ??
    firstConflictTargetColumn
  );
}

/**
 * Builds the conflict update for a call's managed columns (see `resolveManagedColumns`).
 *
 * - `set` assigns each managed column from Postgres's `excluded` pseudo-row (the value the insert
 *   tried to write) and stamps `updated_at`. Unmanaged columns are not assigned, so they keep their
 *   stored values.
 * - `setWhere` compares the managed columns with `is distinct from` (null-safe), so a row whose
 *   managed columns already match is not written at all: no new row version, no `updated_at`
 *   bump, and no RETURNING row.
 * - Removable tables (design rule 6): writing a key asserts that the row is present in its source,
 *   so `set` also clears `removed_at`, and `setWhere` is also true while the stored row is removed.
 *   A removed row that reappears is therefore always written, and restored, even when its managed
 *   columns are unchanged: the skip for unchanged rows never skips a removed row. The restore
 *   happens inside the same sorted statement, so rows are still locked in conflict-key order.
 * - With no managed columns the call is insert-only. On a removable table `set` clears
 *   `removed_at` (and stamps `updated_at`), and `setWhere` is `removed_at is not null`: a removed
 *   row is restored, every other column keeps its stored value, and a live row is not written. On
 *   any other table `setWhere` is `false`, and `set` assigns one non-key column to itself
 *   (`selectInsertOnlyPlaceholder`, normally `updated_at`) only because SQL needs an assignment.
 * - Row locks: Postgres locks every conflicting row when the DO UPDATE action is taken, whatever
 *   the WHERE says, so a follow-up lookup in the same transaction always finds the row. The lock is
 *   FOR NO KEY UPDATE when `set` assigns no key column (a column of a primary key, unique
 *   constraint or unique index), and FOR UPDATE otherwise. FOR UPDATE blocks other transactions'
 *   inserts of rows referencing the locked row (their foreign-key check takes FOR KEY SHARE) until
 *   this transaction ends. Insert-only calls and calls managing only non-key columns take FOR NO
 *   KEY UPDATE. Managing a key column takes FOR UPDATE on every conflicting row, changed or not.
 *   Examples are `slug` (the member loaders leave it out and set it on insert only; Indiana's bill
 *   loader manages it under its per-bill lock) and the seat columns of `districts`, which the
 *   district seed manages.
 */
export function buildConflictUpdate<TTable extends PgTable>(
  table: TTable,
  managed: ReadonlyArray<TableColumnEntry>,
  conflictTarget: readonly [TableColumnEntry, ...ReadonlyArray<TableColumnEntry>],
): ConflictUpdate<TTable> {
  const removable = isRemovableTable(table);
  if (managed.length === 0 && !removable) {
    const placeholder = selectInsertOnlyPlaceholder(table, conflictTarget);
    // A self-assignment, e.g. "bills"."updated_at": it would write the stored value even if a
    // future change made the WHERE true. Typed through the generic like the branch below; the key
    // comes from the table itself.
    const set = { [placeholder.key]: sql`${placeholder.column}` };
    return { set: set as PgUpdateSetSource<TTable>, setWhere: sql`false` };
  }
  const fromExcluded: ReadonlyArray<readonly [string, SQL]> = managed.map(({ key, column }) => [
    key,
    excludedValue(column),
  ]);
  const restore: ReadonlyArray<readonly [string, SQL]> = removable
    ? [[REMOVED_AT_COLUMN_KEY, sql`null`]]
    : [];
  const hasUpdatedAt = listTableColumns(table).some(({ key }) => key === UPDATED_AT_COLUMN_KEY);
  const stamp: ReadonlyArray<readonly [string, SQL]> = hasUpdatedAt
    ? [[UPDATED_AT_COLUMN_KEY, sql`now()`]]
    : [];
  const writeConditions: ReadonlyArray<SQL> = [
    ...(managed.length > 0 ? [buildManagedColumnsDiffer(managed)] : []),
    ...(removable ? [isNotNull(table.removedAt)] : []),
  ];
  return {
    // The keys come from the table itself, so they are exactly the keys PgUpdateSetSource allows;
    // TypeScript cannot see that through the generic, hence the assertion.
    set: Object.fromEntries([...fromExcluded, ...restore, ...stamp]) as PgUpdateSetSource<TTable>,
    setWhere: sql.join([...writeConditions], sql` or `),
  };
}

/** `(stored managed columns) is distinct from (incoming managed columns)`. */
function buildManagedColumnsDiffer(managed: ReadonlyArray<TableColumnEntry>): SQL {
  const storedValues = sql.join(
    managed.map(({ column }) => sql`${column}`),
    sql`, `,
  );
  const incomingValues = sql.join(
    managed.map(({ column }) => excludedValue(column)),
    sql`, `,
  );
  return sql`(${storedValues}) is distinct from (${incomingValues})`;
}
