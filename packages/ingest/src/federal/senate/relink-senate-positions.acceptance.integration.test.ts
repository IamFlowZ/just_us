/**
 * Independent acceptance tests for `relinkSenatePositions` (design §3.10/§4.5): positions loaded
 * before a legislator's 'lis' identifier existed resolve once it is added; a LIS id reassigned to a
 * different legislator (the attack list's "crosswalk conflicts" scenario, expressed at the position
 * level) moves the position on the next relink; a second relink with nothing changed touches
 * nothing. Independent of relink-senate-positions.integration.test.ts.
 */
import { legislatorIdentifiers, votePositions, votes } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadSenateVote } from './load-senate-vote.js';
import { relinkSenatePositions } from './relink-senate-positions.js';
import { ensureCongressSession } from './support/congress-session.js';
import { insertFederalLegislators, insertLisIdentifiers } from './testing/database-fixtures.js';
import { fixtureRecord } from './testing/fixture-votes.js';

describe('relinkSenatePositions: acceptance', () => {
  const testDatabase = useTestDatabase();
  let sessionId = '';
  let youngId = '';
  let banksId = '';

  beforeEach(async () => {
    sessionId = await ensureCongressSession(testDatabase.db, 119);
    const legislators = await insertFederalLegislators(testDatabase.db);
    youngId = legislators.get('Y000064') ?? '';
    banksId = legislators.get('B001299') ?? '';
  });

  async function positionsFor(
    sourceId: string,
  ): Promise<readonly (typeof votePositions.$inferSelect)[]> {
    const [vote] = await testDatabase.db.select().from(votes).where(eq(votes.sourceId, sourceId));
    return testDatabase.db
      .select()
      .from(votePositions)
      .where(eq(votePositions.voteId, vote?.id ?? ''));
  }

  it('a position loaded before any lis identifier existed resolves once the crosswalk adds one', async () => {
    // Load with an EMPTY lis map, exactly as a fresh database would (before the crosswalk runs):
    // both Indiana positions are stored with legislator_id null.
    await loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 244, new Map()), sessionId);
    const before = await positionsFor('119-2-00244');
    expect(before.every((position) => position.legislatorId === null)).toBe(true);

    await insertLisIdentifiers(testDatabase.db, [
      ['S391', youngId],
      ['S429', banksId],
    ]);
    const changed = await relinkSenatePositions(testDatabase.db, { sessionId, congressSession: 2 });
    expect(changed).toBe(2);

    const after = await positionsFor('119-2-00244');
    const byKey = new Map(after.map((position) => [position.voterKey, position.legislatorId]));
    expect(byKey.get('S391')).toBe(youngId);
    expect(byKey.get('S429')).toBe(banksId);
  });

  it('attack: a LIS id reassigned to a different legislator moves the position on the next relink', async () => {
    await insertLisIdentifiers(testDatabase.db, [['S391', youngId]]);
    await loadSenateVote(
      testDatabase.db,
      fixtureRecord(119, 2, 244, new Map([['S391', youngId]])),
      sessionId,
    );
    const initial = await positionsFor('119-2-00244');
    expect(initial.find((position) => position.voterKey === 'S391')?.legislatorId).toBe(youngId);

    // Simulate a corrected crosswalk: S391 is repointed from Young to Banks (e.g. a data-entry fix
    // upstream). The identifier row's value stays 'S391'; only legislator_id changes.
    await testDatabase.db
      .update(legislatorIdentifiers)
      .set({ legislatorId: banksId })
      .where(eq(legislatorIdentifiers.value, 'S391'));

    const changed = await relinkSenatePositions(testDatabase.db, { sessionId, congressSession: 2 });
    expect(changed).toBe(1);
    const after = await positionsFor('119-2-00244');
    expect(after.find((position) => position.voterKey === 'S391')?.legislatorId).toBe(banksId);
    // The position's own id is unchanged: this is a relink in place, not a delete-and-reinsert.
    expect(after.find((position) => position.voterKey === 'S391')?.id).toBe(
      initial.find((position) => position.voterKey === 'S391')?.id,
    );
  });

  it('a second relink with nothing to change touches zero rows', async () => {
    await insertLisIdentifiers(testDatabase.db, [
      ['S391', youngId],
      ['S429', banksId],
    ]);
    await loadSenateVote(
      testDatabase.db,
      fixtureRecord(
        119,
        2,
        244,
        new Map([
          ['S391', youngId],
          ['S429', banksId],
        ]),
      ),
      sessionId,
    );
    const first = await relinkSenatePositions(testDatabase.db, { sessionId, congressSession: 2 });
    const second = await relinkSenatePositions(testDatabase.db, { sessionId, congressSession: 2 });
    expect(first).toBe(0); // already linked correctly at load time
    expect(second).toBe(0);
  });

  it("relink is scoped to (sessionId, congressSession): it never touches another session's positions", async () => {
    const otherSessionId = await ensureCongressSession(testDatabase.db, 116);
    await loadSenateVote(testDatabase.db, fixtureRecord(116, 2, 33, new Map()), otherSessionId);
    await loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 244, new Map()), sessionId);
    await insertLisIdentifiers(testDatabase.db, [
      ['S391', youngId],
      ['S429', banksId],
    ]);
    const changed = await relinkSenatePositions(testDatabase.db, { sessionId, congressSession: 2 });
    // Only 119-2's two Indiana positions are in scope; 116-2's are left exactly as loaded.
    expect(changed).toBe(2);
  });
});
