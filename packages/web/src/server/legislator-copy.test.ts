import { VOTE_OPTIONS, type VoteOption } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import {
  AUTHORITY_SENTENCE,
  asSentence,
  billsIntro,
  chamberName,
  countSentence,
  officeArticle,
  officeTitle,
  officialWebsiteLinkText,
  pageDescription,
  partyLabel,
  positionLabel,
  resultLabel,
  roleCopy,
  SEAT_DATE_NOTE,
  SPONSORSHIP_ROLES_BY_LEVEL,
  seatPhrase,
  sourcesSentence,
  voteCaption,
  voteChamberNote,
  votesEmptySentence,
  votesIntro,
} from './legislator-copy.js';

describe('offices', () => {
  it.each([
    ['federal', 'senate', 'U.S. Senator', 'U.S. Senate', 'a'],
    ['federal', 'house', 'U.S. Representative', 'U.S. House', 'the'],
    ['state', 'senate', 'Indiana State Senator', 'Indiana Senate', 'the'],
    ['state', 'house', 'Indiana State Representative', 'Indiana House', 'the'],
  ] as const)('%s %s: %s on the floor of the %s', (level, chamber, title, floor, article) => {
    expect(officeTitle(level, chamber)).toBe(title);
    expect(chamberName(level, chamber)).toBe(floor);
    expect(officeArticle(level, chamber)).toBe(article);
  });
});

describe('seatPhrase', () => {
  it('names Indiana for a U.S. Senator, whatever the statewide district is called', () => {
    expect(
      seatPhrase('federal', 'senate', { name: 'Indiana (statewide, U.S. Senate)', number: null }),
    ).toBe('for Indiana');
  });

  it("uses the congressional district's display name for a U.S. Representative", () => {
    expect(
      seatPhrase('federal', 'house', { name: "Indiana's 7th congressional district", number: 7 }),
    ).toBe("for Indiana's 7th congressional district");
  });

  it('names the numbered district for state legislators', () => {
    expect(seatPhrase('state', 'senate', { name: 'Indiana Senate District 7', number: 7 })).toBe(
      'for Senate District 7',
    );
    expect(seatPhrase('state', 'house', { name: 'Indiana House District 100', number: 100 })).toBe(
      'for House District 100',
    );
  });

  it('falls back to the stored name for a state district without a number', () => {
    expect(seatPhrase('state', 'house', { name: 'Indiana House District X', number: null })).toBe(
      'for Indiana House District X',
    );
  });
});

describe('partyLabel', () => {
  it('shows the stored party, or says it is not in our records', () => {
    expect(partyLabel('Republican')).toBe('Republican');
    expect(partyLabel('Democratic')).toBe('Democratic');
    expect(partyLabel('Independent')).toBe('Independent');
    expect(partyLabel(null)).toBe('Not in our records');
  });
});

describe('roles', () => {
  it('lists two federal roles and four Indiana roles, in page order', () => {
    expect(SPONSORSHIP_ROLES_BY_LEVEL.federal).toEqual(['sponsor', 'cosponsor']);
    expect(SPONSORSHIP_ROLES_BY_LEVEL.state).toEqual([
      'author',
      'coauthor',
      'sponsor',
      'cosponsor',
    ]);
  });

  it.each([
    ['federal', 'sponsor', 'Sponsored', 'Bills they introduced.', 'a sponsor', 'Sponsored'],
    [
      'federal',
      'cosponsor',
      'Cosponsored',
      'Bills another member introduced that they signed on to as a cosponsor.',
      'a cosponsor',
      'Cosponsored',
    ],
    [
      'state',
      'author',
      'Authored',
      'Bills they introduced in their own chamber as the main author.',
      'an author',
      'Authored',
    ],
    [
      'state',
      'coauthor',
      'Coauthored',
      'Bills they signed on to as a coauthor in their own chamber.',
      'a coauthor',
      'Coauthored',
    ],
    [
      'state',
      'sponsor',
      'Sponsored',
      'Bills that started in the other chamber, which they took on as the main sponsor in their chamber.',
      'a sponsor',
      'Sponsored',
    ],
    [
      'state',
      'cosponsor',
      'Cosponsored',
      'Bills that started in the other chamber, which they signed on to as a cosponsor in their chamber.',
      'a cosponsor',
      'Cosponsored',
    ],
  ] as const)('%s %s', (level, role, heading, explanation, roleNoun, activityVerb) => {
    expect(roleCopy(level, role)).toEqual({ heading, explanation, roleNoun, activityVerb });
  });

  it('has no copy for a role the level does not use', () => {
    expect(roleCopy('federal', 'author')).toBeUndefined();
    expect(roleCopy('federal', 'coauthor')).toBeUndefined();
  });
});

describe('countSentence', () => {
  it.each([
    [0, 'None in our records.'],
    [1, 'Listed as a cosponsor on 1 bill:'],
    [7, 'Listed as a cosponsor on 7 bills:'],
    [10, 'Listed as a cosponsor on 10 bills:'],
    [11, 'Listed as a cosponsor on 11 bills. The 10 most recent:'],
    [1204, 'Listed as a cosponsor on 1,204 bills. The 10 most recent:'],
  ])('total %i with a limit of 10', (total, expected) => {
    expect(countSentence('a cosponsor', total, 10)).toBe(expected);
  });
});

describe('positionLabel', () => {
  const expected = {
    yes: 'Yes',
    no: 'No',
    present: 'Present',
    not_voting: 'Did not vote',
    excused: 'Excused',
    other: 'Other: Johnson (LA)',
  } as const satisfies Record<VoteOption, string>;

  it.each(VOTE_OPTIONS)('%s', (option) => {
    expect(positionLabel(option, 'Johnson (LA)')).toBe(expected[option]);
  });

  it("says just 'Other' when the recorded option is blank", () => {
    expect(positionLabel('other', '  ')).toBe('Other');
  });

  it('ignores the recorded wording for every closed option', () => {
    expect(positionLabel('yes', 'Yea')).toBe('Yes');
    expect(positionLabel('not_voting', 'Not Voting')).toBe('Did not vote');
  });
});

describe('resultLabel', () => {
  it('says Passed or Failed, and the recorded wording when the source does not say', () => {
    expect(resultLabel(true, 'Bill Passed')).toBe('Passed');
    expect(resultLabel(false, 'Cloture Motion Rejected')).toBe('Failed');
    expect(resultLabel(null, 'Johnson (LA)')).toBe('Johnson (LA)');
  });
});

describe('asSentence', () => {
  it('adds a full stop only when the text does not end a sentence', () => {
    expect(asSentence('On Passage')).toBe('On Passage.');
    expect(asSentence('Shall the bill pass?')).toBe('Shall the bill pass?');
    expect(asSentence('Done. ')).toBe('Done.');
  });
});

describe('sentences', () => {
  it('writes the page copy of §3.6 exactly', () => {
    expect(billsIntro('André Carson')).toBe(
      'Bills André Carson introduced or signed on to, newest first.',
    );
    expect(votesIntro(['U.S. Senate'])).toBe(
      'Roll call votes on the floor of the U.S. Senate. We do not include committee votes.',
    );
    expect(votesIntro(['Indiana House', 'Indiana Senate'])).toBe(
      'Roll call votes on the floor of the Indiana House and the Indiana Senate. We do not include committee votes.',
    );
    expect(votesIntro([])).toBe('Roll call votes on the floor.');
    expect(voteChamberNote('Indiana House')).toBe('Vote in the Indiana House.');
    expect(voteCaption('Todd Young', 20)).toBe(
      'How Todd Young voted on the 20 most recent roll calls, newest first',
    );
    expect(voteCaption('Todd Young', 1)).toBe(
      'How Todd Young voted on the most recent roll call, newest first',
    );
    expect(votesEmptySentence('Tyler Johnson', true)).toBe(
      'We have no recorded votes for Tyler Johnson yet.',
    );
    expect(votesEmptySentence('Andy Zay', false)).toBe('We have no recorded votes for Andy Zay.');
    expect(pageDescription('Todd Young')).toBe(
      'Bills Todd Young introduced or signed on to, and how they voted on recent roll calls, from official records.',
    );
    expect(officialWebsiteLinkText('Todd Young')).toBe("Todd Young's official website");
    expect(SEAT_DATE_NOTE).toBe(
      'This is the earliest date our records show them holding this seat without a break. They may have served longer.',
    );
    expect(AUTHORITY_SENTENCE).toBe(
      'If something here looks wrong, the official website above is the authority.',
    );
    expect(sourcesSentence('federal')).toBe(
      "Bills and House votes come from Congress.gov. Senate votes come from the U.S. Senate's website.",
    );
    expect(sourcesSentence('state')).toBe(
      'Bills and votes come from Open States, which collects them from the Indiana General Assembly.',
    );
  });
});
