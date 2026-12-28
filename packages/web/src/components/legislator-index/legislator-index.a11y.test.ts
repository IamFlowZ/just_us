/**
 * The legislators index body (M2-15 §4) inside the base layout, so axe sees a whole page: every
 * recorded legislator fixture, single groups, and the empty database. Also the heading and
 * landmark structure, the fragment nav, the `<time>` dates and link text.
 */
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import BaseLayout from '@/layouts/base-layout.astro';
import {
  type LegislatorIndexModel,
  toLegislatorIndexModel,
} from '@/server/legislator-index/legislator-index-model';
import type { LegislatorPageView } from '@/server/read-models/legislator-page-view';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import {
  LEGISLATOR_FIXTURE_SLUGS,
  loadAllLegislatorFixtures,
  loadLegislatorFixture,
} from '@/testing/legislator-page-fixtures';
import { renderAstroComponent } from '@/testing/render-astro';
import { FRESHNESS_STATES, LOADED } from '@/testing/representative-data';
import LegislatorIndexBody from './legislator-index-body.astro';

const AS_OF = '2026-12-20';
const ALL = loadAllLegislatorFixtures();

async function renderIndexPage(model: LegislatorIndexModel, freshness = LOADED): Promise<string> {
  return renderAstroComponent(
    BaseLayout,
    { pageTitle: model.pageTitle, description: model.description, freshness, share: null },
    await renderAstroComponent(LegislatorIndexBody, { model }),
  );
}

function parse(html: string): Document {
  return new JSDOM(html).window.document;
}

const MODEL_CASES: readonly (readonly [string, readonly LegislatorPageView[]])[] = [
  ['all seven fixtures', ALL],
  ['no legislators', []],
  ...LEGISLATOR_FIXTURE_SLUGS.map(
    (slug) => [`only ${slug}`, [loadLegislatorFixture(slug)]] as const,
  ),
];

describe('legislator-index-body.astro', () => {
  it.each(MODEL_CASES)('%s: no axe findings', async (_case, views) => {
    const findings = await runAxeOnHtml(
      await renderIndexPage(toLegislatorIndexModel(views, AS_OF)),
    );
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it.each(FRESHNESS_STATES)('no axe findings with data %s', async (_state, freshness) => {
    const findings = await runAxeOnHtml(
      await renderIndexPage(toLegislatorIndexModel(ALL, AS_OF), freshness),
    );
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('has one h1, an h2 per group in order, and no region landmarks or scripts', async () => {
    const document = parse(await renderIndexPage(toLegislatorIndexModel(ALL, AS_OF)));
    expect([...document.querySelectorAll('h1')].map((heading) => heading.textContent)).toEqual([
      'Indiana legislators',
    ]);
    expect([...document.querySelectorAll('main h2')].map((heading) => heading.textContent)).toEqual(
      ['U.S. Senate', 'U.S. House', 'Indiana Senate', 'Indiana House', 'Former members'],
    );
    expect(document.querySelectorAll('main h3')).toHaveLength(0);
    expect(document.querySelectorAll('section[aria-label], section[aria-labelledby]')).toHaveLength(
      0,
    );
    expect(document.querySelectorAll('script, img, iframe')).toHaveLength(0);
  });

  it('has an "On this page" nav whose fragment links each reach a section', async () => {
    const document = parse(await renderIndexPage(toLegislatorIndexModel(ALL, AS_OF)));
    const nav = document.querySelector('nav[aria-label="Chambers on this page"]');
    expect(nav?.getAttribute('data-print')).toBe('hide');
    const targets = [...(nav?.querySelectorAll('a') ?? [])].map((link) =>
      link.getAttribute('href'),
    );
    expect(targets).toEqual([
      '#us-senate',
      '#us-house',
      '#indiana-senate',
      '#indiana-house',
      '#former-members',
    ]);
    for (const target of targets) {
      expect(document.querySelector(`section${target ?? ''} > h2`)).not.toBeNull();
    }
    // Two navigation landmarks with distinct names.
    expect(
      [...document.querySelectorAll('nav')].map((element) => element.getAttribute('aria-label')),
    ).toEqual(['Primary', 'Chambers on this page']);
  });

  it('links every legislator by name alone, with the detail outside the link', async () => {
    const document = parse(await renderIndexPage(toLegislatorIndexModel(ALL, AS_OF)));
    const links = [...document.querySelectorAll('main section li > a')];
    expect(links.map((link) => link.getAttribute('href')).toSorted()).toEqual(
      LEGISLATOR_FIXTURE_SLUGS.map((slug) => `/legislators/${slug}`).toSorted(),
    );
    expect(links.map((link) => link.textContent).toSorted()).toEqual(
      ALL.map((view) => view.displayName).toSorted(),
    );
    const young = document.querySelector('a[href="/legislators/todd-young"]')?.parentElement;
    expect(young?.querySelector('span')?.textContent).toBe('Republican, statewide');
  });

  it('puts the former member date in <time datetime> with no stray spaces', async () => {
    const document = parse(await renderIndexPage(toLegislatorIndexModel(ALL, AS_OF)));
    const walker = document.querySelector('a[href="/legislators/greg-walker"]')?.parentElement;
    expect(walker?.querySelector('span')?.textContent).toBe(
      'Republican, Indiana State Senator for Senate District 41 until November 3, 2026',
    );
    expect(walker?.querySelector('time')?.getAttribute('datetime')).toBe('2026-11-03');
    expect(document.querySelectorAll('main time')).toHaveLength(1);
  });

  it('with no legislators: the empty sentence, no nav and no sections', async () => {
    const document = parse(await renderIndexPage(toLegislatorIndexModel([], AS_OF)));
    expect(document.querySelector('main')?.textContent).toContain(
      'We have no legislators in our records yet.',
    );
    expect(document.querySelector('nav[aria-label="Chambers on this page"]')).toBeNull();
    expect(document.querySelectorAll('main section, main h2')).toHaveLength(0);
  });

  it('links the lookup form from the intro', async () => {
    const document = parse(await renderIndexPage(toLegislatorIndexModel(ALL, AS_OF)));
    const lookup = document.querySelector('main a[href="/lookup"]');
    expect(lookup?.textContent).toBe('look up your address');
    expect(lookup?.parentElement?.textContent).toBe(
      'To find the five who represent you, look up your address.',
    );
  });
});
