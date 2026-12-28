/**
 * The bill page's components, each in all its states, inside the base layout so axe sees a whole
 * page (W1), plus the safe-rendering checks of the summary body (S8). Page-level checks are in
 * src/bill-page.a11y.test.ts.
 */
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import BaseLayout from '@/layouts/base-layout.astro';
import type { BillPageLinkBuilders as PublishedLinkBuilders } from '@/server/bill-page/bill-page-model';
import { type BillPageModel, toBillPageModel } from '@/server/bill-page/bill-page-model';
import { selectOfficialSummary } from '@/server/bill-page/official-summary';
import { parseSummaryMarkdown } from '@/server/bill-page/summary-markdown';
import { legislatorPath, votePath } from '@/server/site-routes';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { type AstroComponent, renderAstroComponent } from '@/testing/render-astro';
import {
  loadBillPageFixture,
  REPRESENTATIVE_BILL_PAGES,
} from '@/testing/representative-bill-pages';
import { LOADED } from '@/testing/representative-data';
import ScrollableTable from '../scrollable-table.astro';
import BillActions from './bill-actions.astro';
import BillIdentity from './bill-identity.astro';
import BillRollCalls from './bill-roll-calls.astro';
import BillSponsors from './bill-sponsors.astro';
import BillVersions from './bill-versions.astro';
import OfficialSummary from './official-summary.astro';
import SponsorPerson from './sponsor-person.astro';
import SummaryBody from './summary-body.astro';
import SummaryInlines from './summary-inlines.astro';

const NO_LINKS: PublishedLinkBuilders = { legislatorHref: () => null, voteHref: () => null };
const ALL_LINKS: PublishedLinkBuilders = { legislatorHref: legislatorPath, voteHref: votePath };

async function inLayout(fragmentHtml: string): Promise<string> {
  return renderAstroComponent(
    BaseLayout,
    { pageTitle: 'Fragment', description: 'Fragment under test.', freshness: LOADED, share: null },
    fragmentHtml,
  );
}

async function expectNoAxeFindings(
  component: AstroComponent,
  props: Record<string, unknown>,
): Promise<string> {
  const fragment = await renderAstroComponent(component, props);
  const findings = await runAxeOnHtml(await inLayout(fragment));
  expect(findings, describeAxeFindings(findings)).toEqual([]);
  return fragment;
}

function textOf(html: string): string {
  return (new JSDOM(`<body>${html}</body>`).window.document.body.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Every fixture but H.R. 1 (covered whole by the page test), with links on: the page test already
// renders every fixture with plain names. One axe run per fixture over all six sections together.
const LINKED_MODELS: readonly (readonly [string, BillPageModel])[] =
  REPRESENTATIVE_BILL_PAGES.filter(([slug]) => slug !== 'hr-1-119').map(
    ([slug, view]) => [slug, toBillPageModel(view, ALL_LINKS)] as const,
  );

describe.each(LINKED_MODELS)('%s with links', (_name, page) => {
  it('every section component together has no axe findings', async () => {
    const fragments = await Promise.all([
      renderAstroComponent(BillIdentity, { page }),
      renderAstroComponent(OfficialSummary, {
        summary: page.summary,
        officialPageUrl: page.officialPage?.url ?? null,
      }),
      renderAstroComponent(BillSponsors, { sponsors: page.sponsors }),
      renderAstroComponent(BillRollCalls, { rollCalls: page.rollCalls, isFederal: page.isFederal }),
      renderAstroComponent(BillVersions, { versions: page.versions }),
      renderAstroComponent(BillActions, { actions: page.actions }),
    ]);
    const findings = await runAxeOnHtml(await inLayout(fragments.join('')));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });
});

describe('component states', () => {
  const hb1001 = toBillPageModel(loadBillPageFixture('hb-1001-2026'), NO_LINKS);

  it('the pending federal sponsor state, and the empty Indiana state', async () => {
    expect(
      textOf(await expectNoAxeFindings(BillSponsors, { sponsors: { kind: 'federalPending' } })),
    ).toBe('Sponsors Sponsor details not loaded yet.');
    expect(
      textOf(await expectNoAxeFindings(BillSponsors, { sponsors: { kind: 'state', groups: [] } })),
    ).toBe('Sponsors No authors are listed for this bill yet.');
  });

  it('no roll calls: federal sentence, and the Indiana source-limits note', async () => {
    expect(
      textOf(await expectNoAxeFindings(BillRollCalls, { rollCalls: [], isFederal: true })),
    ).toBe('Floor votes There have been no recorded floor votes on this bill.');
    expect(
      textOf(await expectNoAxeFindings(BillRollCalls, { rollCalls: [], isFederal: false })),
    ).toBe(
      'Floor votes There have been no recorded floor votes on this bill. Committee votes and voice votes are not recorded here.',
    );
  });

  it('no versions, and no actions', async () => {
    expect(textOf(await expectNoAxeFindings(BillVersions, { versions: [] }))).toBe(
      'Bill text The text of this bill has not been published yet.',
    );
    expect(textOf(await expectNoAxeFindings(BillActions, { actions: [] }))).toBe(
      'History No actions recorded yet.',
    );
  });

  it('an action with no chamber shows a dash and a hidden "Not listed"', async () => {
    const html = await expectNoAxeFindings(BillActions, {
      actions: [
        {
          date: { iso: '2025-07-04', text: 'July 4, 2025' },
          chamberName: null,
          description: 'Signed.',
        },
      ],
    });
    expect(html).toContain(
      '<span aria-hidden="true">—</span><span class="sr-only">Not listed</span>',
    );
  });

  it('a version with no public link says so', async () => {
    const html = await expectNoAxeFindings(BillVersions, {
      versions: [{ name: 'Public Law', date: null, isLatest: true, links: [] }],
    });
    expect(textOf(html)).toContain(
      'Public Law (latest version) No public link to this version yet.',
    );
  });

  it('identity without official page, official title or latest action', async () => {
    const html = await expectNoAxeFindings(BillIdentity, {
      page: { ...hb1001, officialPage: null, officialTitle: null, latestAction: null },
    });
    expect(textOf(html)).toContain('Where it stands No actions recorded yet.');
    expect(html).not.toContain('Official title:');
  });

  it('identity with a different official title and the latest action date', async () => {
    const html = await expectNoAxeFindings(BillIdentity, {
      page: { ...hb1001, officialTitle: 'An official title.' },
    });
    expect(textOf(html)).toContain('Official title: An official title.');
    expect(html).toMatch(/<time datetime="\d{4}-\d{2}-\d{2}">/);
  });

  it('CRS other-summaries sentence without an official page', async () => {
    const summary = selectOfficialSummary(
      'federal',
      loadBillPageFixture('hr-1-119').officialSummaryCandidates.slice(1, 3),
      '/bills/us/119/hr/1',
    );
    const html = await renderAstroComponent(OfficialSummary, { summary, officialPageUrl: null });
    expect(textOf(html)).toContain(
      'has written 1 other summary of an earlier version. They are on congress.gov.',
    );
  });

  it('sponsor-person.astro joins name, detail and note', async () => {
    const html = await renderAstroComponent(SponsorPerson, {
      person: {
        name: 'A B',
        detail: '(Republican)',
        note: 'joined June 30, 2026',
        href: '/legislators/a-b',
      },
    });
    expect(textOf(html)).toBe('A B (Republican), joined June 30, 2026');
    expect(html).toContain('<a href="/legislators/a-b">A B</a>');
  });

  it('scrollable-table.astro is a focusable region named by the caption (W4)', async () => {
    const html = await renderAstroComponent(
      ScrollableTable,
      { captionId: 'c' },
      '<table><caption id="c">Caption</caption><tr><th scope="col">H</th></tr><tr><td>D</td></tr></table>',
    );
    expect(html).toMatch(/<section [^>]*aria-labelledby="c"/);
    expect(html).toMatch(/aria-labelledby="c"/);
    expect(html).toMatch(/tabindex="0"/);
    expect(html).toContain('overflow-x-auto');
    const findings = await runAxeOnHtml(await inLayout(html));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });
});

describe('summary-body.astro renders text, never markup (S8)', () => {
  it('shows script-like text and escaped markers as visible text', async () => {
    const html = await renderAstroComponent(SummaryBody, {
      document: parseSummaryMarkdown('&lt;script&gt;alert(1)&lt;/script&gt; \\*x\\*'),
    });
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script');
    expect(textOf(html)).toBe('<script>alert(1)</script> *x*');
  });

  it('renders paragraphs, lists, strong, emphasis and line breaks', async () => {
    const html = await renderAstroComponent(SummaryBody, {
      document: parseSummaryMarkdown('**Bold** and *soft*\nnext\n\n- one\n- two\n\n1. first'),
    });
    expect(html).toContain('<p class="mb-4"><strong>Bold</strong> and <em>soft</em><br>next</p>');
    expect(html).toMatch(/<ul class="mb-4 list-disc pl-6"><li>one<\/li><li>two<\/li><\/ul>/);
    expect(html).toMatch(/<ol class="mb-4 list-decimal pl-6"><li value="1">first<\/li><\/ol>/);
    const renumbered = await renderAstroComponent(SummaryBody, {
      document: parseSummaryMarkdown('3. three\n4. four'),
    });
    expect(renumbered).toContain('<li value="3">three</li><li value="4">four</li>');
    expect(
      await renderAstroComponent(SummaryInlines, { inlines: [{ kind: 'text', text: '<b>' }] }),
    ).toBe('&lt;b&gt;');
  });

  const lsaFixtures = REPRESENTATIVE_BILL_PAGES.flatMap(([slug, view]) =>
    view.officialSummaryCandidates
      .filter((candidate) => candidate.generator === 'lsa')
      .map((candidate) => [slug, candidate.bodyMarkdown] as const),
  );

  it('has LSA fixtures to check', () => {
    expect(lsaFixtures.length).toBeGreaterThanOrEqual(2);
  });

  it.each(lsaFixtures)(
    '%s: the rendered digest is the source text, word for word',
    async (_slug, bodyMarkdown) => {
      const html = await renderAstroComponent(SummaryBody, {
        document: parseSummaryMarkdown(bodyMarkdown),
      });
      // Undo escapeMarkdownText independently of the parser, then normalise whitespace as M2-11 does.
      const source = bodyMarkdown
        .replace(/\\([\\*_`[\]])/g, '$1')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&')
        .replace(/\s+/g, ' ')
        .trim();
      expect(textOf(html)).toBe(source);
    },
  );
});
