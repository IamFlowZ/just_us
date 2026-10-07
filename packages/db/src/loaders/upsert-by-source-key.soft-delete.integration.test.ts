/**
 * `upsertBySourceKey` under design rule 6 (M1-10 design §3.8, §4.3, §8.2): upserting a key asserts
 * that the row is present in its source, so a removed vote the call touches is restored in place.
 * Every case runs inside `withDeletesForbidden`.
 */
import { and, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { DatabaseExecutor } from '../client.js';
import { isRemovableTable, notRemoved } from '../removable-table.js';
import type { SourceSystem } from '../schema/enums.js';
import { bills, legislativeSessions } from '../schema/legislation.js';
import { type LegislatorInsert, legislators } from '../schema/people.js';
import { type VoteInsert, votePositions, votes } from '../schema/votes.js';
import { withDeletesForbidden } from '../testing/forbid-deletes.js';
import { createRecordingDatabase } from '../testing/recording-database.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { markRowsRemoved } from './mark-rows-removed.js';
import { replaceChildSet } from './replace-child-set.js';
import { type SourceKeyFields, upsertBySourceKey } from './upsert-by-source-key.js';
import { countUpsertOutcomes } from './upsert-outcome.js';

/** The tables these tests write; a DELETE on any of them fails the test. */
const SOFT_DELETED_TABLES = ['votes', 'vote_positions'];
/** The vote columns `voteRow` rows carry, owned on conflict. */
const VOTE_MANAGED_COLUMNS = ['question', 'result', 'votedOn'] as const;
const LEGISLATOR_MANAGED_COLUMNS = ['level', 'slug', 'displayName'] as const;
/** Long enough for `now()` to move between two transactions. */
const CLOCK_TICK_MILLIS = 5;

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, CLOCK_TICK_MILLIS));
}

describe('upsertBySourceKey: soft deletes (design rule 6)', () => {
  const testDatabase = useTestDatabase();

  function forbidDeletes<T>(run: () => Promise<T>): Promise<T> {
    return withDeletesForbidden(testDatabase.pool, SOFT_DELETED_TABLES, run);
  }

  async function createSessionAndBill(): Promise<{
    readonly sessionId: string;
    readonly billId: string;
  }> {
    const sessionId = singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'state', identifier: '2026', name: '2026 Regular Session' })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
    const billId = singleRow(
      await testDatabase.db
        .insert(bills)
        .values({
          level: 'state',
          source: 'openstates',
          sourceId: 'ocd-bill/1001',
          sessionId,
          chamber: 'house',
          billType: 'hb',
          number: 1001,
          identifier: 'HB 1001',
          slug: 'hb-1001-2026',
          title: 'Budget',
        })
        .returning({ id: bills.id }),
      'bill',
    ).id;
    return { sessionId, billId };
  }

  function voteRow(
    sessionId: string,
    billId: string,
    sourceId: string,
    overrides: Partial<VoteInsert> & { readonly source?: SourceSystem } = {},
  ): VoteInsert & SourceKeyFields {
    return {
      level: 'state',
      chamber: 'house',
      source: 'openstates',
      sourceId,
      sessionId,
      billId,
      votedOn: '2026-02-10',
      question: `HB 1001 - ${sourceId} - 3rd Reading`,
      result: 'pass',
      ...overrides,
    };
  }

  /** M1-06's recipe, step 1: the bill's Open States votes missing from the incoming set. */
  function markVanishedVotes(
    executor: DatabaseExecutor,
    billId: string,
    keepSourceIds: ReadonlyArray<string>,
  ) {
    return markRowsRemoved(executor, {
      table: votes,
      scope: [
        { column: votes.source, value: 'openstates' },
        { column: votes.billId, value: billId },
      ],
      keyColumn: votes.sourceId,
      keepKeys: keepSourceIds,
    });
  }

  async function storedVote(sourceId: string) {
    return singleRow(
      await testDatabase.db
        .select({ ...getTableColumns(votes), xmin: sql<string>`xmin::text` })
        .from(votes)
        .where(eq(votes.sourceId, sourceId)),
      `vote ${sourceId}`,
    );
  }

  /** M1-07's position query: live positions under live votes. */
  async function livePositionVoterKeys(voteSourceId: string): Promise<ReadonlyArray<string>> {
    const rows = await testDatabase.db
      .select({ voterKey: votePositions.voterKey })
      .from(votePositions)
      .innerJoin(votes, and(eq(votes.id, votePositions.voteId), notRemoved(votes)))
      .where(and(eq(votes.sourceId, voteSourceId), notRemoved(votePositions)))
      .orderBy(votePositions.voterKey);
    return rows.map((row) => row.voterKey);
  }

  it('1. a vote marked removed and upserted again is restored with the same id; its positions come back with it', async () => {
    const { sessionId, billId } = await createSessionAndBill();
    const { db } = testDatabase;
    const [inserted] = await forbidDeletes(async () => {
      const upserted = await upsertBySourceKey(
        db,
        votes,
        [voteRow(sessionId, billId, 'V1'), voteRow(sessionId, billId, 'V2')],
        { managedColumns: VOTE_MANAGED_COLUMNS },
      );
      const v2 = upserted[1];
      if (v2 === undefined) {
        throw new Error('V2 was not upserted');
      }
      await replaceChildSet(db, {
        table: votePositions,
        parentColumn: votePositions.voteId,
        childKeyColumn: votePositions.voterKey,
        parentId: v2.id,
        rows: [
          {
            voteId: v2.id,
            voterKey: 'ocd-person/a',
            voterName: 'A',
            option: 'yes',
            rawOption: 'Yea',
          },
          {
            voteId: v2.id,
            voterKey: 'ocd-person/b',
            voterName: 'B',
            option: 'no',
            rawOption: 'Nay',
          },
        ],
        managedColumns: ['voterName', 'option', 'rawOption'],
      });
      await markVanishedVotes(db, billId, ['V1']);
      return upserted.filter((row) => row.sourceId === 'V2');
    });
    const removed = await storedVote('V2');
    const positionsBefore = await testDatabase.db
      .select({ ...getTableColumns(votePositions), xmin: sql<string>`xmin::text` })
      .from(votePositions)
      .orderBy(votePositions.voterKey);
    expect(removed.removedAt).toBeInstanceOf(Date);
    expect(await livePositionVoterKeys('V2')).toEqual([]);
    await tick();

    // The vote is back, with corrected motion text: restored takes precedence over updated.
    const [restored] = await forbidDeletes(() =>
      upsertBySourceKey(
        db,
        votes,
        [voteRow(sessionId, billId, 'V2', { question: 'HB 1001 - V2 - 3rd Reading (corrected)' })],
        { managedColumns: VOTE_MANAGED_COLUMNS },
      ),
    );

    expect(restored).toEqual({
      id: inserted?.id,
      source: 'openstates',
      sourceId: 'V2',
      outcome: 'restored',
    });
    const after = await storedVote('V2');
    expect(after.removedAt).toBeNull();
    expect(after.question).toBe('HB 1001 - V2 - 3rd Reading (corrected)');
    expect(after.updatedAt.getTime()).toBeGreaterThan(removed.updatedAt.getTime());
    // The positions were never touched, and readers see them again through the vote.
    const positionsAfter = await testDatabase.db
      .select({ ...getTableColumns(votePositions), xmin: sql<string>`xmin::text` })
      .from(votePositions)
      .orderBy(votePositions.voterKey);
    expect(positionsAfter).toEqual(positionsBefore);
    expect(await livePositionVoterKeys('V2')).toEqual(['ocd-person/a', 'ocd-person/b']);
  });

  it('2. an unchanged payload still restores; in insert-only mode the vote is restored and its columns stay as stored', async () => {
    const { sessionId, billId } = await createSessionAndBill();
    const { db } = testDatabase;
    const rows = [voteRow(sessionId, billId, 'V1'), voteRow(sessionId, billId, 'V2')];
    await forbidDeletes(async () => {
      await upsertBySourceKey(db, votes, rows, { managedColumns: VOTE_MANAGED_COLUMNS });
      await markVanishedVotes(db, billId, []);
    });
    const removedV2 = await storedVote('V2');

    const [unchangedPayload, insertOnly] = await forbidDeletes(async () => [
      await upsertBySourceKey(db, votes, [voteRow(sessionId, billId, 'V1')], {
        managedColumns: VOTE_MANAGED_COLUMNS,
      }),
      await upsertBySourceKey(
        db,
        votes,
        [voteRow(sessionId, billId, 'V2', { question: 'Would overwrite', result: 'fail' })],
        { managedColumns: [] },
      ),
    ]);

    expect(unchangedPayload?.map((row) => row.outcome)).toEqual(['restored']);
    expect(insertOnly?.map((row) => row.outcome)).toEqual(['restored']);
    const restoredV2 = await storedVote('V2');
    expect(restoredV2).toMatchObject({
      id: removedV2.id,
      question: removedV2.question,
      result: removedV2.result,
      removedAt: null,
    });
    // Restored once; the next identical run is a no-op.
    const [again] = await forbidDeletes(() =>
      upsertBySourceKey(db, votes, [voteRow(sessionId, billId, 'V2')], { managedColumns: [] }),
    );
    expect(again?.outcome).toBe('unchanged');
    expect(await storedVote('V2')).toEqual(restoredV2);
  });

  it('3. a mixed batch across chunks and two sources reports every outcome in input order', async () => {
    const { sessionId, billId } = await createSessionAndBill();
    const { db } = testDatabase;
    const senate = { source: 'senate_gov', level: 'federal', chamber: 'senate' } as const;
    const first = await forbidDeletes(async () => {
      const upserted = await upsertBySourceKey(
        db,
        votes,
        [
          voteRow(sessionId, billId, 'V1'),
          voteRow(sessionId, billId, 'V2'),
          voteRow(sessionId, billId, 'V3'),
          voteRow(sessionId, billId, 'S1', senate),
          voteRow(sessionId, billId, 'S2', senate),
        ],
        { managedColumns: VOTE_MANAGED_COLUMNS, maxRowsPerStatement: 2 },
      );
      await markVanishedVotes(db, billId, ['V1']);
      await markRowsRemoved(db, {
        table: votes,
        scope: [
          { column: votes.source, value: 'senate_gov' },
          { column: votes.sessionId, value: sessionId },
        ],
        keyColumn: votes.sourceId,
        keepKeys: ['S1'],
      });
      return upserted;
    });

    const mixed = await forbidDeletes(() =>
      upsertBySourceKey(
        db,
        votes,
        [
          voteRow(sessionId, billId, 'S2', senate),
          voteRow(sessionId, billId, 'V9'),
          voteRow(sessionId, billId, 'V2', { result: 'fail' }),
          voteRow(sessionId, billId, 'S1', { ...senate, result: 'fail' }),
          voteRow(sessionId, billId, 'V1'),
          voteRow(sessionId, billId, 'V3'),
        ],
        { managedColumns: VOTE_MANAGED_COLUMNS, maxRowsPerStatement: 2 },
      ),
    );

    expect(mixed.map(({ sourceId, outcome }) => `${sourceId}:${outcome}`)).toEqual([
      'S2:restored',
      'V9:inserted',
      'V2:restored',
      'S1:updated',
      'V1:unchanged',
      'V3:restored',
    ]);
    expect(countUpsertOutcomes(mixed)).toEqual({
      inserted: 1,
      updated: 1,
      unchanged: 1,
      restored: 3,
    });
    const firstIds = new Map(first.map((row) => [row.sourceId, row.id]));
    for (const row of mixed.filter(({ sourceId }) => sourceId !== 'V9')) {
      expect(row.id, row.sourceId).toBe(firstIds.get(row.sourceId));
    }
    // Every vote of the batch is live again.
    const liveVotes = await testDatabase.db
      .select({ sourceId: votes.sourceId })
      .from(votes)
      .where(and(inArray(votes.sourceId, ['V1', 'V2', 'V3', 'V9', 'S1', 'S2']), notRemoved(votes)));
    expect(liveVotes).toHaveLength(6);
  });

  it('4. a table that is not removable never reports restored and runs no extra statement', async () => {
    const legislator = (sourceId: string, overrides: Partial<LegislatorInsert> = {}) => ({
      level: 'federal' as const,
      source: 'congress_gov' as const,
      sourceId,
      slug: `member-${sourceId.toLowerCase()}`,
      displayName: `Member ${sourceId}`,
      ...overrides,
    });
    const recording = createRecordingDatabase(testDatabase.pool);
    expect(isRemovableTable(legislators)).toBe(false);

    const first = await upsertBySourceKey(
      recording.db,
      legislators,
      [legislator('A001'), legislator('B002')],
      { managedColumns: LEGISLATOR_MANAGED_COLUMNS },
    );
    const legislatorSelects = recording.statements().filter((text) => /^select/i.test(text));
    const second = await upsertBySourceKey(
      testDatabase.db,
      legislators,
      [legislator('B002', { displayName: 'Renamed' }), legislator('C003'), legislator('A001')],
      { managedColumns: LEGISLATOR_MANAGED_COLUMNS },
    );

    expect(first.map((row) => row.outcome)).toEqual(['inserted', 'inserted']);
    expect(second.map(({ sourceId, outcome }) => [sourceId, outcome])).toEqual([
      ['B002', 'updated'],
      ['C003', 'inserted'],
      ['A001', 'unchanged'],
    ]);
    // No pre-read: an all-new batch on a non-removable table runs no SELECT at all.
    expect(legislatorSelects).toEqual([]);

    // The same all-new batch shape on votes runs exactly one: the removed-key pre-read.
    const { sessionId, billId } = await createSessionAndBill();
    const voteRecording = createRecordingDatabase(testDatabase.pool);
    await upsertBySourceKey(
      voteRecording.db,
      votes,
      [voteRow(sessionId, billId, 'V1'), voteRow(sessionId, billId, 'V2')],
      { managedColumns: VOTE_MANAGED_COLUMNS },
    );
    const voteSelects = voteRecording.statements().filter((text) => /^select/i.test(text));
    expect(voteSelects).toHaveLength(1);
    expect(voteSelects[0]).toContain('"removed_at" is not null');
  });
});
