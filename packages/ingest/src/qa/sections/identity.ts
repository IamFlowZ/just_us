/**
 * IDENTITY: Indiana person ids several legislators claim (the resolver's own directory, built from
 * the database), tracked federal members missing a required identifier, federal-scheme identifiers
 * held by state legislators, and the latest crosswalk run's planned-around conflicts.
 */
import { type DatabaseExecutor, RUN_STATUSES } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { CROSSWALK_SCOPE, CROSSWALK_SOURCE } from '../../crosswalk/legislator-crosswalk.js';
import { readVoterDirectoryEntries } from '../../indiana/load/read-voter-directory.js';
import { buildVoterDirectory } from '../../indiana/resolve/voter-directory.js';
import type { QaFederalMember, QaIdentity } from '../qa-report.js';
import { isoInstant, selectRows } from './sql-rows.js';

/** Schemes that only a federal legislator may hold. */
export const FEDERAL_IDENTIFIER_SCHEMES = [
  'bioguide',
  'lis',
  'govtrack',
  'opensecrets',
  'fec',
] as const;

/** Pure: tracked members missing bioguide (any chamber) or lis (senators). */
export function findMissingFederalIdentifiers(
  members: readonly QaFederalMember[],
): QaIdentity['federalMissingIdentifiers'] {
  return members.flatMap((member) => {
    const missing: ('bioguide' | 'lis')[] = [];
    if (member.bioguide === null) {
      missing.push('bioguide');
    }
    if (member.chamber === 'senate' && member.lis === null) {
      missing.push('lis');
    }
    return missing.length === 0 ? [] : [{ name: member.name, chamber: member.chamber, missing }];
  });
}

const stateHolderRowSchema = z.object({ name: z.string(), scheme: z.string(), value: z.string() });
const crosswalkRowSchema = z.object({
  started_at: z.string(),
  status: z.enum(RUN_STATUSES),
  counts: z.unknown(),
});
const failedCountSchema = z
  .object({ failed: z.number().int().nonnegative().catch(0) })
  .loose()
  .catch({ failed: 0 });

/** The identity section; `members` is the roster's tracked federal delegation. */
export async function readIdentity(
  executor: DatabaseExecutor,
  members: readonly QaFederalMember[],
): Promise<QaIdentity> {
  const entries = await readVoterDirectoryEntries(executor);
  const directory = buildVoterDirectory(entries);
  const nameOf = new Map(entries.map((entry) => [entry.legislatorId, entry.displayName]));
  const stateHolders = await selectRows(
    executor,
    sql`select l.display_name as name, li.scheme, li.value
          from legislator_identifiers li
          join legislators l on l.id = li.legislator_id
         where l.level = 'state'
           and li.scheme in (${sql.join(
             FEDERAL_IDENTIFIER_SCHEMES.map((scheme) => sql`${scheme}`),
             sql`, `,
           )})
         order by l.display_name, li.scheme, li.value`,
    stateHolderRowSchema,
  );
  const [crosswalk] = await selectRows(
    executor,
    sql`select ${isoInstant(sql`started_at`)} as started_at, status::text as status, counts
          from ingest_runs
         where source = ${CROSSWALK_SOURCE} and scope = ${CROSSWALK_SCOPE}
         order by started_at desc
         limit 1`,
    crosswalkRowSchema,
  );
  return {
    indianaPersonIdConflicts: directory.personIdConflicts
      .map((conflict) => ({
        personId: conflict.personId,
        legislators: conflict.legislatorIds.map((id) => nameOf.get(id) ?? id),
      }))
      .toSorted((left, right) => (left.personId < right.personId ? -1 : 1)),
    federalMissingIdentifiers: findMissingFederalIdentifiers(members),
    federalIdentifiersOnStateLegislators: stateHolders.map((row) => ({ ...row })),
    crosswalk:
      crosswalk === undefined
        ? { lastRunAt: null, status: null, conflicts: null }
        : {
            lastRunAt: crosswalk.started_at,
            status: crosswalk.status,
            conflicts: failedCountSchema.parse(crosswalk.counts).failed,
          },
  };
}
