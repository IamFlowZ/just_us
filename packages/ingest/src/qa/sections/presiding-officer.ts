/**
 * PRESIDING OFFICER: "Mr./Madam Speaker" positions under live Indiana votes, per session and chamber,
 * with the legislators they are credited to. M1-06 resolves the Speaker by elimination; more than one
 * legislator per session and chamber must be checked by hand, and an unresolved 2026 Speaker position
 * becomes unfixable after Nov 4, 2026.
 */
import { CHAMBERS, type Chamber, type DatabaseExecutor } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { isPresidingOfficerName } from '../../indiana/resolve/resolve-vote-positions.js';
import type { QaPresidingOfficerCredits } from '../qa-report.js';
import { countSchema, selectRows } from './sql-rows.js';

const creditRowSchema = z.object({
  session: z.string(),
  chamber: z.enum(CHAMBERS),
  voter_name: z.string(),
  legislator_id: z.string().nullable(),
  legislator_name: z.string().nullable(),
  positions: countSchema,
});

/** One printed Speaker name's positions, credited to one legislator or to nobody. */
export interface SpeakerCredit {
  readonly session: string;
  readonly chamber: Chamber;
  readonly voterName: string;
  readonly legislatorId: string | null;
  readonly legislatorName: string | null;
  readonly positions: number;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/** Pure: keeps presiding-officer names only (M1-06's rule) and groups by (session, chamber). */
export function summarizeSpeakerCredits(
  credits: readonly SpeakerCredit[],
): readonly QaPresidingOfficerCredits[] {
  const presiding = credits.filter((credit) =>
    isPresidingOfficerName(credit.voterName, credit.chamber),
  );
  const keys = [
    ...new Set(presiding.map((credit) => JSON.stringify([credit.session, credit.chamber]))),
  ].toSorted(compareCodeUnits);
  return keys.map((key) => {
    const members = presiding.filter(
      (credit) => JSON.stringify([credit.session, credit.chamber]) === key,
    );
    const [first] = members;
    if (first === undefined) {
      throw new Error(`summarizeSpeakerCredits: no credit for ${key}`);
    }
    const byLegislator = new Map<string, { name: string; votes: number }>();
    for (const credit of members) {
      if (credit.legislatorId === null) {
        continue;
      }
      const current = byLegislator.get(credit.legislatorId);
      byLegislator.set(credit.legislatorId, {
        name: credit.legislatorName ?? credit.legislatorId,
        votes: (current?.votes ?? 0) + credit.positions,
      });
    }
    return {
      session: first.session,
      chamber: first.chamber,
      positions: members.reduce((total, credit) => total + credit.positions, 0),
      unresolved: members
        .filter((credit) => credit.legislatorId === null)
        .reduce((total, credit) => total + credit.positions, 0),
      legislators: [...byLegislator.entries()]
        .map(([legislatorId, credit]) => ({ legislatorId, name: credit.name, votes: credit.votes }))
        .toSorted(
          (left, right) => right.votes - left.votes || compareCodeUnits(left.name, right.name),
        ),
    };
  });
}

/** Speaker credits under live Indiana votes (live positions only). */
export async function readPresidingOfficerCredits(
  executor: DatabaseExecutor,
): Promise<readonly QaPresidingOfficerCredits[]> {
  const rows = await selectRows(
    executor,
    sql`select s.identifier as session, v.chamber::text as chamber, p.voter_name,
               p.legislator_id::text as legislator_id, l.display_name as legislator_name,
               count(*)::int as positions
          from vote_positions p
          join votes v on v.id = p.vote_id and v.removed_at is null and v.source = 'openstates'
          join legislative_sessions s on s.id = v.session_id
          left join legislators l on l.id = p.legislator_id
         where p.removed_at is null and p.voter_name ilike '%speaker%'
         group by s.identifier, v.chamber, p.voter_name, p.legislator_id, l.display_name`,
    creditRowSchema,
  );
  return summarizeSpeakerCredits(
    rows.map((row) => ({
      session: row.session,
      chamber: row.chamber,
      voterName: row.voter_name,
      legislatorId: row.legislator_id,
      legislatorName: row.legislator_name,
      positions: row.positions,
    })),
  );
}
