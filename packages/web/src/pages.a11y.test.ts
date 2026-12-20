/**
 * The pages (src/pages) through the Container API, with both freshness states. This file lives
 * outside src/pages because Astro routes every .ts file there as an endpoint. Pages query in their
 * frontmatter, so the database edge is replaced: getBuildDatabase hands out a placeholder and
 * readDataFreshness returns the state under test. The real read path is covered by
 * build.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataFreshness } from '@/server/data-freshness';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { renderAstroComponent } from '@/testing/render-astro';
import { FRESHNESS_STATES, NEVER_LOADED } from '@/testing/representative-data';
import NotFoundPage from './pages/404.astro';
import HomePage from './pages/index.astro';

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

const PAGES = [
  ['index.astro', HomePage],
  ['404.astro', NotFoundPage],
] as const;

describe('index.astro links', () => {
  it('links the legislators index from the body as well as the header (M2-15)', async () => {
    freshnessUnderTest.current = NEVER_LOADED;
    const html = await renderAstroComponent(HomePage, {});
    expect(html).toContain(
      'Or <a href="/legislators">see every Indiana legislator by chamber</a>.',
    );
    expect(html.match(/href="\/legislators"/g)).toHaveLength(2);
  });
});

describe.each(PAGES)('%s', (_name, page) => {
  beforeEach(() => {
    freshnessUnderTest.current = undefined;
  });

  it.each(FRESHNESS_STATES)('has no axe findings with data %s', async (_state, freshness) => {
    freshnessUnderTest.current = freshness;
    const html = await renderAstroComponent(page, {});
    const findings = await runAxeOnHtml(html);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('is a complete document with one h1 and no script', async () => {
    freshnessUnderTest.current = NEVER_LOADED;
    const html = await renderAstroComponent(page, {});
    // The container omits the doctype; the built pages carry it (build.integration.test.ts).
    expect(html).toMatch(/^<html lang="en">/);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).not.toContain('<script');
    expect(html).toContain('We have not loaded any data yet.');
  });
});
