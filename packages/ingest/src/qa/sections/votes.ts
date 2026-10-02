/**
 * VOTES: live votes per (source, chamber, session, congress session) with their positions, votes
 * without a bill (by motion kind), count mismatches, Clerk-sourced rows and implausible tallies.
 * Positions are counted only under live votes (M1-10 §4.7); the removed-vote count reads removed
 * rows on purpose.
 */
import {
  CHAMBERS,
  type Chamber,
  type DatabaseExecutor,
  GOVERNMENT_LEVELS,
  type GovernmentLevel,
  SOURCE_SYSTEMS,
  type SourceSystem,
} from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { QaVoteAnomaly, QaVoteGroup } from '../qa-report.js';
import { QA_THRESHOLDS } from '../qa-thresholds.js';
import { countSchema, isoInstant, nullableInstantSchema, selectRows } from './sql-rows.js';

/** How many offending source ids a group lists per anomaly. */
export const QA_EXAMPLES_PER_ANOMALY = 25;
/** The motion-kind label of a vote without one. */
export const NO_MOTION_KIND = '(none)';

/** One live vote as the votes section reads it. */
export interface QaVoteFact {
  readonly level: GovernmentLevel;
  readonly source: SourceSystem;
  readonly chamber: Chamber;
  readonly session: string;
  readonly congressSession: number | null;
  readonly sourceId: string;
  readonly hasBill: boolean;
  readonly motionKind: string | null;
  /** Live positions. */
  readonly positions: number;
  readonly unresolvedPositions: number;
  /** yes + no + present + not voting. */
  readonly countedTotal: number;
  /** Federal: Indiana members of the chamber with a live term covering voted_on; null for Indiana. */
  readonly seatedIndianaMembers: number | null;
  readonly sourceUpdatedAt: string | null;
}

const voteFactRowSchema = z.object({
  level: z.enum(GOVERNMENT_LEVELS),
  source: z.enum(SOURCE_SYSTEMS),
  chamber: z.enum(CHAMBERS),
  session: z.string(),
  congress_session: z.number().int().nullable(),
  source_id: z.string(),
  has_bill: z.boolean(),
  motion_kind: z.string().nullable(),
  positions: countSchema,
  unresolved_positions: countSchema,
  counted_total: z.number().int(),
  seated_indiana_members: countSchema.nullable(),
  source_updated_at: nullableInstantSchema,
});

const removedVotesRowSchema = z.object({
  source: z.enum(SOURCE_SYSTEMS),
  chamber: z.enum(CHAMBERS),
  session: z.string(),
  congress_session: z.number().int().nullable(),
  removed: countSchema,
});

function groupKey(fact: {
  readonly source: SourceSystem;
  readonly chamber: Chamber;
  readonly session: string;
  readonly congressSession: number | null;
}): string {
  return JSON.stringify([fact.source, fact.chamber, fact.session, fact.congressSession]);
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/** True when the vote's position count disagrees with what it should be (see QaVoteGroup). */
export function hasPositionCountMismatch(fact: QaVoteFact): boolean {
  return fact.level === 'federal'
    ? fact.positions !== fact.seatedIndianaMembers
    : fact.positions !== fact.countedTotal;
}

/** True for a House vote whose summed tally is below the plausible minimum. */
export function hasImplausibleTally(fact: QaVoteFact, minimum: number): boolean {
  return fact.level === 'federal' && fact.chamber === 'house' && fact.countedTotal < minimum;
}

function maxInstant(instants: readonly (string | null)[]): string | null {
  return instants.reduce<string | null>(
    (latest, instant) =>
      instant !== null && (latest === null || instant > latest) ? instant : latest,
    null,
  );
}

/**
 * Pure: per-vote facts and removed-vote counts → groups sorted by source, chamber, session and
 * congress session; examples are the first source ids in code-unit order.
 */
export function summarizeVoteGroups(
  facts: readonly QaVoteFact[],
  removed: readonly {
    readonly source: SourceSystem;
    readonly chamber: Chamber;
    readonly session: string;
    readonly congressSession: number | null;
    readonly removed: number;
  }[],
  houseVoteTallyMin: number = QA_THRESHOLDS.houseVoteTallyMin,
): readonly QaVoteGroup[] {
  const keys = new Map<string, Omit<QaVoteFact, 'sourceId'>>();
  for (const entry of [...facts, ...removed]) {
    const key = groupKey(entry);
    if (!keys.has(key)) {
      keys.set(key, {
        level: 'level' in entry ? entry.level : entry.source === 'openstates' ? 'state' : 'federal',
        source: entry.source,
        chamber: entry.chamber,
        session: entry.session,
        congressSession: entry.congressSession,
        hasBill: false,
        motionKind: null,
        positions: 0,
        unresolvedPositions: 0,
        countedTotal: 0,
        seatedIndianaMembers: null,
        sourceUpdatedAt: null,
      });
    }
  }
  const examplesOf = (members: readonly QaVoteFact[], test: (fact: QaVoteFact) => boolean) =>
    members
      .filter(test)
      .map((fact) => fact.sourceId)
      .toSorted(compareCodeUnits)
      .slice(0, QA_EXAMPLES_PER_ANOMALY);
  return [...keys.entries()]
    .map(([key, head]): QaVoteGroup => {
      const members = facts.filter((fact) => groupKey(fact) === key);
      const withoutBill = members.filter((fact) => !fact.hasBill);
      const byMotionKind: Record<string, number> = {};
      for (const fact of withoutBill) {
        const kind = fact.motionKind ?? NO_MOTION_KIND;
        byMotionKind[kind] = (byMotionKind[kind] ?? 0) + 1;
      }
      const isHouseCongressGov = head.source === 'congress_gov' && head.chamber === 'house';
      const examples: Record<QaVoteAnomaly, readonly string[]> = {
        withoutPositions: examplesOf(members, (fact) => fact.positions === 0),
        positionCountMismatches: examplesOf(members, hasPositionCountMismatch),
        implausibleTallies: examplesOf(members, (fact) =>
          hasImplausibleTally(fact, houseVoteTallyMin),
        ),
      };
      return {
        source: head.source,
        chamber: head.chamber,
        session: head.session,
        congressSession: head.congressSession,
        votes: members.length,
        removedVotes: removed
          .filter((entry) => groupKey(entry) === key)
          .reduce((total, entry) => total + entry.removed, 0),
        withoutBill: withoutBill.length,
        withoutBillByMotionKind: Object.fromEntries(
          Object.entries(byMotionKind).toSorted(([left], [right]) => compareCodeUnits(left, right)),
        ),
        positions: members.reduce((total, fact) => total + fact.positions, 0),
        unresolvedPositions: members.reduce((total, fact) => total + fact.unresolvedPositions, 0),
        votesWithoutPositions: members.filter((fact) => fact.positions === 0).length,
        positionCountMismatches: members.filter(hasPositionCountMismatch).length,
        clerkSourced: isHouseCongressGov
          ? members.filter((fact) => fact.sourceUpdatedAt === null).length
          : 0,
        implausibleTallies: members.filter((fact) => hasImplausibleTally(fact, houseVoteTallyMin))
          .length,
        latestSourceUpdate: maxInstant(members.map((fact) => fact.sourceUpdatedAt)),
        examples,
      };
    })
    .toSorted(
      (left, right) =>
        compareCodeUnits(left.source, right.source) ||
        compareCodeUnits(left.chamber, right.chamber) ||
        compareCodeUnits(left.session, right.session) ||
        (left.congressSession ?? 0) - (right.congressSession ?? 0),
    );
}

/** Every live vote with its position counts and the seated Indiana members on its date. */
export async function readVoteFacts(executor: DatabaseExecutor): Promise<readonly QaVoteFact[]> {
  const rows = await selectRows(
    executor,
    sql`select v.level::text as level, v.source::text as source, v.chamber::text as chamber,
               s.identifier as session, v.congress_session::int as congress_session,
               v.source_id, v.bill_id is not null as has_bill, v.motion_kind,
               coalesce(p.positions, 0)::int as positions,
               coalesce(p.unresolved, 0)::int as unresolved_positions,
               (v.yes_count + v.no_count + v.present_count + v.not_voting_count)::int as counted_total,
               case when v.level = 'federal' then (
                 select count(distinct t.legislator_id)::int
                   from terms t
                   join legislators l on l.id = t.legislator_id and l.source = 'congress_gov'
                  where t.chamber = v.chamber
                    and t.removed_at is null
                    and t.start_on <= v.voted_on
                    and (t.end_on is null or v.voted_on <= t.end_on)
               ) end as seated_indiana_members,
               ${isoInstant(sql`v.source_updated_at`)} as source_updated_at
          from votes v
          join legislative_sessions s on s.id = v.session_id
          left join lateral (
            select count(*)::int as positions,
                   (count(*) filter (where vp.legislator_id is null))::int as unresolved
              from vote_positions vp
             where vp.vote_id = v.id and vp.removed_at is null
          ) p on true
         where v.removed_at is null`,
    voteFactRowSchema,
  );
  return rows.map((row) => ({
    level: row.level,
    source: row.source,
    chamber: row.chamber,
    session: row.session,
    congressSession: row.congress_session,
    sourceId: row.source_id,
    hasBill: row.has_bill,
    motionKind: row.motion_kind,
    positions: row.positions,
    unresolvedPositions: row.unresolved_positions,
    countedTotal: row.counted_total,
    seatedIndianaMembers: row.seated_indiana_members,
    sourceUpdatedAt: row.source_updated_at,
  }));
}

/** Vote groups (live votes; removed votes counted on purpose). */
export async function readVoteGroups(executor: DatabaseExecutor): Promise<readonly QaVoteGroup[]> {
  const facts = await readVoteFacts(executor);
  // Reads removed rows on purpose: QA reports how many votes each group has marked removed.
  const removed = await selectRows(
    executor,
    sql`select v.source::text as source, v.chamber::text as chamber, s.identifier as session,
               v.congress_session::int as congress_session, count(*)::int as removed
          from votes v
          join legislative_sessions s on s.id = v.session_id
         where v.removed_at is not null
         group by v.source, v.chamber, s.identifier, v.congress_session`,
    removedVotesRowSchema,
  );
  return summarizeVoteGroups(
    facts,
    removed.map((row) => ({
      source: row.source,
      chamber: row.chamber,
      session: row.session,
      congressSession: row.congress_session,
      removed: row.removed,
    })),
  );
}
