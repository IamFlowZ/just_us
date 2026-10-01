/** Legislator resolution by cross-source identifier (`legislator_identifiers`). */
import { type DatabaseExecutor, legislatorIdentifiers } from '@just-us/db';
import { eq } from 'drizzle-orm';

/** `value → legislator_id` for one scheme ('bioguide', 'lis', 'openstates', …). One query. */
export async function loadLegislatorIdsByIdentifier(
  executor: DatabaseExecutor,
  scheme: string,
): Promise<ReadonlyMap<string, string>> {
  const rows = await executor
    .select({
      value: legislatorIdentifiers.value,
      legislatorId: legislatorIdentifiers.legislatorId,
    })
    .from(legislatorIdentifiers)
    .where(eq(legislatorIdentifiers.scheme, scheme));
  return new Map(rows.map((row) => [row.value, row.legislatorId]));
}

/** The legislator holding `(scheme, value)`, or undefined. */
export async function findLegislatorByIdentifier(
  executor: DatabaseExecutor,
  scheme: string,
  value: string,
): Promise<string | undefined> {
  const identifiers = await loadLegislatorIdsByIdentifier(executor, scheme);
  return identifiers.get(value);
}
