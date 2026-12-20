/**
 * Round 2 (delta): attacks the loader contract fixed in the M1-02 review
 * (docs/design/schema.md "Loader contract"), independently of round 1's own test cases.
 *
 * Covers: managedColumns semantics on jsonb/text[] columns and on the specific columns the review
 * cited (legislator email/party, bill detail_fetched_at/significance); per-row outcomes and the
 * "unchanged rows are not written" guarantee; xmax-based outcome detection when the caller supplies
 * its own transaction; concurrent upserts from separate connections; and the duplicate-key error
 * message's storability.
 */
import { count, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseExecutor } from '../client.js';
import { DuplicateKeyInBatchError } from '../errors.js';
import { type BillInsert, bills, legislativeSessions } from '../schema/legislation.js';
import { ingestRuns } from '../schema/operations.js';
import { type LegislatorInsert, legislators } from '../schema/people.js';
import { type VoteInsert, votes } from '../schema/votes.js';
import { runWritersBehindLocks } from '../testing/lock-contention.js';
import { singleRow } from '../testing/rows.js';
import { resolveTestDatabaseConnectionString } from '../testing/test-database.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { withTransaction } from '../with-transaction.js';
import { type SourceKeyFields, upsertBySourceKey } from './upsert-by-source-key.js';
import { countUpsertOutcomes } from './upsert-outcome.js';

const LEGISLATOR_MANAGED_BASE = ['level', 'slug', 'displayName'] as const;

// biome-ignore lint/suspicious/noControlCharactersInRegex: the point of this pattern is to detect the absence of control characters in a storable error message.
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;

function legislatorRow(
  sourceId: string,
  overrides: Partial<LegislatorInsert> = {},
): LegislatorInsert & SourceKeyFields {
  return {
    level: 'federal',
    source: 'congress_gov',
    sourceId,
    slug: `member-${sourceId.toLowerCase()}`,
    displayName: `Member ${sourceId}`,
    ...overrides,
  };
}

function billRow(
  sourceId: string,
  sessionId: string,
  overrides: Partial<BillInsert> = {},
): BillInsert & SourceKeyFields {
  return {
    level: 'federal',
    source: 'congress_gov',
    sourceId,
    sessionId,
    chamber: 'house',
    billType: 'hr',
    number: 1000,
    identifier: `H.R. ${sourceId}`,
    slug: `hr-${sourceId.toLowerCase()}-119`,
    title: `Bill ${sourceId}`,
    ...overrides,
  };
}

function voteRow(
  sourceId: string,
  sessionId: string,
  overrides: Partial<VoteInsert> = {},
): VoteInsert & SourceKeyFields {
  return {
    level: 'federal',
    chamber: 'senate',
    source: 'senate_gov',
    sourceId,
    sessionId,
    votedOn: '2026-01-15',
    question: 'On Passage',
    result: 'Passed',
    ...overrides,
  };
}

describe('upsertBySourceKey: round 2 (loader contract delta)', () => {
  const testDatabase = useTestDatabase();

  async function countLegislators(): Promise<number> {
    const [row] = await testDatabase.db.select({ value: count() }).from(legislators);
    return row?.value ?? 0;
  }

  /** Stored row plus `xmin`, which changes whenever Postgres writes a new row version. */
  async function storedLegislator(sourceId: string) {
    return singleRow(
      await testDatabase.db
        .select({ ...getTableColumns(legislators), xmin: sql<string>`xmin::text` })
        .from(legislators)
        .where(eq(legislators.sourceId, sourceId)),
      `legislator ${sourceId}`,
    );
  }

  async function storedBill(sourceId: string) {
    return singleRow(
      await testDatabase.db
        .select({ ...getTableColumns(bills), xmin: sql<string>`xmin::text` })
        .from(bills)
        .where(eq(bills.sourceId, sourceId)),
      `bill ${sourceId}`,
    );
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

  async function createSession(): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'federal', identifier: '119', name: '119th Congress' })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
  }

  describe('managedColumns semantics', () => {
    it('re-upserting a legislator without email/party leaves the stored values intact', async () => {
      await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('B001', { email: 'b001@example.gov', party: 'Republican' })],
        { managedColumns: [...LEGISLATOR_MANAGED_BASE, 'email', 'party'] },
      );
      const before = await storedLegislator('B001');

      // A later sync only knows the display name; it must not have to know about, or erase, email/party.
      const [result] = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('B001', { displayName: 'Member B001 (renamed)' })],
        { managedColumns: LEGISLATOR_MANAGED_BASE },
      );
      const after = await storedLegislator('B001');

      expect(result?.outcome).toBe('updated');
      expect(after.email).toBe(before.email);
      expect(after.party).toBe(before.party);
      expect(after.displayName).toBe('Member B001 (renamed)');
    });

    it('re-upserting a bill from a list payload leaves detail_fetched_at and significance intact', async () => {
      const sessionId = await createSession();
      const listManaged = [
        'level',
        'chamber',
        'billType',
        'number',
        'identifier',
        'title',
      ] as const;
      await upsertBySourceKey(testDatabase.db, bills, [billRow('B1', sessionId)], {
        managedColumns: listManaged,
      });
      // A separate hydration stage sets these; a list re-sync must never clobber them.
      const detailFetchedAt = new Date('2026-02-01T00:00:00.000Z');
      await testDatabase.db
        .update(bills)
        .set({ detailFetchedAt, significance: 72, significanceSource: 'rule' })
        .where(eq(bills.sourceId, 'B1'));
      const before = await storedBill('B1');

      await upsertBySourceKey(
        testDatabase.db,
        bills,
        [billRow('B1', sessionId, { title: 'Renamed title', latestActionText: 'Passed House' })],
        { managedColumns: [...listManaged, 'latestActionText'] },
      );
      const after = await storedBill('B1');

      expect(after.detailFetchedAt?.getTime()).toBe(before.detailFetchedAt?.getTime());
      expect(after.significance).toBe(before.significance);
      expect(after.significanceSource).toBe(before.significanceSource);
      expect(after.title).toBe('Renamed title');
      expect(after.latestActionText).toBe('Passed House');
    });

    it('explicitly listing a column and passing null clears the stored value', async () => {
      await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('B001', { party: 'Republican' })],
        { managedColumns: [...LEGISLATOR_MANAGED_BASE, 'party'] },
      );

      const [result] = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('B001', { party: null })],
        { managedColumns: [...LEGISLATOR_MANAGED_BASE, 'party'] },
      );
      const after = await storedLegislator('B001');

      expect(result?.outcome).toBe('updated');
      expect(after.party).toBeNull();
    });

    it('rejects a row missing a managed column before writing anything in the batch, including sibling rows', async () => {
      await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('B001', { party: 'Republican', email: 'b001@example.gov' })],
        { managedColumns: [...LEGISLATOR_MANAGED_BASE, 'email'] },
      );
      const before = await storedLegislator('B001');
      const beforeCount = await countLegislators();

      // C003 never sets "email" (undefined, not null), which is listed as managed: must fail fast.
      await expect(
        upsertBySourceKey(
          testDatabase.db,
          legislators,
          [
            legislatorRow('B001', { party: 'Independent', email: 'b001-new@example.gov' }),
            legislatorRow('A002', { email: 'a002@example.gov' }),
            legislatorRow('C003'),
          ],
          { managedColumns: [...LEGISLATOR_MANAGED_BASE, 'email'] },
        ),
      ).rejects.toThrow(/Row 2 for "legislators" has no value for managed column "email"/);

      expect(await countLegislators()).toBe(beforeCount);
      expect(await storedLegislator('B001')).toEqual(before);
      await expect(storedLegislator('A002')).rejects.toThrow();
    });

    it('treats jsonb with the same content in a different key order as unchanged', async () => {
      const raw = { source: 'x', flags: { a: 1, b: 2 }, tags: ['x', 'y'] };
      await upsertBySourceKey(testDatabase.db, legislators, [legislatorRow('B001', { raw })], {
        managedColumns: ['raw'],
      });
      const before = await storedLegislator('B001');

      const reordered = { tags: ['x', 'y'], flags: { b: 2, a: 1 }, source: 'x' };
      const [result] = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('B001', { raw: reordered })],
        { managedColumns: ['raw'] },
      );
      const after = await storedLegislator('B001');

      expect(result?.outcome).toBe('unchanged');
      expect(after.xmin).toBe(before.xmin);
      expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    });

    it('updates and unchanged-detects the jsonb array column votes.documents, ignoring key order within entries', async () => {
      const sessionId = await createSession();
      const documentsV1 = [
        { type: 'S.', number: '123', title: null },
        { type: 'PN', number: null, title: 'Nomination' },
      ];
      await upsertBySourceKey(
        testDatabase.db,
        votes,
        [voteRow('V1', sessionId, { documents: documentsV1 })],
        { managedColumns: ['documents'] },
      );
      const before = await storedVote('V1');

      // Same documents, each object's keys reordered: must still be "unchanged".
      const reordered = [
        { number: '123', type: 'S.', title: null },
        { title: 'Nomination', type: 'PN', number: null },
      ];
      const [unchanged] = await upsertBySourceKey(
        testDatabase.db,
        votes,
        [voteRow('V1', sessionId, { documents: reordered })],
        { managedColumns: ['documents'] },
      );
      const afterReorder = await storedVote('V1');

      const changed = [...documentsV1, { type: 'PN', number: '456', title: null }];
      const [updated] = await upsertBySourceKey(
        testDatabase.db,
        votes,
        [voteRow('V1', sessionId, { documents: changed })],
        { managedColumns: ['documents'] },
      );
      const afterChange = await storedVote('V1');

      expect(unchanged?.outcome).toBe('unchanged');
      expect(afterReorder.xmin).toBe(before.xmin);
      expect(updated?.outcome).toBe('updated');
      expect(afterChange.documents).toEqual(changed);
      expect(afterChange.xmin).not.toBe(afterReorder.xmin);
    });

    it('updates text[] column bills.subjects and treats element order as significant, unlike jsonb key order', async () => {
      const sessionId = await createSession();
      await upsertBySourceKey(
        testDatabase.db,
        bills,
        [billRow('B1', sessionId, { subjects: ['Health', 'Education'] })],
        { managedColumns: ['subjects'] },
      );
      const before = await storedBill('B1');

      const [same] = await upsertBySourceKey(
        testDatabase.db,
        bills,
        [billRow('B1', sessionId, { subjects: ['Health', 'Education'] })],
        { managedColumns: ['subjects'] },
      );
      const afterSame = await storedBill('B1');

      const [reordered] = await upsertBySourceKey(
        testDatabase.db,
        bills,
        [billRow('B1', sessionId, { subjects: ['Education', 'Health'] })],
        { managedColumns: ['subjects'] },
      );
      const afterReordered = await storedBill('B1');

      expect(same?.outcome).toBe('unchanged');
      expect(afterSame.xmin).toBe(before.xmin);
      // Arrays are ordered: the same elements in a different order count as a real change.
      expect(reordered?.outcome).toBe('updated');
      expect(afterReordered.subjects).toEqual(['Education', 'Health']);
      expect(afterReordered.xmin).not.toBe(afterSame.xmin);
    });
  });

  describe('outcomes', () => {
    it('reports inserted/updated/unchanged per row in a mixed batch and leaves the unchanged row genuinely unwritten', async () => {
      await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [
          legislatorRow('STABLE', { party: 'Independent' }),
          legislatorRow('CHANGING', { party: 'Republican' }),
        ],
        { managedColumns: [...LEGISLATOR_MANAGED_BASE, 'party'] },
      );
      const stableBefore = await storedLegislator('STABLE');
      const changingBefore = await storedLegislator('CHANGING');

      const result = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [
          legislatorRow('NEWROW', { party: 'Republican' }),
          legislatorRow('CHANGING', { party: 'Independent' }),
          legislatorRow('STABLE', { party: 'Independent' }), // same value as setup: genuinely unchanged
        ],
        { managedColumns: [...LEGISLATOR_MANAGED_BASE, 'party'] },
      );

      expect(result.map((row) => row.outcome)).toEqual(['inserted', 'updated', 'unchanged']);

      const stableAfter = await storedLegislator('STABLE');
      const changingAfter = await storedLegislator('CHANGING');
      expect(stableAfter.xmin).toBe(stableBefore.xmin);
      expect(stableAfter.updatedAt.getTime()).toBe(stableBefore.updatedAt.getTime());
      // A new row version proves the write; updated_at ordering would not, because the server's
      // now() can step backwards on a VM clock (M1-14 review: once by 88 ms).
      expect(changingAfter.xmin).not.toBe(changingBefore.xmin);
      expect(changingAfter.party).toBe('Independent');

      expect(countUpsertOutcomes(result)).toEqual({
        inserted: 1,
        updated: 1,
        unchanged: 1,
        restored: 0,
      });
    });

    it('managedColumns: [] makes the call insert-only: an existing row is left untouched even when the payload differs', async () => {
      await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('B001', { party: 'Republican', displayName: 'Original' })],
        { managedColumns: [...LEGISLATOR_MANAGED_BASE, 'party'] },
      );
      const before = await storedLegislator('B001');

      const result = await upsertBySourceKey(
        testDatabase.db,
        legislators,
        [legislatorRow('B001', { party: 'Independent', displayName: 'Changed' })],
        { managedColumns: [] },
      );
      const after = await storedLegislator('B001');

      expect(result[0]?.outcome).toBe('unchanged');
      expect(after).toEqual(before);
    });
  });

  describe('xmax-based outcome detection with a caller-supplied transaction', () => {
    it('reports inserted/unchanged/updated correctly when the executor is a transaction handle', async () => {
      const managed = { managedColumns: [...LEGISLATOR_MANAGED_BASE, 'party'] } as const;

      const inserted = await withTransaction(testDatabase.db, (tx) =>
        upsertBySourceKey(
          tx,
          legislators,
          [legislatorRow('B001', { party: 'Republican' })],
          managed,
        ),
      );
      expect(inserted[0]?.outcome).toBe('inserted');

      const unchanged = await withTransaction(testDatabase.db, (tx) =>
        upsertBySourceKey(
          tx,
          legislators,
          [legislatorRow('B001', { party: 'Republican' })],
          managed,
        ),
      );
      expect(unchanged[0]?.outcome).toBe('unchanged');

      const updated = await withTransaction(testDatabase.db, (tx) =>
        upsertBySourceKey(
          tx,
          legislators,
          [legislatorRow('B001', { party: 'Independent' })],
          managed,
        ),
      );
      expect(updated[0]?.outcome).toBe('updated');
    });

    it('reports insert then update then unchanged for two upserts of the same key inside one transaction', async () => {
      const managed = { managedColumns: [...LEGISLATOR_MANAGED_BASE, 'party'] } as const;

      const finalOutcome = await withTransaction(testDatabase.db, async (tx) => {
        const first = await upsertBySourceKey(
          tx,
          legislators,
          [legislatorRow('B001', { party: 'Republican' })],
          managed,
        );
        expect(first[0]?.outcome).toBe('inserted');

        const second = await upsertBySourceKey(
          tx,
          legislators,
          [legislatorRow('B001', { party: 'Independent' })],
          managed,
        );
        expect(second[0]?.outcome).toBe('updated');
        expect(second[0]?.id).toBe(first[0]?.id);

        const third = await upsertBySourceKey(
          tx,
          legislators,
          [legislatorRow('B001', { party: 'Independent' })],
          managed,
        );
        expect(third[0]?.outcome).toBe('unchanged');
        expect(third[0]?.id).toBe(first[0]?.id);
        return third[0]?.outcome;
      });

      expect(finalOutcome).toBe('unchanged');
      const after = await storedLegislator('B001');
      expect(after.party).toBe('Independent');
    });
  });

  describe('concurrent upserts from separate connections', () => {
    /** Enough keys that two reversed batches cross mid-statement, not only at their ends. */
    const RACING_KEYS = Array.from(
      { length: 12 },
      (_, index) => `K${String(index + 1).padStart(2, '0')}`,
    );
    /** Each round is one more chance for two opposite lock orders to cross. */
    const RACING_ROUNDS = 20;
    const RACING_WRITERS = ['A', 'B'] as const;
    type RacingWriter = (typeof RACING_WRITERS)[number];
    const RACING_MANAGED = {
      managedColumns: [...LEGISLATOR_MANAGED_BASE, 'party', 'websiteUrl'],
    } as const;

    function racingParty(writer: RacingWriter, round: number): string {
      return `From${writer}-${round}`;
    }

    function racingWebsite(writer: RacingWriter, round: number, sourceId: string): string {
      return `https://${writer.toLowerCase()}.example/${round}/${sourceId.toLowerCase()}`;
    }

    function racingRows(writer: RacingWriter, round: number, keys: ReadonlyArray<string>) {
      return keys.map((sourceId) =>
        legislatorRow(sourceId, {
          party: racingParty(writer, round),
          websiteUrl: racingWebsite(writer, round, sourceId),
        }),
      );
    }

    async function seedRacingKeys(keys: ReadonlyArray<string>): Promise<void> {
      await upsertBySourceKey(
        testDatabase.db,
        legislators,
        keys.map((sourceId) => legislatorRow(sourceId)),
        { managedColumns: LEGISLATOR_MANAGED_BASE },
      );
    }

    /**
     * Each row was written whole by one writer (its party and website agree), and one writer wrote
     * every row: row locks are held to commit, so whichever call wrote second overwrote them all.
     */
    async function expectOneWriterWonEveryRow(
      round: number,
      keys: ReadonlyArray<string>,
    ): Promise<void> {
      const stored = await testDatabase.db
        .select({
          sourceId: legislators.sourceId,
          party: legislators.party,
          websiteUrl: legislators.websiteUrl,
        })
        .from(legislators)
        .where(inArray(legislators.sourceId, [...keys]));
      expect(stored).toHaveLength(keys.length);
      const winners = stored.map((row) => {
        const winner = RACING_WRITERS.find(
          (writer) => row.websiteUrl === racingWebsite(writer, round, row.sourceId),
        );
        expect(winner, `row ${row.sourceId} in round ${round}`).toBeDefined();
        expect(row.party).toBe(winner === undefined ? undefined : racingParty(winner, round));
        return winner;
      });
      expect(new Set(winners).size).toBe(1);
    }

    it('two concurrent calls for overlapping keys in opposite orders never deadlock, round after round, and leave one self-consistent row per key', async () => {
      await seedRacingKeys(RACING_KEYS);
      const connectionString = resolveTestDatabaseConnectionString();
      const clientA = createDatabase({ connectionString, maxConnections: 2 });
      const clientB = createDatabase({ connectionString, maxConnections: 2 });
      try {
        // Connect both pools first, so connection setup cannot keep the first round's calls apart.
        await Promise.all([clientA.pool.query('select 1'), clientB.pool.query('select 1')]);
        for (let round = 0; round < RACING_ROUNDS; round += 1) {
          // Reversed key order relative to A: the scenario that deadlocks if row locks are taken
          // in caller-supplied order and held across the whole statement.
          const keysFromB = RACING_KEYS.toReversed();
          const [resultA, resultB] = await Promise.all([
            upsertBySourceKey(
              clientA.db,
              legislators,
              racingRows('A', round, RACING_KEYS),
              RACING_MANAGED,
            ),
            upsertBySourceKey(
              clientB.db,
              legislators,
              racingRows('B', round, keysFromB),
              RACING_MANAGED,
            ),
          ]);

          // Results stay in each caller's order, whatever order the rows were written in.
          expect(resultA.map((row) => row.sourceId)).toEqual(RACING_KEYS);
          expect(resultB.map((row) => row.sourceId)).toEqual(keysFromB);
          await expectOneWriterWonEveryRow(round, RACING_KEYS);
        }
        expect(await countLegislators()).toBe(RACING_KEYS.length);
      } finally {
        await clientA.close();
        await clientB.close();
      }
    });

    it('two calls lined up behind locked rows queue instead of deadlocking, on every run', async () => {
      const keys = ['K1', 'K2'];
      await seedRacingKeys(keys);
      const lockLegislator = (sourceId: string) => (transaction: DatabaseExecutor) =>
        transaction
          .select({ id: legislators.id })
          .from(legislators)
          .where(eq(legislators.sourceId, sourceId))
          .for('update');

      // K1 and K2 are held by two other transactions, released one after the other. Written in
      // caller order, A would block on K1 and B on K2; releasing K1 lets A take it and queue for
      // K2 behind B, and releasing K2 then lets B take K2 and wait for K1: a deadlock on every
      // run. Written in key order, both calls queue for K1 and the second waits for the first.
      const results = await runWritersBehindLocks({
        connectionString: resolveTestDatabaseConnectionString(),
        lockStages: [lockLegislator('K1'), lockLegislator('K2')],
        writers: [
          (database) =>
            upsertBySourceKey(database, legislators, racingRows('A', 0, keys), RACING_MANAGED),
          (database) =>
            upsertBySourceKey(
              database,
              legislators,
              racingRows('B', 0, keys.toReversed()),
              RACING_MANAGED,
            ),
        ],
      });

      expect(results.map((result) => result.map((row) => row.sourceId))).toEqual([
        ['K1', 'K2'],
        ['K2', 'K1'],
      ]);
      // Each call found rows written by the seed or by the other call, so each updated both.
      expect(results.map(countUpsertOutcomes)).toEqual([
        { inserted: 0, updated: 2, unchanged: 0, restored: 0 },
        { inserted: 0, updated: 2, unchanged: 0, restored: 0 },
      ]);
      await expectOneWriterWonEveryRow(0, keys);
      expect(await countLegislators()).toBe(keys.length);
    });
  });

  describe('duplicate-key error message', () => {
    it('contains no control characters and can be stored into ingest_runs.error', async () => {
      const messyId = 'B\u0000001\tX\u007f';
      let caught: unknown;
      try {
        await upsertBySourceKey(
          testDatabase.db,
          legislators,
          [
            legislatorRow(messyId),
            legislatorRow('A002'),
            legislatorRow(messyId, { slug: 'other-slug' }),
          ],
          { managedColumns: LEGISLATOR_MANAGED_BASE },
        );
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(DuplicateKeyInBatchError);
      const message = caught instanceof Error ? caught.message : '';
      expect(message).not.toMatch(CONTROL_CHARACTER_PATTERN);
      expect(await countLegislators()).toBe(0);

      const { id: runId } = singleRow(
        await testDatabase.db
          .insert(ingestRuns)
          .values({ source: 'congress_gov', scope: 'test:duplicate-key-message', error: message })
          .returning({ id: ingestRuns.id }),
        'inserted ingest run',
      );
      const stored = singleRow(
        await testDatabase.db
          .select({ error: ingestRuns.error })
          .from(ingestRuns)
          .where(eq(ingestRuns.id, runId)),
        'ingest run',
      );

      expect(stored.error).toBe(message);
      expect(stored.error ?? '').not.toMatch(CONTROL_CHARACTER_PATTERN);
    });
  });
});
