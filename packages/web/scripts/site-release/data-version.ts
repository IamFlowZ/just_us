/**
 * The data version a release was built from (M2-10 §3.3): it grows every time an ingest run
 * succeeds with at least one counted write (WRITE_COUNT_KEYS), and stays put for no-op runs. Page-view folds
 * (`access_log`, M2-25) never count: no page shows them.
 *
 * The design named max(ingest_runs.id), but `id` is a random UUID, so the version is the number of
 * such runs instead. ingest_runs rows are never deleted (CLAUDE.md "Deletion"), so the count only
 * grows; a restore into a fresh database is a deploy, which forces a release anyway.
 */
import type { DatabaseExecutor } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

const dataVersionRowSchema = z.object({ data_version: z.coerce.number().int().nonnegative() });

/**
 * The counts keys that record a change readers can see. Loaders record some writes under keys other
 * than inserted/updated (legislators leaving the current list, seats changing hands).
 */
export const WRITE_COUNT_KEYS = [
  'inserted',
  'updated',
  'restored',
  'removed',
  'deactivated',
  'termsOpened',
  'termsClosed',
  'termsRestored',
] as const;

/** One query over ingest_runs through the read-only role. Non-numeric counts values count as 0. */
export async function readDataVersion(executor: DatabaseExecutor): Promise<number> {
  const writeSum = sql.join(
    // The keys are this module's constants (identifiers only), so they are inlined as literals.
    WRITE_COUNT_KEYS.map((key) => {
      const literal = sql.raw(`'${key}'`);
      return sql`case when jsonb_typeof(counts->${literal}) = 'number' then (counts->>${literal})::numeric else 0 end`;
    }),
    sql` + `,
  );
  const result = await executor.execute(sql`
    select count(*) as data_version from ingest_runs
     where status = 'succeeded' and source::text <> 'access_log' and (${writeSum}) > 0
  `);
  return dataVersionRowSchema.parse(result.rows[0]).data_version;
}
