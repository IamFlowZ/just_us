/**
 * Raw-SQL reads for the QA sections: every row is parsed with zod at the database boundary, and
 * values are produced in SQL in their final form (ISO instants, 'YYYY-MM-DD' dates, int counts), so
 * the driver's type parsing never matters.
 */
import type { DatabaseExecutor } from '@just-us/db';
import { type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';

/** Runs `query` and parses every row with `schema`. */
export async function selectRows<TSchema extends z.ZodType>(
  executor: DatabaseExecutor,
  query: SQL,
  schema: TSchema,
): Promise<readonly z.output<TSchema>[]> {
  const result = await executor.execute(query);
  return z.array(schema).parse(result.rows);
}

/** `expression` (a timestamptz) as an ISO-8601 UTC string with milliseconds, or null. */
export function isoInstant(expression: SQL): SQL {
  return sql`to_char(${expression} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

/** A count column: Postgres bigint cast to int. */
export const countSchema = z.number().int().nonnegative();
/** A nullable ISO instant column. */
export const nullableInstantSchema = z.string().nullable();
