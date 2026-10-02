/**
 * UNRESOLVED: printed voter and sponsor names no legislator was matched to, and the unresolved
 * rates per level. Live rows under live parents only (M1-10 §4.7): a re-keyed row left behind and a
 * position of a removed vote never count.
 */
import { CHAMBERS, type DatabaseExecutor, GOVERNMENT_LEVELS, SOURCE_SYSTEMS } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { QaUnresolved, QaUnresolvedName, QaUnresolvedRate } from '../qa-report.js';
import { countSchema, selectRows } from './sql-rows.js';

const nameRowSchema = z.object({
  source: z.enum(SOURCE_SYSTEMS),
  session: z.string(),
  chamber: z.enum(CHAMBERS).nullable(),
  name: z.string(),
  rows: countSchema,
  parents: countSchema,
});

const rateRowSchema = z.object({
  level: z.enum(GOVERNMENT_LEVELS),
  unresolved: countSchema,
  total: countSchema,
});

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/** Rows descending, then name, source, session and chamber: a stable order for diffs. */
export function sortUnresolvedNames(
  names: readonly QaUnresolvedName[],
): readonly QaUnresolvedName[] {
  return names.toSorted(
    (left, right) =>
      right.rows - left.rows ||
      compareCodeUnits(left.name, right.name) ||
      compareCodeUnits(left.source, right.source) ||
      compareCodeUnits(left.session, right.session) ||
      compareCodeUnits(left.chamber ?? '', right.chamber ?? ''),
  );
}

function toNames(rows: readonly z.output<typeof nameRowSchema>[]): readonly QaUnresolvedName[] {
  return sortUnresolvedNames(rows.map((row) => ({ ...row })));
}

/** Unresolved voters, sponsors and the rates per level. */
export async function readUnresolved(executor: DatabaseExecutor): Promise<QaUnresolved> {
  const voters = await selectRows(
    executor,
    sql`select v.source::text as source, s.identifier as session, v.chamber::text as chamber,
               p.voter_name as name, count(*)::int as rows, count(distinct v.id)::int as parents
          from vote_positions p
          join votes v on v.id = p.vote_id and v.removed_at is null
          join legislative_sessions s on s.id = v.session_id
         where p.removed_at is null and p.legislator_id is null
         group by v.source, s.identifier, v.chamber, p.voter_name`,
    nameRowSchema,
  );
  const sponsors = await selectRows(
    executor,
    sql`select b.source::text as source, s.identifier as session, sp.chamber::text as chamber,
               sp.sponsor_name as name, count(*)::int as rows, count(distinct b.id)::int as parents
          from sponsorships sp
          join bills b on b.id = sp.bill_id
          join legislative_sessions s on s.id = b.session_id
         where sp.removed_at is null and sp.legislator_id is null
         group by b.source, s.identifier, sp.chamber, sp.sponsor_name`,
    nameRowSchema,
  );
  const positionRates = await selectRows(
    executor,
    sql`select v.level::text as level,
               (count(*) filter (where p.legislator_id is null))::int as unresolved,
               count(*)::int as total
          from vote_positions p
          join votes v on v.id = p.vote_id and v.removed_at is null
         where p.removed_at is null
         group by v.level`,
    rateRowSchema,
  );
  const sponsorshipRates = await selectRows(
    executor,
    sql`select b.level::text as level,
               (count(*) filter (where sp.legislator_id is null))::int as unresolved,
               count(*)::int as total
          from sponsorships sp
          join bills b on b.id = sp.bill_id
         where sp.removed_at is null
         group by b.level`,
    rateRowSchema,
  );
  const rates: QaUnresolvedRate[] = GOVERNMENT_LEVELS.flatMap((level) => [
    {
      level,
      kind: 'positions' as const,
      unresolved: positionRates.find((row) => row.level === level)?.unresolved ?? 0,
      total: positionRates.find((row) => row.level === level)?.total ?? 0,
    },
    {
      level,
      kind: 'sponsorships' as const,
      unresolved: sponsorshipRates.find((row) => row.level === level)?.unresolved ?? 0,
      total: sponsorshipRates.find((row) => row.level === level)?.total ?? 0,
    },
  ]);
  return { voters: toNames(voters), sponsors: toNames(sponsors), rates };
}
