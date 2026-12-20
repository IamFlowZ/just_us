/**
 * The bill page's recorded fixtures (src/server/bill-page/fixtures/, written by
 * `just web-record-bill-fixtures` from the dev database through readBillPages) as BillPageView
 * values. Views are plain JSON, so dates and instants stay strings, exactly as Astro props carry them.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { BillPageView } from '../server/read-models/bill-page-view.js';
import { BILL_PAGE_FIXTURE_SLUGS, type BillPageFixtureSlug } from './bill-page-fixture-slugs.js';

const FIXTURES_DIRECTORY = new URL('../server/bill-page/fixtures/', import.meta.url);

const fixtureFileSchema = z.object({
  header: z.object({
    recordedAt: z.string(),
    database: z.literal('justus'),
    trimmed: z.object({ actions: z.tuple([z.number(), z.number()]) }).nullable(),
  }),
  view: z.object({ slug: z.string() }).loose(),
});

/** Reads one recorded view by slug, checking the file's header and that the slug matches its name. */
export function loadBillPageFixture(slug: BillPageFixtureSlug): BillPageView {
  const text = readFileSync(fileURLToPath(new URL(`${slug}.json`, FIXTURES_DIRECTORY)), 'utf8');
  const parsed = fixtureFileSchema.parse(JSON.parse(text));
  if (parsed.view.slug !== slug) {
    throw new Error(`fixture ${slug}.json holds the view of ${parsed.view.slug}`);
  }
  // The recorder wrote this value from a BillPageView; the header check above is the boundary, and
  // every fixture goes through toBillPageModel in the tests.
  return parsed.view as unknown as BillPageView;
}

/** Every recorded bill as `[slug, view]`, in the fixture table's order (for it.each). */
export const REPRESENTATIVE_BILL_PAGES: readonly (readonly [BillPageFixtureSlug, BillPageView])[] =
  BILL_PAGE_FIXTURE_SLUGS.map((slug) => [slug, loadBillPageFixture(slug)] as const);
