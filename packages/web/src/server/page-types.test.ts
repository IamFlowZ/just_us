import { describe, expect, it } from 'vitest';
import {
  classifyBuiltPage,
  classifyBuiltPageAgainst,
  PAGE_TYPE_NAMES,
  PAGE_TYPES,
  type PageTypeDefinition,
} from './page-types.js';

const BUDGETS = { javaScriptAllowed: false, documentBudgetKibibytes: 60, fontBudgetKibibytes: 40 };

describe('classifyBuiltPage', () => {
  it('classifies the home page and the not-found page', () => {
    expect(classifyBuiltPage('index.html')).toEqual({ kind: 'classified', pageType: 'home' });
    expect(classifyBuiltPage('404.html')).toEqual({ kind: 'classified', pageType: 'notFound' });
  });

  it('classifies a legislator page by its slug path (M2-06)', () => {
    expect(classifyBuiltPage('legislators/todd-young/index.html')).toEqual({
      kind: 'classified',
      pageType: 'legislator',
    });
    expect(classifyBuiltPage('legislators/andy-zay/index.html').kind).toBe('classified');
  });

  it.each([
    'legislators/index.html',
    'legislators/a/b/index.html',
    'legislators/Todd/index.html',
    'legislators/todd--young/index.html',
    'legislators/todd-young.html',
  ])('leaves %s unclassified', (relativePath) => {
    expect(classifyBuiltPage(relativePath)).toEqual({ kind: 'unclassified', relativePath });
  });

  it('reports a page that matches no type, so no page escapes a budget', () => {
    // Vote pages have no row yet (M2-08); bill pages do since M2-07.
    expect(classifyBuiltPage('votes/us/119/1/house/1/index.html')).toEqual({
      kind: 'unclassified',
      relativePath: 'votes/us/119/1/house/1/index.html',
    });
    // Anchored patterns: a nested index.html is not the home page.
    expect(classifyBuiltPage('about/index.html').kind).toBe('unclassified');
  });

  it('reports a page that matches two types as ambiguous, naming both', () => {
    const overlapping = {
      everything: { ...BUDGETS, builtPathPattern: /\.html$/ },
      home: { ...BUDGETS, builtPathPattern: /^index\.html$/ },
    } as const satisfies Record<string, PageTypeDefinition>;
    expect(classifyBuiltPageAgainst('index.html', overlapping)).toEqual({
      kind: 'ambiguous',
      relativePath: 'index.html',
      matches: ['everything', 'home'],
    });
  });
});

describe('PAGE_TYPES', () => {
  it('ships no JavaScript on the static page types, within the design budgets', () => {
    expect(PAGE_TYPE_NAMES).toEqual(['home', 'notFound', 'lookup', 'legislator', 'bill']);
    for (const name of ['home', 'notFound', 'legislator'] as const) {
      expect(PAGE_TYPES[name]).toMatchObject({
        javaScriptAllowed: false,
        documentBudgetKibibytes: 60,
        fontBudgetKibibytes: 40,
      });
    }
  });

  it('allows JavaScript on the lookup form page only, within 90 KiB (M2-09 §3.7)', () => {
    expect(PAGE_TYPES.lookup).toMatchObject({
      javaScriptAllowed: true,
      documentBudgetKibibytes: 90,
      fontBudgetKibibytes: 40,
    });
    expect(classifyBuiltPage('lookup/index.html')).toEqual({
      kind: 'classified',
      pageType: 'lookup',
    });
    expect(classifyBuiltPage('lookup/results/index.html').kind).toBe('unclassified');
  });

  it('gives bill pages an 80 KiB document budget and no JavaScript (M2-07 Q2)', () => {
    expect(PAGE_TYPES.bill).toMatchObject({
      javaScriptAllowed: false,
      documentBudgetKibibytes: 80,
      fontBudgetKibibytes: 40,
    });
  });
});

describe('classifyBuiltPage: bill pages (M2-07 H2)', () => {
  it.each([
    'bills/us/119/hr/1/index.html',
    'bills/in/2026/hr/1/index.html',
    'bills/in/2026/hb/1001/index.html',
    'bills/in/2018ss1/sb/2/index.html',
  ])('%s is a bill page, never ambiguous', (path) => {
    expect(classifyBuiltPage(path)).toEqual({ kind: 'classified', pageType: 'bill' });
  });

  it.each([
    'bills/us/119/hr/0/index.html',
    'bills/xx/119/hr/1/index.html',
    'bills/us/119/hr/1.html',
  ])('%s is not', (path) => {
    expect(classifyBuiltPage(path).kind).toBe('unclassified');
  });
});
