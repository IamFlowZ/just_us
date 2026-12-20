/**
 * The vote page's templates over every recorded fixture (M2-08 §8.1): axe inside the base layout,
 * html-validate with the site's rules (long titles included), and the table structure a screen
 * reader relies on (caption first, scope on every header, one row header per row, the focusable
 * region named by the caption). The page is rendered through the Container API with its database
 * edges replaced: getSitePages is never reached because props carry the model, built here under
 * explicit link gates (gated and published), never the live PAGE_TYPES.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { type ConfigData, HtmlValidate } from 'html-validate';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import VoteDocumentsList from '@/components/vote/vote-documents-list.astro';
import VoteFacts from '@/components/vote/vote-facts.astro';
import VotePageBody from '@/components/vote/vote-page-body.astro';
import VotePositionsTable from '@/components/vote/vote-positions-table.astro';
import VoteResult from '@/components/vote/vote-result.astro';
import VoteSubject from '@/components/vote/vote-subject.astro';
import VotePage from '@/pages/votes/[...vote].astro';
import type { DataFreshness } from '@/server/data-freshness';
import type { PublishedLinkBuilders } from '@/server/published-link-builders';
import type { VotePageView } from '@/server/read-models/vote-page-view';
import { billPath, legislatorPath } from '@/server/site-routes';
import { toVotePageModel } from '@/server/vote-page/vote-page-model';
import { orderPositions } from '@/server/vote-page/vote-positions';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { ALL_PAGE_TYPES_BUILT, NO_PAGE_TYPES_BUILT } from '@/testing/published-links-for-tests';
import { renderAstroComponent } from '@/testing/render-astro';
import { LOADED } from '@/testing/representative-data';
import { loadVoteFixture, VOTE_FIXTURE_NAMES } from '@/testing/vote-fixtures';

vi.mock('@/server/build-database', () => ({
  getBuildDatabase: async () => ({ placeholder: 'no database in template tests' }),
}));

vi.mock('@/server/site-pages', () => ({
  getSitePages: async () => {
    throw new Error('template tests pass the model as props; getSitePages must not be called');
  },
}));

vi.mock('@/server/data-freshness', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/data-freshness')>();
  return { ...original, readDataFreshness: async (): Promise<DataFreshness> => LOADED };
});

const HTML_VALIDATE_CONFIG = fileURLToPath(new URL('../../../.htmlvalidate.json', import.meta.url));

function parse(html: string): Document {
  return new JSDOM(html).window.document;
}

/** Renders the route with a model built under explicit link gates (never the live PAGE_TYPES). */
async function renderPage(view: VotePageView, links: PublishedLinkBuilders): Promise<string> {
  // The container omits the doctype; the built pages carry it (build integration tests).
  const model = toVotePageModel(view, links);
  return `<!DOCTYPE html>${await renderAstroComponent(VotePage, { model })}`;
}

/** The legislator slug of each row a published model links, in row order. */
function linkedSlugs(view: VotePageView): readonly string[] {
  return orderPositions(view.positions).flatMap((position) =>
    position.legislator === null || position.seatedInOtherChamberAtVote
      ? []
      : [position.legislator.slug],
  );
}

describe.each(VOTE_FIXTURE_NAMES)('the vote page for %s', (name) => {
  const view = loadVoteFixture(name);
  let html = '';
  let document: Document;

  beforeAll(async () => {
    html = await renderPage(view, NO_PAGE_TYPES_BUILT);
    document = parse(html);
  });

  it('has no axe findings', async () => {
    const findings = await runAxeOnHtml(html);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('passes html-validate with the site rules (long-title included)', async () => {
    const config = JSON.parse(await readFile(HTML_VALIDATE_CONFIG, 'utf8')) as ConfigData;
    const report = await new HtmlValidate({ ...config, root: true }).validateString(
      html,
      `${name}.html`,
    );
    const messages = report.results.flatMap((result) =>
      result.messages.map((message) => `${message.ruleId}: ${message.message}`),
    );
    expect(messages).toEqual([]);
  });

  it('is a complete document with one h1, h2s in outline order and no script', () => {
    expect(html).toMatch(/^<!DOCTYPE html><html lang="en">/);
    expect(html).not.toContain('<script');
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    const model = toVotePageModel(view, NO_PAGE_TYPES_BUILT);
    expect(document.querySelector('h1')?.textContent).toBe(model.heading);
    expect(document.title).toBe(`${model.documentTitle} | just us`);
    const headings = [...document.querySelectorAll('main h2')].map(
      (heading) => heading.textContent,
    );
    expect(headings).toEqual([
      'What was voted on',
      'Result',
      model.positions.sectionHeading,
      ...(model.documentList === null ? [] : [model.documentList.heading]),
      'Official record',
    ]);
  });

  it('gives the positions table a caption, header scope and one row header per row', () => {
    const model = toVotePageModel(view, NO_PAGE_TYPES_BUILT);
    const table = document.querySelector('table.positions-table');
    expect(table).not.toBeNull();
    const caption = table?.firstElementChild;
    expect(caption?.tagName).toBe('CAPTION');
    expect(caption?.textContent).toBe(model.positions.caption);
    const headers = [...(table?.querySelectorAll('thead th') ?? [])];
    expect(headers.map((header) => header.getAttribute('scope'))).toEqual(
      model.positions.columns.map(() => 'col'),
    );
    // A header with a narrow-width short label keeps its full label in the DOM (visually hidden).
    expect(
      headers.map(
        (header) => header.querySelector('.column-label-full')?.textContent ?? header.textContent,
      ),
    ).toEqual([...model.positions.columns]);
    const short = headers.find((header) => header.querySelector('.column-label-short') !== null);
    if (model.positions.columns.includes('District')) {
      expect(short?.querySelector('.column-label-short')?.getAttribute('aria-hidden')).toBe('true');
      expect(short?.querySelector('.column-label-short')?.textContent).toBe('Dist.');
    } else {
      expect(short).toBeUndefined();
    }
    const rows = [...(table?.querySelectorAll('tbody tr') ?? [])];
    expect(rows).toHaveLength(view.positions.length);
    for (const row of rows) {
      const rowHeaders = row.querySelectorAll('th');
      expect(rowHeaders).toHaveLength(1);
      expect(row.firstElementChild).toBe(rowHeaders[0]);
      expect(rowHeaders[0]?.getAttribute('scope')).toBe('row');
      expect(row.children).toHaveLength(model.positions.columns.length);
    }
    const region = table?.parentElement;
    expect(region?.getAttribute('tabindex')).toBe('0');
    expect(region?.getAttribute('aria-labelledby')).toBe(caption?.id);
  });

  it('gated: links no legislator or bill while those page types are unbuilt', () => {
    const internalLinks = [...document.querySelectorAll('main a[href^="/"]')];
    expect(internalLinks).toEqual([]);
  });

  it('published: links every matched name to legislatorPath and the bill to billPath, axe-clean', async () => {
    const published = await renderPage(view, ALL_PAGE_TYPES_BUILT);
    const publishedDocument = parse(published);
    const rowHrefs = [...publishedDocument.querySelectorAll('tbody th a')].map((link) =>
      link.getAttribute('href'),
    );
    expect(rowHrefs).toEqual(linkedSlugs(view).map((slug) => legislatorPath(slug)));
    const billHrefs = [...publishedDocument.querySelectorAll('main a[href^="/bills/"]')].map(
      (link) => link.getAttribute('href'),
    );
    expect(billHrefs).toEqual(view.bill === null ? [] : [billPath(view.bill.routeKey)]);
    const findings = await runAxeOnHtml(published);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it('marks the date up as a time element', () => {
    const time = document.querySelector('.vote-facts time');
    expect(time?.getAttribute('datetime')).toBe(view.votedAt ?? view.votedOn);
  });
});

describe('the vote page body with every page type built', () => {
  it.each(['in-2026-house-403', 'us-senate-119-2-00244'] as const)(
    '%s links each name and the bill, and stays axe-clean',
    async (name) => {
      const model = toVotePageModel(loadVoteFixture(name), ALL_PAGE_TYPES_BUILT);
      const body = await renderAstroComponent(VotePageBody, { model });
      const document = parse(`<main>${body}</main>`);
      const rowLinks = document.querySelectorAll('tbody th a[href^="/legislators/"]');
      expect(rowLinks).toHaveLength(model.positions.rows.length);
      expect(document.querySelector('strong a[href^="/bills/"]')).not.toBeNull();
      const html = `<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>h</h1>${body}</main></body></html>`;
      const findings = await runAxeOnHtml(html);
      expect(findings, describeAxeFindings(findings)).toEqual([]);
    },
  );
});

describe('the vote components on their own', () => {
  it('renders the facts as a description list', async () => {
    const model = toVotePageModel(loadVoteFixture('us-house-119-2-100'), NO_PAGE_TYPES_BUILT);
    const document = parse(await renderAstroComponent(VoteFacts, { facts: model.facts }));
    expect([...document.querySelectorAll('dt')].map((term) => term.textContent)).toEqual([
      'Chamber',
      'Date',
      'Roll call',
    ]);
  });

  it('renders the subject, the result and the document list with their headings', async () => {
    const model = toVotePageModel(loadVoteFixture('us-senate-119-1-00546'), NO_PAGE_TYPES_BUILT);
    const subject = parse(
      await renderAstroComponent(VoteSubject, {
        heading: 'What was voted on',
        subject: model.subject,
      }),
    );
    expect(subject.querySelector('p')?.textContent).toBe(
      '107 nominations, voted on together. The full list is below.',
    );
    const result = parse(
      await renderAstroComponent(VoteResult, { heading: 'Result', result: model.result }),
    );
    expect(result.querySelectorAll('.vote-totals dt')).toHaveLength(4);
    if (model.documentList === null) {
      throw new Error('the en bloc fixture has a document list');
    }
    const list = parse(
      await renderAstroComponent(VoteDocumentsList, { documentList: model.documentList }),
    );
    expect(list.querySelectorAll('li')).toHaveLength(107);
  });

  it('prints the Speaker election without totals, and the tie-break sentence', async () => {
    const speaker = toVotePageModel(loadVoteFixture('us-house-119-1-2'), NO_PAGE_TYPES_BUILT);
    const speakerResult = await renderAstroComponent(VoteResult, {
      heading: 'Result',
      result: speaker.result,
    });
    expect(speakerResult).not.toContain('<dl');
    expect(speakerResult).toContain('Members voted by naming a candidate');
    const tie = toVotePageModel(loadVoteFixture('us-senate-119-2-00009'), NO_PAGE_TYPES_BUILT);
    expect(
      await renderAstroComponent(VoteResult, { heading: 'Result', result: tie.result }),
    ).toContain('broke the tie by voting yes.');
  });

  it('replaces the table with a sentence when there are no positions, and notes printed names', async () => {
    const view = loadVoteFixture('us-house-119-2-100');
    const empty = toVotePageModel({ ...view, positions: [] }, NO_PAGE_TYPES_BUILT);
    const emptyHtml = await renderAstroComponent(VotePositionsTable, {
      positions: empty.positions,
    });
    expect(emptyHtml).not.toContain('<table');
    expect(emptyHtml).toContain('We have no record of how');

    const unresolved = toVotePageModel(
      { ...view, positions: view.positions.map((position) => ({ ...position, legislator: null })) },
      ALL_PAGE_TYPES_BUILT,
    );
    const unresolvedHtml = await renderAstroComponent(VotePositionsTable, {
      positions: unresolved.positions,
    });
    expect(unresolvedHtml).not.toContain('<a ');
    expect(unresolvedHtml).toContain('Names without a link are printed');
  });
});
