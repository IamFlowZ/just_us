/**
 * The 18 claims the marketing kit must not make (fact base §10 of M2-28), as rules over its sentences.
 * Rule 4 is reversed since the fact base was written: the code was published on 2026-12-28 (M2-34). Rule 3
 * allows one sentence about the email digest, which readers can ask for since M4-01.
 * Patterns cannot cover every phrasing: a reviewer still reads for legislators' names, user numbers in
 * words, and new wordings of rules 1, 7 and 11. Pure.
 */
import { sentencesOf } from '../../src/testing/plain-language.js';

export interface ForbiddenClaimRule {
  readonly id: number;
  /** The item's exact text in FB§10, unless `replacedFactBaseClaim` is set. A test compares the two. */
  readonly claim: string;
  /** The item's exact text in FB§10, when a later fact made it out of date and `claim` replaces it. */
  readonly replacedFactBaseClaim?: string;
  readonly patterns: readonly RegExp[];
  /** Sentences each rule must catch, so a pattern cannot go dead. */
  readonly examples: readonly string[];
  /** Exact kit sentences that match but deny the claim. */
  readonly allowedSentences: readonly string[];
}

export const FORBIDDEN_CLAIM_RULES: readonly ForbiddenClaimRule[] = [
  {
    id: 1,
    claim:
      '"Plain-English summaries", "we explain what bills mean", or any rewritten or AI-written summary.',
    patterns: [
      /\bplain[- ]English\b|\bplain[- ]language (?:\w+ )?(?:summar(?:y|ies)|digests?)\b/i,
      /\b(?:explains?|tells?|says?|shows?)(?: \w+)? what (?:the |each |every |an? )?(?:bills?|votes?|laws?)\b/i,
      /\bAI\b/,
      /\bartificial intelligence\b|\bmachine-written\b|\brewritten\b/i,
    ],
    examples: [
      'Plain-English summaries.',
      'Plain-language summaries.',
      'It explains what bills mean.',
      'It tells you what each bill means.',
      'AI summaries.',
      'Artificial intelligence writes summaries.',
    ],
    allowedSentences: [],
  },
  {
    id: 2,
    claim: '"Every bill has a summary" (see the coverage counts).',
    patterns: [/\b(?:every|each) (?:\w+ )?bill has\b/i, /\ball (?:\w+ )?bills have\b/i],
    examples: [
      'Every bill has a summary.',
      'Every Indiana bill has a summary.',
      'All bills have a summary.',
    ],
    allowedSentences: [],
  },
  {
    id: 3,
    claim:
      '"Get email updates", "sign up", "subscribe", "newsletter", "alerts", or a digest date. One sentence says readers can ask for the digest, or that it is not available yet.',
    replacedFactBaseClaim:
      '"Get email updates", "sign up", "subscribe", "alerts", or a digest date. Digest is coming only.',
    patterns: [
      /\bsign(?:ing)?[- ]?ups?\b|\bsubscri(?:be|bers?|ption)\b|\bnewsletter\b|\balerts?\b|\bemail updates\b|\bemail digest\b/i,
    ],
    examples: [
      'Sign up today.',
      'Subscribe.',
      'Get email updates.',
      'The email digest starts in May.',
      'Read the newsletter.',
      'Get alerts.',
    ],
    // One of the two, by DIGEST_SIGNUP_OPEN (digest-answer.ts).
    allowedSentences: [
      'Readers can ask for an email digest after they look up their legislators.',
      'An email digest is planned but is not available yet.',
    ],
  },
  {
    id: 4,
    claim:
      '"The code is not published yet", "private repository", "closed source", or "the code will be published". The code is public.',
    replacedFactBaseClaim:
      '"Open source on GitHub", "read the code today", or any repository link.',
    patterns: [
      /\b(?:code|repository)\b.*(?:\bnot|n['’]t)(?: \w+)? (?:published|public|available|open)\b/i,
      /\b(?:code|repository) (?:is|stays|remains)(?: \w+)? (?:unpublished|private|closed|secret)\b/i,
      /\bprivate (?:code|repository)\b|\bunpublished (?:source )?code\b|\bclosed[- ]source\b/i,
      /\b(?:code|repository)\b.*\bwill (?:\w+ ){0,2}(?:published|public|available|open)\b/i,
      /\bonce (?:it|the (?:source )?code|the repository) is (?:published|public)\b/i,
    ],
    examples: [
      'The code is not published yet.',
      "The source code isn't public.",
      'The code is still private.',
      'It has a private repository.',
      'The site is closed source.',
      'The code will be published soon.',
      'Once it is published, anyone may read it.',
    ],
    allowedSentences: [],
  },
  {
    id: 5,
    claim:
      '"Accessible", "WCAG compliant", "certified", "screen-reader tested", or "every page is checked in a browser".',
    patterns: [
      /\baccessible\b|\bcomplian(?:t|ce)\b|\bconform(?:s|ant|ance)?\b|\bcertified\b|\bscreen[- ]readers?\b/i,
      /\b(?:every|each) page is (?:checked|tested)\b/i,
    ],
    examples: ['An accessible site.', 'WCAG compliant.', 'Every page is checked in a browser.'],
    allowedSentences: [],
  },
  {
    id: 6,
    claim:
      '"No analytics" or "we do not record which pages people view" in copy that outlives M2-25.',
    patterns: [
      /\bno analytics\b/i,
      /\bdoes not (?:record|count|log|track)\b[^.]*\b(?:pages?|visits?|views?|visitors?)\b/i,
    ],
    examples: ['It uses no analytics.', 'It does not record which pages people view.'],
    allowedSentences: [],
  },
  {
    id: 7,
    claim:
      '"We never log anything", "anonymous", "no data collected". District codes and timing are logged per lookup.',
    patterns: [
      /\banonymous(?:ly)?\b|\bno (?:data|logs?)\b/i,
      /(?:\bnever|\bnot|n['’]t) (?:collects?|logs?)\b/i,
      /\b(?:collects|logs|records|stores|keeps|saves) nothing\b/i,
    ],
    examples: [
      'It never logs anything.',
      "It doesn't log anything.",
      'It collects nothing.',
      'Lookups are anonymous.',
      'No data collected.',
      'No logs are kept.',
    ],
    allowedSentences: [],
  },
  {
    id: 8,
    claim: '"No JavaScript" for the whole site. The accurate form is "works without JavaScript".',
    patterns: [/\b(?:no|zero) JavaScript\b|\bJavaScript-free\b/i],
    examples: ['The site has no JavaScript.'],
    allowedSentences: [],
  },
  {
    id: 9,
    claim:
      '"Unbiased", "objective", "trusted", "nonpartisan organization", or any claim about a legislator, bill, party or outcome. The first three are in the banned word list.',
    patterns: [
      /\bunbiased\b|\bobjective\b|\btrusted\b|\bnon-?partisan\b|\bimpartial\b/i,
      /\b(?:republicans?|democrats?|democratic|libertarians?|GOP)\b/i,
      /\b(?:H|S)\.? ?(?:(?:J|C)\.? ?)?(?:[BR]\.? ?)?\d+\b/,
      /\b(?:House|Senate) (?:Joint |Concurrent )?(?:Bill|Resolution)\b/i,
    ],
    examples: [
      'An unbiased tool.',
      'It is impartial.',
      'A nonpartisan organization.',
      'Republicans voted yes.',
      'The republican majority voted.',
      'The democratic majority voted.',
      'HB 1001 passed.',
      'H.R. 1 passed.',
      'S.J.R. 5 passed.',
      'House Bill 1001 passed.',
    ],
    allowedSentences: [],
  },
  {
    id: 10,
    claim: '"Nonprofit", "company", "team", "our staff", "donate", "funded by".',
    patterns: [
      /\bnon-?profit\b|\bcompany\b|\bteam\b|\bstaff\b|\bdonat(?:e|es|ions?)\b|\bfunded by\b/i,
    ],
    examples: ['A nonprofit.', 'The team.', 'Donate now.'],
    allowedSentences: [
      'It is not a company or a nonprofit.',
      'This note is for library staff who help people find public information.',
    ],
  },
  {
    id: 11,
    claim:
      '"Official", "government", or endorsement by the IGA, Congress, the Census Bureau, a library or the League.',
    patterns: [
      /\bofficial (?:\w+ )?(?:site|website|app|tool|partner)\b|\bgovernment (?:site|website|app|tool|service)\b/i,
      /\bendors(?:e|es|ed|ement)\b|\bon behalf of\b|\brecommend(?:s|ed|ation)?\b|\bapproved by\b/i,
    ],
    examples: [
      'The official site.',
      'The official Indiana website.',
      'A government website.',
      'Endorsed by a library.',
      'The League recommends it.',
    ],
    allowedSentences: ['This is not a government website.', 'It is not a government website.'],
  },
  {
    id: 12,
    claim:
      '"All bills", "all votes", "complete history", "since [year]". No committee or voice votes; history starts 2025.',
    patterns: [
      /\b(?:all|every) (?:the )?(?:bills?|votes?|roll calls?)\b(?! (?:summary|page))/i,
      /\bcomplete (?:history|record|list)\b/i,
      /\bsince (?:[A-Z][a-z]+ (?:\d{1,2}, )?)?\d{4}\b/,
    ],
    examples: ['It lists all votes.', 'A complete history.', 'Votes since 2025.'],
    allowedSentences: [],
  },
  {
    id: 13,
    claim: '"All federal bills" or "how all of Congress voted". Only Indiana members are listed.',
    patterns: [
      /\ball federal bills\b|\bhow (?:all of )?Congress voted\b|\b(?:all|every) members? of Congress\b/i,
    ],
    examples: ['All federal bills.', 'See how all of Congress voted.'],
    allowedSentences: [],
  },
  {
    id: 14,
    claim: '"Real time", "live", "instant", "always up to date".',
    patterns: [
      /\breal[- ]time\b|\binstant(?:ly)?\b|\balways (?:current|up[- ]to[- ]date)\b|\blive (?:data|updates?|results?|votes?|feed)\b/i,
    ],
    examples: ['Real-time votes.', 'Instant answers.', 'Live updates.'],
    allowedSentences: [],
  },
  {
    id: 15,
    claim:
      '"Contact your legislator", "elections", "ballot", "compare", "score", "rate", "watchlist", "app", "SMS", "text alerts", or other states.',
    patterns: [
      /\bcontact (?:your|their) legislators?\b|\belections?\b|\bballots?\b|\bcompar(?:e|es|ison)\b|\bscor(?:e|es|ecard)\b|\brat(?:e|es|ing|ings) (?:legislators?|bills?|votes?)\b|\bwatchlists?\b|\bapp\b|\bSMS\b|\btext (?:alerts?|messages?)\b|\bother states\b/i,
    ],
    examples: [
      'Contact your legislator.',
      'Compare votes.',
      'Download the app.',
      'Rate legislators.',
    ],
    allowedSentences: ['It has no app and no text messages.'],
  },
  {
    id: 16,
    claim: '"Registered trademark".',
    patterns: [/\bregistered (?:trade)?mark\b|\u00ae/i],
    examples: ['A registered trademark.'],
    allowedSentences: [],
  },
  {
    id: 17,
    claim: 'A content licence such as "CC BY", or "free to reprint".',
    patterns: [
      /\bCC[- ]BY\b|\bCreative Commons\b|\bpublic domain\b|\breprint(?:ed|s)?\b|\bfree to (?:use|copy|share|republish)\b/i,
    ],
    examples: ['CC BY 4.0.', 'Free to reprint.'],
    allowedSentences: [],
  },
  {
    id: 18,
    claim: 'User numbers, testimonials or partners.',
    patterns: [
      /\b\d[\d,]* (?:users|visitors|readers|residents|people|lookups)\b/i,
      /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|dozens?|hundreds?|thousands?|millions?)(?: of)? (?:users|visitors|readers|residents|people|lookups)\b/i,
      /\b(?:thousands|hundreds|millions) of\b|\btestimonials?\b|\bpartner(?:s|ed|ship)?\b|\bused by\b/i,
    ],
    examples: ['5,000 users.', 'Ten thousand users.', 'Thousands of residents.', 'Our partners.'],
    allowedSentences: [],
  },
];

export interface ForbiddenClaimFinding {
  readonly ruleId: number;
  readonly sentence: string;
}

/** Every sentence of `line` that matches a rule and is not one of that rule's allowed sentences. Pure. */
export function findForbiddenClaims(line: string): readonly ForbiddenClaimFinding[] {
  return sentencesOf(line).flatMap((sentence) =>
    FORBIDDEN_CLAIM_RULES.filter(
      (rule) =>
        !rule.allowedSentences.includes(sentence) &&
        rule.patterns.some((pattern) => pattern.test(sentence)),
    ).map((rule) => ({ ruleId: rule.id, sentence })),
  );
}
