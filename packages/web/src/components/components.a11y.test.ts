import { describe, expect, it } from 'vitest';
import BaseLayout from '@/layouts/base-layout.astro';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { renderAstroComponent } from '@/testing/render-astro';
import { FRESHNESS_STATES, LOADED } from '@/testing/representative-data';
import DataFreshnessNotice from './data-freshness.astro';
import SiteFooter from './site-footer.astro';
import SiteHeader from './site-header.astro';

/** Fragments are checked inside the base layout, so axe sees a complete page and its landmarks. */
async function inLayout(fragmentHtml: string): Promise<string> {
  return renderAstroComponent(
    BaseLayout,
    { pageTitle: 'Fragment', description: 'Fragment under test.', freshness: LOADED, share: null },
    fragmentHtml,
  );
}

describe('site-header.astro', () => {
  it('renders a banner with a labelled primary nav and no axe findings', async () => {
    const fragment = await renderAstroComponent(SiteHeader, { siteName: 'just us' });
    expect(fragment).toContain('<header');
    expect(fragment).toContain('aria-label="Primary"');
    const findings = await runAxeOnHtml(await inLayout('<p>Body.</p>'));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('links Home, the lookup and the legislators index (M2-15), in that order', async () => {
    const fragment = await renderAstroComponent(SiteHeader, { siteName: 'just us' });
    const links = [...fragment.matchAll(/<li><a href="([^"]+)">([^<]+)<\/a><\/li>/g)].map(
      ([, href, text]) => [href, text],
    );
    expect(links).toEqual([
      ['/', 'Home'],
      ['/lookup', 'Find your legislators'],
      ['/legislators', 'All legislators'],
    ]);
  });
});

describe.each(FRESHNESS_STATES)('with data %s', (_state, freshness) => {
  it('site-footer.astro renders a contentinfo with no axe findings', async () => {
    const fragment = await renderAstroComponent(SiteFooter, { freshness });
    expect(fragment).toContain('<footer');
    const findings = await runAxeOnHtml(await inLayout('<p>Body.</p>'));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('site-footer.astro links the methodology page in place of the old placeholder sentence (M2-03 T13)', async () => {
    const fragment = await renderAstroComponent(SiteFooter, { freshness });
    expect(fragment).toContain(
      'We describe what legislators did using official records. <a href="/methodology">Read how this site works</a>.',
    );
    expect(fragment).not.toContain('will be explained here');
  });

  it('data-freshness.astro has no axe findings inside the layout', async () => {
    const fragment = await renderAstroComponent(DataFreshnessNotice, { freshness });
    const findings = await runAxeOnHtml(await inLayout(fragment));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });
});

describe('site-footer.astro without freshness (on-demand pages)', () => {
  it('still links the methodology page (M2-03 T13)', async () => {
    const fragment = await renderAstroComponent(SiteFooter, {});
    expect(fragment).toContain('<a href="/methodology">Read how this site works</a>');
  });
});

describe('data-freshness.astro sentences', () => {
  it('says no data has been loaded yet', async () => {
    const html = await renderAstroComponent(DataFreshnessNotice, {
      freshness: FRESHNESS_STATES[0][1],
    });
    expect(html).toContain('We have not loaded any data yet.');
  });

  it('keeps the space before <time> and the full stop right after it', async () => {
    // The container does not compress HTML; collapsing whitespace runs is what a browser shows.
    // build.integration.test.ts checks the same sentence in the compressed build output.
    const html = (await renderAstroComponent(DataFreshnessNotice, { freshness: LOADED })).replace(
      /\s+/g,
      ' ',
    );
    expect(html).toMatch(
      /Data last updated <time datetime="2026-11-15T14:30:00\.000Z">November 15, 2026<\/time>\./,
    );
  });
});
