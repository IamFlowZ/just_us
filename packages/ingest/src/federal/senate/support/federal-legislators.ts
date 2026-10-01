// TODO(M1-08): consolidate with common/ (M1-04's FederalReader.legislatorIdsByBioguide).
import { type DatabaseExecutor, legislators } from '@just-us/db';
import { and, eq } from 'drizzle-orm';

/**
 * Federal legislators keyed by bioguide id (`legislators.source_id` of `congress_gov` rows, active
 * or not: legislators are never deleted). M1-04's members step creates them; the crosswalk only
 * links identifiers to these rows and never creates people.
 */
export async function loadLegislatorIdsByBioguide(
  executor: DatabaseExecutor,
): Promise<ReadonlyMap<string, string>> {
  const rows = await executor
    .select({ id: legislators.id, bioguideId: legislators.sourceId })
    .from(legislators)
    .where(and(eq(legislators.source, 'congress_gov'), eq(legislators.level, 'federal')));
  return new Map(rows.map((row) => [row.bioguideId, row.id]));
}
