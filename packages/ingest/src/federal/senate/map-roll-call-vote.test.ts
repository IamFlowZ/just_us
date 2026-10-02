import { describe, expect, it } from 'vitest';
import { contentSha256 } from '../../common/content-hash.js';
import { SourceDataError } from '../../common/errors.js';
import type { CongressSession } from '../calendar.js';
import { mapRollCallVote, type SenateVoteMappingContext } from './map-roll-call-vote.js';
import type { RollCallVoteDocument } from './roll-call-vote-schema.js';
import { rollCallVoteUrl } from './senate-gov-urls.js';
import { fixtureRollCall } from './testing/fixture-votes.js';

const YOUNG_ID = '00000000-0000-4000-8000-000000000391';
const BANKS_ID = '00000000-0000-4000-8000-000000000429';
const INDIANA_LIS_MAP: ReadonlyMap<string, string> = new Map([
  ['S391', YOUNG_ID],
  ['S429', BANKS_ID],
]);

function contextFor(
  congress: number,
  session: CongressSession,
  voteNumber: number,
  overrides: Partial<SenateVoteMappingContext> = {},
): SenateVoteMappingContext {
  return {
    congress,
    session,
    voteNumber,
    sourceUrl: rollCallVoteUrl(congress, session, voteNumber).href,
    legislatorIdByLisId: INDIANA_LIS_MAP,
    trackedStateCode: 'IN',
    ...overrides,
  };
}

function mapFixture(congress: number, session: CongressSession, voteNumber: number) {
  return mapRollCallVote(
    fixtureRollCall(congress, session, voteNumber),
    contextFor(congress, session, voteNumber),
  );
}

type RollCall = RollCallVoteDocument['roll_call_vote'];

/** A parsed fixture with a one-field edit (the only inline data in these tests). */
function edited(voteNumber: number, edit: (rollCall: RollCall) => RollCall): RollCallVoteDocument {
  const document = structuredClone(fixtureRollCall(119, 2, voteNumber));
  return { ...document, roll_call_vote: edit(document.roll_call_vote) };
}

function invariantOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof SourceDataError) {
      return error.invariant ?? '(no invariant)';
    }
    throw error;
  }
  throw new Error('expected a SourceDataError');
}

describe('mapRollCallVote: vote 119-2-00244 (both Indiana senators, H.Con.Res. 89)', () => {
  const record = mapFixture(119, 2, 244);

  it('maps every votes column', () => {
    expect(record.vote).toEqual({
      level: 'federal',
      chamber: 'senate',
      source: 'senate_gov',
      sourceId: '119-2-00244',
      rollCallNumber: 244,
      congressSession: 2,
      votedOn: '2026-09-24',
      votedAt: new Date('2026-09-24T17:45:00Z'),
      question: 'On the Concurrent Resolution',
      motionKind: 'passage',
      description:
        'A concurrent resolution directing the President, pursuant to section 5(c) of the War Powers Resolution, to remove United States Armed Forces from hostilities with Iran.',
      motionClassification: [],
      result: 'Concurrent Resolution Rejected',
      passed: false,
      majorityRequirement: '1/2',
      yesCount: 49,
      noCount: 50,
      presentCount: 0,
      notVotingCount: 1,
      documentType: 'H.Con.Res.',
      documentNumber: '89',
      documents: [
        {
          type: 'H.Con.Res.',
          number: '89',
          title:
            'A concurrent resolution directing the President, pursuant to section 5(c) of the War Powers Resolution, to remove United States Armed Forces from hostilities with Iran.',
        },
      ],
      amendmentNumber: null,
      sourceUrl:
        'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00244.xml',
      sourceUpdatedAt: new Date('2026-09-24T19:05:00Z'),
      contentSha256: contentSha256(fixtureRollCall(119, 2, 244)),
      raw: fixtureRollCall(119, 2, 244),
    });
  });

  it('keeps only the two Indiana positions, both resolved', () => {
    expect(record.positions).toEqual([
      {
        legislatorId: BANKS_ID,
        voterKey: 'S429',
        voterName: 'Banks (R-IN)',
        option: 'no',
        rawOption: 'Nay',
        party: 'Republican',
      },
      {
        legislatorId: YOUNG_ID,
        voterKey: 'S391',
        voterName: 'Young (R-IN)',
        option: 'no',
        rawOption: 'Nay',
        party: 'Republican',
      },
    ]);
    expect(record.positionResolution).toEqual({ resolved: 2, untracked: 98, unresolved: [] });
  });

  it('links H.Con.Res. 89 through the document', () => {
    expect(record.billLink).toEqual({
      key: { congress: 119, type: 'hconres', number: 89 },
      via: 'document',
      title:
        'A concurrent resolution directing the President, pursuant to section 5(c) of the War Powers Resolution, to remove United States Armed Forces from hostilities with Iran.',
      officialTitle:
        'A concurrent resolution directing the President, pursuant to section 5(c) of the War Powers Resolution, to remove United States Armed Forces from hostilities with Iran.',
    });
    expect(record.tieBreaker).toBeNull();
    expect(record.outcomeRecognized).toBe(true);
  });

  it('keeps Indiana voters with no lis match as unresolved rows', () => {
    const unresolved = mapRollCallVote(
      fixtureRollCall(119, 2, 244),
      contextFor(119, 2, 244, { legislatorIdByLisId: new Map([['S391', YOUNG_ID]]) }),
    );
    expect(unresolved.positions.map((position) => position.legislatorId)).toEqual([null, YOUNG_ID]);
    expect(unresolved.positionResolution).toEqual({
      resolved: 1,
      untracked: 98,
      unresolved: [{ lisMemberId: 'S429', memberFull: 'Banks (R-IN)' }],
    });
  });
});

describe('mapRollCallVote: the other recorded votes', () => {
  it('241: a nomination (PN999-1) links no bill', () => {
    const record = mapFixture(119, 2, 241);
    expect(record.vote).toMatchObject({
      question: 'On the Nomination',
      motionKind: 'nomination',
      documentType: 'PN',
      documentNumber: '999-1',
      result: 'Nomination Confirmed',
      passed: true,
      yesCount: 50,
      noCount: 47,
      notVotingCount: 3,
      votedAt: new Date('2026-09-23T18:16:00Z'),
    });
    expect(record.billLink).toBeNull();
    expect(record.positions.map((position) => position.option)).toEqual(['yes', 'yes']);
  });

  it('242: an amendment links its bill through amendment_to_document_number', () => {
    const record = mapFixture(119, 2, 242);
    expect(record.vote).toMatchObject({
      question: 'On the Amendment',
      motionKind: 'amendment',
      documentType: 'S.Amdt.',
      documentNumber: null,
      amendmentNumber: 'S.Amdt. 6776',
      description: 'In the nature of a substitute.',
      documents: [{ type: 'S.Amdt.', number: null, title: null }],
      votedAt: new Date('2026-09-24T14:48:00Z'),
      sourceUpdatedAt: new Date('2026-09-24T17:01:00Z'),
      yesCount: 77,
      noCount: 23,
    });
    expect(record.billLink).toEqual({
      key: { congress: 119, type: 's', number: 4668 },
      via: 'amendment-target',
      title: 'S. 4668',
      officialTitle: null,
    });
  });

  it('225: an en bloc vote keeps all 74 documents in file order and links no bill', () => {
    const record = mapFixture(119, 2, 225);
    expect(record.vote.documents).toHaveLength(74);
    expect(record.vote.documents[0]).toEqual({
      type: 'PN',
      number: '730-11',
      title: 'John Breslow, of Arizona, to be Ambassador to the Republic of Cyprus',
    });
    expect(record.vote.documents.every((document) => document.type === 'PN')).toBe(true);
    expect(record.vote).toMatchObject({
      documentType: 'PN',
      documentNumber: '730-11',
      motionKind: 'nomination',
    });
    expect(record.billLink).toBeNull();
  });

  it('225 edited to carry bills: every bill-type document gets a partial row, the first is bill_id', () => {
    const document = edited(225, (rollCall) => ({
      ...rollCall,
      document: (rollCall.document ?? []).map((sourceDocument, index) => {
        if (index === 0 || index === 2) {
          return { ...sourceDocument, document_type: 'S.', document_number: '100' };
        }
        return index === 1
          ? { ...sourceDocument, document_type: 'H.R.', document_number: '200' }
          : sourceDocument;
      }),
    }));
    const record = mapRollCallVote(document, contextFor(119, 2, 225));
    expect(record.billLink?.key).toEqual({ congress: 119, type: 's', number: 100 });
    expect(record.billLink?.via).toBe('document');
    expect(record.otherBills.map((bill) => bill.key)).toEqual([
      { congress: 119, type: 'hr', number: 200 },
    ]);
    expect(record.vote.documents.filter((entry) => entry.type !== 'PN')).toHaveLength(3);
  });

  it('00009: a Vice President tie-break at 50-50 passes from vote_result', () => {
    const record = mapFixture(119, 2, 9);
    expect(record.tieBreaker).toEqual({
      byWhom: 'Vice President of the United States',
      option: 'yes',
    });
    expect(record.vote).toMatchObject({
      yesCount: 50,
      noCount: 50,
      result: 'Point of Order Well Taken',
      passed: true,
      motionKind: 'procedural',
    });
    expect(record.billLink?.key).toEqual({ congress: 119, type: 'sjres', number: 98 });
  });

  it('00073: cloture rejected at 53-47 is not passed', () => {
    const record = mapFixture(119, 2, 73);
    expect(record.vote).toMatchObject({
      yesCount: 53,
      noCount: 47,
      majorityRequirement: '3/5',
      result: 'Cloture Motion Rejected',
      passed: false,
      motionKind: 'cloture',
    });
    expect(record.billLink?.key).toEqual({ congress: 119, type: 's', number: 1383 });
    expect(record.billLink?.via).toBe('amendment-target');
  });

  it('00050: one Present and one Not Voting; modify_date four months later', () => {
    const record = mapFixture(119, 2, 50);
    expect(record.vote).toMatchObject({
      presentCount: 1,
      notVotingCount: 1,
      votedOn: '2026-03-10',
      sourceUpdatedAt: new Date('2026-07-21T20:46:00Z'),
    });
    expect(record.billLink?.key).toEqual({ congress: 119, type: 'hr', number: 6644 });
    expect(record.positions.map((position) => [position.voterKey, position.rawOption])).toEqual([
      ['S429', 'Yea'],
      ['S391', 'Nay'],
    ]);
  });

  it('00228: passage of a House bill, voted at 03:37 AM', () => {
    const record = mapFixture(119, 2, 228);
    expect(record.vote).toMatchObject({
      question: 'On Passage of the Bill',
      motionKind: 'passage',
      result: 'Bill Passed',
      passed: true,
      votedAt: new Date('2026-08-08T07:37:00Z'),
    });
    expect(record.billLink?.key).toEqual({ congress: 119, type: 'hr', number: 6500 });
  });

  it('119-1-00015: a tie-broken nomination', () => {
    const record = mapFixture(119, 1, 15);
    expect(record.tieBreaker).toEqual({
      byWhom: 'Vice President of the United States',
      option: 'yes',
    });
    expect(record.vote).toMatchObject({
      sourceId: '119-1-00015',
      congressSession: 1,
      passed: true,
    });
    expect(record.billLink).toBeNull();
  });

  it('116-2-00033: impeachment Guilty / Not Guilty map to yes / no and the tally holds', () => {
    const record = mapRollCallVote(fixtureRollCall(116, 2, 33), {
      ...contextFor(116, 2, 33),
      legislatorIdByLisId: new Map(),
    });
    expect(record.vote).toMatchObject({
      question: 'Guilty or Not Guilty',
      motionKind: 'other',
      result: 'Not Guilty',
      passed: false,
      yesCount: 48,
      noCount: 52,
    });
    expect(
      record.positions.map((position) => [position.voterName, position.option, position.rawOption]),
    ).toEqual([
      ['Braun (R-IN)', 'no', 'Not Guilty'],
      ['Young (R-IN)', 'no', 'Not Guilty'],
    ]);
    expect(record.billLink?.key).toEqual({ congress: 116, type: 'hres', number: 755 });
  });

  it('116-2-00292: a veto override on New Year’s Day 2021', () => {
    const record = mapFixture(116, 2, 292);
    expect(record.vote).toMatchObject({
      votedOn: '2021-01-01',
      votedAt: new Date('2021-01-01T18:38:00Z'),
      majorityRequirement: '2/3',
      result: 'Veto Overridden',
      passed: true,
      motionKind: 'passage',
    });
  });
});

describe('mapRollCallVote invariants', () => {
  it('rejects a document for another vote', () => {
    expect(
      invariantOf(() => mapRollCallVote(fixtureRollCall(119, 2, 244), contextFor(119, 2, 243))),
    ).toBe('vote-identity-mismatch');
    expect(
      invariantOf(() => mapRollCallVote(fixtureRollCall(119, 2, 244), contextFor(119, 1, 244))),
    ).toBe('vote-identity-mismatch');
  });

  it('rejects a member listed twice', () => {
    const document = edited(244, (rollCall) => {
      const [first] = rollCall.members.member;
      if (first === undefined) {
        throw new Error('fixture has members');
      }
      return {
        ...rollCall,
        members: { ...rollCall.members, member: [...rollCall.members.member, first] },
      };
    });
    expect(invariantOf(() => mapRollCallVote(document, contextFor(119, 2, 244)))).toBe(
      'duplicate-member',
    );
  });

  it('rejects an unknown vote_cast', () => {
    const document = edited(244, (rollCall) => ({
      ...rollCall,
      members: {
        ...rollCall.members,
        member: rollCall.members.member.map((member, index) =>
          index === 0 ? { ...member, vote_cast: 'Excused' } : member,
        ),
      },
    }));
    expect(invariantOf(() => mapRollCallVote(document, contextFor(119, 2, 244)))).toBe(
      'unknown-vote-cast',
    );
  });

  it('rejects a tally that disagrees with the member list', () => {
    const document = edited(244, (rollCall) => ({
      ...rollCall,
      count: { ...rollCall.count, yeas: '48' },
    }));
    const error = (() => {
      try {
        mapRollCallVote(document, contextFor(119, 2, 244));
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(SourceDataError);
    expect(error instanceof Error && error.message).toBe(
      'senate.gov senate-vote 119-2-00244: tally-mismatch: yes 49 ≠ yeas 48',
    );
  });

  it('rejects a bill-type document whose number is not an integer', () => {
    const document = edited(244, (rollCall) => ({
      ...rollCall,
      document: (rollCall.document ?? []).map((sourceDocument) => ({
        ...sourceDocument,
        document_type: 'S.',
        document_number: '12a',
      })),
    }));
    expect(invariantOf(() => mapRollCallVote(document, contextFor(119, 2, 244)))).toBe(
      'invalid-bill-number',
    );
  });

  it('rejects an unreadable vote_date', () => {
    const document = edited(244, (rollCall) => ({
      ...rollCall,
      vote_date: 'February 30, 2026,  01:00 PM',
    }));
    expect(invariantOf(() => mapRollCallVote(document, contextFor(119, 2, 244)))).toBe(
      'invalid-timestamp',
    );
  });

  it('marks an unknown vote_result phrase instead of guessing', () => {
    const document = edited(244, (rollCall) => ({ ...rollCall, vote_result: 'Motion Withdrawn' }));
    const record = mapRollCallVote(document, contextFor(119, 2, 244));
    expect(record.vote.passed).toBeNull();
    expect(record.vote.result).toBe('Motion Withdrawn');
    expect(record.outcomeRecognized).toBe(false);
  });

  it('keeps a record without modify_date (1989-era shape)', () => {
    const document = edited(244, (rollCall) => {
      const { modify_date: _dropped, ...rest } = rollCall;
      return rest;
    });
    expect(mapRollCallVote(document, contextFor(119, 2, 244)).vote.sourceUpdatedAt).toBeNull();
  });
});
