import type { HttpSuccess } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import type { CongressSession } from '../calendar.js';
import { houseVoteMembersUrl } from '../congress-gov/congress-gov-urls.js';
import {
  type HouseVoteMemberVotes,
  houseVoteMemberVotesSchema,
} from '../congress-gov/schemas/house-votes.js';
import { readJsonFixture } from '../testing/federal-fixtures.js';
import { mapHouseVote } from './house-vote-mapper.js';
import {
  houseVoteSourceId,
  majorityRequirementFromVoteType,
  passedFromResult,
} from './vote-common.js';

const INDIANA_HOUSE = new Map([
  ['M001214', 'legislator-mrvan'],
  ['Y000067', 'legislator-yakym'],
  ['S001188', 'legislator-stutzman'],
  ['B001307', 'legislator-baird'],
  ['S000929', 'legislator-spartz'],
  ['S001229', 'legislator-shreve'],
  ['C001072', 'legislator-carson'],
  ['M001233', 'legislator-messmer'],
  ['H001093', 'legislator-houchin'],
]);

async function memberVotes(
  congress: number,
  session: CongressSession,
  roll: number,
): Promise<HttpSuccess<HouseVoteMemberVotes>> {
  const success = await readJsonFixture(
    houseVoteMembersUrl(congress, session, roll),
    houseVoteMemberVotesSchema,
  );
  return { value: success.value.houseRollCallVoteMemberVotes, meta: success.meta };
}

function context(congress: number, session: CongressSession, rollCallNumber: number) {
  return {
    sessionId: `session-${congress}`,
    legislatorIds: INDIANA_HOUSE,
    stateCode: 'IN',
    requested: { congress, session, rollCallNumber },
  } as const;
}

describe('mapHouseVote', () => {
  it('119-2-100: counts tallied from all 432 results, 9 Indiana positions, a bill reference', async () => {
    const mapped = mapHouseVote(await memberVotes(119, 2, 100), context(119, 2, 100));
    expect(mapped.via).toBe('congress-gov');
    expect(mapped.vote).toMatchObject({
      level: 'federal',
      chamber: 'house',
      source: 'congress_gov',
      sourceId: '119-2-100',
      sessionId: 'session-119',
      rollCallNumber: 100,
      congressSession: 2,
      votedOn: '2026-03-25',
      votedAt: new Date('2026-03-25T19:22:00.000Z'),
      question: 'On Motion to Recommit',
      description: null,
      result: 'Failed',
      passed: false,
      majorityRequirement: '1/2',
      yesCount: 207,
      noCount: 214,
      presentCount: 0,
      notVotingCount: 11,
      documentType: 'H.R.',
      documentNumber: '5103',
      documents: [{ type: 'H.R.', number: '5103', title: null }],
      amendmentNumber: null,
      sourceUrl: 'https://clerk.house.gov/evs/2026/roll100.xml',
      sourceUpdatedAt: new Date('2026-03-26T15:08:21-04:00'),
    });
    expect(mapped.vote.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(mapped.positions).toHaveLength(9);
    expect(mapped.positions.find((position) => position.voterKey === 'B001307')).toEqual({
      legislatorId: 'legislator-baird',
      voterKey: 'B001307',
      voterName: 'James Baird',
      option: 'no',
      rawOption: 'Nay',
      party: 'Republican',
    });
    expect(mapped.positions.find((position) => position.voterKey === 'C001072')).toMatchObject({
      option: 'yes',
      party: 'Democratic',
    });
    expect(mapped.unresolvedCount).toBe(0);
    expect(mapped.billReference?.key).toEqual({ congress: 119, type: 'hr', number: 5103 });
    expect(mapped.billReference?.partialBill).toMatchObject({
      sourceId: '119-hr-5103',
      title: 'H.R. 5103',
    });
    const raw = mapped.vote.raw as { readonly results: readonly unknown[]; readonly via: string };
    expect(raw.via).toBe('congress-gov');
    expect(raw.results).toHaveLength(9);
  });

  it('119-2-300: a recorded vote with Aye/No', async () => {
    const mapped = mapHouseVote(await memberVotes(119, 2, 300), context(119, 2, 300));
    expect(mapped.vote).toMatchObject({
      question: 'On Agreeing to the Resolution',
      result: 'Passed',
      passed: true,
      documentType: 'H.Res.',
      documentNumber: '1530',
    });
    expect(
      new Set(mapped.positions.map((position) => `${position.rawOption}:${position.option}`)),
    ).toEqual(new Set(['Aye:yes', 'No:no']));
  });

  it('119-2-1: a quorum call has no bill, no majority, and Present positions', async () => {
    const mapped = mapHouseVote(await memberVotes(119, 2, 1), context(119, 2, 1));
    expect(mapped.billReference).toBeNull();
    expect(mapped.vote).toMatchObject({
      question: 'Call of the House',
      majorityRequirement: null,
      documentType: null,
      documents: [],
    });
    expect(mapped.positions.filter((position) => position.option === 'present')).toHaveLength(8);
    expect(mapped.positions.find((position) => position.voterKey === 'B001307')?.option).toBe(
      'not_voting',
    );
  });

  it('119-1-2: the Speaker election maps candidates to other and keeps the name', async () => {
    const mapped = mapHouseVote(await memberVotes(119, 1, 2), context(119, 1, 2));
    expect(mapped.vote).toMatchObject({
      question: 'Election of the Speaker',
      result: 'Johnson (LA)',
      passed: null,
      yesCount: 0,
      noCount: 0,
    });
    expect(mapped.positions.find((position) => position.voterKey === 'C001072')).toMatchObject({
      option: 'other',
      rawOption: 'Jeffries',
    });
    expect(mapped.positions.find((position) => position.voterKey === 'B001307')).toMatchObject({
      option: 'other',
      rawOption: 'Johnson (LA)',
    });
  });

  it('119-2-123: an amendment vote carries its amendment and the amended measure', async () => {
    const mapped = mapHouseVote(await memberVotes(119, 2, 123), context(119, 2, 123));
    expect(mapped.vote).toMatchObject({
      question: 'On Agreeing to the Amendment',
      amendmentNumber: '175',
      documentType: 'H.Res.',
      documentNumber: '1175',
      documents: [
        { type: 'H.Res.', number: '1175', title: null },
        { type: 'HAMDT', number: '175', title: null },
      ],
    });
    expect(mapped.billReference?.key).toEqual({ congress: 119, type: 'hres', number: 1175 });
  });

  it('117-1-112: an older congress maps; former Indiana members are unresolved, not dropped', async () => {
    const mapped = mapHouseVote(await memberVotes(117, 1, 112), {
      ...context(117, 1, 112),
      sessionId: 'session-117',
    });
    expect(mapped.vote).toMatchObject({
      sourceId: '117-1-112',
      majorityRequirement: '2/3',
      votedOn: '2021-04-15',
    });
    expect(mapped.positions).toHaveLength(9);
    expect(mapped.unresolvedCount).toBe(5);
  });

  it('rejects a payload for another roll call or with a repeated voter', async () => {
    const votes = await memberVotes(119, 2, 300);
    expect(() => mapHouseVote(votes, context(119, 2, 301))).toThrow(SourceDataError);
    const [first] = votes.value.results.filter((result) => result.voteState === 'IN');
    if (first === undefined) {
      throw new Error('no Indiana voter');
    }
    expect(() =>
      mapHouseVote(
        { ...votes, value: { ...votes.value, results: [...votes.value.results, first] } },
        context(119, 2, 300),
      ),
    ).toThrow(/listed twice/);
  });
});

describe('vote helpers', () => {
  it.each([
    ['2/3 Yea-And-Nay', '2/3'],
    ['3/5 Recorded Vote', '3/5'],
    ['Yea-and-Nay', '1/2'],
    ['Recorded Vote', '1/2'],
    ['YEA-AND-NAY', '1/2'],
    ['Quorum', null],
    ['QUORUM', null],
    ['', null],
    [null, null],
  ] as const)('majority for %s → %s', (voteType, majority) => {
    expect(majorityRequirementFromVoteType(voteType)).toBe(majority);
  });

  it.each([
    ['Passed', true],
    ['Agreed to', true],
    ['Failed', false],
    ['Not Agreed to', false],
    ['Johnson (LA)', null],
    [null, null],
  ] as const)('passed for %s → %s', (result, passed) => {
    expect(passedFromResult(result)).toBe(passed);
  });

  it('formats House vote source ids', () => {
    expect(houseVoteSourceId(119, 2, 123)).toBe('119-2-123');
  });
});
