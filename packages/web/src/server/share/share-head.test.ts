/** The link-preview values of every page type (M2-29 T1). */
import { describe, expect, it } from 'vitest';
import { PAGE_TYPE_NAMES } from '../page-types.js';
import { SHARE_CARDS, shareImagePath } from './share-cards.js';
import { buildShareHead, type PageShare } from './share-head.js';

const ORIGIN = 'https://just-us.example';

function shareOf(pageType: PageShare['pageType'], path: `/${string}`): PageShare {
  return pageType === 'notFound'
    ? { pageType, canonicalPath: null }
    : { pageType, canonicalPath: path };
}

describe('buildShareHead', () => {
  it('builds a legislator page head', () => {
    expect(
      buildShareHead({
        share: { pageType: 'legislator', canonicalPath: '/legislators/todd-young' },
        pageTitle: 'Todd Young, U.S. Senator',
        description: 'Bills and votes.',
        siteOrigin: ORIGIN,
      }),
    ).toEqual({
      canonicalUrl: `${ORIGIN}/legislators/todd-young`,
      openGraphType: 'article',
      siteName: 'just us',
      title: 'Todd Young, U.S. Senator',
      description: 'Bills and votes.',
      image: {
        url: `${ORIGIN}/share/legislator-v1.png`,
        width: 1200,
        height: 630,
        alt: 'just us. An Indiana legislator. Page: Todd Young, U.S. Senator.',
      },
      twitterCard: 'summary_large_image',
    });
  });

  it.each(PAGE_TYPE_NAMES)('%s gets its own type, image and URL', (pageType) => {
    const head = buildShareHead({
      share: shareOf(pageType, '/some/page'),
      pageTitle: 'A title',
      description: 'A description.',
      siteOrigin: ORIGIN,
    });
    expect(head.openGraphType).toBe(SHARE_CARDS[pageType].openGraphType);
    expect(head.image.url).toBe(`${ORIGIN}${shareImagePath(pageType)}`);
    expect(head.canonicalUrl).toBe(pageType === 'notFound' ? null : `${ORIGIN}/some/page`);
  });

  it('writes the home page URL as the sitemap does', () => {
    const { canonicalUrl } = buildShareHead({
      share: { pageType: 'home', canonicalPath: '/' },
      pageTitle: 'Home',
      description: 'A description.',
      siteOrigin: ORIGIN,
    });
    expect(canonicalUrl).toBe(`${ORIGIN}/`);
  });
});
