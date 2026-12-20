import { describe, expect, it } from 'vitest';
import type { PageTypeDefinition } from '../src/server/page-types.js';
import { AUDIT_CHECKS, auditBuiltSite, countPagesByType, formatPageCounts } from './audit-dist.js';
import { builtSiteFromText } from './built-site.js';

const PAGE_TYPES_UNDER_TEST = {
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
      ['home', 1],
      ['about', 0],
    ]);
    expect(formatPageCounts(counts)).toBe('  home: 1 page\n  about: 0 pages');
  });
});
