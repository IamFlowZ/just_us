/**
 * The DB-only re-resolution pass (design §4.7 step 3): positions and sponsorships of a session
 * whose `legislator_id` is null are resolved again against the current directory (after hydration
 * and alias curation), grouped by vote so the presiding-officer rule sees the whole roll call. Keys
 * are unchanged; only `legislator_id` is filled. Live rows under live votes only (M1-10 §4.6).
 */
import {
  bills,
  type Chamber,
  type DatabaseExecutor,
  notRemoved,
  sponsorships,
  votePositions,
  votes,
} from '@just-us/db';
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm';
import { readSourceCountedTotal } from '../records/stored-vote-counts.js';
import {
  NO_PREVIOUS_RESOLUTIONS,
  resolveSponsor,
  resolveVotePositions,
} from '../resolve/resolve-vote-positions.js';
import type { VoterDirectory } from '../resolve/voter-directory.js';

/** How often a printed name stays unresolved in a chamber. */
export interface UnresolvedNameCount {
  readonly name: string;
  readonly chamber: Chamber;
  readonly count: number;
}

/** What the pass did and what is left, session-wide. */
export interface ReresolutionOutcome {
  readonly positionsResolved: number;
  readonly sponsorshipsResolved: number;
  /** Session-wide, after the pass. */
  readonly positionsUnresolved: number;
  readonly sponsorshipsUnresolved: number;
  /** Top names, session-wide, after the pass. */
  readonly unresolvedVoterNames: readonly UnresolvedNameCount[];
}

/** How many unresolved names the report lists. */
export const UNRESOLVED_NAME_REPORT_LIMIT = 20;
const OPENSTATES_PERSON_ID_PREFIX = 'ocd-person/';

function personIdOfKey(key: string): string | null {
  return key.startsWith(OPENSTATES_PERSON_ID_PREFIX) ? key : null;
}

/** The person part of a sponsorship source key `${role}:${personKey}`. */
function personIdOfSponsorshipKey(sourceKey: string): string | null {
  const separator = sourceKey.indexOf(':');
  return separator === -1 ? null : personIdOfKey(sourceKey.slice(separator + 1));
}

async function reresolvePositions(
  executor: DatabaseExecutor,
  directory: VoterDirectory,
  sessionId: string,
): Promise<number> {
  const liveOpenStatesVote = and(
    eq(votes.source, 'openstates'),
    eq(votes.sessionId, sessionId),
    notRemoved(votes),
  );
  const pendingVotes = await executor
    .selectDistinct({ voteId: votes.id })
    .from(votePositions)
    .innerJoin(votes, eq(votes.id, votePositions.voteId))
    .where(and(liveOpenStatesVote, notRemoved(votePositions), isNull(votePositions.legislatorId)));
  if (pendingVotes.length === 0) {
    return 0;
  }
  const voteIds = pendingVotes.map((vote) => vote.voteId);
  const voteRows = await executor
    .select({
      id: votes.id,
      sourceId: votes.sourceId,
      chamber: votes.chamber,
      votedOn: votes.votedOn,
      // The source's own counts, not the count columns: those are back-filled from the printed
      // names where the source gave no count, which would defeat the missing-names check.
      raw: votes.raw,
    })
    .from(votes)
    .where(inArray(votes.id, voteIds));
  const positionRows = await executor
    .select({
      id: votePositions.id,
      voteId: votePositions.voteId,
      voterKey: votePositions.voterKey,
      voterName: votePositions.voterName,
      legislatorId: votePositions.legislatorId,
    })
    .from(votePositions)
    .where(and(inArray(votePositions.voteId, voteIds), notRemoved(votePositions)));
  let resolved = 0;
  for (const vote of voteRows) {
    const positions = positionRows.filter((position) => position.voteId === vote.id);
    const resolutions = resolveVotePositions(
      directory,
      {
        voteSourceId: vote.sourceId,
        chamber: vote.chamber,
        votedOn: vote.votedOn,
        countedTotal: readSourceCountedTotal(vote.raw),
        positions: positions.map((position) => ({
          voterName: position.voterName,
          voterPersonId: personIdOfKey(position.voterKey),
        })),
      },
      NO_PREVIOUS_RESOLUTIONS,
    );
    for (const [index, position] of positions.entries()) {
      const resolution = resolutions[index];
      // A 'chamber-name' resolution is not applied here (M2-14 §4.3): it names a legislator whose
      // id differs from the row's `ocd-person/` voter key, and this pass cannot re-key. The row stays
      // null until the next load of its bill re-keys it through set replacement.
      if (
        position.legislatorId !== null ||
        resolution?.kind !== 'resolved' ||
        resolution.method === 'chamber-name'
      ) {
        continue;
      }
      const updated = await executor
        .update(votePositions)
        .set({ legislatorId: resolution.legislatorId })
        .where(and(eq(votePositions.id, position.id), isNull(votePositions.legislatorId)))
        .returning({ id: votePositions.id });
      resolved += updated.length;
    }
  }
  return resolved;
}

async function reresolveSponsorships(
  executor: DatabaseExecutor,
  directory: VoterDirectory,
  sessionId: string,
): Promise<number> {
  const pending = await executor
    .select({
      id: sponsorships.id,
      sponsorName: sponsorships.sponsorName,
      role: sponsorships.role,
      isPrimary: sponsorships.isPrimary,
      chamber: sponsorships.chamber,
      sourceKey: sponsorships.sourceKey,
    })
    .from(sponsorships)
    .innerJoin(bills, eq(bills.id, sponsorships.billId))
    .where(
      and(
        eq(bills.source, 'openstates'),
        eq(bills.sessionId, sessionId),
        notRemoved(sponsorships),
        isNull(sponsorships.legislatorId),
      ),
    );
  let resolved = 0;
  for (const sponsorship of pending) {
    const resolution = resolveSponsor(
      directory,
      {
        name: sponsorship.sponsorName,
        classification: sponsorship.role,
        primary: sponsorship.isPrimary,
        entityType: 'person',
        personId: personIdOfSponsorshipKey(sponsorship.sourceKey),
      },
      sponsorship.chamber,
    );
    if (resolution.kind !== 'resolved') {
      continue;
    }
    const updated = await executor
      .update(sponsorships)
      .set({ legislatorId: resolution.legislatorId })
      .where(and(eq(sponsorships.id, sponsorship.id), isNull(sponsorships.legislatorId)))
      .returning({ id: sponsorships.id });
    resolved += updated.length;
  }
  return resolved;
}

/** Session-wide unresolved totals and the most frequent unresolved voter names. */
export async function countUnresolved(
  executor: DatabaseExecutor,
  sessionId: string,
): Promise<Omit<ReresolutionOutcome, 'positionsResolved' | 'sponsorshipsResolved'>> {
  const unresolvedPositions = and(
    eq(votes.source, 'openstates'),
    eq(votes.sessionId, sessionId),
    notRemoved(votes),
    notRemoved(votePositions),
    isNull(votePositions.legislatorId),
  );
  const names = await executor
    .select({ name: votePositions.voterName, chamber: votes.chamber, count: count() })
    .from(votePositions)
    .innerJoin(votes, eq(votes.id, votePositions.voteId))
    .where(unresolvedPositions)
    .groupBy(votePositions.voterName, votes.chamber)
    .orderBy(desc(count()), votePositions.voterName);
  const [sponsorshipTotal] = await executor
    .select({ count: count() })
    .from(sponsorships)
    .innerJoin(bills, eq(bills.id, sponsorships.billId))
    .where(
      and(
        eq(bills.source, 'openstates'),
        eq(bills.sessionId, sessionId),
        notRemoved(sponsorships),
        isNull(sponsorships.legislatorId),
      ),
    );
  return {
    positionsUnresolved: names.reduce((total, name) => total + name.count, 0),
    sponsorshipsUnresolved: sponsorshipTotal?.count ?? 0,
    unresolvedVoterNames: names.slice(0, UNRESOLVED_NAME_REPORT_LIMIT),
  };
}

/** Runs the pass for one session and reports what is left. */
export async function reresolveUnresolved(
  executor: DatabaseExecutor,
  directory: VoterDirectory,
  sessionId: string,
): Promise<ReresolutionOutcome> {
  const positionsResolved = await reresolvePositions(executor, directory, sessionId);
  const sponsorshipsResolved = await reresolveSponsorships(executor, directory, sessionId);
  return {
    positionsResolved,
    sponsorshipsResolved,
    ...(await countUnresolved(executor, sessionId)),
  };
}
