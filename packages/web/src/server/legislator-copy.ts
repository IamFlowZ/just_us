/**
 * The legislator page's plain-language vocabulary (M2-06 §3.6, approved as written at Gate 1 Q7).
 * Plain words, grade 8 or below; we describe what happened and never judge it. Positions and
 * results are words, never colours. Pure: every function maps stored vocabulary to reading text.
 */
import type { Chamber, GovernmentLevel, VoteOption } from '@just-us/db';
import type { SponsorshipRole } from './read-models/sponsorship-roles.js';

/** The roles each level uses, in page order. A role outside its level's list is a stored-data error. */
export const SPONSORSHIP_ROLES_BY_LEVEL = {
  federal: ['sponsor', 'cosponsor'],
  state: ['author', 'coauthor', 'sponsor', 'cosponsor'],
} as const satisfies Record<GovernmentLevel, readonly SponsorshipRole[]>;

interface OfficeCopy {
  /** 'U.S. Senator' */
  readonly title: string;
  /** 'U.S. Senate': the floor this office votes on. */
  readonly chamberName: string;
  /** "a" for the two U.S. Senators who share Indiana, "the" for every one-holder seat. */
  readonly article: 'a' | 'the';
}

const OFFICES = {
  federal: {
    senate: { title: 'U.S. Senator', chamberName: 'U.S. Senate', article: 'a' },
    house: { title: 'U.S. Representative', chamberName: 'U.S. House', article: 'the' },
  },
  state: {
    senate: { title: 'Indiana State Senator', chamberName: 'Indiana Senate', article: 'the' },
    house: { title: 'Indiana State Representative', chamberName: 'Indiana House', article: 'the' },
  },
} as const satisfies Record<GovernmentLevel, Record<Chamber, OfficeCopy>>;

/** 'U.S. Senator' | 'U.S. Representative' | 'Indiana State Senator' | 'Indiana State Representative'. */
export function officeTitle(level: GovernmentLevel, chamber: Chamber): string {
  return OFFICES[level][chamber].title;
}

/** 'U.S. Senate' | 'U.S. House' | 'Indiana Senate' | 'Indiana House'. */
export function chamberName(level: GovernmentLevel, chamber: Chamber): string {
  return OFFICES[level][chamber].chamberName;
}

/** 'a' for a U.S. Senator (Indiana has two), 'the' otherwise. */
export function officeArticle(level: GovernmentLevel, chamber: Chamber): 'a' | 'the' {
  return OFFICES[level][chamber].article;
}

/** The district a seat phrase needs: its display name and its number (null for statewide). */
export interface SeatDistrict {
  readonly name: string;
  readonly number: number | null;
}

/**
 * "for Indiana" | "for Indiana's 7th congressional district" | "for Senate District 7" |
 * "for House District 100". A state district without a number falls back to its stored name.
 */
export function seatPhrase(
  level: GovernmentLevel,
  chamber: Chamber,
  district: SeatDistrict,
): string {
  if (level === 'federal') {
    return chamber === 'senate' ? 'for Indiana' : `for ${district.name}`;
  }
  if (district.number === null) {
    return `for ${district.name}`;
  }
  return `for ${chamber === 'senate' ? 'Senate' : 'House'} District ${district.number}`;
}

/** Party as stored ('Republican' | 'Democratic' | 'Independent'), or the missing-value wording. */
export function partyLabel(party: string | null): string {
  return party ?? 'Not in our records';
}

interface RoleCopy {
  readonly heading: string;
  readonly explanation: string;
  /** "a cosponsor": completes "Listed as … on 12 bills." */
  readonly roleNoun: string;
  /** "Cosponsored": completes "Cosponsored March 3, 2025". */
  readonly activityVerb: string;
}

const FEDERAL_ROLES = {
  sponsor: {
    heading: 'Sponsored',
    explanation: 'Bills they introduced.',
    roleNoun: 'a sponsor',
    activityVerb: 'Sponsored',
  },
  cosponsor: {
    heading: 'Cosponsored',
    explanation: 'Bills another member introduced that they signed on to as a cosponsor.',
    roleNoun: 'a cosponsor',
    activityVerb: 'Cosponsored',
  },
} as const satisfies Record<(typeof SPONSORSHIP_ROLES_BY_LEVEL.federal)[number], RoleCopy>;

const STATE_ROLES = {
  author: {
    heading: 'Authored',
    explanation: 'Bills they introduced in their own chamber as the main author.',
    roleNoun: 'an author',
    activityVerb: 'Authored',
  },
  coauthor: {
    heading: 'Coauthored',
    explanation: 'Bills they signed on to as a coauthor in their own chamber.',
    roleNoun: 'a coauthor',
    activityVerb: 'Coauthored',
  },
  sponsor: {
    heading: 'Sponsored',
    explanation:
      'Bills that started in the other chamber, which they took on as the main sponsor in their chamber.',
    roleNoun: 'a sponsor',
    activityVerb: 'Sponsored',
  },
  cosponsor: {
    heading: 'Cosponsored',
    explanation:
      'Bills that started in the other chamber, which they signed on to as a cosponsor in their chamber.',
    roleNoun: 'a cosponsor',
    activityVerb: 'Cosponsored',
  },
} as const satisfies Record<(typeof SPONSORSHIP_ROLES_BY_LEVEL.state)[number], RoleCopy>;

const ROLE_COPY: Readonly<
  Record<GovernmentLevel, Readonly<Partial<Record<SponsorshipRole, RoleCopy>>>>
> = { federal: FEDERAL_ROLES, state: STATE_ROLES };

/** The copy of a role at a level, or undefined when the level does not use the role. */
export function roleCopy(level: GovernmentLevel, role: SponsorshipRole): RoleCopy | undefined {
  return ROLE_COPY[level][role];
}

const COUNT_FORMAT = new Intl.NumberFormat('en-US');

/** '931' | '1,204'. */
export function formatCount(count: number): string {
  return COUNT_FORMAT.format(count);
}

/**
 * "Listed as a cosponsor on 316 bills. The 10 most recent:" | "Listed as an author on 1 bill:" |
 * "None in our records.". `limit` is how many the page lists at most.
 */
export function countSentence(roleNoun: string, total: number, limit: number): string {
  if (total === 0) {
    return 'None in our records.';
  }
  const bills = `${formatCount(total)} ${total === 1 ? 'bill' : 'bills'}`;
  if (total > limit) {
    return `Listed as ${roleNoun} on ${bills}. The ${formatCount(limit)} most recent:`;
  }
  return `Listed as ${roleNoun} on ${bills}:`;
}

/** "Introduced": the date line verb when the date is the bill's introduction, not the signing-on. */
export const INTRODUCED_VERB = 'Introduced';

const POSITION_LABELS = {
  yes: 'Yes',
  no: 'No',
  present: 'Present',
  not_voting: 'Did not vote',
  excused: 'Excused',
  other: 'Other',
} as const satisfies Record<VoteOption, string>;

/** 'Yes' | 'No' | 'Present' | 'Did not vote' | 'Excused' | 'Other: Johnson (LA)'. */
export function positionLabel(option: VoteOption, rawOption: string): string {
  if (option === 'other') {
    const recorded = rawOption.trim();
    return recorded.length === 0 ? POSITION_LABELS.other : `${POSITION_LABELS.other}: ${recorded}`;
  }
  return POSITION_LABELS[option];
}

/** 'Passed' | 'Failed' | the recorded result wording when the source does not say. */
export function resultLabel(passed: boolean | null, recordedResult: string): string {
  if (passed === null) {
    return recordedResult;
  }
  return passed ? 'Passed' : 'Failed';
}

/** Adds a full stop unless the text already ends a sentence. */
export function asSentence(text: string): string {
  const trimmed = text.trim();
  return /[.?!]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export const SEAT_DATE_NOTE =
  'This is the earliest date our records show them holding this seat without a break. They may have served longer.';

export const NO_SEAT_STATUS_TRAIL =
  'is not in office now. Our records do not show which seat they held.';

export const AUTHORITY_SENTENCE =
  'If something here looks wrong, the official website above is the authority.';

const SOURCES_SENTENCES = {
  federal:
    "Bills and House votes come from Congress.gov. Senate votes come from the U.S. Senate's website.",
  state:
    'Bills and votes come from Open States, which collects them from the Indiana General Assembly.',
} as const satisfies Record<GovernmentLevel, string>;

/** Where the page's data comes from, per level. */
export function sourcesSentence(level: GovernmentLevel): string {
  return SOURCES_SENTENCES[level];
}

/** "Bills André Carson introduced or signed on to, newest first." */
export function billsIntro(displayName: string): string {
  return `Bills ${displayName} introduced or signed on to, newest first.`;
}

/**
 * "Roll call votes on the floor of the U.S. Senate. We do not include committee votes." Names every
 * chamber the listed votes were cast in ("the Indiana House and the Indiana Senate"), so a member
 * who changed chambers is never described as voting in a chamber they did not vote in.
 * With no chamber to name: "Roll call votes on the floor."
 */
export function votesIntro(chamberNames: readonly string[]): string {
  if (chamberNames.length === 0) {
    return 'Roll call votes on the floor.';
  }
  const floors = chamberNames.map((name) => `the ${name}`).join(' and ');
  return `Roll call votes on the floor of ${floors}. We do not include committee votes.`;
}

/** "Vote in the Indiana House.": leads a row whose chamber differs from the member's seat. */
export function voteChamberNote(chamberName: string): string {
  return `Vote in the ${chamberName}.`;
}

/** "How Todd Young voted on the 20 most recent roll calls, newest first". */
export function voteCaption(displayName: string, count: number): string {
  const rollCalls =
    count === 1 ? 'the most recent roll call' : `the ${formatCount(count)} most recent roll calls`;
  return `How ${displayName} voted on ${rollCalls}, newest first`;
}

/**
 * "We have no recorded votes for Allissa Impink yet." for a member serving or about to serve;
 * without "yet" for a former member or one with no seat on record, who will cast no more.
 */
export function votesEmptySentence(displayName: string, moreVotesExpected: boolean): string {
  return `We have no recorded votes for ${displayName}${moreVotesExpected ? ' yet' : ''}.`;
}

/** The meta description. */
export function pageDescription(displayName: string): string {
  return `Bills ${displayName} introduced or signed on to, and how they voted on recent roll calls, from official records.`;
}

/** "André Carson's official website": the website link's text. */
export function officialWebsiteLinkText(displayName: string): string {
  return `${displayName}'s official website`;
}
