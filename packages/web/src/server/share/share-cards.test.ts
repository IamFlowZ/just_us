/** The card labels, alt text and colours (M2-29 T2, T15, T16). */
import { converter, formatHex } from 'culori';
import { describe, expect, it } from 'vitest';
import { DARK_TOKENS, LIGHT_TOKENS } from '../../design/design-tokens.js';
import {
  BANNED_IDIOMS,
  BRITISH_SPELLINGS,
  JUDGEMENT_WORDS,
  sentencesOverLimit,
} from '../../testing/plain-language.js';
import { fitsDocumentTitle } from '../document-title.js';
import { HOME_PAGE_DESCRIPTION, HOME_PAGE_TITLE } from '../home-page-copy.js';
import { PAGE_TYPE_NAMES } from '../page-types.js';
import {
  SHARE_CARDS,
  SHARE_COLOURS,
  SHARE_IMAGE_REVISION,
  shareImageAlt,
  shareImagePath,
} from './share-cards.js';

describe('share cards', () => {
  it('has the approved label for every page type (gate 1)', () => {
    expect(
      Object.fromEntries(PAGE_TYPE_NAMES.map((name) => [name, SHARE_CARDS[name].label])),
    ).toEqual({
      home: 'What your Indiana legislators did',
      notFound: 'Page not found',
      lookup: 'Find your legislators',
      legislatorIndex: 'Indiana legislators by chamber',
      methodology: 'How this site works',
      policyDocument: 'A document about this site',
      legislator: 'An Indiana legislator',
      bill: 'A bill',
      vote: 'A vote',
    });
  });

  it('names one image file per page type, with the revision in its URL', () => {
    const paths = PAGE_TYPE_NAMES.map(shareImagePath);
    expect(new Set(paths).size).toBe(PAGE_TYPE_NAMES.length);
    expect(shareImagePath('bill')).toBe(`/share/bill-v${SHARE_IMAGE_REVISION}.png`);
    for (const path of paths) {
      expect(path).toMatch(/^\/share\/[a-z]+(?:-[a-z]+)*-v\d+\.png$/);
    }
  });
});

describe('shareImageAlt', () => {
  it('says what the image shows, then names the page', () => {
    expect(shareImageAlt('legislator', 'Todd Young, U.S. Senator')).toBe(
      'just us. An Indiana legislator. Page: Todd Young, U.S. Senator.',
    );
  });

  it('leaves the page out when its title is the label', () => {
    expect(shareImageAlt('home', HOME_PAGE_TITLE)).toBe(
      'just us. What your Indiana legislators did.',
    );
    expect(shareImageAlt('notFound', 'Page not found')).toBe('just us. Page not found.');
  });

  it('adds no second full stop to a title that ends with one', () => {
    expect(shareImageAlt('vote', 'Point of Order Well Taken.')).toBe(
      'just us. A vote. Page: Point of Order Well Taken.',
    );
  });
});

describe('SHARE_COLOURS', () => {
  it('equal the design tokens they are written out from', () => {
    expect(SHARE_COLOURS).toEqual({
      paper: formatHex(LIGHT_TOKENS.background),
      ink: formatHex(LIGHT_TOKENS.foreground),
      mutedInk: formatHex(LIGHT_TOKENS['muted-foreground']),
      darkPaper: formatHex(DARK_TOKENS.background),
    });
  });

  it.each(Object.entries(SHARE_COLOURS))(
    '%s is neutral, so a greyscale PNG loses nothing',
    (_name, hex) => {
      const rgb = converter('rgb')(hex);
      expect(rgb?.r).toBe(rgb?.g);
      expect(rgb?.g).toBe(rgb?.b);
    },
  );
});

describe('the public copy of the cards and the home page (T16)', () => {
  const copy = [
    ...PAGE_TYPE_NAMES.map((name) => SHARE_CARDS[name].label),
    HOME_PAGE_TITLE,
    HOME_PAGE_DESCRIPTION,
  ];

  it.each(copy)('is plain and neutral: %s', (text) => {
    expect(sentencesOverLimit(text)).toEqual([]);
    expect(text).not.toMatch(JUDGEMENT_WORDS);
    expect(text).not.toMatch(BRITISH_SPELLINGS);
    expect(text).not.toMatch(/lawmaker/i);
    for (const idiom of BANNED_IDIOMS) {
      expect(text.toLowerCase()).not.toContain(idiom);
    }
  });

  it('fits a title and a search result', () => {
    expect(fitsDocumentTitle(HOME_PAGE_TITLE)).toBe(true);
    expect(HOME_PAGE_DESCRIPTION.length).toBeLessThanOrEqual(160);
  });
});
