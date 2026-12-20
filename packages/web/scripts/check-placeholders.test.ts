import { describe, expect, it } from 'vitest';
import { builtSiteFromText } from './built-site.js';
import {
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
