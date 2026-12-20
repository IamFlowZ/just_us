import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
  absoluteUrl,
  escapeXmlText,
  MAX_URLS_PER_SITEMAP,
  renderSitemapIndex,
  renderUrlset,
  SITEMAP_NAMESPACE,
} from './sitemap-xml.js';

const ORIGIN = 'https://example.invalid';
const LAST_MODIFIED = '2026-12-20T02:58:20.000Z';

function parseXml(text: string): Document {
  return new JSDOM(text, { contentType: 'application/xml' }).window.document;
}

describe('absoluteUrl and escapeXmlText', () => {
  it('joins the origin and a path', () => {
    expect(absoluteUrl(ORIGIN, '/')).toBe('https://example.invalid/');
    expect(absoluteUrl(ORIGIN, '/legislators/todd-young')).toBe(
      'https://example.invalid/legislators/todd-young',
    );
  });

  it('escapes the five XML special characters', () => {
    expect(escapeXmlText(`a&b<c>d"e'f`)).toBe('a&amp;b&lt;c&gt;d&quot;e&apos;f');
    expect(escapeXmlText('/votes/in/2026/house/h-0123456789abcdef')).toBe(
      '/votes/in/2026/house/h-0123456789abcdef',
    );
  });
});

describe('renderUrlset', () => {
  it('renders one <url> per path with lastmod', () => {
    expect(renderUrlset(ORIGIN, ['/', '/lookup'], LAST_MODIFIED)).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        '<url><loc>https://example.invalid/</loc><lastmod>2026-12-20T02:58:20.000Z</lastmod></url>',
        '<url><loc>https://example.invalid/lookup</loc><lastmod>2026-12-20T02:58:20.000Z</lastmod></url>',
        '</urlset>',
        '',
      ].join('\n'),
    );
  });

  it('omits lastmod when the data was never loaded', () => {
    expect(renderUrlset(ORIGIN, ['/', '/lookup'], null)).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        '<url><loc>https://example.invalid/</loc></url>',
        '<url><loc>https://example.invalid/lookup</loc></url>',
        '</urlset>',
        '',
      ].join('\n'),
    );
  });

  it('escapes an ampersand in a path', () => {
    expect(renderUrlset(ORIGIN, ['/a&b'], null)).toContain(
      '<loc>https://example.invalid/a&amp;b</loc>',
    );
  });

  it('parses as XML in the sitemap namespace', () => {
    const document = parseXml(renderUrlset(ORIGIN, ['/', '/a&b'], LAST_MODIFIED));
    expect(document.documentElement.localName).toBe('urlset');
    expect(document.documentElement.namespaceURI).toBe(SITEMAP_NAMESPACE);
    expect([...document.getElementsByTagName('loc')].map((loc) => loc.textContent)).toEqual([
      'https://example.invalid/',
      'https://example.invalid/a&b',
    ]);
  });

  it('refuses zero paths, more than the protocol allows, and a path without a leading slash', () => {
    expect(() => renderUrlset(ORIGIN, [], null)).toThrow(/^impossible: /);
    expect(() =>
      renderUrlset(
        ORIGIN,
        Array.from({ length: MAX_URLS_PER_SITEMAP + 1 }, (_, index) => `/p/${index}`),
        null,
      ),
    ).toThrow(/^impossible: 50001 URLs/);
    expect(() => renderUrlset(ORIGIN, ['lookup'], null)).toThrow(/^impossible: /);
  });

  it('accepts exactly the protocol limit', () => {
    const text = renderUrlset(
      ORIGIN,
      Array.from({ length: MAX_URLS_PER_SITEMAP }, (_, index) => `/p/${index}`),
      null,
    );
    expect(text.match(/<url>/g)).toHaveLength(MAX_URLS_PER_SITEMAP);
  });
});

describe('renderSitemapIndex', () => {
  it('lists each group file with lastmod', () => {
    expect(renderSitemapIndex(ORIGIN, ['pages', 'bills'], LAST_MODIFIED)).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        '<sitemap><loc>https://example.invalid/sitemap-pages.xml</loc><lastmod>2026-12-20T02:58:20.000Z</lastmod></sitemap>',
        '<sitemap><loc>https://example.invalid/sitemap-bills.xml</loc><lastmod>2026-12-20T02:58:20.000Z</lastmod></sitemap>',
        '</sitemapindex>',
        '',
      ].join('\n'),
    );
  });

  it('omits lastmod when never loaded, and parses in the sitemap namespace', () => {
    const text = renderSitemapIndex(ORIGIN, ['pages'], null);
    expect(text).not.toContain('lastmod');
    const document = parseXml(text);
    expect(document.documentElement.localName).toBe('sitemapindex');
    expect(document.documentElement.namespaceURI).toBe(SITEMAP_NAMESPACE);
  });

  it('refuses an index with no sitemap', () => {
    expect(() => renderSitemapIndex(ORIGIN, [], null)).toThrow(/^impossible: /);
  });
});
