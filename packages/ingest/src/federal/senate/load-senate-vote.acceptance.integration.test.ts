/**
 * Independent acceptance tests for `loadSenateVote` against card M1-05's bill-linking acceptance
 * criterion: "Every bill-type document links to a bills row (a partial row is created if absent,
 * detail_fetched_at null, hydrated later by M1-04); nominations and motions leave bill_id null;
 * nothing is dropped." Also covers the loader-contract addendum (managedColumns; an existing,
 * hydrated bill is never modified) and idempotency. Derived from
 * docs/design/M1-05-senate-votes.md §4.4 and the schema.md loader contract, independent of
 * load-senate-vote.integration.test.ts / load-senate-vote.rewrites.integration.test.ts.
 */
import { bills, votePositions, votes } from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadSenateVote } from './load-senate-vote.js';
import type { SenateVoteRecord } from './map-roll-call-vote.js';
import { ensureCongressSession } from './support/congress-session.js';
import { insertFederalLegislators } from './testing/database-fixtures.js';
import { fixtureRecord } from './testing/fixture-votes.js';

describe('loadSenateVote: acceptance — every bill-type document links to a bills row', () => {
  const testDatabase = useTestDatabase();
  let sessionId = '';
  let lisMap: ReadonlyMap<string, string> = new Map();

  beforeEach(async () => {
    sessionId = await ensureCongressSession(testDatabase.db, 119);
    const legislators = await insertFederalLegislators(testDatabase.db);
    lisMap = new Map([
      ['S391', legislators.get('Y000064') ?? ''],
      ['S429', legislators.get('B001299') ?? ''],
    ]);
  });

  it('a bill-type document links votes.bill_id to a new partial bills row (vote 244)', async () => {
    const loaded = await withDeletesForbidden(testDatabase.pool, ['votes', 'vote_positions'], () =>
      loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 244, lisMap), sessionId),
    );
    expect(loaded.billsCreated).toBe(1);
    const [vote] = await testDatabase.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-00244'));
    const [bill] = await testDatabase.db.select().from(bills);
    expect(bill).toMatchObject({
      source: 'congress_gov',
      sourceId: '119-hconres-89',
      detailFetchedAt: null,
    });
    expect(vote?.billId).toBe(bill?.id);
  });

  it('a nomination leaves bill_id null and creates no bills row (vote 241)', async () => {
    const loaded = await loadSenateVote(
      testDatabase.db,
      fixtureRecord(119, 2, 241, lisMap),
      sessionId,
    );
    expect(loaded.billsCreated).toBe(0);
    expect(await testDatabase.db.select().from(bills)).toEqual([]);
    const [vote] = await testDatabase.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-00241'));
    expect(vote?.billId).toBeNull();
  });

  it('nothing is dropped: an en bloc vote keeps all 74 documents even with bill_id null', async () => {
    await loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 225, lisMap), sessionId);
    const [vote] = await testDatabase.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-00225'));
    expect(vote?.billId).toBeNull();
    expect(vote?.documents).toHaveLength(74);
  });

  it('an amendment vote links through amendment_to_document_number (vote 242 -> S. 4668)', async () => {
    await loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 242, lisMap), sessionId);
    const [bill] = await testDatabase.db.select().from(bills);
    const [vote] = await testDatabase.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-00242'));
    expect(bill?.sourceId).toBe('119-s-4668');
    expect(vote?.billId).toBe(bill?.id);
  });

  it('every bill-type document gets its own bills row; only the primary becomes bill_id', async () => {
    const record = fixtureRecord(119, 2, 225, lisMap);
    const multiDocument: SenateVoteRecord = {
      ...record,
      billLink: {
        key: { congress: 119, type: 's', number: 900 },
        via: 'document',
        title: 'S. 900',
        officialTitle: null,
      },
      otherBills: [
        { key: { congress: 119, type: 'hr', number: 901 }, title: 'H.R. 901', officialTitle: null },
        {
          key: { congress: 119, type: 'sres', number: 902 },
          title: 'S.Res. 902',
          officialTitle: null,
        },
      ],
    };
    const loaded = await loadSenateVote(testDatabase.db, multiDocument, sessionId);
    expect(loaded.billsCreated).toBe(3);
    const stored = await testDatabase.db.select().from(bills);
    expect(stored.map((bill) => bill.sourceId).toSorted()).toEqual([
      '119-hr-901',
      '119-s-900',
      '119-sres-902',
    ]);
    const primary = stored.find((bill) => bill.sourceId === '119-s-900');
    const [vote] = await testDatabase.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-00225'));
    expect(vote?.billId).toBe(primary?.id);
  });

  it('addendum: a hydrated bill is never overwritten by a later vote load (managedColumns: [])', async () => {
    // Insert a "hydrated" bill directly, as M1-04 would after fetching its Congress.gov detail:
    // a real title, an official title and a non-null detail_fetched_at.
    const hydratedAt = new Date('2026-01-01T00:00:00Z');
    await testDatabase.db.insert(bills).values({
      level: 'federal',
      source: 'congress_gov',
      sourceId: '119-hconres-89',
      sessionId,
      chamber: 'house',
      billType: 'hconres',
      number: 89,
      identifier: 'H.Con.Res. 89',
      slug: 'hconres-89-119',
      title: 'The real, hydrated title from Congress.gov',
      officialTitle: 'An Act to do the real thing',
      detailFetchedAt: hydratedAt,
    });
    const before = await testDatabase.db.select().from(bills);
    await loadSenateVote(testDatabase.db, fixtureRecord(119, 2, 244, lisMap), sessionId);
    const after = await testDatabase.db.select().from(bills);
    expect(after).toEqual(before);
    expect(after[0]?.detailFetchedAt).toEqual(hydratedAt);
  });

  it('idempotency: loading the same vote twice yields the same vote id, bill id and position ids', async () => {
    const first = await loadSenateVote(
      testDatabase.db,
      fixtureRecord(119, 2, 244, lisMap),
      sessionId,
    );
    const [voteAfterFirst] = await testDatabase.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-00244'));
    const positionsAfterFirst = await testDatabase.db
      .select()
      .from(votePositions)
      .where(eq(votePositions.voteId, voteAfterFirst?.id ?? ''));
    const updatedAtAfterFirst = voteAfterFirst?.updatedAt;

    const second = await loadSenateVote(
      testDatabase.db,
      fixtureRecord(119, 2, 244, lisMap),
      sessionId,
    );
    const [voteAfterSecond] = await testDatabase.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-00244'));
    const positionsAfterSecond = await testDatabase.db
      .select()
      .from(votePositions)
      .where(eq(votePositions.voteId, voteAfterSecond?.id ?? ''));

    expect(second.outcome).toBe('unchanged');
    expect(first.billsCreated).toBe(1);
    expect(second.billsCreated).toBe(0);
    expect(voteAfterSecond?.id).toBe(voteAfterFirst?.id);
    expect(voteAfterSecond?.contentSha256).toBe(voteAfterFirst?.contentSha256);
    // Nothing changed, so the loader must not bump updated_at on a truly identical re-load.
    expect(voteAfterSecond?.updatedAt).toEqual(updatedAtAfterFirst);
    expect(positionsAfterSecond.map((position) => position.id).toSorted()).toEqual(
      positionsAfterFirst.map((position) => position.id).toSorted(),
    );
  });
});
