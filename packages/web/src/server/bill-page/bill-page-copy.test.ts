import { describe, expect, it } from 'vitest';
import {
  BILL_PAGE_COPY,
  BILL_PAGE_SECTION_HEADINGS,
  contextLine,
  cosponsorCountSentence,
  crsCaption,
  crsOtherSummariesSentence,
  documentTitle,
  lsaCaption,
  tallyText,
  versionLinkLabel,
} from './bill-page-copy.js';

/** Words a reader may not know; source text is exempt, but sentences we write avoid them. */
const JARGON = [
  'engrossed',
  'enrolled',
  'cloture',
  'concurrence',
  'concur',
  'engrossment',
  'reconciliation',
  'tabled',
  'markup',
] as const;
const MAX_WORDS_PER_SENTENCE = 25;

function strings(value: unknown): readonly string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap(strings);
  }
  return [];
}

/** Every sentence we write, with sample arguments for the functions (source text is a placeholder). */
const SENTENCES = [
  ...strings(BILL_PAGE_COPY),
  ...strings(BILL_PAGE_SECTION_HEADINGS),
  crsCaption('VERSION', 'July 4, 2025'),
  crsOtherSummariesSentence(3),
  crsOtherSummariesSentence(1),
  lsaCaption('VERSION'),
  cosponsorCountSentence(37),
  contextLine(
    'House joint resolution',
    'the Indiana General Assembly’s 2026 Regular Session',
    'January 6, 2026',
  ),
  versionLinkLabel('VERSION', 'application/pdf'),
].flatMap((text) => text.split(/(?<=[.!?])\s+/));

describe('bill page copy (W6: plain language)', () => {
  it.each(SENTENCES)('%j has at most 25 words and no jargon', (sentence) => {
    expect(sentence.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(
      MAX_WORDS_PER_SENTENCE,
    );
    for (const word of JARGON) {
      expect(sentence.toLowerCase()).not.toMatch(new RegExp(`\\b${word}\\b`));
    }
  });
});

describe('copy functions', () => {
  it('writes the CRS caption with and without a date', () => {
    expect(crsCaption('Public Law', 'July 4, 2025')).toBe(
      'Congressional Research Service summary of the version “Public Law” (July 4, 2025).',
    );
    expect(crsCaption('Public Law', null)).toBe(
      'Congressional Research Service summary of the version “Public Law”.',
    );
  });

  it('counts other summaries and cosponsors in the singular and plural', () => {
    expect(crsOtherSummariesSentence(3)).toContain('3 other summaries of earlier versions');
    expect(crsOtherSummariesSentence(1)).toContain('1 other summary of an earlier version');
    expect(cosponsorCountSentence(1)).toBe('1 cosponsor.');
    expect(cosponsorCountSentence(37)).toBe('37 cosponsors.');
  });

  it('uses "An" before a vowel', () => {
    expect(contextLine('Indiana thing', 'the 119th Congress', null)).toBe(
      'An Indiana thing in the 119th Congress.',
    );
  });

  it('keeps document titles short enough for html-validate long-title with the site name', () => {
    expect(
      `${documentTitle('HCONRES 9999', false, '2018 Special Session')} | just us`.length,
    ).toBeLessThan(70);
  });

  it('omits zero present and not-voting counts', () => {
    expect(tallyText({ yesCount: 50, noCount: 50, presentCount: 0, notVotingCount: 0 })).toBe(
      '50 yes, 50 no',
    );
    expect(tallyText({ yesCount: 0, noCount: 0, presentCount: 0, notVotingCount: 0 })).toBe(
      '0 yes, 0 no',
    );
  });
});
