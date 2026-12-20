import { describe, expect, it } from 'vitest';
import { builtSiteFromText } from './built-site.js';
import {
  collectModuleClosure,
  listImportSpecifiers,
  partitionPageModuleUrls,
} from './island-assets.js';
import { extractPageFacts } from './page-facts.js';

const pageOf = (body: string): string =>
  `<!DOCTYPE html><html><head></head><body>${body}</body></html>`;

describe("a page's module entries (PageFacts.moduleUrls) through partitionPageModuleUrls", () => {
  it('reads module scripts and all three island attributes, once each, in document order', () => {
    const html = pageOf(
      [
        '<script type="module" src="/_astro/page.js"></script>',
        '<script>inline()</script>',
        '<astro-island component-url="/_astro/form.js" renderer-url="/_astro/client.js" before-hydration-url="/_astro/before.js"></astro-island>',
        '<astro-island component-url="/_astro/other.js" renderer-url="/_astro/client.js" before-hydration-url=""></astro-island>',
      ].join(''),
    );
    expect(partitionPageModuleUrls(extractPageFacts(html).moduleUrls)).toEqual({
      sitePaths: [
        '_astro/page.js',
        '_astro/form.js',
        '_astro/client.js',
        '_astro/before.js',
        '_astro/other.js',
      ],
      crossOrigin: [],
    });
  });

  it('keeps cross-origin URLs apart so the audit can reject them, and drops empty ones', () => {
    const html = pageOf(
      '<script type="module" src=""></script><astro-island component-url="https://cdn.example/form.js" renderer-url="//cdn.example/r.js"></astro-island>',
    );
    expect(partitionPageModuleUrls(extractPageFacts(html).moduleUrls)).toEqual({
      sitePaths: [],
      crossOrigin: ['https://cdn.example/form.js', '//cdn.example/r.js'],
    });
  });
});

describe('listImportSpecifiers', () => {
  it('reads minified named, default, namespace and side-effect imports, and re-exports', () => {
    const source = [
      'import{a as b,c}from"./named.js";',
      'import d from"./default.js";',
      'import d2,{e}from"./mixed.js";',
      'import*as ns from"./namespace.js";',
      'import"./side-effect.js";',
      'export{f}from"./re-export.js";',
      'export*from"./star.js";',
      "import g from '../spaced.js'",
    ].join('');
    expect(listImportSpecifiers(source)).toEqual([
      './named.js',
      './default.js',
      './mixed.js',
      './namespace.js',
      './side-effect.js',
      './re-export.js',
      './star.js',
      '../spaced.js',
    ]);
  });

  it('reads quoted and backtick literal dynamic imports, not computed ones or import.meta', () => {
    const interpolated = ['import(`./t', '$', '{x}.js`)'].join('');
    const source = `const a=()=>import("./lazy.js"),b=()=>import(\`./tick.js\`),c=x=>import(x),d=import.meta.url,e=()=>${interpolated};`;
    expect(listImportSpecifiers(source)).toEqual(['./lazy.js', './tick.js']);
  });

  it('matches the real build: Rolldown output, which M2-04’s regex missed', () => {
    expect(
      listImportSpecifiers(
        'import{A as e,C as t}from"./runtime-dom.esm-bundler.yz9shiU5.js";function A(e){}',
      ),
    ).toEqual(['./runtime-dom.esm-bundler.yz9shiU5.js']);
  });
});

describe('collectModuleClosure', () => {
  const site = builtSiteFromText({
    '_astro/form.js':
      'import{a}from"./runtime.js";import"./style-helper.js";const l=()=>import("./lazy.js");',
    '_astro/client.js': 'import{b}from"./runtime.js";',
    '_astro/runtime.js': 'export*from"./shared.js";',
    '_astro/shared.js': 'import{c}from"./runtime.js";',
    '_astro/style-helper.js': '',
    '_astro/lazy.js': 'import"/_astro/shared.js";',
  });

  it('follows every import transitively, deduplicated, through cycles', () => {
    expect(collectModuleClosure(site, ['_astro/form.js', '_astro/client.js'])).toEqual({
      files: [
        '_astro/form.js',
        '_astro/client.js',
        '_astro/runtime.js',
        '_astro/style-helper.js',
        '_astro/lazy.js',
        '_astro/shared.js',
      ],
      unresolved: [],
    });
  });

  it('reports a missing entry, a missing file and a bare or absolute-URL specifier instead of dropping them', () => {
    const broken = builtSiteFromText({
      '_astro/a.js': 'import"./missing.js";import"vue";import("https://cdn.example/x.js");',
    });
    expect(collectModuleClosure(broken, ['_astro/a.js', '_astro/gone.js'])).toEqual({
      files: ['_astro/a.js'],
      unresolved: [
        { from: '(page)', specifier: '_astro/gone.js' },
        { from: '_astro/a.js', specifier: './missing.js' },
        { from: '_astro/a.js', specifier: 'vue' },
        { from: '_astro/a.js', specifier: 'https://cdn.example/x.js' },
      ],
    });
  });
});
