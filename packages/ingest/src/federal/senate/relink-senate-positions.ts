import type { DatabaseExecutor } from '@just-us/db';
import { sql } from 'drizzle-orm';
import type { SenateVoteScope } from './senate-votes-reader.js';

/**
 * Re-derives `legislator_id` for every live Senate position of the scope (live votes only) from
 * the CURRENT 'lis' identifiers and writes only the rows that differ, in one statement. Positions
 * loaded before a legislator or identifier existed get linked, and a corrected identifier moves
 * them, so the result never depends on ingest order. Returns the number of rows changed.
 */
export async function relinkSenatePositions(
  executor: DatabaseExecutor,
  scope: SenateVoteScope,
): Promise<number> {
  const result = await executor.execute(sql`
    with current_links as (
      select vp.id,
             (select li.legislator_id
                from legislator_identifiers li
               where li.scheme = 'lis' and li.value = vp.voter_key) as legislator_id
        from vote_positions vp
        join votes v on v.id = vp.vote_id
       where v.source = 'senate_gov'
         and v.session_id = ${scope.sessionId}
         and v.congress_session = ${scope.congressSession}
         and v.removed_at is null
         and vp.removed_at is null
    )
    update vote_positions vp
       set legislator_id = cl.legislator_id
      from current_links cl
     where vp.id = cl.id
       and vp.legislator_id is distinct from cl.legislator_id
  `);
  return result.rowCount ?? 0;
}
