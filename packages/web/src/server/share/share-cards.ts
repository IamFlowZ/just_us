/**
 * What each page type's link preview shows (M2-29 §3.1): the card image's label, file name and alt
 * text, the page's `og:type`, and the neutral colours the images use. Labels describe and never judge.
 * The base layout imports this, so it must stay free of the image renderer (sharp, fontkitten). Pure.
 */
import { SITE_NAME } from '../document-title.js';
import type { PageTypeName } from '../page-types.js';
import { endSentence } from '../vote-page/vote-totals.js';

export const OPEN_GRAPH_TYPES = { website: 'website', article: 'article' } as const;
export type OpenGraphType = (typeof OPEN_GRAPH_TYPES)[keyof typeof OPEN_GRAPH_TYPES];

export interface ShareCard {
  /** The one line under the wordmark. */
  readonly label: string;
  /** Kebab-case file name part. */
  readonly fileStem: string;
  readonly openGraphType: OpenGraphType;
}

/** `satisfies` makes a new PAGE_TYPES row a compile error until it has a card. */
export const SHARE_CARDS = {
  home: {
    label: 'What your Indiana legislators did',
    fileStem: 'home',
    openGraphType: OPEN_GRAPH_TYPES.website,
  },
  lookup: {
    label: 'Find your legislators',
    fileStem: 'lookup',
    openGraphType: OPEN_GRAPH_TYPES.website,
  },
  legislatorIndex: {
    label: 'Indiana legislators by chamber',
    fileStem: 'legislators',
    openGraphType: OPEN_GRAPH_TYPES.website,
  },
  legislator: {
    label: 'An Indiana legislator',
    fileStem: 'legislator',
    openGraphType: OPEN_GRAPH_TYPES.article,
  },
  bill: { label: 'A bill', fileStem: 'bill', openGraphType: OPEN_GRAPH_TYPES.article },
  vote: { label: 'A vote', fileStem: 'vote', openGraphType: OPEN_GRAPH_TYPES.article },
  methodology: {
    label: 'How this site works',
    fileStem: 'methodology',
    openGraphType: OPEN_GRAPH_TYPES.website,
  },
  policyDocument: {
    label: 'A document about this site',
    fileStem: 'policy',
    openGraphType: OPEN_GRAPH_TYPES.website,
  },
  notFound: {
    label: 'Page not found',
    fileStem: 'not-found',
    openGraphType: OPEN_GRAPH_TYPES.website,
  },
} as const satisfies Readonly<Record<PageTypeName, ShareCard>>;

export const SHARE_IMAGE_SIZE = { width: 1200, height: 630 } as const;
export const SHARE_IMAGE_MAX_BYTES = 40 * 1024;
export const SHARE_IMAGE_CONTENT_TYPE = 'image/png' as const;
/** Platforms cache a preview by URL. Raise this whenever a card's pixels change. */
export const SHARE_IMAGE_REVISION = 1;

/**
 * Hex of the light tokens background, foreground and muted-foreground, and of the dark background.
 * Written out because converting oklch needs culori, which must not reach the web server; a test
 * proves they equal the tokens and that every one is neutral.
 */
export const SHARE_COLOURS = {
  paper: '#ffffff',
  ink: '#0a0a0a',
  mutedInk: '#636363',
  darkPaper: '#0a0a0a',
} as const;

/** 'bill-v1': the image route's `[image]` parameter. */
export function shareImageName(pageType: PageTypeName): string {
  return `${SHARE_CARDS[pageType].fileStem}-v${SHARE_IMAGE_REVISION}`;
}

/** '/share/bill-v1.png' */
export function shareImagePath(pageType: PageTypeName): `/share/${string}.png` {
  return `/share/${shareImageName(pageType)}.png`;
}

/**
 * 'just us. An Indiana legislator. Page: Todd Young, U.S. Senator.' The page part is left out when it
 * equals the label, so a screen reader does not hear the same words twice.
 */
export function shareImageAlt(pageType: PageTypeName, pageTitle: string): string {
  const { label } = SHARE_CARDS[pageType];
  const card = `${endSentence(SITE_NAME)} ${endSentence(label)}`;
  return pageTitle === label ? card : `${card} ${endSentence(`Page: ${pageTitle}`)}`;
}
