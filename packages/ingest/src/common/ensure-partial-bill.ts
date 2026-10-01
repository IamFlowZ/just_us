/**
 * Partial bills referenced by a vote (House, Senate) or any other source: insert the row when the
 * bill is absent, never touch an existing one (it may already be hydrated).
 */
import { bills, type DatabaseExecutor, type SourceKeyFields, upsertBySourceKey } from '@just-us/db';
import type { PgInsertValue } from 'drizzle-orm/pg-core';

/** A bill row to insert when absent (every NOT NULL column set). */
export type InsertableBillRow = PgInsertValue<typeof bills> & SourceKeyFields;

/**
 * `upsertBySourceKey` with `managedColumns: []` (insert-if-absent): the row is inserted from
 * everything it carries when `(source, source_id)` is new; an existing row is left exactly as it is.
 * Run it inside the vote's transaction and under the command's advisory lock.
 */
export async function insertBillIfAbsent(
  executor: DatabaseExecutor,
  row: InsertableBillRow,
): Promise<{ readonly billId: string; readonly created: boolean }> {
  const [upserted] = await upsertBySourceKey(executor, bills, [row], { managedColumns: [] });
  if (upserted === undefined) {
    throw new Error(`insertBillIfAbsent: no row for ${row.source}:${row.sourceId}`);
  }
  return { billId: upserted.id, created: upserted.outcome === 'inserted' };
}
