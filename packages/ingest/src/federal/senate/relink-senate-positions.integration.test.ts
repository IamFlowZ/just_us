import { legislatorIdentifiers, votePositions, votes } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadSenateVote } from './load-senate-vote.js';
import { mapRollCallVote } from './map-roll-call-vote.js';
import { relinkSenatePositions } from './relink-senate-positions.js';
import { rollCallVoteUrl } from './senate-gov-urls.js';
import { ensureCongressSession } from './support/congress-session.js';
import { insertFederalLegislators, insertLisIdentifiers } from './testing/database-fixtures.js';
import { fixtureRollCall } from './testing/fixture-votes.js';

describe('relinkSenatePositions', () => {
  const testDatabase = useTestDatabase();
  let sessionId = '';
  let youngId = '';
  let banksId = '';
  let carsonId = '';

  async function loadWithoutIdentifiers(voteNumber: number): Promise<void> {
    await loadSenateVote(
      testDatabase.db,
      mapRollCallVote(fixtureRollCall(119, 2, voteNumber), {
        congress: 119,
        session: 2,
        voteNumber,
        sourceUrl: rollCallVoteUrl(119, 2, voteNumber).href,
        legislatorIdByLisId: new Map(),
        trackedStateCode: 'IN',
      }),
      sessionId,
    );
  }

  async function links(): Promise<readonly (readonly [string, string, string | null])[]> {
    const rows = await testDatabase.db
      .select({
        sourceId: votes.sourceId,
        voterKey: votePositions.voterKey,
        legislatorId: votePositions.legislatorId,
      })
      .from(votePositions)
      .innerJoin(votes, eq(votes.id, votePositions.voteId))
      .orderBy(asc(votes.sourceId), asc(votePositions.voterKey));
    return rows.map((row) => [row.sourceId, row.voterKey, row.legislatorId] as const);
  }

  beforeEach(async () => {
    sessionId = await ensureCongressSession(testDatabase.db, 119);
    const legislators = await insertFederalLegislators(testDatabase.db);
    youngId = legislators.get('Y000064') ?? '';
    banksId = legislators.get('B001299') ?? '';
    carsonId = legislators.get('C001072') ?? '';
    await loadWithoutIdentifiers(244);
    await loadWithoutIdentifiers(241);
  });

  it('links positions loaded before the identifiers existed, then is a no-op', async () => {
    expect((await links()).every(([, , legislatorId]) => legislatorId === null)).toBe(true);
    await insertLisIdentifiers(testDatabase.db, [
      ['S391', youngId],
      ['S429', banksId],
    ]);
    expect(await relinkSenatePositions(testDatabase.db, { sessionId, congressSession: 2 })).toBe(4);
    expect(await links()).toEqual([
      ['119-2-00241', 'S391', youngId],
      ['119-2-00241', 'S429', banksId],
      ['119-2-00244', 'S391', youngId],
      ['119-2-00244', 'S429', banksId],
    ]);
    expect(await relinkSenatePositions(testDatabase.db, { sessionId, congressSession: 2 })).toBe(0);
  });

  it('moves positions when an identifier is corrected, and unlinks when it disappears', async () => {
    await insertLisIdentifiers(testDatabase.db, [['S391', youngId]]);
    await relinkSenatePositions(testDatabase.db, { sessionId, congressSession: 2 });
    await testDatabase.db
      .update(legislatorIdentifiers)
      .set({ legislatorId: carsonId })
      .where(and(eq(legislatorIdentifiers.scheme, 'lis'), eq(legislatorIdentifiers.value, 'S391')));
    expect(await relinkSenatePositions(testDatabase.db, { sessionId, congressSession: 2 })).toBe(2);
    expect(
      (await links()).filter(([, voterKey]) => voterKey === 'S391').map(([, , id]) => id),
    ).toEqual([carsonId, carsonId]);
  });

  it('touches only live positions of live votes in the scope', async () => {
    await testDatabase.db.execute(
      sql`update votes set removed_at = now() where source_id = '119-2-00241'`,
    );
    await insertLisIdentifiers(testDatabase.db, [['S391', youngId]]);
    expect(await relinkSenatePositions(testDatabase.db, { sessionId, congressSession: 2 })).toBe(1);
    expect(await relinkSenatePositions(testDatabase.db, { sessionId, congressSession: 1 })).toBe(0);
    expect(await links()).toEqual([
      ['119-2-00241', 'S391', null],
      ['119-2-00241', 'S429', null],
      ['119-2-00244', 'S391', youngId],
      ['119-2-00244', 'S429', null],
    ]);
  });
});
