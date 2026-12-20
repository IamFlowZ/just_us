import { describe, expect, it } from 'vitest';
import { loadVotePageRows } from '../../testing/read-model-fixtures.js';
import { WebStoredDataInvalidError } from '../errors.js';
import { assembleVotePageViews } from './assemble-vote-page-views.js';
import type { VotePageRows } from './query-vote-page-rows.js';
import type { VotePageView } from './vote-page-view.js';

const rows = loadVotePageRows();
const views = assembleVotePageViews(rows);

function view(sourceId: string): VotePageView {
  const found = views.find((candidate) => candidate.routeKey.sourceId === sourceId);
  if (found === undefined) {
    throw new Error(`no view for ${sourceId}`);
  }
  return found;
}

describe('assembleVotePageViews on recorded rows', () => {
  it('orders votes by level, session, chamber, congress session, roll call', () => {
    expect(views.map((entry) => `${entry.source} ${entry.routeKey.sourceId}`)).toEqual([
      'congress_gov 119-1-2',
      'senate_gov 119-1-00546',
      'senate_gov 119-2-00009',
      'openstates in:2026:senate:rc:12',
    ]);
  });

  it('119-2-00009: the tie-break parsed from raw', () => {
    expect(view('119-2-00009').tieBreaker).toEqual({
      byWhom: 'Vice President of the United States',
      option: 'yes',
    });
    expect(view('119-2-00009').routeKey).toMatchObject({ congressSession: 2, rollCallNumber: 9 });
  });

  it('119-1-00546: 107 documents, no tie-break, counts independent of the 2 Indiana positions', () => {
    const enBloc = view('119-1-00546');
    expect(enBloc.documents).toHaveLength(107);
    expect(enBloc.tieBreaker).toBeNull();
    expect(enBloc.positions).toHaveLength(2);
    expect(enBloc.counts.yes + enBloc.counts.no).toBeGreaterThan(enBloc.positions.length);
  });

  it("119-1-2: the Speaker election's 'other' positions with all counts 0", () => {
    const speaker = view('119-1-2');
    expect(speaker.counts).toEqual({ yes: 0, no: 0, present: 0, notVoting: 0 });
    expect(speaker.positions.every((position) => position.option === 'other')).toBe(true);
    expect(speaker.tieBreaker).toBeNull();
  });

  it('in:2026:senate:rc:12: Zay has no seat; the mis-resolved Johnson sits in the other chamber', () => {
    const indiana = view('in:2026:senate:rc:12');
    expect(indiana.routeKey).toMatchObject({
      level: 'state',
      congressSession: null,
      rollCallNumber: 12,
    });
    const zay = indiana.positions.find((position) => position.legislator?.slug === 'andy-zay');
    expect(zay?.seatAtVote).toBeNull();
    expect(zay?.seatedInOtherChamberAtVote).toBe(false);
    const johnson = indiana.positions.find(
      (position) => position.legislator?.slug === 'blake-johnson',
    );
    expect(johnson?.seatedInOtherChamberAtVote).toBe(true);
    const seated = indiana.positions.filter((position) => position.seatAtVote !== null);
    expect(seated.every((position) => position.positionParty === null)).toBe(true);
    expect(seated.every((position) => position.seatAtVote?.termParty !== null)).toBe(true);
  });

  it('positions are in voter-key order and votedAt is an ISO instant or null', () => {
    for (const entry of views) {
      const keys = entry.positions.map((position) => position.voterKey);
      expect(keys).toEqual(keys.toSorted());
      expect(entry.votedAt === null || /Z$/.test(entry.votedAt)).toBe(true);
    }
  });

  it('is frozen plain JSON', () => {
    expect(Object.isFrozen(view('119-1-00546').documents[0])).toBe(true);
    expect(JSON.parse(JSON.stringify(views))).toEqual(views);
  });
});

describe('assembleVotePageViews on edited rows', () => {
  it('throws WEB_STORED_DATA_INVALID on a Senate vote without its tie_breaker object', () => {
    const edited: VotePageRows = {
      ...rows,
      votes: rows.votes.map((root) =>
        root.source === 'senate_gov' ? { ...root, rawTieBreaker: null } : root,
      ),
    };
    expect(() => assembleVotePageViews(edited)).toThrow(WebStoredDataInvalidError);
  });

  it('throws on malformed documents', () => {
    const edited: VotePageRows = {
      ...rows,
      votes: rows.votes.map((root, index) =>
        index === 0 ? { ...root, documents: [{ title: 'x' }] } : root,
      ),
    };
    expect(() => assembleVotePageViews(edited)).toThrow(/votes\.documents of congress_gov 119-1-2/);
  });

  it('gives an unresolved voter legislator null and no seat', () => {
    const [first, ...rest] = rows.positions;
    if (first === undefined) {
      throw new Error('recorded rows hold no position');
    }
    const unresolved = {
      ...first,
      legislatorSlug: null,
      legislatorDisplayName: null,
      legislatorGivenName: null,
      legislatorFamilyName: null,
      legislatorParty: null,
      hasSeatAtVote: false,
      seatDistrictNumber: null,
      seatTermParty: null,
      seatedInOtherChamber: false,
    };
    const owner = rows.votes.find((root) => root.id === first.voteId);
    const ownerView = assembleVotePageViews({ ...rows, positions: [unresolved, ...rest] }).find(
      (entry) => entry.routeKey.sourceId === owner?.sourceId,
    );
    expect(
      ownerView?.positions.find((position) => position.voterKey === first.voterKey),
    ).toMatchObject({
      legislator: null,
      seatAtVote: null,
      seatedInOtherChamberAtVote: false,
    });
  });

  it('throws an impossible-state Error on a position whose vote was not read', () => {
    expect(() => assembleVotePageViews({ ...rows, votes: rows.votes.slice(1) })).toThrow(
      /^impossible:/,
    );
  });
});
