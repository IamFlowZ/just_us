/**
 * The methodology page and its policy documents fit their 60 KiB document budget (M2-03 T10, and
 * the fill of 2026-12-21), without a build: each route
 * rendered at gzip -9, plus the site stylesheet at gzip -9 (read from the last build when there is
 * one, else the measured size). `web-check` measures the real built page exactly.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { POLICY_DOCUMENTS } from '@/server/methodology/policy-documents';
import { BYTES_PER_KIBIBYTE, PAGE_TYPES } from '@/server/page-types';
import { renderAstroComponent } from '@/testing/render-astro';
import { LOADED } from '@/testing/representative-data';
import PolicyDocumentRoute from './pages/methodology/[slug].astro';
import MethodologyRoute from './pages/methodology.astro';

vi.mock('@/server/build-database', () => ({
  getBuildDatabase: async () => ({ placeholder: 'no database in template tests' }),
}));

vi.mock('@/server/data-freshness', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/data-freshness')>();
  return { ...original, readDataFreshness: async () => LOADED };
});

const GZIP_LEVEL = 9;
/** The built stylesheet at gzip -9 (M2-15 §0 C10: about 4.7 KiB). */
const MEASURED_STYLESHEET_GZIP_BYTES = 4754;
/** Prose only, about 10 KiB of 60 as built; anything near the budget means the page changed shape. */
const EXPECTED_MAXIMUM_DOCUMENT_KIBIBYTES = 15;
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

describe('methodology page weight', () => {
  it(`fits the ${PAGE_TYPES.methodology.documentBudgetKibibytes} KiB budget with a wide margin`, async () => {
    const html = await renderAstroComponent(MethodologyRoute, {});
    const documentBytes = gzipSync(html, { level: GZIP_LEVEL }).length + stylesheetGzipBytes();
    expect(documentBytes).toBeLessThan(
      PAGE_TYPES.methodology.documentBudgetKibibytes * BYTES_PER_KIBIBYTE,
    );
    expect(documentBytes).toBeLessThan(EXPECTED_MAXIMUM_DOCUMENT_KIBIBYTES * BYTES_PER_KIBIBYTE);
  });
});

describe('policy document page weight', () => {
  it.each(POLICY_DOCUMENTS.map((policyDocument) => [policyDocument.slug, policyDocument] as const))(
    `%s fits the ${PAGE_TYPES.policyDocument.documentBudgetKibibytes} KiB budget with a wide margin`,
    async (_slug, policyDocument) => {
      const html = await renderAstroComponent(PolicyDocumentRoute, { policyDocument });
      const documentBytes = gzipSync(html, { level: GZIP_LEVEL }).length + stylesheetGzipBytes();
      expect(documentBytes).toBeLessThan(
        PAGE_TYPES.policyDocument.documentBudgetKibibytes * BYTES_PER_KIBIBYTE,
      );
      expect(documentBytes).toBeLessThan(EXPECTED_MAXIMUM_DOCUMENT_KIBIBYTES * BYTES_PER_KIBIBYTE);
    },
  );
});
