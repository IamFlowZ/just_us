import { describe, expect, it } from 'vitest';
import { loadAllLegislatorFixtures } from '../../testing/legislator-page-fixtures.js';
import { REPRESENTATIVE_BILL_PAGES } from '../../testing/representative-bill-pages.js';
import { loadVoteFixture, VOTE_FIXTURE_NAMES } from '../../testing/vote-fixtures.js';
import { WebRouteKeyInvalidError } from '../errors.js';
import { PAGE_TYPE_NAMES } from '../page-types.js';
import type { SitePages } from '../read-models/read-site-pages.js';
import { billPath, legislatorPath, votePath } from '../site-routes.js';
import {
  isSitemapGroup,
  parseSitemapGroup,
  SITEMAP_GROUP_OF_PAGE_TYPE,
  SITEMAP_GROUPS,
  sitemapGroupPath,
} from './sitemap-groups.js';
import { STATIC_SITEMAP_PATHS, sitemapPathsByGroup } from './sitemap-paths.js';

const PAGES: SitePages = {
  legislators: loadAllLegislatorFixtures(),
  bills: REPRESENTATIVE_BILL_PAGES.map(([, view]) => view),
  votes: VOTE_FIXTURE_NAMES.map(loadVoteFixture),
};

describe('sitemapPathsByGroup over the recorded fixtures', () => {
  const byGroup = sitemapPathsByGroup(PAGES);

  it('lists the static pages: home, the lookup form, the legislators index, the methodology page and its policy documents', () => {
    expect(byGroup.pages).toEqual([
      '/',
      '/legislators',
      '/lookup',
      '/methodology',
      '/methodology/contributor-license-agreement',
      '/methodology/trademark-policy',
    ]);
    expect(STATIC_SITEMAP_PATHS).toEqual([
      '/',
      '/lookup',
      '/legislators',
      '/methodology',
      '/methodology/contributor-license-agreement',
      '/methodology/trademark-policy',
    ]);
  });

  it('uses the routes’ own path functions for every view', () => {
    expect(byGroup.legislators.toSorted()).toEqual(
      PAGES.legislators.map((view) => legislatorPath(view.slug)).toSorted(),
    );
    expect(byGroup.bills.toSorted()).toEqual(
      PAGES.bills.map((view) => billPath(view.routeKey)).toSorted(),
    );
    expect(byGroup.votes.toSorted()).toEqual(
      PAGES.votes.map((view) => votePath(view.routeKey)).toSorted(),
    );
  });

  it('sorts each group by code unit with no duplicates and no trailing slash', () => {
    for (const group of SITEMAP_GROUPS) {
      const paths = byGroup[group];
      expect(paths).toEqual(paths.toSorted((left, right) => (left < right ? -1 : 1)));
      expect(new Set(paths).size).toBe(paths.length);
      for (const path of paths) {
        expect(path === '/' || !path.endsWith('/'), path).toBe(true);
      }
    }
  });

  it('is independent of input order', () => {
    expect(
      sitemapPathsByGroup({
        legislators: PAGES.legislators.toReversed(),
        bills: PAGES.bills.toReversed(),
        votes: PAGES.votes.toReversed(),
      }),
    ).toEqual(byGroup);
  });

  it('gives an empty snapshot the static pages only', () => {
    expect(sitemapPathsByGroup({ legislators: [], bills: [], votes: [] })).toEqual({
      pages: [
        '/',
        '/legislators',
        '/lookup',
        '/methodology',
        '/methodology/contributor-license-agreement',
        '/methodology/trademark-policy',
      ],
      legislators: [],
      bills: [],
      votes: [],
    });
  });

  it('throws as the route would for a slug that cannot form a path', () => {
    const [first] = PAGES.legislators;
    if (first === undefined) {
      throw new Error('no legislator fixture');
    }
    expect(() =>
      sitemapPathsByGroup({ ...PAGES, legislators: [{ ...first, slug: 'Not A Slug' }] }),
    ).toThrow(WebRouteKeyInvalidError);
  });
});

describe('sitemap groups', () => {
  it('give every page type a group, and keep only the 404 page out', () => {
    expect(Object.keys(SITEMAP_GROUP_OF_PAGE_TYPE).toSorted()).toEqual(
      [...PAGE_TYPE_NAMES].toSorted(),
    );
    expect(PAGE_TYPE_NAMES.filter((name) => SITEMAP_GROUP_OF_PAGE_TYPE[name] === null)).toEqual([
      'notFound',
    ]);
  });

  it('name each group file at the site root', () => {
    expect(SITEMAP_GROUPS.map(sitemapGroupPath)).toEqual([
      '/sitemap-pages.xml',
      '/sitemap-legislators.xml',
      '/sitemap-bills.xml',
      '/sitemap-votes.xml',
    ]);
  });

  it('parse the route param back, and nothing else', () => {
    expect(parseSitemapGroup('bills')).toBe('bills');
    expect(parseSitemapGroup(undefined)).toBeUndefined();
    expect(parseSitemapGroup('index')).toBeUndefined();
    expect(parseSitemapGroup('constructor')).toBeUndefined();
    expect(isSitemapGroup('votes')).toBe(true);
  });
});
