/**
 * The bill page (src/pages/bills/…/[number].astro) through the Container API, over every recorded
 * fixture (M2-07 §8.1: S1, S4, H1, W1–W3, F1). Lives outside src/pages because Astro routes every .ts
 * file there. The database edge is replaced as in pages.a11y.test.ts; the page's data arrives as
 * props, exactly as getStaticPaths hands it over. The built site is covered by build.integration.test.ts.
 */
import { hasErrorCode } from '@just-us/shared';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { WEB_ERROR_CODES } from '@/server/errors';
import type { BillPageView } from '@/server/read-models/bill-page-view';
import { UNSET_SITE_ORIGIN } from '@/server/site-origin';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { renderAstroComponent } from '@/testing/render-astro';
import {
  loadBillPageFixture,
  REPRESENTATIVE_BILL_PAGES,
} from '@/testing/representative-bill-pages';
import { LOADED } from '@/testing/representative-data';
import BillPage from './pages/bills/[jurisdiction]/[session]/[type]/[number].astro';

vi.mock('@/server/build-database', () => ({
  getBuildDatabase: async () => ({ placeholder: 'no database in template tests' }),
}));

vi.mock('@/server/data-freshness', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/data-freshness')>();
  return { ...original, readDataFreshness: async () => LOADED };
});

/** Hosts a bill page may link to besides itself: the official sources. */
const ALLOWED_EXTERNAL_HOSTS: ReadonlySet<string> = new Set([
  'www.congress.gov',
  'congress.gov',
  'iga.in.gov',
  'www.govinfo.gov',
]);
const SECTION_HEADINGS = [
  'Where it stands',
  'Official summary',
  'Sponsors',
  'Floor votes',
  'Bill text',
  'History',
] as const;

/**
 * The page re-throws project errors with the code at the start of the message (error-code-in-message.ts),
 * keeping the original as cause.
 */
function isUnofficialSummaryRejection(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.startsWith(`${WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY}: `) &&
    hasErrorCode(error.cause, WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY)
  );
}

const renderedBySlug = new Map<string, Promise<string>>();
function renderBill(view: BillPageView): Promise<string> {
  const cached = renderedBySlug.get(view.slug);
  if (cached !== undefined) {
    return cached;
  }
  const rendered = renderAstroComponent(BillPage, { view });
  renderedBySlug.set(view.slug, rendered);
  return rendered;
}

function documentOf(html: string): Document {
  return new JSDOM(html).window.document;
}

/** Text as a reader sees it: whitespace runs collapsed. */
function visibleText(element: Element | null): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe.each(REPRESENTATIVE_BILL_PAGES)('bill page %s', (_slug, view) => {
  it('has no axe findings (W1)', async () => {
    const findings = await runAxeOnHtml(await renderBill(view));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('is a complete document with one h1, no script and no event handlers (H1)', async () => {
    const html = await renderBill(view);
    expect(html).toMatch(/^<html lang="en">/);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).not.toContain('<script');
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(visibleText(documentOf(html).querySelector('h1'))).toBe(view.identifier);
  });

  it('has the heading outline h1 → six h2 sections → h3 role groups only (W3)', async () => {
    const document = documentOf(await renderBill(view));
    const main = document.querySelector('main');
    const headings = [...(main?.querySelectorAll('h1, h2, h3, h4, h5, h6') ?? [])];
    expect(headings.filter((heading) => heading.tagName === 'H2').map(visibleText)).toEqual([
      ...SECTION_HEADINGS,
    ]);
    let previousLevel = 1;
    for (const heading of headings) {
      const level = Number(heading.tagName.slice(1));
      expect(level).toBeLessThanOrEqual(previousLevel + 1);
      expect(level).toBeLessThanOrEqual(3);
      previousLevel = level;
    }
  });

  it('captions every table and scopes every header (W2), each in a labelled scroll region (W4)', async () => {
    const document = documentOf(await renderBill(view));
    for (const table of document.querySelectorAll('table')) {
      const caption = table.querySelector('caption');
      expect(visibleText(caption)).not.toBe('');
      for (const header of table.querySelectorAll('th')) {
        expect(['col', 'row']).toContain(header.getAttribute('scope'));
        expect(visibleText(header)).not.toBe('');
      }
      const region = table.parentElement;
      // A <section> named by aria-labelledby is a region landmark.
      expect(region?.tagName).toBe('SECTION');
      expect(region?.getAttribute('tabindex')).toBe('0');
      expect(region?.getAttribute('aria-labelledby')).toBe(caption?.id);
    }
  });

  it('links only to itself, other built pages, or the official sources (F1)', async () => {
    const document = documentOf(await renderBill(view));
    for (const element of document.querySelectorAll('[href], [src]')) {
      const target = element.getAttribute('href') ?? element.getAttribute('src') ?? '';
      // The canonical link is absolute, on this site's own origin (M2-29).
      if (/^[/#]/.test(target) || target.startsWith(`${UNSET_SITE_ORIGIN}/`)) {
        continue;
      }
      expect(element.tagName, target).toBe('A');
      expect(ALLOWED_EXTERNAL_HOSTS.has(new URL(target).hostname), target).toBe(true);
    }
    // The keyed GovInfo API (HTTP 401 without a key) is never a reader-facing link (§0.4).
    expect(await renderBill(view)).not.toContain('api.govinfo.gov');
  });
});

describe('the official summary block on real bills (S1)', () => {
  async function summarySection(slug: Parameters<typeof loadBillPageFixture>[0]): Promise<string> {
    const document = documentOf(await renderBill(loadBillPageFixture(slug)));
    return visibleText(
      document.getElementById('official-summary-heading')?.closest('section') ?? null,
    );
  }

  it('H.R. 1: the CRS summary of "Public Law" with 3 other summaries', async () => {
    const text = await summarySection('hr-1-119');
    expect(text).toContain('written by the Congressional Research Service');
    expect(text).toContain(
      'Congressional Research Service summary of the version “Public Law” (July 4, 2025).',
    );
    expect(text).toContain('has written 3 other summaries of earlier versions');
  });

  it('HB 1001: the LSA digest naming its version', async () => {
    const view = loadBillPageFixture('hb-1001-2026');
    const versionName = view.officialSummaryCandidates[0]?.versionName ?? 'missing';
    const text = await summarySection('hb-1001-2026');
    expect(text).toContain('written by the Legislative Services Agency');
    expect(text).toContain(`Legislative Services Agency digest of the version “${versionName}”.`);
  });

  it('SB 40: the Indiana no-digest sentence', async () => {
    expect(await summarySection('sb-40-2026')).toContain(
      'There is no official digest of this bill yet.',
    );
  });

  it('S. 68: the federal no-summary sentence', async () => {
    expect(await summarySection('s-68-119')).toContain(
      'There is no official summary of this bill yet.',
    );
  });

  it('renders the summary in a figure with a blockquote and a caption', async () => {
    const document = documentOf(await renderBill(loadBillPageFixture('hr-1-119')));
    const figure = document.querySelector('figure');
    expect(figure?.querySelector('blockquote')).not.toBeNull();
    expect(figure?.querySelector('figcaption')).not.toBeNull();
  });
});

describe('generated text never reaches the HTML (S4)', () => {
  it('a page whose candidate is llm text rejects, and no HTML with the sentinel is produced', async () => {
    const hr1 = loadBillPageFixture('hr-1-119');
    const [realCandidate] = hr1.officialSummaryCandidates;
    if (realCandidate === undefined) {
      throw new Error('H.R. 1 must carry a CRS candidate');
    }
    // A test input, not a stored fixture: H.R. 1's real CRS candidate with only the provenance changed.
    const sentinelView: BillPageView = {
      ...hr1,
      slug: 'hr-1-119-sentinel',
      officialSummaryCandidates: [
        {
          ...realCandidate,
          generator: 'llm',
          model: 'claude-test',
          headline: 'GENERATED-TEXT-SENTINEL',
          bodyMarkdown: 'GENERATED-TEXT-SENTINEL',
        },
      ],
    };
    let html: string | undefined;
    let thrown: unknown;
    try {
      html = await renderAstroComponent(BillPage, { view: sentinelView });
    } catch (error) {
      thrown = error;
    }
    expect(html).toBeUndefined();
    expect(isUnofficialSummaryRejection(thrown), String(thrown)).toBe(true);
    expect(String(thrown)).not.toContain('GENERATED-TEXT-SENTINEL');
  });

  it.each(['llm', 'human'] as const)(
    'a %s candidate on an Indiana bill rejects too',
    async (generator) => {
      const hb1001 = loadBillPageFixture('hb-1001-2026');
      const [realCandidate] = hb1001.officialSummaryCandidates;
      if (realCandidate === undefined) {
        throw new Error('HB 1001 must carry an LSA candidate');
      }
      const view: BillPageView = {
        ...hb1001,
        slug: `hb-1001-2026-${generator}`,
        officialSummaryCandidates: [
          { ...realCandidate, generator, bodyMarkdown: 'GENERATED-TEXT-SENTINEL' },
        ],
      };
      const outcome = await renderAstroComponent(BillPage, { view }).then(
        (html) => ({ kind: 'rendered', html }) as const,
        (error: unknown) => ({ kind: 'rejected', error }) as const,
      );
      expect(outcome.kind).toBe('rejected');
      if (outcome.kind === 'rejected') {
        expect(isUnofficialSummaryRejection(outcome.error), String(outcome.error)).toBe(true);
      }
    },
  );
});

describe('a federal bill whose detail is not loaded yet', () => {
  it('says so in the sponsor block and prints no cosponsor count', async () => {
    const hr1 = loadBillPageFixture('hr-1-119');
    const html = await renderAstroComponent(BillPage, {
      view: {
        ...hr1,
        slug: 'hr-1-119-pending',
        detailPending: true,
        federalSponsor: null,
        federalCosponsorCount: null,
        sponsorships: [],
      },
    });
    const section = documentOf(html).getElementById('sponsors-heading')?.closest('section') ?? null;
    expect(visibleText(section)).toBe('Sponsors Sponsor details not loaded yet.');
    const findings = await runAxeOnHtml(html);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });
});
