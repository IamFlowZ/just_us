/**
 * `column = any($1::uuid[])`: one SQL text whether the array holds 1 id or 10,000, so the query-plan
 * test EXPLAINs exactly the statement the build sends, and no statement hits the bind-parameter limit.
 */
import { type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

/** `column = any($ids::uuid[])` for a uuid column. */
export function anyOf(column: AnyPgColumn, ids: readonly string[]): SQL {
  return sql`${column} = any(${sql.param([...ids])}::uuid[])`;
}

/** `column = any($values::text[])` for a text column (selection keys). */
export function anyText(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} = any(${sql.param([...values])}::text[])`;
}
