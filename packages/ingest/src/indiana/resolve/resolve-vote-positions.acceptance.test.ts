/**
 * Acceptance tests for AC4 ("Vote positions resolve surname-with-disambiguator names via
 * `other_names`; unresolved voters are kept with `legislator_id` null and counted in the run
 * report") and the card's explicit requirement to fail closed "when two candidates remain" for the
 * "Mr. Speaker" elimination rule (design §3.9). Every position resolution is checked to still be
 * present (never dropped) whether resolved or not, since dropping an unresolved position would make
 * it silently uncounted.
 */
import { describe, expect, it } from 'vitest';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import { recordedBill, recordedDirectory } from '../test-support/recorded-fixtures.js';
import {
  NO_PREVIOUS_RESOLUTIONS,
  type PreviousPositionResolutions,
  resolveSponsor,
  resolveVotePositions,
  type VoteResolutionInput,
} from './resolve-vote-positions.js';
import { buildVoterDirectory, type VoterDirectoryEntry } from './voter-directory.js';

const ADAMS: VoterDirectoryEntry = {
  legislatorId: 'H1',
  personIds: ['p1'],
  displayName: 'Alice Adams',
  givenName: 'Alice',
  familyName: 'Adams',
  otherNames: [],
  chambers: ['house'],
  terms: [{ chamber: 'house', startOn: '2025-11-18', endOn: null, startSource: 'derived' }],
  slug: null,
};
const BAKER: VoterDirectoryEntry = {
  legislatorId: 'H2',
  personIds: ['p2'],
  displayName: 'Bob Baker',
  givenName: 'Bob',
  familyName: 'Baker',
  otherNames: [],
  chambers: ['house'],
  terms: [{ chamber: 'house', startOn: '2025-11-18', endOn: null, startSource: 'derived' }],
  slug: null,
};
const CLARK: VoterDirectoryEntry = {
  legislatorId: 'H3',
  personIds: ['p3'],
  displayName: 'Carol Clark',
  givenName: 'Carol',
  familyName: 'Clark',
  otherNames: [],
  chambers: ['house'],
  terms: [{ chamber: 'house', startOn: '2025-11-18', endOn: null, startSource: 'derived' }],
  slug: null,
};
const HOUSE_DIRECTORY = buildVoterDirectory([ADAMS, BAKER, CLARK]);

function speakerVote(overrides: Partial<VoteResolutionInput>): VoteResolutionInput {
  return {
    voteSourceId: 'in:2026:house:rc:1',
    chamber: 'house',
    votedOn: '2026-02-24',
    countedTotal: 0,
    positions: [],
    ...overrides,
  };
}

describe('resolveVotePositions: "Mr. Speaker" by elimination, failing closed (constructed)', () => {
  it('resolves to the one open-term House member not otherwise present in the roll call', () => {
    const resolutions = resolveVotePositions(
      HOUSE_DIRECTORY,
      speakerVote({
        countedTotal: 3,
        positions: [
          { voterName: 'Alice Adams', voterPersonId: 'p1' },
          { voterName: 'Bob Baker', voterPersonId: 'p2' },
          { voterName: 'Mr. Speaker', voterPersonId: null },
        ],
      }),
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions).toHaveLength(3);
    expect(resolutions[2]).toEqual({
      kind: 'resolved',
      legislatorId: 'H3',
      personId: 'p3',
      method: 'presiding-officer',
    });
  });

  it('fails closed (undetermined) when TWO candidates remain (attack list: exactly this case)', () => {
    const resolutions = resolveVotePositions(
      HOUSE_DIRECTORY,
      speakerVote({
        countedTotal: 2,
        positions: [
          { voterName: 'Alice Adams', voterPersonId: 'p1' },
          { voterName: 'Mr. Speaker', voterPersonId: null },
        ],
      }),
      NO_PREVIOUS_RESOLUTIONS,
    );
    // Bob Baker and Carol Clark are both "not otherwise present": ambiguous, so unresolved.
    expect(resolutions[1]).toEqual({
      kind: 'unresolved',
      reason: 'presiding-officer-undetermined',
    });
  });

  it('fails closed (undetermined) when NO candidate remains (everyone else already accounted for)', () => {
    const resolutions = resolveVotePositions(
      HOUSE_DIRECTORY,
      speakerVote({
        countedTotal: 4,
        positions: [
          { voterName: 'Alice Adams', voterPersonId: 'p1' },
          { voterName: 'Bob Baker', voterPersonId: 'p2' },
          { voterName: 'Carol Clark', voterPersonId: 'p3' },
          { voterName: 'Mr. Speaker', voterPersonId: null },
        ],
      }),
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions[3]).toEqual({
      kind: 'unresolved',
      reason: 'presiding-officer-undetermined',
    });
  });

  it('fails closed when the vote counts do not account for every printed name, even with one candidate left', () => {
    const resolutions = resolveVotePositions(
      HOUSE_DIRECTORY,
      speakerVote({
        countedTotal: 2, // a name was dropped somewhere; only 2 counted although 3 are printed
        positions: [
          { voterName: 'Alice Adams', voterPersonId: 'p1' },
          { voterName: 'Bob Baker', voterPersonId: 'p2' },
          { voterName: 'Mr. Speaker', voterPersonId: null },
        ],
      }),
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions[2]).toEqual({
      kind: 'unresolved',
      reason: 'presiding-officer-undetermined',
    });
  });

  it('the "previous" tier restores a Speaker attribution the current roster can no longer make', () => {
    const previous: PreviousPositionResolutions = {
      byVote: new Map([
        ['in:2026:house:rc:1', new Map([['mr speaker', { legislatorId: 'H3', personId: 'p3' }]])],
      ]),
    };
    const resolutions = resolveVotePositions(
      HOUSE_DIRECTORY,
      speakerVote({
        countedTotal: 2, // now ambiguous by elimination alone (two candidates)
        positions: [
          { voterName: 'Alice Adams', voterPersonId: 'p1' },
          { voterName: 'Mr. Speaker', voterPersonId: null },
        ],
      }),
      previous,
    );
    expect(resolutions[1]).toEqual({
      kind: 'resolved',
      legislatorId: 'H3',
      personId: 'p3',
      method: 'previous',
    });
  });

  it('never resolves via an alias (a stale upstream alias must not misattribute after a change of Speaker)', () => {
    const speakerAliased: VoterDirectoryEntry = { ...CLARK, otherNames: ['Mr. Speaker'] };
    const directory = buildVoterDirectory([ADAMS, BAKER, speakerAliased]);
    const resolutions = resolveVotePositions(
      directory,
      speakerVote({
        countedTotal: 2,
        positions: [
          { voterName: 'Alice Adams', voterPersonId: 'p1' },
          { voterName: 'Mr. Speaker', voterPersonId: null },
        ],
      }),
      NO_PREVIOUS_RESOLUTIONS,
    );
    // Even though "Mr. Speaker" is (mistakenly) in Carol Clark's other_names, the resolver must not
    // use the alias tier for a presiding-officer name; two candidates (Bob, Carol) remain -> undetermined.
    expect(resolutions[1]).toEqual({
      kind: 'unresolved',
      reason: 'presiding-officer-undetermined',
    });
  });
});

describe('resolveVotePositions: fail-closed person-id rule and duplicate detection (AC4)', () => {
  it('a person id unknown to the directory stays unresolved and never falls through to name matching', () => {
    const decoy: VoterDirectoryEntry = {
      ...ADAMS,
      legislatorId: 'H-decoy',
      personIds: ['p-decoy'],
      displayName: 'Someone New',
    };
    const directory = buildVoterDirectory([decoy]);
    const resolutions = resolveVotePositions(
      directory,
      speakerVote({
        countedTotal: 1,
        positions: [{ voterName: 'Someone New', voterPersonId: 'p-unknown' }],
      }),
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions[0]).toEqual({ kind: 'unresolved', reason: 'unknown-person-id' });
  });

  it('two positions that resolve to the same legislator are BOTH marked duplicate-legislator', () => {
    const merged: VoterDirectoryEntry = { ...ADAMS, personIds: ['p1', 'p1-legacy'] };
    const directory = buildVoterDirectory([merged, BAKER]);
    const resolutions = resolveVotePositions(
      directory,
      speakerVote({
        countedTotal: 2,
        positions: [
          { voterName: 'Alice Adams', voterPersonId: 'p1' },
          { voterName: 'A. Adams', voterPersonId: 'p1-legacy' },
        ],
      }),
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions).toEqual([
      { kind: 'unresolved', reason: 'duplicate-legislator' },
      { kind: 'unresolved', reason: 'duplicate-legislator' },
    ]);
  });

  it('unresolved positions are never dropped: the result always has one entry per input position', () => {
    const resolutions = resolveVotePositions(
      HOUSE_DIRECTORY,
      speakerVote({
        countedTotal: 2,
        positions: [
          { voterName: 'Alice Adams', voterPersonId: 'p1' },
          { voterName: 'Totally Unknown Name', voterPersonId: null },
        ],
      }),
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions).toHaveLength(2);
    expect(resolutions[1]).toEqual({ kind: 'unresolved', reason: 'no-match' });
  });
});

describe('resolveSponsor: the same fail-closed person-id rule, then name-in-chamber (AC3/AC4)', () => {
  it('resolves a sponsor by id when present', () => {
    const resolution = resolveSponsor(
      HOUSE_DIRECTORY,
      {
        name: 'Alice Adams',
        classification: 'author',
        primary: true,
        entityType: 'person',
        personId: 'p1',
      },
      'house',
    );
    expect(resolution).toEqual({
      kind: 'resolved',
      legislatorId: 'H1',
      personId: 'p1',
      method: 'person-id',
    });
  });

  it('falls back to name-in-chamber when the source gives no id', () => {
    const resolution = resolveSponsor(
      HOUSE_DIRECTORY,
      {
        name: 'Bob Baker',
        classification: 'coauthor',
        primary: false,
        entityType: 'person',
        personId: null,
      },
      'house',
    );
    expect(resolution).toMatchObject({ kind: 'resolved', legislatorId: 'H2' });
  });

  it('an unknown sponsor id never falls through to a name match', () => {
    const resolution = resolveSponsor(
      HOUSE_DIRECTORY,
      {
        name: 'Bob Baker',
        classification: 'sponsor',
        primary: false,
        entityType: 'person',
        personId: 'p-unknown',
      },
      'house',
    );
    expect(resolution).toEqual({ kind: 'unresolved', reason: 'unknown-person-id' });
  });
});

describe('resolveVotePositions: real SB 164 House roll call 344 (the real "Mr. Speaker" occurrence)', () => {
  it('the real "Mr. Speaker" row already carries a person id from upstream (Huston), so it resolves via person-id, not elimination', () => {
    // Corrected assumption, verified directly against the recorded fixture: on this real roll call,
    // Open States has ALREADY resolved "Mr. Speaker" to a compact person (Todd Huston) -- it is not
    // printed with a null voter id. This is exactly the implementation log's deviation note
    // ("upstream now aliases it to Huston"): the elimination rule is a fallback for when upstream has
    // NOT resolved the name (exercised with a constructed vote above), not the path this specific
    // real roll call actually takes.
    const record = toBillRecordFromApi(recordedBill('SB 164'), '2026-09-27T23:17:00.000Z');
    const houseVote = record.votes?.find((vote) => vote.organizationClassification === 'lower');
    expect(houseVote).toBeDefined();
    if (houseVote === undefined) {
      return;
    }
    const speakerIndex = houseVote.positions.findIndex((position) =>
      normalizeSpeaker(position.voterName),
    );
    expect(speakerIndex).toBeGreaterThanOrEqual(0);
    const speakerPosition = houseVote.positions[speakerIndex];
    expect(speakerPosition?.voterPersonId).not.toBeNull();

    const directory = recordedDirectory();
    const huston = directory.entries.find((entry) => entry.displayName === 'Todd Huston');
    expect(huston).toBeDefined();
    if (huston === undefined || speakerPosition === undefined) {
      return;
    }
    expect(speakerPosition.voterPersonId).toBe(huston.personIds[0]);

    const countedTotal = houseVote.counts.reduce((total, count) => total + count.value, 0);
    const resolutions = resolveVotePositions(
      directory,
      {
        voteSourceId: 'in:2026:house:rc:344',
        chamber: 'house',
        votedOn: houseVote.startDate.slice(0, 10),
        countedTotal,
        positions: houseVote.positions.map((position) => ({
          voterName: position.voterName,
          voterPersonId: position.voterPersonId,
        })),
      },
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions).toHaveLength(houseVote.positions.length);
    expect(resolutions[speakerIndex]).toStrictEqual({
      kind: 'resolved',
      legislatorId: huston.legislatorId,
      personId: huston.personIds[0],
      method: 'person-id',
    });
  });

  it('by elimination, the same roll call would still resolve to Huston if upstream had NOT attached a person id', () => {
    // Reconstructs the roll call as it would look before upstream curated the id (voterPersonId
    // stripped from the "Mr. Speaker" row only), proving the elimination fallback still reaches the
    // same, correct answer on this real ballot.
    const record = toBillRecordFromApi(recordedBill('SB 164'), '2026-09-27T23:17:00.000Z');
    const houseVote = record.votes?.find((vote) => vote.organizationClassification === 'lower');
    expect(houseVote).toBeDefined();
    if (houseVote === undefined) {
      return;
    }
    const speakerIndex = houseVote.positions.findIndex((position) =>
      normalizeSpeaker(position.voterName),
    );
    expect(speakerIndex).toBeGreaterThanOrEqual(0);

    const directory = recordedDirectory();
    const huston = directory.entries.find((entry) => entry.displayName === 'Todd Huston');
    expect(huston).toBeDefined();
    if (huston === undefined) {
      return;
    }

    const countedTotal = houseVote.counts.reduce((total, count) => total + count.value, 0);
    const positionsWithSpeakerIdStripped = houseVote.positions.map((position, index) => ({
      voterName: position.voterName,
      voterPersonId: index === speakerIndex ? null : position.voterPersonId,
    }));
    const resolutions = resolveVotePositions(
      directory,
      {
        voteSourceId: 'in:2026:house:rc:344',
        chamber: 'house',
        votedOn: houseVote.startDate.slice(0, 10),
        countedTotal,
        positions: positionsWithSpeakerIdStripped,
      },
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions[speakerIndex]).toStrictEqual({
      kind: 'resolved',
      legislatorId: huston.legislatorId,
      personId: huston.personIds[0],
      method: 'presiding-officer',
    });
  });
});

function normalizeSpeaker(name: string): boolean {
  return name.trim().toLowerCase().replace(/\.| /g, '').includes('speaker');
}
