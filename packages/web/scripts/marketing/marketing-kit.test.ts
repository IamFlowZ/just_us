/**
 * The checks over the real copy kit in docs/marketing (M2-28 design §8): sources, neutrality, plain
 * language, contact and domain, and the facts that would otherwise drift from the site.
 */
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { toPlainText } from '../../src/server/methodology/methodology-content.js';
import {
  methodologySections,
  REPOSITORY_URL,
} from '../../src/server/methodology/methodology-copy.js';
import {
  CORRECTIONS_EMAIL_ADDRESS,
  CORRECTIONS_REPLY_AIM,
} from '../../src/server/methodology/site-operator.js';
import { SHARE_CARDS, shareImageAlt } from '../../src/server/share/share-cards.js';
import {
  MAX_MEAN_WORDS_PER_SENTENCE,
  MAX_WORDS_PER_SENTENCE,
  wordCount,
} from '../../src/testing/plain-language.js';
import {
  MARKETING_DIRECTORY,
  QUOTING_TEMPLATE_FILE_NAME,
  TEMPLATE_FILE_NAMES,
} from '../render-marketing.js';
import { FOOTNOTE_MARK } from './checkable-text.js';
import { DIGEST_SOURCE_IDS } from './digest-answer.js';
import {
  collapseWhiteSpace,
  type KitTemplate,
  readKitFigures,
  readKitTemplates,
  readRepositoryFile,
  toKitTemplate,
} from './marketing-kit-files.js';
import {
  MARKETING_SOURCES,
  type MarketingSource,
  NO_CLAIM_MARK,
  PAGE_COUNT_SENTENCES,
  QUOTE_MARK,
} from './marketing-sources.js';
import { QUOTE_PLACEHOLDER_TEXT, renderTemplate } from './render-template.js';
import { findFirstPersonLines, findWordingProblems } from './wording-problems.js';

/** While sign-up is closed, as committed; only the FAQ changes with the switch. */
const KIT = readKitTemplates(false);
const KIT_WITH_SIGNUP_OPEN = readKitTemplates(true);
const FIGURES = readKitFigures();
const methodologyText = (isSignupOpen: boolean): string =>
  collapseWhiteSpace(toPlainText(methodologySections(isSignupOpen)));
const METHODOLOGY_TEXT = methodologyText(false);
const SOURCE_ENTRIES: readonly (readonly [string, MarketingSource])[] =
  Object.entries(MARKETING_SOURCES);
const kitSentences = KIT.flatMap(({ checkable }) => checkable.sentences);

const textOf = (name: string): (typeof KIT)[number] => {
  const found = KIT.find((file) => file.name === name);
  if (found === undefined) {
    throw new Error(`no template ${name}`);
  }
  return found;
};

/** Sentences that state no fact. A new one is a decision a reviewer sees here. */
const NO_CLAIM_SENTENCES = [
  'Automated tests do not find every barrier.',
  'Corrections are welcome.',
  'FOR IMMEDIATE RELEASE',
  'Please share the site with anyone who may find it useful.',
  'This note is for League of Women Voters chapters in Indiana.',
  'This note is for library staff who help people find public information.',
  'This note is for people who teach civics or government in Indiana.',
] as const;

/** Digits a template may type: names of standards and licenses, and the public example address. */
const TYPED_DIGITS = [
  'version 2.2',
  'version 3',
  '200 W Washington St, Indianapolis, IN 46204',
] as const;

/** The cards the social posts attach, by the name their alt-text heading uses. */
const ALT_TEXT_PAGE_TYPES = ['home', 'lookup', 'bill', 'vote', 'methodology'] as const;
const MAX_SHORT_POST_CHARACTERS = 280;
const MAX_ONE_PAGER_WORDS = 400;
const ALLOWED_DOMAINS = ['just-us.fyi', 'congress.gov'] as const;

/** The text without the repository's URL, the one place github.com and "just_us" may appear. */
const withoutRepositoryUrl = (text: string): string =>
  REPOSITORY_URL === null ? text : text.replaceAll(REPOSITORY_URL, '');

/** The distinct sentences marked `no-claim`, sorted, without the unfilled quote's placeholder. */
const noClaimSentences = (files: readonly KitTemplate[]): readonly string[] =>
  [
    ...new Set(
      files
        .flatMap(({ checkable }) => checkable.sentences)
        .filter(({ sourceIds }) => sourceIds.includes(NO_CLAIM_MARK))
        .map(({ text }) => text)
        .filter((text) => text !== QUOTE_PLACEHOLDER_TEXT),
    ),
  ].sort();

/** The sentences over the limit, as "count: sentence". */
const longSentences = ({ checkable }: KitTemplate): readonly string[] =>
  checkable.sentences
    .filter(({ text }) => wordCount(text) > MAX_WORDS_PER_SENTENCE)
    .map(({ text }) => `${wordCount(text)}: ${text}`);

it('the kit is the six templates, and no other Markdown but its README', () => {
  const markdownFiles = readdirSync(MARKETING_DIRECTORY).filter((name) => name.endsWith('.md'));
  expect([...markdownFiles].sort()).toEqual(['README.md', ...TEMPLATE_FILE_NAMES].sort());
});

describe('sources (AC1)', () => {
  it.each(KIT)('$name: every sentence has a known source', ({ name, checkable }) => {
    const reserved: readonly string[] =
      name === QUOTING_TEMPLATE_FILE_NAME ? [NO_CLAIM_MARK, QUOTE_MARK] : [NO_CLAIM_MARK];
    expect(checkable.sentences.length).toBeGreaterThan(0);
    for (const { text, sourceIds } of checkable.sentences) {
      expect(sourceIds.length, text).toBeGreaterThan(0);
      for (const id of sourceIds) {
        expect(reserved.includes(id) || Object.hasOwn(MARKETING_SOURCES, id), id).toBe(true);
      }
      if (sourceIds.some((id) => reserved.includes(id))) {
        expect(sourceIds, text).toHaveLength(1);
      }
    }
  });

  it('every registered source is used', () => {
    const used = new Set(
      [...KIT, ...KIT_WITH_SIGNUP_OPEN].flatMap(({ checkable }) =>
        checkable.sentences.flatMap(({ sourceIds }) => sourceIds),
      ),
    );
    expect(SOURCE_ENTRIES.map(([id]) => id).filter((id) => !used.has(id))).toEqual([]);
  });

  it.each(SOURCE_ENTRIES)('the quote pinned for %s is in its source today', (id, { evidence }) => {
    if (evidence.kind === 'methodology') {
      // The page a reader sees in each state holds every quote the kit cites in that state.
      expect(methodologyText(true).includes(evidence.quote), 'open').toBe(
        id !== DIGEST_SOURCE_IDS.closed,
      );
      expect(methodologyText(false).includes(evidence.quote), 'closed').toBe(
        id !== DIGEST_SOURCE_IDS.open,
      );
    } else if (evidence.kind === 'file') {
      expect(collapseWhiteSpace(readRepositoryFile(evidence.path))).toContain(evidence.quote);
    }
  });

  it('the sentences marked as stating no fact are exactly the listed ones', () => {
    expect(noClaimSentences(KIT)).toEqual([...NO_CLAIM_SENTENCES]);
  });
});

describe('neutrality and plain language (AC1, AC2)', () => {
  it.each(KIT)('$name: no forbidden claim, judgement word, idiom or British spelling', (file) => {
    expect(findWordingProblems(file.checkable)).toEqual([]);
  });

  it.each(KIT)('$name: sentences are short', (file) => {
    const counts = file.checkable.sentences.map(({ text }) => wordCount(text));
    expect(longSentences(file)).toEqual([]);
    const mean = counts.reduce((sum, words) => sum + words, 0) / counts.length;
    expect(mean).toBeLessThanOrEqual(MAX_MEAN_WORDS_PER_SENTENCE);
  });
});

describe('contact and domain (AC3)', () => {
  it.each(KIT)('$name: types no email address, and renders only the published one', (file) => {
    expect(file.template).not.toMatch(/@|mailto:/i);
    const addresses = file.filled.match(/[^\s@()[\]]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi) ?? [];
    expect([...new Set(addresses)].filter((found) => found !== CORRECTIONS_EMAIL_ADDRESS)).toEqual(
      [],
    );
  });

  it.each(KIT)(
    '$name: names no domain but the site, Congress.gov and the repository',
    ({ filled }) => {
      const domains = withoutRepositoryUrl(filled)
        .replaceAll(CORRECTIONS_EMAIL_ADDRESS, '')
        .match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi);
      const other = (domains ?? []).filter(
        (domain) => !ALLOWED_DOMAINS.some((allowed) => allowed === domain.toLowerCase()),
      );
      expect(other).toEqual([]);
    },
  );

  it('the reply time is the methodology page’s', () => {
    expect(kitSentences.map(({ text }) => text)).toContain(
      `The aim is to reply ${CORRECTIONS_REPLY_AIM}.`,
    );
  });
});

describe('strings and figures that would drift', () => {
  it.each(KIT)('$name: types no number outside the tokens', ({ template }) => {
    const prose = template
      .split('\n')
      .filter((line) => !line.startsWith('#'))
      .join('\n')
      .replace(/\{\{[^{}]*\}\}/g, '')
      .replace(FOOTNOTE_MARK, '');
    const untyped = TYPED_DIGITS.reduce((text, allowed) => text.replaceAll(allowed, ''), prose);
    expect(untyped.split('\n').filter((line) => /\d/.test(line))).toEqual([]);
  });

  it('the seat figures are the methodology page’s', () => {
    const { generalAssembly, congress } = FIGURES.seats;
    expect(METHODOLOGY_TEXT).toContain(
      `It covers the ${generalAssembly} members of the Indiana General Assembly`,
    );
    expect(METHODOLOGY_TEXT).toContain(`Indiana's ${congress} members of Congress`);
  });

  it('says where the code is, at the URL the methodology page links', () => {
    expect(REPOSITORY_URL).not.toBeNull();
    expect(kitSentences.map(({ text }) => text)).toContain(`The code is at ${REPOSITORY_URL}.`);
  });

  it('every file renders for review, and publishing is never blocked by an unknown mark', () => {
    for (const { name, template } of KIT) {
      const base = {
        template,
        figures: FIGURES,
        contact: CORRECTIONS_EMAIL_ADDRESS,
        today: FIGURES.reading.takenOn,
        allowsQuotes: name === QUOTING_TEMPLATE_FILE_NAME,
      };
      expect(renderTemplate({ ...base, mode: 'review' }).ok, name).toBe(true);
      const published = renderTemplate({ ...base, mode: 'publish' });
      if (published.ok) {
        expect(published.value, name).not.toMatch(/\[\^|\{\{/);
      } else {
        const kinds = published.error.map(({ kind }) => kind);
        expect(kinds, name).not.toContain('unknown-token');
        expect(kinds, name).not.toContain('unknown-source');
      }
    }
  });
});

describe('wording decisions', () => {
  it.each(KIT)(
    '$name: writes the name one way, says "legislators", and has no first person',
    (file) => {
      for (const line of file.checkable.allLines) {
        expect(line).not.toMatch(/lawmaker/i);
        expect(withoutRepositoryUrl(line)).not.toMatch(/just_us|Just Us|Just us|JUST US|e-mail/);
      }
      expect(findFirstPersonLines(file.checkable)).toEqual([]);
    },
  );

  it.each([
    [
      'open',
      KIT_WITH_SIGNUP_OPEN,
      'Readers can ask for an email digest after they look up their legislators.',
    ],
    ['closed', KIT, 'An email digest is planned but is not available yet.'],
  ] as const)(
    'sign-up %s: mentions the email digest once in the whole kit, without a date',
    (_name, kit, sentence) => {
      const mentions = kit
        .flatMap(({ checkable }) => checkable.sentences)
        .filter(({ text }) => /\bemail digest\b/i.test(text));
      expect(mentions.map(({ text }) => text)).toEqual([sentence]);
      expect(kit.flatMap((file) => findWordingProblems(file.checkable))).toEqual([]);
    },
  );

  it('the switch changes the FAQ and nothing else', () => {
    const changed = KIT.filter(
      ({ filled }, index) => filled !== KIT_WITH_SIGNUP_OPEN[index]?.filled,
    );
    expect(changed.map(({ name }) => name)).toEqual(['faq.md']);
  });

  it('states page counting in the pinned privacy sentences, always both, and in no other words', () => {
    const inPinnedForm = (text: string): string => text.replace(/^just us (?=counts|uses)/, 'It ');
    for (const { name, checkable } of KIT) {
      const about = checkable.sentences
        .filter(
          ({ text, sourceIds }) =>
            sourceIds.includes('page-counts') || /page views|cookies|IP addresses/i.test(text),
        )
        .map(({ text }) => inPinnedForm(text));
      expect([...new Set(about)].sort(), name).toEqual([...PAGE_COUNT_SENTENCES].sort());
    }
  });

  it('each image alt text is what the site gives that card', () => {
    const altTexts = [
      ...textOf('social-posts.md').filled.matchAll(/^### Image alt text: (.+) card\n\n(.+)$/gm),
    ].map((match) => [match[1], (match[2] ?? '').replace(FOOTNOTE_MARK, '')]);
    expect(altTexts).toHaveLength(8);
    for (const [cardName, altText] of altTexts) {
      const pageType = ALT_TEXT_PAGE_TYPES.find((candidate) => candidate === cardName);
      if (pageType === undefined) {
        throw new Error(`no share card named ${cardName}`);
      }
      expect(altText).toBe(shareImageAlt(pageType, SHARE_CARDS[pageType].label));
    }
  });

  it('short social posts fit their networks', () => {
    const posts = [
      ...textOf('social-posts.md').filled.matchAll(
        /^### X, Bluesky, Mastodon\n\n([\s\S]*?)(?=\n\n#)/gm,
      ),
    ].map((match) => (match[1] ?? '').replace(FOOTNOTE_MARK, ''));
    expect(posts).toHaveLength(8);
    expect(posts.filter((post) => post.length > MAX_SHORT_POST_CHARACTERS)).toEqual([]);
  });

  it('the one-pager fits one printed page', () => {
    const words = textOf('one-pager.md').checkable.allLines.reduce(
      (sum, line) => sum + wordCount(line),
      0,
    );
    expect(words).toBeLessThanOrEqual(MAX_ONE_PAGER_WORDS);
  });
});

describe('a filled press quote', () => {
  const press = textOf(QUOTING_TEMPLATE_FILE_NAME).template;
  const withQuote = (paragraph: string): KitTemplate =>
    toKitTemplate(
      QUOTING_TEMPLATE_FILE_NAME,
      press.replace(/^\{\{quote\}\}.*$/m, () => paragraph),
    );
  const FILLED =
    '“I built this so people can look up a vote.”[^quote] “We all have five legislators in the U.S. Congress and the Statehouse.”[^quote]';

  // Skipped once the placeholder is filled or deleted: the checks above then read the real text.
  const itWhileUnfilled = it.skipIf(!press.includes('{{quote}}'));

  itWhileUnfilled('may speak in the first person and needs no source', () => {
    const filled = withQuote(FILLED);
    const quoted = filled.checkable.sentences.filter((s) => s.sourceIds.includes(QUOTE_MARK));
    expect(quoted).toHaveLength(2);
    expect(findFirstPersonLines(filled.checkable)).toEqual([]);
    expect(findWordingProblems(filled.checkable)).toEqual([]);
    expect(longSentences(filled)).toEqual([]);
    const others = KIT.filter(({ name }) => name !== QUOTING_TEMPLATE_FILE_NAME);
    expect(noClaimSentences([...others, filled])).toEqual([...NO_CLAIM_SENTENCES]);
  });

  itWhileUnfilled('still faces the word, claim and length checks', () => {
    const problems = (quote: string): readonly string[] =>
      findWordingProblems(withQuote(quote).checkable);
    expect(problems('“This is the best site.”[^quote]')).toHaveLength(1);
    expect(problems('“I wrote about H.R. 1.”[^quote]')).toHaveLength(1);
    const words = 'word '.repeat(MAX_WORDS_PER_SENTENCE);
    expect(longSentences(withQuote(`“I ${words}end.”[^quote]`))).toHaveLength(1);
  });

  itWhileUnfilled('does not excuse the first person outside the quote', () => {
    const { checkable } = withQuote(`${FILLED} We said so.[^operator]`);
    expect(findFirstPersonLines(checkable)).toEqual(['We said so.']);
  });
});
