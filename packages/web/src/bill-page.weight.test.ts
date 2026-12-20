/**
 * F3: the heaviest bill page (H.R. 1, with its 168,310-character Public Law summary) fits the bill
 * document budget, deterministically and without a build: the fixture page's HTML at gzip -9 plus
 * the site stylesheet at gzip -9 (read from the last build when there is one, else the measured
 * size at design time). The container's HTML is not whitespace-compressed, so this over-counts a
 * little; `web-check` measures the built pages exactly.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { BILL_PAGE_DOCUMENT_BUDGET_KIBIBYTES, BYTES_PER_KIBIBYTE } from '@/server/page-types';
import { renderAstroComponent } from '@/testing/render-astro';
import { loadBillPageFixture } from '@/testing/representative-bill-pages';
import { LOADED } from '@/testing/representative-data';
import BillPage from './pages/bills/[jurisdiction]/[session]/[type]/[number].astro';

vi.mock('@/server/build-database', () => ({
  getBuildDatabase: async () => ({ placeholder: 'no database in template tests' }),
}));

vi.mock('@/server/data-freshness', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/data-freshness')>();
  return { ...original, readDataFreshness: async () => LOADED };
});

const GZIP_LEVEL = 9;
/** The built stylesheet at gzip -9 when the design was written (M2-07 §0.7: 4,754 bytes). */
const MEASURED_STYLESHEET_GZIP_BYTES = 4754;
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

describe('bill page weight (F3)', () => {
  it('H.R. 1 fits the 80 KiB bill document budget', async () => {
    const html = await renderAstroComponent(BillPage, { view: loadBillPageFixture('hr-1-119') });
    const documentBytes = gzipSync(html, { level: GZIP_LEVEL }).length + stylesheetGzipBytes();
    expect(documentBytes).toBeLessThan(BILL_PAGE_DOCUMENT_BUDGET_KIBIBYTES * BYTES_PER_KIBIBYTE);
  });
});
