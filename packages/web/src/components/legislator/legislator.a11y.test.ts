/**
 * The legislator page's templates (M2-06 §8.1) with zero axe findings over every recorded fixture,
 * inside the base layout so axe sees a whole page; plus the votes table's header structure, the
 * gated and linked link states, and the no-third-party-resources rule.
 */
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import BaseLayout from '@/layouts/base-layout.astro';
import {
  type LegislatorPageModel,
  type LinkTargets,
  toLegislatorPageModel,
} from '@/server/legislator-page-model';
import { UNSET_SITE_ORIGIN } from '@/server/site-origin';
import { billPath, legislatorPath, votePath } from '@/server/site-routes';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import {
  LEGISLATOR_FIXTURE_SLUGS,
  loadLegislatorFixture,
} from '@/testing/legislator-page-fixtures';
import { renderAstroComponent } from '@/testing/render-astro';
import { LOADED } from '@/testing/representative-data';
import LegislatorProfile from './legislator-profile.astro';
import RecentVotesTable from './recent-votes-table.astro';
import SponsorshipGroup from './sponsorship-group.astro';

const AS_OF = '2026-12-19';
const GATED: LinkTargets = { billHref: () => null, voteHref: () => null };
const LINKED: LinkTargets = { billHref: billPath, voteHref: votePath };
const LINK_STATES = [
  ['gated', GATED],
  ['linked', LINKED],
] as const;

function modelOf(
  slug: (typeof LEGISLATOR_FIXTURE_SLUGS)[number],
  links: LinkTargets,
): LegislatorPageModel {
  return toLegislatorPageModel(loadLegislatorFixture(slug), AS_OF, links);
}

async function inLayout(model: LegislatorPageModel, fragmentHtml: string): Promise<string> {
  return renderAstroComponent(
    BaseLayout,
    {
      pageTitle: model.pageTitle,
      description: model.description,
      heading: model.displayName,
      freshness: LOADED,
      share: { pageType: 'legislator', canonicalPath: legislatorPath(model.slug) },
    },
    fragmentHtml,
  );
}

async function renderProfilePage(model: LegislatorPageModel): Promise<string> {
  return inLayout(model, await renderAstroComponent(LegislatorProfile, { model }));
}

function parse(html: string): Document {
  return new JSDOM(html).window.document;
}

describe('legislator-profile.astro', () => {
  describe.each(LINK_STATES)('links %s', (_state, links) => {
    it.each(LEGISLATOR_FIXTURE_SLUGS)('%s has no axe findings', async (slug) => {
      const findings = await runAxeOnHtml(await renderProfilePage(modelOf(slug, links)));
      expect(findings, describeAxeFindings(findings)).toEqual([]);
    });
  });

  it.each(LEGISLATOR_FIXTURE_SLUGS)(
    '%s: one h1, four h2, an h3 per role, no images, nothing off-site but the official website',
    async (slug) => {
      const model = modelOf(slug, LINKED);
      const document = parse(await renderProfilePage(model));
      expect(document.querySelectorAll('h1')).toHaveLength(1);
      expect(
        [...document.querySelectorAll('main h2')].map((heading) => heading.textContent),
      ).toEqual(['Details', 'Bills', 'Recent votes', 'Where this comes from']);
      expect(document.querySelectorAll('main h3')).toHaveLength(model.sponsorshipSections.length);
      expect(document.querySelectorAll('img, script, iframe')).toHaveLength(0);
      const offSite = [...document.querySelectorAll('[href], [src]')]
        .map((element) => element.getAttribute('href') ?? element.getAttribute('src') ?? '')
        .filter((target) => !/^[/#]/.test(target))
        // The canonical link is absolute, on this site's own origin (M2-29).
        .filter((target) => !target.startsWith(`${UNSET_SITE_ORIGIN}/`));
      expect(offSite).toEqual(model.officialWebsite === null ? [] : [model.officialWebsite.href]);
      // No region landmarks from the sections: the headings carry the structure.
      expect(
        document.querySelectorAll('section[aria-label], section[aria-labelledby]'),
      ).toHaveLength(0);
    },
  );

  it('puts every date in <time datetime>', async () => {
    const document = parse(await renderProfilePage(modelOf('greg-walker', GATED)));
    const times = [...document.querySelectorAll('time')];
    expect(times.length).toBeGreaterThan(20);
    for (const time of times) {
      expect(time.getAttribute('datetime')).toMatch(/^\d{4}-\d{2}-\d{2}/);
    }
    expect(document.querySelector('main p')?.textContent).toBe(
      'Greg Walker was the Indiana State Senator for Senate District 41 until November 3, 2026.',
    );
  });

  it('shows the empty-votes sentence and no table when there are no votes', async () => {
    const document = parse(await renderProfilePage(modelOf('allissa-impink', GATED)));
    expect(document.querySelector('table')).toBeNull();
    expect(document.body.textContent).toContain(
      'We have no recorded votes for Allissa Impink yet.',
    );
    expect(document.body.textContent?.match(/None in our records\./g)).toHaveLength(4);
  });

  it('keeps only party and website for no seat on record', async () => {
    const document = parse(await renderProfilePage(modelOf('andy-zay', GATED)));
    expect([...document.querySelectorAll('dt')].map((term) => term.textContent)).toEqual([
      'Party:',
      'Official website:',
    ]);
    expect(document.body.textContent).toContain('Andy Zay is not in office now.');
  });

  it('links the official website by name with its host after it', async () => {
    const html = await renderProfilePage(modelOf('andre-carson', GATED));
    expect(html.replace(/\s+/g, ' ')).toMatch(
      /<a href="https:\/\/carson\.house\.gov\/">André Carson(&#39;|')s official website<\/a> \(carson\.house\.gov\)/,
    );
  });
});

describe('sponsorship-group.astro', () => {
  const genda = modelOf('mark-genda', LINKED);
  const impink = modelOf('allissa-impink', LINKED);

  it.each([
    ['full', genda.sponsorshipSections[0]],
    ['empty', impink.sponsorshipSections[0]],
  ] as const)('%s has no axe findings inside the layout', async (_case, section) => {
    expect(section).toBeDefined();
    const fragment = await renderAstroComponent(SponsorshipGroup, { section });
    const findings = await runAxeOnHtml(await inLayout(genda, `<h2>Bills</h2>${fragment}`));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('writes "identifier: title" with the link on the identifier only', async () => {
    const section = genda.sponsorshipSections[0];
    const item = section?.items[0];
    const html = (await renderAstroComponent(SponsorshipGroup, { section })).replace(/\s+/g, ' ');
    expect(item?.href).toMatch(/^\/bills\/in\/\d+\/[a-z]+\/\d+$/);
    expect(html).toContain(`href="${item?.href}">${item?.billIdentifier}</a>: `);
  });

  it('renders the identifier as plain text while bill pages are not built', async () => {
    const section = modelOf('mark-genda', GATED).sponsorshipSections[0];
    const document = parse(await renderAstroComponent(SponsorshipGroup, { section }));
    expect(document.querySelectorAll('a')).toHaveLength(0);
    expect(document.querySelectorAll('li')).toHaveLength(section?.items.length ?? -1);
  });
});

describe('recent-votes-table.astro', () => {
  it.each(LINK_STATES)('%s has no axe findings inside the layout', async (_state, links) => {
    const model = modelOf('todd-young', links);
    const fragment = await renderAstroComponent(RecentVotesTable, {
      caption: model.voteCaption,
      rows: model.voteRows,
    });
    const findings = await runAxeOnHtml(await inLayout(model, `<h2>Recent votes</h2>${fragment}`));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('has a caption, column headers with scope, one row header per row and three columns', async () => {
    const model = modelOf('todd-young', LINKED);
    const document = parse(
      await renderAstroComponent(RecentVotesTable, {
        caption: model.voteCaption,
        rows: model.voteRows,
      }),
    );
    expect(document.querySelector('caption')?.textContent).toBe(
      'How Todd Young voted on the 20 most recent roll calls, newest first',
    );
    const columnHeaders = [...document.querySelectorAll('thead th')];
    expect(columnHeaders.map((header) => header.textContent)).toEqual([
      'Roll call',
      'Date',
      'Their vote',
    ]);
    expect(columnHeaders.every((header) => header.getAttribute('scope') === 'col')).toBe(true);
    const rows = [...document.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(20);
    for (const row of rows) {
      const rowHeaders = row.querySelectorAll('th');
      expect(rowHeaders).toHaveLength(1);
      expect(rowHeaders[0]?.getAttribute('scope')).toBe('row');
      expect(row.children).toHaveLength(3);
    }
    expect(rows[0]?.querySelector('th a')?.getAttribute('href')).toMatch(/^\/votes\/us\/119\//);
  });

  it('renders labels as plain text while vote pages are not built', async () => {
    const model = modelOf('todd-young', GATED);
    const document = parse(
      await renderAstroComponent(RecentVotesTable, {
        caption: model.voteCaption,
        rows: model.voteRows,
      }),
    );
    expect(document.querySelectorAll('a')).toHaveLength(0);
  });
});
