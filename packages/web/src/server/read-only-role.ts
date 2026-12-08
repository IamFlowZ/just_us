/**
 * The build's guard: the database role it reads through must be unable to write anything and
 * unable to read subscriber data. Checked once per process, before any page queries.
 */
import { type DatabaseExecutor, listTablesWithAccess, TABLE_ACCESS_LEVEL } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { WebDatabaseRoleNotReadOnlyError } from './errors.js';

export interface RolePrivilegeReport {
  readonly roleName: string;
  readonly isSuperuser: boolean;
  /** Tables in schema public on which the current role has INSERT, UPDATE, DELETE or TRUNCATE. */
  readonly writableTables: readonly string[];
  /** Private tables (TABLE_ACCESS) the current role can SELECT. */
  readonly readablePrivateTables: readonly string[];
}

/** Pure: one sentence per problem; an empty list means the role is acceptable. */
export function findReadOnlyViolations(report: RolePrivilegeReport): readonly string[] {
  return [
    ...(report.isSuperuser ? [`${report.roleName} is a superuser`] : []),
    ...report.writableTables.map((table) => `can write ${table}`),
    ...report.readablePrivateTables.map((table) => `can read the private table ${table}`),
  ];
}

const privilegeRowSchema = z.object({
  role_name: z.string().min(1),
  is_superuser: z.boolean(),
  writable_tables: z.array(z.string()),
  readable_private_tables: z.array(z.string()),
});

/** Relation kinds that hold or expose rows: tables, partitioned tables, views, matviews, foreign tables. */
const ROW_RELATION_KINDS = ['r', 'p', 'v', 'm', 'f'] as const;

/** Reads the current role's privileges over schema public in one query. */
export async function readRolePrivilegeReport(
  executor: DatabaseExecutor,
): Promise<RolePrivilegeReport> {
  const privateTables = listTablesWithAccess(TABLE_ACCESS_LEVEL.private);
  // sql.param binds each list as one array parameter; a bare JS array would expand to a tuple.
  const result = await executor.execute(sql`
    select
      current_user::text as role_name,
      (select rolsuper from pg_roles where rolname = current_user) as is_superuser,
      coalesce(
        array_agg(c.relname::text order by c.relname)
          filter (where has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')),
        '{}'
      ) as writable_tables,
      coalesce(
        array_agg(c.relname::text order by c.relname)
          filter (where c.relname = any(${sql.param(privateTables)}::text[])
                  and has_table_privilege(c.oid, 'SELECT')),
        '{}'
      ) as readable_private_tables
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = any(${sql.param(ROW_RELATION_KINDS)}::"char"[])
  `);
  const row = privilegeRowSchema.parse(result.rows[0]);
  return {
    roleName: row.role_name,
    isSuperuser: row.is_superuser,
    writableTables: row.writable_tables,
    readablePrivateTables: row.readable_private_tables,
  };
}

/** Throws WebDatabaseRoleNotReadOnlyError unless the current role is read-only; returns the report. */
export async function assertReadOnlyRole(executor: DatabaseExecutor): Promise<RolePrivilegeReport> {
  const report = await readRolePrivilegeReport(executor);
  const violations = findReadOnlyViolations(report);
  if (violations.length > 0) {
    throw new WebDatabaseRoleNotReadOnlyError(report.roleName, violations);
  }
  return report;
}
