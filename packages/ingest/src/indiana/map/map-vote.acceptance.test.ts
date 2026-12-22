/**
 * Acceptance tests for AC3/AC4/AC5 vote mapping (card M1-06): the option vocabulary, count
 * derivation, and the vote row/position rows `mapVoteRecord` produces, independent of
 * map-vote.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { OpenStatesVoteRecord } from '../records/bill-record.js';
import { NO_PREVIOUS_RESOLUTIONS } from '../resolve/resolve-vote-positions.js';
import { buildVoterDirectory, type VoterDirectoryEntry } from '../resolve/voter-directory.js';
import {
  chamberOfOrganization,
  mapVoteOption,
  mapVoteRecord,
  summarizeVoteCounts,
} from './map-vote.js';

function vote(overrides: Partial<OpenStatesVoteRecord> = {}): OpenStatesVoteRecord {
  return {
    openstatesVoteId: 'ocd-vote/11111111-1111-1111-1111-111111111111',
    motionText: 'HB 1065 - Niemeyer - 3rd Reading',
    motionClassification: ['passage'],
    startDate: '2026-02-24T11:35:46-05:00',
    result: 'pass',
    organizationClassification: 'upper',
    counts: [
      { option: 'yes', value: 47 },
      { option: 'no', value: 1 },
      { option: 'excused', value: 2 },
    ],
    positions: [],
    sources: [{ url: 'https://iga.in.gov/rollcalls/HB1065.231_S.pdf', note: '' }],
    raw: { adapter: 'openstates-api-v3', payload: {} },
    ...overrides,
  };
}

describe('mapVoteOption (Open States option vocabulary -> vote_option)', () => {
  it('maps yes/no straight through', () => {
    expect(mapVoteOption('yes')).toStrictEqual({ option: 'yes', recognized: true });
    expect(mapVoteOption('no')).toStrictEqual({ option: 'no', recognized: true });
  });

  it('maps "not voting" to not_voting', () => {
    expect(mapVoteOption('not voting')).toStrictEqual({ option: 'not_voting', recognized: true });
  });

  it('maps "excused" to its own distinct vote_option (present_count/not_voting_count aggregation happens separately, S2)', () => {
    expect(mapVoteOption('excused')).toStrictEqual({ option: 'excused', recognized: true });
  });

  it('maps "absent" to not_voting', () => {
    expect(mapVoteOption('absent')).toStrictEqual({ option: 'not_voting', recognized: true });
  });

  it('maps "abstain" to present', () => {
    expect(mapVoteOption('abstain')).toStrictEqual({ option: 'present', recognized: true });
  });

  it('is case-insensitive and trims', () => {
    expect(mapVoteOption('  YES ')).toStrictEqual({ option: 'yes', recognized: true });
  });

  it('maps the known "paired" option to other, but still flagged recognized (it is in our vocabulary)', () => {
    expect(mapVoteOption('paired')).toStrictEqual({ option: 'other', recognized: true });
  });

  it('maps a wholly unknown option string to other, flagged unrecognized', () => {
    expect(mapVoteOption('surprise')).toStrictEqual({ option: 'other', recognized: false });
  });
});

describe('chamberOfOrganization', () => {
  it('maps lower/upper to house/senate', () => {
    expect(chamberOfOrganization('lower')).toBe('house');
    expect(chamberOfOrganization('upper')).toBe('senate');
  });

  it('returns null for executive, unknown, and null', () => {
    expect(chamberOfOrganization('executive')).toBeNull();
    expect(chamberOfOrganization('committee:ways-and-means')).toBeNull();
    expect(chamberOfOrganization(null)).toBeNull();
  });
});

describe('summarizeVoteCounts', () => {
  it('sums counts per S2 field mapping: yes/no/abstain/excused+notvoting+absent', () => {
    const summary = summarizeVoteCounts(
      vote({
        counts: [
          { option: 'yes', value: 47 },
          { option: 'no', value: 1 },
          { option: 'excused', value: 1 },
          { option: 'not voting', value: 1 },
        ],
        positions: Array.from({ length: 50 }, (_, index) => ({
          option:
            index < 47 ? 'yes' : index === 47 ? 'no' : index === 48 ? 'excused' : 'not voting',
          voterName: `Voter ${index}`,
          voterPersonId: null,
        })),
      }),
    );
    expect(summary).toStrictEqual({
      yesCount: 47,
      noCount: 1,
      presentCount: 0,
      notVotingCount: 2,
      countedTotal: 50,
      matchesPositions: true,
    });
  });

  it('falls back to the position tally for an option missing from counts[]', () => {
    const summary = summarizeVoteCounts(
      vote({
        counts: [{ option: 'yes', value: 2 }],
        positions: [
          { option: 'yes', voterName: 'A', voterPersonId: null },
          { option: 'yes', voterName: 'B', voterPersonId: null },
          { option: 'no', voterName: 'C', voterPersonId: null },
        ],
      }),
    );
    expect(summary.noCount).toBe(1);
  });

  it('flags a mismatch when the counted total disagrees with the number of positions', () => {
    const summary = summarizeVoteCounts(
      vote({
        counts: [
          { option: 'yes', value: 47 },
          { option: 'no', value: 1 },
        ],
        positions: [{ option: 'yes', voterName: 'A', voterPersonId: null }],
      }),
    );
    expect(summary.matchesPositions).toBe(false);
  });
});

function directoryWith(entries: readonly VoterDirectoryEntry[]) {
  return buildVoterDirectory(entries);
}

const HUNLEY: VoterDirectoryEntry = {
  legislatorId: 'leg-hunley',
  personIds: ['ocd-person/f22b3c5a-0000-0000-0000-000000000001'],
  displayName: 'Andrea Hunley',
  givenName: 'Andrea',
  familyName: 'Hunley',
  otherNames: [],
  chambers: ['senate'],
  terms: [{ chamber: 'senate', startOn: '2025-11-18', endOn: null, startSource: 'derived' }],
  slug: null,
};

describe('mapVoteRecord (AC3/AC4/AC5 vote row and positions)', () => {
  it('derives voted_on, voted_at, motion_kind, passed, source_url and content hash for a roll-call vote', () => {
    const mapped = mapVoteRecord(
      vote({
        positions: [
          { option: 'yes', voterName: 'Andrea Hunley', voterPersonId: HUNLEY.personIds[0] },
        ],
        counts: [{ option: 'yes', value: 1 }],
      }),
      {
        sessionId: 'session-1',
        sessionIdentifier: '2026',
        billSourceId: 'ocd-bill/aaaa',
        actions: [],
        directory: directoryWith([HUNLEY]),
        previous: NO_PREVIOUS_RESOLUTIONS,
      },
    );
    if (!mapped.ok) {
      throw new Error(`expected a mapped vote, got failure: ${mapped.error.message}`);
    }
    const { vote: row, positions } = mapped.value.bundle;
    expect(row.chamber).toBe('senate');
    expect(row.sourceId).toBe('in:2026:senate:rc:231');
    expect(row.rollCallNumber).toBe(231);
    expect(row.votedOn).toBe('2026-02-24');
    expect(row.votedAt).toStrictEqual(new Date('2026-02-24T16:35:46.000Z'));
    expect(row.motionKind).toBe('passage');
    expect(row.passed).toBe(true);
    expect(row.sourceUrl).toBe('https://iga.in.gov/rollcalls/HB1065.231_S.pdf');
    expect(typeof row.contentSha256).toBe('string');
    expect(positions).toHaveLength(1);
    expect(positions[0]).toMatchObject({
      legislatorId: 'leg-hunley',
      voterKey: HUNLEY.personIds[0],
      option: 'yes',
      rawOption: 'yes',
    });
    expect(mapped.value.unresolvedVoterNames).toHaveLength(0);
  });

  it('keeps an unresolved voter with a null legislator_id, a name-based voter_key, and counts it (AC4)', () => {
    const mapped = mapVoteRecord(
      vote({
        positions: [{ option: 'no', voterName: 'Nobody Recognisable', voterPersonId: null }],
        counts: [{ option: 'no', value: 1 }],
      }),
      {
        sessionId: 'session-1',
        sessionIdentifier: '2026',
        billSourceId: 'ocd-bill/aaaa',
        actions: [],
        directory: directoryWith([HUNLEY]),
        previous: NO_PREVIOUS_RESOLUTIONS,
      },
    );
    if (!mapped.ok) {
      throw new Error('expected a mapped vote');
    }
    const [position] = mapped.value.bundle.positions;
    expect(position?.legislatorId).toBeNull();
    expect(position?.voterKey).toBe('name:nobody recognisable');
    expect(mapped.value.unresolvedVoterNames).toStrictEqual([
      { name: 'Nobody Recognisable', chamber: 'senate' },
    ]);
  });

  it('fails vote-chamber when the organization classification is not a legislative chamber', () => {
    const mapped = mapVoteRecord(vote({ organizationClassification: 'executive' }), {
      sessionId: 'session-1',
      sessionIdentifier: '2026',
      billSourceId: 'ocd-bill/aaaa',
      actions: [],
      directory: directoryWith([]),
      previous: NO_PREVIOUS_RESOLUTIONS,
    });
    expect(mapped).toStrictEqual({
      ok: false,
      error: expect.objectContaining({ kind: 'vote-chamber' }),
    });
  });

  it('fails vote-start-date for an unusable start_date', () => {
    const mapped = mapVoteRecord(vote({ startDate: 'not-a-date' }), {
      sessionId: 'session-1',
      sessionIdentifier: '2026',
      billSourceId: 'ocd-bill/aaaa',
      actions: [],
      directory: directoryWith([]),
      previous: NO_PREVIOUS_RESOLUTIONS,
    });
    expect(mapped.ok).toBe(false);
  });

  it('drops an identical duplicate position sharing one voter_key and option', () => {
    const mapped = mapVoteRecord(
      vote({
        positions: [
          { option: 'yes', voterName: 'Andrea Hunley', voterPersonId: HUNLEY.personIds[0] },
          { option: 'yes', voterName: 'Andrea Hunley', voterPersonId: HUNLEY.personIds[0] },
        ],
        counts: [{ option: 'yes', value: 1 }],
      }),
      {
        sessionId: 'session-1',
        sessionIdentifier: '2026',
        billSourceId: 'ocd-bill/aaaa',
        actions: [],
        directory: directoryWith([HUNLEY]),
        previous: NO_PREVIOUS_RESOLUTIONS,
      },
    );
    if (!mapped.ok) {
      throw new Error('expected a mapped vote');
    }
    expect(mapped.value.bundle.positions).toHaveLength(1);
    expect(mapped.value.issues).toContainEqual(
      expect.objectContaining({ kind: 'duplicate-position-dropped' }),
    );
  });

  it('fails conflicting-duplicate-position when one voter_key carries two different options', () => {
    const mapped = mapVoteRecord(
      vote({
        positions: [
          { option: 'yes', voterName: 'Andrea Hunley', voterPersonId: HUNLEY.personIds[0] },
          { option: 'no', voterName: 'Andrea Hunley', voterPersonId: HUNLEY.personIds[0] },
        ],
        counts: [
          { option: 'yes', value: 1 },
          { option: 'no', value: 1 },
        ],
      }),
      {
        sessionId: 'session-1',
        sessionIdentifier: '2026',
        billSourceId: 'ocd-bill/aaaa',
        actions: [],
        directory: directoryWith([HUNLEY]),
        previous: NO_PREVIOUS_RESOLUTIONS,
      },
    );
    expect(mapped).toStrictEqual({
      ok: false,
      error: expect.objectContaining({ kind: 'conflicting-duplicate-position' }),
    });
  });
});
