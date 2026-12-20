import { describe, expect, it } from 'vitest';
import type { PageTypeDefinition } from '../src/server/page-types.js';
import { AUDIT_CHECKS, auditBuiltSite, countPagesByType, formatPageCounts } from './audit-dist.js';
import { builtSiteFromText } from './built-site.js';

const PAGE_TYPES_UNDER_TEST = {
  lookup: {
    builtPathPattern: /^lookup\/index\.html$/,
    javaScriptAllowed: true,
    documentBudgetKibibytes: 90,
    fontBudgetKibibytes: 40,
  },
  home: {
    builtPathPattern: /^index\.html$/,
    javaScriptAllowed: false,
    documentBudgetKibibytes: 60,
    fontBudgetKibibytes: 40,
  },
  about: {
    builtPathPattern: /^about\/index\.html$/,
    javaScriptAllowed: false,
    documentBudgetKibibytes: 60,
    fontBudgetKibibytes: 40,
  },
} as const satisfies Record<string, PageTypeDefinition>;

const STYLESHEET = '_astro/site.css';
const MOTION_CSS = '@media (prefers-reduced-motion:reduce){*{animation-duration:.01ms!important}}';

function page(body: string, options: { readonly head?: string } = {}): string {
  return `<!DOCTYPE html><html lang="en"><head><title>t</title><link rel="stylesheet" href="/${STYLESHEET}">${options.head ?? ''}</head><body><a class="skip-link" href="#main-content">Skip to main content</a><main id="main-content"><h1>Title</h1>${body}</main></body></html>`;
}

function audit(files: Readonly<Record<string, string>>) {
  return auditBuiltSite(
    builtSiteFromText({ [STYLESHEET]: MOTION_CSS, ...files }),
    PAGE_TYPES_UNDER_TEST,
  );
}

const checksOf = (failures: ReturnType<typeof audit>) => failures.map((failure) => failure.check);

describe('auditBuiltSite', () => {
  it('passes a clean site with resolving links', () => {
    expect(
      audit({
        'index.html': page('<p><a href="/about">About</a></p>'),
        'about/index.html': page('<p><a href="/">Home</a></p>'),
      }),
    ).toEqual([]);
  });

  it('accepts the sitemap files and robots.txt as known non-page files (M2-15)', () => {
    const site = {
      'index.html': page('<p><a href="/about">About</a></p>'),
      'about/index.html': page('<p><a href="/">Home</a></p>'),
      'sitemap.xml': '<?xml version="1.0" encoding="UTF-8"?><sitemapindex/>',
      'sitemap-pages.xml': '<?xml version="1.0" encoding="UTF-8"?><urlset/>',
      'robots.txt': 'User-agent: *\n',
    };
    expect(audit(site)).toEqual([]);
    expect(
      [...countPagesByType(builtSiteFromText(site), PAGE_TYPES_UNDER_TEST).values()].reduce(
        (sum, count) => sum + count,
        0,
      ),
    ).toBe(2);
  });

  it('fails a <script> or an inline handler on a static page type', () => {
    const failures = audit({
      'index.html': page('<p onclick="x()">Hi</p>', {
        head: '<script type="module" src="/_astro/a.js"></script>',
      }),
      '_astro/a.js': 'export {}',
    });
    expect(checksOf(failures)).toEqual([AUDIT_CHECKS.javaScript, AUDIT_CHECKS.javaScript]);
  });

  it('fails a dangling internal link and a missing fragment target', () => {
    const failures = audit({ 'index.html': page('<a href="/nowhere">x</a><a href="#gone">y</a>') });
    expect(failures).toEqual([
      {
        relativePath: 'index.html',
        check: AUDIT_CHECKS.brokenLink,
        detail: '/nowhere resolves to no built file',
      },
      {
        relativePath: 'index.html',
        check: AUDIT_CHECKS.missingFragment,
        detail: '#gone has no element with that id',
      },
    ]);
  });

  it('fails a missing #main-content: the skip link dangles and the structure is wrong', () => {
    const html = page('').replace('<main id="main-content">', '<main>');
    expect(checksOf(audit({ 'index.html': html }))).toEqual([
      AUDIT_CHECKS.missingFragment,
      AUDIT_CHECKS.documentStructure,
    ]);
  });

  it('fails two h1s and a missing lang', () => {
    const html = page('<h1>Second</h1>').replace('<html lang="en">', '<html>');
    expect(checksOf(audit({ 'index.html': html }))).toEqual([
      AUDIT_CHECKS.documentStructure,
      AUDIT_CHECKS.documentStructure,
    ]);
  });

  it('fails when the skip link is not the first focusable element', () => {
    const html = page('').replace('<body>', '<body><a href="/">Home</a>');
    expect(checksOf(audit({ 'index.html': html }))).toEqual([AUDIT_CHECKS.skipLink]);
  });

  it('fails an unclassified page', () => {
    expect(audit({ 'index.html': page(''), 'stray/index.html': page('') })).toEqual([
      {
        relativePath: 'stray/index.html',
        check: AUDIT_CHECKS.unclassified,
        detail: 'matches no page type',
      },
    ]);
  });

  it('fails when no linked stylesheet has the reduced-motion rule', () => {
    const failures = auditBuiltSite(
      builtSiteFromText({ [STYLESHEET]: 'body{color:red}', 'index.html': page('') }),
      PAGE_TYPES_UNDER_TEST,
    );
    expect(checksOf(failures)).toEqual([AUDIT_CHECKS.reducedMotion]);
  });

  it('fails a client chunk that contains server database code', () => {
    const failures = audit({
      'index.html': page(''),
      '_astro/island.js': 'import "drizzle-orm";',
    });
    expect(failures).toEqual([
      {
        relativePath: '_astro/island.js',
        check: AUDIT_CHECKS.serverCodeInClient,
        detail: 'contains "drizzle-orm": a browser chunk imports server code',
      },
    ]);
  });

  describe('on a page type with JavaScript (M2-09)', () => {
    const ISLAND =
      '<astro-island component-url="/_astro/form.js" renderer-url="/_astro/client.js"></astro-island>';
    const RUNTIME = {
      '_astro/form.js': 'import{a}from"./runtime.js";',
      '_astro/client.js': 'import{b}from"./runtime.js";',
      '_astro/runtime.js': '',
    };

    it('passes a same-origin island whose imports all resolve, with a URL-free inline script', () => {
      expect(
        audit({
          'index.html': page(''),
          'lookup/index.html': page(ISLAND, {
            head: '<script>(function(){self.Astro={}})();</script>',
          }),
          ...RUNTIME,
        }),
      ).toEqual([]);
    });

    it('fails an island module that resolves to no file, and an import inside one', () => {
      const failures = audit({
        'index.html': page(''),
        'lookup/index.html': page(ISLAND),
        '_astro/form.js': 'import{a}from"./runtime.js";',
        '_astro/runtime.js': 'import"./gone.js";',
      });
      expect(failures).toEqual([
        {
          relativePath: 'lookup/index.html',
          check: AUDIT_CHECKS.unresolvedModule,
          detail: '<astro-island renderer-url="/_astro/client.js"> resolves to no built file',
        },
        {
          relativePath: 'lookup/index.html',
          check: AUDIT_CHECKS.unresolvedModule,
          detail: '_astro/runtime.js imports "./gone.js", which resolves to no built file',
        },
      ]);
    });

    it('fails a third-party component-url, script src, or URL in an inline script', () => {
      const failures = audit({
        'index.html': page(''),
        'lookup/index.html': page(
          '<astro-island component-url="https://cdn.example/form.js" renderer-url="/_astro/client.js"></astro-island>',
          {
            head: '<script src="//cdn.example/analytics.js"></script><script>fetch("https://tracker.example/p")</script>',
          },
        ),
        ...RUNTIME,
      });
      expect(failures.map((failure) => [failure.check, failure.detail])).toEqual([
        [
          AUDIT_CHECKS.unresolvedModule,
          '<astro-island component-url="https://cdn.example/form.js"> resolves to no built file',
        ],
        [
          AUDIT_CHECKS.thirdPartyScript,
          'script //cdn.example/analytics.js is not a same-origin /_astro/ asset',
        ],
        [
          AUDIT_CHECKS.thirdPartyScript,
          'script https://cdn.example/form.js is not a same-origin /_astro/ asset',
        ],
        [AUDIT_CHECKS.thirdPartyScript, 'an inline script contains a URL'],
      ]);
    });

    it('fails a same-origin script outside /_astro/', () => {
      const failures = audit({
        'index.html': page(''),
        'lookup/index.html': page('', {
          head: '<script type="module" src="/scripts/x.js"></script>',
        }),
        'scripts/x.js': '',
      });
      expect(checksOf(failures)).toEqual([AUDIT_CHECKS.thirdPartyScript]);
    });

    it('fails an island on a page type without JavaScript', () => {
      const failures = audit({ 'index.html': page(ISLAND), ...RUNTIME });
      expect(checksOf(failures)).toEqual([AUDIT_CHECKS.javaScript]);
    });
  });

  describe('self-hosted fonts and styles (AC 5, tester defect D1)', () => {
    it.each([
      [
        'a third-party stylesheet',
        '<link rel="stylesheet" href="https://fonts.example/css?family=X">',
      ],
      ['a protocol-relative stylesheet', '<link rel="stylesheet" href="//fonts.example/a.css">'],
      [
        'a third-party preloaded font',
        '<link rel="preload" as="font" href="https://fonts.example/x.woff2" crossorigin>',
      ],
      [
        'a third-party preloaded style',
        '<link rel="preload" as="style" href="https://cdn.example/s.css">',
      ],
      ['any other cross-origin link', '<link rel="icon" href="https://cdn.example/favicon.ico">'],
    ])('fails %s', (_label, planted) => {
      const failures = audit({ 'index.html': page('', { head: planted }) });
      expect(checksOf(failures)).toEqual([AUDIT_CHECKS.thirdPartyAsset]);
    });

    it.each([
      [
        'an @import in a style element',
        '<style>@import url("https://fonts.example/a.css");</style>',
      ],
      ['a bare @import', "<style>@import 'https://fonts.example/a.css';</style>"],
      [
        'a url() in a style element',
        '<style>@font-face{src:url(https://fonts.example/x.woff2)}</style>',
      ],
      [
        'a protocol-relative url() in a style attribute',
        '<div style="background:url(//cdn.example/x.png)"></div>',
      ],
    ])('fails %s', (_label, planted) => {
      const failures = audit({ 'index.html': page(planted) });
      expect(checksOf(failures)).toEqual([AUDIT_CHECKS.thirdPartyAsset]);
    });

    it('fails a linked same-origin stylesheet that pulls from another origin', () => {
      const failures = audit({
        'index.html': page(''),
        [STYLESHEET]: `${MOTION_CSS}@import url(https://fonts.example/a.css);`,
      });
      expect(failures).toEqual([
        {
          relativePath: 'index.html',
          check: AUDIT_CHECKS.thirdPartyAsset,
          detail: `${STYLESHEET} imports or references another origin`,
        },
      ]);
    });

    it('passes same-origin and data: references, and a canonical link', () => {
      expect(
        audit({
          'index.html': page(
            '<div style="background:url(/_astro/a.png)"></div><style>.x{background:url(data:image/png;base64,AA==)}</style>',
            {
              head: '<link rel="preload" as="font" href="/_astro/x.woff2" crossorigin><link rel="canonical" href="https://example.invalid/">',
            },
          ),
          '_astro/x.woff2': 'w',
          '_astro/a.png': 'p',
        }),
      ).toEqual([]);
    });
  });
});

describe('countPagesByType', () => {
  it('counts classified pages per type in declaration order, zero included', () => {
    const site = builtSiteFromText({
      'index.html': page(''),
      'stray/index.html': page(''),
      [STYLESHEET]: MOTION_CSS,
    });
    const counts = countPagesByType(site, PAGE_TYPES_UNDER_TEST);
    expect([...counts]).toEqual([
      ['lookup', 0],
      ['home', 1],
      ['about', 0],
    ]);
    expect(formatPageCounts(counts)).toBe('  lookup: 0 pages\n  home: 1 page\n  about: 0 pages');
  });
});
