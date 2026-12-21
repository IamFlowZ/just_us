/**
 * The methodology copy (M2-03 §8): plain language (T2), neutral (T3), privacy claims pinned (T4),
 * links to official sources only in allowed shapes (T5), and the placeholder registry closed (T6).
 */
import { describe, expect, it } from 'vitest';
import { LOOKUP_LOG_KEYS } from '../lookup/lookup-log.js';
import { LOOKUP_FORM_PATH, LOOKUP_RESULTS_PATH } from '../lookup/lookup-paths.js';
import { LEGISLATOR_INDEX_PATH, METHODOLOGY_PATH } from '../site-routes.js';
import {
  listLinks,
  listPlaceholders,
  METHODOLOGY_SECTION_IDS,
  type MethodologySection,
  toPlainText,
} from './methodology-content.js';
import {
  LOG_ENVELOPE_DISCLOSURE,
  LOOKUP_LOG_DISCLOSURE,
  METHODOLOGY_DESCRIPTION,
  METHODOLOGY_INTRO,
  METHODOLOGY_PAGE_TITLE,
  METHODOLOGY_SECTIONS,
  NO_ACCOUNTS_SENTENCE,
  NO_COOKIES_SENTENCE,
} from './methodology-copy.js';
import { METHODOLOGY_PLACEHOLDERS } from './methodology-placeholders.js';

const MAX_WORDS_PER_SENTENCE = 25;
const MAX_MEAN_WORDS_PER_SENTENCE = 16;
const BANNED_IDIOMS = [
  'on the record',
  'fall through the cracks',
  'at a glance',
  'in a nutshell',
] as const;
/** T3. "only", "just" and "still" are allowed here: "Indiana only" and the site name are descriptive. */
const JUDGEMENT_WORDS =
  /\b(controversial|landmark|historic|radical|extreme|partisan|bipartisan|good|bad|great|terrible|best|worst|unfortunately|fortunately|should|must|unbiased|objective|trustworthy|trusted|conservative|liberal|progressive|corrupt)\b/i;
/** Site paths the copy may link (T5): the paths site-routes.ts and lookup-paths.ts export. */
const KNOWN_SITE_PATHS: ReadonlySet<string> = new Set([
  '/',
  LEGISLATOR_INDEX_PATH,
  METHODOLOGY_PATH,
  LOOKUP_FORM_PATH,
  LOOKUP_RESULTS_PATH,
]);
const OFFICIAL_SOURCE_HOSTS = [
  'www.congress.gov',
  'www.senate.gov',
  'openstates.org',
  'iga.in.gov',
  'geocoding.geo.census.gov',
] as const;

/** Abbreviations whose full stop does not end a sentence, replaced before splitting. */
const ABBREVIATIONS = [['U.S.', 'US']] as const;

/** Sentences of plain text: split at . ! ? (optionally inside a closing quote) followed by space. */
function sentencesOf(text: string): readonly string[] {
  const protectedText = ABBREVIATIONS.reduce(
    (current, [abbreviation, replacement]) => current.replaceAll(abbreviation, replacement),
    text,
  );
  return protectedText
    .split('\n')
    .flatMap((line) => line.split(/(?<=[.!?]["”]?)\s+/))
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
}

function wordCount(sentence: string): number {
  return sentence.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

function sectionText(id: MethodologySection['id']): string {
  const section = METHODOLOGY_SECTIONS.find((candidate) => candidate.id === id);
  if (section === undefined) {
    throw new Error(`no section ${id}`);
  }
  return toPlainText([section]);
}

/** Every heading's text is a line too, but headings carry no full stop, so each is one "sentence". */
const PAGE_TEXT = [
  METHODOLOGY_PAGE_TITLE,
  METHODOLOGY_DESCRIPTION,
  METHODOLOGY_INTRO,
  toPlainText(METHODOLOGY_SECTIONS),
].join('\n');

describe('methodology copy: structure', () => {
  it('has one section per id, in METHODOLOGY_SECTION_IDS order', () => {
    expect(METHODOLOGY_SECTIONS.map((section) => section.id)).toEqual([...METHODOLOGY_SECTION_IDS]);
  });

  it('gives every section a heading and at least one block', () => {
    for (const section of METHODOLOGY_SECTIONS) {
      expect(section.heading.trim(), section.id).not.toBe('');
      expect(section.blocks.length, section.id).toBeGreaterThan(0);
    }
  });
});

describe('methodology copy: plain language (T2)', () => {
  const sentences = sentencesOf(PAGE_TEXT);

  it(`has no sentence over ${MAX_WORDS_PER_SENTENCE} words`, () => {
    const long = sentences.filter((sentence) => wordCount(sentence) > MAX_WORDS_PER_SENTENCE);
    expect(long.map((sentence) => `${wordCount(sentence)}: ${sentence}`)).toEqual([]);
  });

  it(`averages ${MAX_MEAN_WORDS_PER_SENTENCE} words a sentence or fewer`, () => {
    const total = sentences.reduce((sum, sentence) => sum + wordCount(sentence), 0);
    expect(total / sentences.length).toBeLessThanOrEqual(MAX_MEAN_WORDS_PER_SENTENCE);
  });

  it('uses no banned idiom', () => {
    for (const idiom of BANNED_IDIOMS) {
      expect(PAGE_TEXT.toLowerCase(), idiom).not.toContain(idiom);
    }
  });

  it('splits sentences as a reader would (the splitter itself)', () => {
    expect(sentencesOf('We check the U.S. Senate. It says "Done." Then it ends')).toEqual([
      'We check the US Senate.',
      'It says "Done."',
      'Then it ends',
    ]);
    expect(wordCount('Yes, "Nay" as No — and 11 members.')).toBe(7);
  });
});

describe('methodology copy: neutrality (T3)', () => {
  it('uses no word that judges', () => {
    const judging = sentencesOf(PAGE_TEXT).filter((sentence) => JUDGEMENT_WORDS.test(sentence));
    expect(judging).toEqual([]);
  });

  it('the scan catches a judging word (the pattern itself)', () => {
    expect(JUDGEMENT_WORDS.test('A landmark bill.')).toBe(true);
    expect(JUDGEMENT_WORDS.test('Indiana only.')).toBe(false);
  });
});

describe('methodology copy: privacy claims (T4)', () => {
  const privacy = sectionText('privacy');
  const privacySentences = sentencesOf(privacy);

  it('says the address is not saved and names the Census Geocoder as the one recipient', () => {
    expect(privacy).toContain('We never store your address or write it in a log.');
    expect(privacy).toContain(
      "Our server sends your address to one place: the U.S. Census Bureau's Geocoder.",
    );
  });

  it('says there are no accounts and no sign-ups, and mentions email only there', () => {
    expect(privacy).toContain(NO_ACCOUNTS_SENTENCE);
    const emailSentences = privacySentences.filter((sentence) => /\be-?mail\b/i.test(sentence));
    expect(emailSentences).toEqual(['We do not ask for your name or your email address.']);
  });

  it('never says an address, ZIP code, coordinate or IP address is kept', () => {
    const keeping = /\b(keep|keeps|kept|save|saves|saved|store|stores|stored|record|records)\b/i;
    const location = /\b(address|addresses|ZIP|coordinates?|IP)\b/i;
    const negated = /\b(not|never|no)\b/i;
    const claims = privacySentences.filter(
      (sentence) => keeping.test(sentence) && location.test(sentence) && !negated.test(sentence),
    );
    expect(claims).toEqual([]);
  });

  it('names everything the lookup log line records, derived from LOOKUP_LOG_KEYS (review D1)', () => {
    for (const key of LOOKUP_LOG_KEYS) {
      expect(privacy, key).toContain(LOOKUP_LOG_DISCLOSURE[key]);
    }
    expect(privacy).toContain(
      'It never records your address, your IP address, or anything else about you.',
    );
    for (const phrase of Object.values(LOG_ENVELOPE_DISCLOSURE)) {
      expect(privacy, phrase).toContain(phrase);
    }
    expect(privacy).toContain('It records when it happened,');
    expect(privacy).toContain('fails and is retried');
    expect(privacy).toContain(
      'That line names the Census service it called, without your address.',
    );
    // The withdrawn claim: district numbers are logged, so the copy must not say they are discarded.
    expect(privacy).not.toMatch(/only while we build|then they are gone/i);
  });

  it('describes the rate-limit count truthfully: lazily removed, memory only (review MAJOR 1)', () => {
    expect(privacy).not.toMatch(/erased within/i);
    expect(privacy).toContain('Ten minutes after your last lookup, the count no longer applies.');
    expect(privacy).toContain(
      'It is removed at the next lookup by anyone, or when the server restarts.',
    );
    expect(privacy).toContain("It never leaves the server's memory.");
  });

  it('uses American spelling in public copy', () => {
    expect(PAGE_TEXT).not.toMatch(/licence|labelled|organisation/i);
  });

  it('makes the cookie claim (pinned by the no-Set-Cookie tests, T9)', () => {
    // NO_COOKIES_SENTENCE stays only while lookup-response.test.ts and
    // lookup-route.integration.test.ts prove that nothing sets a cookie.
    expect(privacy).toContain(NO_COOKIES_SENTENCE);
  });
});

describe('methodology copy: links (T5)', () => {
  const links = listLinks(METHODOLOGY_SECTIONS);

  it('links only https URLs or known site paths', () => {
    for (const { href } of links) {
      const allowed = href.startsWith('https://') ? URL.canParse(href) : KNOWN_SITE_PATHS.has(href);
      expect(allowed, href).toBe(true);
    }
  });

  it("links each official source's home page", () => {
    const hosts = links.flatMap(({ href }) =>
      href.startsWith('https://') ? [new URL(href).host] : [],
    );
    for (const host of OFFICIAL_SOURCE_HOSTS) {
      expect(hosts, host).toContain(host);
    }
  });

  it('does not link GovInfo, which the site does not contact today (V3)', () => {
    expect(links.filter(({ href }) => /govinfo\.gov/i.test(href))).toEqual([]);
    expect(PAGE_TEXT).not.toMatch(/govinfo/i);
  });

  it('gives every link visible text', () => {
    for (const { text, href } of links) {
      expect(text.trim(), href).not.toBe('');
    }
  });
});

describe('methodology copy: placeholders (T6)', () => {
  it('uses every registered placeholder and no other', () => {
    expect([...new Set(listPlaceholders(METHODOLOGY_SECTIONS))].toSorted()).toEqual(
      Object.keys(METHODOLOGY_PLACEHOLDERS).toSorted(),
    );
  });
});
