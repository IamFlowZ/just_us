/**
 * Acceptance tests for `mapClerkRollCall` (AC4), independent of the implementer's own tests: parity
 * with the Congress.gov mapper on the same real, recorded roll call (so the fallback and the primary
 * transport agree on what a vote *means*), plus the Clerk-XML-specific adversarial payloads (a
 * candidate `legis-num` of 'QUORUM', a missing `vote-result`, a duplicated Indiana voter, and a
 * three-tier voter-name fallback).
 */
import type { HttpSuccess } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import { houseVoteMembersUrl } from '../congress-gov/congress-gov-urls.js';
import { houseVoteMemberVotesSchema } from '../congress-gov/schemas/house-votes.js';
import { clerkRollCallUrl } from '../house-clerk/house-clerk-urls.js';
import type { ClerkRollCall } from '../house-clerk/roll-call-schema.js';
import { clerkRollCallSchema } from '../house-clerk/roll-call-schema.js';
import { readJsonFixture, readXmlFixture } from '../testing/federal-fixtures.js';
import { mapClerkRollCall } from './clerk-roll-call-mapper.js';
import { mapHouseVote } from './house-vote-mapper.js';
import type { VoteMappingContext } from './vote-common.js';

const CONTEXT: VoteMappingContext = {
  sessionId: 'session-119',
  legislatorIds: new Map([
    ['B001307', 'legislator-baird'],
    ['C001072', 'legislator-carson'],
  ]),
  stateCode: 'IN',
};

function metadata(
  overrides: Partial<ClerkRollCall['vote-metadata']> = {},
): ClerkRollCall['vote-metadata'] {
  return {
    congress: 119,
    session: '2nd',
    'rollcall-num': 100,
    'legis-num': 'H R 5103',
    'vote-question': 'On Passage',
    'vote-type': '1/2',
    'vote-result': 'Passed',
    'action-date': '25-Mar-2026',
    'action-time': { '#text': '3:22 PM', '@_time-etz': '15:22' },
    ...overrides,
  };
}

function rollCall(
  overrides: {
    readonly metadata?: ClerkRollCall['vote-metadata'];
    readonly recordedVote?: ClerkRollCall['vote-data']['recorded-vote'];
  } = {},
): ClerkRollCall {
  return {
    'vote-metadata': overrides.metadata ?? metadata(),
    'vote-data': {
      'recorded-vote': overrides.recordedVote ?? [
        {
          legislator: { '#text': 'Baird', '@_name-id': 'B001307', '@_state': 'IN', '@_party': 'R' },
          vote: 'Yea',
        },
        {
          legislator: {
            '#text': 'Carson',
            '@_name-id': 'C001072',
            '@_state': 'IN',
            '@_party': 'D',
          },
          vote: 'Nay',
        },
        {
          legislator: { '#text': 'Other', '@_name-id': 'X999999', '@_state': 'CA', '@_party': 'R' },
          vote: 'Yea',
        },
      ],
    },
  };
}

const REQUESTED = {
  ...CONTEXT,
  congress: 119,
  congressSession: 2 as const,
  rollCallNumber: 100,
  sourceUrl: 'https://clerk.house.gov/evs/2026/roll100.xml',
};

function success(value: ClerkRollCall): HttpSuccess<ClerkRollCall> {
  return {
    value,
    meta: {
      endpoint: 'GET https://clerk.house.gov/evs/2026/roll100.xml',
      status: 200,
      headers: {},
      fetchedAt: '2026-09-26T12:00:00.000Z',
      bodySha256: 'clerk-body-hash',
      bodyBytes: 0,
      attempts: 1,
      totalDurationMs: 0,
    },
  };
}

describe('mapClerkRollCall: parity with mapHouseVote on the same real roll call', () => {
  it('the Clerk and Congress.gov transports agree on the 2026 roll 100 question, result, counts and Indiana positions', async () => {
    const clerkXml = await readXmlFixture(clerkRollCallUrl(2026, 100), clerkRollCallSchema);
    const houseVoteJson = await readJsonFixture(
      houseVoteMembersUrl(119, 2, 100),
      houseVoteMemberVotesSchema,
    );

    const fromClerk = mapClerkRollCall(
      { value: clerkXml.value['rollcall-vote'], meta: clerkXml.meta },
      {
        ...CONTEXT,
        congress: 119,
        congressSession: 2,
        rollCallNumber: 100,
        sourceUrl: 'https://clerk.house.gov/evs/2026/roll100.xml',
      },
    );
    const fromHouseVote = mapHouseVote(
      { value: houseVoteJson.value.houseRollCallVoteMemberVotes, meta: houseVoteJson.meta },
      { ...CONTEXT, requested: { congress: 119, session: 2, rollCallNumber: 100 } },
    );

    expect(fromClerk.vote.sourceId).toBe(fromHouseVote.vote.sourceId);
    expect(fromClerk.vote.votedOn).toBe(fromHouseVote.vote.votedOn);
    expect(fromClerk.vote).toMatchObject({
      result: fromHouseVote.vote.result,
      passed: fromHouseVote.vote.passed,
      yesCount: fromHouseVote.vote.yesCount,
      noCount: fromHouseVote.vote.noCount,
      presentCount: fromHouseVote.vote.presentCount,
      notVotingCount: fromHouseVote.vote.notVotingCount,
      documentType: fromHouseVote.vote.documentType,
      documentNumber: fromHouseVote.vote.documentNumber,
    });
    const byKey = (positions: typeof fromClerk.positions) =>
      new Map(positions.map((position) => [position.voterKey, position.option]));
    expect(byKey(fromClerk.positions)).toEqual(byKey(fromHouseVote.positions));
  });
});

describe('mapClerkRollCall: the happy path', () => {
  it('maps question, result, votedAt (Eastern), and Indiana-only positions keyed by name-id', () => {
    const mapped = mapClerkRollCall(success(rollCall()), REQUESTED);
    expect(mapped.vote).toMatchObject({
      sourceId: '119-2-100',
      votedOn: '2026-03-25',
      question: 'On Passage',
      result: 'Passed',
      passed: true,
      documentType: 'H.R.',
      documentNumber: '5103',
      sourceUpdatedAt: null, // so the next house-vote pass always sees a change and upgrades it
      sourceUrl: 'https://clerk.house.gov/evs/2026/roll100.xml',
    });
    expect(mapped.vote.votedAt).toEqual(new Date('2026-03-25T19:22:00Z')); // 15:22 EDT
    expect(mapped.positions).toHaveLength(2);
    expect(mapped.billReference).toMatchObject({
      key: { congress: 119, type: 'hr', number: 5103 },
    });
  });

  it('falls back to tallying the recorded votes when vote-totals is absent', () => {
    const mapped = mapClerkRollCall(success(rollCall()), REQUESTED);
    expect(mapped.vote).toMatchObject({
      yesCount: 2,
      noCount: 1,
      presentCount: 0,
      notVotingCount: 0,
    });
  });

  it('uses vote-totals directly when the Clerk provides them', () => {
    const withTotals = rollCall({
      metadata: metadata({
        'vote-totals': {
          'totals-by-vote': {
            'yea-total': 220,
            'nay-total': 210,
            'present-total': 1,
            'not-voting-total': 3,
          },
        },
      }),
    });
    const mapped = mapClerkRollCall(success(withTotals), REQUESTED);
    expect(mapped.vote).toMatchObject({
      yesCount: 220,
      noCount: 210,
      presentCount: 1,
      notVotingCount: 3,
    });
  });

  it.each([
    ['H R 5103', { congress: 119, type: 'hr', number: 5103 }],
    ['H RES 1530', { congress: 119, type: 'hres', number: 1530 }],
    ['S J RES 7', { congress: 119, type: 'sjres', number: 7 }],
    ['QUORUM', undefined],
  ] as const)('parses legis-num "%s"', (legisNum, key) => {
    const mapped = mapClerkRollCall(
      success(rollCall({ metadata: metadata({ 'legis-num': legisNum }) })),
      REQUESTED,
    );
    if (key === undefined) {
      expect(mapped.billReference).toBeNull();
    } else {
      expect(mapped.billReference?.key).toEqual(key);
    }
  });

  it('records the amendment number as a document even without any legislation', () => {
    const mapped = mapClerkRollCall(
      success(rollCall({ metadata: metadata({ 'legis-num': 'QUORUM', 'amendment-num': '15' }) })),
      REQUESTED,
    );
    expect(mapped.billReference).toBeNull();
    expect(mapped.vote.documents).toEqual([{ type: 'amendment', number: '15', title: null }]);
  });

  it('defaults an absent vote-result to the empty string, never inventing one', () => {
    const { 'vote-result': _omitted, ...metadataWithoutResult } = metadata();
    const withoutResult = rollCall({ metadata: metadataWithoutResult });
    const mapped = mapClerkRollCall(success(withoutResult), REQUESTED);
    expect(mapped.vote.result).toBe('');
    expect(mapped.vote.passed).toBeNull();
  });

  it('falls back through #text, then @_unaccented-name, then @_name-id for the voter’s display name', () => {
    const mapped = mapClerkRollCall(
      success(
        rollCall({
          recordedVote: [
            {
              legislator: { '@_name-id': 'B001307', '@_state': 'IN', '@_unaccented-name': 'Baird' },
              vote: 'Yea',
            },
            { legislator: { '@_name-id': 'C001072', '@_state': 'IN' }, vote: 'Nay' },
          ],
        }),
      ),
      REQUESTED,
    );
    const byId = new Map(
      mapped.positions.map((position) => [position.voterKey, position.voterName]),
    );
    expect(byId.get('B001307')).toBe('Baird'); // no #text: falls back to @_unaccented-name
    expect(byId.get('C001072')).toBe('C001072'); // neither: falls back to the name-id itself
  });

  it('leaves votedAt null and votedOn from action-date alone when action-time is absent', () => {
    const { 'action-time': _omitted, ...metadataWithoutTime } = metadata();
    const withoutTime = rollCall({ metadata: metadataWithoutTime });
    const mapped = mapClerkRollCall(success(withoutTime), REQUESTED);
    expect(mapped.vote.votedOn).toBe('2026-03-25');
    expect(mapped.vote.votedAt).toBeNull();
  });
});

describe('mapClerkRollCall: adversarial payloads', () => {
  it('throws SourceDataError for an unparsable action-date', () => {
    expect(() =>
      mapClerkRollCall(
        success(rollCall({ metadata: metadata({ 'action-date': 'not-a-date' }) })),
        REQUESTED,
      ),
    ).toThrow(SourceDataError);
  });

  it('throws SourceDataError when the document names a different roll call than requested', () => {
    expect(() =>
      mapClerkRollCall(
        success(rollCall({ metadata: metadata({ 'rollcall-num': 999 }) })),
        REQUESTED,
      ),
    ).toThrow(/document describes 119-2nd-999/);
  });

  it('throws SourceDataError for an unrecognised session ordinal', () => {
    expect(() =>
      mapClerkRollCall(success(rollCall({ metadata: metadata({ session: '3rd' }) })), REQUESTED),
    ).toThrow(SourceDataError);
  });

  it('throws SourceDataError when the same Indiana name-id is recorded twice', () => {
    const duplicated = rollCall({
      recordedVote: [
        { legislator: { '@_name-id': 'B001307', '@_state': 'IN' }, vote: 'Yea' },
        { legislator: { '@_name-id': 'B001307', '@_state': 'IN' }, vote: 'Nay' },
      ],
    });
    expect(() => mapClerkRollCall(success(duplicated), REQUESTED)).toThrow(SourceDataError);
  });
});
