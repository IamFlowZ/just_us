import { describe, expect, it } from 'vitest';
import { POLICY_DOCUMENTS } from './methodology/policy-documents.js';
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

  it('classifies the legislators index as its own type (M2-15), never as a legislator page', () => {
    expect(classifyBuiltPage('legislators/index.html')).toEqual({
      kind: 'classified',
      pageType: 'legislatorIndex',
    });
    // A legislator whose slug is "index" is still a legislator page.
    expect(classifyBuiltPage('legislators/index/index.html')).toEqual({
      kind: 'classified',
      pageType: 'legislator',
    });
  });

  it('classifies the methodology page as its own type (M2-03) and nothing near it', () => {
    expect(classifyBuiltPage('methodology/index.html')).toEqual({
      kind: 'classified',
      pageType: 'methodology',
    });
    for (const path of ['methodology.html', 'methodology/x/index.html', 'Methodology/index.html']) {
      expect(classifyBuiltPage(path).kind, path).toBe('unclassified');
    }
  });

  it('classifies each policy document under /methodology as a policyDocument page (M2-03 fill), and nothing near it', () => {
    for (const { path } of POLICY_DOCUMENTS) {
      expect(classifyBuiltPage(`${path.slice(1)}/index.html`), path).toEqual({
        kind: 'classified',
        pageType: 'policyDocument',
      });
    }
    for (const path of [
      'methodology/contributor-license-agreement.html',
      'methodology/trademark-policy/x/index.html',
      'methodology/privacy-policy/index.html',
      'contributor-license-agreement/index.html',
    ]) {
      expect(classifyBuiltPage(path).kind, path).toBe('unclassified');
    }
  });

  it.each([
    'legislators/a/b/index.html',
    'legislators/Todd/index.html',
    'legislators/todd--young/index.html',
    'legislators/todd-young.html',
  ])('leaves %s unclassified', (relativePath) => {
    expect(classifyBuiltPage(relativePath)).toEqual({ kind: 'unclassified', relativePath });
  });

  it('reports a page that matches no type, so no page escapes a budget', () => {
    expect(classifyBuiltPage('about/us/index.html')).toEqual({
      kind: 'unclassified',
      relativePath: 'about/us/index.html',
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

describe('classifyBuiltPage on vote pages (M2-08)', () => {
  it.each([
    'votes/us/119/2/house/100/index.html',
    'votes/us/119/2/senate/244/index.html',
    'votes/in/2026/senate/231/index.html',
    'votes/in/2026/house/h-0123456789abcdef/index.html',
    'votes/in/2018ss1/house/3/index.html',
  ])('classifies %s as a vote page', (relativePath) => {
    expect(classifyBuiltPage(relativePath)).toEqual({ kind: 'classified', pageType: 'vote' });
  });

  it.each([
    'votes/index.html',
    'votes/us/119/3/house/100/index.html',
    'votes/us/119/2/house/index.html',
    'votes/in/2026/assembly/1/index.html',
    'votes/in/2026/house/h-xyz/index.html',
    'legislators/jane-doe/index.html',
    'bills/us/119/hr/1/index.html',
  ])('does not classify %s as a vote page', (relativePath) => {
    expect(classifyBuiltPage(relativePath)).not.toEqual({ kind: 'classified', pageType: 'vote' });
  });
});

describe('PAGE_TYPES', () => {
  it('ships no JavaScript on the static page types, within the design budgets', () => {
    expect(PAGE_TYPE_NAMES).toEqual([
      'home',
      'notFound',
      'lookup',
      'legislatorIndex',
      'methodology',
      'policyDocument',
      'legislator',
      'bill',
      'vote',
    ]);
    for (const name of [
      'home',
      'notFound',
      'legislatorIndex',
      'methodology',
      'policyDocument',
      'legislator',
      'vote',
    ] as const) {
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
