/**
 * The methodology route (pages/methodology.astro) through the Container API (M2-03 T1, T7, T8). The
 * database edge is replaced: readDataFreshness returns the state under test. This file lives outside
 * src/pages because Astro routes every .ts file there as an endpoint. Dakota's facts were filled on
 * 2026-12-21, so the page renders no placeholder mark. The policy documents' route is covered by
 * policy-document-route.a11y.test.ts.
 */
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BaseLayout from '@/layouts/base-layout.astro';
import type { DataFreshness } from '@/server/data-freshness';
import {
  METHODOLOGY_NAV_LABEL,
  methodologySections,
  NO_COOKIES_SENTENCE,
  PAGE_COUNT_SENTENCES,
} from '@/server/methodology/methodology-copy';
import { PLACEHOLDER_MARKER } from '@/server/methodology/methodology-placeholders';
import { CORRECTIONS_EMAIL_HREF } from '@/server/methodology/site-operator';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { renderAstroComponent } from '@/testing/render-astro';
import { FRESHNESS_STATES, LOADED } from '@/testing/representative-data';
import ContentBlocks from './components/methodology/content-blocks.astro';
import MethodologyInline from './components/methodology/methodology-inline.astro';
import MethodologyRoute from './pages/methodology.astro';

const freshnessUnderTest = vi.hoisted(() => ({ current: undefined as DataFreshness | undefined }));

vi.mock('@/server/build-database', () => ({
  getBuildDatabase: async () => ({ placeholder: 'no database in template tests' }),
}));

vi.mock('@/server/data-freshness', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/data-freshness')>();
  return {
    ...original,
    readDataFreshness: async (): Promise<DataFreshness> => {
      if (freshnessUnderTest.current === undefined) {
        throw new Error('set freshnessUnderTest.current before rendering a page');
      }
      return freshnessUnderTest.current;
    },
  };
});

function parse(html: string): Document {
  return new JSDOM(html).window.document;
}

describe.each([
  ['open', true],
  ['closed', false],
])('pages/methodology.astro, digest sign-up %s', (_name, isSignupOpen) => {
  const METHODOLOGY_SECTIONS = methodologySections(isSignupOpen);
  const METHODOLOGY_SECTION_IDS = METHODOLOGY_SECTIONS.map(({ id }) => id);

  beforeEach(() => {
    freshnessUnderTest.current = LOADED;
    vi.stubGlobal('__DIGEST_SIGNUP_OPEN__', isSignupOpen);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers the digest only while it can be asked for', async () => {
    const text = parse(await renderAstroComponent(MethodologyRoute, {})).body.textContent ?? '';
    expect(text.includes('you can ask for an email digest')).toBe(isSignupOpen);
    expect(text.includes('An email digest is planned but is not available yet.')).toBe(
      !isSignupOpen,
    );
  });

  it('is a complete document with one h1, the title, no script and no inline handlers (T1)', async () => {
    const html = await renderAstroComponent(MethodologyRoute, {});
    // The container omits the doctype; the built pages carry it (build.integration.test.ts).
    expect(html).toMatch(/^<html lang="en">/);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>How this site works<\/h1>/);
    expect(html).toContain('<title>How this site works | just us</title>');
    expect(html).not.toContain('<script');
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });

  it('has h2s in section order, each targeted by exactly one nav link, no deeper headings (T7)', async () => {
    const document = parse(await renderAstroComponent(MethodologyRoute, {}));
    const main = document.querySelector('main');
    const headings = [...(main?.querySelectorAll('h1, h2, h3, h4, h5, h6') ?? [])];
    expect(headings.map((heading) => heading.tagName)).toEqual([
      'H1',
      ...METHODOLOGY_SECTION_IDS.map(() => 'H2'),
    ]);
    const h2s = [...(main?.querySelectorAll('h2') ?? [])];
    expect(h2s.map((heading) => heading.id)).toEqual([...METHODOLOGY_SECTION_IDS]);
    expect(h2s.map((heading) => heading.textContent?.trim())).toEqual(
      METHODOLOGY_SECTIONS.map((section) => section.heading),
    );
    const nav = document.querySelector(`nav[aria-label="${METHODOLOGY_NAV_LABEL}"]`);
    const fragments = [...(nav?.querySelectorAll('a') ?? [])].map((anchor) =>
      anchor.getAttribute('href'),
    );
    expect(fragments).toEqual(METHODOLOGY_SECTION_IDS.map((id) => `#${id}`));
    for (const id of METHODOLOGY_SECTION_IDS) {
      expect(document.querySelectorAll(`[id="${id}"]`), id).toHaveLength(1);
    }
    const sections = [...(main?.querySelectorAll('section') ?? [])];
    expect(sections.map((section) => section.getAttribute('aria-labelledby'))).toEqual([
      ...METHODOLOGY_SECTION_IDS,
    ]);
  });

  it.each(FRESHNESS_STATES)('has no axe findings, data %s (T8)', async (_state, freshness) => {
    freshnessUnderTest.current = freshness;
    const findings = await runAxeOnHtml(await renderAstroComponent(MethodologyRoute, {}));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('renders no placeholder mark now that the facts are filled', async () => {
    const html = await renderAstroComponent(MethodologyRoute, {});
    expect(html).not.toContain(PLACEHOLDER_MARKER);
    expect(html).not.toContain('<mark');
    expect(html).not.toContain('data-placeholder');
  });

  it('links the corrections address and both policy documents', async () => {
    const html = await renderAstroComponent(MethodologyRoute, {});
    expect(html).toContain(`href="${CORRECTIONS_EMAIL_HREF}"`);
    expect(html).toContain('href="/methodology/contributor-license-agreement"');
    expect(html).toContain('href="/methodology/trademark-policy"');
    expect(html).toContain('Dakota Lewallen');
  });

  it('links each official source and states the cookie claim pinned by T9', async () => {
    const html = await renderAstroComponent(MethodologyRoute, {});
    for (const href of [
      'https://www.congress.gov/',
      'https://www.senate.gov/',
      'https://openstates.org/',
      'https://iga.in.gov/',
      'https://geocoding.geo.census.gov/',
    ]) {
      expect(html).toContain(`href="${href}"`);
    }
    // NO_COOKIES_SENTENCE exists only together with the no-Set-Cookie tests (lookup-response.test.ts,
    // lookup-route.integration.test.ts); see its JSDoc.
    const pageText = parse(html).body.textContent?.replace(/\s+/g, ' ');
    expect(pageText).toContain(NO_COOKIES_SENTENCE);
    expect(pageText).toContain(PAGE_COUNT_SENTENCES);
  });

  it('links the footer to this page (T13)', async () => {
    const html = await renderAstroComponent(MethodologyRoute, {});
    expect(html).toContain('<a href="/methodology">Read how this site works</a>');
  });
});

describe('components/methodology/methodology-inline.astro', () => {
  it('renders text, a link and code with no whitespace between parts', async () => {
    const html = await renderAstroComponent(MethodologyInline, {
      parts: [
        'Before ',
        { kind: 'link', text: 'a source', href: 'https://example.org/' },
        ', then ',
        { kind: 'code', text: 'git commit -s' },
        '.',
      ],
    });
    expect(html.trim()).toBe(
      'Before <a href="https://example.org/">a source</a>, then <code>git commit -s</code>.',
    );
  });

  it('escapes code text', async () => {
    const html = await renderAstroComponent(MethodologyInline, {
      parts: [{ kind: 'code', text: 'Signed-off-by: A <a@example.org>' }],
    });
    expect(html.trim()).toBe('<code>Signed-off-by: A &lt;a@example.org&gt;</code>');
  });

  it('escapes text: copy can never inject markup', async () => {
    const html = await renderAstroComponent(MethodologyInline, { parts: ['<b>x</b> & y'] });
    expect(html.trim()).toBe('&lt;b&gt;x&lt;/b&gt; &amp; y');
    const findings = await runAxeOnHtml(
      await renderAstroComponent(
        BaseLayout,
        {
          pageTitle: 'Fragment',
          description: 'Fragment under test.',
          freshness: LOADED,
          share: null,
        },
        `<p>${html}</p>`,
      ),
    );
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });
});

describe('components/methodology/content-blocks.astro', () => {
  it('renders paragraphs and bulleted lists, with no axe findings', async () => {
    const html = await renderAstroComponent(ContentBlocks, {
      blocks: [
        { kind: 'paragraph', parts: ['First.'] },
        {
          kind: 'list',
          items: [['One.'], ['Two ', { kind: 'link', text: 'home', href: '/' }, '.']],
        },
      ],
    });
    const fragment = parse(`<body>${html}</body>`);
    expect([...fragment.querySelectorAll('p')].map((p) => p.textContent?.trim())).toEqual([
      'First.',
    ]);
    expect([...fragment.querySelectorAll('ul > li')].map((li) => li.textContent?.trim())).toEqual([
      'One.',
      'Two home.',
    ]);
    const findings = await runAxeOnHtml(
      await renderAstroComponent(
        BaseLayout,
        {
          pageTitle: 'Fragment',
          description: 'Fragment under test.',
          freshness: LOADED,
          share: null,
        },
        html,
      ),
    );
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });
});
