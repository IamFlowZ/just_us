/**
 * The methodology copy (M2-03 §8): plain language (T2), neutral (T3), privacy claims pinned (T4),
 * links to official sources only in allowed shapes (T5), and the facts filled on 2026-12-21 (no
 * placeholder left, the repository sentence tied to REPOSITORY_URL).
 */
import { DISTRICTS_PER_SUBSCRIBER } from '@just-us/db';
import { UNCONFIRMED_SUBSCRIBER_LIFETIME_DAYS } from '@just-us/mail';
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
  wordCount,
} from '../../testing/plain-language.js';
import { LOOKUP_LOG_KEYS } from '../lookup/lookup-log.js';
import { LOOKUP_FORM_PATH, LOOKUP_RESULTS_PATH } from '../lookup/lookup-paths.js';
import {
  CONTRIBUTOR_LICENSE_AGREEMENT_PATH,
  LEGISLATOR_INDEX_PATH,
  METHODOLOGY_PATH,
  TRADEMARK_POLICY_PATH,
} from '../site-routes.js';
import { SUBSCRIBE_LOG_KEYS } from '../subscribe/subscribe-log.js';
import {
  listLinks,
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
  methodologySections,
  NO_ACCOUNTS_SENTENCE,
  NO_COOKIES_SENTENCE,
  NO_SIGNUP_YET_SENTENCES,
  PAGE_COUNT_SENTENCES,
  REPOSITORY_NOT_PUBLISHED_SENTENCE,
  REPOSITORY_RIGHTS_ONCE_PUBLISHED_SENTENCE,
  REPOSITORY_RIGHTS_SENTENCE,
  REPOSITORY_URL,
  repositoryParagraph,
  SUBSCRIBE_LOG_DISCLOSURE,
} from './methodology-copy.js';
import { PLACEHOLDER_MARKER } from './methodology-placeholders.js';
import {
  CORRECTIONS_EMAIL_ADDRESS,
  CORRECTIONS_EMAIL_HREF,
  CORRECTIONS_REPLY_AIM,
  OPERATOR_NAME,
} from './site-operator.js';

/** Site paths the copy may link (T5): the paths site-routes.ts and lookup-paths.ts export. */
const KNOWN_SITE_PATHS: ReadonlySet<string> = new Set([
  '/',
  LEGISLATOR_INDEX_PATH,
  METHODOLOGY_PATH,
  CONTRIBUTOR_LICENSE_AGREEMENT_PATH,
  TRADEMARK_POLICY_PATH,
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

/** With sign-up open, which has every section; the closed page is compared with it below. */
const METHODOLOGY_SECTIONS = methodologySections(true);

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
    expect(sentencesOverLimit(PAGE_TEXT)).toEqual([]);
  });

  it(`averages ${MAX_MEAN_WORDS_PER_SENTENCE} words a sentence or fewer`, () => {
    expect(sentences.length).toBeGreaterThan(0);
    expect(meanWordsPerSentence(PAGE_TEXT)).toBeLessThanOrEqual(MAX_MEAN_WORDS_PER_SENTENCE);
  });

  it('keeps the sentences that carry the facts filled on 2026-12-21 at 20 words or fewer', () => {
    const filled = sentencesOf(
      [sectionText('who-runs-this'), sectionText('open-source'), sectionText('accuracy')].join(
        '\n',
      ),
    ).filter(
      (sentence) =>
        sentence.includes(OPERATOR_NAME) ||
        sentence.includes(CORRECTIONS_EMAIL_ADDRESS) ||
        sentence.includes(CORRECTIONS_REPLY_AIM) ||
        sentence.includes('The code is at') ||
        /contributor license agreement|trademark and fork policy/.test(sentence),
    );
    expect(filled.length).toBeGreaterThan(0);
    expect(filled.filter((sentence) => wordCount(sentence) > 20)).toEqual([]);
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
    expect(privacy).toContain('We never store your street address or write it in a log.');
    expect(privacy).toContain(
      "Our server sends your street address to one place: the U.S. Census Bureau's Geocoder.",
    );
  });

  it('says there are no accounts, and mentions email only to say it is optional', () => {
    expect(privacy).toContain(NO_ACCOUNTS_SENTENCE);
    const emailSentences = privacySentences.filter((sentence) => /\be-?mail\b/i.test(sentence));
    expect(emailSentences).toEqual([
      'We ask for your email address only if you want our email digest.',
    ]);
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
    expect(PAGE_TEXT).not.toMatch(BRITISH_SPELLINGS);
  });

  it('makes the cookie claim (pinned by the no-Set-Cookie tests, T9)', () => {
    // NO_COOKIES_SENTENCE stays only while lookup-response.test.ts and
    // lookup-route.integration.test.ts prove that nothing sets a cookie.
    expect(privacy).toContain(NO_COOKIES_SENTENCE);
  });

  it('describes the page counts, and makes none of the claims they replaced (M2-25)', () => {
    expect(privacy).toContain(PAGE_COUNT_SENTENCES);
    expect(PAGE_TEXT).not.toMatch(/does not log visits|no analytics/i);
    // Bots cannot be told apart, so the page never says it counts visitors.
    expect(PAGE_TEXT).not.toMatch(/visitors/i);
  });
});

describe('methodology copy: the email digest (M4-01 §7.3)', () => {
  const digest = sectionText('email-digest');

  it('is the approved text', () => {
    const contact = CORRECTIONS_EMAIL_ADDRESS;
    expect(digest).toBe(
      [
        'What happens to your email address',
        'After you look up your lawmakers, you can ask for an email digest about them. We then store your email address and the four districts your lawmakers represent.',
        'We also store the dates you asked, confirmed, and stopped, and a record of each email we sent you. We do not store your name, your street address, or your ZIP code with them.',
        'First we send one email with a link to confirm. If you do not confirm, we delete your email address about a week later.',
        'A company called Postmark delivers our email. It receives your email address and a copy of each email, and it keeps them for 45 days. It keeps a longer list of addresses that bounced, reported spam, or stopped our email through its link. We do not sell your email address. We share it with no one but Postmark.',
        'We do not track whether you open an email or click a link in it.',
        'Every email has a link to stop. You do not need to log in. We stop at once, and we keep your address marked as stopped. If an email to you bounces or is reported as spam, we keep your address so that we do not write to it again.',
        `To have your email address deleted, write to ${contact}. We aim to delete it within two weeks. Copies in our backups are gone about ten weeks after that.`,
        'Our server writes a log line when you sign up, confirm, or stop. It records what happened, whether it worked, and when. It never records your email address.',
      ].join('\n'),
    );
  });

  it('names a street address or a ZIP code only to say we do not store it', () => {
    const naming = sentencesOf(digest).filter((sentence) =>
      /street address|\bZIP\b|coordinate|\bIP\b/i.test(sentence),
    );
    expect(naming).toEqual([
      'We do not store your name, your street address, or your ZIP code with them.',
    ]);
  });

  it('names everything the sign-up log line records', () => {
    for (const key of SUBSCRIBE_LOG_KEYS) {
      expect(digest, key).toContain(SUBSCRIBE_LOG_DISCLOSURE[key]);
    }
  });

  it('says what the code does: four districts, and unconfirmed addresses deleted after a week', () => {
    expect(DISTRICTS_PER_SUBSCRIBER).toBe(4);
    expect(UNCONFIRMED_SUBSCRIBER_LIFETIME_DAYS).toBe(7);
  });
});

describe('methodology copy: while the digest sign-up is closed (DIGEST_SIGNUP_OPEN)', () => {
  const closed = methodologySections(false);
  const closedText = toPlainText(closed);

  it('says the digest is not available yet, and has no section about email addresses', () => {
    expect(NO_SIGNUP_YET_SENTENCES).toBe(
      'There are no accounts. We do not ask for your name or your email address. An email digest is planned but is not available yet.',
    );
    expect(closedText).toContain(NO_SIGNUP_YET_SENTENCES);
    expect(closedText).not.toContain(NO_ACCOUNTS_SENTENCE);
    expect(closed.map(({ id }) => id)).toEqual(
      METHODOLOGY_SECTION_IDS.filter((id) => id !== 'email-digest'),
    );
    expect(closedText).not.toMatch(/Postmark|sign up|unsubscribe/i);
  });

  it('differs from the open page in nothing else, and the open page does not say "not available"', () => {
    const openWithoutDigest = toPlainText(
      METHODOLOGY_SECTIONS.filter(({ id }) => id !== 'email-digest'),
    );
    expect(closedText).toBe(
      openWithoutDigest.replace(NO_ACCOUNTS_SENTENCE, NO_SIGNUP_YET_SENTENCES),
    );
    expect(PAGE_TEXT).not.toMatch(/not available yet/);
  });

  it('is as plain', () => {
    expect(sentencesOverLimit(closedText)).toEqual([]);
    expect(meanWordsPerSentence(closedText)).toBeLessThanOrEqual(MAX_MEAN_WORDS_PER_SENTENCE);
  });
});

describe('methodology copy: links (T5)', () => {
  const links = listLinks(METHODOLOGY_SECTIONS);

  it('links only https URLs, known site paths, or the corrections mailto address', () => {
    for (const { href } of links) {
      const allowed = href.startsWith('https://')
        ? URL.canParse(href)
        : href.startsWith('mailto:')
          ? href === CORRECTIONS_EMAIL_HREF
          : KNOWN_SITE_PATHS.has(href);
      expect(allowed, href).toBe(true);
    }
  });

  it('links the contributor license agreement and the trademark policy pages', () => {
    const hrefs = links.map(({ href }) => href);
    expect(hrefs).toContain(CONTRIBUTOR_LICENSE_AGREEMENT_PATH);
    expect(hrefs).toContain(TRADEMARK_POLICY_PATH);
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

describe('methodology copy: the facts filled on 2026-12-21', () => {
  it('carries no placeholder marker anywhere', () => {
    expect(PAGE_TEXT).not.toContain(PLACEHOLDER_MARKER);
    expect(PAGE_TEXT).not.toMatch(/placeholder:/i);
  });

  it('names who runs the site, its status and its funding, and states no ties', () => {
    const who = sectionText('who-runs-this');
    expect(who).toContain(
      'One person built this site and runs it: Dakota Lewallen, a software engineer.',
    );
    expect(who).toContain('It is a personal project.');
    expect(who).toContain(
      'The site is not connected to any political party, campaign, or lawmaker.',
    );
    expect(who).toContain('No employer has a part in it.');
    expect(who).toContain('It is not a company or a nonprofit.');
    expect(who).toContain('takes no money from anyone else');
  });

  it('gives the corrections address as a mailto link and the reply time as an aim', () => {
    const corrections = listLinks(METHODOLOGY_SECTIONS).filter(({ href }) =>
      href.startsWith('mailto:'),
    );
    // Twice: to have an email address deleted (M4-01), and to report an error.
    const contact = { kind: 'link', text: CORRECTIONS_EMAIL_ADDRESS, href: CORRECTIONS_EMAIL_HREF };
    expect(corrections).toEqual([contact, contact]);
    expect(sectionText('accuracy')).toContain('We aim to reply within two weeks.');
  });

  it('names Dakota Lewallen as the holder of the license rights and the name', () => {
    const openSource = sectionText('open-source');
    expect(openSource).toContain('It lets Dakota Lewallen change the license later.');
    expect(openSource).toContain('The names "just_us" and "just us" belong to Dakota Lewallen.');
  });
});

describe('methodology copy: where "In this seat since" comes from (M2-23)', () => {
  it('says "In this seat since" is the earliest unbroken date and that a lawmaker may have served longer (M2-23)', () => {
    const accuracy = sectionText('accuracy');
    expect(accuracy).toContain(
      '"In this seat since" is the earliest date our records show a lawmaker in that seat without a break.',
    );
    expect(accuracy).not.toContain('the start of the current term we hold');
    expect(accuracy).toContain('the date Open States lists');
    expect(accuracy).toContain(
      'Open States may list only the latest part of a longer time in the seat.',
    );
    expect(accuracy).toContain('first day of a two-year Congress');
    expect(accuracy).toContain('A lawmaker may have served longer.');
    expect(accuracy).not.toContain('"In this seat since" is the earliest date in our records.');
  });
});

describe('methodology copy: M2-23 design 3.3 verbatim', () => {
  it('the accuracy list carries the designed seat-date item exactly', () => {
    expect(sectionText('accuracy')).toContain(
      '"In this seat since" is the earliest date our records show a lawmaker in that seat without a break. For Indiana lawmakers, it is the date Open States lists, or the day our records of them begin. Open States may list only the latest part of a longer time in the seat. For members of Congress, it is the first day of a two-year Congress in our records. A lawmaker may have served longer.',
    );
  });
});

describe('methodology copy: the repository sentence', () => {
  it('says where the code is and links it (public since 2026-12-28)', () => {
    expect(REPOSITORY_URL).toBe('https://github.com/IamFlowZ/just_us');
    const openSource = sectionText('open-source');
    expect(openSource).toContain(
      `${REPOSITORY_RIGHTS_SENTENCE} The code is at https://github.com/IamFlowZ/just_us.`,
    );
    expect(listLinks(METHODOLOGY_SECTIONS)).toContainEqual({
      kind: 'link',
      text: REPOSITORY_URL,
      href: REPOSITORY_URL,
    });
    expect(PAGE_TEXT).not.toContain(REPOSITORY_NOT_PUBLISHED_SENTENCE);
    expect(PAGE_TEXT).not.toContain(REPOSITORY_RIGHTS_ONCE_PUBLISHED_SENTENCE);
  });

  it('builds both forms of the paragraph (repositoryParagraph)', () => {
    expect(repositoryParagraph(null)).toEqual({
      kind: 'paragraph',
      parts: [
        'Once it is published, anyone may read it, copy it, and run their own version. The code is not published yet. A link will appear here when it is.',
      ],
    });
    const published = repositoryParagraph('https://example.org/just-us');
    expect(published).toEqual({
      kind: 'paragraph',
      parts: [
        'Anyone may read it, copy it, and run their own version. The code is at ',
        { kind: 'link', text: 'https://example.org/just-us', href: 'https://example.org/just-us' },
        '.',
      ],
    });
    expect(toPlainText([{ id: 'open-source', heading: 'H', blocks: [published] }])).not.toContain(
      'not published yet',
    );
  });
});
