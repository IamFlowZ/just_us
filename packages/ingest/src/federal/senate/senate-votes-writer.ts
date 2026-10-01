import {
  type Database,
  type LoadOutcomeCounts,
  legislatorIdentifiers,
  markRowsRemoved,
  type SourceSystem,
  type UpsertOutcomeCounts,
  upsertByNaturalKey,
  votes,
} from '@just-us/db';
import type { IdentifierWritePlan } from '../../crosswalk/plan-identifier-writes.js';
import { type LoadedSenateVote, loadSenateVote } from './load-senate-vote.js';
import type { SenateVoteRecord } from './map-roll-call-vote.js';
import type { KnownSenateVote } from './plan-vote-fetches.js';
import { relinkSenatePositions } from './relink-senate-positions.js';
import type { SenateVoteScope } from './senate-votes-reader.js';

/** votes.source of every Senate roll call: the first condition of the removal scope. */
const SENATE_VOTE_SOURCE = 'senate_gov' as const satisfies SourceSystem;

/** A full pass's removal: the scope's live Senate votes that the menu no longer lists. */
export interface VanishedSenateVotes {
  /** The same scope the known votes were read from. */
  readonly scope: SenateVoteScope;
  /** votes.source_id of every menu entry, secret-session entries included: these stay live. */
  readonly keepSourceIds: readonly string[];
  /** The plan's known votes missing from the menu, as source ids: what the dry run reports. */
  readonly expectedSourceIds: readonly string[];
}

/** The writes of the Senate step; the dry-run implementation writes nothing. */
export interface SenateVotesWriter {
  /**
   * Crosswalk: upsertByNaturalKey(legislator_identifiers, writes, conflict (legislator_id,
   * scheme), managed ['value']) in one transaction.
   */
  readonly applyIdentifierPlan: (plan: IdentifierWritePlan) => Promise<UpsertOutcomeCounts>;
  /** One transaction: partial bill, vote upsert, position set. */
  readonly loadVote: (
    record: SenateVoteRecord,
    sessionId: string,
    known: KnownSenateVote | undefined,
  ) => Promise<LoadedSenateVote>;
  /**
   * Full pass: marks removed (never deletes) every live Senate vote of the scope whose source_id
   * is not in `keepSourceIds`, and returns the source ids it marked. Their positions are left as
   * they are: readers hide them through the removed vote, and a vote that returns (restored by
   * the loader's upsert) comes back whole.
   */
  readonly markVanishedVotes: (vanished: VanishedSenateVotes) => Promise<readonly string[]>;
  /** relinkSenatePositions; the number of rows changed. */
  readonly relinkPositions: (scope: SenateVoteScope) => Promise<number>;
}

const NO_POSITION_CHANGES: LoadOutcomeCounts = {
  inserted: 0,
  updated: 0,
  unchanged: 0,
  restored: 0,
  removed: 0,
};

/** Writes through the M1-02 loader primitives. */
export function createDatabaseSenateVotesWriter(db: Database): SenateVotesWriter {
  const writer: SenateVotesWriter = {
    applyIdentifierPlan: (plan) =>
      upsertByNaturalKey(
        db,
        legislatorIdentifiers,
        plan.writes.map((write) => ({
          legislatorId: write.legislatorId,
          scheme: write.scheme,
          value: write.value,
        })),
        {
          conflictTarget: [legislatorIdentifiers.legislatorId, legislatorIdentifiers.scheme],
          managedColumns: ['value'],
        },
      ),
    loadVote: (record, sessionId) => loadSenateVote(db, record, sessionId),
    markVanishedVotes: async ({ scope, keepSourceIds }) => {
      // One UPDATE, so atomic on its own. The kept votes were each committed in their own
      // transaction (one per vote), so there is no run transaction to join; the marked and the
      // kept sets are disjoint by construction, and the caller's ingest lock serializes writers.
      // The scope includes the session row (a foreign key) so no other Congress is ever covered.
      const { removedKeys } = await markRowsRemoved(db, {
        table: votes,
        scope: [
          { column: votes.source, value: SENATE_VOTE_SOURCE },
          { column: votes.sessionId, value: scope.sessionId },
          { column: votes.congressSession, value: scope.congressSession },
        ],
        keyColumn: votes.sourceId,
        keepKeys: keepSourceIds,
      });
      return removedKeys;
    },
    relinkPositions: (scope) => relinkSenatePositions(db, scope),
  };
  return Object.freeze(writer);
}

/**
 * Writes nothing and answers what would happen: identifiers from the plan; a vote is 'inserted'
 * when unknown and 'updated' otherwise (the step only loads votes whose hash differs); vanished
 * votes are the plan's expected ones; no bill is reported created and no position counted;
 * relinks 0.
 */
export function createDryRunSenateVotesWriter(): SenateVotesWriter {
  const writer: SenateVotesWriter = {
    applyIdentifierPlan: (plan) =>
      Promise.resolve({
        inserted: plan.newRows,
        updated: plan.writes.length - plan.newRows,
        unchanged: 0,
        restored: 0,
      }),
    loadVote: (_record, _sessionId, known) =>
      Promise.resolve({
        outcome: known === undefined ? 'inserted' : 'updated',
        billsCreated: 0,
        positions: NO_POSITION_CHANGES,
      }),
    markVanishedVotes: ({ expectedSourceIds }) => Promise.resolve(expectedSourceIds),
    relinkPositions: () => Promise.resolve(0),
  };
  return Object.freeze(writer);
}
