/**
 * The link-preview tags of one page (M2-29 §3.2), as values. share-tags.astro writes them and
 * check-share-assets proves them on the built site. Pure.
 */
import { SITE_NAME } from '../document-title.js';
import type { PageTypeName } from '../page-types.js';
import {
  type OpenGraphType,
  SHARE_CARDS,
  SHARE_IMAGE_SIZE,
  shareImageAlt,
  shareImagePath,
} from './share-cards.js';

export type SitePath = `/${string}`;

/** One large image above the title, which is what a 1200×630 card is drawn for. */
export const TWITTER_CARD = 'summary_large_image' as const;

/** What a page tells the layout. Paths come from site-routes.ts and its siblings. */
export type PageShare =
  | {
      readonly pageType: Exclude<PageTypeName, 'notFound'>;
      readonly canonicalPath: SitePath;
    }
  /** The 404 page is served at any missing URL, so it has no URL of its own to name. */
  | { readonly pageType: 'notFound'; readonly canonicalPath: null };

export interface ShareHeadInput {
  readonly share: PageShare;
  readonly pageTitle: string;
  readonly description: string;
  /** Bare origin, no trailing slash. */
  readonly siteOrigin: string;
}

export interface ShareHead {
  /** Null on the 404 page only: no canonical link and no og:url. */
  readonly canonicalUrl: string | null;
  readonly openGraphType: OpenGraphType;
  readonly siteName: string;
  readonly title: string;
  readonly description: string;
  readonly image: {
    readonly url: string;
    readonly width: number;
    readonly height: number;
    readonly alt: string;
  };
  readonly twitterCard: typeof TWITTER_CARD;
}

/** Pure. `og:title` leaves out " | just us" because `og:site_name` carries the site's name. */
export function buildShareHead(input: ShareHeadInput): ShareHead {
  const { share, pageTitle, description, siteOrigin } = input;
  return {
    canonicalUrl: share.canonicalPath === null ? null : `${siteOrigin}${share.canonicalPath}`,
    openGraphType: SHARE_CARDS[share.pageType].openGraphType,
    siteName: SITE_NAME,
    title: pageTitle,
    description,
    image: {
      url: `${siteOrigin}${shareImagePath(share.pageType)}`,
      width: SHARE_IMAGE_SIZE.width,
      height: SHARE_IMAGE_SIZE.height,
      alt: shareImageAlt(share.pageType, pageTitle),
    },
    twitterCard: TWITTER_CARD,
  };
}
