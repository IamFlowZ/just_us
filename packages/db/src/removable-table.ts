/**
 * Soft deletes (design rule 6): which tables mark rows removed instead of deleting them, and the
 * predicate every reader of those tables applies.
 */
import { getTableColumns, getTableName, is, isNull, type SQL } from 'drizzle-orm';
import { type AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import * as schema from './schema/index.js';

/** TypeScript key of the soft-delete column. Its SQL name is `removed_at`. */
export const REMOVED_AT_COLUMN_KEY = 'removedAt';

/**
 * A table with `removed_at timestamptz` (null = live). Only the `@just-us/db` loaders write that
 * column: `markRowsRemoved` sets it, and the upsert loaders clear it when a row reappears.
 */
export type RemovableTable = PgTable & {
  readonly removedAt: AnyPgColumn<{ data: Date; notNull: false }>;
};

/**
 * Whether `table` has `removed_at`. For runtime guards and schema walks; the types already say it
 * statically. Works on `alias()`ed tables too.
 */
export function isRemovableTable(table: PgTable): table is RemovableTable {
  return Object.hasOwn(getTableColumns(table), REMOVED_AT_COLUMN_KEY);
}

/**
 * `<table>.removed_at is null`. Every query over a removable table applies this to that table and
 * to every removable table on its join path, so a row under a removed parent is hidden too (a
 * position on a removed vote, a summary of a removed version). The foreign keys whose parent is
 * removable are pinned in `REMOVABLE_PARENT_EDGES` (removable-table.test.ts): a new one fails that
 * test until every reader joining through it filters the parent. Existence checks follow the same
 * rule. Only the loaders, the QA report and tests read removed rows, and each place that does
 * says so in a comment. Works on `alias()`ed tables too.
 *
 * @example
 * db.select({ votedOn: votes.votedOn, option: votePositions.option })
 *   .from(votePositions)
 *   .innerJoin(votes, and(eq(votes.id, votePositions.voteId), notRemoved(votes)))
 *   .where(and(eq(votePositions.legislatorId, legislatorId), notRemoved(votePositions)));
 */
export function notRemoved(table: RemovableTable): SQL {
  return isNull(table.removedAt);
}

/** Orders two strings by UTF-16 code unit: independent of locale, unlike `localeCompare`. */
function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/**
 * The schema's removable tables, sorted by SQL table name. `just qa` reports live and removed
 * counts for each. The list is derived from the schema, so a new removable table cannot be left
 * off a hand-kept list. The sort is explicit because the key order of `import * as` differs
 * between runtimes (native ESM sorts it; Vitest's module runner keeps declaration order).
 */
export function listRemovableTables(): ReadonlyArray<RemovableTable> {
  const exported: ReadonlyArray<unknown> = Object.values(schema);
  return exported
    .filter((value): value is PgTable => is(value, PgTable))
    .filter(isRemovableTable)
    .toSorted((left, right) => compareCodeUnits(getTableName(left), getTableName(right)));
}
