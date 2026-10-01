/**
 * Acceptance tests for `mapHouseVote` (AC4), independent of the implementer's own tests. Covers the
 * counts-over-everyone/positions-Indiana-only split, the bioguideID-casing normalisation carried all
 * the way through to a mapped position (not just the schema in isolation), unresolved Indiana voters
 * kept rather than dropped, and vote-cast adversarial payloads (Aye/No, a Speaker-election candidate
 * name, a quorum call with no legislation, and an amendment vote).
 */
import type { HttpResponseMeta, HttpSuccess } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import type { HouseVoteMemberVotes } from '../congress-gov/schemas/house-votes.js';
import { houseVoteMemberVotesSchema } from '../congress-gov/schemas/house-votes.js';
import { mapHouseVote } from './house-vote-mapper.js';
import type { VoteMappingContext } from './vote-common.js';

function meta(overrides: Partial<HttpResponseMeta> = {}): HttpResponseMeta {
  return {
    endpoint: 'GET https://api.congress.gov/v3/house-vote/119/2/100/members',
    status: 200,
    headers: {},
    fetchedAt: '2026-09-26T12:00:00.000Z',
    bodySha256: 'deadbeef',
    bodyBytes: 0,
    attempts: 1,
    totalDurationMs: 0,
    ...overrides,
  };
}

function votes(overrides: Partial<HouseVoteMemberVotes> = {}): HouseVoteMemberVotes {
  return {
    congress: 119,
    sessionNumber: 2,
    rollCallNumber: 100,
    startDate: '2026-03-25T15:22:00-04:00',
    updateDate: '2026-03-25T20:00:00-04:00',
    result: 'Passed',
    voteType: '1/2',
    legislationType: 'HR',
    legislationNumber: '5103',
    legislationUrl: null,
    amendmentType: null,
    amendmentNumber: null,
    sourceDataURL: 'https://clerk.house.gov/evs/2026/roll100.xml',
    voteQuestion: 'On Passage',
    results: [
      {
        bioguideID: 'B001307',
        firstName: 'Jim',
        lastName: 'Baird',
        voteCast: 'Yea',
        voteParty: 'R',
        voteState: 'IN',
      },
      {
        bioguideID: 'C001072',
        firstName: 'André',
        lastName: 'Carson',
        voteCast: 'Nay',
        voteParty: 'D',
        voteState: 'IN',
      },
      {
        bioguideID: 'X999999',
        firstName: 'Not',
        lastName: 'Tracked',
        voteCast: 'Yea',
        voteParty: 'R',
        voteState: 'CA',
      },
    ],
    ...overrides,
  };
}

const CONTEXT: VoteMappingContext = {
  sessionId: 'session-119',
  legislatorIds: new Map([
    ['B001307', 'legislator-baird'],
    ['C001072', 'legislator-carson'],
  ]),
  stateCode: 'IN',
};
const REQUESTED = { congress: 119, session: 2 as const, rollCallNumber: 100 };

function success(value: HouseVoteMemberVotes): HttpSuccess<HouseVoteMemberVotes> {
  return { value, meta: meta() };
}

describe('mapHouseVote: the happy path', () => {
  it('tallies counts over every result, but only stores Indiana positions, keyed by bioguideID', () => {
    const mapped = mapHouseVote(success(votes()), { ...CONTEXT, requested: REQUESTED });
    expect(mapped.vote).toMatchObject({
      sourceId: '119-2-100',
      question: 'On Passage',
      result: 'Passed',
      passed: true,
      majorityRequirement: '1/2',
      yesCount: 2, // tallied over all three results (two IN Yea votes + one CA Yea vote)
      noCount: 1,
      presentCount: 0,
      notVotingCount: 0,
      documentType: 'H.R.',
      documentNumber: '5103',
      sourceUrl: 'https://clerk.house.gov/evs/2026/roll100.xml',
    });
    expect(mapped.positions).toHaveLength(2); // Indiana only: not the California voter
    expect(mapped.positions.map((position) => position.voterKey).toSorted()).toEqual([
      'B001307',
      'C001072',
    ]);
    expect(mapped.billReference).toEqual({
      key: { congress: 119, type: 'hr', number: 5103 },
      partialBill: expect.objectContaining({ sourceId: '119-hr-5103', title: 'H.R. 5103' }),
    });
    expect(mapped.unresolvedCount).toBe(0);
  });

  it('joins first and last name, and normalises party through the shared table', () => {
    const mapped = mapHouseVote(success(votes()), { ...CONTEXT, requested: REQUESTED });
    const baird = mapped.positions.find((position) => position.voterKey === 'B001307');
    expect(baird).toMatchObject({ voterName: 'Jim Baird', party: 'Republican' });
  });
});

describe('mapHouseVote: vote-cast adversarial payloads', () => {
  it.each([
    ['Aye', 'yes'],
    ['No', 'no'],
  ] as const)('a recorded vote using %s is mapped to option %s', (voteCast, option) => {
    const mapped = mapHouseVote(
      success(
        votes({
          results: [
            { bioguideID: 'B001307', lastName: 'Baird', voteCast, voteState: 'IN' },
            { bioguideID: 'X999999', lastName: 'Other', voteCast, voteState: 'CA' },
          ],
        }),
      ),
      { ...CONTEXT, requested: REQUESTED },
    );
    expect(mapped.positions[0]?.option).toBe(option);
    expect(mapped.positions[0]?.rawOption).toBe(voteCast);
    if (option === 'yes') {
      expect(mapped.vote.yesCount).toBe(2);
    } else {
      expect(mapped.vote.noCount).toBe(2);
    }
  });

  it('a Speaker-election candidate name maps to "other", uncounted, with the name kept as raw_option', () => {
    const mapped = mapHouseVote(
      success(
        votes({
          voteQuestion: 'Election of the Speaker',
          legislationType: null,
          legislationNumber: null,
          results: [
            {
              bioguideID: 'B001307',
              lastName: 'Baird',
              voteCast: 'Hakeem Jeffries',
              voteState: 'IN',
            },
          ],
        }),
      ),
      { ...CONTEXT, requested: REQUESTED },
    );
    expect(mapped.positions[0]).toMatchObject({ option: 'other', rawOption: 'Hakeem Jeffries' });
    expect(mapped.vote).toMatchObject({
      yesCount: 0,
      noCount: 0,
      presentCount: 0,
      notVotingCount: 0,
    });
  });

  it('a quorum call (no legislation) has a null bill reference and an empty documents array', () => {
    const mapped = mapHouseVote(
      success(
        votes({
          voteQuestion: 'On a Quorum Call',
          legislationType: null,
          legislationNumber: null,
          amendmentNumber: null,
        }),
      ),
      { ...CONTEXT, requested: REQUESTED },
    );
    expect(mapped.billReference).toBeNull();
    expect(mapped.vote.documentType).toBeNull();
    expect(mapped.vote.documents).toEqual([]);
  });

  it('an amendment vote records the amendment as a document, independent of any bill', () => {
    const mapped = mapHouseVote(
      success(
        votes({
          legislationType: null,
          legislationNumber: null,
          amendmentType: 'H.Amdt.',
          amendmentNumber: '15',
        }),
      ),
      { ...CONTEXT, requested: REQUESTED },
    );
    expect(mapped.vote.amendmentNumber).toBe('15');
    expect(mapped.vote.documents).toEqual([{ type: 'H.Amdt.', number: '15', title: null }]);
    expect(mapped.billReference).toBeNull();
  });

  it.each([
    ['Passed', true],
    ['Agreed to', true],
    ['Failed', false],
    ['Not Agreed to', false],
    ['Confirmed', null], // an unmodelled wording is never turned into an invented true/false
  ] as const)('result "%s" → passed %s', (result, passed) => {
    expect(
      mapHouseVote(success(votes({ result })), { ...CONTEXT, requested: REQUESTED }).vote.passed,
    ).toBe(passed);
  });
});

describe('mapHouseVote: bioguideID casing, end to end through the schema', () => {
  it('accepts a payload using the markdown’s bioguideId spelling and maps it to a normal position', () => {
    const raw = {
      houseRollCallVoteMemberVotes: {
        ...votes(),
        results: [{ bioguideId: 'B001307', lastName: 'Baird', voteCast: 'Yea', voteState: 'IN' }],
      },
    };
    const parsed = houseVoteMemberVotesSchema.parse(raw);
    const mapped = mapHouseVote(
      { value: parsed.houseRollCallVoteMemberVotes, meta: meta() },
      {
        ...CONTEXT,
        requested: REQUESTED,
      },
    );
    expect(mapped.positions).toEqual([expect.objectContaining({ voterKey: 'B001307' })]);
  });
});

describe('mapHouseVote: unresolved Indiana voters are kept, never dropped', () => {
  it('keeps a row with a null legislator id and counts it, rather than silently discarding it', () => {
    const mapped = mapHouseVote(
      success(
        votes({
          results: [{ bioguideID: 'Y000064', lastName: 'Young', voteCast: 'Yea', voteState: 'IN' }],
        }),
      ),
      { ...CONTEXT, requested: REQUESTED }, // legislatorIds does not know Y000064
    );
    expect(mapped.positions).toEqual([
      expect.objectContaining({ voterKey: 'Y000064', legislatorId: null }),
    ]);
    expect(mapped.unresolvedCount).toBe(1);
  });
});

describe('mapHouseVote: adversarial payload guards', () => {
  it('throws SourceDataError when the same Indiana bioguide appears twice', () => {
    const duplicated = votes({
      results: [
        { bioguideID: 'B001307', lastName: 'Baird', voteCast: 'Yea', voteState: 'IN' },
        { bioguideID: 'B001307', lastName: 'Baird', voteCast: 'Nay', voteState: 'IN' },
      ],
    });
    expect(() => mapHouseVote(success(duplicated), { ...CONTEXT, requested: REQUESTED })).toThrow(
      SourceDataError,
    );
  });

  it('throws SourceDataError when the payload describes a different roll call than requested', () => {
    expect(() =>
      mapHouseVote(success(votes({ rollCallNumber: 999 })), { ...CONTEXT, requested: REQUESTED }),
    ).toThrow(/payload describes 119-2-999/);
  });
});
