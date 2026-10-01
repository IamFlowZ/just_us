import type { HttpSuccess } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import { houseVoteMembersUrl } from '../congress-gov/congress-gov-urls.js';
import { houseVoteMemberVotesSchema } from '../congress-gov/schemas/house-votes.js';
import { clerkRollCallUrl } from '../house-clerk/house-clerk-urls.js';
import { type ClerkRollCall, clerkRollCallSchema } from '../house-clerk/roll-call-schema.js';
import { readJsonFixture, readXmlFixture } from '../testing/federal-fixtures.js';
import { mapClerkRollCall } from './clerk-roll-call-mapper.js';
import { mapHouseVote } from './house-vote-mapper.js';

const LEGISLATORS = new Map([
  ['B001307', 'legislator-baird'],
  ['C001072', 'legislator-carson'],
]);

async function rollCall(roll: number): Promise<HttpSuccess<ClerkRollCall>> {
  const success = await readXmlFixture(clerkRollCallUrl(2026, roll), clerkRollCallSchema);
  return { value: success.value['rollcall-vote'], meta: success.meta };
}

function clerkContext(roll: number) {
  return {
    sessionId: 'session-119',
    legislatorIds: LEGISLATORS,
    stateCode: 'IN',
    congress: 119,
    congressSession: 2,
    rollCallNumber: roll,
    sourceUrl: clerkRollCallUrl(2026, roll).href,
  } as const;
}

describe('mapClerkRollCall', () => {
  it('roll 100 matches the house-vote mapping on question, result, counts, documents and positions', async () => {
    const clerk = mapClerkRollCall(await rollCall(100), clerkContext(100));
    const votes = await readJsonFixture(
      houseVoteMembersUrl(119, 2, 100),
      houseVoteMemberVotesSchema,
    );
    const house = mapHouseVote(
      { value: votes.value.houseRollCallVoteMemberVotes, meta: votes.meta },
      {
        sessionId: 'session-119',
        legislatorIds: LEGISLATORS,
        stateCode: 'IN',
        requested: { congress: 119, session: 2, rollCallNumber: 100 },
      },
    );
    const comparable = (vote: typeof clerk.vote) => ({
      sourceId: vote.sourceId,
      source: vote.source,
      votedOn: vote.votedOn,
      votedAt: vote.votedAt,
      question: vote.question,
      result: vote.result,
      passed: vote.passed,
      majorityRequirement: vote.majorityRequirement,
      yesCount: vote.yesCount,
      noCount: vote.noCount,
      presentCount: vote.presentCount,
      notVotingCount: vote.notVotingCount,
      documentType: vote.documentType,
      documentNumber: vote.documentNumber,
    });
    expect(comparable(clerk.vote)).toEqual(comparable(house.vote));
    // voter_name is as each source prints it ('Baird' vs 'James Baird'); everything else agrees.
    const withoutName = (positions: typeof clerk.positions) =>
      positions
        .map(({ voterName: _name, ...rest }) => rest)
        .toSorted((left, right) => (left.voterKey < right.voterKey ? -1 : 1));
    expect(withoutName(clerk.positions)).toEqual(withoutName(house.positions));
    expect(clerk.billReference?.key).toEqual(house.billReference?.key);
    expect(clerk.via).toBe('house-clerk');
    expect(clerk.vote).toMatchObject({
      description: 'Make the District of Columbia Safe and Beautiful Act',
      sourceUpdatedAt: null,
      sourceUrl: 'https://clerk.house.gov/evs/2026/roll100.xml',
    });
    expect(clerk.positions.find((position) => position.voterKey === 'B001307')?.voterName).toBe(
      'Baird',
    );
    expect(clerk.unresolvedCount).toBe(7);
  });

  it('roll 1: a quorum call has no bill and Present positions', async () => {
    const mapped = mapClerkRollCall(await rollCall(1), clerkContext(1));
    expect(mapped.billReference).toBeNull();
    expect(mapped.vote).toMatchObject({
      majorityRequirement: null,
      documentType: null,
      documents: [],
    });
    expect(mapped.positions.some((position) => position.option === 'present')).toBe(true);
  });

  it('roll 300: Aye/No and the Eastern action time', async () => {
    const mapped = mapClerkRollCall(await rollCall(300), clerkContext(300));
    expect(mapped.vote).toMatchObject({
      votedOn: '2026-09-15',
      votedAt: new Date('2026-09-15T21:27:00.000Z'),
      documentType: 'H.Res.',
      documentNumber: '1530',
    });
    expect(new Set(mapped.positions.map((position) => position.rawOption))).toEqual(
      new Set(['Aye', 'No']),
    );
  });

  it('roll 123: the Clerk numbers the amendment within the measure', async () => {
    const mapped = mapClerkRollCall(await rollCall(123), clerkContext(123));
    expect(mapped.vote).toMatchObject({
      amendmentNumber: '1',
      documents: [
        { type: 'H.Res.', number: '1175', title: null },
        { type: 'amendment', number: '1', title: null },
      ],
    });
  });

  it('rejects a document for another roll call and a malformed date', async () => {
    const roll = await rollCall(100);
    expect(() => mapClerkRollCall(roll, clerkContext(101))).toThrow(SourceDataError);
    const broken = {
      ...roll,
      value: {
        ...roll.value,
        'vote-metadata': { ...roll.value['vote-metadata'], 'action-date': '2026-03-25' },
      },
    };
    expect(() => mapClerkRollCall(broken, clerkContext(100))).toThrow(/is not d-Mon-YYYY/);
  });

  it('tallies the recorded votes when the totals are missing', async () => {
    const roll = await rollCall(100);
    const metadata = { ...roll.value['vote-metadata'], 'vote-totals': {} };
    const mapped = mapClerkRollCall(
      { ...roll, value: { ...roll.value, 'vote-metadata': metadata } },
      clerkContext(100),
    );
    const recorded = roll.value['vote-data']['recorded-vote'];
    expect(mapped.vote.yesCount + mapped.vote.noCount + mapped.vote.notVotingCount).toBe(
      recorded.length,
    );
  });
});
