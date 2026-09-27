import { type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

/**
 * `column = any($1)` with every value in one array bind parameter. Unlike `IN ($1, $2, ...)`, the
 * statement's parameter count does not grow with the list, so no list is too long for Postgres's
 * 65535 bind-parameter limit. Postgres infers the array's element type from the column.
 */
export function columnMatchesAny(column: AnyPgColumn, values: ReadonlyArray<string>): SQL {
  return sql`${column} = any(${sql.param([...values])})`;
}
