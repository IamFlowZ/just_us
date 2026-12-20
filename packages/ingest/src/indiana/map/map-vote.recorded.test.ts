/**
 * M2-14 on real data: the stored payload of Senate roll call 2 (SCR 1, 2025-11-18), recorded from dev
 * after upstream began sending Rep. Blake Johnson's (House) id on the Senate "Johnson". The chamber
 * rule credits the senator; Andy Zay (former member, no terms) keeps his upstream id.
 */
import { describe, expect, it } from 'vitest';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import { NO_PREVIOUS_RESOLUTIONS } from '../resolve/resolve-vote-positions.js';
import { buildVoterDirectory, type VoterDirectoryEntry } from '../resolve/voter-directory.js';
import {
  RECORDED_BLAKE_JOHNSON_ID,
  RECORDED_FORMER_MEMBER_ID,
  RECORDED_TYLER_JOHNSON_ID,
  recordedDirectoryEntries,
  recordedLegislatorId,
  recordedReferencedPeople,
  recordedStoredSenateVoteBill,
  STORED_SENATE_VOTE_KEY,
} from '../test-support/recorded-fixtures.js';
import { mapBillRecord } from './map-bill.js';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';

/** Zay as the people step hydrates him: no terms (seat unknown). */
function zayWithoutTerms(): VoterDirectoryEntry {
  const [zay] = recordedReferencedPeople();
  if (zay === undefined || zay.id !== RECORDED_FORMER_MEMBER_ID) {
    throw new Error('the recorded /people?id= page holds Andy Zay');
  }
  return {
    legislatorId: recordedLegislatorId(zay.id),
    personIds: [zay.id],
    displayName: zay.name,
    givenName: zay.given_name ?? null,
    familyName: zay.family_name ?? null,
    otherNames: zay.other_names.map((otherName) => otherName.name),
    chambers: [],
    terms: [],
    slug: null,
  };
}

describe('mapBillRecord on the stored in:2026:senate:rc:2 payload (recorded, M2-14)', () => {
  const { bill, recordedAt } = recordedStoredSenateVoteBill();
  const directory = buildVoterDirectory([...recordedDirectoryEntries(), zayWithoutTerms()]);
  const mapped = mapBillRecord(toBillRecordFromApi(bill, recordedAt), {
    sessionId: SESSION_ID,
    sessionIdentifier: '2026',
    directory,
    previous: NO_PREVIOUS_RESOLUTIONS,
  });
  if (!mapped.ok) {
    throw new Error(`${mapped.error.kind}: ${mapped.error.message}`);
  }
  const [vote] = mapped.value.votes ?? [];
  const positionOf = (voterName: string) =>
    vote?.positions.find((position) => position.voterName === voterName);

  it('the recording carries the House member id on Senate "Johnson" (the upstream bug)', () => {
    const upstream = bill.votes[0]?.votes.find((position) => position.voter_name === 'Johnson');
    expect(upstream?.voter?.id).toBe(RECORDED_BLAKE_JOHNSON_ID);
    expect(vote?.vote.sourceId).toBe(STORED_SENATE_VOTE_KEY);
    expect(vote?.vote.votedOn).toBe('2025-11-18');
    expect(vote?.positions).toHaveLength(50);
  });

  it('credits "Johnson" to Sen. Tyler Johnson, keyed by his id, and nothing to Rep. Blake Johnson', () => {
    expect(positionOf('Johnson')).toMatchObject({
      legislatorId: recordedLegislatorId(RECORDED_TYLER_JOHNSON_ID),
      voterKey: RECORDED_TYLER_JOHNSON_ID,
    });
    expect(
      vote?.positions.some(
        (position) =>
          position.legislatorId === recordedLegislatorId(RECORDED_BLAKE_JOHNSON_ID) ||
          position.voterKey === RECORDED_BLAKE_JOHNSON_ID,
      ),
    ).toBe(false);
  });

  it('keeps Zay (no terms) on his upstream id', () => {
    expect(positionOf('Zay')).toMatchObject({
      legislatorId: recordedLegislatorId(RECORDED_FORMER_MEMBER_ID),
      voterKey: RECORDED_FORMER_MEMBER_ID,
    });
  });

  it('reports exactly one correction and leaves every position resolved', () => {
    expect(mapped.value.chamberCorrections).toEqual([
      {
        voteSourceId: STORED_SENATE_VOTE_KEY,
        chamber: 'senate',
        votedOn: '2025-11-18',
        voterName: 'Johnson',
        fromLegislator: 'Blake Johnson',
        toLegislator: 'Tyler Johnson',
      },
    ]);
    expect(mapped.value.unresolvedVoterNames).toEqual([]);
    expect(vote?.positions.every((position) => position.legislatorId !== null)).toBe(true);
  });
});
