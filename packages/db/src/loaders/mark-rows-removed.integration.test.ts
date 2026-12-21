/**
 * `markRowsRemoved` against Postgres (M1-10 design §3.6, §8.2). Every case runs inside
 * `withDeletesForbidden`, so any DELETE on `votes` or `terms` fails the test.
 */
import { inArray, isNotNull, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { DatabaseExecutor } from '../client.js';
import type { SourceSystem } from '../schema/enums.js';
import { bills, legislativeSessions } from '../schema/legislation.js';
import { districts, legislators, terms } from '../schema/people.js';
import { votes } from '../schema/votes.js';
import { withDeletesForbidden } from '../testing/forbid-deletes.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { withTransaction } from '../with-transaction.js';
import { markRowsRemoved } from './mark-rows-removed.js';

/** The tables these tests write; a DELETE on either fails the test. */
const SOFT_DELETED_TABLES = ['votes', 'terms'];

describe('markRowsRemoved', () => {
  const testDatabase = useTestDatabase();

  function forbidDeletes<T>(run: () => Promise<T>): Promise<T> {
    return withDeletesForbidden(testDatabase.pool, SOFT_DELETED_TABLES, run);
  }

  async function createSession(): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'state', identifier: '2026', name: '2026 Regular Session' })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
  }

  async function createBill(sessionId: string, number: number): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(bills)
        .values({
          level: 'state',
          source: 'openstates',
          sourceId: `ocd-bill/${number}`,
          sessionId,
          chamber: 'house',
          billType: 'hb',
          number,
          identifier: `HB ${number}`,
          slug: `hb-${number}-2026`,
          title: `Bill ${number}`,
        })
        .returning({ id: bills.id }),
      'bill',
    ).id;
  }

  async function createVotes(
    sessionId: string,
    billId: string,
    source: SourceSystem,
    sourceIds: ReadonlyArray<string>,
  ): Promise<void> {
    await testDatabase.db.insert(votes).values(
      sourceIds.map((sourceId) => ({
        level: 'state' as const,
        chamber: 'house' as const,
        source,
        sourceId,
        sessionId,
        billId,
        votedOn: '2026-02-10',
        question: `${sourceId} - 3rd Reading`,
        result: 'pass',
      })),
    );
  }

  /** Each vote's mark and row version: xmin changes whenever Postgres writes a new row version. */
  async function voteStates(sourceIds: ReadonlyArray<string>) {
    const rows = await testDatabase.db
      .select({
        sourceId: votes.sourceId,
        removedAt: votes.removedAt,
        updatedAt: votes.updatedAt,
        xmin: sql<string>`xmin::text`,
      })
      .from(votes)
      .where(inArray(votes.sourceId, [...sourceIds]));
    return new Map(rows.map(({ sourceId, ...state }) => [sourceId, state]));
  }

  function markStaleVotes(
    executor: DatabaseExecutor,
    billId: string,
    keepKeys: ReadonlyArray<string>,
  ) {
    return markRowsRemoved(executor, {
      table: votes,
      scope: [
        { column: votes.source, value: 'openstates' },
        { column: votes.billId, value: billId },
      ],
      keyColumn: votes.sourceId,
      keepKeys,
    });
  }

  it('marks the live rows in scope that are not kept and returns their keys; nothing else changes', async () => {
    const sessionId = await createSession();
    const billA = await createBill(sessionId, 1001);
    const billB = await createBill(sessionId, 1002);
    await createVotes(sessionId, billA, 'openstates', ['V1', 'V2', 'V3']);
    await createVotes(sessionId, billB, 'openstates', ['V4']);
    // Same bill, another source: outside the scope.
    await createVotes(sessionId, billA, 'senate_gov', ['V5']);
    const before = await voteStates(['V1', 'V4', 'V5']);

    const { removedKeys } = await forbidDeletes(() =>
      markStaleVotes(testDatabase.db, billA, ['V1']),
    );

    expect(removedKeys.toSorted()).toEqual(['V2', 'V3']);
    const after = await voteStates(['V1', 'V2', 'V3', 'V4', 'V5']);
    expect(after.get('V2')?.removedAt).toBeInstanceOf(Date);
    expect(after.get('V3')?.removedAt).toBeInstanceOf(Date);
    for (const untouched of ['V1', 'V4', 'V5']) {
      expect(after.get(untouched), untouched).toEqual(before.get(untouched));
      expect(after.get(untouched)?.removedAt, untouched).toBeNull();
    }
    const [total] = await testDatabase.db.select({ value: sql<number>`count(*)::int` }).from(votes);
    expect(total?.value).toBe(5);
  });

  it("stamps every marked row with the caller transaction's now(), updated_at included", async () => {
    const sessionId = await createSession();
    const billId = await createBill(sessionId, 1001);
    await createVotes(sessionId, billId, 'openstates', ['V1', 'V2', 'V3']);

    const stamps = await forbidDeletes(() =>
      withTransaction(testDatabase.db, async (transaction) => {
        // Later than the transaction's start, so a statement or clock time would differ.
        await new Promise((resolve) => setTimeout(resolve, 5));
        await markStaleVotes(transaction, billId, ['V1']);
        // Compared in SQL: timestamptz has microseconds, a JavaScript Date only milliseconds.
        return transaction
          .select({
            sourceId: votes.sourceId,
            removedAtIsTransactionNow: sql<boolean>`${votes.removedAt} = now()`,
            updatedAtIsTransactionNow: sql<boolean>`${votes.updatedAt} = now()`,
          })
          .from(votes)
          .where(inArray(votes.sourceId, ['V1', 'V2', 'V3']))
          .orderBy(votes.sourceId);
      }),
    );

    expect(stamps).toEqual([
      // Kept: not written, so its insert-time updated_at predates this transaction.
      { sourceId: 'V1', removedAtIsTransactionNow: null, updatedAtIsTransactionNow: false },
      { sourceId: 'V2', removedAtIsTransactionNow: true, updatedAtIsTransactionNow: true },
      { sourceId: 'V3', removedAtIsTransactionNow: true, updatedAtIsTransactionNow: true },
    ]);
  });

  it('keeps the first removed_at: rows already removed are not written again, and a repeat call marks nothing', async () => {
    const sessionId = await createSession();
    const billId = await createBill(sessionId, 1001);
    await createVotes(sessionId, billId, 'openstates', ['V1', 'V2']);
    await forbidDeletes(() => markStaleVotes(testDatabase.db, billId, ['V1']));
    const firstMark = await voteStates(['V1', 'V2']);
    await new Promise((resolve) => setTimeout(resolve, 5));

    const repeat = await forbidDeletes(() => markStaleVotes(testDatabase.db, billId, ['V1']));
    // Marking with V2 kept does not restore it: only a write of the key does.
    const keepingIt = await forbidDeletes(() =>
      markStaleVotes(testDatabase.db, billId, ['V1', 'V2']),
    );

    expect(repeat.removedKeys).toEqual([]);
    expect(keepingIt.removedKeys).toEqual([]);
    expect(await voteStates(['V1', 'V2'])).toEqual(firstMark);
    expect(firstMark.get('V2')?.removedAt).toBeInstanceOf(Date);
  });

  it('marks every live row in scope when nothing is kept', async () => {
    const sessionId = await createSession();
    const billA = await createBill(sessionId, 1001);
    const billB = await createBill(sessionId, 1002);
    await createVotes(sessionId, billA, 'openstates', ['V1', 'V2']);
    await createVotes(sessionId, billB, 'openstates', ['V3']);

    const { removedKeys } = await forbidDeletes(() => markStaleVotes(testDatabase.db, billA, []));

    expect(removedKeys.toSorted()).toEqual(['V1', 'V2']);
    expect((await voteStates(['V3'])).get('V3')?.removedAt).toBeNull();
  });

  it("M1-04's terms recipe marks exactly the member's unmatched congress:c term", async () => {
    const [memberId, otherMemberId] = await Promise.all(
      ['B001', 'C002'].map(
        async (sourceId) =>
          singleRow(
            await testDatabase.db
              .insert(legislators)
              .values({
                level: 'federal',
                source: 'congress_gov',
                sourceId,
                slug: `member-${sourceId.toLowerCase()}`,
                displayName: `Member ${sourceId}`,
              })
              .returning({ id: legislators.id }),
            `legislator ${sourceId}`,
          ).id,
      ),
    );
    const [cd4, cd5] = await Promise.all(
      [4, 5].map(
        async (number) =>
          singleRow(
            await testDatabase.db
              .insert(districts)
              .values({
                level: 'federal',
                chamber: 'house',
                state: 'IN',
                number,
                code: `IN-CD-0${number}`,
                name: `Indiana's ${number}th congressional district`,
              })
              .returning({ id: districts.id }),
            `district ${number}`,
          ).id,
      ),
    );
    if (
      memberId === undefined ||
      otherMemberId === undefined ||
      cd4 === undefined ||
      cd5 === undefined
    ) {
      throw new Error('fixture rows missing');
    }
    const term = (
      legislatorId: string,
      districtId: string,
      startOn: string,
      sourceRef: string,
    ) => ({
      legislatorId,
      districtId,
      chamber: 'house' as const,
      startOn,
      sourceRef,
    });
    const inserted = await testDatabase.db
      .insert(terms)
      .values([
        term(memberId, cd4, '2025-01-03', 'congress:119'), // matched: kept
        term(memberId, cd5, '2025-01-03', 'congress:119'), // unmatched: a source correction
        term(memberId, cd4, '2023-01-03', 'congress:118'), // another Congress: outside the scope
        term(otherMemberId, cd5, '2025-01-03', 'congress:119'), // another member: outside
      ])
      .returning({
        id: terms.id,
        legislatorId: terms.legislatorId,
        districtId: terms.districtId,
        startOn: terms.startOn,
      });
    const idOf = (legislatorId: string, districtId: string, startOn: string): string =>
      singleRow(
        inserted.filter(
          (row) =>
            row.legislatorId === legislatorId &&
            row.districtId === districtId &&
            row.startOn === startOn,
        ),
        `term ${districtId} ${startOn}`,
      ).id;
    const kept = idOf(memberId, cd4, '2025-01-03');
    const unmatched = idOf(memberId, cd5, '2025-01-03');

    const { removedKeys } = await forbidDeletes(() =>
      markRowsRemoved(testDatabase.db, {
        table: terms,
        scope: [
          { column: terms.legislatorId, value: memberId },
          { column: terms.sourceRef, value: 'congress:119' },
        ],
        keyColumn: terms.id,
        keepKeys: [kept],
      }),
    );

    expect(removedKeys).toEqual([unmatched]);
    const removed = await testDatabase.db
      .select({ id: terms.id })
      .from(terms)
      .where(isNotNull(terms.removedAt));
    expect(removed).toEqual([{ id: unmatched }]);
    const [total] = await testDatabase.db.select({ value: sql<number>`count(*)::int` }).from(terms);
    expect(total?.value).toBe(4);
  });
});
