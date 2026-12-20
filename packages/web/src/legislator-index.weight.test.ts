/**
 * The legislators index fits its 60 KiB document budget with room to grow (M2-15 §3.1), without a
 * build: the route rendered over three times today's 198 rows (the seven recorded fixtures, each
 * repeated under distinct slugs and names), at gzip -9, plus the site stylesheet at gzip -9 (read
 * from the last build when there is one, else the measured size). Repeated rows compress better
 * than real ones, so this is a growth check; `web-check` measures the real built page exactly.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { BYTES_PER_KIBIBYTE, PAGE_TYPES } from '@/server/page-types';
import type { LegislatorPageView } from '@/server/read-models/legislator-page-view';
import type { SitePages } from '@/server/read-models/read-site-pages';
import { loadAllLegislatorFixtures } from '@/testing/legislator-page-fixtures';
import { renderAstroComponent } from '@/testing/render-astro';
import { LOADED } from '@/testing/representative-data';
import LegislatorIndexRoute from './pages/legislators/index.astro';

const pagesUnderTest = vi.hoisted(() => ({ current: undefined as SitePages | undefined }));

vi.mock('@/server/build-database', () => ({
  getBuildDatabase: async () => ({ placeholder: 'no database in template tests' }),
}));

vi.mock('@/server/site-pages', () => ({
  getSitePages: async (): Promise<SitePages> => {
    if (pagesUnderTest.current === undefined) {
      throw new Error('set pagesUnderTest.current before rendering the route');
    }
    return pagesUnderTest.current;
  },
}));

vi.mock('@/server/data-freshness', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/data-freshness')>();
  return { ...original, readDataFreshness: async () => LOADED };
});

const GZIP_LEVEL = 9;
/** The built stylesheet at gzip -9 (M2-15 §0 C10: about 4.7 KiB). */
const MEASURED_STYLESHEET_GZIP_BYTES = 4754;
/** Rows in the dev database on 2026-12-20 (M2-15 D1). */
const CURRENT_LEGISLATOR_ROWS = 198;
const GROWTH_FACTOR = 3;
const BUILT_ASSETS_DIRECTORY = fileURLToPath(new URL('../dist/client/_astro/', import.meta.url));

function stylesheetGzipBytes(): number {
  try {
    const stylesheets = readdirSync(BUILT_ASSETS_DIRECTORY).filter((name) => name.endsWith('.css'));
    if (stylesheets.length === 0) {
      return MEASURED_STYLESHEET_GZIP_BYTES;
    }
    return stylesheets.reduce(
      (total, name) =>
        total +
        gzipSync(readFileSync(join(BUILT_ASSETS_DIRECTORY, name)), { level: GZIP_LEVEL }).length,
      0,
    );
  } catch {
    // No build yet (a fresh checkout): the measured constant stands in.
    return MEASURED_STYLESHEET_GZIP_BYTES;
  }
}

/** `count` views cycled from the fixtures, each with its own slug, name and family name. */
function scaledViews(count: number): readonly LegislatorPageView[] {
  const fixtures = loadAllLegislatorFixtures();
  return Array.from({ length: count }, (_, index) => {
    const base = fixtures[index % fixtures.length];
    if (base === undefined) {
      throw new Error('no legislator fixtures');
    }
    const suffix = index.toString(36);
    return {
      ...base,
      slug: `${base.slug}-${suffix}`,
      displayName: `${base.displayName} ${suffix}`,
      familyName: `${base.familyName ?? base.displayName}${suffix}`,
    };
  });
}

describe('legislators index weight', () => {
  it(`fits the ${PAGE_TYPES.legislatorIndex.documentBudgetKibibytes} KiB budget at ${GROWTH_FACTOR}× today's rows`, async () => {
    const rowCount = CURRENT_LEGISLATOR_ROWS * GROWTH_FACTOR;
    pagesUnderTest.current = { legislators: scaledViews(rowCount), bills: [], votes: [] };
    const html = await renderAstroComponent(LegislatorIndexRoute, {});
    expect(html.match(/<li>\s*<a href="\/legislators\//g)).toHaveLength(rowCount);
    const documentBytes = gzipSync(html, { level: GZIP_LEVEL }).length + stylesheetGzipBytes();
    expect(documentBytes).toBeLessThan(
      PAGE_TYPES.legislatorIndex.documentBudgetKibibytes * BYTES_PER_KIBIBYTE,
    );
  });
});
