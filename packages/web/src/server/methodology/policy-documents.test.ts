/**
 * The policy documents published under /methodology (M2-03 fill, 2026-12-21): the contributor
 * license agreement and the trademark policy. Same plain-language, neutrality and spelling rules as
 * the methodology copy; the clauses Dakota's brief requires; links in allowed shapes only.
 */
import { describe, expect, it } from 'vitest';
import {
  BANNED_IDIOMS,
  BRITISH_SPELLINGS,
  JUDGEMENT_WORDS,
  MAX_MEAN_WORDS_PER_SENTENCE,
  MAX_WORDS_PER_SENTENCE,
  meanWordsPerSentence,
  sentencesOf,
  sentencesOverLimit,
} from '../../testing/plain-language.js';
import { fitsDocumentTitle } from '../document-title.js';
import { CONTRIBUTOR_LICENSE_AGREEMENT_PATH, TRADEMARK_POLICY_PATH } from '../site-routes.js';
import {
  CLA_AGREEMENT_LINE,
  CONTRIBUTOR_LICENSE_AGREEMENT,
} from './contributor-license-agreement-copy.js';
import { linksOf, listBlockInlineParts, listInlineParts } from './methodology-content.js';
import { AGPL_URL } from './methodology-copy.js';
import { PLACEHOLDER_MARKER } from './methodology-placeholders.js';
import { type PolicyDocument, policyDocumentPlainLines } from './policy-document.js';
import { POLICY_DOCUMENTS } from './policy-documents.js';
import { CORRECTIONS_EMAIL_HREF, OPERATOR_NAME } from './site-operator.js';
import { TRADEMARK_POLICY } from './trademark-policy-copy.js';

const SECTION_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function documentText(document: PolicyDocument): string {
  return [document.description, ...policyDocumentPlainLines(document)].join('\n');
}

function linksOfDocument(document: PolicyDocument): readonly string[] {
  return linksOf([
    ...listBlockInlineParts(document.intro),
    ...listInlineParts(document.sections),
  ]).map(({ href }) => href);
}

describe('POLICY_DOCUMENTS', () => {
  it('lists the contributor license agreement and the trademark policy, at their routes', () => {
    expect(POLICY_DOCUMENTS.map(({ path }) => path)).toEqual([
      CONTRIBUTOR_LICENSE_AGREEMENT_PATH,
      TRADEMARK_POLICY_PATH,
    ]);
    for (const document of POLICY_DOCUMENTS) {
      expect(document.path).toBe(`/methodology/${document.slug}`);
    }
  });
});

describe.each(POLICY_DOCUMENTS.map((document) => [document.slug, document] as const))(
  '%s',
  (_slug, document) => {
    const text = documentText(document);

    it('has a title that fits the document title and a description', () => {
      expect(fitsDocumentTitle(document.title)).toBe(true);
      expect(document.description.trim()).not.toBe('');
    });

    it('starts with its version line and has headed sections with unique, slug-shaped ids', () => {
      expect(policyDocumentPlainLines(document)[1]).toBe('Version 1, December 21, 2026.');
      const ids = document.sections.map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const section of document.sections) {
        expect(section.id).toMatch(SECTION_ID);
        expect(section.heading.trim(), section.id).not.toBe('');
        expect(section.blocks.length, section.id).toBeGreaterThan(0);
      }
    });

    it(`is plain language: no sentence over ${MAX_WORDS_PER_SENTENCE} words, a mean of ${MAX_MEAN_WORDS_PER_SENTENCE} or fewer, no banned idiom`, () => {
      expect(sentencesOverLimit(text)).toEqual([]);
      expect(meanWordsPerSentence(text)).toBeLessThanOrEqual(MAX_MEAN_WORDS_PER_SENTENCE);
      for (const idiom of BANNED_IDIOMS) {
        expect(text.toLowerCase(), idiom).not.toContain(idiom);
      }
    });

    it('uses no word that judges, American spelling, and no placeholder marker', () => {
      expect(sentencesOf(text).filter((sentence) => JUDGEMENT_WORDS.test(sentence))).toEqual([]);
      expect(text).not.toMatch(BRITISH_SPELLINGS);
      expect(text).not.toContain(PLACEHOLDER_MARKER);
    });

    it('links only https URLs or the corrections mailto address, and names that address', () => {
      const hrefs = linksOfDocument(document);
      for (const href of hrefs) {
        expect(
          href.startsWith('https://') ? URL.canParse(href) : href === CORRECTIONS_EMAIL_HREF,
          href,
        ).toBe(true);
      }
      expect(hrefs).toContain(CORRECTIONS_EMAIL_HREF);
    });

    it(`names ${OPERATOR_NAME} as the rights holder`, () => {
      expect(text).toContain(OPERATOR_NAME);
    });
  },
);

describe('the contributor license agreement', () => {
  const text = policyDocumentPlainLines(CONTRIBUTOR_LICENSE_AGREEMENT).join('\n');

  it('keeps copyright with the contributor', () => {
    expect(text).toContain('You keep the copyright in your Contribution.');
    expect(text).toContain('This agreement does not transfer it.');
  });

  it('grants a perpetual, worldwide, non-exclusive, royalty-free, irrevocable copyright license', () => {
    for (const term of ['perpetual', 'worldwide', 'non-exclusive', 'royalty-free', 'irrevocable']) {
      expect(text, term).toMatch(new RegExp(`^${term}: `, 'm'));
    }
    for (const right of ['use, reproduce, and modify', 'distribute it', 'sublicense it,']) {
      expect(text, right).toContain(right);
    }
  });

  it('defines the rights holder to include whoever the project is transferred to (review M3)', () => {
    expect(text).toContain(
      '"Dakota Lewallen" means Dakota Lewallen, and any person or organization Dakota Lewallen transfers the project to.',
    );
    expect(text).not.toContain('takes over the project');
  });

  it('includes the right to relicense under any terms, for a nonprofit or another license', () => {
    expect(text).toContain(
      "sublicense it, and license it under any terms, including the project's current license or a different one.",
    );
    expect(text).toContain('The last point lets the project change its license later.');
  });

  it('grants a matching patent license to the rights holder and recipients, for claims infringed alone or in combination', () => {
    expect(text).toContain(
      'You give Dakota Lewallen, and everyone who receives the project, a patent license on the same terms as the copyright license.',
    );
    expect(text).toContain(
      'It covers only patent claims that you can license and that your Contribution necessarily infringes, alone or combined with the project.',
    );
  });

  it('has the three representations, no support, and "as is"', () => {
    expect(text).toContain('your original work, or you have the right to submit it');
    expect(text).toContain('you are legally entitled to give the licenses in this agreement');
    expect(text).toContain('you identify any part of your Contribution that is not your own work');
    expect(text).toContain('You do not have to support your Contribution');
    expect(text).toContain('"as is", without warranties or conditions of any kind');
  });

  it('says how to agree: the pull request line and a Signed-off-by line on each commit', () => {
    expect(CLA_AGREEMENT_LINE).toBe('I agree to the just_us Contributor License Agreement.');
    expect(text).toContain(CLA_AGREEMENT_LINE);
    expect(text).toContain('Signed-off-by: Your Name <you@example.com>');
    expect(text).toContain('git commit -s');
  });
});

describe('the trademark and fork policy', () => {
  const text = policyDocumentPlainLines(TRADEMARK_POLICY).join('\n');

  it('says who owns both names and that they are unregistered common-law marks', () => {
    expect(text).toContain(
      'The names "just_us" and "just us", and any logo for the site, belong to Dakota Lewallen.',
    );
    expect(text).toContain('They are not registered.');
    expect(text).toContain('common-law trademarks');
  });

  it('lets anyone fork under the AGPL and links its text', () => {
    expect(text).toContain('Anyone may copy it, change it, and run their own copy.');
    expect(linksOfDocument(TRADEMARK_POLICY)).toContain(AGPL_URL);
  });

  it('ties the name to the privacy rules and the neutrality rule', () => {
    for (const rule of [
      'From an address, it stores only the resolved districts.',
      'It never stores addresses, coordinates, ZIP codes, or IP addresses.',
      "It sends an address to one place only: the U.S. Census Bureau's Geocoder.",
      'It uses no third-party scripts or trackers.',
      'Every bill summary it shows is official text, word for word.',
      'It shows no summaries written by software, and no editorial text that judges a bill or a lawmaker.',
    ]) {
      expect(text, rule).toContain(rule);
    }
  });

  it('requires another name and no suggested endorsement otherwise, and always allows attribution', () => {
    expect(text).toContain('A copy that does not keep these rules has to use a different name.');
    expect(text).toContain('It also may not suggest that just_us or Dakota Lewallen endorses it.');
    expect(text).toContain('"derived from code by just_us"');
    expect(text).toContain(
      'This covers branding a copy with the name, not a plain statement of where its code came from, which is always allowed.',
    );
  });
});
