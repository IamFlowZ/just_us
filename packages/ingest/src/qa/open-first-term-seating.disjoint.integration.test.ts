/**
 * M2-17 tester: `indiana-open-first-term-seating` and `indiana-voter-chamber-mismatch` must partition
 * the non-strict positions: every live position that fails the strict seat test is in exactly one of
 * the two sets. Probed on the day boundaries of one legislator's term, with a re-dated (removed)
 * derived row in the history. M2-21: the live term is derived (open backwards) by default; a
 * published live term grants no allowance, so its early positions move to the mismatch set.
 */
import {
  districts,
  legislativeSessions,
  legislators,
  seedAll,
  terms,
  votePositions,
  votes,
} from '@just-us/db';
import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { collectQaReport } from './collect-qa-report.js';

const database = useIsolatedTestDatabase();
const NOW = Date.parse('2026-12-21T12:00:00Z');
const REMOVED_AT = new Date('2026-12-20T00:00:00Z');

describe('open-first-term seating versus voter-chamber mismatch', () => {
  let sessionId = '';
  let legislatorId = '';

  async function districtId(code: string): Promise<string> {
    const [row] = await database.db
      .select({ id: districts.id })
      .from(districts)
      .where(eq(districts.code, code));
    if (row === undefined) {
      throw new Error(`no district ${code}`);
    }
    return row.id;
  }

  beforeEach(async () => {
    await seedAll(database.db);
    const [session] = await database.db
      .select({ id: legislativeSessions.id })
      .from(legislativeSessions)
      .where(
        and(eq(legislativeSessions.level, 'state'), eq(legislativeSessions.identifier, '2026')),
      );
    sessionId = session?.id ?? '';
    const [person] = await database.db
      .insert(legislators)
      .values({
        level: 'state',
        source: 'openstates',
        sourceId: 'ocd-person/11111111-1111-4111-8111-111111111111',
        slug: 'invented-senator',
        displayName: 'Invented Senator',
        isActive: true,
      })
      .returning({ id: legislators.id });
    legislatorId = person?.id ?? '';
    // A re-dated shape: the earlier derived row removed, a derived row live (closed 2027-01-01).
    await database.db.insert(terms).values([
      {
        legislatorId,
        districtId: await districtId('IN-SD-17'),
        chamber: 'senate',
        startOn: '2025-11-18',
        endOn: '2027-01-01',
        sourceRef: 'openstates:current_role',
        removedAt: REMOVED_AT,
      },
      {
        legislatorId,
        districtId: await districtId('IN-SD-17'),
        chamber: 'senate',
        startOn: '2026-11-04',
        endOn: '2027-01-01',
        startSource: 'derived',
        sourceRef: 'openstates:current_role',
      },
    ]);
  });

  /** The backfill's shape (M2-17): the live row's start is published. */
  async function publishLiveStart(): Promise<void> {
    await database.db
      .update(terms)
      .set({ startSource: 'published' })
      .where(and(eq(terms.legislatorId, legislatorId), isNull(terms.removedAt)));
  }

  async function vote(input: {
    readonly key: string;
    readonly votedOn: string;
    readonly chamber: 'house' | 'senate';
  }): Promise<void> {
    const [row] = await database.db
      .insert(votes)
      .values({
        level: 'state',
        chamber: input.chamber,
        source: 'openstates',
        sourceId: input.key,
        sessionId,
        votedOn: input.votedOn,
        question: 'SB 1 - 3rd Reading',
        result: 'pass',
      })
      .returning({ id: votes.id });
    await database.db.insert(votePositions).values({
      voteId: row?.id ?? '',
      legislatorId,
      voterKey: 'name:invented',
      voterName: 'Invented',
      option: 'yes',
      rawOption: 'yes',
    });
  }

  it('splits positions by day around the term: before = allowance only, inside = strict, after = mismatch only', async () => {
    await vote({ key: 'v:before', votedOn: '2026-11-03', chamber: 'senate' });
    await vote({ key: 'v:first-day', votedOn: '2026-11-04', chamber: 'senate' });
    await vote({ key: 'v:last-day', votedOn: '2027-01-01', chamber: 'senate' });
    await vote({ key: 'v:day-after', votedOn: '2027-01-02', chamber: 'senate' });
    await vote({ key: 'v:house', votedOn: '2026-12-01', chamber: 'house' });
    await vote({ key: 'v:house-before', votedOn: '2026-11-03', chamber: 'house' });

    const report = await collectQaReport({ db: database.db, clock: { now: () => NOW } });

    const seating = report.openFirstTermSeatings.reduce((sum, entry) => sum + entry.positions, 0);
    const mismatched = report.voterChamberMismatches.reduce(
      (sum, entry) => sum + entry.positions,
      0,
    );
    // One position before the term (allowance only), three outside it in the senate or the house.
    expect(seating).toBe(1);
    expect(mismatched).toBe(3);
    // Strict seats (first and last day, inclusive) are in neither set; 6 positions = 1 + 3 + 2.
    expect(seating + mismatched + 2).toBe(6);
    expect(report.openFirstTermSeatings).toEqual([
      expect.objectContaining({
        legislatorSlug: 'invented-senator',
        termStartOn: '2026-11-04',
        termStartSource: 'derived',
        earliestVotedOn: '2026-11-03',
        latestVotedOn: '2026-11-03',
      }),
    ]);
    expect(report.indianaOpenTermStarts).toEqual({ published: 0, derived: 0 });
  });

  it('the removed derived row neither seats a position nor moves the allowance start', async () => {
    // 2026-06-01 falls inside the removed row (2025-11-18..2027-01-01) but before the live start.
    await vote({ key: 'v:inside-removed', votedOn: '2026-06-01', chamber: 'senate' });
    const report = await collectQaReport({ db: database.db, clock: { now: () => NOW } });
    expect(report.openFirstTermSeatings).toEqual([
      expect.objectContaining({ termStartOn: '2026-11-04', positions: 1 }),
    ]);
    expect(report.voterChamberMismatches).toEqual([]);
  });

  it('M2-21: a published live start grants no allowance; the early positions are mismatches, still a partition', async () => {
    await publishLiveStart();
    await vote({ key: 'v:inside-removed', votedOn: '2026-06-01', chamber: 'senate' });
    await vote({ key: 'v:before', votedOn: '2026-11-03', chamber: 'senate' });
    await vote({ key: 'v:first-day', votedOn: '2026-11-04', chamber: 'senate' });
    await vote({ key: 'v:last-day', votedOn: '2027-01-01', chamber: 'senate' });
    await vote({ key: 'v:day-after', votedOn: '2027-01-02', chamber: 'senate' });

    const report = await collectQaReport({ db: database.db, clock: { now: () => NOW } });

    const seating = report.openFirstTermSeatings.reduce((sum, entry) => sum + entry.positions, 0);
    const mismatched = report.voterChamberMismatches.reduce(
      (sum, entry) => sum + entry.positions,
      0,
    );
    const strict = 2;
    expect(seating).toBe(0);
    expect(report.openFirstTermSeatingTotals).toEqual({ positions: 0, votes: 0, legislators: 0 });
    // inside-removed, before and day-after.
    expect(mismatched).toBe(3);
    expect(seating + mismatched + strict).toBe(5);
    expect(report.voterChamberMismatches).toEqual([
      expect.objectContaining({
        legislatorSlug: 'invented-senator',
        kind: 'not-seated',
        positions: 3,
        votes: 3,
      }),
    ]);
  });
});
