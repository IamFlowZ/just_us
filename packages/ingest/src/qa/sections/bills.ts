/**
 * BILLS: per (level, source, session, bill type), how many bills there are, how many are partial,
 * hydrated without a live version, linked to a resolved sponsorship or to a live vote.
 */
import { type DatabaseExecutor, GOVERNMENT_LEVELS, SOURCE_SYSTEMS } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { QaBillGroup } from '../qa-report.js';
import { countSchema, selectRows } from './sql-rows.js';

const billGroupRowSchema = z.object({
  level: z.enum(GOVERNMENT_LEVELS),
  source: z.enum(SOURCE_SYSTEMS),
  session: z.string(),
  bill_type: z.string(),
  bills: countSchema,
  partial: countSchema,
  without_live_versions: countSchema,
  with_tracked_sponsorship: countSchema,
  vote_linked: countSchema,
  partial_linked: countSchema,
});

/** Bill groups, ordered by level, source, session and type. Children and votes: live rows only. */
export async function readBillGroups(executor: DatabaseExecutor): Promise<readonly QaBillGroup[]> {
  const rows = await selectRows(
    executor,
    sql`with bill_facts as (
          select b.level, b.source, s.identifier as session, b.bill_type,
                 b.detail_fetched_at is null as partial,
                 exists (select 1 from bill_versions bv
                          where bv.bill_id = b.id and bv.removed_at is null) as has_live_version,
                 exists (select 1 from sponsorships sp
                          where sp.bill_id = b.id and sp.removed_at is null
                            and sp.legislator_id is not null) as has_tracked_sponsorship,
                 exists (select 1 from votes v
                          where v.bill_id = b.id and v.removed_at is null) as has_live_vote
            from bills b
            join legislative_sessions s on s.id = b.session_id
        )
        select level::text as level, source::text as source, session, bill_type,
               count(*)::int as bills,
               (count(*) filter (where partial))::int as partial,
               (count(*) filter (where not partial and not has_live_version))::int as without_live_versions,
               (count(*) filter (where has_tracked_sponsorship))::int as with_tracked_sponsorship,
               (count(*) filter (where has_live_vote))::int as vote_linked,
               (count(*) filter (where partial and (has_tracked_sponsorship or has_live_vote)))::int as partial_linked
          from bill_facts
         group by level, source, session, bill_type
         order by level, source, session, bill_type`,
    billGroupRowSchema,
  );
  return rows.map((row) => ({
    level: row.level,
    source: row.source,
    session: row.session,
    billType: row.bill_type,
    bills: row.bills,
    partial: row.partial,
    withoutLiveVersions: row.without_live_versions,
    withTrackedSponsorship: row.with_tracked_sponsorship,
    voteLinked: row.vote_linked,
    partialLinked: row.partial_linked,
  }));
}
