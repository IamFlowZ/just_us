/**
 * Soft removal for scoped sets (design rule 6): the one statement in the loaders that sets
 * `removed_at`. Nothing is deleted.
 */
import { and, eq, getTableName, type SQL, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  getTableConfig,
  type PgTable,
  type PgUpdateSetSource,
} from 'drizzle-orm/pg-core';
import type { DatabaseExecutor } from '../client.js';
import { InvalidLoaderArgumentError } from '../errors.js';
import {
  isRemovableTable,
  notRemoved,
  REMOVED_AT_COLUMN_KEY,
  type RemovableTable,
} from '../removable-table.js';
import { columnMatchesAny } from './column-matches-any.js';
import { UPDATED_AT_COLUMN_KEY } from './managed-columns.js';
import { findColumnEntry, listTableColumns } from './table-columns.js';

/** One equality condition that bounds the set, e.g. `{ column: votes.billId, value: billId }`. */
export interface RemovalScopeCondition {
  readonly column: AnyPgColumn;
  /** Compared with `=`. null is rejected: it never matches with `=`. */
  readonly value: string | number | boolean;
}

/** Arguments of `markRowsRemoved`. */
export interface MarkRowsRemovedInput<TTable extends RemovableTable> {
  readonly table: TTable;
  /**
   * The rows the set covers: every condition must hold. At least one condition must be on a
   * foreign-key column of `table`, a parent such as `votes.billId`, `votes.sessionId`,
   * `terms.legislatorId` or `subscriberDistricts.subscriberId`. A call then covers the children of
   * named parents and never a whole source. A scope of `votes.source` alone would mark every other
   * bill's votes.
   */
  readonly scope: readonly [RemovalScopeCondition, ...ReadonlyArray<RemovalScopeCondition>];
  /** Identifies a member of the set, e.g. `votes.sourceId`, `terms.id`, `subscriberDistricts.districtId`. */
  readonly keyColumn: AnyPgColumn<{ data: string; notNull: true }>;
  /**
   * Members that stay live, each a non-empty string. Every other live row in scope is marked
   * removed; an empty list marks them all. A null element is rejected: `not (key = any(array[…,
   * null]))` is unknown for every key not in the list, so it would silently mark nothing.
   */
  readonly keepKeys: ReadonlyArray<string>;
}

/** Result of `markRowsRemoved`. */
export interface MarkRowsRemovedResult {
  /** `keyColumn` values of the rows this call marked, so callers can count and log what vanished. */
  readonly removedKeys: ReadonlyArray<string>;
}

/**
 * Fails fast with `InvalidLoaderArgumentError` when `table` has no `removed_at`. The types already
 * require a removable table; this catches casts, before any statement runs.
 */
export function assertRemovableTable(table: PgTable): asserts table is RemovableTable {
  if (!isRemovableTable(table)) {
    throw new InvalidLoaderArgumentError(
      `"${getTableName(table)}" has no removed_at column, so its rows cannot be marked removed (design rule 6)`,
    );
  }
}

/**
 * SQL names of the columns on the child side of each of `table`'s foreign keys, in declaration
 * order. Compared by name: the scope columns are already known to belong to `table`.
 */
function listForeignKeyColumnNames(table: PgTable): ReadonlyArray<string> {
  const names = getTableConfig(table).foreignKeys.flatMap((foreignKey) =>
    foreignKey.reference().columns.map(({ name }) => name),
  );
  return [...new Set(names)];
}

/**
 * Throws `InvalidLoaderArgumentError` unless some scope condition is on a foreign-key column, e.g.
 * `markRowsRemoved on "votes" needs a scope condition on a foreign-key column (session_id,
 * bill_id): without one the scope can cover every parent's rows`.
 */
function assertScopeNamesParent(
  table: RemovableTable,
  scope: ReadonlyArray<RemovalScopeCondition>,
): void {
  const foreignKeyColumnNames = listForeignKeyColumnNames(table);
  if (scope.some(({ column }) => foreignKeyColumnNames.includes(column.name))) {
    return;
  }
  const candidates =
    foreignKeyColumnNames.length === 0 ? 'it has none' : foreignKeyColumnNames.join(', ');
  throw new InvalidLoaderArgumentError(
    `markRowsRemoved on "${getTableName(table)}" needs a scope condition on a foreign-key column (${candidates}): without one the scope can cover every parent's rows`,
  );
}

/** How a rejected `keepKeys` element reads in the error message. */
function describeRejectedKeepKey(key: unknown): string {
  if (key === null || key === undefined) {
    return String(key);
  }
  return key === '' ? 'an empty string' : `a ${typeof key} (${String(key)})`;
}

/**
 * Throws `InvalidLoaderArgumentError` for the first element that is not a non-empty string, e.g.
 * `keepKeys[3] for "votes" is null: every kept key must be a non-empty string`. The type already
 * says string; this catches casts and arrays assembled at run time.
 */
function assertKeepKeysAreKeys(tableName: string, keepKeys: ReadonlyArray<unknown>): void {
  const rejectedIndex = keepKeys.findIndex((key) => typeof key !== 'string' || key.length === 0);
  if (rejectedIndex !== -1) {
    throw new InvalidLoaderArgumentError(
      `keepKeys[${rejectedIndex}] for "${tableName}" is ${describeRejectedKeepKey(keepKeys[rejectedIndex])}: every kept key must be a non-empty string`,
    );
  }
}

/** The scope as SQL, validated: every column belongs to `table` and every value is present. */
function buildScopeConditions(
  table: RemovableTable,
  scope: ReadonlyArray<RemovalScopeCondition>,
): readonly [SQL, ...ReadonlyArray<SQL>] {
  const tableName = getTableName(table);
  const [first, ...rest] = scope.map(({ column, value }) => {
    findColumnEntry(table, column);
    // The type excludes null; a scope assembled at runtime could still carry it.
    const runtimeValue: unknown = value;
    if (runtimeValue === null || runtimeValue === undefined) {
      throw new InvalidLoaderArgumentError(
        `Scope condition on "${tableName}"."${column.name}" needs a value: null never matches with =`,
      );
    }
    return eq(column, value);
  });
  if (first === undefined) {
    throw new InvalidLoaderArgumentError(
      `markRowsRemoved on "${tableName}" needs at least one scope condition`,
    );
  }
  return [first, ...rest];
}

/**
 * Marks the live rows in `scope` whose key is not in `keepKeys` as removed:
 * `update <table> set removed_at = now()[, updated_at = now()]
 *  where <scope> and removed_at is null and not (<keyColumn> = any($keepKeys)) returning <keyColumn>`.
 *
 * Contract:
 * - The only statement that sets `removed_at`. Nothing is deleted.
 * - Marks only rows that are still null, so a row keeps the time it first vanished and a repeat
 *   call writes nothing.
 * - The mark is the enclosing transaction's `now()`, so every row removed in one transaction
 *   carries the same instant. `updated_at` gets the same stamp when the table has it.
 * - Never restores. Restoration is the upsert loaders' job: writing a key asserts the row is
 *   present in its source.
 * - Fails fast, before any statement, with `InvalidLoaderArgumentError` in these cases: the table
 *   has no `removed_at`, the scope is empty, a scope or key column belongs to another table, a
 *   scope value is null or undefined, no scope condition is on a foreign-key column, or a
 *   `keepKeys` element is not a non-empty string.
 * - Takes no lock of its own. The caller serializes writers of the scope: `replaceChildSet` holds
 *   its child-set lock; other callers hold a lock that covers the scope (Indiana's per-bill lock, a
 *   command's run-level lock). The marked rows are locked `FOR NO KEY UPDATE` (`removed_at` is in
 *   no unique index), which does not block foreign-key checks from rows being inserted under them,
 *   unlike a DELETE's `FOR UPDATE`.
 * - Opens no transaction: one statement is atomic. Run it inside the transaction that also writes
 *   the kept rows, so both commit or neither does.
 * - Do not call it on the four child tables that `replaceChildSet` manages (`bill_actions`,
 *   `bill_versions`, `sponsorships`, `vote_positions`). Their marks come only from
 *   `replaceChildSet`, which keeps its `restored` outcomes exact.
 *
 * @example
 * // M1-06: an Indiana bill's votes that vanished from the source.
 * const { removedKeys } = await markRowsRemoved(transaction, {
 *   table: votes,
 *   scope: [{ column: votes.source, value: 'openstates' }, { column: votes.billId, value: billId }],
 *   keyColumn: votes.sourceId,
 *   keepKeys: incomingSourceIds,
 * });
 */
export async function markRowsRemoved<TTable extends RemovableTable>(
  executor: DatabaseExecutor,
  input: MarkRowsRemovedInput<TTable>,
): Promise<MarkRowsRemovedResult> {
  const { table, keyColumn, keepKeys } = input;
  assertRemovableTable(table);
  const scopeConditions = buildScopeConditions(table, input.scope);
  assertScopeNamesParent(table, input.scope);
  findColumnEntry(table, keyColumn);
  assertKeepKeysAreKeys(getTableName(table), keepKeys);

  const hasUpdatedAt = listTableColumns(table).some(({ key }) => key === UPDATED_AT_COLUMN_KEY);
  const stamp = Object.fromEntries([
    [REMOVED_AT_COLUMN_KEY, sql`now()`],
    ...(hasUpdatedAt ? [[UPDATED_AT_COLUMN_KEY, sql`now()`]] : []),
  ]);
  const marked = await executor
    .update(table as PgTable)
    // The keys come from the table itself (checked above), so they are keys PgUpdateSetSource
    // allows; TypeScript cannot see that through the generic, hence the assertion.
    .set(stamp as PgUpdateSetSource<PgTable>)
    .where(
      and(
        ...scopeConditions,
        notRemoved(table),
        // The kept keys travel as one array parameter, so no set is too large for the
        // bind-parameter limit; with no keys, every live row in scope is stale.
        sql`not (${columnMatchesAny(keyColumn, keepKeys)})`,
      ),
    )
    .returning({ key: keyColumn });
  return { removedKeys: marked.map(({ key }) => key) };
}
