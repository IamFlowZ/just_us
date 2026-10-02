/**
 * TABLES: every table of the schema with its total, removed, hidden-under-a-removed-parent and live
 * counts, and a digest of its primary keys and live flags. Equal digests across two snapshots prove
 * a re-run changed no row's identity or liveness (M1-08 §4.6.4). Reads removed rows on purpose
 * (M1-10 §4.6 rule 3): counting them is the point.
 */
import { type DatabaseExecutor, isRemovableTable, schema } from '@just-us/db';
import { getTableName, is, type SQL, sql } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { QaTableCount } from '../qa-report.js';
import { countSchema, selectRows } from './sql-rows.js';

/** A foreign key from a table to a removable table: rows under a removed parent are hidden. */
export interface RemovableParentLink {
  /** The child's column, SQL name. */
  readonly column: string;
  /** The removable parent table, SQL name. */
  readonly parentTable: string;
  /** The parent's referenced column, SQL name. */
  readonly parentColumn: string;
}

/** How one table is counted. */
export interface TableCountPlan {
  readonly table: string;
  /** Primary-key columns, SQL names, in key order. */
  readonly primaryKey: readonly string[];
  readonly removable: boolean;
  readonly removableParents: readonly RemovableParentLink[];
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/** Every table of the schema module, by SQL name (derived, like `listRemovableTables`). */
function schemaTables(): readonly PgTable[] {
  const exported: readonly unknown[] = Object.values(schema);
  return exported
    .filter((value): value is PgTable => is(value, PgTable))
    .toSorted((left, right) => compareCodeUnits(getTableName(left), getTableName(right)));
}

/** How each table is counted, derived from the Drizzle schema (sorted by table name). */
export function planTableCounts(): readonly TableCountPlan[] {
  return schemaTables().map((table) => {
    const config = getTableConfig(table);
    const singleColumn = config.columns
      .filter((column) => column.primary)
      .map((column) => column.name);
    const composite = config.primaryKeys[0]?.columns.map((column) => column.name) ?? [];
    const removableParents = config.foreignKeys.flatMap((foreignKey) => {
      const reference = foreignKey.reference();
      const [column] = reference.columns;
      const [parentColumn] = reference.foreignColumns;
      return isRemovableTable(reference.foreignTable) &&
        column !== undefined &&
        parentColumn !== undefined
        ? [
            {
              column: column.name,
              parentTable: getTableName(reference.foreignTable),
              parentColumn: parentColumn.name,
            },
          ]
        : [];
    });
    return {
      table: config.name,
      primaryKey: singleColumn.length > 0 ? singleColumn : composite,
      removable: isRemovableTable(table),
      removableParents: removableParents.toSorted((left, right) =>
        compareCodeUnits(left.column, right.column),
      ),
    };
  });
}

const countRowSchema = z.object({
  total: countSchema,
  removed: countSchema,
  hidden: countSchema,
  digest: z.string(),
});

function countQuery(plan: TableCountPlan): SQL {
  const row = sql.identifier('t');
  const columnOf = (name: string): SQL => sql`${row}.${sql.identifier(name)}`;
  if (plan.primaryKey.length === 0) {
    throw new Error(`QA table counts: ${plan.table} has no primary key`);
  }
  const keyText = sql.join(
    plan.primaryKey.map((column) => sql`${columnOf(column)}::text`),
    sql` || '|' || `,
  );
  const selfRemoved = plan.removable ? sql`${columnOf('removed_at')} is not null` : sql`false`;
  const parentAliases = plan.removableParents.map((_, index) => sql.identifier(`p${index}`));
  const parentRemoved =
    plan.removableParents.length === 0
      ? sql`false`
      : sql.join(
          parentAliases.map((alias) => sql`${alias}.removed_at is not null`),
          sql` or `,
        );
  const joins = plan.removableParents.map(
    (parent, index) =>
      sql` left join ${sql.identifier(parent.parentTable)} ${parentAliases[index]} on ${parentAliases[index]}.${sql.identifier(parent.parentColumn)} = ${columnOf(parent.column)}`,
  );
  const live = sql`(not (${selfRemoved}) and not (${parentRemoved}))`;
  return sql`
    select count(*)::int as total,
           (count(*) filter (where ${selfRemoved}))::int as removed,
           (count(*) filter (where not (${selfRemoved}) and (${parentRemoved})))::int as hidden,
           coalesce(md5(string_agg(${keyText} || ':' || ${live}::text, ',' order by ${keyText})), md5('')) as digest
      from ${sql.identifier(plan.table)} ${row}${sql.join(joins, sql``)}`;
}

/** Counts and digests every table (reads removed rows on purpose). */
export async function readTableCounts(
  executor: DatabaseExecutor,
): Promise<readonly QaTableCount[]> {
  const counts: QaTableCount[] = [];
  for (const plan of planTableCounts()) {
    const [row] = await selectRows(executor, countQuery(plan), countRowSchema);
    if (row === undefined) {
      throw new Error(`QA table counts: no row for ${plan.table}`);
    }
    counts.push({
      table: plan.table,
      total: row.total,
      removed: plan.removable ? row.removed : null,
      hiddenUnderRemovedParent: plan.removableParents.length > 0 ? row.hidden : null,
      live: row.total - row.removed - row.hidden,
      digest: row.digest,
    });
  }
  return counts;
}
