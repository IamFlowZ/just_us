import { bills, votePositions, votes } from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadSenateVote } from './load-senate-vote.js';
import type { SenateVoteRecord } from './map-roll-call-vote.js';
import { ensureCongressSession } from './support/congress-session.js';
import { contentSha256 } from './support/content-hash.js';
import { insertFederalLegislators } from './testing/database-fixtures.js';
import { fixtureRecord, fixtureRollCall } from './testing/fixture-votes.js';

describe('loadSenateVote: bill links and documents', () => {
  const testDatabase = useTestDatabase();
  let sessionId = '';
  let lisMap: ReadonlyMap<string, string> = new Map();

  async function storedVote(sourceId: string): Promise<typeof votes.$inferSelect | undefined> {
    const [row] = await testDatabase.db.select().from(votes).where(eq(votes.sourceId, sourceId));
    return row;
  }

  beforeEach(async () => {
    sessionId = await ensureCongressSession(testDatabase.db, 119);
    const legislators = await insertFederalLegislators(testDatabase.db);
    lisMap = new Map([
      ['S391', legislators.get('Y000064') ?? ''],
      ['S429', legislators.get('B001299') ?? ''],
    ]);
  });

  it('244: links H.Con.Res. 89 through a new partial bill and stores both Indiana positions', async () => {
    const loaded = await withDeletesForbidden(testDatabase.pool, ['votes', 'vote_positions'], () =>
      loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 244, lisMap), sessionId),
    );
    expect(loaded).toEqual({
      outcome: 'inserted',
      billsCreated: 1,
      positions: { inserted: 2, updated: 0, unchanged: 0, restored: 0, removed: 0 },
    });
    const vote = await storedVote('119-2-00244');
    const [bill] = await testDatabase.db.select().from(bills);
    expect(bill).toMatchObject({
      sourceId: '119-hconres-89',
      source: 'congress_gov',
      detailFetchedAt: null,
    });
    expect(vote).toMatchObject({
      billId: bill?.id,
      sessionId,
      source: 'senate_gov',
      removedAt: null,
    });
    const positions = await testDatabase.db
      .select()
      .from(votePositions)
      .where(eq(votePositions.voteId, vote?.id ?? ''))
      .orderBy(asc(votePositions.voterKey));
    expect(
      positions.map((position) => [position.voterKey, position.legislatorId, position.option]),
    ).toEqual([
      ['S391', lisMap.get('S391'), 'no'],
      ['S429', lisMap.get('S429'), 'no'],
    ]);
  });

  it('keeps content_sha256 reproducible from raw after the jsonb round trip', async () => {
    await loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 244, lisMap), sessionId);
    const vote = await storedVote('119-2-00244');
    expect(vote?.contentSha256).toBe(contentSha256(fixtureRollCall(119, 2, 244)));
    expect(contentSha256(vote?.raw)).toBe(vote?.contentSha256);
  });

  it('241: a nomination is stored with bill_id null', async () => {
    const loaded = await loadSenateVote(
      testDatabase.db,
      fixtureRecord(119, 2, 241, lisMap),
      sessionId,
    );
    expect(loaded.billsCreated).toBe(0);
    const vote = await storedVote('119-2-00241');
    expect(vote).toMatchObject({ billId: null, documentType: 'PN', documentNumber: '999-1' });
    expect(loaded.positions.inserted).toBe(2);
    expect(await testDatabase.db.select().from(bills)).toEqual([]);
  });

  it('225: an en bloc vote keeps all 74 documents and links no bill', async () => {
    await loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 225, lisMap), sessionId);
    const vote = await storedVote('119-2-00225');
    expect(vote?.billId).toBeNull();
    expect(vote?.documents).toHaveLength(74);
    expect(vote?.documents[0]).toEqual({
      type: 'PN',
      number: '730-11',
      title: 'John Breslow, of Arizona, to be Ambassador to the Republic of Cyprus',
    });
  });

  it('242: an amendment vote links S. 4668, created with its display identifier as title', async () => {
    await loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 242, lisMap), sessionId);
    const [bill] = await testDatabase.db.select().from(bills);
    expect(bill).toMatchObject({
      sourceId: '119-s-4668',
      title: 'S. 4668',
      chamber: 'senate',
      officialTitle: null,
    });
    expect((await storedVote('119-2-00242'))?.billId).toBe(bill?.id);
  });

  it('an en bloc vote on several bills creates a partial row for every bill-type document', async () => {
    const record = fixtureRecord(119, 2, 225, lisMap);
    const [first] = record.vote.documents;
    const billVote: SenateVoteRecord = {
      ...record,
      billLink: {
        key: { congress: 119, type: 's', number: 100 },
        via: 'document',
        title: 'S. 100',
        officialTitle: null,
      },
      otherBills: [
        { key: { congress: 119, type: 'hr', number: 200 }, title: 'H.R. 200', officialTitle: null },
        {
          key: { congress: 119, type: 'sres', number: 300 },
          title: 'S.Res. 300',
          officialTitle: null,
        },
      ],
    };
    expect(first?.type).toBe('PN');
    const loaded = await loadSenateVote(testDatabase.db, billVote, sessionId);
    expect(loaded.billsCreated).toBe(3);
    const stored = await testDatabase.db.select().from(bills);
    expect(stored.map((bill) => bill.sourceId).toSorted()).toEqual([
      '119-hr-200',
      '119-s-100',
      '119-sres-300',
    ]);
    expect((await storedVote('119-2-00225'))?.billId).toBe(
      stored.find((bill) => bill.sourceId === '119-s-100')?.id,
    );
  });

  it('two loads on one bill share the partial row; an existing bill is only linked', async () => {
    await loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 244, lisMap), sessionId);
    const second = await loadSenateVote(
      testDatabase.db,
      fixtureRecord(119, 2, 244, lisMap),
      sessionId,
    );
    expect(second.billsCreated).toBe(0);
    expect(await testDatabase.db.select().from(bills)).toHaveLength(1);
  });
});
