/**
 * Tester's adversarial cases for check-sitemap and the sitemap renderers (M2-15), derived from the
 * acceptance criteria, not from the implementer's tests.
 */
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { PAGE_TYPES } from '../src/server/page-types.js';
import { renderRobotsTxt } from '../src/server/sitemap/robots-txt.js';
import { SITEMAP_GROUP_OF_PAGE_TYPE } from '../src/server/sitemap/sitemap-groups.js';
import { renderSitemapIndex, renderUrlset } from '../src/server/sitemap/sitemap-xml.js';
import { builtSiteFromText } from './built-site.js';
import { checkSitemap } from './check-sitemap.js';

const ORIGIN = 'https://justus.example';
const PAGE = '<!DOCTYPE html><html lang="en"><body><main><h1>x</h1></main></body></html>';
const STAMP = '2026-12-20T02:58:20.493Z';

const BUILT = [
  'index.html',
  '404.html',
  'lookup/index.html',
  'legislators/index.html',
  'legislators/a/index.html',
  'bills/us/119/hr/1/index.html',
  'votes/us/119/2/senate/244/index.html',
];

function clean(): Record<string, string> {
  return {
    ...Object.fromEntries(BUILT.map((path) => [path, PAGE])),
    'robots.txt': renderRobotsTxt(ORIGIN),
    'sitemap.xml': renderSitemapIndex(ORIGIN, ['pages', 'legislators', 'bills', 'votes'], STAMP),
    'sitemap-pages.xml': renderUrlset(ORIGIN, ['/', '/legislators', '/lookup'], STAMP),
    'sitemap-legislators.xml': renderUrlset(ORIGIN, ['/legislators/a'], STAMP),
    'sitemap-bills.xml': renderUrlset(ORIGIN, ['/bills/us/119/hr/1'], STAMP),
    'sitemap-votes.xml': renderUrlset(ORIGIN, ['/votes/us/119/2/senate/244'], STAMP),
  };
}

function run(files: Record<string, string>) {
  return checkSitemap(builtSiteFromText(files), ORIGIN, PAGE_TYPES, SITEMAP_GROUP_OF_PAGE_TYPE);
}

function urlsetText(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</urlset>\n`;
}

describe('check-sitemap rejects each defect (adversarial)', () => {
  it('passes the clean site', () => {
    expect(run(clean()).failures).toEqual([]);
  });

  it('fails a missing sitemap.xml with one failure', () => {
    const files = clean();
    delete files['sitemap.xml'];
    expect(run(files).failures).toHaveLength(1);
  });

  it('fails a missing robots.txt', () => {
    const files = clean();
    delete files['robots.txt'];
    expect(run(files).failures.map((f) => f.file)).toContain('robots.txt');
  });

  it('fails robots.txt that lost its Disallow or names another origin', () => {
    for (const robots of [
      `User-agent: *\n\nSitemap: ${ORIGIN}/sitemap.xml\n`,
      `User-agent: *\nDisallow: /lookup/results\n\nSitemap: https://other.example/sitemap.xml\n`,
      'User-agent: *\nDisallow: /lookup/results\n',
    ]) {
      expect(run({ ...clean(), 'robots.txt': robots }).failures.length).toBeGreaterThan(0);
    }
  });

  it('fails a DOCTYPE (entity-expansion vector) in the index and in a group', () => {
    const doctype = '<!DOCTYPE urlset [<!ENTITY x "y">]>';
    const index = clean()['sitemap.xml'] ?? '';
    expect(
      run({ ...clean(), 'sitemap.xml': index.replace('<sitemapindex', `${doctype}<sitemapindex`) })
        .failures.length,
    ).toBeGreaterThan(0);
    const group = clean()['sitemap-bills.xml'] ?? '';
    expect(
      run({ ...clean(), 'sitemap-bills.xml': group.replace('<urlset', `${doctype}<urlset`) })
        .failures.length,
    ).toBeGreaterThan(0);
  });

  it('reports a truncated 6,409-URL sitemap as a handful of failures, not thousands', () => {
    const paths = Array.from({ length: 6409 }, (_, n) => `/bills/us/119/hr/${n + 1}`);
    const full = renderUrlset(ORIGIN, paths, STAMP);
    const files = { ...clean(), 'sitemap-bills.xml': full.slice(0, full.length - 40) };
    const failures = run(files).failures;
    expect(failures.length).toBeLessThan(5);
    expect(failures.length).toBeGreaterThan(0);
  });

  it('reports an unparseable sitemap.xml index as one failure even with many pages built', () => {
    const many = Object.fromEntries(
      Array.from({ length: 500 }, (_, n) => [`bills/us/119/hr/${n + 2}/index.html`, PAGE]),
    );
    const files = { ...clean(), ...many, 'sitemap.xml': '<sitemapindex><sitemap>' };
    expect(run(files).failures).toHaveLength(1);
  });

  it('fails an unescaped ampersand in a loc (not well-formed XML)', () => {
    const files = {
      ...clean(),
      'sitemap-votes.xml': urlsetText(`<url><loc>${ORIGIN}/votes?a=1&b=2</loc></url>`),
    };
    expect(run(files).failures.length).toBeGreaterThan(0);
  });

  it('round-trips an escaped ampersand through the renderer', () => {
    const xml = renderUrlset(ORIGIN, ['/a&b<c>'], null);
    expect(xml).toContain('<loc>https://justus.example/a&amp;b&lt;c&gt;</loc>');
    const doc = new JSDOM(xml, { contentType: 'text/xml' }).window.document;
    expect(doc.querySelector('loc')?.textContent).toBe('https://justus.example/a&b<c>');
  });

  it('fails a URL for a page that was not built', () => {
    const files = clean();
    files['sitemap-bills.xml'] = renderUrlset(
      ORIGIN,
      ['/bills/us/119/hr/1', '/bills/us/119/hr/2'],
      STAMP,
    );
    expect(run(files).failures.map((f) => f.check)).toContain('sitemap-url-not-built');
  });

  it('fails a built page missing from the sitemap', () => {
    const files = clean();
    files['bills/us/119/hr/2/index.html'] = PAGE;
    expect(run(files).failures.map((f) => f.check)).toContain('built-page-not-in-sitemap');
  });

  it('fails a wrong origin and a trailing slash', () => {
    const wrong = clean();
    wrong['sitemap-legislators.xml'] = renderUrlset(
      'https://evil.example',
      ['/legislators/a'],
      null,
    );
    expect(run(wrong).failures.length).toBeGreaterThan(0);
    const slash = clean();
    slash['sitemap-legislators.xml'] = urlsetText(`<url><loc>${ORIGIN}/legislators/a/</loc></url>`);
    expect(run(slash).failures.length).toBeGreaterThan(0);
  });

  it('fails a relative loc, a query string and a fragment', () => {
    for (const location of [
      '/legislators/a',
      `${ORIGIN}/legislators/a?x=1`,
      `${ORIGIN}/legislators/a#top`,
    ]) {
      const files = clean();
      files['sitemap-legislators.xml'] = urlsetText(`<url><loc>${location}</loc></url>`);
      expect(run(files).failures.length, location).toBeGreaterThan(0);
    }
  });

  it('fails 404, lookup results, sitemap and robots URLs', () => {
    for (const path of ['/404', '/lookup/results', '/sitemap.xml', '/robots.txt']) {
      const files = clean();
      files['sitemap-pages.xml'] = renderUrlset(
        ORIGIN,
        ['/', '/legislators', '/lookup', path],
        null,
      );
      expect(run(files).failures.length, path).toBeGreaterThan(0);
    }
  });

  it('fails an invalid lastmod and accepts valid W3C datetimes', () => {
    const bad = [
      '2026-12-20 02:58:20',
      '12/20/2026',
      '2026-13-01',
      '2026-12-20T25:00:00Z',
      'yesterday',
      '2026-12-20T02:58:20',
    ];
    for (const value of bad) {
      const files = clean();
      files['sitemap-legislators.xml'] = urlsetText(
        `<url><loc>${ORIGIN}/legislators/a</loc><lastmod>${value}</lastmod></url>`,
      );
      expect(run(files).failures.length, value).toBeGreaterThan(0);
    }
    for (const value of ['2026', '2026-12', '2026-12-20', STAMP, '2026-12-20T02:58:20+05:30']) {
      const files = clean();
      files['sitemap-legislators.xml'] = urlsetText(
        `<url><loc>${ORIGIN}/legislators/a</loc><lastmod>${value}</lastmod></url>`,
      );
      expect(run(files).failures, value).toEqual([]);
    }
  });

  it('fails a duplicate URL, an empty urlset, and a wrong namespace', () => {
    const dup = clean();
    dup['sitemap-legislators.xml'] = urlsetText(
      `<url><loc>${ORIGIN}/legislators/a</loc></url><url><loc>${ORIGIN}/legislators/a</loc></url>`,
    );
    expect(run(dup).failures.length).toBeGreaterThan(0);
    const empty = clean();
    empty['sitemap-legislators.xml'] = urlsetText('');
    expect(run(empty).failures.length).toBeGreaterThan(0);
    const ns = clean();
    ns['sitemap-legislators.xml'] = (ns['sitemap-legislators.xml'] ?? '').replace(
      'sitemaps.org/schemas/sitemap/0.9',
      'example.org/x',
    );
    expect(run(ns).failures.length).toBeGreaterThan(0);
  });

  it('fails a built group file the index does not list, or an index listing a group with no URLs', () => {
    const files = clean();
    files['sitemap.xml'] = renderSitemapIndex(ORIGIN, ['pages', 'legislators', 'bills'], STAMP);
    expect(run(files).failures.length).toBeGreaterThan(0);
  });
});

describe('renderers', () => {
  it('refuses an empty urlset and an empty index', () => {
    expect(() => renderUrlset(ORIGIN, [], null)).toThrow();
    expect(() => renderSitemapIndex(ORIGIN, [], null)).toThrow();
  });

  it('robots.txt disallows only the lookup results and names the absolute sitemap', () => {
    expect(renderRobotsTxt(ORIGIN)).toBe(
      `User-agent: *\nDisallow: /lookup/results\n\nSitemap: ${ORIGIN}/sitemap.xml\n`,
    );
  });

  it('same inputs render byte-identical output', () => {
    expect(renderUrlset(ORIGIN, ['/a', '/b'], STAMP)).toBe(
      renderUrlset(ORIGIN, ['/a', '/b'], STAMP),
    );
  });
});
