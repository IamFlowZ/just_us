/**
 * The three prerendered endpoints (pages/sitemap.xml.ts, pages/sitemap-[group].xml.ts,
 * pages/robots.txt.ts) called directly, with the snapshot and the freshness replaced. This file
 * lives outside src/pages because Astro routes every .ts file there as an endpoint. The real build
 * path is covered by build.integration.test.ts and check-sitemap in web-check.
 */
import type { APIContext } from 'astro';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataFreshness } from '@/server/data-freshness';
import { WEB_ERROR_CODES } from '@/server/errors';
import type { SitePages } from '@/server/read-models/read-site-pages';
import { loadAllLegislatorFixtures } from '@/testing/legislator-page-fixtures';
import { REPRESENTATIVE_BILL_PAGES } from '@/testing/representative-bill-pages';
import { LOADED, NEVER_LOADED } from '@/testing/representative-data';
import { loadVoteFixture, VOTE_FIXTURE_NAMES } from '@/testing/vote-fixtures';
import * as robotsEndpoint from './pages/robots.txt';
import * as indexEndpoint from './pages/sitemap.xml';
import * as groupEndpoint from './pages/sitemap-[group].xml';

const freshnessUnderTest = vi.hoisted(() => ({ current: undefined as DataFreshness | undefined }));
const pagesUnderTest = vi.hoisted(() => ({ current: undefined as SitePages | undefined }));

vi.mock('@/server/build-database', () => ({
  getBuildDatabase: async () => ({ placeholder: 'no database in endpoint tests' }),
}));

vi.mock('@/server/site-pages', () => ({
  getSitePages: async (): Promise<SitePages> => {
    if (pagesUnderTest.current === undefined) {
      throw new Error('set pagesUnderTest.current before calling an endpoint');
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
        throw new Error('set freshnessUnderTest.current before calling an endpoint');
      }
      return freshnessUnderTest.current;
    },
  };
});

const ORIGIN = 'https://staging.example.org';
const FULL: SitePages = {
  legislators: loadAllLegislatorFixtures(),
  bills: REPRESENTATIVE_BILL_PAGES.map(([, view]) => view),
  votes: VOTE_FIXTURE_NAMES.map(loadVoteFixture),
};
const EMPTY: SitePages = { legislators: [], bills: [], votes: [] };

/**
 * The endpoints read only `site` and `params`; Astro's full APIContext (cookies, locals, …) has no
 * meaning for a prerendered file, so the test context carries just those two.
 */
function context(
  site: string | undefined,
  params: Readonly<Record<string, string | undefined>> = {},
): APIContext {
  const partial: Pick<APIContext, 'site' | 'params'> = {
    site: site === undefined ? undefined : new URL(site),
    params,
  };
  return partial as APIContext;
}

async function staticGroups(): Promise<readonly unknown[]> {
  const paths = await groupEndpoint.getStaticPaths();
  return paths.map((path) => path.params.group);
}

describe('sitemap endpoints', () => {
  beforeEach(() => {
    freshnessUnderTest.current = LOADED;
    pagesUnderTest.current = FULL;
  });

  it('getStaticPaths gives every non-empty group, and only pages for an empty snapshot', async () => {
    expect(await staticGroups()).toEqual(['pages', 'legislators', 'bills', 'votes']);
    pagesUnderTest.current = EMPTY;
    expect(await staticGroups()).toEqual(['pages']);
    pagesUnderTest.current = { ...FULL, bills: [] };
    expect(await staticGroups()).toEqual(['pages', 'legislators', 'votes']);
  });

  it('the index lists the non-empty group files with the freshness as lastmod, typed as XML', async () => {
    pagesUnderTest.current = { ...FULL, votes: [] };
    const response = await indexEndpoint.GET(context(ORIGIN));
    expect(response.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    const text = await response.text();
    expect([...text.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, loc]) => loc)).toEqual([
      `${ORIGIN}/sitemap-pages.xml`,
      `${ORIGIN}/sitemap-legislators.xml`,
      `${ORIGIN}/sitemap-bills.xml`,
    ]);
    if (LOADED.kind !== 'loaded') {
      throw new Error('LOADED must be loaded');
    }
    expect(text).toContain(
      `<lastmod>${LOADED.lastSuccessfulRunFinishedAt.toISOString()}</lastmod>`,
    );
  });

  it('a group file lists that group’s absolute, slash-less URLs', async () => {
    const response = await groupEndpoint.GET(context(ORIGIN, { group: 'legislators' }));
    expect(response.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    const locations = [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      ([, loc]) => loc,
    );
    expect(locations).toEqual(
      FULL.legislators.map((view) => `${ORIGIN}/legislators/${view.slug}`).toSorted(),
    );
    const pages = await (await groupEndpoint.GET(context(ORIGIN, { group: 'pages' }))).text();
    expect([...pages.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, loc]) => loc)).toEqual([
      `${ORIGIN}/`,
      `${ORIGIN}/legislators`,
      `${ORIGIN}/lookup`,
      `${ORIGIN}/methodology`,
      `${ORIGIN}/methodology/contributor-license-agreement`,
      `${ORIGIN}/methodology/trademark-policy`,
    ]);
  });

  it('never-loaded data gives no lastmod anywhere', async () => {
    freshnessUnderTest.current = NEVER_LOADED;
    expect(await (await indexEndpoint.GET(context(ORIGIN))).text()).not.toContain('lastmod');
    expect(
      await (await groupEndpoint.GET(context(ORIGIN, { group: 'bills' }))).text(),
    ).not.toContain('lastmod');
  });

  it('an unknown group or an unset site is a programmer error', async () => {
    await expect(groupEndpoint.GET(context(ORIGIN, { group: 'nope' }))).rejects.toThrow(
      /^impossible: unknown sitemap group "nope"/,
    );
    await expect(indexEndpoint.GET(context(undefined))).rejects.toThrow(
      'impossible: Astro site is not set',
    );
    expect(() => robotsEndpoint.GET(context(undefined))).toThrow(
      'impossible: Astro site is not set',
    );
  });

  it('a route key that cannot form a path names its code in the build failure', async () => {
    const [first] = FULL.legislators;
    if (first === undefined) {
      throw new Error('no legislator fixture');
    }
    pagesUnderTest.current = { ...FULL, legislators: [{ ...first, slug: 'Bad Slug' }] };
    await expect(groupEndpoint.getStaticPaths()).rejects.toThrow(
      new RegExp(`^${WEB_ERROR_CODES.WEB_ROUTE_KEY_INVALID}: `),
    );
    await expect(indexEndpoint.GET(context(ORIGIN))).rejects.toThrow(
      new RegExp(`^${WEB_ERROR_CODES.WEB_ROUTE_KEY_INVALID}: `),
    );
  });

  it('robots.txt names the sitemap index on the origin and disallows the lookup results', async () => {
    const response = await robotsEndpoint.GET(context(ORIGIN));
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(await response.text()).toBe(
      `User-agent: *\nDisallow: /lookup/results\n\nSitemap: ${ORIGIN}/sitemap.xml\n`,
    );
  });
});
