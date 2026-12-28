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
  /**
   * Relations in any non-system schema the current role can change: INSERT, UPDATE, DELETE or
   * TRUNCATE on the table, or INSERT or UPDATE on any one column. Names outside public are qualified.
   */
  readonly writableTables: readonly string[];
  /** The writable relations the role can DELETE from or TRUNCATE. */
  readonly deletableTables: readonly string[];
  /** Sequences in any non-system schema the role can advance or set (USAGE or UPDATE). */
  readonly writableSequences: readonly string[];
  /** Private tables (TABLE_ACCESS) the current role can SELECT, whole or any column. */
  readonly readablePrivateTables: readonly string[];
  /** True when the role owns any object, in any database: an owner can grant itself anything. */
  readonly ownsObjects: boolean;
}

/**
 * Pure: one sentence per problem; an empty list means the role is acceptable. A deletable table is a
 * writable one, so it is not named twice.
 */
export function findReadOnlyViolations(report: RolePrivilegeReport): readonly string[] {
  return [
    ...(report.isSuperuser ? [`${report.roleName} is a superuser`] : []),
    ...report.writableTables.map((table) => `can write ${table}`),
    ...report.writableSequences.map((sequence) => `can advance or set the sequence ${sequence}`),
    ...report.readablePrivateTables.map((table) => `can read the private table ${table}`),
  ];
}

const privilegeRowSchema = z.object({
  role_name: z.string().min(1),
  is_superuser: z.boolean(),
  writable_tables: z.array(z.string()),
  deletable_tables: z.array(z.string()),
  writable_sequences: z.array(z.string()),
  readable_private_tables: z.array(z.string()),
  owns_objects: z.boolean(),
});

/** Relation kinds that hold or expose rows: tables, partitioned tables, views, matviews, foreign tables. */
const ROW_RELATION_KINDS = ['r', 'p', 'v', 'm', 'f'] as const;
const SEQUENCE_RELATION_KIND = 'S';
/** Schemas Postgres owns: the catalogs, TOAST storage and sessions' temporary schemas. */
const SYSTEM_SCHEMA_PATTERN = '^(pg_catalog|information_schema|pg_toast|pg_temp_|pg_toast_temp_)';

/**
 * Reads the current role's privileges in one query, over every non-system schema (a grant in a
 * schema other than public still lets the role write). Column grants count: has_table_privilege
 * ignores them, has_any_column_privilege does not.
 */
export async function readRolePrivilegeReport(
  executor: DatabaseExecutor,
): Promise<RolePrivilegeReport> {
  const privateTables = listTablesWithAccess(TABLE_ACCESS_LEVEL.private);
  // sql.param binds each list as one array parameter; a bare JS array would expand to a tuple.
  const result = await executor.execute(sql`
    with relations as (
      select
        c.oid,
        c.relkind,
        n.nspname,
        c.relname,
        case when n.nspname = 'public' then c.relname::text
             else n.nspname::text || '.' || c.relname::text end as qualified_name
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname !~ ${SYSTEM_SCHEMA_PATTERN}
    )
    select
      current_user::text as role_name,
      (select rolsuper from pg_roles where rolname = current_user) as is_superuser,
      coalesce(
        array_agg(qualified_name order by qualified_name)
          filter (where relkind = any(${sql.param(ROW_RELATION_KINDS)}::"char"[])
                  and (has_table_privilege(oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
                       or has_any_column_privilege(oid, 'INSERT, UPDATE'))),
        '{}'
      ) as writable_tables,
      coalesce(
        array_agg(qualified_name order by qualified_name)
          filter (where relkind = any(${sql.param(ROW_RELATION_KINDS)}::"char"[])
                  and has_table_privilege(oid, 'DELETE, TRUNCATE')),
        '{}'
      ) as deletable_tables,
      coalesce(
        array_agg(qualified_name order by qualified_name)
          filter (where relkind = ${SEQUENCE_RELATION_KIND}::"char"
                  and has_sequence_privilege(oid, 'USAGE, UPDATE')),
        '{}'
      ) as writable_sequences,
      coalesce(
        array_agg(qualified_name order by qualified_name)
          filter (where nspname = 'public'
                  and relkind = any(${sql.param(ROW_RELATION_KINDS)}::"char"[])
                  and relname = any(${sql.param(privateTables)}::text[])
                  and has_any_column_privilege(oid, 'SELECT')),
        '{}'
      ) as readable_private_tables,
      exists (
        select 1 from pg_shdepend d
        join pg_roles r on r.oid = d.refobjid
        where d.refclassid = 'pg_authid'::regclass and d.deptype = 'o' and r.rolname = current_user
      ) as owns_objects
    from relations
  `);
  const row = privilegeRowSchema.parse(result.rows[0]);
  return {
    roleName: row.role_name,
    isSuperuser: row.is_superuser,
    writableTables: row.writable_tables,
    deletableTables: row.deletable_tables,
    writableSequences: row.writable_sequences,
    readablePrivateTables: row.readable_private_tables,
    ownsObjects: row.owns_objects,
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
