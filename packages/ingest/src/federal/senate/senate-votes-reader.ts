import { type DatabaseExecutor, legislatorIdentifiers, notRemoved, votes } from '@just-us/db';
import { and, eq, inArray, or } from 'drizzle-orm';
import type { DesiredIdentifier } from '../../crosswalk/map-legislator-identifiers.js';
import type { ExistingIdentifier } from '../../crosswalk/plan-identifier-writes.js';
import type { KnownSenateVote } from './plan-vote-fetches.js';
import type { CongressSession } from './support/calendar.js';

/** The votes of one Congress session: the federal session row and the session number. */
export interface SenateVoteScope {
  readonly sessionId: string;
  readonly congressSession: CongressSession;
}

/** The reads the Senate step needs. */
export interface SenateVotesReader {
  /** Live Senate votes of the scope, by roll-call number (removed votes count as unknown). */
  readonly findKnownSenateVotes: (
    scope: SenateVoteScope,
  ) => Promise<ReadonlyMap<number, KnownSenateVote>>;
  /** Every 'lis' identifier → legislator id. */
  readonly loadLisLegislatorIds: () => Promise<ReadonlyMap<string, string>>;
  /** Identifiers of these legislators, plus any row holding a desired (scheme, value). */
  readonly loadExistingIdentifiers: (
    legislatorIds: readonly string[],
    desired: readonly DesiredIdentifier[],
  ) => Promise<readonly ExistingIdentifier[]>;
}

/** The database reader (also used by the dry run: it only reads). */
export function createSenateVotesReader(db: DatabaseExecutor): SenateVotesReader {
  const reader: SenateVotesReader = {
    findKnownSenateVotes: async (scope) => {
      const rows = await db
        .select({
          rollCallNumber: votes.rollCallNumber,
          votedOn: votes.votedOn,
          contentSha256: votes.contentSha256,
        })
        .from(votes)
        .where(
          and(
            eq(votes.source, 'senate_gov'),
            eq(votes.sessionId, scope.sessionId),
            eq(votes.congressSession, scope.congressSession),
            notRemoved(votes),
          ),
        );
      return new Map(
        rows.flatMap((row) =>
          row.rollCallNumber === null
            ? []
            : [
                [
                  row.rollCallNumber,
                  {
                    voteNumber: row.rollCallNumber,
                    votedOn: row.votedOn,
                    contentSha256: row.contentSha256,
                  },
                ] as const,
              ],
        ),
      );
    },
    loadLisLegislatorIds: async () => {
      const rows = await db
        .select({
          value: legislatorIdentifiers.value,
          legislatorId: legislatorIdentifiers.legislatorId,
        })
        .from(legislatorIdentifiers)
        .where(eq(legislatorIdentifiers.scheme, 'lis'));
      return new Map(rows.map((row) => [row.value, row.legislatorId]));
    },
    loadExistingIdentifiers: async (legislatorIds, desired) => {
      const desiredValues = [...new Set(desired.map((row) => row.value))];
      if (legislatorIds.length === 0 && desiredValues.length === 0) {
        return [];
      }
      const rows = await db
        .select({
          legislatorId: legislatorIdentifiers.legislatorId,
          scheme: legislatorIdentifiers.scheme,
          value: legislatorIdentifiers.value,
        })
        .from(legislatorIdentifiers)
        .where(
          or(
            inArray(legislatorIdentifiers.legislatorId, [...legislatorIds]),
            inArray(legislatorIdentifiers.value, desiredValues),
          ),
        );
      const wanted = new Set(legislatorIds);
      const desiredPairs = new Set(desired.map((row) => JSON.stringify([row.scheme, row.value])));
      return rows.filter(
        (row) =>
          wanted.has(row.legislatorId) || desiredPairs.has(JSON.stringify([row.scheme, row.value])),
      );
    },
  };
  return Object.freeze(reader);
}
