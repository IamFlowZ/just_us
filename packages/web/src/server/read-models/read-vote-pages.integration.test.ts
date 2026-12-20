import { seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  insertReadModelScenario,
  SCENARIO_BILL_ROUTE_KEYS,
  SCENARIO_BILL_SLUGS,
  SCENARIO_LEGISLATOR_SLUGS,
  SCENARIO_VOTE_KEYS,
} from '../../testing/read-model-scenario.js';
import { readVotePages } from './read-vote-pages.js';
import type { VotePageView, VotePositionView } from './vote-page-view.js';

const SLUGS = SCENARIO_LEGISLATOR_SLUGS;

describe('readVotePages', () => {
  const testDatabase = useTestDatabase();
  let views: readonly VotePageView[] = [];

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    await insertReadModelScenario(testDatabase.db);
    views = await readVotePages(testDatabase.db);
  });

  function view(sourceId: string): VotePageView {
    const found = views.find((candidate) => candidate.routeKey.sourceId === sourceId);
    if (found === undefined) {
      throw new Error(`no view for ${sourceId}`);
    }
    return found;
  }

  function position(vote: VotePageView, slug: string): VotePositionView {
    const found = vote.positions.find((candidate) => candidate.legislator?.slug === slug);
    if (found === undefined) {
      throw new Error(`no position for ${slug}`);
    }
    return found;
  }

  it('returns every live vote in canonical order; the removed vote has no view', () => {
    expect(views.map((entry) => entry.routeKey.sourceId)).toEqual([
      SCENARIO_VOTE_KEYS.houseVote.sourceId,
      SCENARIO_VOTE_KEYS.senateVote.sourceId,
      SCENARIO_VOTE_KEYS.indianaSenateVote.sourceId,
    ]);
  });

  it('House vote: every scalar field, a bill reference, counts independent of its 2 positions', () => {
    const house = view(SCENARIO_VOTE_KEYS.houseVote.sourceId);
    expect(house).toMatchObject({
      routeKey: {
        level: 'federal',
        chamber: 'house',
        sessionIdentifier: '119',
        congressSession: 1,
        rollCallNumber: 17,
        sourceId: '119-1-17',
      },
      source: 'congress_gov',
      sessionName: expect.any(String),
      votedOn: '2025-03-01',
      votedAt: '2025-03-01T20:15:00.000Z',
      question: 'On Passage',
      motionKind: null,
      description: null,
      result: 'Passed',
      passed: true,
      majorityRequirement: '1/2',
      counts: { yes: 430, no: 0, present: 0, notVoting: 2 },
      tieBreaker: null,
      bill: {
        routeKey: SCENARIO_BILL_ROUTE_KEYS.federalHouseBill,
        slug: SCENARIO_BILL_SLUGS.federalHouseBill,
        identifier: 'H.R. 5',
        title: 'Test Federal House Bill',
      },
      amendmentNumber: null,
      documents: [],
      sourceUrl: 'https://clerk.house.gov/evs/2025/roll017.xml',
    });
    expect(house.positions).toHaveLength(2);
    expect(house.counts.yes).not.toBe(house.positions.length);
  });

  it('House vote: positions carry the position party, the legislator and the seat at the vote', () => {
    const house = view(SCENARIO_VOTE_KEYS.houseVote.sourceId);
    expect(position(house, SLUGS.federalRepresentative)).toMatchObject({
      option: 'yes',
      rawOption: 'Yea',
      positionParty: 'Democratic',
      legislator: {
        slug: SLUGS.federalRepresentative,
        displayName: 'Test Representative CD-07',
        givenName: 'Test',
        familyName: 'Representative',
        party: 'Democratic',
      },
      seatAtVote: { districtNumber: 7, termParty: 'Democratic' },
      seatedInOtherChamberAtVote: false,
    });
    expect(house.positions.find((entry) => entry.legislator === null)).toMatchObject({
      voterName: 'Unresolved',
      seatAtVote: null,
      seatedInOtherChamberAtVote: false,
    });
  });

  it('Senate vote: the recorded tie-break and documents, no bill, a statewide seat', () => {
    const senate = view(SCENARIO_VOTE_KEYS.senateVote.sourceId);
    expect(senate).toMatchObject({
      source: 'senate_gov',
      routeKey: { congressSession: 2, rollCallNumber: 31 },
      motionKind: 'nomination',
      description: 'A nomination, en bloc.',
      tieBreaker: { byWhom: 'Vice President of the United States', option: 'yes' },
      bill: null,
      counts: { yes: 50, no: 50, present: 0, notVoting: 0 },
    });
    expect(senate.documents).toHaveLength(3);
    expect(position(senate, SLUGS.federalSenator).seatAtVote).toEqual({
      districtNumber: null,
      termParty: 'Republican',
    });
  });

  it('Indiana vote: live positions only, party from the term, the cross-chamber guard', () => {
    const indiana = view(SCENARIO_VOTE_KEYS.indianaSenateVote.sourceId);
    expect(indiana.positions.map((entry) => entry.voterKey)).toEqual([
      'p:former',
      'p:open',
      'p:representative',
      'p:senator',
    ]);
    expect(indiana.positions.every((entry) => entry.positionParty === null)).toBe(true);
    expect(position(indiana, SLUGS.stateSenator)).toMatchObject({
      seatAtVote: { districtNumber: 46, termParty: 'Democratic' },
      seatedInOtherChamberAtVote: false,
    });
    // A House member positioned on a Senate vote: no Senate seat, but a House seat covers the date.
    expect(position(indiana, SLUGS.stateRepresentative)).toMatchObject({
      seatAtVote: null,
      seatedInOtherChamberAtVote: true,
    });
    // The closed House term ended before the vote; the open Senate term covers it.
    expect(position(indiana, SLUGS.closedThenOpenLegislator)).toMatchObject({
      seatAtVote: { districtNumber: 20, termParty: 'Republican' },
      seatedInOtherChamberAtVote: false,
    });
    // No terms at all.
    expect(position(indiana, SLUGS.inactiveLegislator)).toMatchObject({
      option: 'excused',
      seatAtVote: null,
      seatedInOtherChamberAtVote: false,
      legislator: { party: 'Republican' },
    });
    expect(indiana.bill?.routeKey).toEqual(SCENARIO_BILL_ROUTE_KEYS.indianaHouseBill);
  });

  it('keyed selection by (source, source_id) returns only live matches in canonical order', async () => {
    const keyed = await readVotePages(testDatabase.db, {
      kind: 'keys',
      keys: [
        SCENARIO_VOTE_KEYS.indianaSenateVote,
        SCENARIO_VOTE_KEYS.removedVote,
        { source: 'congress_gov', sourceId: SCENARIO_VOTE_KEYS.senateVote.sourceId },
        SCENARIO_VOTE_KEYS.houseVote,
      ],
    });
    expect(keyed.map((entry) => entry.routeKey.sourceId)).toEqual([
      SCENARIO_VOTE_KEYS.houseVote.sourceId,
      SCENARIO_VOTE_KEYS.indianaSenateVote.sourceId,
    ]);
    expect(keyed[1]).toEqual(view(SCENARIO_VOTE_KEYS.indianaSenateVote.sourceId));
  });
});
