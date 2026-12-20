/**
 * The legislator route (pages/legislators/[slug].astro) through the Container API, with the props
 * getStaticPaths gives it (the model). This file lives outside src/pages because Astro routes every .ts file
 * there as an endpoint. As in pages.a11y.test.ts, the database edge is replaced; the real read
 * path and getStaticPaths are covered by build.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataFreshness } from '@/server/data-freshness';
import { toLegislatorPageModel } from '@/server/legislator-page-model';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import {
  LEGISLATOR_FIXTURE_SLUGS,
  loadLegislatorFixture,
} from '@/testing/legislator-page-fixtures';
import { renderAstroComponent } from '@/testing/render-astro';
import { FRESHNESS_STATES, LOADED } from '@/testing/representative-data';
import LegislatorRoute from './pages/legislators/[slug].astro';

const AS_OF = '2026-12-19';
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

async function renderRoute(slug: (typeof LEGISLATOR_FIXTURE_SLUGS)[number]): Promise<string> {
  return renderAstroComponent(LegislatorRoute, {
    model: toLegislatorPageModel(loadLegislatorFixture(slug), AS_OF),
  });
}

describe('pages/legislators/[slug].astro', () => {
  beforeEach(() => {
    freshnessUnderTest.current = LOADED;
  });

  it.each(LEGISLATOR_FIXTURE_SLUGS)(
    '%s is a complete document with one h1, no script and no inline handlers',
    async (slug) => {
      const html = await renderRoute(slug);
      // The container omits the doctype; the built pages carry it (build.integration.test.ts).
      expect(html).toMatch(/^<html lang="en">/);
      expect(html.match(/<h1\b/g)).toHaveLength(1);
      expect(html).not.toContain('<script');
      expect(html).not.toMatch(/\son[a-z]+=/i);
    },
  );

  it.each(FRESHNESS_STATES)('has no axe findings with data %s', async (_state, freshness) => {
    freshnessUnderTest.current = freshness;
    const findings = await runAxeOnHtml(await renderRoute('todd-young'));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it("titles the page from the model and uses the legislator's name as the h1", async () => {
    const html = await renderRoute('andre-carson');
    expect(html).toContain('<title>André Carson, U.S. Representative | just us</title>');
    expect(html).toMatch(/<h1[^>]*>André Carson<\/h1>/);
  });
});
