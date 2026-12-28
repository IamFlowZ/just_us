import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { buildShareHead, type PageShare } from '@/server/share/share-head';
import { UNSET_SITE_ORIGIN } from '@/server/site-origin';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { renderAstroComponent } from '@/testing/render-astro';
import { FRESHNESS_STATES } from '@/testing/representative-data';
import ShareTags from '../components/share-tags.astro';
import SiteIcons from '../components/site-icons.astro';
import BaseLayout from './base-layout.astro';

const SHARE: PageShare = { pageType: 'bill', canonicalPath: '/bills/us/119/hr/1' };

const HEADINGS = [
  ['without a separate heading', {}],
  ['with a separate heading', { heading: 'A heading that differs from the title' }],
] as const;

describe('base-layout.astro', () => {
  describe.each(FRESHNESS_STATES)('data %s', (_state, freshness) => {
    it.each(HEADINGS)('has no axe findings %s', async (_case, headingProps) => {
      const html = await renderAstroComponent(
        BaseLayout,
        {
          pageTitle: 'Test page',
          description: 'A test page.',
          freshness,
          share: SHARE,
          ...headingProps,
        },
        '<p>Body text.</p>',
      );
      const findings = await runAxeOnHtml(html);
      expect(findings, describeAxeFindings(findings)).toEqual([]);
    });
  });

  it('puts the skip link first, targeting main, with one h1 and the site title', async () => {
    const html = await renderAstroComponent(BaseLayout, {
      pageTitle: 'Test page',
      description: 'A test page.',
      freshness: FRESHNESS_STATES[0][1],
      heading: 'Visible heading',
      share: SHARE,
    });
    expect(html).toMatch(/<body[^>]*>\s*<a[^>]*class="skip-link[^"]*"[^>]*href="#main-content"/);
    expect(html).toContain('<main id="main-content"');
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('>Visible heading</h1>');
    expect(html).toContain('<title>Test page | just us</title>');
    expect(html).toContain('<html lang="en"');
  });

  it('writes each link-preview tag once, on the build origin (M2-29)', async () => {
    const html = await renderAstroComponent(BaseLayout, {
      pageTitle: 'H.R. 1',
      description: 'A "quoted" description.',
      share: SHARE,
    });
    const head = new JSDOM(html).window.document.head;
    const tags = [...head.querySelectorAll('meta[property], meta[name^="twitter:"]')].map((tag) => [
      tag.getAttribute('property') ?? tag.getAttribute('name'),
      tag.getAttribute('content'),
    ]);
    expect(tags).toEqual([
      ['og:type', 'article'],
      ['og:url', `${UNSET_SITE_ORIGIN}/bills/us/119/hr/1`],
      ['og:site_name', 'just us'],
      ['og:title', 'H.R. 1'],
      ['og:description', 'A "quoted" description.'],
      ['og:image', `${UNSET_SITE_ORIGIN}/share/bill-v1.png`],
      ['og:image:type', 'image/png'],
      ['og:image:width', '1200'],
      ['og:image:height', '630'],
      ['og:image:alt', 'just us. A bill. Page: H.R. 1.'],
      ['twitter:card', 'summary_large_image'],
    ]);
    expect(
      [...head.querySelectorAll('link[rel="canonical"]')].map((link) => link.getAttribute('href')),
    ).toEqual([`${UNSET_SITE_ORIGIN}/bills/us/119/hr/1`]);
  });

  it('gives a page that is not shared icons only (M2-29)', async () => {
    const html = await renderAstroComponent(BaseLayout, {
      pageTitle: 'Result',
      description: 'A result.',
      share: null,
    });
    expect(html).not.toMatch(/og:|twitter:|rel="canonical"/);
    expect(html).toContain('<link rel="icon" href="/favicon.ico" sizes="32x32">');
  });
});

describe('share-tags.astro', () => {
  it('leaves out the canonical link and og:url on the 404 page, and nothing else', async () => {
    const html = await renderAstroComponent(ShareTags, {
      head: buildShareHead({
        share: { pageType: 'notFound', canonicalPath: null },
        pageTitle: 'Page not found',
        description: 'The page you asked for does not exist.',
        siteOrigin: UNSET_SITE_ORIGIN,
      }),
    });
    expect(html).not.toMatch(/canonical|og:url/);
    expect(html.match(/<meta /g)).toHaveLength(10);
  });
});

describe('site-icons.astro', () => {
  it('links the icon set and the manifest, and names a theme colour per colour scheme', async () => {
    const html = await renderAstroComponent(SiteIcons, {});
    const document = new JSDOM(html).window.document;
    expect(
      [...document.querySelectorAll('link')].map((link) => [
        link.getAttribute('rel'),
        link.getAttribute('href'),
      ]),
    ).toEqual([
      ['icon', '/favicon.ico'],
      ['icon', '/icon.svg'],
      ['apple-touch-icon', '/apple-touch-icon.png'],
      ['manifest', '/manifest.webmanifest'],
    ]);
    expect(
      [...document.querySelectorAll('meta[name="theme-color"]')].map((tag) => [
        tag.getAttribute('media'),
        tag.getAttribute('content'),
      ]),
    ).toEqual([
      ['(prefers-color-scheme: light)', '#ffffff'],
      ['(prefers-color-scheme: dark)', '#0a0a0a'],
    ]);
  });
});
