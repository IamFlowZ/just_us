import { describe, expect, it } from 'vitest';
import { builtSiteFromText } from './built-site.js';
import {
  countPlaceholderMarkers,
  decodeCharacterReferences,
  findPlaceholders,
  formatPlaceholderFindings,
  MAX_PLACEHOLDER_REPORT_LINES,
} from './check-placeholders.js';

const page = (body: string): string =>
  `<!DOCTYPE html><html lang="en"><head><title>T</title></head><body><main>${body}</main></body></html>`;
const mark = (id: string): string =>
  `<mark class="bg-destructive" data-placeholder="${id}">PLACEHOLDER: what ${id} needs</mark>`;

describe('findPlaceholders', () => {
  it('passes a clean site', () => {
    expect(
      findPlaceholders(
        builtSiteFromText({ 'index.html': page('<p>Clean.</p>'), '404.html': page('<p>No.</p>') }),
      ),
    ).toEqual([]);
  });

  it('reports one page with two marks: count 2, ids in order', () => {
    const site = builtSiteFromText({
      'index.html': page('<p>Clean.</p>'),
      'methodology/index.html': page(`<p>${mark('repositoryUrl')} and ${mark('funding')}</p>`),
    });
    expect(findPlaceholders(site)).toEqual([
      { relativePath: 'methodology/index.html', count: 2, ids: ['repositoryUrl', 'funding'] },
    ]);
  });

  it('reports markers on two pages as two findings, and a bare marker with no ids', () => {
    const site = builtSiteFromText({
      'index.html': page('<footer>PLACEHOLDER: typed into a template</footer>'),
      'methodology/index.html': page(mark('funding')),
    });
    expect(findPlaceholders(site)).toEqual([
      { relativePath: 'index.html', count: 1, ids: [] },
      { relativePath: 'methodology/index.html', count: 1, ids: ['funding'] },
    ]);
  });

  it('scans HTML only: a marker in a stylesheet or script is ignored', () => {
    const site = builtSiteFromText({
      'index.html': page('<p>Clean.</p>'),
      '_astro/site.css': '/* PLACEHOLDER: not a page */',
      '_astro/chunk.js': '// PLACEHOLDER: not a page',
    });
    expect(findPlaceholders(site)).toEqual([]);
  });

  it('matches the marker exactly: upper case with its colon', () => {
    const site = builtSiteFromText({
      'index.html': page('<p>Some Indiana bills are placeholders. Placeholder: no.</p>'),
    });
    expect(findPlaceholders(site)).toEqual([]);
  });
});

describe('countPlaceholderMarkers and decodeCharacterReferences', () => {
  it.each([
    ['decimal colon', 'PLACEHOLDER&#58; x', 1],
    ['hex colon', 'PLACEHOLDER&#x3A; x', 1],
    ['named colon', 'PLACEHOLDER&colon; x', 1],
    ['encoded letters', '&#80;LACEHOLDER: x', 1],
    ['split by a tag', 'PLACE<wbr>HOLDER: x', 1],
    ['split by an element', '<b>PLACE</b>HOLDER<i>:</i> x', 1],
    ['in an attribute', '<a title="PLACEHOLDER: x">y</a>', 1],
    ['a real mark', '<mark data-placeholder="funding">PLACEHOLDER: x</mark>', 1],
    ['two marks', '<mark>PLACEHOLDER: a</mark> <mark>PLACEHOLDER: b</mark>', 2],
    ['double-encoded stays encoded', 'PLACEHOLDER&amp;#58; x', 0],
    ['lower case prose', 'placeholders: none', 0],
  ] as const)('%s', (_label, html, expected) => {
    expect(countPlaceholderMarkers(html)).toBe(expected);
  });

  it('leaves unknown and out-of-range references as written', () => {
    expect(decodeCharacterReferences('&bogus; &#1114112; &amp;')).toBe('&bogus; &#1114112; &');
  });
});

describe('formatPlaceholderFindings', () => {
  it('lists each page with its count and ids', () => {
    expect(
      formatPlaceholderFindings([
        { relativePath: 'methodology/index.html', count: 2, ids: ['repositoryUrl', 'funding'] },
        { relativePath: 'index.html', count: 1, ids: [] },
      ]),
    ).toBe(
      [
        '  methodology/index.html: 2 placeholder(s): repositoryUrl, funding',
        '  index.html: 1 placeholder(s)',
      ].join('\n'),
    );
  });

  it('caps the report and counts what it left out', () => {
    const findings = Array.from({ length: MAX_PLACEHOLDER_REPORT_LINES + 7 }, (_, index) => ({
      relativePath: `bills/${index}/index.html`,
      count: 1,
      ids: [],
    }));
    const lines = formatPlaceholderFindings(findings).split('\n');
    expect(lines).toHaveLength(MAX_PLACEHOLDER_REPORT_LINES + 1);
    expect(lines.at(-1)).toBe('… and 7 more lines');
  });
});
