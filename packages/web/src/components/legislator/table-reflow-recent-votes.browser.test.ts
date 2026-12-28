/**
 * M2-33: the legislator page's Recent votes table on phones, in headless Chromium with the site's own
 * compiled stylesheet and font. A recorded page is laid out with every date set to the widest month
 * and long roll-call labels: dates wrap between words only, and nothing is wider than the viewport.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import LegislatorProfile from '@/components/legislator/legislator-profile.astro';
import BaseLayout from '@/layouts/base-layout.astro';
import { toLegislatorPageModel } from '@/server/legislator-page-model';
import type { LegislatorPageView } from '@/server/read-models/legislator-page-view';
import { billPath, legislatorPath, votePath } from '@/server/site-routes';
import {
  type CompiledSiteStylesheet,
  compileSiteStylesheet,
} from '@/testing/compile-site-stylesheet';
import { loadLegislatorFixture } from '@/testing/legislator-page-fixtures';
import { renderAstroComponent } from '@/testing/render-astro';
import { LOADED } from '@/testing/representative-data';
import { launchChromium, MEASURE_IN_PAGE } from '@/testing/table-reflow-in-browser';

/** 320 px is 1280 px at 400 % zoom (WCAG 1.4.10); 390 px is a common phone; 481 px is just past the
 * stylesheet's 30rem phone rules. */
const VIEWPORT_WIDTHS = [320, 390, 481] as const;
/** Requests are answered in memory by page.route; this host is never contacted. */
const PAGE_ORIGIN = 'http://reflow.invalid';
const AS_OF = '2026-12-19';
const WIDEST_MONTH_DATE = '2026-09-30';
const WIDEST_MONTH_LABEL = 'September 30, 2026';
/** Holds the longest word recorded in a roll-call label (18 letters). */
const LONG_LABEL =
  'Telecommunications, transportation and environmental commissions; considerations for homeowners and organizations';
const UNBROKEN_LABEL = 'S'.repeat(200);
/** Votes for Speaker record a name as the position; the last is one 30-letter word. */
const OTHER_POSITIONS = ['Wasserman Schultz', 'Krishnamoorthi', 'W'.repeat(30)] as const;

const measurementSchema = z.object({
  documentScrollWidth: z.number(),
  splitRowHeaderWords: z.array(z.string()),
  splitDateWords: z.array(z.string()),
});
const tableSchema = z.object({
  right: z.number(),
  fontFamilyLoaded: z.boolean(),
  columnWidths: z.array(z.number()),
  positionLineCounts: z.array(z.number()),
});
const MEASURE_TABLE = `(() => {
  const table = document.querySelector('.recent-votes-table');
  return {
    right: table.getBoundingClientRect().right,
    fontFamilyLoaded: [...document.fonts].some((font) => font.status === 'loaded'),
    columnWidths: [...table.rows[1].cells].map((cell) => cell.getBoundingClientRect().width),
    positionLineCounts: [...table.querySelectorAll('tbody td:last-child')]
      .filter((cell) => cell.textContent === 'Excused')
      .map((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      }),
  };
})()`;

/** A recorded legislator with every date moved to September 30 and `label` on each roll call. */
function phoneWorstCase(label: string): LegislatorPageView {
  const recorded = loadLegislatorFixture('mark-genda');
  return {
    ...recorded,
    terms: recorded.terms.map((term) => ({ ...term, startOn: WIDEST_MONTH_DATE })),
    sponsorships: recorded.sponsorships.map((group) => ({
      ...group,
      recent: group.recent.map((bill) => ({
        ...bill,
        activityOn: WIDEST_MONTH_DATE,
        activityBasis: bill.activityBasis ?? 'introduced',
      })),
    })),
    recentVotes: recorded.recentVotes.map((vote, index) => ({
      ...vote,
      votedOn: WIDEST_MONTH_DATE,
      bill: null,
      description: label,
      option: index % 2 === 0 ? 'excused' : 'not_voting',
    })),
  };
}

async function renderPageHtml(view: LegislatorPageView, stylesheetPath: string): Promise<string> {
  const model = toLegislatorPageModel(view, AS_OF, { billHref: billPath, voteHref: votePath });
  const html = await renderAstroComponent(
    BaseLayout,
    {
      pageTitle: model.pageTitle,
      description: model.description,
      heading: model.displayName,
      freshness: LOADED,
      share: { pageType: 'legislator', canonicalPath: legislatorPath(model.slug) },
    },
    await renderAstroComponent(LegislatorProfile, { model }),
  );
  return html.replace('</head>', `<link rel="stylesheet" href="${stylesheetPath}"></head>`);
}

describe('Recent votes table on phones (M2-33)', () => {
  let browser: Browser;
  let stylesheet: CompiledSiteStylesheet;

  beforeAll(async () => {
    stylesheet = await compileSiteStylesheet();
    browser = await launchChromium();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function openPage(view: LegislatorPageView, width: number): Promise<Page> {
    const html = await renderPageHtml(view, stylesheet.stylesheetPath);
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname;
      const file = stylesheet.files.get(path);
      if (path === '/') {
        await route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
      } else if (file === undefined) {
        await route.fulfill({ status: 404 });
      } else {
        await route.fulfill({
          contentType: path.endsWith('.css') ? 'text/css; charset=utf-8' : 'font/woff2',
          body: typeof file === 'string' ? file : Buffer.from(file),
        });
      }
    });
    await page.goto(`${PAGE_ORIGIN}/`);
    await page.evaluate('document.fonts.ready.then(() => true)');
    return page;
  }

  it.each(VIEWPORT_WIDTHS)(
    '%ipx: "September 30, 2026" wraps between words only, in the table, Details and bill lists; nothing scrolls sideways',
    async (width) => {
      const page = await openPage(phoneWorstCase(LONG_LABEL), width);
      for (const container of ['.recent-votes-table td', 'dd', 'main li']) {
        const dates = await page.locator(`${container} time`).allTextContents();
        expect(
          dates.some((date) => date.includes(WIDEST_MONTH_LABEL)),
          container,
        ).toBe(true);
      }
      const measured = measurementSchema.parse(await page.evaluate(MEASURE_IN_PAGE));
      expect(measured.splitDateWords).toEqual([]);
      expect(measured.splitRowHeaderWords).toEqual([]);
      expect(measured.documentScrollWidth).toBeLessThanOrEqual(width);
      const table = tableSchema.parse(await page.evaluate(MEASURE_TABLE));
      expect(table.fontFamilyLoaded).toBe(true);
      expect(table.columnWidths).toHaveLength(3);
      expect(table.right).toBeLessThanOrEqual(width);
      // "Excused" is one word, so one line means it is whole.
      expect(table.positionLineCounts.length).toBeGreaterThan(0);
      expect(new Set(table.positionLineCounts)).toEqual(new Set([1]));
      await page.close();
    },
  );

  it.each(
    VIEWPORT_WIDTHS.flatMap((width) => OTHER_POSITIONS.map((name) => [width, name] as const)),
  )(
    '%ipx: the position "Other: %s" never widens the page or splits a date',
    async (width, rawOption) => {
      const worstCase = phoneWorstCase(LONG_LABEL);
      const page = await openPage(
        {
          ...worstCase,
          recentVotes: worstCase.recentVotes.map((vote) => ({
            ...vote,
            option: 'other' as const,
            rawOption,
          })),
        },
        width,
      );
      expect(await page.locator('tbody td:last-child').first().textContent()).toBe(
        `Other: ${rawOption}`,
      );
      const measured = measurementSchema.parse(await page.evaluate(MEASURE_IN_PAGE));
      expect(measured.documentScrollWidth).toBeLessThanOrEqual(width);
      expect(measured.splitDateWords).toEqual([]);
      expect(measured.splitRowHeaderWords).toEqual([]);
      const table = tableSchema.parse(await page.evaluate(MEASURE_TABLE));
      expect(table.right).toBeLessThanOrEqual(width);
      await page.close();
    },
  );

  it.each(VIEWPORT_WIDTHS)(
    '%ipx: a roll-call label with no spaces is split as a last resort instead of widening the page',
    async (width) => {
      const page = await openPage(phoneWorstCase(UNBROKEN_LABEL), width);
      const measured = measurementSchema.parse(await page.evaluate(MEASURE_IN_PAGE));
      expect(measured.splitRowHeaderWords).toContain(UNBROKEN_LABEL);
      expect(measured.splitDateWords).toEqual([]);
      expect(measured.documentScrollWidth).toBeLessThanOrEqual(width);
      await page.close();
    },
  );

  it('the measurement reports the reported defect: a date cell that may wrap anywhere', async () => {
    const page = await openPage(phoneWorstCase(LONG_LABEL), 320);
    await page.addStyleTag({
      content:
        '.recent-votes-table .vote-date { min-width: 0; width: 3em; overflow-wrap: anywhere; }',
    });
    const measured = measurementSchema.parse(await page.evaluate(MEASURE_IN_PAGE));
    expect(measured.splitDateWords).toContain('September');
    await page.close();
  });
});
