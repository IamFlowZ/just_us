import {
  billActions,
  bills,
  billVersions,
  notRemoved,
  seedAll,
  sponsorships,
  votePositions,
  votes,
} from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesBillDto } from '../client/dtos.js';
import { OpenStatesVoteKeyConflictError } from '../errors.js';
import { bundleOf, readSession2026Id, withRegeneratedUuids } from '../test-support/bill-bundles.js';
import { recordedBill } from '../test-support/recorded-fixtures.js';
import { isUniqueViolation, loadBillBundle } from './load-bill-bundle.js';
import { readExistingBillState } from './read-existing-bill-state.js';

/** Every table the bill loader writes a set of: a DELETE on any of them fails the test. */
const SOFT_DELETE_TABLES = [
  'bill_actions',
  'bill_versions',
  'sponsorships',
  'vote_positions',
  'votes',
];

describe('loadBillBundle', () => {
  const database = useTestDatabase();
  let sessionId = '';

  beforeEach(async () => {
    await seedAll(database.db);
    sessionId = await readSession2026Id(database.db);
  });

  /** Proves the whole scenario soft-deletes only. */
  function withoutDeletes(scenario: () => Promise<void>): Promise<void> {
    return withDeletesForbidden(database.pool, SOFT_DELETE_TABLES, scenario);
  }

  async function load(bill: OpenStatesBillDto) {
    const existing = await readExistingBillState(database.db, bill.id);
    const bundle = bundleOf(
      bill,
      sessionId,
      existing === null ? {} : { previous: existing.previous },
    );
    return loadBillBundle(database.db, bundle, existing);
  }

  async function votesOf(billSourceId: string) {
    const [bill] = await database.db
      .select({ id: bills.id })
      .from(bills)
      .where(eq(bills.sourceId, billSourceId));
    return database.db
      .select({
        id: votes.id,
        sourceId: votes.sourceId,
        removedAt: votes.removedAt,
        updatedAt: votes.updatedAt,
      })
      .from(votes)
      .where(eq(votes.billId, bill?.id ?? ''))
      .orderBy(asc(votes.sourceId));
  }

  async function allIds() {
    const { db } = database;
    const ids = (rows: readonly { id: string }[]): string[] => rows.map((row) => row.id).sort();
    return {
      bills: ids(await db.select({ id: bills.id }).from(bills)),
      actions: ids(await db.select({ id: billActions.id }).from(billActions)),
      versions: ids(await db.select({ id: billVersions.id }).from(billVersions)),
      sponsorships: ids(await db.select({ id: sponsorships.id }).from(sponsorships)),
      votes: ids(await db.select({ id: votes.id }).from(votes)),
      positions: ids(await db.select({ id: votePositions.id }).from(votePositions)),
    };
  }

  it('inserts a bill with every child set; a re-run writes nothing; regenerated upstream UUIDs create no rows', () =>
    withoutDeletes(async () => {
      const hb1065 = recordedBill('HB 1065');
      expect(await load(hb1065)).toMatchObject({
        billOutcome: 'inserted',
        sponsorships: { inserted: 5 },
        actions: { inserted: 24 },
        versions: { inserted: 5 },
        votesInserted: 2,
      });
      const [vote231] = await database.db
        .select()
        .from(votes)
        .where(eq(votes.sourceId, 'in:2026:senate:rc:231'));
      expect(vote231).toMatchObject({
        rollCallNumber: 231,
        yesCount: 47,
        noCount: 1,
        notVotingCount: 2,
        passed: true,
        motionKind: 'passage',
        question: 'HB 1065 - Niemeyer - 3rd Reading',
      });
      expect(
        await database.db
          .select()
          .from(votePositions)
          .where(eq(votePositions.voteId, vote231?.id ?? '')),
      ).toHaveLength(50);
      const ids = await allIds();

      expect(await load(hb1065)).toMatchObject({
        billOutcome: 'unchanged',
        sponsorships: { inserted: 0, updated: 0, unchanged: 5, restored: 0, removed: 0 },
        actions: { inserted: 0, updated: 0, unchanged: 24, restored: 0, removed: 0 },
        versions: { inserted: 0, updated: 0, unchanged: 5, restored: 0, removed: 0 },
        positions: { inserted: 0, updated: 0, restored: 0, removed: 0 },
        votesInserted: 0,
        votesChanged: 0,
        votesUnchanged: 2,
        votesRestored: 0,
        votesRemoved: 0,
      });
      expect(await load(withRegeneratedUuids(hb1065))).toMatchObject({
        votesInserted: 0,
        votesRemoved: 0,
        sponsorships: { inserted: 0, removed: 0 },
        actions: { inserted: 0, removed: 0 },
        versions: { inserted: 0, removed: 0 },
      });
      expect(await allIds()).toEqual(ids);
    }));

  it('updates a corrected action in place; a withdrawn sponsor is marked removed and restored when it returns', () =>
    withoutDeletes(async () => {
      const hb1065 = recordedBill('HB 1065');
      await load(hb1065);
      const ids = await allIds();
      const withdrawn = await load({
        ...hb1065,
        actions: hb1065.actions.map((action) =>
          action.order === 1
            ? { ...action, description: `${action.description} (corrected)` }
            : action,
        ),
        sponsorships: hb1065.sponsorships.filter(
          (sponsorship) => sponsorship.classification !== 'cosponsor',
        ),
      });
      expect(withdrawn.actions).toMatchObject({ updated: 1, inserted: 0, removed: 0 });
      expect(withdrawn.sponsorships).toMatchObject({ removed: 1, inserted: 0 });
      const removed = await database.db
        .select()
        .from(sponsorships)
        .where(isNotNull(sponsorships.removedAt));
      expect(removed.map((row) => row.role)).toEqual(['cosponsor']);
      expect((await load(hb1065)).sponsorships).toMatchObject({ restored: 1, inserted: 0 });
      expect(await allIds()).toEqual(ids);
    }));

  it("marks a vanished vote removed (positions intact) and restores it with the same id; another bill's votes are never touched", () =>
    withoutDeletes(async () => {
      const hb1065 = recordedBill('HB 1065');
      const sb164 = recordedBill('SB 164');
      await load(hb1065);
      await load(sb164);
      const sb164Votes = await votesOf(sb164.id);
      expect(sb164Votes).toHaveLength(2);
      const [vote231] = await database.db
        .select()
        .from(votes)
        .where(eq(votes.sourceId, 'in:2026:senate:rc:231'));

      const vanished = await load({
        ...hb1065,
        votes: hb1065.votes.filter((vote) => !vote.sources[0]?.url.endsWith('HB1065.231_S.pdf')),
      });
      expect(vanished).toMatchObject({
        votesRemoved: 1,
        removedVoteKeys: ['in:2026:senate:rc:231'],
        votesUnchanged: 1,
      });
      expect(
        (await votesOf(hb1065.id)).map((vote) => [vote.sourceId, vote.removedAt === null]),
      ).toEqual([
        ['in:2026:house:rc:168', true],
        ['in:2026:senate:rc:231', false],
      ]);
      const livePositions = await database.db
        .select()
        .from(votePositions)
        .where(and(eq(votePositions.voteId, vote231?.id ?? ''), isNull(votePositions.removedAt)));
      expect(livePositions).toHaveLength(50);
      expect(
        await database.db
          .select()
          .from(votes)
          .where(and(eq(votes.billId, vote231?.billId ?? ''), notRemoved(votes))),
      ).toHaveLength(1);

      // Every HB 1065 vote vanishes: SB 164's votes keep their rows, marks and timestamps.
      await load({ ...hb1065, votes: [] });
      expect((await votesOf(hb1065.id)).every((vote) => vote.removedAt !== null)).toBe(true);
      expect(await votesOf(sb164.id)).toEqual(sb164Votes);

      expect(await load(hb1065)).toMatchObject({
        votesRestored: 2,
        votesInserted: 0,
        votesRemoved: 0,
      });
      const [restored] = await database.db
        .select()
        .from(votes)
        .where(eq(votes.sourceId, 'in:2026:senate:rc:231'));
      expect(restored).toMatchObject({ id: vote231?.id, removedAt: null });
      expect(await votesOf(sb164.id)).toEqual(sb164Votes);
    }));

  it('keeps the roll-call key through a motion-text correction; under the hash key re-keys in one transaction; a missing vote set leaves votes alone', () =>
    withoutDeletes(async () => {
      const hb1065 = recordedBill('HB 1065');
      await load(hb1065);
      const [before231] = await database.db
        .select()
        .from(votes)
        .where(eq(votes.sourceId, 'in:2026:senate:rc:231'));
      const corrected = await load({
        ...hb1065,
        votes: hb1065.votes.map((vote) => ({
          ...vote,
          motion_text: `${vote.motion_text} (corrected)`,
        })),
      });
      expect(corrected).toMatchObject({ votesInserted: 0, votesRemoved: 0, votesChanged: 2 });
      const [after231] = await database.db
        .select()
        .from(votes)
        .where(eq(votes.sourceId, 'in:2026:senate:rc:231'));
      expect(after231?.id).toBe(before231?.id);

      const existing = await readExistingBillState(database.db, hb1065.id);
      const before = await votesOf(hb1065.id);
      expect(
        await loadBillBundle(
          database.db,
          { ...bundleOf(hb1065, sessionId), votes: null },
          existing,
        ),
      ).toMatchObject({ votesProvided: false, votesRemoved: 0 });
      expect(await votesOf(hb1065.id)).toEqual(before);

      // Synthetic: no parseable roll-call PDF, so the key hashes bill, start and motion text.
      const withoutPdf = (suffix: string): OpenStatesBillDto => ({
        ...hb1065,
        votes: hb1065.votes
          .slice(0, 1)
          .map((vote) => ({ ...vote, motion_text: `${vote.motion_text}${suffix}`, sources: [] })),
      });
      await load(withoutPdf(''));
      const hashed = (await votesOf(hb1065.id)).filter((vote) => vote.removedAt === null);
      expect(hashed.map((vote) => vote.sourceId)).toEqual([
        expect.stringMatching(/^in:2026:senate:h:[0-9a-f]{16}$/),
      ]);
      expect(await load(withoutPdf(' - amended text'))).toMatchObject({
        votesInserted: 1,
        votesRemoved: 1,
      });
      const live = (await votesOf(hb1065.id)).filter((vote) => vote.removedAt === null);
      expect(live).toHaveLength(1);
      expect(live[0]?.sourceId).not.toBe(hashed[0]?.sourceId);
    }));

  it('keeps columns later stages own (version text, significance, status); a unique violation is reported for the caller to fail one bill', async () => {
    const hb1065 = recordedBill('HB 1065');
    await load(hb1065);
    const { db } = database;
    await db.update(billVersions).set({ textContent: 'fetched text', textSha256: 'abc' });
    await db
      .update(bills)
      .set({ status: 'passed_origin', significance: 70, significanceSource: 'rule' });
    await db.update(votes).set({ significance: 55, significanceSource: 'rule' });
    await load(withRegeneratedUuids(hb1065));
    expect(
      (await db.select().from(billVersions)).every(
        (version) => version.textContent === 'fetched text' && version.textSha256 === 'abc',
      ),
    ).toBe(true);
    expect((await db.select().from(bills))[0]).toMatchObject({
      status: 'passed_origin',
      significance: 70,
      significanceSource: 'rule',
    });
    expect((await db.select().from(votes)).every((vote) => vote.significance === 55)).toBe(true);

    // Two upstream bills claiming one slug: the second rolls back alone.
    const impostor: OpenStatesBillDto = {
      ...hb1065,
      id: 'ocd-bill/00000000-0000-4000-8000-000000000001',
      votes: [],
    };
    const error = await load(impostor).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(isUniqueViolation(error)).toBe(true);
    expect(await db.select().from(bills)).toHaveLength(1);
  });

  /** HB 1032 as recorded, plus HB 1065's Senate roll call 231 (synthetic: an upstream mix-up). */
  function hb1032ClaimingRollCall231(): OpenStatesBillDto {
    const [rollCall231] = recordedBill('HB 1065').votes.filter((vote) =>
      vote.sources.some((source) => source.url.endsWith('HB1065.231_S.pdf')),
    );
    if (rollCall231 === undefined) {
      throw new Error('HB 1065 has Senate roll call 231');
    }
    const hb1032 = recordedBill('HB 1032');
    return { ...hb1032, votes: [...hb1032.votes, rollCall231] };
  }

  it('a roll call live under another bill fails this bill as a conflict: nothing of it is written, the vote stays put', () =>
    withoutDeletes(async () => {
      const hb1065 = recordedBill('HB 1065');
      await load(hb1065);
      const claiming = hb1032ClaimingRollCall231();

      const error = await load(claiming).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(OpenStatesVoteKeyConflictError);
      expect(error).toMatchObject({
        code: 'OPENSTATES_VOTE_KEY_CONFLICT',
        billSourceId: claiming.id,
        conflicts: [{ voteKey: 'in:2026:senate:rc:231', heldByBillSourceId: hb1065.id }],
      });
      expect(await database.db.select().from(bills).where(eq(bills.sourceId, claiming.id))).toEqual(
        [],
      );
      expect(await votesOf(hb1065.id)).toEqual([
        expect.objectContaining({ sourceId: 'in:2026:house:rc:168', removedAt: null }),
        expect.objectContaining({ sourceId: 'in:2026:senate:rc:231', removedAt: null }),
      ]);
      // HB 1065's own next load is unaffected.
      expect(await load(hb1065)).toMatchObject({ votesUnchanged: 2, votesRemoved: 0 });
    }));

  it('a roll call that vanished from another bill may be taken over: it is restored under this bill', () =>
    withoutDeletes(async () => {
      const hb1065 = recordedBill('HB 1065');
      await load(hb1065);
      await load({
        ...hb1065,
        votes: hb1065.votes.filter(
          (vote) => !vote.sources.some((source) => source.url.endsWith('HB1065.231_S.pdf')),
        ),
      });
      const claiming = hb1032ClaimingRollCall231();
      // M1-08 P6: the take-over is reported as a move, naming the bill it came from.
      expect(await load(claiming)).toMatchObject({
        votesRestored: 1,
        movedVotes: [{ voteKey: 'in:2026:senate:rc:231', fromBillSourceId: hb1065.id }],
      });
      expect(
        (await votesOf(claiming.id)).filter((vote) => vote.sourceId === 'in:2026:senate:rc:231'),
      ).toEqual([expect.objectContaining({ removedAt: null })]);
      expect((await votesOf(hb1065.id)).map((vote) => vote.sourceId)).toEqual([
        'in:2026:house:rc:168',
      ]);
      // Once moved, a re-load sees no move.
      expect(await load(claiming)).toMatchObject({ votesRestored: 0, movedVotes: [] });
    }));

  it('a vote removed and restored under its own bill is not a move', () =>
    withoutDeletes(async () => {
      const hb1065 = recordedBill('HB 1065');
      expect(await load(hb1065)).toMatchObject({ movedVotes: [] });
      await load({
        ...hb1065,
        votes: hb1065.votes.filter(
          (vote) => !vote.sources.some((source) => source.url.endsWith('HB1065.231_S.pdf')),
        ),
      });
      expect(await load(hb1065)).toMatchObject({ votesRestored: 1, movedVotes: [] });
    }));

  it('a bundle without a vote set reports no move', () =>
    withoutDeletes(async () => {
      const hb1065 = recordedBill('HB 1065');
      const bundle = { ...bundleOf(hb1065, sessionId), votes: null };
      expect(await loadBillBundle(database.db, bundle, null)).toMatchObject({
        votesProvided: false,
        movedVotes: [],
      });
    }));
});
