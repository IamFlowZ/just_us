import { and, count, eq, TransactionRollbackError } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Database, DatabaseExecutor } from '../client.js';
import {
  ChildParentMismatchError,
  DuplicateKeyInBatchError,
  InvalidLoaderArgumentError,
} from '../errors.js';
import { notRemoved } from '../removable-table.js';
import {
  bills,
  billVersions,
  legislativeSessions,
  type SponsorshipInsert,
  sponsorships,
} from '../schema/legislation.js';
import { votePositions, votes } from '../schema/votes.js';
import { runWritersBehindLocks } from '../testing/lock-contention.js';
import { singleRow } from '../testing/rows.js';
import { resolveTestDatabaseConnectionString } from '../testing/test-database.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { withTransaction } from '../with-transaction.js';
import { replaceChildSet } from './replace-child-set.js';

/** Every sponsorship column the source owns; `sponsorship()` rows carry all of them. */
const SPONSORSHIP_MANAGED_COLUMNS = [
  'legislatorId',
  'sponsorName',
  'role',
  'isPrimary',
  'chamber',
  'sponsoredOn',
  'withdrawnOn',
  'isOriginalCosponsor',
] as const;

/** What a version list owns; the text columns belong to the text fetcher. */
const BILL_VERSION_LIST_COLUMNS = ['sequence', 'name', 'publishedOn', 'links', 'textUrl'] as const;

describe('replaceChildSet', () => {
  const testDatabase = useTestDatabase();

  async function createSession(): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'federal', identifier: '119', name: '119th Congress' })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
  }

  async function createBill(sessionId: string, number: number): Promise<string> {
    return singleRow(
      await testDatabase.db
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
          slug: `hr-${number}-119`,
          title: `Bill ${number}`,
        })
        .returning({ id: bills.id }),
      'bill',
    ).id;
  }

  function sponsorship(billId: string, sourceKey: string, role = 'cosponsor'): SponsorshipInsert {
    return {
      billId,
      sourceKey,
      legislatorId: null,
      sponsorName: `Sponsor ${sourceKey}`,
      role,
      isPrimary: role === 'sponsor',
      chamber: null,
      sponsoredOn: null,
      withdrawnOn: null,
      isOriginalCosponsor: null,
    };
  }

  /** Every stored sponsorship of the bill, removed ones included (they are kept, design rule 6). */
  async function sponsorshipsOf(
    billId: string,
  ): Promise<ReadonlyArray<typeof sponsorships.$inferSelect>> {
    return testDatabase.db
      .select()
      .from(sponsorships)
      .where(eq(sponsorships.billId, billId))
      .orderBy(sponsorships.sourceKey);
  }

  /** The bill's live sponsorships, as readers see them. */
  async function liveSponsorshipsOf(
    billId: string,
  ): Promise<ReadonlyArray<typeof sponsorships.$inferSelect>> {
    return testDatabase.db
      .select()
      .from(sponsorships)
      .where(and(eq(sponsorships.billId, billId), notRemoved(sponsorships)))
      .orderBy(sponsorships.sourceKey);
  }

  function replaceSponsorships(
    executor: Parameters<typeof replaceChildSet>[0],
    billId: string,
    rows: ReadonlyArray<SponsorshipInsert>,
  ) {
    return replaceChildSet(executor, {
      table: sponsorships,
      parentColumn: sponsorships.billId,
      childKeyColumn: sponsorships.sourceKey,
      parentId: billId,
      rows,
      managedColumns: SPONSORSHIP_MANAGED_COLUMNS,
    });
  }

  it('inserts the set on first load and returns rows in input order', async () => {
    const billId = await createBill(await createSession(), 1);
    const result = await replaceSponsorships(testDatabase.db, billId, [
      sponsorship(billId, 'S001', 'sponsor'),
      sponsorship(billId, 'C002'),
    ]);

    expect(result.removedCount).toBe(0);
    expect(result.restoredCount).toBe(0);
    expect(result.rows.map((row) => row.childKey)).toEqual(['S001', 'C002']);
    expect(result.rows.every((row) => row.outcome === 'inserted')).toBe(true);
    expect(await sponsorshipsOf(billId)).toHaveLength(2);
  });

  it('is idempotent: the same set again keeps every id and the row count', async () => {
    const billId = await createBill(await createSession(), 1);
    const rows = [sponsorship(billId, 'S001', 'sponsor'), sponsorship(billId, 'C002')];
    const first = await replaceSponsorships(testDatabase.db, billId, rows);
    const second = await replaceSponsorships(testDatabase.db, billId, rows);

    expect(second.rows.map((row) => row.id)).toEqual(first.rows.map((row) => row.id));
    expect(second.rows.every((row) => row.outcome === 'unchanged')).toBe(true);
    expect(second.removedCount).toBe(0);
    expect(second.restoredCount).toBe(0);
    expect(await sponsorshipsOf(billId)).toHaveLength(2);
    expect(await liveSponsorshipsOf(billId)).toHaveLength(2);
  });

  it('applies a changed set: keeps ids of surviving rows, updates in place, marks the rest removed', async () => {
    const billId = await createBill(await createSession(), 1);
    const first = await replaceSponsorships(testDatabase.db, billId, [
      sponsorship(billId, 'S001', 'sponsor'),
      sponsorship(billId, 'C002'),
      sponsorship(billId, 'C003'),
    ]);
    const second = await replaceSponsorships(testDatabase.db, billId, [
      sponsorship(billId, 'S001', 'sponsor'),
      { ...sponsorship(billId, 'C002'), withdrawnOn: '2026-02-01' },
      sponsorship(billId, 'C004'),
    ]);

    expect(second.removedCount).toBe(1);
    expect(second.restoredCount).toBe(0);
    expect(second.rows[0]?.id).toBe(first.rows[0]?.id);
    expect(second.rows[1]?.id).toBe(first.rows[1]?.id);
    expect(second.rows.map((row) => row.outcome)).toEqual(['unchanged', 'updated', 'inserted']);
    const live = await liveSponsorshipsOf(billId);
    expect(live.map((row) => row.sourceKey)).toEqual(['C002', 'C004', 'S001']);
    expect(live.find((row) => row.sourceKey === 'C002')?.withdrawnOn).toBe('2026-02-01');
    // The stale row is kept, marked, with the id it had.
    const stale = (await sponsorshipsOf(billId)).find((row) => row.sourceKey === 'C003');
    expect(stale?.id).toBe(first.rows[2]?.id);
    expect(stale?.removedAt).toBeInstanceOf(Date);
  });

  it('marks every child removed when given an empty set, deleting none', async () => {
    const billId = await createBill(await createSession(), 1);
    await replaceSponsorships(testDatabase.db, billId, [
      sponsorship(billId, 'C002'),
      sponsorship(billId, 'C003'),
    ]);
    const result = await replaceSponsorships(testDatabase.db, billId, []);

    expect(result).toEqual({ rows: [], removedCount: 2, restoredCount: 0 });
    expect(await liveSponsorshipsOf(billId)).toHaveLength(0);
    const stored = await sponsorshipsOf(billId);
    expect(stored).toHaveLength(2);
    expect(stored.every((row) => row.removedAt instanceof Date)).toBe(true);
  });

  it('touches only the named parent', async () => {
    const sessionId = await createSession();
    const billA = await createBill(sessionId, 1);
    const billB = await createBill(sessionId, 2);
    await replaceSponsorships(testDatabase.db, billB, [sponsorship(billB, 'C002')]);
    await replaceSponsorships(testDatabase.db, billA, [sponsorship(billA, 'C002')]);
    await replaceSponsorships(testDatabase.db, billA, []);

    expect(await liveSponsorshipsOf(billA)).toHaveLength(0);
    expect(await sponsorshipsOf(billA)).toHaveLength(1);
    const [otherParents] = await sponsorshipsOf(billB);
    expect(await liveSponsorshipsOf(billB)).toHaveLength(1);
    expect(otherParents?.removedAt).toBeNull();
  });

  it('rejects rows that name a different parent before writing anything', async () => {
    const sessionId = await createSession();
    const billA = await createBill(sessionId, 1);
    const billB = await createBill(sessionId, 2);
    await expect(
      replaceSponsorships(testDatabase.db, billA, [
        sponsorship(billA, 'C001'),
        sponsorship(billB, 'C002'),
      ]),
    ).rejects.toThrow(ChildParentMismatchError);
    const [total] = await testDatabase.db.select({ value: count() }).from(sponsorships);
    expect(total?.value).toBe(0);
  });

  it('rejects duplicate and empty child keys', async () => {
    const billId = await createBill(await createSession(), 1);
    await expect(
      replaceSponsorships(testDatabase.db, billId, [
        sponsorship(billId, 'C001'),
        sponsorship(billId, 'C001'),
      ]),
    ).rejects.toThrow(DuplicateKeyInBatchError);
    await expect(
      replaceSponsorships(testDatabase.db, billId, [sponsorship(billId, '')]),
    ).rejects.toThrow(InvalidLoaderArgumentError);
  });

  it('participates in the caller transaction: a rollback restores the previous set', async () => {
    const billId = await createBill(await createSession(), 1);
    const original = await replaceSponsorships(testDatabase.db, billId, [
      sponsorship(billId, 'C001'),
      sponsorship(billId, 'C002'),
    ]);
    await expect(
      withTransaction(testDatabase.db, async (transaction) => {
        await replaceSponsorships(transaction, billId, [sponsorship(billId, 'C009')]);
        transaction.rollback();
      }),
    ).rejects.toThrow(TransactionRollbackError);

    const stored = await sponsorshipsOf(billId);
    expect(stored.map((row) => row.id).sort()).toEqual(original.rows.map((row) => row.id).sort());
    // The marks rolled back with the rest: the previous set is live, not merely present.
    expect(stored.every((row) => row.removedAt === null)).toBe(true);
  });

  it('works with another key column, e.g. vote positions keyed by voter_key', async () => {
    const sessionId = await createSession();
    const voteId = singleRow(
      await testDatabase.db
        .insert(votes)
        .values({
          level: 'federal',
          chamber: 'senate',
          source: 'senate_gov',
          sourceId: '119-2-00001',
          sessionId,
          votedOn: '2026-01-20',
          question: 'On the Cloture Motion',
          result: 'Agreed to',
        })
        .returning({ id: votes.id }),
      'vote',
    ).id;
    const positions = [
      { voteId, voterKey: 'S391', voterName: 'Young', option: 'yes', rawOption: 'Yea' },
      { voteId, voterKey: 'S429', voterName: 'Banks', option: 'no', rawOption: 'Nay' },
    ] as const;
    const replace = () =>
      replaceChildSet(testDatabase.db, {
        table: votePositions,
        parentColumn: votePositions.voteId,
        childKeyColumn: votePositions.voterKey,
        parentId: voteId,
        rows: positions,
        managedColumns: ['voterName', 'option', 'rawOption'],
      });
    const first = await replace();
    const second = await replace();

    expect(first.rows.map((row) => row.childKey)).toEqual(['S391', 'S429']);
    expect(second.rows.map((row) => row.id)).toEqual(first.rows.map((row) => row.id));
    expect(second.removedCount).toBe(0);
  });

  it('does not rewrite unchanged children: their updated_at stays put', async () => {
    const billId = await createBill(await createSession(), 1);
    const version = (sourceKey: string, sequence: number, name: string) => ({
      billId,
      sourceKey,
      sequence,
      name,
    });
    const replaceVersions = (rows: ReadonlyArray<ReturnType<typeof version>>) =>
      replaceChildSet(testDatabase.db, {
        table: billVersions,
        parentColumn: billVersions.billId,
        childKeyColumn: billVersions.sourceKey,
        parentId: billId,
        rows,
        managedColumns: ['sequence', 'name'],
      });
    await replaceVersions([version('ih', 1, 'Introduced'), version('eh', 2, 'Engrossed')]);
    const updatedAtOf = async (): Promise<ReadonlyMap<string, number>> =>
      new Map(
        (
          await testDatabase.db
            .select({ sourceKey: billVersions.sourceKey, updatedAt: billVersions.updatedAt })
            .from(billVersions)
            .where(eq(billVersions.billId, billId))
        ).map((row) => [row.sourceKey, row.updatedAt.getTime()]),
      );
    const before = await updatedAtOf();
    await new Promise((resolve) => setTimeout(resolve, 5));

    const result = await replaceVersions([
      version('ih', 1, 'Introduced'),
      version('eh', 2, 'Engrossed (corrected)'),
      version('enr', 3, 'Enrolled'),
    ]);

    expect(result.rows.map(({ childKey, outcome }) => `${childKey}:${outcome}`)).toEqual([
      'ih:unchanged',
      'eh:updated',
      'enr:inserted',
    ]);
    const after = await updatedAtOf();
    expect(after.get('ih')).toBe(before.get('ih'));
    expect(after.get('eh')).toBeGreaterThan(before.get('eh') ?? Number.POSITIVE_INFINITY);
  });

  it('resolves unchanged children chunk by chunk', async () => {
    const billId = await createBill(await createSession(), 1);
    const keys = ['C1', 'C2', 'C3', 'C4', 'C5'];
    const replaceInChunks = (rows: ReadonlyArray<SponsorshipInsert>) =>
      replaceChildSet(testDatabase.db, {
        table: sponsorships,
        parentColumn: sponsorships.billId,
        childKeyColumn: sponsorships.sourceKey,
        parentId: billId,
        rows,
        managedColumns: SPONSORSHIP_MANAGED_COLUMNS,
        maxRowsPerStatement: 2,
      });
    const first = await replaceInChunks(keys.map((key) => sponsorship(billId, key)));

    const second = await replaceInChunks([
      sponsorship(billId, 'C5'),
      { ...sponsorship(billId, 'C2'), withdrawnOn: '2026-03-01' },
      sponsorship(billId, 'C1'),
      sponsorship(billId, 'C6'),
    ]);

    expect(second.rows.map(({ childKey, outcome }) => `${childKey}:${outcome}`)).toEqual([
      'C5:unchanged',
      'C2:updated',
      'C1:unchanged',
      'C6:inserted',
    ]);
    expect(second.removedCount).toBe(2);
    const firstIds = new Map(first.rows.map((row) => [row.childKey, row.id]));
    expect(second.rows[0]?.id).toBe(firstIds.get('C5'));
    expect(second.rows[2]?.id).toBe(firstIds.get('C1'));
  });

  it('runs concurrent replacements of one parent one after the other: no deadlock, and one call wins whole', async () => {
    const billId = await createBill(await createSession(), 1);
    await replaceSponsorships(
      testDatabase.db,
      billId,
      ['C1', 'C2', 'C3'].map((sourceKey) => sponsorship(billId, sourceKey)),
    );
    const lockSponsorship = (sourceKey: string) => (transaction: DatabaseExecutor) =>
      transaction
        .select({ id: sponsorships.id })
        .from(sponsorships)
        .where(and(eq(sponsorships.billId, billId), eq(sponsorships.sourceKey, sourceKey)))
        .for('update');
    const keepOnly = (sourceKey: string) => (database: Database) =>
      replaceSponsorships(database, billId, [sponsorship(billId, sourceKey)]);

    // A keeps C1 and marks C2 and C3 removed; B keeps C3 and marks C1 and C2. C2 (A's first stale
    // row) is released first, then C1 (B's). Unserialized, A would mark C2 and C3 and then queue
    // for C1 behind B, and B would mark C1 and then wait for C2, which A holds: a deadlock on
    // every run, however each statement orders its rows.
    const results = await runWritersBehindLocks({
      connectionString: resolveTestDatabaseConnectionString(),
      lockStages: [lockSponsorship('C2'), lockSponsorship('C1')],
      writers: [keepOnly('C1'), keepOnly('C3')],
    });

    // The call that ran first marked two children removed; the second marked the first one's
    // survivor, restored the one child it keeps (the first call had removed it), and left exactly
    // its own set live, not a union of both.
    expect(
      results.map((result) => result.removedCount).toSorted((left, right) => left - right),
    ).toEqual([1, 2]);
    const ranSecond = results.find((result) => result.removedCount === 1);
    expect(ranSecond?.rows.map((row) => row.outcome)).toEqual(['restored']);
    expect(ranSecond?.restoredCount).toBe(1);
    const live = await liveSponsorshipsOf(billId);
    expect(live.map((row) => row.sourceKey)).toEqual(ranSecond?.rows.map((row) => row.childKey));
    expect(await sponsorshipsOf(billId)).toHaveLength(3);
  });

  describe('managed columns: omitted = untouched', () => {
    function billVersion(billId: string, sourceKey: string, sequence: number, name: string) {
      return {
        billId,
        sourceKey,
        sequence,
        name,
        publishedOn: '2026-01-10',
        links: [{ media_type: 'text/html', url: `https://example.org/${sourceKey}.htm` }],
        textUrl: `https://example.org/${sourceKey}.htm`,
      };
    }

    function replaceVersions(billId: string, rows: ReadonlyArray<ReturnType<typeof billVersion>>) {
      return replaceChildSet(testDatabase.db, {
        table: billVersions,
        parentColumn: billVersions.billId,
        childKeyColumn: billVersions.sourceKey,
        parentId: billId,
        rows,
        managedColumns: BILL_VERSION_LIST_COLUMNS,
      });
    }

    it('re-syncing bill versions keeps the fetched text of surviving versions', async () => {
      const billId = await createBill(await createSession(), 1);
      const first = await replaceVersions(billId, [
        billVersion(billId, 'ih', 1, 'Introduced in House'),
        billVersion(billId, 'eh', 2, 'Engrossed in House'),
      ]);
      const textFetchedAt = new Date('2026-09-05T10:00:00.000Z');
      // The text fetcher (a later stage) owns these columns.
      await testDatabase.db
        .update(billVersions)
        .set({ textContent: 'SECTION 1. ...', textSha256: 'abc123', textFetchedAt })
        .where(eq(billVersions.billId, billId));

      const second = await replaceVersions(billId, [
        billVersion(billId, 'ih', 1, 'Introduced in House'),
        billVersion(billId, 'eh', 2, 'Engrossed in House (corrected)'),
      ]);

      expect(second.rows.map((row) => row.id)).toEqual(first.rows.map((row) => row.id));
      const stored = await testDatabase.db
        .select()
        .from(billVersions)
        .where(eq(billVersions.billId, billId))
        .orderBy(billVersions.sequence);
      expect(stored.map((row) => row.name)).toEqual([
        'Introduced in House',
        'Engrossed in House (corrected)',
      ]);
      for (const row of stored) {
        expect(row).toMatchObject({ textContent: 'SECTION 1. ...', textSha256: 'abc123' });
        expect(row.textFetchedAt).toEqual(textFetchedAt);
      }
    });

    it('clears a managed column the new set explicitly sets to null', async () => {
      const billId = await createBill(await createSession(), 1);
      await replaceSponsorships(testDatabase.db, billId, [
        { ...sponsorship(billId, 'C001'), withdrawnOn: '2026-02-01' },
      ]);

      await replaceSponsorships(testDatabase.db, billId, [sponsorship(billId, 'C001')]);

      const [stored] = await sponsorshipsOf(billId);
      expect(stored?.withdrawnOn).toBeNull();
    });

    it('rejects a row with no value for a managed column before touching the existing set', async () => {
      const billId = await createBill(await createSession(), 1);
      await replaceSponsorships(testDatabase.db, billId, [
        sponsorship(billId, 'C001'),
        sponsorship(billId, 'C002'),
      ]);
      const { withdrawnOn: _omitted, ...incomplete } = sponsorship(billId, 'C003');

      await expect(
        replaceSponsorships(testDatabase.db, billId, [sponsorship(billId, 'C001'), incomplete]),
      ).rejects.toThrow(/Row 1 for "sponsorships" has no value for managed column "withdrawnOn"/);
      expect((await sponsorshipsOf(billId)).map((row) => row.sourceKey)).toEqual(['C001', 'C002']);
    });
  });
});
