/**
 * Independent acceptance tests for `replaceChildSet` against card M1-02's acceptance criterion
 * on loader idempotency, plus the design rule (docs/design/schema.md, rule 2): "child collections
 * ... are replaced as a set inside the parent's transaction". Since card M1-10 (rule 6), children
 * missing from the new set are marked `removed_at` instead of deleted, so "disappears" below means
 * "is no longer live": readers filter with `notRemoved`. Derived from the function's documented
 * contract (packages/db/src/loaders/replace-child-set.ts), not from the implementer's own
 * replace-child-set.integration.test.ts.
 */
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { DuplicateKeyInBatchError } from '../errors.js';
import { notRemoved } from '../removable-table.js';
import {
  bills,
  legislativeSessions,
  type SponsorshipInsert,
  sponsorships,
} from '../schema/legislation.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { replaceChildSet } from './replace-child-set.js';

/** A UUID that is well-formed but names no row in `legislators`. */
const NONEXISTENT_LEGISLATOR_ID = '00000000-0000-0000-0000-000000000000';

describe('replaceChildSet: acceptance (M1-02)', () => {
  const testDatabase = useTestDatabase();

  // Idempotent: several bills in one test share the '119th Congress' session, so creating it
  // twice must not collide with `legislative_sessions_level_identifier_unique`.
  async function ensureSession(): Promise<string> {
    const { db } = testDatabase;
    await db
      .insert(legislativeSessions)
      .values({ level: 'federal', identifier: '119', name: '119th Congress' })
      .onConflictDoNothing({ target: [legislativeSessions.level, legislativeSessions.identifier] });
    return singleRow(
      await db
        .select({ id: legislativeSessions.id })
        .from(legislativeSessions)
        .where(
          and(eq(legislativeSessions.level, 'federal'), eq(legislativeSessions.identifier, '119')),
        ),
      'session',
    ).id;
  }

  async function createBill(number: number): Promise<string> {
    const { db } = testDatabase;
    const sessionId = await ensureSession();
    return singleRow(
      await db
        .insert(bills)
        .values({
          level: 'federal',
          source: 'congress_gov',
          sourceId: `119-hr-${number}`,
          sessionId,
          chamber: 'house',
          billType: 'hr',
          number,
          identifier: `H.R. ${number}`,
          slug: `hr-${number}-119-replace-acceptance`,
          title: `Bill ${number}`,
        })
        .returning({ id: bills.id }),
      'bill',
    ).id;
  }

  function sponsorship(
    billId: string,
    sourceKey: string,
    overrides: Partial<SponsorshipInsert> = {},
  ): SponsorshipInsert {
    return {
      billId,
      sourceKey,
      sponsorName: `Sponsor ${sourceKey}`,
      role: 'cosponsor',
      isPrimary: false,
      ...overrides,
    };
  }

  /** Every stored sponsorship of the bill, removed ones included. */
  async function sponsorshipsOf(
    billId: string,
  ): Promise<ReadonlyArray<typeof sponsorships.$inferSelect>> {
    return testDatabase.db
      .select()
      .from(sponsorships)
      .where(eq(sponsorships.billId, billId))
      .orderBy(sponsorships.sourceKey);
  }

  /** The bill's live sponsorships: what every reader sees. */
  async function liveSponsorshipsOf(
    billId: string,
  ): Promise<ReadonlyArray<typeof sponsorships.$inferSelect>> {
    return testDatabase.db
      .select()
      .from(sponsorships)
      .where(and(eq(sponsorships.billId, billId), notRemoved(sponsorships)))
      .orderBy(sponsorships.sourceKey);
  }

  function replace(billId: string, rows: ReadonlyArray<SponsorshipInsert>) {
    return replaceChildSet(testDatabase.db, {
      table: sponsorships,
      parentColumn: sponsorships.billId,
      childKeyColumn: sponsorships.sourceKey,
      parentId: billId,
      rows,
      // Every `sponsorship()` row carries these; `legislatorId` stays insert-only here.
      managedColumns: ['sponsorName', 'role', 'isPrimary'],
    });
  }

  it('a withdrawn cosponsor disappears when the new set omits it, surviving rows keep their ids', async () => {
    const billId = await createBill(1);
    const first = await replace(billId, [
      sponsorship(billId, 'C001'),
      sponsorship(billId, 'C002'),
      sponsorship(billId, 'C003'),
    ]);

    const second = await replace(billId, [
      sponsorship(billId, 'C001'),
      sponsorship(billId, 'C003'),
    ]);

    expect(second.removedCount).toBe(1);
    const survivingKeys = second.rows.map((row) => row.childKey);
    expect(survivingKeys).toEqual(['C001', 'C003']);
    const idByKey = new Map(first.rows.map((row) => [row.childKey, row.id]));
    expect(second.rows.find((row) => row.childKey === 'C001')?.id).toBe(idByKey.get('C001'));
    expect(second.rows.find((row) => row.childKey === 'C003')?.id).toBe(idByKey.get('C003'));
    expect((await liveSponsorshipsOf(billId)).map((row) => row.sourceKey)).toEqual([
      'C001',
      'C003',
    ]);
    // Kept, not deleted: the withdrawn cosponsorship is still stored, marked removed.
    const withdrawn = (await sponsorshipsOf(billId)).find((row) => row.sourceKey === 'C002');
    expect(withdrawn?.id).toBe(idByKey.get('C002'));
    expect(withdrawn?.removedAt).toBeInstanceOf(Date);
  });

  it('an identical set is a no-op: same ids, nothing removed, nothing inserted', async () => {
    const billId = await createBill(2);
    const rows = [sponsorship(billId, 'C001'), sponsorship(billId, 'C002')];
    const first = await replace(billId, rows);

    const second = await replace(billId, rows);

    expect(second.removedCount).toBe(0);
    expect(second.restoredCount).toBe(0);
    expect(second.rows.every((row) => row.outcome !== 'inserted')).toBe(true);
    expect(second.rows.map((row) => row.id)).toEqual(first.rows.map((row) => row.id));
    expect(await sponsorshipsOf(billId)).toHaveLength(2);
  });

  it('an empty set leaves the parent no live child', async () => {
    const billId = await createBill(3);
    await replace(billId, [sponsorship(billId, 'C001'), sponsorship(billId, 'C002')]);

    const result = await replace(billId, []);

    expect(result).toEqual({ rows: [], removedCount: 2, restoredCount: 0 });
    expect(await liveSponsorshipsOf(billId)).toHaveLength(0);
    expect(await sponsorshipsOf(billId)).toHaveLength(2);
  });

  it('touches only the named parent: another bill sharing the same child key is untouched', async () => {
    const billA = await createBill(4);
    const billB = await createBill(5);
    await replace(billA, [sponsorship(billA, 'C001')]);
    await replace(billB, [sponsorship(billB, 'C001')]);

    await replace(billA, []);

    expect(await liveSponsorshipsOf(billA)).toHaveLength(0);
    expect(await liveSponsorshipsOf(billB)).toHaveLength(1);
  });

  it('rejects a new set with a repeated child key before writing anything', async () => {
    const billId = await createBill(6);
    await expect(
      replace(billId, [
        sponsorship(billId, 'C001'),
        sponsorship(billId, 'C001', { role: 'author' }),
      ]),
    ).rejects.toThrow(DuplicateKeyInBatchError);
    expect(await sponsorshipsOf(billId)).toHaveLength(0);
  });

  it('rolls back both the removal mark on stale rows and the insert together on a real constraint failure', async () => {
    const billId = await createBill(7);
    await replace(billId, [sponsorship(billId, 'C001'), sponsorship(billId, 'C002')]);

    // C002 is missing from this new set (would normally be marked removed) and C009 references a
    // legislator that does not exist, so the insert half of the call must fail. If the loader's
    // transaction boundary is correct, the mark on C002 never survives either.
    await expect(
      replace(billId, [
        sponsorship(billId, 'C001'),
        sponsorship(billId, 'C009', { legislatorId: NONEXISTENT_LEGISLATOR_ID }),
      ]),
    ).rejects.toThrow();

    const stillThere = await sponsorshipsOf(billId);
    expect(stillThere.map((row) => row.sourceKey)).toEqual(['C001', 'C002']);
    // C002 is live again: its removal mark rolled back.
    expect(stillThere.map((row) => row.removedAt)).toEqual([null, null]);
  });
});
