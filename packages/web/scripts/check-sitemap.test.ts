import { describe, expect, it } from 'vitest';
import { PAGE_TYPES } from '../src/server/page-types.js';
import { renderRobotsTxt } from '../src/server/sitemap/robots-txt.js';
import {
  SITEMAP_GROUP_OF_PAGE_TYPE,
  type SitemapGroup,
} from '../src/server/sitemap/sitemap-groups.js';
import { renderSitemapIndex, renderUrlset } from '../src/server/sitemap/sitemap-xml.js';
import { builtSiteFromText } from './built-site.js';
import {
  canonicalPathOfBuiltPage,
  checkSitemap,
  formatSitemapFailures,
  formatSitemapSummary,
  MAX_PRINTED_SITEMAP_FAILURES,
  SITEMAP_CHECKS,
  type SitemapCheck,
} from './check-sitemap.js';

const ORIGIN = 'https://example.invalid';
const LAST_MODIFIED = '2026-12-20T02:58:20.493Z';
const PAGE = '<!DOCTYPE html><html lang="en"><body><main><h1>x</h1></main></body></html>';

const PATHS_BY_GROUP: Readonly<Record<SitemapGroup, readonly string[]>> = {
  pages: ['/', '/legislators', '/lookup'],
  legislators: ['/legislators/andre-carson', '/legislators/todd-young'],
  bills: ['/bills/in/2026/hb/1001', '/bills/us/119/hr/1'],
  votes: ['/votes/us/119/2/senate/244'],
};

const BUILT_PAGES = [
  'index.html',
  '404.html',
  'lookup/index.html',
  'legislators/index.html',
  'legislators/andre-carson/index.html',
  'legislators/todd-young/index.html',
  'bills/in/2026/hb/1001/index.html',
  'bills/us/119/hr/1/index.html',
  'votes/us/119/2/senate/244/index.html',
] as const;

/** A site as the build emits it, rendered by our own renderers (constructed, not recorded). */
function cleanFiles(): Record<string, string> {
  return {
    ...Object.fromEntries(BUILT_PAGES.map((path) => [path, PAGE])),
    '_astro/site.css': 'body{}',
    'robots.txt': renderRobotsTxt(ORIGIN),
    'sitemap.xml': renderSitemapIndex(
      ORIGIN,
      ['pages', 'legislators', 'bills', 'votes'],
      LAST_MODIFIED,
    ),
    ...Object.fromEntries(
      (Object.entries(PATHS_BY_GROUP) as [SitemapGroup, readonly string[]][]).map(
        ([group, paths]) => [`sitemap-${group}.xml`, renderUrlset(ORIGIN, paths, LAST_MODIFIED)],
      ),
    ),
  };
}

function check(files: Readonly<Record<string, string>>) {
  return checkSitemap(builtSiteFromText(files), ORIGIN, PAGE_TYPES, SITEMAP_GROUP_OF_PAGE_TYPE);
}

function checksOf(files: Readonly<Record<string, string>>): readonly SitemapCheck[] {
  return check(files).failures.map((failure) => failure.check);
}

function withoutFile(name: string): Record<string, string> {
  const files = cleanFiles();
  delete files[name];
  return files;
}

function urlset(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</urlset>\n`;
}

const loc = (path: string): string => `<url><loc>${ORIGIN}${path}</loc></url>`;

/** The clean votes file with one more <url> in it. */
function votesWith(extra: string): Record<string, string> {
  return {
    ...cleanFiles(),
    'sitemap-votes.xml': urlset(`${loc('/votes/us/119/2/senate/244')}${extra}`),
  };
}

describe('canonicalPathOfBuiltPage', () => {
  it.each([
    ['index.html', '/'],
    ['legislators/index.html', '/legislators'],
    ['bills/us/119/hr/1/index.html', '/bills/us/119/hr/1'],
    ['404.html', '/404'],
  ])('%s → %s', (relativePath, path) => {
    expect(canonicalPathOfBuiltPage(relativePath)).toBe(path);
  });

  it('refuses a file that is not a page', () => {
    expect(() => canonicalPathOfBuiltPage('sitemap.xml')).toThrow(/^impossible: /);
  });
});

describe('checkSitemap', () => {
  it('passes a clean site and counts every listable page once (404 excluded)', () => {
    const report = check(cleanFiles());
    expect(report.failures).toEqual([]);
    expect(report.listedUrlCount).toBe(8);
    expect(report.listablePageCount).toBe(BUILT_PAGES.length - 1);
    expect([...report.urlCountByGroup]).toEqual([
      ['pages', 3],
      ['legislators', 2],
      ['bills', 2],
      ['votes', 1],
    ]);
    expect(formatSitemapSummary(report)).toBe(
      'sitemap: pages 3, legislators 2, bills 2, votes 1 URLs; 8 URLs for 8 listable pages',
    );
  });

  it('passes a site with an empty group left out of the index and not built', () => {
    const files = withoutFile('sitemap-votes.xml');
    delete files['votes/us/119/2/senate/244/index.html'];
    files['sitemap.xml'] = renderSitemapIndex(ORIGIN, ['pages', 'legislators', 'bills'], null);
    expect(check(files).failures).toEqual([]);
  });

  it('fails a missing index, and does not repeat it once per page', () => {
    const report = check(withoutFile('sitemap.xml'));
    expect(report.failures).toEqual([
      { file: 'sitemap.xml', check: SITEMAP_CHECKS.missingFile, detail: 'not built' },
    ]);
  });

  it('fails a group file the index lists but the build did not write', () => {
    const failures = check(withoutFile('sitemap-bills.xml')).failures;
    expect(failures).toContainEqual({
      file: 'sitemap-bills.xml',
      check: SITEMAP_CHECKS.missingFile,
      detail: 'listed by sitemap.xml but not built',
    });
    // Its pages are then built but not listed.
    expect(failures.filter((failure) => failure.check === SITEMAP_CHECKS.notListed)).toHaveLength(
      2,
    );
  });

  it('fails malformed XML', () => {
    expect(checksOf({ ...cleanFiles(), 'sitemap-votes.xml': '<urlset><url></urlset>' })).toContain(
      SITEMAP_CHECKS.notWellFormed,
    );
  });

  it('fails a DOCTYPE', () => {
    const withDoctype = `<?xml version="1.0"?><!DOCTYPE urlset [<!ENTITY x "y">]><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${loc('/votes/us/119/2/senate/244')}</urlset>`;
    expect(checksOf({ ...cleanFiles(), 'sitemap-votes.xml': withDoctype })).toContain(
      SITEMAP_CHECKS.notWellFormed,
    );
  });

  it('fails a wrong namespace or root', () => {
    expect(
      checksOf({
        ...cleanFiles(),
        'sitemap-votes.xml': `<urlset xmlns="http://example.org/other">${loc('/votes/us/119/2/senate/244')}</urlset>`,
      }),
    ).toContain(SITEMAP_CHECKS.shape);
    expect(
      checksOf({
        ...cleanFiles(),
        'sitemap.xml': renderUrlset(ORIGIN, ['/sitemap-pages.xml'], null),
      }),
    ).toContain(SITEMAP_CHECKS.shape);
  });

  it('fails a <url> with two <loc>, an unknown element, and a lastmod that is not a W3C datetime', () => {
    const twoLocations = `<url><loc>${ORIGIN}/a</loc><loc>${ORIGIN}/b</loc></url>`;
    expect(checksOf(votesWith(twoLocations))).toEqual([SITEMAP_CHECKS.shape]);
    expect(checksOf(votesWith('<priority>0.5</priority>'))).toEqual([SITEMAP_CHECKS.shape]);
    const changefreq = `<url><loc>${ORIGIN}/votes/us/119/2/senate/244</loc><changefreq>daily</changefreq></url>`;
    expect(checksOf({ ...cleanFiles(), 'sitemap-votes.xml': urlset(changefreq) })).toEqual([
      SITEMAP_CHECKS.shape,
    ]);
    const badDate = `<url><loc>${ORIGIN}/votes/us/119/2/senate/244</loc><lastmod>Dec 20 2026</lastmod></url>`;
    expect(checksOf({ ...cleanFiles(), 'sitemap-votes.xml': urlset(badDate) })).toEqual([
      SITEMAP_CHECKS.shape,
    ]);
  });

  it('fails an empty urlset', () => {
    const files = { ...cleanFiles(), 'sitemap-votes.xml': urlset('') };
    expect(checksOf(files)).toEqual([SITEMAP_CHECKS.shape, SITEMAP_CHECKS.notListed]);
  });

  it('fails a URL on another origin, with a trailing slash, a query or a fragment', () => {
    const foreign = '<url><loc>https://elsewhere.example/votes/x</loc></url>';
    expect(checksOf(votesWith(foreign))).toEqual([SITEMAP_CHECKS.foreignUrl]);
    expect(checksOf(votesWith(loc('/legislators/')))).toEqual([SITEMAP_CHECKS.foreignUrl]);
    expect(checksOf(votesWith(loc('/lookup?x=1')))).toEqual([SITEMAP_CHECKS.foreignUrl]);
    expect(checksOf(votesWith(loc('/lookup#top')))).toEqual([SITEMAP_CHECKS.foreignUrl]);
  });

  it('fails a duplicate URL, within a file or across files', () => {
    expect(checksOf(votesWith(loc('/votes/us/119/2/senate/244')))).toEqual([
      SITEMAP_CHECKS.duplicate,
    ]);
    expect(checksOf(votesWith(loc('/legislators/todd-young')))).toEqual([SITEMAP_CHECKS.duplicate]);
  });

  it('fails a URL with no built page', () => {
    expect(check(votesWith(loc('/votes/us/119/2/senate/999'))).failures).toEqual([
      {
        file: 'sitemap-votes.xml',
        check: SITEMAP_CHECKS.notBuilt,
        detail: '/votes/us/119/2/senate/999 has no built page',
      },
    ]);
  });

  it('fails a built page no sitemap lists', () => {
    const files = { ...cleanFiles(), 'legislators/greg-walker/index.html': PAGE };
    expect(check(files).failures).toEqual([
      {
        file: 'sitemap-legislators.xml',
        check: SITEMAP_CHECKS.notListed,
        detail: '/legislators/greg-walker (legislator) is built but not listed',
      },
    ]);
  });

  it('fails a bill URL in the votes file', () => {
    const files = {
      ...cleanFiles(),
      'sitemap-bills.xml': renderUrlset(ORIGIN, ['/bills/in/2026/hb/1001'], null),
      'sitemap-votes.xml': urlset(
        `${loc('/votes/us/119/2/senate/244')}${loc('/bills/us/119/hr/1')}`,
      ),
    };
    expect(checksOf(files)).toEqual([SITEMAP_CHECKS.wrongGroup]);
  });

  it('fails a listed 404 page', () => {
    expect(checksOf(votesWith(loc('/404')))).toEqual([SITEMAP_CHECKS.excludedListed]);
  });

  it('fails a robots.txt with no Sitemap line, no Disallow line, or none at all', () => {
    expect(
      checksOf({ ...cleanFiles(), 'robots.txt': 'User-agent: *\nDisallow: /lookup/results\n' }),
    ).toEqual([SITEMAP_CHECKS.robots]);
    expect(
      checksOf({
        ...cleanFiles(),
        'robots.txt': `User-agent: *\n\nSitemap: ${ORIGIN}/sitemap.xml\n`,
      }),
    ).toEqual([SITEMAP_CHECKS.robots]);
    expect(
      checksOf({
        ...cleanFiles(),
        'robots.txt':
          'User-agent: *\nDisallow: /lookup/results\n\nSitemap: https://other.example/sitemap.xml\n',
      }),
    ).toEqual([SITEMAP_CHECKS.robots]);
    expect(checksOf(withoutFile('robots.txt'))).toEqual([SITEMAP_CHECKS.missingFile]);
  });

  it('fails an index entry that is not a group file, or names one twice', () => {
    const notGroup = renderSitemapIndex(
      ORIGIN,
      ['pages', 'legislators', 'bills', 'votes'],
      null,
    ).replace(
      '</sitemapindex>',
      `<sitemap><loc>${ORIGIN}/sitemap-extra.xml</loc></sitemap></sitemapindex>`,
    );
    expect(checksOf({ ...cleanFiles(), 'sitemap.xml': notGroup })).toEqual([SITEMAP_CHECKS.shape]);
    const twice = renderSitemapIndex(
      ORIGIN,
      ['pages', 'legislators', 'bills', 'votes', 'votes'],
      null,
    );
    expect(checksOf({ ...cleanFiles(), 'sitemap.xml': twice })).toEqual([SITEMAP_CHECKS.duplicate]);
  });

  it('reports every failure, not just the first', () => {
    const files = {
      ...votesWith(`${loc('/404')}${loc('/votes/us/119/2/senate/999')}`),
      'robots.txt': 'User-agent: *\n',
    };
    expect(checksOf(files).toSorted()).toEqual(
      [
        SITEMAP_CHECKS.robots,
        SITEMAP_CHECKS.robots,
        SITEMAP_CHECKS.notBuilt,
        SITEMAP_CHECKS.excludedListed,
      ].toSorted(),
    );
  });
});

describe('formatSitemapFailures', () => {
  const failure = (index: number) => ({
    file: 'sitemap-bills.xml',
    check: SITEMAP_CHECKS.notBuilt,
    detail: `/bills/${index} has no built page`,
  });

  it('prints every failure up to the cap', () => {
    const failures = Array.from({ length: MAX_PRINTED_SITEMAP_FAILURES }, (_, index) =>
      failure(index),
    );
    const text = formatSitemapFailures(failures);
    expect(text.split('\n')).toHaveLength(MAX_PRINTED_SITEMAP_FAILURES);
    expect(text).not.toContain('more');
  });

  it('prints the first 200 failures and counts the rest (an origin mismatch fails every URL)', () => {
    const failures = Array.from({ length: 12_818 }, (_, index) => failure(index));
    const lines = formatSitemapFailures(failures).split('\n');
    expect(lines).toHaveLength(MAX_PRINTED_SITEMAP_FAILURES + 1);
    expect(lines[0]).toBe(
      '  sitemap-bills.xml: [sitemap-url-not-built] /bills/0 has no built page',
    );
    expect(lines.at(-1)).toBe('  … and 12618 more');
    expect(formatSitemapFailures(failures, 2).split('\n')).toEqual([
      '  sitemap-bills.xml: [sitemap-url-not-built] /bills/0 has no built page',
      '  sitemap-bills.xml: [sitemap-url-not-built] /bills/1 has no built page',
      '  … and 12816 more',
    ]);
  });
});
