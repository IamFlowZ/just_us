/**
 * The data version a release was built from (M2-10 §3.3): it grows every time an ingest run
 * succeeds with at least one counted write, and stays put for no-op runs (IngestRunCounts keeps
 * inserted/updated/restored/removed at 0 on a no-op re-run).
 *
 * The design named max(ingest_runs.id), but `id` is a random UUID, so the version is the number of
 * such runs instead. ingest_runs rows are never deleted (CLAUDE.md "Deletion"), so the count only
 * grows; a restore into a fresh database is a deploy, which forces a release anyway.
 */
import type { DatabaseExecutor } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

const dataVersionRowSchema = z.object({ data_version: z.coerce.number().int().nonnegative() });

/** One query over ingest_runs through the read-only role. */
export async function readDataVersion(executor: DatabaseExecutor): Promise<number> {
  const result = await executor.execute(sql`
    select count(*) as data_version from ingest_runs
     where status = 'succeeded'
       and coalesce((counts->>'inserted')::int, 0) + coalesce((counts->>'updated')::int, 0)
         + coalesce((counts->>'restored')::int, 0) + coalesce((counts->>'removed')::int, 0) > 0
  `);
  return dataVersionRowSchema.parse(result.rows[0]).data_version;
}
