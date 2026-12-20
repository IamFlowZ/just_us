/**
 * M1-10 acceptance (independent of the implementer's tests): `markRowsRemoved` exercised directly,
 * on the three scoped sets the design names as its intended direct callers outside `replaceChildSet`
 * (docs/design/M1-10-soft-deletes.md §2: "exported for the scoped sets that are not parent/child
 * collections: M1-06 votes per bill, M1-04 terms per member, and M2 subscriber districts"; the exact
 * recipes are worked through in §4.5). `replaceChildSet` has its own dedicated acceptance file; this
 * one never calls it, so a defect here cannot be masked by `replaceChildSet`'s own pre-read.
 */
import { and, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { bills, legislativeSessions } from '../schema/legislation.js';
import { districts, legislators, terms } from '../schema/people.js';
import { subscriberDistricts, subscribers } from '../schema/subscribers.js';
import { votes } from '../schema/votes.js';
import { withDeletesForbidden } from '../testing/forbid-deletes.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { withTransaction } from '../with-transaction.js';
import { markRowsRemoved } from './mark-rows-removed.js';

describe('markRowsRemoved (design §3.6, §4.2, §4.5)', () => {
  const testDatabase = useTestDatabase();

  async function createSession(): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'state', identifier: '2026', name: '2026 Regular Session' })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
  }

  async function createBill(sessionId: string, sourceId: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(bills)
        .values({
          level: 'state',
          source: 'openstates',
          sourceId,
          sessionId,
          chamber: 'house',
          billType: 'hb',
          number: 1001,
          identifier: 'HB 1001',
          slug: `hb-1001-${sourceId}`,
          title: 'An Act',
        })
        .returning({ id: bills.id }),
      'bill',
    ).id;
  }

  async function createLegislator(slug: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislators)
        .values({
          level: 'state',
          source: 'openstates',
          sourceId: `ocd-person/${slug}`,
          slug,
          displayName: slug,
        })
        .returning({ id: legislators.id }),
      'legislator',
    ).id;
  }

  /**
   * `districts_seat_unique` is `unique nulls not distinct (level, chamber, state, number, cycle)`, so
   * every district here needs its own `number`: leaving it out would default every row to the same
   * null and collide with the second district created in any given test.
   */
  async function createDistrict(code: string, number: number): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(districts)
        .values({ level: 'state', chamber: 'house', state: 'IN', number, code, name: code })
        .returning({ id: districts.id }),
      'district',
    ).id;
  }

  async function createSubscriber(email: string): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(subscribers)
        .values({ email, unsubscribeToken: `token-${email}` })
        .returning({ id: subscribers.id }),
      'subscriber',
    ).id;
  }

  describe("the M1-06 recipe: an Indiana bill's votes, scoped by (source, bill_id)", () => {
    async function seedThreeVotes(
      sessionId: string,
      billId: string,
    ): Promise<Record<'v1' | 'v2' | 'v3', string>> {
      const rows = await testDatabase.db
        .insert(votes)
        .values(
          ['V1', 'V2', 'V3'].map((sourceId) => ({
            level: 'state' as const,
            chamber: 'house' as const,
            source: 'openstates' as const,
            sourceId,
            sessionId,
            billId,
            votedOn: '2026-02-01',
            question: '3rd Reading',
            result: 'Passed',
          })),
        )
        .returning({ id: votes.id, sourceId: votes.sourceId });
      return Object.fromEntries(
        rows.map((row, index) => [`v${index + 1}` as const, row.id]),
      ) as Record<'v1' | 'v2' | 'v3', string>;
    }

    it('marks only the live rows in scope whose key is not kept, and returns their keys', async () => {
      const sessionId = await createSession();
      const billId = await createBill(sessionId, 'scoped-bill');
      await seedThreeVotes(sessionId, billId);

      const { removedKeys } = await markRowsRemoved(testDatabase.db, {
        table: votes,
        scope: [
          { column: votes.source, value: 'openstates' },
          { column: votes.billId, value: billId },
        ],
        keyColumn: votes.sourceId,
        keepKeys: ['V1', 'V3'],
      });

      expect(removedKeys).toEqual(['V2']);
      const stored = await testDatabase.db
        .select({ sourceId: votes.sourceId, removedAt: votes.removedAt })
        .from(votes)
        .where(eq(votes.billId, billId));
      const byKey = new Map(stored.map((row) => [row.sourceId, row.removedAt]));
      expect(byKey.get('V1')).toBeNull();
      expect(byKey.get('V3')).toBeNull();
      expect(byKey.get('V2')).toBeInstanceOf(Date);
    });

    it('leaves rows out of scope untouched: same source under a different bill, and a different source under the same bill', async () => {
      // votes.(source, source_id) is globally unique, so "the same source_id under a different
      // bill" cannot exist for one source; scope is instead exercised on its two conditions
      // independently, each with an otherwise-eligible key ("V2") that must survive both ways.
      const sessionId = await createSession();
      const targetBill = await createBill(sessionId, 'target-bill');
      const otherBill = await createBill(sessionId, 'other-bill');
      await seedThreeVotes(sessionId, targetBill);
      await testDatabase.db.insert(votes).values([
        {
          level: 'state',
          chamber: 'house',
          source: 'openstates',
          sourceId: 'V2-OTHER-BILL',
          sessionId,
          billId: otherBill,
          votedOn: '2026-02-01',
          question: '3rd Reading',
          result: 'Passed',
        },
        {
          level: 'federal',
          chamber: 'house',
          source: 'house_clerk',
          sourceId: 'V2',
          sessionId,
          billId: targetBill,
          votedOn: '2026-02-01',
          question: 'On Passage',
          result: 'Passed',
        },
      ]);

      await markRowsRemoved(testDatabase.db, {
        table: votes,
        scope: [
          { column: votes.source, value: 'openstates' },
          { column: votes.billId, value: targetBill },
        ],
        keyColumn: votes.sourceId,
        keepKeys: ['V1', 'V3'],
      });

      const untouched = await testDatabase.db
        .select({ removedAt: votes.removedAt })
        .from(votes)
        .where(sql`${votes.billId} = ${otherBill} or ${votes.source} = 'house_clerk'`);
      expect(untouched).toHaveLength(2);
      expect(untouched.every((row) => row.removedAt === null)).toBe(true);
    });

    it('marks only rows that are still live: a repeat call with the same keepKeys marks nothing more and leaves the first mark untouched', async () => {
      const sessionId = await createSession();
      const billId = await createBill(sessionId, 'repeat-bill');
      await seedThreeVotes(sessionId, billId);
      const markOnce = () =>
        markRowsRemoved(testDatabase.db, {
          table: votes,
          scope: [
            { column: votes.source, value: 'openstates' },
            { column: votes.billId, value: billId },
          ],
          keyColumn: votes.sourceId,
          keepKeys: ['V1', 'V3'],
        });
      await markOnce();
      const beforeSecondCall = singleRow(
        await testDatabase.db
          .select({ removedAt: votes.removedAt, xmin: sql<string>`xmin::text` })
          .from(votes)
          .where(and(eq(votes.billId, billId), eq(votes.sourceId, 'V2'))),
        'V2 after first mark',
      );

      const second = await markOnce();

      expect(second.removedKeys).toEqual([]);
      const afterSecondCall = singleRow(
        await testDatabase.db
          .select({ removedAt: votes.removedAt, xmin: sql<string>`xmin::text` })
          .from(votes)
          .where(and(eq(votes.billId, billId), eq(votes.sourceId, 'V2'))),
        'V2 after second mark',
      );
      expect(afterSecondCall.removedAt?.getTime()).toBe(beforeSecondCall.removedAt?.getTime());
      expect(afterSecondCall.xmin).toBe(beforeSecondCall.xmin); // no new row version was written
    });

    it('stamps updated_at (votes has one) to the same instant as removed_at', async () => {
      const sessionId = await createSession();
      const billId = await createBill(sessionId, 'stamped-bill');
      await seedThreeVotes(sessionId, billId);

      await markRowsRemoved(testDatabase.db, {
        table: votes,
        scope: [
          { column: votes.source, value: 'openstates' },
          { column: votes.billId, value: billId },
        ],
        keyColumn: votes.sourceId,
        keepKeys: ['V1', 'V3'],
      });

      const marked = singleRow(
        await testDatabase.db
          .select({ removedAt: votes.removedAt, updatedAt: votes.updatedAt })
          .from(votes)
          .where(and(eq(votes.billId, billId), eq(votes.sourceId, 'V2'))),
        'V2',
      );
      expect(marked.removedAt).not.toBeNull();
      expect(marked.updatedAt.getTime()).toBe(marked.removedAt?.getTime());
    });

    it('an empty keepKeys marks every live row in scope', async () => {
      const sessionId = await createSession();
      const billId = await createBill(sessionId, 'empty-keep-bill');
      await seedThreeVotes(sessionId, billId);

      const { removedKeys } = await markRowsRemoved(testDatabase.db, {
        table: votes,
        scope: [
          { column: votes.source, value: 'openstates' },
          { column: votes.billId, value: billId },
        ],
        keyColumn: votes.sourceId,
        keepKeys: [],
      });

      expect(removedKeys.toSorted()).toEqual(['V1', 'V2', 'V3']);
    });

    it('issues no DELETE, even to mark every row in scope', async () => {
      const sessionId = await createSession();
      const billId = await createBill(sessionId, 'forbidden-delete-bill');
      await seedThreeVotes(sessionId, billId);

      await withDeletesForbidden(testDatabase.pool, ['votes'], () =>
        markRowsRemoved(testDatabase.db, {
          table: votes,
          scope: [
            { column: votes.source, value: 'openstates' },
            { column: votes.billId, value: billId },
          ],
          keyColumn: votes.sourceId,
          keepKeys: [],
        }),
      );

      expect(await testDatabase.db.$count(votes)).toBe(3); // still there, marked, not gone
    });
  });

  describe("the M1-04 recipe: a member's congress:c terms, keyed by id (no natural key of its own)", () => {
    it('marks the term whose mapped district/start no longer matches, keyed by the surrogate id', async () => {
      const legislatorId = await createLegislator('rep-example');
      const [districtA, districtB] = await Promise.all([
        createDistrict('IN-CD-01', 1),
        createDistrict('IN-CD-02', 2),
      ]);
      const [termA, termB] = await testDatabase.db
        .insert(terms)
        .values([
          {
            legislatorId,
            districtId: districtA,
            chamber: 'house',
            startOn: '2023-01-03',
            sourceRef: 'congress:118',
          },
          {
            legislatorId,
            districtId: districtB,
            chamber: 'house',
            startOn: '2025-01-03',
            sourceRef: 'congress:119',
          },
        ])
        .returning({ id: terms.id });

      // The mapped set for congress:119 no longer includes termB (a source correction); termA is a
      // different congress and is out of scope.
      const { removedKeys } = await markRowsRemoved(testDatabase.db, {
        table: terms,
        scope: [
          { column: terms.legislatorId, value: legislatorId },
          { column: terms.sourceRef, value: 'congress:119' },
        ],
        keyColumn: terms.id,
        keepKeys: [],
      });

      expect(removedKeys).toEqual([termB?.id]);
      const untouched = singleRow(
        await testDatabase.db
          .select({ removedAt: terms.removedAt })
          .from(terms)
          .where(eq(terms.id, termA?.id ?? '')),
        'termA',
      );
      expect(untouched.removedAt).toBeNull();
    });

    it('stamps updated_at (terms has one)', async () => {
      const legislatorId = await createLegislator('rep-stamped');
      const districtId = await createDistrict('IN-CD-03', 3);
      const [term] = await testDatabase.db
        .insert(terms)
        .values({
          legislatorId,
          districtId,
          chamber: 'house',
          startOn: '2025-01-03',
          sourceRef: 'congress:119',
        })
        .returning({ id: terms.id });

      await markRowsRemoved(testDatabase.db, {
        table: terms,
        scope: [
          { column: terms.legislatorId, value: legislatorId },
          { column: terms.sourceRef, value: 'congress:119' },
        ],
        keyColumn: terms.id,
        keepKeys: [],
      });

      const marked = singleRow(
        await testDatabase.db
          .select({ removedAt: terms.removedAt, updatedAt: terms.updatedAt })
          .from(terms)
          .where(eq(terms.id, term?.id ?? '')),
        'term',
      );
      expect(marked.updatedAt.getTime()).toBe(marked.removedAt?.getTime());
    });
  });

  describe("the M2 recipe: a subscriber's districts, keyed by district_id (no updated_at on this table)", () => {
    it('marks the one district the subscriber no longer resolves to, keeping the other three', async () => {
      const subscriberId = await createSubscriber('resident@example.test');
      const districtIds = await Promise.all(
        ['IN-US-HOUSE-07', 'IN-US-SEN', 'IN-SD-30', 'IN-HD-60'].map((code, index) =>
          createDistrict(code, index + 1),
        ),
      );
      await testDatabase.db
        .insert(subscriberDistricts)
        .values(districtIds.map((districtId) => ({ subscriberId, districtId })));
      const [dropped, ...kept] = districtIds;
      if (dropped === undefined) {
        throw new Error('expected at least one district');
      }

      const { removedKeys } = await markRowsRemoved(testDatabase.db, {
        table: subscriberDistricts,
        scope: [{ column: subscriberDistricts.subscriberId, value: subscriberId }],
        keyColumn: subscriberDistricts.districtId,
        keepKeys: kept,
      });

      expect(removedKeys).toEqual([dropped]);
      const rows = await testDatabase.db
        .select({
          districtId: subscriberDistricts.districtId,
          removedAt: subscriberDistricts.removedAt,
        })
        .from(subscriberDistricts)
        .where(eq(subscriberDistricts.subscriberId, subscriberId));
      expect(rows).toHaveLength(4); // nothing is ever deleted, only marked
      const live = rows.filter((row) => row.removedAt === null).map((row) => row.districtId);
      expect(live.toSorted()).toEqual(kept.toSorted());
    });

    it('does not error on a table with no updated_at column', async () => {
      const subscriberId = await createSubscriber('no-updated-at@example.test');
      const districtId = await createDistrict('IN-HD-99', 99);
      await testDatabase.db.insert(subscriberDistricts).values({ subscriberId, districtId });

      const { removedKeys } = await markRowsRemoved(testDatabase.db, {
        table: subscriberDistricts,
        scope: [{ column: subscriberDistricts.subscriberId, value: subscriberId }],
        keyColumn: subscriberDistricts.districtId,
        keepKeys: [],
      });

      expect(removedKeys).toEqual([districtId]);
    });
  });

  it("runs inside the caller's transaction: a rollback undoes the mark", async () => {
    const legislatorId = await createLegislator('rep-rollback');
    const districtId = await createDistrict('IN-CD-09', 9);
    const [term] = await testDatabase.db
      .insert(terms)
      .values({ legislatorId, districtId, chamber: 'house', startOn: '2025-01-03' })
      .returning({ id: terms.id });

    await withTransaction(testDatabase.db, async (transaction) => {
      await markRowsRemoved(transaction, {
        table: terms,
        scope: [{ column: terms.legislatorId, value: legislatorId }],
        keyColumn: terms.id,
        keepKeys: [],
      });
      throw new Error('roll back on purpose');
    }).catch(() => undefined);

    const stillLive = singleRow(
      await testDatabase.db
        .select({ removedAt: terms.removedAt })
        .from(terms)
        .where(eq(terms.id, term?.id ?? '')),
      'term',
    );
    expect(stillLive.removedAt).toBeNull();
  });
});
