/**
 * VOTER CHAMBER (M2-14): live Indiana positions credited to a legislator who held no live term in the
 * vote's chamber on the vote date. The legislator's earliest live term counts as open-ended backwards
 * only when its start is derived (M2-14 §3.2a as narrowed by M2-21); the seat test is the shared
 * fragment `termSeatsOnWithOpenFirstTermSql`, the SQL twin of the resolver's
 * heldSeatOnWithOpenFirstTerm. A legislator with terms elsewhere is a cross-chamber attribution
 * (fail); one with no live term at all is a hydrated former member whose seat is unknown (warn).
 * Unresolved positions are out of scope here (`indiana-voters-resolved` covers them).
 */
import { CHAMBERS, type Chamber, type DatabaseExecutor } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  earliestLiveStartOnSql,
  seatTestColumnsOf,
  termSeatsOnWithOpenFirstTermSql,
} from '../../indiana/resolve/open-first-term-allowance-sql.js';
import {
  QA_VOTER_CHAMBER_MISMATCH_KINDS,
  type QaVoterChamberMismatch,
  type QaVoterChamberMismatchKind,
} from '../qa-report.js';
import { countSchema, selectRows } from './sql-rows.js';

const mismatchRowSchema = z.object({
  session: z.string(),
  chamber: z.enum(CHAMBERS),
  voter_name: z.string(),
  legislator_slug: z.string(),
  legislator_name: z.string(),
  has_live_terms: z.boolean(),
  positions: countSchema,
  votes: countSchema,
});

/** One (session, chamber, printed name, legislator) group as read from the database. */
export interface VoterChamberMismatchRow {
  readonly session: string;
  readonly chamber: Chamber;
  readonly voterName: string;
  readonly legislatorSlug: string;
  readonly legislatorName: string;
  readonly hasLiveTerms: boolean;
  readonly positions: number;
  readonly votes: number;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

function kindOf(row: VoterChamberMismatchRow): QaVoterChamberMismatchKind {
  return row.hasLiveTerms ? 'not-seated' : 'no-terms';
}

/** Pure: row → kind, sorted by kind (not-seated first), session, chamber, voter name, slug. */
export function summarizeVoterChamberMismatches(
  rows: readonly VoterChamberMismatchRow[],
): readonly QaVoterChamberMismatch[] {
  return rows
    .map(
      (row): QaVoterChamberMismatch => ({
        session: row.session,
        chamber: row.chamber,
        voterName: row.voterName,
        legislatorSlug: row.legislatorSlug,
        legislatorName: row.legislatorName,
        kind: kindOf(row),
        positions: row.positions,
        votes: row.votes,
      }),
    )
    .toSorted(
      (left, right) =>
        QA_VOTER_CHAMBER_MISMATCH_KINDS.indexOf(left.kind) -
          QA_VOTER_CHAMBER_MISMATCH_KINDS.indexOf(right.kind) ||
        compareCodeUnits(left.session, right.session) ||
        compareCodeUnits(left.chamber, right.chamber) ||
        compareCodeUnits(left.voterName, right.voterName) ||
        compareCodeUnits(left.legislatorSlug, right.legislatorSlug),
    );
}

/** Live positions under live Open States votes whose legislator held no live term in the vote's chamber that day. */
export async function readVoterChamberMismatches(
  executor: DatabaseExecutor,
): Promise<readonly QaVoterChamberMismatch[]> {
  const rows = await selectRows(
    executor,
    sql`select s.identifier as session, v.chamber::text as chamber, p.voter_name,
               l.slug as legislator_slug, l.display_name as legislator_name,
               exists (select 1 from terms t
                        where t.legislator_id = l.id and t.removed_at is null) as has_live_terms,
               count(*)::int as positions, count(distinct v.id)::int as votes
          from vote_positions p
          join votes v on v.id = p.vote_id and v.removed_at is null and v.source = 'openstates'
          join legislative_sessions s on s.id = v.session_id
          join legislators l on l.id = p.legislator_id
         where p.removed_at is null
           and not exists (select 1 from terms t
                            where t.legislator_id = p.legislator_id and t.removed_at is null
                              and t.chamber = v.chamber
                              -- M2-14 D1 narrowed by M2-21, as heldSeatOnWithOpenFirstTerm
                              and ${termSeatsOnWithOpenFirstTermSql(
                                seatTestColumnsOf('t', {
                                  earliestStartOn: earliestLiveStartOnSql('t'),
                                  votedOn: sql`v.voted_on`,
                                }),
                              )})
         group by 1, 2, 3, 4, 5, 6`,
    mismatchRowSchema,
  );
  return summarizeVoterChamberMismatches(
    rows.map((row) => ({
      session: row.session,
      chamber: row.chamber,
      voterName: row.voter_name,
      legislatorSlug: row.legislator_slug,
      legislatorName: row.legislator_name,
      hasLiveTerms: row.has_live_terms,
      positions: row.positions,
      votes: row.votes,
    })),
  );
}
