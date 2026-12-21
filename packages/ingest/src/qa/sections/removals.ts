/**
 * REMOVALS: removed rows per removable table, split where it can be computed into rows superseded by
 * a live sibling (one-time re-keys: an `:undated` cosponsor dated later, a name-keyed voter later
 * keyed by person id, a hash-keyed vote later keyed by roll call, a term re-dated by the M2-17 backfill) and rows that vanished upstream.
 * `ingest_runs.removed` includes the re-keys, so this is how to read it. Reads removed rows on
 * purpose (M1-10 §4.6 rule 3).
 */
import { type DatabaseExecutor, listRemovableTables } from '@just-us/db';
import { getTableName, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { QaRemovals } from '../qa-report.js';
import { countSchema, selectRows } from './sql-rows.js';

/** Which tables have a superseded split, and the sibling that supersedes a removed row. */
const SUPERSEDED_SIBLINGS: Readonly<Record<string, SQL>> = {
  sponsorships: sql`exists (select 1 from sponsorships live
                             where live.bill_id = r.bill_id and live.removed_at is null
                               and live.role = r.role and live.sponsor_name = r.sponsor_name)`,
  vote_positions: sql`exists (select 1 from vote_positions live
                               where live.vote_id = r.vote_id and live.removed_at is null
                                 and live.voter_name = r.voter_name)`,
  // M2-17: a re-dated term (start taken from openstates/people) is superseded by its live successor.
  // Only Indiana current-role terms are re-dated; a removed federal term has no successor and vanished.
  terms: sql`r.source_ref = 'openstates:current_role'
             and exists (select 1 from terms live
                      where live.legislator_id = r.legislator_id and live.removed_at is null
                        and live.source_ref = r.source_ref
                        and live.district_id = r.district_id and live.chamber = r.chamber)`,
  votes: sql`exists (select 1 from votes live
                      where live.removed_at is null and live.source = r.source
                        and live.bill_id is not distinct from r.bill_id
                        and live.chamber = r.chamber and live.voted_on = r.voted_on
                        and live.question = r.question)`,
};

const removalRowSchema = z.object({ removed: countSchema, superseded: countSchema });

/** Removed rows of every removable table, by table name. */
export async function readRemovals(executor: DatabaseExecutor): Promise<readonly QaRemovals[]> {
  const removals: QaRemovals[] = [];
  for (const table of listRemovableTables()) {
    const name = getTableName(table);
    const sibling = SUPERSEDED_SIBLINGS[name];
    const [row] = await selectRows(
      executor,
      sql`select count(*)::int as removed,
                 (count(*) filter (where ${sibling ?? sql`false`}))::int as superseded
            from ${sql.identifier(name)} r
           where r.removed_at is not null`,
      removalRowSchema,
    );
    if (row === undefined) {
      throw new Error(`QA removals: no row for ${name}`);
    }
    removals.push({
      table: name,
      removed: row.removed,
      superseded: sibling === undefined ? null : row.superseded,
      vanished: sibling === undefined ? null : row.removed - row.superseded,
    });
  }
  return removals;
}
