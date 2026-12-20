/**
 * Independent acceptance and adversarial tests for the vote page model (M2-08), written from the
 * design's public interfaces: title escaping, table order and semantics, totals, dates, link gating,
 * neutrality and the static paths. Views are recorded fixtures with inline edits (the M1-05 precedent).
 */
import { describe, expect, it } from 'vitest';
import {
  ALL_PAGE_TYPES_BUILT,
  NO_PAGE_TYPES_BUILT,
} from '../../testing/published-links-for-tests.js';
import { loadVoteFixture } from '../../testing/vote-fixtures.js';
import { WebRouteKeyInvalidError } from '../errors.js';
import { PAGE_TYPES } from '../page-types.js';
import { publishedLinkBuilders } from '../published-link-builders.js';
import type { VotePageView, VotePositionView } from '../read-models/vote-page-view.js';
import { billPath, legislatorPath, votePath } from '../site-routes.js';
import { withErrorCodeInMessage } from '../static-paths-errors.js';
import { buildDocumentTitle, buildVoteHeading } from './vote-heading.js';
import { MAJORITY_REQUIREMENT_LABELS, VOTE_OPTION_LABELS } from './vote-labels.js';
import { toVotePageModel } from './vote-page-model.js';
import { buildVotePositions, orderPositions, POSITIONS_COPY } from './vote-positions.js';
import { toVoteStaticPaths } from './vote-static-paths.js';
import { buildVoteResult, RESULT_COPY } from './vote-totals.js';

const FEDERAL_WITH_BILL = loadVoteFixture('us-house-119-2-100');
const INDIANA_WITH_BILL = loadVoteFixture('in-2026-house-134');
const INDIANA_NO_BILL = loadVoteFixture('in-2026-house-8');
const ENBLOC = loadVoteFixture('us-senate-119-1-00546');
const NOMINATION = loadVoteFixture('us-senate-119-2-00241');
const TIE_BREAK = loadVoteFixture('us-senate-119-2-00009');
const SPEAKER = loadVoteFixture('us-house-119-1-2');
const INDIANA_100_ROWS = loadVoteFixture('in-2026-house-403');

/** html-validate's long-title limit, over the HTML source of '<title>'. */
const TITLE_SOURCE_LIMIT = 70;
const SITE_SUFFIX = ' | just us';

/** An independent escape (not the implementation's): what Astro writes for text. */
function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll("'", '&#39;')
    .replaceAll('"', '&quot;');
}

function escapedTitleLength(view: VotePageView): number {
  const title = toVotePageModel(view, NO_PAGE_TYPES_BUILT).documentTitle;
  return escapeHtml(`${title}${SITE_SUFFIX}`).length;
}

function withQuestion(view: VotePageView, question: string): VotePageView {
  return { ...view, question };
}

function position(overrides: Partial<VotePositionView> & { voterKey: string }): VotePositionView {
  return {
    voterName: overrides.voterKey,
    option: 'yes',
    rawOption: 'Yea',
    positionParty: 'Republican',
    legislator: null,
    seatAtVote: null,
    seatedInOtherChamberAtVote: false,
    ...overrides,
  };
}

function legislatorPosition(
  familyName: string,
  givenName: string,
  option: VotePositionView['option'] = 'yes',
  extra: Partial<VotePositionView> = {},
): VotePositionView {
  const displayName = `${givenName} ${familyName}`;
  return position({
    voterKey: `key-${displayName}`,
    voterName: familyName,
    option,
    legislator: {
      slug: displayName.toLowerCase().replaceAll(/[^a-z]+/g, '-'),
      displayName,
      givenName,
      familyName,
      party: 'Republican',
    },
    seatAtVote: { districtNumber: 12, termParty: 'Republican' },
    ...extra,
  });
}

describe('(1) <title> length, counted as escaped HTML', () => {
  const stems = [
    "HB 1001 - O'Brien & Sons - Third Reading and the Amended Question of Everything",
    'On Passage of the Bill & Amendments "as amended" <twice> in the House of Reps',
    'On Motion to Table the Motion to Reconsider the Vote by Which the Bill Passed',
    'A',
    'Concurrence',
    'On the Nomination en bloc: Confirmation of Executive Calendar Nominations Nos. 1 through 107',
  ];
  const baseViews = [FEDERAL_WITH_BILL, INDIANA_WITH_BILL, INDIANA_NO_BILL, ENBLOC, NOMINATION];

  it('never exceeds 70 escaped characters for questions of every length 1 to 220, on every base view', () => {
    const offenders: string[] = [];
    for (const base of baseViews) {
      for (const stem of stems) {
        for (let length = 1; length <= 220; length += 1) {
          const question = stem.repeat(Math.ceil(length / stem.length)).slice(0, length);
          const size = escapedTitleLength(withQuestion(base, question));
          if (size > TITLE_SOURCE_LIMIT) {
            offenders.push(`${base.routeKey.sourceId} len ${length}: ${size}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('holds the 69, 70 and 71 character boundaries for apostrophes and ampersands in the question', () => {
    for (const filler of ["'", '&', '"', 'x']) {
      for (let length = 40; length <= 80; length += 1) {
        const question = `On ${filler.repeat(length)} word`;
        for (const base of baseViews) {
          expect(escapedTitleLength(withQuestion(base, question))).toBeLessThanOrEqual(
            TITLE_SOURCE_LIMIT,
          );
        }
      }
    }
  });

  it('does not touch a title that fits, and shortens one that does not with an ellipsis', () => {
    const short = toVotePageModel(
      withQuestion(FEDERAL_WITH_BILL, 'On Passage'),
      NO_PAGE_TYPES_BUILT,
    );
    expect(short.documentTitle).not.toContain('…');
    const long = toVotePageModel(
      withQuestion(
        FEDERAL_WITH_BILL,
        'On Motion to Recommit with a very long trailing explanation of purposes',
      ),
      NO_PAGE_TYPES_BUILT,
    );
    expect(long.documentTitle).toContain('…');
  });

  it('never ends the question mid-word when it is shortened (words shorter than the budget)', () => {
    const question =
      'On Agreeing to the Conference Report with Supplementary Provisions Regarding Appropriations';
    for (const base of [FEDERAL_WITH_BILL, INDIANA_NO_BILL, NOMINATION]) {
      const view = withQuestion(base, question);
      const title = toVotePageModel(view, NO_PAGE_TYPES_BUILT).documentTitle;
      const beforeEllipsis = title.split('…')[0] ?? '';
      expect(title).toContain('…');
      const lastWord =
        beforeEllipsis
          .split(/[\s:]+/)
          .filter(Boolean)
          .at(-1) ?? '';
      const heading = buildVoteHeading(view);
      const identifierWords = new Set(`${heading} ${view.bill?.identifier ?? ''}`.split(/[\s:,]+/));
      expect(identifierWords.has(lastWord), `"${lastWord}" in ${title}`).toBe(true);
    }
  });

  it('shortens a very long en bloc nomination question and the bare no-bill case', () => {
    const question = `Nomination Confirmed: ${'Executive Calendar nominations considered en bloc '.repeat(12)}`;
    for (const base of [ENBLOC, NOMINATION, INDIANA_NO_BILL]) {
      const title = toVotePageModel(
        withQuestion(base, question),
        NO_PAGE_TYPES_BUILT,
      ).documentTitle;
      expect(escapeHtml(`${title}${SITE_SUFFIX}`).length).toBeLessThanOrEqual(TITLE_SOURCE_LIMIT);
      expect(title).toMatch(/roll call \d+, \d{4}$/);
    }
  });

  it('counts Indiana em dashes and quotes in questions correctly', () => {
    const question =
      'HB 1250 \u2014 "Rep. O\'Brien" \u2014 Amendment 3 \u2014 Third Reading & Passage';
    const title = toVotePageModel(
      withQuestion(INDIANA_WITH_BILL, question),
      NO_PAGE_TYPES_BUILT,
    ).documentTitle;
    expect(escapeHtml(`${title}${SITE_SUFFIX}`).length).toBeLessThanOrEqual(TITLE_SOURCE_LIMIT);
  });

  it('every recorded fixture fits', () => {
    for (const view of [
      FEDERAL_WITH_BILL,
      INDIANA_WITH_BILL,
      INDIANA_NO_BILL,
      ENBLOC,
      NOMINATION,
      TIE_BREAK,
      SPEAKER,
      INDIANA_100_ROWS,
    ]) {
      expect(escapedTitleLength(view), view.routeKey.sourceId).toBeLessThanOrEqual(
        TITLE_SOURCE_LIMIT,
      );
    }
  });

  it('buildDocumentTitle is pure: same input, same output', () => {
    const heading = buildVoteHeading(FEDERAL_WITH_BILL);
    expect(buildDocumentTitle(FEDERAL_WITH_BILL, heading)).toBe(
      buildDocumentTitle(FEDERAL_WITH_BILL, heading),
    );
  });
});

describe('(2) positions table semantics', () => {
  const links = ALL_PAGE_TYPES_BUILT;

  it('groups Yes, No, Present, Excused, Did not vote, other (by raw text) in that order', () => {
    const rows = [
      legislatorPosition('Zed', 'A', 'not_voting'),
      legislatorPosition('Yarn', 'B', 'excused'),
      legislatorPosition('Xu', 'C', 'present'),
      legislatorPosition('Wu', 'D', 'no'),
      legislatorPosition('Vu', 'E', 'yes'),
      position({ voterKey: 'o1', voterName: 'Zeta', option: 'other', rawOption: 'Smith (TX)' }),
      position({ voterKey: 'o2', voterName: 'Alpha', option: 'other', rawOption: 'Jones (NY)' }),
    ];
    const view = { ...INDIANA_NO_BILL, positions: rows };
    const ordered = orderPositions(view.positions).map((row) => row.option);
    expect(ordered).toEqual(['yes', 'no', 'present', 'excused', 'not_voting', 'other', 'other']);
    const others = orderPositions(view.positions)
      .filter((row) => row.option === 'other')
      .map((row) => row.rawOption);
    expect(others).toEqual(['Jones (NY)', 'Smith (TX)']);
  });

  it('sorts names with particles, punctuation and suffixes by family name, then given name', () => {
    const rows = [
      legislatorPosition('Vance', 'Al'),
      legislatorPosition('Van Natter', 'Zoe'),
      legislatorPosition('Van Natter', 'Abe'),
      legislatorPosition('Stark', 'Sam'),
      legislatorPosition('St. John', 'Pat'),
      legislatorPosition('Smith', 'Jon', 'yes', {
        legislator: {
          slug: 'jon-smith-jr',
          displayName: 'Jon Smith Jr.',
          givenName: 'Jon',
          familyName: 'Smith',
          party: 'Republican',
        },
      }),
      legislatorPosition('Smith', 'Ann'),
      legislatorPosition('Andr\u00e9', 'X'),
      legislatorPosition('Andre', 'W'),
    ];
    const ordered = orderPositions(rows).map(
      (row) => `${row.legislator?.familyName}, ${row.legislator?.givenName}`,
    );
    // Accents compare equal to base letters; given name breaks the tie.
    expect(ordered.slice(0, 2)).toEqual(['Andre, W', 'Andr\u00e9, X']);
    const smiths = ordered.filter((name) => name.startsWith('Smith'));
    expect(smiths).toEqual(['Smith, Ann', 'Smith, Jon']);
    // 'St. John' and 'Stark' and 'Van Natter' before 'Vance'.
    expect(ordered.indexOf('St. John, Pat')).toBeLessThan(ordered.indexOf('Stark, Sam'));
    expect(ordered.indexOf('Van Natter, Abe')).toBeLessThan(ordered.indexOf('Van Natter, Zoe'));
    expect(ordered.indexOf('Van Natter, Zoe')).toBeLessThan(ordered.indexOf('Vance, Al'));
  });

  it('is deterministic whatever the input order (identical names fall to voter key)', () => {
    const rows = [
      legislatorPosition('Same', 'Name', 'yes', { voterKey: 'k2' }),
      legislatorPosition('Same', 'Name', 'yes', { voterKey: 'k1' }),
      legislatorPosition('Same', 'Name', 'yes', { voterKey: 'k3' }),
    ];
    const forward = orderPositions(rows).map((row) => row.voterKey);
    const reverse = orderPositions([...rows].reverse()).map((row) => row.voterKey);
    expect(forward).toEqual(reverse);
    expect(forward).toEqual(['k1', 'k2', 'k3']);
  });

  it('does not mutate its input', () => {
    const rows = INDIANA_100_ROWS.positions;
    const copy = JSON.stringify(rows);
    orderPositions(rows);
    expect(JSON.stringify(rows)).toBe(copy);
  });

  it('caption names the table and lists the non-zero groups in row order', () => {
    const positions = buildVotePositions(INDIANA_100_ROWS, links);
    const counts = new Map<string, number>();
    for (const row of INDIANA_100_ROWS.positions) {
      counts.set(row.option, (counts.get(row.option) ?? 0) + 1);
    }
    const expected = (['yes', 'no', 'present', 'excused', 'not_voting'] as const)
      .filter((option) => (counts.get(option) ?? 0) > 0)
      .map((option) => `${counts.get(option)} ${VOTE_OPTION_LABELS[option].toLowerCase()}`)
      .join(', ');
    expect(positions.caption).toBe(`100 members of the Indiana House: ${expected}`);
    // The tally order in the caption is the order of the groups among the rows.
    const rowGroups = [...new Set(positions.rows.map((row) => row.voteText))];
    const captionGroups = expected.split(', ').map((part) => part.replace(/^\d+ /, ''));
    expect(rowGroups.map((text) => text.toLowerCase())).toEqual(captionGroups);
  });

  it('caption for a Speaker election names the candidates in row order', () => {
    const positions = buildVotePositions(SPEAKER, links);
    expect(positions.caption).toMatch(/^Indiana's \d+ U\.S\. House members: /);
    expect(positions.caption).toMatch(/\d+ voted for /);
  });

  it('federal caption uses singular for one row', () => {
    const one = { ...FEDERAL_WITH_BILL, positions: FEDERAL_WITH_BILL.positions.slice(0, 1) };
    expect(buildVotePositions(one, links).caption).toMatch(/^Indiana's 1 U\.S\. House member: /);
  });

  it('has a District column for the House and Indiana tables, none for the U.S. Senate', () => {
    expect(buildVotePositions(FEDERAL_WITH_BILL, links).columns).toEqual([
      'Name',
      'Vote',
      'Party',
      'District',
    ]);
    expect(buildVotePositions(INDIANA_100_ROWS, links).columns).toContain('District');
    expect(buildVotePositions(NOMINATION, links).columns).toEqual(['Name', 'Vote', 'Party']);
    for (const row of buildVotePositions(NOMINATION, links).rows) {
      expect(row.districtText).toBeNull();
    }
  });

  it('leaves no empty cell on any recorded fixture', () => {
    for (const view of [
      FEDERAL_WITH_BILL,
      INDIANA_WITH_BILL,
      INDIANA_100_ROWS,
      ENBLOC,
      NOMINATION,
      TIE_BREAK,
      SPEAKER,
    ]) {
      for (const row of buildVotePositions(view, links).rows) {
        const cells = [
          row.name.kind === 'printed' ? row.name.text : row.name.link.text,
          row.voteText,
          row.partyText,
          ...(row.districtText === null ? [] : [row.districtText]),
        ];
        for (const cell of cells) {
          expect(cell.trim(), `${view.routeKey.sourceId} ${row.key}`).not.toBe('');
        }
      }
    }
  });

  it('prints an unresolved voter by name, unlinked, with the printed-name note', () => {
    const view = {
      ...INDIANA_NO_BILL,
      positions: [
        legislatorPosition('Known', 'Kay'),
        position({ voterKey: 'u', voterName: 'Mystery', option: 'no', positionParty: null }),
      ],
    };
    const table = buildVotePositions(view, links);
    const mystery = table.rows.find((row) => row.key === 'u');
    expect(mystery?.name).toEqual({ kind: 'printed', text: 'Mystery' });
    expect(mystery?.partyText).toBe(POSITIONS_COPY.notOnRecord);
    expect(mystery?.districtText).toBe(POSITIONS_COPY.notOnRecord);
    expect(table.printedNameNote).toBe(POSITIONS_COPY.printedNameNote);
  });

  it('shows no printed-name note when every voter resolved', () => {
    const view = { ...INDIANA_NO_BILL, positions: [legislatorPosition('Known', 'Kay')] };
    expect(buildVotePositions(view, links).printedNameNote).toBeNull();
  });

  it('does not borrow the legislator party for a printed (wrong-chamber) name', () => {
    const view = {
      ...INDIANA_NO_BILL,
      positions: [
        legislatorPosition('Johnson', 'Blake', 'yes', {
          positionParty: null,
          seatedInOtherChamberAtVote: true,
        }),
      ],
    };
    const row = buildVotePositions(view, links).rows[0];
    expect(row?.name.kind).toBe('printed');
    expect(row?.partyText).toBe(POSITIONS_COPY.notOnRecord);
  });

  it('Indiana excused fallback: excused is its own group and label, with party from the term', () => {
    const view = {
      ...INDIANA_NO_BILL,
      positions: [
        legislatorPosition('Aye', 'A', 'yes', { positionParty: null }),
        legislatorPosition('Out', 'B', 'excused', { positionParty: null }),
      ],
    };
    const rows = buildVotePositions(view, links).rows;
    expect(rows.map((row) => row.voteText)).toEqual(['Yes', 'Excused']);
    expect(rows.map((row) => row.partyText)).toEqual(['Republican', 'Republican']);
  });

  it('every resolved row of the 100-row Indiana vote has a party and a district', () => {
    for (const row of buildVotePositions(INDIANA_100_ROWS, links).rows) {
      if (row.name.kind === 'linked') {
        expect(row.partyText).not.toBe(POSITIONS_COPY.notOnRecord);
        expect(row.districtText).toMatch(/^\d+$/);
      }
    }
  });

  it('the federal scope note appears on federal pages only', () => {
    expect(buildVotePositions(FEDERAL_WITH_BILL, links).scopeNote).toContain(
      "We list only Indiana's members.",
    );
    expect(buildVotePositions(NOMINATION, links).scopeNote).not.toBeNull();
    expect(buildVotePositions(INDIANA_100_ROWS, links).scopeNote).toBeNull();
    expect(buildVotePositions(INDIANA_WITH_BILL, links).scopeNote).toBeNull();
  });

  it('a vote with no positions prints no table, only the empty text', () => {
    const empty = buildVotePositions({ ...FEDERAL_WITH_BILL, positions: [] }, links);
    expect(empty.rows).toEqual([]);
    expect(empty.emptyText).toBe(POSITIONS_COPY.empty);
  });
});

describe('(3) totals', () => {
  it('federal totals are the stored counts, Present shown even at zero', () => {
    const result = buildVoteResult(FEDERAL_WITH_BILL);
    expect(result.totals).toEqual([
      { label: 'Yes', count: 207 },
      { label: 'No', count: 214 },
      { label: 'Present', count: 0 },
      { label: 'Did not vote', count: 11 },
    ]);
    expect(result.totals.reduce((sum, total) => sum + total.count, 0)).toBe(432);
    expect(result.totalsScopeNote).toBe('These totals count the whole U.S. House.');
    expect(result.tieBreakText).toBeNull();
  });

  it('prints the tie-break line only when there is a tie-break', () => {
    expect(buildVoteResult(TIE_BREAK).tieBreakText).toBe(
      `The vote was tied. The Vice President of the United States broke the tie by voting ${TIE_BREAK.tieBreaker?.option}.`,
    );
    for (const view of [FEDERAL_WITH_BILL, ENBLOC, NOMINATION, INDIANA_100_ROWS, SPEAKER]) {
      expect(buildVoteResult(view).tieBreakText).toBeNull();
    }
  });

  it('writes a tie-break by "no" and tolerates a leading "The"', () => {
    const view = {
      ...TIE_BREAK,
      tieBreaker: { byWhom: 'The Vice President', option: 'no' as const },
    };
    expect(buildVoteResult(view).tieBreakText).toBe(
      'The vote was tied. The Vice President broke the tie by voting no.',
    );
  });

  it('the Speaker election has no totals, a no-count line and no totals scope note', () => {
    const result = buildVoteResult(SPEAKER);
    expect(result.totals).toEqual([]);
    expect(result.noCountText).toBe(RESULT_COPY.noCount);
    expect(result.totalsScopeNote).toBeNull();
    const positions = buildVotePositions(SPEAKER, ALL_PAGE_TYPES_BUILT);
    expect(positions.scopeNote).toBe("We list only Indiana's members.");
  });

  it('majority sentence is right for each stored requirement, verbatim for unknown, absent for null', () => {
    const sentence = (majorityRequirement: string | null) =>
      buildVoteResult({ ...FEDERAL_WITH_BILL, majorityRequirement }).majorityRequiredSentence;
    expect(sentence('2/3')).toBe('Majority required: Two-thirds (2/3).');
    expect(sentence('1/2')).toBe('Majority required: Simple majority (1/2).');
    expect(sentence('3/5')).toBe('Majority required: Three-fifths (3/5).');
    expect(sentence('4/5')).toBe('Majority required: 4/5.');
    expect(sentence(null)).toBeNull();
    expect(sentence('   ')).toBeNull();
    expect(MAJORITY_REQUIREMENT_LABELS['2/3']).toBe('Two-thirds (2/3)');
  });

  it('does not treat prototype names as majority labels', () => {
    expect(
      buildVoteResult({ ...FEDERAL_WITH_BILL, majorityRequirement: 'constructor' })
        .majorityRequiredSentence,
    ).toBe('Majority required: constructor.');
  });

  it('Indiana pass/fail is written Passed/Failed; a null passed falls back to the stored text', () => {
    expect(buildVoteResult(INDIANA_WITH_BILL).resultText).toBe('Passed');
    expect(buildVoteResult({ ...INDIANA_WITH_BILL, passed: false }).resultText).toBe('Failed');
    expect(buildVoteResult({ ...INDIANA_WITH_BILL, passed: null }).resultText).toBe('pass');
  });

  it('Indiana split of excused and did-not-vote sums to the stored not-voting count when positions agree', () => {
    const result = buildVoteResult(INDIANA_100_ROWS);
    const sum = result.totals.reduce((total, row) => total + row.count, 0);
    expect(sum).toBe(
      INDIANA_100_ROWS.counts.yes +
        INDIANA_100_ROWS.counts.no +
        INDIANA_100_ROWS.counts.present +
        INDIANA_100_ROWS.counts.notVoting,
    );
  });

  it('Indiana falls back to the stored counts, labelled as including excused, when positions disagree', () => {
    const view = { ...INDIANA_100_ROWS, positions: INDIANA_100_ROWS.positions.slice(1) };
    const result = buildVoteResult(view);
    expect(result.totals.map((row) => row.label)).toContain(RESULT_COPY.didNotVoteIncludingExcused);
    expect(
      result.totals.find((row) => row.label === RESULT_COPY.didNotVoteIncludingExcused)?.count,
    ).toBe(INDIANA_100_ROWS.counts.notVoting);
  });
});

describe('(4) dates in Indiana time', () => {
  function dateFactOf(view: VotePageView) {
    return toVotePageModel(view, NO_PAGE_TYPES_BUILT).facts.find((fact) => fact.term === 'Date');
  }
  const at = (votedOn: string, votedAt: string | null) => ({
    ...INDIANA_WITH_BILL,
    votedOn,
    votedAt,
  });

  it('formats the spring-forward boundary in Eastern time (EST before, EDT after)', () => {
    expect(dateFactOf(at('2026-03-08', '2026-03-08T06:59:00.000Z'))?.detail).toBe(
      'March 8, 2026, 1:59 AM Eastern time',
    );
    expect(dateFactOf(at('2026-03-08', '2026-03-08T07:01:00.000Z'))?.detail).toBe(
      'March 8, 2026, 3:01 AM Eastern time',
    );
  });

  it('formats the fall-back hour twice (1:30 AM EDT, then 1:30 AM EST)', () => {
    expect(dateFactOf(at('2026-11-01', '2026-11-01T05:30:00.000Z'))?.detail).toBe(
      'November 1, 2026, 1:30 AM Eastern time',
    );
    expect(dateFactOf(at('2026-11-01', '2026-11-01T06:30:00.000Z'))?.detail).toBe(
      'November 1, 2026, 1:30 AM Eastern time',
    );
  });

  it('keeps the legislative date when the instant is the next UTC day', () => {
    const fact = dateFactOf(at('2026-03-25', '2026-03-26T02:00:00.000Z'));
    expect(fact?.detail).toBe('March 25, 2026, 10:00 PM Eastern time');
    expect(fact?.dateTime).toBe('2026-03-26T02:00:00.000Z');
  });

  it('shows the date alone, and an ISO date in <time>, when votedAt is null', () => {
    const fact = dateFactOf(at('2026-01-28', null));
    expect(fact).toEqual({ term: 'Date', detail: 'January 28, 2026', dateTime: '2026-01-28' });
  });

  it('the description uses the same calendar date, not the host time zone', () => {
    const model = toVotePageModel(at('2026-01-01', null), NO_PAGE_TYPES_BUILT);
    expect(model.description).toContain('January 1, 2026');
  });

  it('throws on a malformed date rather than printing it (programmer error)', () => {
    expect(() => toVotePageModel(at('2026-13-45', null), NO_PAGE_TYPES_BUILT)).toThrow();
    expect(() => toVotePageModel(at('2026-01-28', 'yesterday'), NO_PAGE_TYPES_BUILT)).toThrow();
  });
});

describe('(5) link gating', () => {
  const voteOnly = publishedLinkBuilders({ vote: PAGE_TYPES.home });

  it('with only the vote page type registered, bill and legislator names are plain text', () => {
    const model = toVotePageModel(FEDERAL_WITH_BILL, voteOnly);
    expect(model.subject.kind).toBe('bill');
    if (model.subject.kind === 'bill') {
      expect(model.subject.bill.href).toBeNull();
      expect(model.subject.bill.text).toBe('H.R. 5103');
    }
    for (const row of model.positions.rows) {
      if (row.name.kind === 'linked') {
        expect(row.name.link.href).toBeNull();
      }
    }
  });

  it('with a fake link target set, bill and legislator links are the exact paths', () => {
    const model = toVotePageModel(FEDERAL_WITH_BILL, ALL_PAGE_TYPES_BUILT);
    if (model.subject.kind !== 'bill') {
      throw new Error('expected a bill subject');
    }
    expect(model.subject.bill.href).toBe(billPath(FEDERAL_WITH_BILL.bill?.routeKey as never));
    const linked = model.positions.rows.filter((row) => row.name.kind === 'linked');
    expect(linked.length).toBeGreaterThan(0);
    for (const row of linked) {
      if (row.name.kind === 'linked') {
        const slug = FEDERAL_WITH_BILL.positions.find((candidate) => candidate.voterKey === row.key)
          ?.legislator?.slug as string;
        expect(row.name.link.href).toBe(legislatorPath(slug));
      }
    }
  });

  it('unresolved voters are never linked even when legislator pages are built', () => {
    const view = {
      ...INDIANA_NO_BILL,
      positions: [position({ voterKey: 'u', voterName: 'Mystery' })],
    };
    const [row] = toVotePageModel(view, ALL_PAGE_TYPES_BUILT).positions.rows;
    expect(row?.name).toEqual({ kind: 'printed', text: 'Mystery' });
  });
});

describe('(7) neutrality', () => {
  const JUDGEMENT_WORDS =
    /\b(good|bad|sadly|unfortunately|finally|controversial|partisan|extreme|radical|shameful|historic|landmark|narrowly|crushing|blocked|killed|gutted|slammed)\b/i;

  it('has no judgement words in the labels module or the copy constants', () => {
    const copy = [
      ...Object.values(VOTE_OPTION_LABELS),
      ...Object.values(MAJORITY_REQUIREMENT_LABELS),
      ...Object.values(RESULT_COPY),
      ...Object.values(POSITIONS_COPY),
    ];
    for (const text of copy) {
      expect(text, text).not.toMatch(JUDGEMENT_WORDS);
    }
  });

  it('the sentences the page writes around source text carry no judgement words', () => {
    const neutral = (view: VotePageView): VotePageView => ({
      ...view,
      question: 'On Passage',
      description: null,
      bill: view.bill === null ? null : { ...view.bill, title: 'A bill' },
      documents: view.documents.map((document) => ({ ...document, title: 'Title' })),
    });
    for (const view of [
      FEDERAL_WITH_BILL,
      TIE_BREAK,
      SPEAKER,
      INDIANA_100_ROWS,
      NOMINATION,
      ENBLOC,
    ]) {
      const model = toVotePageModel(neutral(view), ALL_PAGE_TYPES_BUILT);
      const text = JSON.stringify({
        ...model,
        positions: { ...model.positions, rows: model.positions.rows.map((row) => row.voteText) },
      });
      expect(text.match(JUDGEMENT_WORDS), view.routeKey.sourceId).toBeNull();
    }
  });
});

describe('(8) static paths and error codes', () => {
  it('returns one path per vote at its votePath', () => {
    const paths = toVoteStaticPaths(
      [FEDERAL_WITH_BILL, INDIANA_WITH_BILL, ENBLOC],
      NO_PAGE_TYPES_BUILT,
    );
    expect(paths.map((path) => `/votes/${path.params.vote}`)).toEqual([
      votePath(FEDERAL_WITH_BILL.routeKey),
      votePath(INDIANA_WITH_BILL.routeKey),
      votePath(ENBLOC.routeKey),
    ]);
    expect(paths.map((path) => path.props.model)).toEqual(
      [FEDERAL_WITH_BILL, INDIANA_WITH_BILL, ENBLOC].map((view) =>
        toVotePageModel(view, NO_PAGE_TYPES_BUILT),
      ),
    );
  });

  it('catches a planted collision: two Indiana votes sharing session, chamber and roll call number', () => {
    const twin: VotePageView = {
      ...INDIANA_WITH_BILL,
      routeKey: { ...INDIANA_WITH_BILL.routeKey, sourceId: 'in:2026:house:rc:134:duplicate' },
    };
    expect(() => toVoteStaticPaths([INDIANA_WITH_BILL, twin], NO_PAGE_TYPES_BUILT)).toThrow(
      WebRouteKeyInvalidError,
    );
    expect(() => toVoteStaticPaths([INDIANA_WITH_BILL, twin], NO_PAGE_TYPES_BUILT)).toThrow(
      /both resolve to \/votes\/in\/2026\/house\/134/,
    );
  });

  it('catches a planted collision between two hash-keyed Indiana votes with the same hash', () => {
    const hashKeyed: VotePageView = {
      ...INDIANA_WITH_BILL,
      routeKey: {
        ...INDIANA_WITH_BILL.routeKey,
        rollCallNumber: null,
        sourceId: 'in:2026:house:h:0123456789abcdef',
      },
    };
    expect(() => toVoteStaticPaths([hashKeyed, { ...hashKeyed }], NO_PAGE_TYPES_BUILT)).toThrow(
      /both resolve to \/votes\/in\/2026\/house\/h-0123456789abcdef/,
    );
  });

  it('hash-keyed and numbered Indiana votes do not collide', () => {
    const hashKeyed: VotePageView = {
      ...INDIANA_WITH_BILL,
      routeKey: {
        ...INDIANA_WITH_BILL.routeKey,
        rollCallNumber: null,
        sourceId: 'in:2026:house:h:0123456789abcdef',
      },
    };
    const paths = toVoteStaticPaths([INDIANA_WITH_BILL, hashKeyed], NO_PAGE_TYPES_BUILT);
    expect(new Set(paths.map((path) => path.params.vote)).size).toBe(2);
    expect(paths[1]?.params.vote).toBe('in/2026/house/h-0123456789abcdef');
  });

  it('a hash-keyed vote with a mismatched chamber in its source id is refused', () => {
    const wrong: VotePageView = {
      ...INDIANA_WITH_BILL,
      routeKey: {
        ...INDIANA_WITH_BILL.routeKey,
        rollCallNumber: null,
        sourceId: 'in:2026:senate:h:0123456789abcdef',
      },
    };
    expect(() => toVoteStaticPaths([wrong], NO_PAGE_TYPES_BUILT)).toThrow(WebRouteKeyInvalidError);
  });

  it('refuses an impossible key (federal session 3) and emits nothing', () => {
    const impossible: VotePageView = {
      ...FEDERAL_WITH_BILL,
      routeKey: { ...FEDERAL_WITH_BILL.routeKey, congressSession: 3 },
    };
    expect(() => toVoteStaticPaths([INDIANA_WITH_BILL, impossible], NO_PAGE_TYPES_BUILT)).toThrow(
      WebRouteKeyInvalidError,
    );
  });

  it('returns an empty list for no votes', () => {
    expect(toVoteStaticPaths([], NO_PAGE_TYPES_BUILT)).toEqual([]);
  });

  it('withErrorCodeInMessage keeps the code visible for a collision and keeps the cause', async () => {
    const twin: VotePageView = {
      ...INDIANA_WITH_BILL,
      routeKey: { ...INDIANA_WITH_BILL.routeKey, sourceId: 'dup' },
    };
    const thrown = await withErrorCodeInMessage(async () =>
      toVoteStaticPaths([INDIANA_WITH_BILL, twin], NO_PAGE_TYPES_BUILT),
    ).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(/^WEB_ROUTE_KEY_INVALID: /);
    expect((thrown as Error).cause).toBeInstanceOf(WebRouteKeyInvalidError);
  });

  it('withErrorCodeInMessage leaves a plain error alone', async () => {
    const plain = new TypeError('boom');
    await expect(
      withErrorCodeInMessage(async () => {
        throw plain;
      }),
    ).rejects.toBe(plain);
  });
});
