/**
 * Independent acceptance tests for `mapRollCallVote`, card M1-05's central mapper, covering
 * acceptance criteria 2-4 (detail parsing: Eastern timestamps, nominations, amendments, en bloc,
 * tie_breaker; bill linking) plus the attack list (Indiana-only positions, every bill-type document
 * gets a bills row) and the adversarial-XML list (duplicate member, unknown vote_cast, tally
 * mismatch, invalid bill number, identity mismatch). Derived from
 * docs/design/M1-05-senate-votes.md §3.6/§4.4 and the recorded fixtures, independent of
 * map-roll-call-vote.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import { mapRollCallVote, type SenateVoteMappingContext } from './map-roll-call-vote.js';
import type { RollCallVoteDocument } from './roll-call-vote-schema.js';
import { rollCallVoteUrl } from './senate-gov-urls.js';
import { fixtureRollCall } from './testing/fixture-votes.js';

const LIS_MAP = new Map([
  ['S391', 'legislator-young'],
  ['S429', 'legislator-banks'],
]);

function context(
  congress: number,
  session: 1 | 2,
  voteNumber: number,
  overrides: Partial<SenateVoteMappingContext> = {},
): SenateVoteMappingContext {
  return {
    congress,
    session,
    voteNumber,
    sourceUrl: rollCallVoteUrl(congress, session, voteNumber).href,
    legislatorIdByLisId: LIS_MAP,
    trackedStateCode: 'IN',
    ...overrides,
  };
}

function map(
  congress: number,
  session: 1 | 2,
  voteNumber: number,
  overrides: Partial<SenateVoteMappingContext> = {},
) {
  return mapRollCallVote(
    fixtureRollCall(congress, session, voteNumber),
    context(congress, session, voteNumber, overrides),
  );
}

describe('mapRollCallVote: vote 244 (concurrent resolution, both Indiana senators, DST-free Sept date)', () => {
  const record = map(119, 2, 244);

  it('parses the Eastern vote_date to the exact instant and calendar date', () => {
    expect(record.vote.votedOn).toBe('2026-09-24');
    expect(record.vote.votedAt.toISOString()).toBe('2026-09-24T17:45:00.000Z');
  });

  it('question, motion kind (the corrected concurrence rule) and outcome', () => {
    expect(record.vote.question).toBe('On the Concurrent Resolution');
    expect(record.vote.motionKind).toBe('passage');
    expect(record.vote.result).toBe('Concurrent Resolution Rejected');
    expect(record.vote.passed).toBe(false);
    expect(record.outcomeRecognized).toBe(true);
  });

  it('links to the primary document (H.Con.Res. 89) via "document"', () => {
    expect(record.billLink).toMatchObject({
      key: { congress: 119, type: 'hconres', number: 89 },
      via: 'document',
    });
    expect(record.otherBills).toEqual([]);
  });

  it('stores Indiana-only positions (2 of 100), both Nay, both resolved', () => {
    expect(record.positions).toHaveLength(2);
    const byKey = new Map(record.positions.map((position) => [position.voterKey, position]));
    expect(byKey.get('S391')).toMatchObject({
      legislatorId: 'legislator-young',
      option: 'no',
      rawOption: 'Nay',
      party: 'Republican',
      voterName: 'Young (R-IN)',
    });
    expect(byKey.get('S429')).toMatchObject({ legislatorId: 'legislator-banks', option: 'no' });
  });

  it('positionResolution counts 98 untracked (non-Indiana) voters and 0 unresolved', () => {
    expect(record.positionResolution).toEqual({ resolved: 2, untracked: 98, unresolved: [] });
  });

  it('the tally is still checked across all 100 members, not just the 2 stored', () => {
    // yesCount/noCount come from <count>, over all 100 members, independent of the Indiana filter.
    expect(record.vote.yesCount).toBe(49);
    expect(record.vote.noCount).toBe(50);
    expect(record.vote.notVotingCount).toBe(1);
  });

  it('no tie-breaker on an ordinary vote', () => {
    expect(record.tieBreaker).toBeNull();
  });
});

describe('mapRollCallVote: vote 241 (nomination, PN with a part suffix)', () => {
  const record = map(119, 2, 241);

  it('document_type PN never resolves to a bill: bill_id stays null', () => {
    expect(record.vote.documentType).toBe('PN');
    expect(record.vote.documentNumber).toBe('999-1');
    expect(record.billLink).toBeNull();
    expect(record.otherBills).toEqual([]);
  });

  it('motion kind is nomination', () => {
    expect(record.vote.motionKind).toBe('nomination');
  });

  it('both Indiana senators voted Yea and resolve', () => {
    expect(record.positions.map((position) => [position.voterKey, position.option])).toEqual([
      ['S429', 'yes'],
      ['S391', 'yes'],
    ]);
  });
});

describe('mapRollCallVote: vote 242 (amendment; bill lives in amendment_to_document_number)', () => {
  const record = map(119, 2, 242);

  it('the primary document is an empty S.Amdt. with no number', () => {
    expect(record.vote.documentType).toBe('S.Amdt.');
    expect(record.vote.documentNumber).toBeNull();
    expect(record.vote.amendmentNumber).toBe('S.Amdt. 6776');
  });

  it('the bill link comes from the amendment target, not the document', () => {
    expect(record.billLink).toMatchObject({
      key: { congress: 119, type: 's', number: 4668 },
      via: 'amendment-target',
    });
  });

  it('accepts the unpadded internal vote_number matching the requested (padded, externally) number', () => {
    // The detail file's own <vote_number> is '242' (unpadded); the request came in as the plain
    // integer 242. mapRollCallVote must not require the detail to repeat any padding.
    expect(record.vote.rollCallNumber).toBe(242);
    expect(record.vote.sourceId).toBe('119-2-00242');
  });
});

describe('mapRollCallVote: vote 225 (en bloc, 74 documents, all nominations)', () => {
  const record = map(119, 2, 225);

  it('keeps every one of the 74 documents, in file order, and drops none', () => {
    expect(record.vote.documents).toHaveLength(74);
  });

  it('no bill link (every document is a nomination) and no other-bill rows either', () => {
    expect(record.billLink).toBeNull();
    expect(record.otherBills).toEqual([]);
  });
});

describe('mapRollCallVote: attack — every bill-type document gets a bills row, not only the primary', () => {
  it('a synthetic multi-bill vote links bill_id to the primary and lists the rest in otherBills', () => {
    // No recorded en bloc vote actually carries more than one bill-type document (119-2-00225's 74
    // documents are all nominations), so this constructs the scenario from a parsed fixture: two
    // bill-type <document> entries in file order, as an en bloc bill vote would look.
    const base = fixtureRollCall(119, 2, 225);
    const [firstDocument, secondDocument] = base.roll_call_vote.document ?? [];
    if (firstDocument === undefined || secondDocument === undefined) {
      throw new Error('fixture 225 unexpectedly has fewer than two documents');
    }
    const edited: RollCallVoteDocument = {
      roll_call_vote: {
        ...base.roll_call_vote,
        document: [
          {
            ...firstDocument,
            document_type: 'H.R.',
            document_number: '200',
            document_congress: '119',
          },
          {
            ...secondDocument,
            document_type: 'S.',
            document_number: '100',
            document_congress: '119',
          },
        ],
      },
    };
    const record = mapRollCallVote(edited, context(119, 2, 225));
    expect(record.billLink).toMatchObject({ key: { congress: 119, type: 'hr', number: 200 } });
    expect(record.otherBills).toEqual([
      expect.objectContaining({ key: { congress: 119, type: 's', number: 100 } }),
    ]);
  });

  it('a duplicate bill-type document (same key as the primary) is not listed twice in otherBills', () => {
    const base = fixtureRollCall(119, 2, 225);
    const [firstDocument, secondDocument] = base.roll_call_vote.document ?? [];
    if (firstDocument === undefined || secondDocument === undefined) {
      throw new Error('fixture 225 unexpectedly has fewer than two documents');
    }
    const edited: RollCallVoteDocument = {
      roll_call_vote: {
        ...base.roll_call_vote,
        document: [
          {
            ...firstDocument,
            document_type: 'H.R.',
            document_number: '200',
            document_congress: '119',
          },
          {
            ...secondDocument,
            document_type: 'H.R.',
            document_number: '200',
            document_congress: '119',
          },
        ],
      },
    };
    const record = mapRollCallVote(edited, context(119, 2, 225));
    expect(record.otherBills).toEqual([]);
  });
});

describe('mapRollCallVote: vote 119-2-00009 (Vice President tie-break)', () => {
  const record = map(119, 2, 9);

  it('tieBreaker captures the VP and their option; it is not a member position', () => {
    expect(record.tieBreaker).toEqual({
      byWhom: 'Vice President of the United States',
      option: 'yes',
    });
    expect(record.positions.some((position) => position.voterName.includes('Vice President'))).toBe(
      false,
    );
  });

  it('passed comes from vote_result (a 50-50 tie broken by the VP), never from the tally alone', () => {
    expect(record.vote.yesCount).toBe(50);
    expect(record.vote.noCount).toBe(50);
    expect(record.vote.passed).toBe(true); // "Point of Order Well Taken"
  });
});

describe('mapRollCallVote: vote 119-2-00073 (cloture rejected at 53-47, a 3/5 threshold)', () => {
  it('passed is false even though 53 > 47, because 3/5 of 100 was required', () => {
    const record = map(119, 2, 73);
    expect(record.vote.yesCount).toBe(53);
    expect(record.vote.noCount).toBe(47);
    expect(record.vote.passed).toBe(false);
    expect(record.vote.majorityRequirement).toBe('3/5');
    expect(record.billLink).toMatchObject({ via: 'amendment-target' });
  });
});

describe('mapRollCallVote: vote 119-2-00050 (Present and Not Voting both occur)', () => {
  it('presentCount and notVotingCount are 1 each, and source_updated_at is the (much later) modify_date', () => {
    const record = map(119, 2, 50);
    expect(record.vote.presentCount).toBe(1);
    expect(record.vote.notVotingCount).toBe(1);
    expect(record.vote.sourceUpdatedAt?.toISOString()).toBe('2026-07-21T20:46:00.000Z');
    expect(record.vote.votedAt.toISOString().slice(0, 10)).toBe('2026-03-10');
  });
});

describe('mapRollCallVote: vote 116-2-00033 (impeachment trial: Guilty / Not Guilty)', () => {
  const record = map(116, 2, 33);

  it('Guilty and Not Guilty map to yes/no and are counted in the tally', () => {
    expect(record.vote.yesCount).toBe(48);
    expect(record.vote.noCount).toBe(52);
  });

  it('"Guilty or Not Guilty" does not match any named motion-kind pattern: other', () => {
    expect(record.vote.motionKind).toBe('other');
  });

  it('the result "Not Guilty" is a failed outcome, not a false-positive match on "Guilty"', () => {
    expect(record.vote.passed).toBe(false);
  });
});

describe('mapRollCallVote: vote 116-2-00292 (veto override spanning the January rollover)', () => {
  it('a 2/3 majority veto override on January 1, 2021 passes', () => {
    const record = map(116, 2, 292);
    expect(record.vote.votedOn).toBe('2021-01-01');
    expect(record.vote.majorityRequirement).toBe('2/3');
    expect(record.vote.passed).toBe(true);
  });
});

describe('mapRollCallVote: adversarial XML (constructed edits of parsed fixtures)', () => {
  const base = fixtureRollCall(119, 2, 244);

  function invariantOf(fn: () => unknown): string {
    try {
      fn();
    } catch (error) {
      if (error instanceof SourceDataError) return error.invariant ?? '(no invariant)';
      throw error;
    }
    throw new Error('expected mapRollCallVote to throw a SourceDataError');
  }

  it('vote-identity-mismatch: the document is for a different vote number than requested', () => {
    expect(invariantOf(() => mapRollCallVote(base, context(119, 2, 245)))).toBe(
      'vote-identity-mismatch',
    );
  });

  it('duplicate-member: the same lis_member_id appears twice', () => {
    const [firstMember] = base.roll_call_vote.members.member;
    if (firstMember === undefined) throw new Error('fixture 244 has no members');
    const edited: RollCallVoteDocument = {
      roll_call_vote: {
        ...base.roll_call_vote,
        members: {
          member: [firstMember, firstMember, ...base.roll_call_vote.members.member.slice(1)],
        },
      },
    };
    expect(invariantOf(() => mapRollCallVote(edited, context(119, 2, 244)))).toBe(
      'duplicate-member',
    );
  });

  it('unknown-vote-cast: a member with an unrecognized vote_cast value', () => {
    const [firstMember, ...rest] = base.roll_call_vote.members.member;
    if (firstMember === undefined) throw new Error('fixture 244 has no members');
    const edited: RollCallVoteDocument = {
      roll_call_vote: {
        ...base.roll_call_vote,
        members: { member: [{ ...firstMember, vote_cast: 'Abstain' }, ...rest] },
      },
    };
    expect(invariantOf(() => mapRollCallVote(edited, context(119, 2, 244)))).toBe(
      'unknown-vote-cast',
    );
  });

  it('tally-mismatch: the published <count> disagrees with the actual member tally', () => {
    const edited: RollCallVoteDocument = {
      roll_call_vote: {
        ...base.roll_call_vote,
        count: { ...base.roll_call_vote.count, yeas: '999' },
      },
    };
    expect(invariantOf(() => mapRollCallVote(edited, context(119, 2, 244)))).toBe('tally-mismatch');
  });

  it('invalid-bill-number: a bill-type document whose number is not a positive integer', () => {
    const [firstDocument] = base.roll_call_vote.document ?? [];
    if (firstDocument === undefined) throw new Error('fixture 244 has no document');
    const edited: RollCallVoteDocument = {
      roll_call_vote: {
        ...base.roll_call_vote,
        document: [{ ...firstDocument, document_number: '12a' }],
      },
    };
    expect(invariantOf(() => mapRollCallVote(edited, context(119, 2, 244)))).toBe(
      'invalid-bill-number',
    );
  });

  it('unknown-vote-cast on the tie_breaker itself is also caught', () => {
    const edited: RollCallVoteDocument = {
      roll_call_vote: {
        ...base.roll_call_vote,
        tie_breaker: { by_whom: 'Vice President of the United States', tie_breaker_vote: 'Maybe' },
      },
    };
    expect(invariantOf(() => mapRollCallVote(edited, context(119, 2, 244)))).toBe(
      'unknown-vote-cast',
    );
  });

  it('a malformed vote_date fails as invalid-timestamp with the offending field named', () => {
    const edited: RollCallVoteDocument = {
      roll_call_vote: { ...base.roll_call_vote, vote_date: 'not a real date' },
    };
    try {
      mapRollCallVote(edited, context(119, 2, 244));
      throw new Error('expected a throw');
    } catch (error) {
      expect(error).toBeInstanceOf(SourceDataError);
      expect((error as SourceDataError).invariant).toBe('invalid-timestamp');
    }
  });
});
