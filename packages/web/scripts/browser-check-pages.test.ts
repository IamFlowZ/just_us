import { describe, expect, it } from 'vitest';
import type { PageTypeDefinition } from '../src/server/page-types.js';
import { selectBrowserCheckPages } from './browser-check-pages.js';
import { builtSiteFromText } from './built-site.js';

const BUDGETS = { javaScriptAllowed: false, documentBudgetKibibytes: 60, fontBudgetKibibytes: 40 };
const PAGE_TYPES_UNDER_TEST = {
  home: { ...BUDGETS, builtPathPattern: /^index\.html$/ },
  legislator: { ...BUDGETS, builtPathPattern: /^legislators\/[a-z-]+\/index\.html$/ },
  vote: { ...BUDGETS, builtPathPattern: /^votes\/\d+\/index\.html$/ },
} as const satisfies Record<string, PageTypeDefinition>;

describe('selectBrowserCheckPages', () => {
  it('picks the first page in path order and the largest page of each type', () => {
    const site = builtSiteFromText({
      'legislators/todd-young/index.html': 'x'.repeat(500),
      'legislators/andre-carson/index.html': 'x'.repeat(900),
      'legislators/allissa-impink/index.html': 'x'.repeat(100),
      'index.html': 'home',
    });
    expect(selectBrowserCheckPages(site, PAGE_TYPES_UNDER_TEST)).toEqual([
      { pageType: 'home', relativePath: 'index.html', reason: 'first-and-largest' },
      {
        pageType: 'legislator',
        relativePath: 'legislators/allissa-impink/index.html',
        reason: 'first',
      },
      {
        pageType: 'legislator',
        relativePath: 'legislators/andre-carson/index.html',
        reason: 'largest',
      },
    ]);
  });

  it('de-duplicates when the first page is also the largest', () => {
    const site = builtSiteFromText({
      'legislators/a-b/index.html': 'x'.repeat(900),
      'legislators/c-d/index.html': 'x'.repeat(100),
    });
    expect(selectBrowserCheckPages(site, PAGE_TYPES_UNDER_TEST)).toEqual([
      {
        pageType: 'legislator',
        relativePath: 'legislators/a-b/index.html',
        reason: 'first-and-largest',
      },
    ]);
  });

  it('gives a tie for largest to the earlier path, and counts bytes, not characters', () => {
    const site = builtSiteFromText({
      'votes/1/index.html': 'aaaa',
      'votes/2/index.html': 'éé',
      'votes/3/index.html': 'bbbb',
    });
    // 'éé' is 4 UTF-8 bytes, tied with the others: the first path wins, so one entry.
    expect(selectBrowserCheckPages(site, PAGE_TYPES_UNDER_TEST)).toEqual([
      { pageType: 'vote', relativePath: 'votes/1/index.html', reason: 'first-and-largest' },
    ]);
  });

  it('skips unclassified pages and types with no pages', () => {
    const site = builtSiteFromText({ 'stray.html': 'x'.repeat(10_000), 'index.html': 'home' });
    expect(selectBrowserCheckPages(site, PAGE_TYPES_UNDER_TEST)).toEqual([
      { pageType: 'home', relativePath: 'index.html', reason: 'first-and-largest' },
    ]);
  });
});
