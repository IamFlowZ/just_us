import { bills, legislativeSessions, notRemoved, votePositions, votes } from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadSenateVote } from './load-senate-vote.js';
import type { SenateVoteRecord } from './map-roll-call-vote.js';
import { ensureCongressSession } from './support/congress-session.js';
import { insertFederalLegislators } from './testing/database-fixtures.js';
import { fixtureRecord } from './testing/fixture-votes.js';

const REMOVABLE_TABLES = ['votes', 'vote_positions'] as const;

describe('loadSenateVote: reloads, corrections and soft deletes', () => {
  const testDatabase = useTestDatabase();
  let sessionId = '';
  let lisMap: ReadonlyMap<string, string> = new Map();

  async function storedVote(): Promise<typeof votes.$inferSelect | undefined> {
    const [row] = await testDatabase.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-00244'));
    return row;
  }

  async function positionsOf(voteId: string): Promise<(typeof votePositions.$inferSelect)[]> {
    return testDatabase.db
      .select()
      .from(votePositions)
      .where(eq(votePositions.voteId, voteId))
      .orderBy(asc(votePositions.voterKey));
  }

  beforeEach(async () => {
    sessionId = await ensureCongressSession(testDatabase.db, 119);
    const legislators = await insertFederalLegislators(testDatabase.db);
    lisMap = new Map([
      ['S391', legislators.get('Y000064') ?? ''],
      ['S429', legislators.get('B001299') ?? ''],
    ]);
  });

  it('a reload of the same record writes nothing and keeps every id', async () => {
    await loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 244, lisMap), sessionId);
    const before = await storedVote();
    const positionsBefore = await positionsOf(before?.id ?? '');
    const reloaded = await withDeletesForbidden(testDatabase.pool, REMOVABLE_TABLES, () =>
      loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 244, lisMap), sessionId),
    );
    expect(reloaded).toEqual({
      outcome: 'unchanged',
      billsCreated: 0,
      positions: { inserted: 0, updated: 0, unchanged: 2, restored: 0, removed: 0 },
    });
    expect(await storedVote()).toEqual(before);
    expect(await positionsOf(before?.id ?? '')).toEqual(positionsBefore);
  });

  it('a corrected record updates in place; a vanished position is marked removed and restored when it returns', async () => {
    const full = fixtureRecord(119, 2, 244, lisMap);
    await loadSenateVote(testDatabase.db, full, sessionId);
    const original = await storedVote();
    const withoutBanks: SenateVoteRecord = {
      ...full,
      vote: {
        ...full.vote,
        contentSha256: 'corrected',
        result: 'Concurrent Resolution Rejected (corrected)',
      },
      positions: full.positions.filter((position) => position.voterKey !== 'S429'),
    };
    const corrected = await withDeletesForbidden(testDatabase.pool, REMOVABLE_TABLES, () =>
      loadSenateVote(testDatabase.db, withoutBanks, sessionId),
    );
    expect(corrected).toEqual({
      outcome: 'updated',
      billsCreated: 0,
      positions: { inserted: 0, updated: 0, unchanged: 1, restored: 0, removed: 1 },
    });
    const updated = await storedVote();
    expect(updated?.id).toBe(original?.id);
    expect(updated?.result).toBe('Concurrent Resolution Rejected (corrected)');
    const removed = await testDatabase.db
      .select()
      .from(votePositions)
      .where(and(eq(votePositions.voteId, original?.id ?? ''), isNotNull(votePositions.removedAt)));
    expect(removed.map((position) => position.voterKey)).toEqual(['S429']);

    const restored = await loadSenateVote(testDatabase.db, full, sessionId);
    expect(restored.positions).toEqual({
      inserted: 0,
      updated: 0,
      unchanged: 1,
      restored: 1,
      removed: 0,
    });
    const live = await testDatabase.db
      .select()
      .from(votePositions)
      .where(and(eq(votePositions.voteId, original?.id ?? ''), notRemoved(votePositions)));
    expect(live.map((position) => position.voterKey).toSorted()).toEqual(['S391', 'S429']);
    expect(live.find((position) => position.voterKey === 'S429')?.id).toBe(removed[0]?.id);
  });

  it('keeps unresolved Indiana voters with legislator_id null', async () => {
    await loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 244, new Map()), sessionId);
    const vote = await storedVote();
    expect((await positionsOf(vote?.id ?? '')).map((position) => position.legislatorId)).toEqual([
      null,
      null,
    ]);
  });

  it('attaches a bill of another Congress to that Congress’s session row', async () => {
    const full = fixtureRecord(119, 2, 244, lisMap);
    const otherCongress: SenateVoteRecord = {
      ...full,
      billLink:
        full.billLink === null
          ? null
          : { ...full.billLink, key: { ...full.billLink.key, congress: 118 } },
    };
    await loadSenateVote(testDatabase.db, otherCongress, sessionId);
    const [bill] = await testDatabase.db.select().from(bills);
    const [session118] = await testDatabase.db
      .select()
      .from(legislativeSessions)
      .where(eq(legislativeSessions.identifier, '118'));
    expect(bill).toMatchObject({ sourceId: '118-hconres-89', sessionId: session118?.id });
  });
});
