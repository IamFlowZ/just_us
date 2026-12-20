import { describe, expect, it } from 'vitest';
import {
  ALL_PAGE_TYPES_BUILT,
  NO_PAGE_TYPES_BUILT,
} from '../../testing/published-links-for-tests.js';
import { loadVoteFixture } from '../../testing/vote-fixtures.js';
import type { VotePageView, VotePositionView } from '../read-models/vote-page-view.js';
import { buildVotePositions, orderPositions, POSITIONS_COPY } from './vote-positions.js';

/** A seeded shuffle, so a failure reproduces. */
function shuffled<Item>(items: readonly Item[], seed: number): readonly Item[] {
  const copy = [...items];
  let state = seed;
  for (let index = copy.length - 1; index > 0; index -= 1) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    const other = state % (index + 1);
    const current = copy[index] as Item;
    copy[index] = copy[other] as Item;
    copy[other] = current;
  }
  return copy;
}

function withPositions(view: VotePageView, positions: readonly VotePositionView[]): VotePageView {
  return { ...view, positions };
}

/** Replaces one recorded position (an inline edit of a recorded row, the M1-05 precedent). */
function editPosition(
  view: VotePageView,
  voterName: string,
  edit: Partial<VotePositionView>,
): VotePageView {
  const index = view.positions.findIndex((position) => position.voterName === voterName);
  if (index < 0) {
    throw new Error(`no position printed as ${voterName}`);
  }
  return withPositions(
    view,
    view.positions.map((position, at) => (at === index ? { ...position, ...edit } : position)),
  );
}

describe('orderPositions', () => {
  it('groups Yes, No, Present, Excused, Did not vote, each by family then given name', () => {
    const ordered = orderPositions(loadVoteFixture('in-2026-house-403').positions);
    const groups = ordered.map((position) => position.option);
    expect([...new Set(groups)]).toEqual(['yes', 'no', 'excused', 'not_voting']);
    expect(groups.filter((option) => option === 'yes')).toHaveLength(67);
    for (const option of ['yes', 'no', 'excused'] as const) {
      const families = ordered
        .filter((position) => position.option === option)
        .map((position) => position.legislator?.familyName ?? '');
      expect(families).toEqual(
        families.toSorted((left, right) =>
          left.localeCompare(right, 'en-US', { sensitivity: 'base' }),
        ),
      );
    }
  });

  it('is the same for any input order (20 shuffles of the 100-row table)', () => {
    const positions = loadVoteFixture('in-2026-house-403').positions;
    const expected = orderPositions(positions).map((position) => position.voterKey);
    for (let seed = 1; seed <= 20; seed += 1) {
      expect(
        orderPositions(shuffled(positions, seed)).map((position) => position.voterKey),
      ).toEqual(expected);
    }
  });

  it('orders candidates by name after the standard groups, then members within each', () => {
    const ordered = orderPositions(loadVoteFixture('us-house-119-1-2').positions);
    expect(ordered.map((position) => position.rawOption)).toEqual([
      'Jeffries',
      'Jeffries',
      ...Array.from({ length: 7 }, () => 'Johnson (LA)'),
    ]);
    expect(ordered.slice(0, 2).map((position) => position.legislator?.familyName)).toEqual([
      'Carson',
      'Mrvan',
    ]);
  });

  it('breaks a tie of identical names on voter_key, and sorts printed names by the printed text', () => {
    const view = loadVoteFixture('in-2026-house-403');
    const [first, second] = view.positions;
    if (first === undefined || second === undefined) {
      throw new Error('fixture has fewer than two positions');
    }
    const twins = [
      { ...second, voterKey: 'b', legislator: first.legislator, option: 'yes' as const },
      { ...first, voterKey: 'a', option: 'yes' as const },
    ];
    expect(orderPositions(twins).map((position) => position.voterKey)).toEqual(['a', 'b']);

    const printed = {
      ...first,
      voterKey: 'z',
      voterName: 'Aardvark, A',
      legislator: null,
      option: 'yes' as const,
    };
    expect(orderPositions([first, printed])[0]?.voterName).toBe('Aardvark, A');
  });
});

describe('buildVotePositions', () => {
  it('captions the Indiana House table with every non-zero group in row order', () => {
    const positions = buildVotePositions(loadVoteFixture('in-2026-house-403'), NO_PAGE_TYPES_BUILT);
    expect(positions.caption).toBe(
      '100 members of the Indiana House: 67 yes, 25 no, 7 excused, 1 did not vote',
    );
    expect(positions.sectionHeading).toBe(POSITIONS_COPY.stateHeading);
    expect(positions.scopeNote).toBeNull();
    expect(positions.scope).toBe('whole-chamber');
    expect(positions.columns).toEqual(['Name', 'Vote', 'Party', 'District']);
    expect(positions.columnShortLabels).toEqual({ District: 'Dist.' });
    expect(positions.rows).toHaveLength(100);
    expect(positions.emptyText).toBeNull();
    expect(positions.printedNameNote).toBeNull();
  });

  it('takes Indiana party and district from the term at the vote (positions carry no party, F4)', () => {
    const positions = buildVotePositions(
      loadVoteFixture('in-2026-house-403'),
      ALL_PAGE_TYPES_BUILT,
    );
    const haggard = positions.rows.find(
      (row) => row.name.kind === 'linked' && row.name.link.text === 'Craig Haggard',
    );
    expect(haggard).toEqual({
      key: 'ocd-person/006e6bcf-0a2c-4eef-92e3-44714f31aa4e',
      name: { kind: 'linked', link: { href: '/legislators/craig-haggard', text: 'Craig Haggard' } },
      voteText: 'Yes',
      partyText: 'Republican',
      districtText: '57',
    });
  });

  it('captions federal tables for Indiana only, and drops District for the U.S. Senate', () => {
    const house = buildVotePositions(loadVoteFixture('us-house-119-2-100'), NO_PAGE_TYPES_BUILT);
    expect(house.caption).toBe("Indiana's 9 U.S. House members: 2 yes, 7 no");
    expect(house.sectionHeading).toBe("How Indiana's members voted");
    expect(house.scopeNote).toBe(
      "We list only Indiana's members. The totals above count the whole U.S. House.",
    );
    expect(house.scope).toBe('indiana-delegation');

    const senate = buildVotePositions(
      loadVoteFixture('us-senate-119-2-00244'),
      NO_PAGE_TYPES_BUILT,
    );
    expect(senate.caption).toBe("Indiana's 2 U.S. senators: 2 no");
    expect(senate.columns).toEqual(['Name', 'Vote', 'Party']);
    expect(senate.rows.every((row) => row.districtText === null)).toBe(true);
  });

  it('uses singular nouns for one member and one senator', () => {
    const house = loadVoteFixture('us-house-119-2-100');
    expect(
      buildVotePositions(withPositions(house, house.positions.slice(0, 1)), NO_PAGE_TYPES_BUILT)
        .caption,
    ).toMatch(/^Indiana's 1 U\.S\. House member: 1 (yes|no)$/);
    const senate = loadVoteFixture('us-senate-119-2-00244');
    expect(
      buildVotePositions(withPositions(senate, senate.positions.slice(0, 1)), NO_PAGE_TYPES_BUILT)
        .caption,
    ).toBe("Indiana's 1 U.S. senator: 1 no");
    const indiana = loadVoteFixture('in-2026-senate-12');
    expect(
      buildVotePositions(withPositions(indiana, indiana.positions.slice(0, 1)), NO_PAGE_TYPES_BUILT)
        .caption,
    ).toMatch(/^1 member of the Indiana Senate: 1 /);
  });

  it('captions candidate votes by candidate, and the scope note names no totals', () => {
    const positions = buildVotePositions(loadVoteFixture('us-house-119-1-2'), NO_PAGE_TYPES_BUILT);
    expect(positions.caption).toBe(
      "Indiana's 9 U.S. House members: 2 voted for Jeffries, 7 voted for Johnson (LA)",
    );
    expect(positions.scopeNote).toBe("We list only Indiana's members.");
    expect(positions.rows[0]?.voteText).toBe('Jeffries');
  });

  it('prints names as plain text until legislator pages are built, and links them after', () => {
    const view = loadVoteFixture('us-senate-119-2-00244');
    expect(buildVotePositions(view, NO_PAGE_TYPES_BUILT).rows[0]?.name).toEqual({
      kind: 'linked',
      link: { href: null, text: 'Jim Banks' },
    });
    expect(buildVotePositions(view, ALL_PAGE_TYPES_BUILT).rows[0]?.name).toEqual({
      kind: 'linked',
      link: { href: '/legislators/jim-banks', text: 'Jim Banks' },
    });
  });

  it('prints an unresolved voter by name, unlinked, with the note under the table', () => {
    const view = editPosition(loadVoteFixture('us-house-119-2-100'), 'André Carson', {
      legislator: null,
    });
    const positions = buildVotePositions(view, ALL_PAGE_TYPES_BUILT);
    const row = positions.rows.find((candidate) => candidate.key === 'C001072');
    expect(row?.name).toEqual({ kind: 'printed', text: 'André Carson' });
    expect(row?.partyText).toBe('Democratic');
    expect(positions.printedNameNote).toBe(POSITIONS_COPY.printedNameNote);
  });

  it('guards against a voter resolved to a member of the other chamber (the wrong Johnson, F6)', () => {
    // Recorded: Sen. Tyler Johnson, correctly resolved since M2-14. Edited back to the F6 shape:
    // resolved to a House member with no Senate seat, so party may come from the position only.
    const view = editPosition(loadVoteFixture('in-2026-senate-12'), 'Johnson', {
      legislator: {
        slug: 'blake-johnson',
        displayName: 'Blake Johnson',
        givenName: 'Blake',
        familyName: 'Johnson',
        party: 'Democratic',
      },
      seatAtVote: null,
      seatedInOtherChamberAtVote: true,
    });
    const positions = buildVotePositions(view, ALL_PAGE_TYPES_BUILT);
    const row = positions.rows.find(
      (candidate) => candidate.name.kind === 'printed' && candidate.name.text === 'Johnson',
    );
    expect(row).toEqual({
      key: expect.any(String),
      name: { kind: 'printed', text: 'Johnson' },
      voteText: 'Yes',
      partyText: 'Not on record',
      districtText: 'Not on record',
    });
    expect(
      positions.rows.some(
        (candidate) =>
          candidate.name.kind === 'linked' && candidate.name.link.text === 'Blake Johnson',
      ),
    ).toBe(false);
    expect(positions.printedNameNote).not.toBeNull();
  });

  it('links a member with no seat at the vote date and says the district is not on record (Andy Zay)', () => {
    const positions = buildVotePositions(
      loadVoteFixture('in-2026-senate-12'),
      ALL_PAGE_TYPES_BUILT,
    );
    const zay = positions.rows.find(
      (row) => row.name.kind === 'linked' && row.name.link.href === '/legislators/andy-zay',
    );
    expect(zay?.districtText).toBe('Not on record');
    expect(zay?.voteText).toBe('Yes');
  });

  it('takes party from the position first, then the term, then the legislator', () => {
    const base = loadVoteFixture('us-house-119-2-100');
    const party = (edit: Partial<VotePositionView>): string | undefined =>
      buildVotePositions(editPosition(base, 'André Carson', edit), NO_PAGE_TYPES_BUILT).rows.find(
        (row) => row.key === 'C001072',
      )?.partyText;
    const legislator = {
      slug: 'andre-carson',
      displayName: 'André Carson',
      givenName: 'André',
      familyName: 'Carson',
      party: 'Legislator Party',
    };
    expect(
      party({
        positionParty: 'Position Party',
        seatAtVote: { districtNumber: 7, termParty: 'Term Party' },
        legislator,
      }),
    ).toBe('Position Party');
    expect(
      party({
        positionParty: null,
        seatAtVote: { districtNumber: 7, termParty: 'Term Party' },
        legislator,
      }),
    ).toBe('Term Party');
    expect(
      party({
        positionParty: null,
        seatAtVote: { districtNumber: 7, termParty: null },
        legislator,
      }),
    ).toBe('Legislator Party');
    expect(
      party({ positionParty: null, seatAtVote: null, legislator: { ...legislator, party: null } }),
    ).toBe('Not on record');
  });

  it('replaces the table with a sentence when the vote has no positions', () => {
    const positions = buildVotePositions(
      withPositions(loadVoteFixture('us-house-119-2-100'), []),
      NO_PAGE_TYPES_BUILT,
    );
    expect(positions.rows).toEqual([]);
    expect(positions.emptyText).toBe(POSITIONS_COPY.empty);
    expect(positions.caption).toBe("Indiana's 0 U.S. House members");
  });
});
