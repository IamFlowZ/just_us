/**
 * Which columns of a table are key columns for row locking: assigning one in ON CONFLICT DO UPDATE
 * locks the conflicting row FOR UPDATE instead of FOR NO KEY UPDATE (see `buildConflictUpdate`).
 */
import { is } from 'drizzle-orm';
import { getTableConfig, IndexedColumn, type PgTable } from 'drizzle-orm/pg-core';

/**
 * SQL names of the columns of `table` that belong to its primary key, a unique constraint, or a
 * unique index: the columns whose assignment in ON CONFLICT DO UPDATE locks the conflicting row FOR
 * UPDATE. Conservative on purpose: partial unique indexes count, although Postgres leaves them out
 * of the lock-strength decision. Expression parts of an index name no column and are skipped.
 * Sources: column-level `.primaryKey()`/`.unique()`, `primaryKey({ columns })`, `unique().on()`,
 * `uniqueIndex().on()`.
 */
export function listUniqueKeyColumnNames(table: PgTable): ReadonlySet<string> {
  const config = getTableConfig(table);
  const uniqueIndexColumnNames = config.indexes
    .filter((index) => index.config.unique)
    .flatMap((index) => index.config.columns)
    .flatMap((column) =>
      is(column, IndexedColumn) && column.name !== undefined ? [column.name] : [],
    );
  return new Set([
    ...config.columns.filter((column) => column.primary || column.isUnique).map(({ name }) => name),
    ...config.primaryKeys.flatMap((key) => key.columns.map(({ name }) => name)),
    ...config.uniqueConstraints.flatMap((constraint) => constraint.columns.map(({ name }) => name)),
    ...uniqueIndexColumnNames,
  ]);
}
