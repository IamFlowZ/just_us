import { describe, expect, it } from 'vitest';
import { loadLegislatorFixture } from '../testing/legislator-page-fixtures.js';
import { formatDocumentTitle, MAX_DOCUMENT_TITLE_CHARACTERS } from './document-title.js';
import { WEB_ERROR_CODES, WebStoredDataInvalidError } from './errors.js';
import { SEAT_DATE_NOTE } from './legislator-copy.js';
import {
  DEFAULT_LINK_TARGETS,
  type LinkTargets,
  selectSeatStatus,
  toLegislatorPageModel,
  VOTE_DESCRIPTION_MAX_CHARACTERS,
} from './legislator-page-model.js';
import type {
  LegislatorPageView,
  LegislatorTermView,
  RecentVoteView,
} from './read-models/legislator-page-view.js';
import { billPath, isPageTypeBuilt, votePath } from './site-routes.js';

/** The day the fixtures were recorded: after the 2026 election, before the 120th Congress. */
const AS_OF = '2026-12-19';

const GATED: LinkTargets = { billHref: () => null, voteHref: () => null };
const LINKED: LinkTargets = { billHref: billPath, voteHref: votePath };

const HOUSE_TERM: LegislatorTermView = {
  chamber: 'house',
  party: 'Republican',
  startOn: '2025-01-03',
  endOn: null,
  district: { code: 'IN-CD-07', name: "Indiana's 7th congressional district", number: 7 },
};

function term(startOn: string, endOn: string | null): LegislatorTermView {
  return { ...HOUSE_TERM, startOn, endOn };
}

function firstVote(view: LegislatorPageView): RecentVoteView {
  const vote = view.recentVotes[0];
  if (vote === undefined) {
    throw new Error(`fixture ${view.slug} has no votes`);
  }
  return vote;
}

describe('selectSeatStatus', () => {
  it('is serving on an open term that has started', () => {
    expect(selectSeatStatus([term('2025-01-03', null)], AS_OF)).toMatchObject({ kind: 'serving' });
  });

  it('is serving on a closed term that covers the date, including its inclusive last day', () => {
    expect(selectSeatStatus([term('2025-01-03', '2027-01-02')], AS_OF).kind).toBe('serving');
    expect(selectSeatStatus([term('2025-01-03', '2026-12-19')], AS_OF).kind).toBe('serving');
    expect(selectSeatStatus([term('2026-12-19', null)], AS_OF).kind).toBe('serving');
  });

  it('keeps a re-elected member serving, not incoming', () => {
    const current = term('2025-01-03', '2027-01-02');
    const next = term('2027-01-03', null);
    expect(selectSeatStatus([next, current], AS_OF)).toEqual({
      kind: 'serving',
      term: current,
      heldSince: '2025-01-03',
    });
    expect(selectSeatStatus([next, current], '2027-01-03')).toEqual({
      kind: 'serving',
      term: next,
      heldSince: '2025-01-03',
    });
    expect(selectSeatStatus([next, current], '2027-01-04')).toEqual({
      kind: 'serving',
      term: next,
      heldSince: '2025-01-03',
    });
  });

  it('picks the latest start when two terms cover the date', () => {
    const older = term('2020-01-03', null);
    const newer = term('2025-01-03', null);
    // Both are open terms in one seat: an overlap, joined at the earliest start (M2-23).
    expect(selectSeatStatus([older, newer], AS_OF)).toEqual({
      kind: 'serving',
      term: newer,
      heldSince: '2020-01-03',
    });
  });

  it('is incoming on the earliest future term', () => {
    const later = term('2028-01-03', null);
    const sooner = term('2026-12-20', null);
    expect(selectSeatStatus([later, sooner], AS_OF)).toEqual({ kind: 'incoming', term: sooner });
  });

  it('is former on the latest-ended past term', () => {
    const earlier = term('2019-01-03', '2021-01-02');
    const later = term('2023-01-03', '2026-12-18');
    expect(selectSeatStatus([earlier, later], AS_OF)).toEqual({ kind: 'former', term: later });
  });

  it('has no seat on record without terms', () => {
    expect(selectSeatStatus([], AS_OF)).toEqual({ kind: 'no-seat-on-record' });
  });
});

describe('toLegislatorPageModel on the recorded fixtures', () => {
  it('a U.S. Representative: status, details, title fitted to the document-title limit', () => {
    const model = toLegislatorPageModel(loadLegislatorFixture('andre-carson'), AS_OF, GATED);
    expect(model.seat.kind).toBe('serving');
    expect(model.statusSentence.text).toBe(
      "André Carson is the U.S. Representative for Indiana's 7th congressional district.",
    );
    expect(model.statusSentence.date).toBeNull();
    // The full seat phrase would make an 84-character document title; html-validate allows 70.
    expect(model.pageTitle).toBe('André Carson, U.S. Representative');
    expect(model.details).toEqual([
      { term: 'Office', definition: 'U.S. Representative', isoDate: null },
      { term: 'District', definition: "Indiana's 7th congressional district", isoDate: null },
      { term: 'Party', definition: 'Democratic', isoDate: null },
      { term: 'In this seat since', definition: 'January 3, 2025', isoDate: '2025-01-03' },
    ]);
    expect(model.seatDateNote).toBe(
      'This is the earliest date our records show them holding this seat without a break. They may have served longer.',
    );
    expect(model.officialWebsite).toEqual({
      href: 'https://carson.house.gov/',
      hostLabel: 'carson.house.gov',
      linkText: "André Carson's official website",
    });
    expect(model.votesIntro).toBe(
      'Roll call votes on the floor of the U.S. House. We do not include committee votes.',
    );
    expect(model.sourcesSentence).toMatch(/^Bills and House votes come from Congress\.gov\./);
  });

  it('a U.S. Representative: two role sections, over-limit counts, dated cosponsorships', () => {
    const model = toLegislatorPageModel(loadLegislatorFixture('andre-carson'), AS_OF, GATED);
    expect(model.sponsorshipSections.map((section) => section.role)).toEqual([
      'sponsor',
      'cosponsor',
    ]);
    const [sponsored, cosponsored] = model.sponsorshipSections;
    expect(sponsored?.countSentence).toBe('Listed as a sponsor on 16 bills. The 10 most recent:');
    expect(cosponsored?.countSentence).toBe(
      'Listed as a cosponsor on 915 bills. The 10 most recent:',
    );
    expect(cosponsored?.items).toHaveLength(10);
    expect(cosponsored?.items[0]?.dateLine?.label).toMatch(
      /^Cosponsored [A-Z][a-z]+ \d{1,2}, \d{4}$/,
    );
    expect(sponsored?.items[0]?.dateLine?.label).toMatch(/^Sponsored /);
    expect(model.voteRows).toHaveLength(20);
    expect(model.voteCaption).toBe(
      'How André Carson voted on the 20 most recent roll calls, newest first',
    );
    expect(model.votesEmptySentence).toBeNull();
  });

  it('a U.S. Senator: "a U.S. Senator for Indiana", and bill-less votes labelled by description', () => {
    const view = loadLegislatorFixture('todd-young');
    const model = toLegislatorPageModel(view, AS_OF, GATED);
    expect(model.statusSentence.text).toBe('Todd Young is a U.S. Senator for Indiana.');
    expect(model.pageTitle).toBe('Todd Young, U.S. Senator for Indiana');
    const billless = view.recentVotes
      .map((vote, index) => ({ vote, row: model.voteRows[index] }))
      .filter(({ vote }) => vote.bill === null);
    expect(billless.length).toBeGreaterThan(0);
    for (const { vote, row } of billless) {
      expect(row?.label.length).toBeLessThanOrEqual(VOTE_DESCRIPTION_MAX_CHARACTERS);
      expect(row?.question).toBe(vote.question);
      expect(row?.detailLine).toMatch(/^.+\. Result: (Passed|Failed|.+)$/);
    }
    // Recorded bill-less descriptions are short enough to show whole.
    expect(billless.map(({ row }) => row?.label)).toEqual(
      billless.map(({ vote }) => vote.description),
    );
  });

  it('cuts a long bill-less description (an en bloc nomination list, D15) at a word', () => {
    const view = loadLegislatorFixture('todd-young');
    const nomination = view.recentVotes.find((vote) => vote.bill === null);
    if (nomination === undefined) {
      throw new Error('fixture todd-young has no bill-less vote');
    }
    const longDescription = `${nomination.description ?? ''} `.repeat(40);
    const [row] = toLegislatorPageModel(
      { ...view, recentVotes: [{ ...nomination, description: longDescription }] },
      AS_OF,
      GATED,
    ).voteRows;
    expect(row?.label.length).toBeLessThanOrEqual(VOTE_DESCRIPTION_MAX_CHARACTERS);
    expect(row?.label.endsWith('…')).toBe(true);
    expect(longDescription.startsWith(row?.label.slice(0, -1) ?? '')).toBe(true);
  });

  it('an Indiana representative: four role sections in page order, undated items say Introduced', () => {
    const model = toLegislatorPageModel(loadLegislatorFixture('mark-genda'), AS_OF, GATED);
    expect(model.sponsorshipSections.map((section) => section.heading)).toEqual([
      'Authored',
      'Coauthored',
      'Sponsored',
      'Cosponsored',
    ]);
    expect(model.sponsorshipSections[0]?.countSentence).toBe('Listed as an author on 4 bills:');
    expect(model.sponsorshipSections[2]?.countSentence).toBe('Listed as a sponsor on 1 bill:');
    for (const section of model.sponsorshipSections) {
      for (const item of section.items) {
        expect(item.dateLine?.label ?? 'Introduced').toMatch(/^Introduced/);
      }
    }
    expect(model.statusSentence.text).toBe(
      'Mark Genda is the Indiana State Representative for House District 41.',
    );
    expect(model.sourcesSentence).toBe(
      'Bills and votes come from Open States, which collects them from the Indiana General Assembly.',
    );
  });

  it('a new Indiana senator with no bills and no votes: empty sections and the empty-votes sentence', () => {
    const model = toLegislatorPageModel(loadLegislatorFixture('allissa-impink'), AS_OF, GATED);
    expect(model.seat.kind).toBe('serving');
    expect(model.pageTitle).toBe('Allissa Impink, Indiana State Senator for Senate District 46');
    expect(model.sponsorshipSections).toHaveLength(4);
    for (const section of model.sponsorshipSections) {
      expect(section.items).toEqual([]);
      expect(section.countSentence).toBe('None in our records.');
    }
    expect(model.voteRows).toEqual([]);
    expect(model.votesEmptySentence).toBe('We have no recorded votes for Allissa Impink yet.');
  });

  it('no terms on record: the not-in-office sentence, details keep only party and website', () => {
    const model = toLegislatorPageModel(loadLegislatorFixture('andy-zay'), AS_OF, GATED);
    expect(model.seat).toEqual({ kind: 'no-seat-on-record' });
    expect(model.statusSentence.text).toBe(
      'Andy Zay is not in office now. Our records do not show which seat they held.',
    );
    expect(model.pageTitle).toBe('Andy Zay, Indiana legislator');
    expect(model.details).toEqual([{ term: 'Party', definition: 'Republican', isoDate: null }]);
    expect(model.seatDateNote).toBeNull();
    // No seat on record: the intro names the chamber his recorded votes were cast in.
    expect(model.votesIntro).toBe(
      'Roll call votes on the floor of the Indiana Senate. We do not include committee votes.',
    );
    expect(model.voteRows).toHaveLength(6);
    expect(model.voteRows.every((row) => row.chamberName === null)).toBe(true);
    expect(model.sponsorshipSections.every((section) => section.items.length === 0)).toBe(true);
  });

  it('a former member: "was … until", "In this seat until", no seat-date note', () => {
    const model = toLegislatorPageModel(loadLegislatorFixture('greg-walker'), AS_OF, GATED);
    expect(model.seat.kind).toBe('former');
    expect(model.statusSentence).toEqual({
      beforeDate: 'Greg Walker was the Indiana State Senator for Senate District 41 until ',
      date: { label: 'November 3, 2026', isoDate: '2026-11-03' },
      afterDate: '.',
      text: 'Greg Walker was the Indiana State Senator for Senate District 41 until November 3, 2026.',
    });
    expect(model.pageTitle).toBe('Greg Walker, former Indiana State Senator');
    expect(model.details.at(-1)).toEqual({
      term: 'In this seat until',
      definition: 'November 3, 2026',
      isoDate: '2026-11-03',
    });
    expect(model.seatDateNote).toBeNull();
  });

  it('keeps every fixture title within the document-title limit', () => {
    for (const slug of [
      'allissa-impink',
      'andre-carson',
      'andy-zay',
      'greg-walker',
      'mark-genda',
      'todd-young',
    ] as const) {
      const model = toLegislatorPageModel(loadLegislatorFixture(slug), AS_OF, GATED);
      expect(formatDocumentTitle(model.pageTitle).length).toBeLessThanOrEqual(
        MAX_DOCUMENT_TITLE_CHARACTERS,
      );
    }
  });
});

describe('toLegislatorPageModel: "In this seat since" across contiguous terms (M2-23)', () => {
  const carson = loadLegislatorFixture('andre-carson');
  const servingTermOf = (view: LegislatorPageView): LegislatorTermView => {
    const [first] = view.terms;
    if (first === undefined) {
      throw new Error(`fixture ${view.slug} has no terms`);
    }
    return first;
  };
  const term119 = { ...servingTermOf(carson), startOn: '2025-01-03', endOn: '2027-01-02' };
  const term120 = { ...servingTermOf(carson), startOn: '2027-01-03', endOn: null };
  const reelected: LegislatorPageView = { ...carson, terms: [term120, term119] };

  it('a re-elected member shows the 119th start after the 120th opens', () => {
    const model = toLegislatorPageModel(reelected, '2027-01-04', GATED);
    expect(model.seat).toEqual({ kind: 'serving', term: term120, heldSince: '2025-01-03' });
    expect(model.details).toContainEqual({
      term: 'In this seat since',
      definition: 'January 3, 2025',
      isoDate: '2025-01-03',
    });
    expect(model.seatDateNote).toBe(SEAT_DATE_NOTE);
  });

  it('the same member before the 120th opens shows the same date', () => {
    const model = toLegislatorPageModel(reelected, AS_OF, GATED);
    expect(model.details).toContainEqual({
      term: 'In this seat since',
      definition: 'January 3, 2025',
      isoDate: '2025-01-03',
    });
  });

  it('a gap is not bridged: the returning term start is shown', () => {
    const earlier = { ...term119, startOn: '2019-01-03', endOn: '2021-01-02' };
    const returning = { ...term119, startOn: '2023-01-03', endOn: null };
    const model = toLegislatorPageModel({ ...carson, terms: [returning, earlier] }, AS_OF, GATED);
    expect(model.details).toContainEqual({
      term: 'In this seat since',
      definition: 'January 3, 2023',
      isoDate: '2023-01-03',
    });
  });
});

describe('toLegislatorPageModel on mutations of recorded fixtures', () => {
  const carson = loadLegislatorFixture('andre-carson');

  it('an incoming member: "becomes … on", "Takes this seat on", incoming title', () => {
    const model = toLegislatorPageModel(
      { ...carson, terms: [term('2027-01-03', null)] },
      AS_OF,
      GATED,
    );
    expect(model.seat.kind).toBe('incoming');
    expect(model.statusSentence.text).toBe(
      "André Carson becomes the U.S. Representative for Indiana's 7th congressional district on January 3, 2027.",
    );
    expect(model.pageTitle).toBe('André Carson, incoming U.S. Representative');
    expect(model.details.at(-1)).toEqual({
      term: 'Takes this seat on',
      definition: 'January 3, 2027',
      isoDate: '2027-01-03',
    });
    expect(model.seatDateNote).toBeNull();
  });

  it('a name too long for any title candidate is cut to fit', () => {
    const model = toLegislatorPageModel(
      {
        ...carson,
        displayName: 'Bartholomew Maximilian Montgomery-Fitzgerald Worthington the Third',
      },
      AS_OF,
      GATED,
    );
    expect(formatDocumentTitle(model.pageTitle).length).toBeLessThanOrEqual(
      MAX_DOCUMENT_TITLE_CHARACTERS,
    );
    expect(model.pageTitle.endsWith('…')).toBe(true);
  });

  it('party falls back from the term to the legislator to "Not in our records"', () => {
    const [carsonTerm] = carson.terms;
    if (carsonTerm === undefined) {
      throw new Error('fixture andre-carson has no term');
    }
    const party = (view: LegislatorPageView): string | undefined =>
      toLegislatorPageModel(view, AS_OF, GATED).details.find((row) => row.term === 'Party')
        ?.definition;
    expect(party({ ...carson, terms: [{ ...carsonTerm, party: 'Independent' }] })).toBe(
      'Independent',
    );
    expect(party({ ...carson, terms: [{ ...carsonTerm, party: null }] })).toBe('Democratic');
    expect(party({ ...carson, party: null, terms: [{ ...carsonTerm, party: null }] })).toBe(
      'Not in our records',
    );
  });

  it('strips www. from the host label and omits a missing website', () => {
    expect(
      toLegislatorPageModel(
        { ...carson, websiteUrl: 'https://www.young.senate.gov/' },
        AS_OF,
        GATED,
      ).officialWebsite?.hostLabel,
    ).toBe('young.senate.gov');
    expect(
      toLegislatorPageModel({ ...carson, websiteUrl: null }, AS_OF, GATED).officialWebsite,
    ).toBeNull();
  });

  it.each(['javascript:alert(1)', 'ftp://carson.house.gov', 'carson.house.gov'])(
    'refuses the website %s with WEB_STORED_DATA_INVALID at legislators/website_url',
    (websiteUrl) => {
      const build = () => toLegislatorPageModel({ ...carson, websiteUrl }, AS_OF, GATED);
      expect(build).toThrow(WebStoredDataInvalidError);
      try {
        build();
      } catch (error) {
        expect(error).toMatchObject({
          code: WEB_ERROR_CODES.WEB_STORED_DATA_INVALID,
          location: { table: 'legislators', naturalKey: 'andre-carson', column: 'website_url' },
        });
      }
    },
  );

  it('refuses a role the level does not use with WEB_STORED_DATA_INVALID at sponsorships/role', () => {
    const [first] = carson.sponsorships;
    if (first === undefined) {
      throw new Error('fixture andre-carson has no sponsorships');
    }
    const build = () =>
      toLegislatorPageModel(
        { ...carson, sponsorships: [{ ...first, role: 'author' }] },
        AS_OF,
        GATED,
      );
    expect(build).toThrow(WebStoredDataInvalidError);
    try {
      build();
    } catch (error) {
      expect(error).toMatchObject({
        code: WEB_ERROR_CODES.WEB_STORED_DATA_INVALID,
        location: {
          table: 'sponsorships',
          naturalKey: `andre-carson ${first.recent[0]?.billSlug}`,
          column: 'role',
        },
      });
    }
  });

  it('throws an impossible-state error when a list exceeds the read limits', () => {
    const [first] = carson.sponsorships;
    if (first === undefined) {
      throw new Error('fixture andre-carson has no sponsorships');
    }
    expect(() =>
      toLegislatorPageModel(
        { ...carson, sponsorships: [{ ...first, recent: [...first.recent, ...first.recent] }] },
        AS_OF,
        GATED,
      ),
    ).toThrow(/^impossible: /);
    expect(() =>
      toLegislatorPageModel(
        { ...carson, recentVotes: [...carson.recentVotes, firstVote(carson)] },
        AS_OF,
        GATED,
      ),
    ).toThrow(/^impossible: /);
  });

  it('throws RangeError on an as-of date that is not a calendar date', () => {
    expect(() => toLegislatorPageModel(carson, '2026-02-30', GATED)).toThrow(RangeError);
  });

  it('labels a Speaker election position with its recorded name and result', () => {
    const vote: RecentVoteView = {
      ...firstVote(carson),
      bill: null,
      description: null,
      question: 'Election of the Speaker',
      option: 'other',
      rawOption: 'Jeffries',
      passed: null,
      result: 'Johnson (LA)',
    };
    const [row] = toLegislatorPageModel({ ...carson, recentVotes: [vote] }, AS_OF, GATED).voteRows;
    expect(row).toMatchObject({
      label: 'Election of the Speaker',
      question: null,
      resultLabel: 'Johnson (LA)',
      detailLine: 'Result: Johnson (LA)',
      positionLabel: 'Other: Jeffries',
    });
  });

  it('labels a vote on a bill with its identifier and title, and the question under it', () => {
    const vote = firstVote(carson);
    const [row] = toLegislatorPageModel(carson, AS_OF, GATED).voteRows;
    expect(vote.bill).not.toBeNull();
    expect(row?.label).toBe(`${vote.bill?.identifier}: ${vote.bill?.title}`);
    expect(row?.question).toBe(vote.question);
    expect(row?.votedOnLabel).toMatch(/^[A-Z][a-z]+ \d{1,2}, \d{4}$/);
  });
});

describe('link targets', () => {
  const carson = loadLegislatorFixture('andre-carson');

  it('renders plain text when the targets return null', () => {
    const model = toLegislatorPageModel(carson, AS_OF, GATED);
    expect(model.voteRows.every((row) => row.href === null)).toBe(true);
    expect(
      model.sponsorshipSections.every((section) =>
        section.items.every((item) => item.href === null),
      ),
    ).toBe(true);
  });

  it("links sponsorships by the sponsorship's billRouteKey and votes by the vote's route key", () => {
    const model = toLegislatorPageModel(carson, AS_OF, LINKED);
    const firstBill = carson.sponsorships[0]?.recent[0];
    expect(model.sponsorshipSections[0]?.items[0]?.href).toBe(
      firstBill === undefined ? undefined : billPath(firstBill.billRouteKey),
    );
    expect(model.voteRows[0]?.href).toBe(votePath(firstVote(carson).voteRouteKey));
    expect(model.voteRows[0]?.href).toMatch(/^\/votes\/us\/119\/[12]\/house\/\d+$/);
  });

  it('DEFAULT_LINK_TARGETS follow isPageTypeBuilt for bills and votes', () => {
    const model = toLegislatorPageModel(carson, AS_OF, DEFAULT_LINK_TARGETS);
    const billLinked = model.sponsorshipSections[0]?.items[0]?.href !== null;
    const voteLinked = model.voteRows[0]?.href !== null;
    expect(billLinked).toBe(isPageTypeBuilt('bill'));
    expect(voteLinked).toBe(isPageTypeBuilt('vote'));
  });

  it('defaults to DEFAULT_LINK_TARGETS', () => {
    expect(toLegislatorPageModel(carson, AS_OF)).toEqual(
      toLegislatorPageModel(carson, AS_OF, DEFAULT_LINK_TARGETS),
    );
  });
});

describe('members who changed chambers (M2-06 review)', () => {
  it('michelle-davis: Senate seat, House votes; the intro and every row name the House', () => {
    const model = toLegislatorPageModel(loadLegislatorFixture('michelle-davis'), AS_OF, GATED);
    expect(model.seat).toMatchObject({ kind: 'serving', term: { chamber: 'senate' } });
    // The House term ends the day before the Senate term starts: a seat change, not a chain (M2-23).
    expect(model.details).toContainEqual({
      term: 'In this seat since',
      definition: 'November 4, 2026',
      isoDate: '2026-11-04',
    });
    expect(model.statusSentence.text).toBe(
      'Michelle Davis is the Indiana State Senator for Senate District 41.',
    );
    expect(model.votesIntro).toBe(
      'Roll call votes on the floor of the Indiana House. We do not include committee votes.',
    );
    expect(model.voteRows).toHaveLength(20);
    for (const row of model.voteRows) {
      expect(row.chamberName).toBe('Indiana House');
      expect(row.detailLine).toMatch(/^Vote in the Indiana House\. .+ Result: /);
    }
  });

  it('votes in both chambers: the intro names both, House first; only the other chamber is marked', () => {
    const view = loadLegislatorFixture('michelle-davis');
    const [houseVote, ...rest] = view.recentVotes;
    if (houseVote === undefined) {
      throw new Error('fixture michelle-davis has no votes');
    }
    const senateVote: RecentVoteView = {
      ...houseVote,
      chamber: 'senate',
      voteRouteKey: { ...houseVote.voteRouteKey, chamber: 'senate' },
    };
    const model = toLegislatorPageModel(
      { ...view, recentVotes: [senateVote, ...rest] },
      AS_OF,
      GATED,
    );
    expect(model.votesIntro).toBe(
      'Roll call votes on the floor of the Indiana House and the Indiana Senate. We do not include committee votes.',
    );
    expect(model.voteRows[0]?.chamberName).toBeNull();
    expect(model.voteRows[0]?.detailLine).not.toContain('Vote in the');
    expect(model.voteRows[1]?.chamberName).toBe('Indiana House');
  });

  it('no seat on record and votes in both chambers: every row names its chamber', () => {
    const view = loadLegislatorFixture('andy-zay');
    const [first, ...rest] = view.recentVotes;
    if (first === undefined) {
      throw new Error('fixture andy-zay has no votes');
    }
    const houseVote: RecentVoteView = {
      ...first,
      chamber: 'house',
      voteRouteKey: { ...first.voteRouteKey, chamber: 'house' },
    };
    const model = toLegislatorPageModel(
      { ...view, recentVotes: [houseVote, ...rest] },
      AS_OF,
      GATED,
    );
    expect(model.voteRows.map((row) => row.chamberName)).toEqual([
      'Indiana House',
      ...rest.map(() => 'Indiana Senate'),
    ]);
  });

  it('a seat with no votes yet names the seat chamber; former and no-seat members drop "yet"', () => {
    const impink = toLegislatorPageModel(loadLegislatorFixture('allissa-impink'), AS_OF, GATED);
    expect(impink.votesIntro).toBe(
      'Roll call votes on the floor of the Indiana Senate. We do not include committee votes.',
    );
    expect(impink.votesEmptySentence).toBe('We have no recorded votes for Allissa Impink yet.');
    const walker = loadLegislatorFixture('greg-walker');
    expect(
      toLegislatorPageModel({ ...walker, recentVotes: [] }, AS_OF, GATED).votesEmptySentence,
    ).toBe('We have no recorded votes for Greg Walker.');
    const zay = loadLegislatorFixture('andy-zay');
    expect(
      toLegislatorPageModel({ ...zay, recentVotes: [] }, AS_OF, GATED).votesEmptySentence,
    ).toBe('We have no recorded votes for Andy Zay.');
  });
});
