/**
 * The legislators index route (pages/legislators/index.astro) through the Container API. This file
 * lives outside src/pages because Astro routes every .ts file there as an endpoint. The database
 * edge is replaced: getSitePages returns the recorded fixtures and readDataFreshness the state
 * under test. The real read path is covered by build.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataFreshness } from '@/server/data-freshness';
import type { SitePages } from '@/server/read-models/read-site-pages';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { loadAllLegislatorFixtures } from '@/testing/legislator-page-fixtures';
import { renderAstroComponent } from '@/testing/render-astro';
import { FRESHNESS_STATES, LOADED } from '@/testing/representative-data';
import LegislatorIndexRoute from './pages/legislators/index.astro';

const freshnessUnderTest = vi.hoisted(() => ({ current: undefined as DataFreshness | undefined }));
const pagesUnderTest = vi.hoisted(() => ({ current: undefined as SitePages | undefined }));

vi.mock('@/server/build-database', () => ({
  getBuildDatabase: async () => ({ placeholder: 'no database in template tests' }),
}));

vi.mock('@/server/site-pages', () => ({
  getSitePages: async (): Promise<SitePages> => {
    if (pagesUnderTest.current === undefined) {
      throw new Error('set pagesUnderTest.current before rendering the route');
    }
    return pagesUnderTest.current;
  },
}));

vi.mock('@/server/data-freshness', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/data-freshness')>();
  return {
    ...original,
    readDataFreshness: async (): Promise<DataFreshness> => {
      if (freshnessUnderTest.current === undefined) {
        throw new Error('set freshnessUnderTest.current before rendering a page');
      }
      return freshnessUnderTest.current;
    },
  };
});

function sitePages(legislators: SitePages['legislators']): SitePages {
  return { legislators, bills: [], votes: [] };
}

describe('pages/legislators/index.astro', () => {
  beforeEach(() => {
    freshnessUnderTest.current = LOADED;
    pagesUnderTest.current = sitePages(loadAllLegislatorFixtures());
  });

  it('is a complete document with one h1, no script and no inline handlers', async () => {
    const html = await renderAstroComponent(LegislatorIndexRoute, {});
    // The container omits the doctype; the built pages carry it (build.integration.test.ts).
    expect(html).toMatch(/^<html lang="en">/);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).not.toContain('<script');
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).toContain('<title>Indiana legislators | just us</title>');
  });

  it.each(FRESHNESS_STATES)('has no axe findings with data %s', async (_state, freshness) => {
    freshnessUnderTest.current = freshness;
    const findings = await runAxeOnHtml(await renderAstroComponent(LegislatorIndexRoute, {}));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('builds from an empty snapshot, with the empty sentence', async () => {
    pagesUnderTest.current = sitePages([]);
    const html = await renderAstroComponent(LegislatorIndexRoute, {});
    expect(html).toContain('We have no legislators in our records yet.');
    const findings = await runAxeOnHtml(html);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('lists every legislator of the snapshot', async () => {
    const html = await renderAstroComponent(LegislatorIndexRoute, {});
    for (const view of loadAllLegislatorFixtures()) {
      expect(html).toContain(`href="/legislators/${view.slug}"`);
    }
  });
});
