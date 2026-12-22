import {
  districts,
  legislators,
  seedAll,
  sponsorships,
  terms,
  votePositions,
  votes,
} from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesBillDto, OpenStatesPersonDto } from '../client/dtos.js';
import { assignLegislatorSlugs } from '../map/assign-slugs.js';
import { type LegislatorDraft, mapPerson, type PersonMappingMode } from '../map/map-person.js';
import { buildVoterDirectory, type VoterDirectoryEntry } from '../resolve/voter-directory.js';
import { bundleOf, readSession2026Id } from '../test-support/bill-bundles.js';
import {
  RECORDED_FORMER_MEMBER_ID,
  RECORDED_TYLER_JOHNSON_ID,
  recordedBill,
  recordedCurrentPeople,
  recordedReferencedPeople,
} from '../test-support/recorded-fixtures.js';
import { loadBillBundle } from './load-bill-bundle.js';
import { loadPeople, readLegislatorSlugs } from './load-people.js';
import { readExistingBillState } from './read-existing-bill-state.js';
import { readVoterDirectoryEntries } from './read-voter-directory.js';
import { reresolveUnresolved } from './reresolve-unresolved.js';

const WINDOW = {
  previousObservedOn: null,
  observedOn: '2026-09-27',
  latestStartedSessionStartOn: '2025-11-18',
};

/** Synthetic: the recorded bill as a PDF-only source would give it (no Open States person ids). */
function withoutPersonIds(bill: OpenStatesBillDto): OpenStatesBillDto {
  return {
    ...bill,
    sponsorships: bill.sponsorships.map(({ person: _person, ...sponsorship }) => sponsorship),
    votes: bill.votes.map((vote) => ({
      ...vote,
      votes: vote.votes.map(({ voter: _voter, ...position }) => position),
    })),
  };
}

describe('reresolveUnresolved', () => {
  const database = useTestDatabase();
  let sessionId = '';

  beforeEach(async () => {
    await seedAll(database.db);
    sessionId = await readSession2026Id(database.db);
  });

  async function loadRoster(
    people: readonly OpenStatesPersonDto[],
    mode: PersonMappingMode,
  ): Promise<void> {
    const drafts = people.flatMap((person): LegislatorDraft[] => {
      const mapped = mapPerson(person, mode);
      return mapped.kind === 'legislator' ? [mapped.draft] : [];
    });
    const { existingSlugBySourceId, takenSlugs } = await readLegislatorSlugs(database.db);
    await loadPeople(database.db, {
      drafts,
      slugs: assignLegislatorSlugs(drafts, existingSlugBySourceId, takenSlugs),
      window: WINDOW,
      mode,
      deactivateMissing: false,
    });
  }

  it('resolves names loaded before the roster, including Mr. Speaker by elimination, without touching keys', async () => {
    // Loaded with an empty directory: every voter and sponsor is unresolved.
    await loadBillBundle(
      database.db,
      bundleOf(withoutPersonIds(recordedBill('SB 164')), sessionId),
      null,
    );
    const keysBefore = (
      await database.db.select({ voterKey: votePositions.voterKey }).from(votePositions)
    )
      .map((row) => row.voterKey)
      .sort();
    await loadRoster(recordedCurrentPeople(), 'current');
    const directory = buildVoterDirectory(await readVoterDirectoryEntries(database.db));

    const outcome = await withDeletesForbidden(
      database.pool,
      ['vote_positions', 'sponsorships'],
      () => reresolveUnresolved(database.db, directory, sessionId),
    );
    expect(outcome).toMatchObject({
      positionsUnresolved: 0,
      sponsorshipsUnresolved: 0,
      unresolvedVoterNames: [],
    });
    // Senate roll call 137 has 49 names (44–4–1), House roll call 344 has 100.
    expect(outcome.positionsResolved).toBe(149);
    expect(outcome.sponsorshipsResolved).toBe(12);
    const keysAfter = (
      await database.db.select({ voterKey: votePositions.voterKey }).from(votePositions)
    )
      .map((row) => row.voterKey)
      .sort();
    expect(keysAfter).toEqual(keysBefore);

    const [speaker] = await database.db
      .select({ displayName: legislators.displayName })
      .from(votePositions)
      .innerJoin(votes, eq(votes.id, votePositions.voteId))
      .innerJoin(legislators, eq(legislators.id, votePositions.legislatorId))
      .where(
        and(eq(votes.sourceId, 'in:2026:house:rc:344'), eq(votePositions.voterName, 'Mr. Speaker')),
      );
    expect(speaker?.displayName).toBe('Todd Huston');
  });

  async function speakerOf344(): Promise<string | null> {
    const [speaker] = await database.db
      .select({ displayName: legislators.displayName })
      .from(votePositions)
      .innerJoin(votes, eq(votes.id, votePositions.voteId))
      .leftJoin(legislators, eq(legislators.id, votePositions.legislatorId))
      .where(
        and(
          eq(votes.sourceId, 'in:2026:house:rc:344'),
          eq(votePositions.voterName, 'Mr. Speaker'),
          isNull(votePositions.removedAt),
        ),
      );
    if (speaker === undefined) {
      throw new Error('roll call 344 has a live "Mr. Speaker" position');
    }
    return speaker.displayName;
  }

  it('checks missing names against the source counts, not the count columns back-filled from the names', async () => {
    const bill = withoutPersonIds(recordedBill('SB 164'));
    // Synthetic: the source gave no counts for the House roll call; the count columns fall back to
    // tallies of the printed names, so they add up to the 100 names by construction.
    const withoutHouseCounts: OpenStatesBillDto = {
      ...bill,
      votes: bill.votes.map((vote) =>
        vote.organization.classification === 'lower' ? { ...vote, counts: [] } : vote,
      ),
    };
    await loadBillBundle(database.db, bundleOf(withoutHouseCounts, sessionId), null);
    const [columns] = await database.db
      .select({
        yes: votes.yesCount,
        no: votes.noCount,
        present: votes.presentCount,
        notVoting: votes.notVotingCount,
      })
      .from(votes)
      .where(eq(votes.sourceId, 'in:2026:house:rc:344'));
    expect(
      (columns?.yes ?? 0) +
        (columns?.no ?? 0) +
        (columns?.present ?? 0) +
        (columns?.notVoting ?? 0),
    ).toBe(100);
    await loadRoster(recordedCurrentPeople(), 'current');

    const outcome = await reresolveUnresolved(
      database.db,
      buildVoterDirectory(await readVoterDirectoryEntries(database.db)),
      sessionId,
    );
    expect(outcome.unresolvedVoterNames).toEqual([
      { name: 'Mr. Speaker', chamber: 'house', count: 1 },
    ]);
    expect(await speakerOf344()).toBeNull();
  });

  it('a --full reload keeps the stored "Mr. Speaker" even when the current roster would eliminate to someone else', async () => {
    await loadRoster(recordedCurrentPeople(), 'current');
    const stored = await readVoterDirectoryEntries(database.db);
    const bill = withoutPersonIds(recordedBill('SB 164'));
    await loadBillBundle(
      database.db,
      bundleOf(bill, sessionId, { directory: buildVoterDirectory(stored) }),
      null,
    );
    expect(await speakerOf344()).toBe('Todd Huston');

    // Synthetic roster change: Huston's seat is no longer on record and a senator is recorded as
    // holding a House seat since the session began, so the elimination alone would name him.
    const moved = stored.map((entry): VoterDirectoryEntry => {
      if (entry.displayName === 'Todd Huston') {
        return { ...entry, terms: [] };
      }
      return entry.displayName === 'Greg Walker'
        ? {
            ...entry,
            chambers: ['house'],
            terms: [
              { chamber: 'house', startOn: '2025-11-18', endOn: null, startSource: 'derived' },
            ],
          }
        : entry;
    });
    const existing = await readExistingBillState(database.db, bill.id);
    if (existing === null) {
      throw new Error('SB 164 was loaded');
    }
    await loadBillBundle(
      database.db,
      bundleOf(bill, sessionId, {
        directory: buildVoterDirectory(moved),
        previous: existing.previous,
      }),
      existing,
    );
    expect(await speakerOf344()).toBe('Todd Huston');
  });

  it('resolves a former member by id once hydrated, and counts what stays unresolved', async () => {
    await loadRoster(recordedCurrentPeople(), 'current');
    const directory = buildVoterDirectory(await readVoterDirectoryEntries(database.db));
    await loadBillBundle(
      database.db,
      bundleOf(recordedBill('HB 1032'), sessionId, { directory }),
      null,
    );
    const before = await reresolveUnresolved(database.db, directory, sessionId);
    expect(before).toMatchObject({
      positionsResolved: 0,
      positionsUnresolved: 1,
      unresolvedVoterNames: [{ name: 'Zay', chamber: 'senate', count: 1 }],
    });

    await loadRoster(recordedReferencedPeople(), 'referenced');
    const after = await reresolveUnresolved(
      database.db,
      buildVoterDirectory(await readVoterDirectoryEntries(database.db)),
      sessionId,
    );
    expect(after).toMatchObject({
      positionsResolved: 1,
      positionsUnresolved: 0,
      unresolvedVoterNames: [],
    });
  });

  it('ignores positions under a removed vote and removed sponsorships', async () => {
    const hb1065 = withoutPersonIds(recordedBill('HB 1065'));
    await loadBillBundle(database.db, bundleOf(hb1065, sessionId), null);
    await loadBillBundle(
      database.db,
      bundleOf({ ...hb1065, votes: [], sponsorships: [] }, sessionId),
      null,
    );
    await loadRoster(recordedCurrentPeople(), 'current');
    const outcome = await reresolveUnresolved(
      database.db,
      buildVoterDirectory(await readVoterDirectoryEntries(database.db)),
      sessionId,
    );
    expect(outcome).toMatchObject({
      positionsResolved: 0,
      sponsorshipsResolved: 0,
      positionsUnresolved: 0,
      sponsorshipsUnresolved: 0,
    });
    const stillNull = await database.db
      .select()
      .from(votePositions)
      .where(isNull(votePositions.legislatorId));
    expect(stillNull.length).toBeGreaterThan(0);
    expect(
      await database.db.select().from(sponsorships).where(isNull(sponsorships.legislatorId)),
    ).toHaveLength(5);
  });

  describe('the chamber rule (M2-14)', () => {
    async function legislatorIdOf(sourceId: string): Promise<string> {
      const [row] = await database.db
        .select({ id: legislators.id })
        .from(legislators)
        .where(eq(legislators.sourceId, sourceId));
      if (row === undefined) {
        throw new Error(`no legislator ${sourceId}`);
      }
      return row.id;
    }

    it('does not apply a chamber-name resolution: the row keyed by a rejected id stays null and keeps its key', async () => {
      await loadRoster(recordedCurrentPeople(), 'current');
      await loadBillBundle(
        database.db,
        bundleOf(recordedBill('HB 1032'), sessionId, {
          directory: buildVoterDirectory(await readVoterDirectoryEntries(database.db)),
        }),
        null,
      );
      // Zay's position is null (unknown id at load) and keyed by his id.
      const [zayRow] = await database.db
        .select({ id: votePositions.id, voteId: votePositions.voteId })
        .from(votePositions)
        .where(eq(votePositions.voterKey, RECORDED_FORMER_MEMBER_ID));
      if (zayRow === undefined) {
        throw new Error('HB 1032 has a position keyed by Zay');
      }
      // Synthetic: the printed name on that row is "Johnson" and the roll call's own "Johnson" is
      // gone; once hydrated, Zay holds only a House seat. The chamber rule then names Sen. Tyler
      // Johnson, whose id differs from the row's key.
      await database.db
        .update(votePositions)
        .set({ removedAt: new Date() })
        .where(
          and(
            eq(votePositions.voteId, zayRow.voteId),
            eq(votePositions.voterKey, RECORDED_TYLER_JOHNSON_ID),
          ),
        );
      await database.db
        .update(votePositions)
        .set({ voterName: 'Johnson' })
        .where(eq(votePositions.id, zayRow.id));
      await loadRoster(recordedReferencedPeople(), 'referenced');
      const [houseDistrict] = await database.db
        .select({ id: districts.id })
        .from(districts)
        .where(and(eq(districts.level, 'state'), eq(districts.chamber, 'house')))
        .limit(1);
      if (houseDistrict === undefined) {
        throw new Error('the seed has House districts');
      }
      await database.db.insert(terms).values({
        legislatorId: await legislatorIdOf(RECORDED_FORMER_MEMBER_ID),
        districtId: houseDistrict.id,
        chamber: 'house',
        startOn: '2022-11-09',
      });

      const outcome = await reresolveUnresolved(
        database.db,
        buildVoterDirectory(await readVoterDirectoryEntries(database.db)),
        sessionId,
      );
      expect(outcome.positionsResolved).toBe(0);
      const [after] = await database.db
        .select({ legislatorId: votePositions.legislatorId, voterKey: votePositions.voterKey })
        .from(votePositions)
        .where(eq(votePositions.id, zayRow.id));
      expect(after).toEqual({ legislatorId: null, voterKey: RECORDED_FORMER_MEMBER_ID });
    });

    it('resolves a name:johnson row on a Senate vote to the senator', async () => {
      await loadBillBundle(
        database.db,
        bundleOf(withoutPersonIds(recordedBill('HB 1065')), sessionId),
        null,
      );
      await loadRoster(recordedCurrentPeople(), 'current');
      await reresolveUnresolved(
        database.db,
        buildVoterDirectory(await readVoterDirectoryEntries(database.db)),
        sessionId,
      );
      const [johnson] = await database.db
        .select({ legislatorId: votePositions.legislatorId, voterKey: votePositions.voterKey })
        .from(votePositions)
        .innerJoin(votes, eq(votes.id, votePositions.voteId))
        .where(
          and(eq(votes.sourceId, 'in:2026:senate:rc:231'), eq(votePositions.voterName, 'Johnson')),
        );
      expect(johnson).toEqual({
        legislatorId: await legislatorIdOf(RECORDED_TYLER_JOHNSON_ID),
        voterKey: 'name:johnson',
      });
    });
  });
});
