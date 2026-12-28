import { describe, expect, it } from 'vitest';
import {
  ALL_PAGE_TYPES_BUILT,
  NO_PAGE_TYPES_BUILT,
} from '../../testing/published-links-for-tests.js';
import { loadVoteFixture, VOTE_FIXTURE_NAMES } from '../../testing/vote-fixtures.js';
import { fitsDocumentTitle } from '../document-title.js';
import { WebStoredDataInvalidError } from '../errors.js';
import type { VotePageView } from '../read-models/vote-page-view.js';
import {
  buildDocumentTitle,
  buildVoteDescription,
  buildVoteDocumentList,
  buildVoteHeading,
  buildVoteSubject,
  congressSessionYear,
  formatAmendmentLabel,
  SUBJECT_COPY,
  VOTE_META_DESCRIPTION_MAX_CHARACTERS,
} from './vote-heading.js';

describe('buildVoteHeading (§5.3, all seven cases)', () => {
  it.each([
    ['us-house-119-2-100', 'On Motion to Recommit: H.R. 5103'],
    ['us-senate-119-2-00242', 'On the Amendment: S.Amdt. 6776 to S. 4668'],
    ['us-house-119-2-243', 'On Agreeing to the Amendment: H.Amdt. 235 to H.R. 8595'],
    [
      'us-senate-119-2-00241',
      'On the Nomination: Angela Veronica Colmenero, of Texas, to be United States District Judge for the Southern District of Texas',
    ],
    ['us-senate-119-1-00546', 'On the Cloture Motion: 107 nominations voted on together'],
    ['us-house-119-1-2', 'Election of the Speaker'],
    ['in-2026-house-403', 'SB 176 - Smaltz'],
    ['in-2026-senate-12', 'SB 14 - Rogers - 3rd Reading'],
    ['in-2026-house-8', 'HB 1032: Committee Report - Wesco'],
  ] as const)('%s → %s', (name, heading) => {
    expect(buildVoteHeading(loadVoteFixture(name))).toBe(heading);
  });

  it('calls a mixed en bloc set "items", and falls back to the description for an untitled nomination', () => {
    const enBloc = loadVoteFixture('us-senate-119-1-00546');
    const [first, ...rest] = enBloc.documents;
    if (first === undefined) {
      throw new Error('fixture has no documents');
    }
    const mixed: VotePageView = { ...enBloc, documents: [{ ...first, type: 'S.Res.' }, ...rest] };
    expect(buildVoteHeading(mixed)).toBe('On the Cloture Motion: 107 items voted on together');

    const nomination = loadVoteFixture('us-senate-119-2-00241');
    const untitled: VotePageView = {
      ...nomination,
      documents: nomination.documents.map((document) => ({ ...document, title: null })),
    };
    expect(buildVoteHeading(untitled)).toBe(`On the Nomination: ${nomination.description}`);
    expect(buildVoteHeading({ ...untitled, description: '' })).toBe('On the Nomination: PN 999-1');
  });
});

describe('formatAmendmentLabel', () => {
  it('prefixes a bare House number and keeps Senate labels (F13)', () => {
    expect(formatAmendmentLabel('235')).toBe('H.Amdt. 235');
    expect(formatAmendmentLabel('S.Amdt. 6776')).toBe('S.Amdt. 6776');
    expect(formatAmendmentLabel(null)).toBeNull();
    expect(formatAmendmentLabel(' ')).toBeNull();
  });
});

describe('buildDocumentTitle', () => {
  it.each([
    ['us-house-119-2-100', 'H.R. 5103: On Motion to… — U.S. House roll call 100, 2026'],
    ['us-house-119-2-243', 'H.Amdt. 235 to H.R. 8595 — U.S. House roll call 243, 2026'],
    ['us-house-119-1-2', 'Election of the Speaker — U.S. House roll call 2, 2025'],
    ['us-senate-119-2-00241', 'On the Nomination: Angela… — U.S. Senate roll call 241, 2026'],
    ['in-2026-house-403', 'SB 176 - Smaltz — Indiana House roll call 403, 2026'],
    // An Organization Day vote (December 2025) is in the 2026 session: the title names the session.
    ['in-2026-house-8', 'HB 1032: Committee Report… — Indiana House roll call 8, 2026'],
    // "O'Brien" is 11 characters in the HTML source html-validate measures.
    ['in-2026-house-134', "HB 1250 - O'Brien -… — Indiana House roll call 134, 2026"],
  ] as const)('%s → %s', (name, title) => {
    const view = loadVoteFixture(name);
    expect(buildDocumentTitle(view, buildVoteHeading(view))).toBe(title);
  });

  it.each(VOTE_FIXTURE_NAMES)(
    '%s stays within 60 escaped characters, so with " | just us" within html-validate long-title (70)',
    (name) => {
      const view = loadVoteFixture(name);
      expect(fitsDocumentTitle(buildDocumentTitle(view, buildVoteHeading(view)))).toBe(true);
    },
  );

  it('derives the federal year from the Congress and session, not the vote date', () => {
    expect(congressSessionYear('119', 1)).toBe(2025);
    expect(congressSessionYear('119', 2)).toBe(2026);
    expect(congressSessionYear('1', 1)).toBe(1789);
    // A first-session vote cast in early January of the next year still names the session's year.
    const view = loadVoteFixture('us-house-119-1-2');
    const lateFirstSession: VotePageView = { ...view, votedOn: '2026-01-02', votedAt: null };
    expect(buildDocumentTitle(lateFirstSession, buildVoteHeading(lateFirstSession))).toBe(
      'Election of the Speaker — U.S. House roll call 2, 2025',
    );
    expect(() => congressSessionYear('2026ss1', 1)).toThrow(WebStoredDataInvalidError);
  });

  it('is distinct for every fixture', () => {
    const titles = VOTE_FIXTURE_NAMES.map((name) => {
      const view = loadVoteFixture(name);
      return buildDocumentTitle(view, buildVoteHeading(view));
    });
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('names a special session by name, shortening the whole title when the name is long', () => {
    const view = loadVoteFixture('in-2026-house-403');
    const special: VotePageView = {
      ...view,
      sessionName: '2018 First Special Session of the 120th General Assembly',
      routeKey: { ...view.routeKey, sessionIdentifier: '2018ss1' },
    };
    const title = buildDocumentTitle(special, buildVoteHeading(special));
    expect(fitsDocumentTitle(title)).toBe(true);
    expect(title.startsWith('SB 176 - Smaltz — Indiana House roll call 403, 2018 First')).toBe(
      true,
    );
  });

  it('names a hash-key Indiana vote by its date', () => {
    const view = loadVoteFixture('in-2026-house-403');
    const hashed: VotePageView = { ...view, routeKey: { ...view.routeKey, rollCallNumber: null } };
    expect(buildDocumentTitle(hashed, buildVoteHeading(hashed))).toBe(
      'SB 176 - Smaltz — Indiana House vote, February 27, 2026',
    );
  });
});

describe('buildVoteDescription', () => {
  it('says whose votes, which roll call, what and the result', () => {
    expect(buildVoteDescription(loadVoteFixture('us-house-119-2-100'), 'Failed')).toBe(
      "How Indiana's members of the U.S. House voted on roll call 100, March 25, 2026: On Motion to Recommit, H.R. 5103. Result: Failed.",
    );
    expect(
      buildVoteDescription(
        loadVoteFixture('us-senate-119-2-00244'),
        'Concurrent Resolution Rejected',
      ),
    ).toBe(
      "How Indiana's U.S. senators voted on roll call 244, September 24, 2026: On the Concurrent Resolution, H.Con.Res. 89. Result: Concurrent Resolution Rejected.",
    );
    expect(buildVoteDescription(loadVoteFixture('in-2026-senate-12'), 'Passed')).toBe(
      'How Indiana senators voted on roll call 12, January 6, 2026: SB 14 - Rogers - 3rd Reading. Result: Passed.',
    );
    expect(buildVoteDescription(loadVoteFixture('in-2026-house-403'), 'Passed')).toMatch(
      /^How Indiana representatives voted on roll call 403, February 27, 2026: SB 176 - Smaltz\. Result: Passed\.$/,
    );
    expect(buildVoteDescription(loadVoteFixture('us-house-119-1-2'), 'Johnson (LA)')).toBe(
      "How Indiana's members of the U.S. House voted on roll call 2, January 3, 2025: Election of the Speaker. Result: Johnson (LA).",
    );
  });
});

describe('buildVoteDescription length (M2-29)', () => {
  it('cuts a long question at a word and keeps the result (roll call 531 of 2025)', () => {
    const description = buildVoteDescription(
      loadVoteFixture('us-senate-119-1-00531'),
      'Cloture Motion Agreed to',
    );
    expect(description).toBe(
      "How Indiana's U.S. senators voted on roll call 531, September 29, 2025: On the Cloture Motion, Michael G. Waltz, of Florida,… Result: Cloture Motion Agreed to.",
    );
    expect(description.length).toBeLessThanOrEqual(VOTE_META_DESCRIPTION_MAX_CHARACTERS);
  });

  it('cuts only the question when the vote was on a bill, never the bill (roll call 557 of 2025)', () => {
    const view = loadVoteFixture('us-senate-119-1-00557');
    const description = buildVoteDescription(view, 'Cloture on the Motion to Proceed Rejected');
    expect(description).toBe(
      "How Indiana's U.S. senators voted on roll call 557, October 9, 2025: On Cloture on the Motion to…, S. 2882. Result: Cloture on the Motion to Proceed Rejected.",
    );
    expect(description.length).toBeLessThanOrEqual(VOTE_META_DESCRIPTION_MAX_CHARACTERS);
    const amendment = buildVoteDescription(
      { ...view, amendmentNumber: 'S.Amdt. 6776' },
      'Cloture Motion Rejected',
    );
    expect(amendment).toContain('…, S.Amdt. 6776 to S. 2882. Result: Cloture Motion Rejected.');
    expect(amendment.length).toBeLessThanOrEqual(VOTE_META_DESCRIPTION_MAX_CHARACTERS);
  });

  const withQuestion = (question: string): VotePageView => ({
    ...loadVoteFixture('us-house-119-1-2'),
    question,
  });

  it('keeps text of exactly the limit and never exceeds it one character later', () => {
    const base = buildVoteDescription(withQuestion('Q'), 'Passed').length;
    const longestThatFits = 'x'.repeat(VOTE_META_DESCRIPTION_MAX_CHARACTERS - base + 1);
    const whole = buildVoteDescription(withQuestion(longestThatFits), 'Passed');
    expect(whole).toHaveLength(VOTE_META_DESCRIPTION_MAX_CHARACTERS);
    expect(whole).toContain(`${longestThatFits}. Result: Passed.`);
    const cut = buildVoteDescription(withQuestion(`${longestThatFits}x`), 'Passed');
    expect(cut).toHaveLength(VOTE_META_DESCRIPTION_MAX_CHARACTERS);
    expect(cut).toMatch(/x… Result: Passed\.$/);
  });

  it('shortens the whole text when the result leaves no room for the question', () => {
    const description = buildVoteDescription(
      withQuestion('Election of the Speaker'),
      'A result that is far longer than any the official sources have ever recorded for a vote',
    );
    expect(description.length).toBeLessThanOrEqual(VOTE_META_DESCRIPTION_MAX_CHARACTERS);
    expect(description).toContain('Election of the Speaker. Result: A result');
    expect(description).toMatch(/\S…$/);
  });
});

describe('buildVoteSubject (§5.6)', () => {
  it('names the bill, plain until bill pages are built, then linked to its route', () => {
    const view = loadVoteFixture('us-house-119-2-100');
    expect(buildVoteSubject(view, NO_PAGE_TYPES_BUILT)).toEqual({
      kind: 'bill',
      lead: SUBJECT_COPY.lead,
      bill: { href: null, text: 'H.R. 5103' },
      billTitle: 'Make the District of Columbia Safe and Beautiful Act of 2025',
    });
    expect(buildVoteSubject(view, ALL_PAGE_TYPES_BUILT)).toMatchObject({
      bill: { href: '/bills/us/119/hr/5103', text: 'H.R. 5103' },
    });
  });

  it('names the amendment before the bill', () => {
    expect(
      buildVoteSubject(loadVoteFixture('us-senate-119-2-00242'), NO_PAGE_TYPES_BUILT),
    ).toMatchObject({
      kind: 'bill',
      lead: 'This vote was on amendment S.Amdt. 6776 to',
      bill: { text: 'S. 4668' },
    });
    expect(
      buildVoteSubject(loadVoteFixture('us-house-119-2-243'), NO_PAGE_TYPES_BUILT),
    ).toMatchObject({
      lead: 'This vote was on amendment H.Amdt. 235 to',
    });
  });

  it('gives one nomination its title, several documents a count, and none a sentence', () => {
    expect(buildVoteSubject(loadVoteFixture('us-senate-119-2-00241'), NO_PAGE_TYPES_BUILT)).toEqual(
      {
        kind: 'nomination',
        text: 'Angela Veronica Colmenero, of Texas, to be United States District Judge for the Southern District of Texas',
      },
    );
    expect(buildVoteSubject(loadVoteFixture('us-senate-119-1-00546'), NO_PAGE_TYPES_BUILT)).toEqual(
      {
        kind: 'several-documents',
        text: '107 nominations, voted on together. The full list is below.',
      },
    );
    expect(buildVoteSubject(loadVoteFixture('us-house-119-1-2'), NO_PAGE_TYPES_BUILT)).toEqual({
      kind: 'none',
      text: SUBJECT_COPY.none,
    });
  });
});

describe('buildVoteDocumentList', () => {
  it('lists every en bloc document in file order with its citation', () => {
    const list = buildVoteDocumentList(loadVoteFixture('us-senate-119-1-00546'));
    expect(list?.heading).toBe('All 107 nominations in this vote');
    expect(list?.items).toHaveLength(107);
    expect(list?.items.slice(0, 2)).toEqual([
      'Paul Atkins, of Virginia, to be a Member of the Securities and Exchange Commission for a term expiring June 5, 2031 (PN 18)',
      'James Baehr, of Louisiana, to be General Counsel, Department of Veterans Affairs (PN 25-3)',
    ]);
  });

  it('is absent for bill votes, single documents and none', () => {
    expect(buildVoteDocumentList(loadVoteFixture('us-house-119-2-243'))).toBeNull();
    expect(buildVoteDocumentList(loadVoteFixture('us-senate-119-2-00241'))).toBeNull();
    expect(buildVoteDocumentList(loadVoteFixture('us-house-119-1-2'))).toBeNull();
  });

  it('cites an untitled document by type and number, or type alone', () => {
    const view = loadVoteFixture('us-senate-119-1-00546');
    const untitled: VotePageView = {
      ...view,
      documents: [
        { type: 'PN', number: '18', title: null },
        { type: 'PN', number: null, title: '  ' },
      ],
    };
    expect(buildVoteDocumentList(untitled)?.items).toEqual(['PN 18', 'PN']);
  });
});
