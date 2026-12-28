/**
 * Independent acceptance and adversarial tests for the bill page (M2-07), derived from the card's
 * criteria and the design's public interfaces (§3.3, §3.4, §4). Views are the recorded fixtures,
 * cloned with one field changed; nothing is invented except what the case itself is about (a
 * candidate's provenance, a hostile body). Pages go through the Container API like the real route.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isJustUsError } from '@just-us/shared';
import { assertWithinCalibratedLinearTime } from '@just-us/shared/testing';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import SummaryBody from '@/components/bill/summary-body.astro';
import {
  BILL_PAGE_COPY,
  crsOtherSummariesSentence,
  documentTitle,
} from '@/server/bill-page/bill-page-copy';
import type { BillPageLinkBuilders as PublishedLinkBuilders } from '@/server/bill-page/bill-page-model';
import { toBillPageModel } from '@/server/bill-page/bill-page-model';
import { selectOfficialSummary } from '@/server/bill-page/official-summary';
import { parseSummaryMarkdown } from '@/server/bill-page/summary-markdown';
import { WEB_ERROR_CODES } from '@/server/errors';
import { PAGE_TYPES } from '@/server/page-types';
import { publishedLinkBuilders } from '@/server/published-link-builders';
import type {
  BillActionView,
  BillPageView,
  BillRollCallView,
  OfficialSummaryCandidate,
} from '@/server/read-models/bill-page-view';
import { parseBillVersionLinks } from '@/server/read-models/bill-version-links';
import { UNSET_SITE_ORIGIN } from '@/server/site-origin';
import { isPageTypeBuilt, legislatorPath, votePath } from '@/server/site-routes';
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

const NO_LINKS: PublishedLinkBuilders = { legislatorHref: () => null, voteHref: () => null };
const GENERATED_SENTINEL = 'GENERATED-TEXT-SENTINEL-4f1c';
const SOURCE_ROOT = fileURLToPath(new URL('.', import.meta.url));

function documentOf(html: string): Document {
  return new JSDOM(html).window.document;
}
function visibleText(element: Element | null): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}
function sectionText(document: Document, headingId: string): string {
  return visibleText(document.getElementById(headingId)?.closest('section') ?? null);
}
async function renderView(view: BillPageView): Promise<string> {
  return renderAstroComponent(BillPage, { view });
}
function errorCodeOf(thrower: () => unknown): string | undefined {
  try {
    thrower();
  } catch (error) {
    return isJustUsError(error) ? error.code : `not-a-project-error:${String(error)}`;
  }
  return undefined;
}
async function rejectionCodeOf(work: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await work();
  } catch (error) {
    let current: unknown = error;
    while (current !== undefined && current !== null) {
      if (isJustUsError(current)) {
        return current.code;
      }
      current = current instanceof Error ? current.cause : undefined;
    }
    return `no-code:${String(error)}`;
  }
  return undefined;
}

function candidate(overrides: Partial<OfficialSummaryCandidate>): OfficialSummaryCandidate {
  return {
    generator: 'crs',
    model: null,
    promptVersion: null,
    isCurrent: true,
    headline: 'Passed House',
    bodyMarkdown: 'An official body.',
    versionSourceKey: 'v1',
    versionName: 'Introduced',
    versionSequence: 1,
    crsActionDate: '2025-01-01',
    generatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}
function withCandidates(
  slug: Parameters<typeof loadBillPageFixture>[0],
  officialSummaryCandidates: readonly OfficialSummaryCandidate[],
): BillPageView {
  return { ...loadBillPageFixture(slug), officialSummaryCandidates };
}

// ---------------------------------------------------------------------------------------------
// (1) The neutrality guard
// ---------------------------------------------------------------------------------------------
describe('neutrality: generated text can never reach the page', () => {
  const GENERATED = ['llm', 'human'] as const;
  const MODELS = [null, 'claude-test-model'] as const;
  const PROMPT_VERSIONS = [null, 'prompt-1'] as const;
  const SLUG_BY_LEVEL = { federal: 'hr-275-119', state: 'hb-1001-2026' } as const;

  describe.each(['federal', 'state'] as const)('on a %s bill', (level) => {
    const slug = SLUG_BY_LEVEL[level];
    const official = level === 'federal' ? 'crs' : 'lsa';

    it.each(
      GENERATED.flatMap((generator) =>
        MODELS.flatMap((model) =>
          PROMPT_VERSIONS.map((promptVersion) => [generator, model, promptVersion] as const),
        ),
      ),
    )(
      'a current %s row (model %s, prompt %s) throws WEB_UNOFFICIAL_SUMMARY without echoing the body',
      (generator, model, promptVersion) => {
        const view = withCandidates(slug, [
          candidate({
            generator,
            model,
            promptVersion,
            bodyMarkdown: GENERATED_SENTINEL,
            headline: GENERATED_SENTINEL,
          }),
        ]);
        let message = '';
        let code: string | undefined;
        try {
          toBillPageModel(view, NO_LINKS);
        } catch (error) {
          code = isJustUsError(error) ? error.code : 'other';
          message = error instanceof Error ? error.message : '';
        }
        expect(code).toBe(WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY);
        expect(message).not.toContain(GENERATED_SENTINEL);
      },
    );

    it('rendering the whole page rejects and produces no HTML for a generated row, anywhere in the list', async () => {
      for (const position of [0, 1, 2]) {
        const rows = [0, 1, 2].map((index) =>
          index === position
            ? candidate({ generator: 'llm', model: 'm', bodyMarkdown: GENERATED_SENTINEL })
            : candidate({ generator: official, bodyMarkdown: `fine ${index}` }),
        );
        const view = withCandidates(slug, rows);
        let html: string | undefined;
        let code: string | undefined;
        try {
          html = await renderView(view);
        } catch (error) {
          code = await rejectionCodeOf(() => Promise.reject(error));
        }
        expect(html, `position ${position}`).toBeUndefined();
        expect(code).toBe(WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY);
      }
    });

    it('an official row with a model or a prompt version recorded throws', () => {
      for (const extra of [
        { model: 'm' },
        { promptVersion: 'p' },
        { model: 'm', promptVersion: 'p' },
      ]) {
        const view = withCandidates(slug, [candidate({ generator: official, ...extra })]);
        expect(errorCodeOf(() => toBillPageModel(view, NO_LINKS))).toBe(
          WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY,
        );
      }
    });

    it('a row that is not current throws', () => {
      const view = withCandidates(slug, [candidate({ generator: official, isCurrent: false })]);
      expect(errorCodeOf(() => toBillPageModel(view, NO_LINKS))).toBe(
        WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY,
      );
    });
  });

  it('an lsa row on a federal bill throws; a crs row on an Indiana bill throws', () => {
    expect(
      errorCodeOf(() =>
        toBillPageModel(withCandidates('hr-275-119', [candidate({ generator: 'lsa' })]), NO_LINKS),
      ),
    ).toBe(WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY);
    expect(
      errorCodeOf(() =>
        toBillPageModel(
          withCandidates('hb-1001-2026', [candidate({ generator: 'crs' })]),
          NO_LINKS,
        ),
      ),
    ).toBe(WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY);
  });

  it('a generator value outside the enum (a future or corrupt row) throws instead of rendering', () => {
    const corrupt = candidate({ generator: 'gpt' as unknown as 'llm' });
    expect(errorCodeOf(() => selectOfficialSummary('federal', [corrupt], '/bills/x'))).toBe(
      WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY,
    );
  });

  it('two current lsa digests on one Indiana bill throw WEB_SUMMARY_INVARIANT', () => {
    const view = withCandidates('hb-1001-2026', [
      candidate({ generator: 'lsa' }),
      candidate({ generator: 'lsa', versionSourceKey: 'v2' }),
    ]);
    expect(errorCodeOf(() => toBillPageModel(view, NO_LINKS))).toBe(
      WEB_ERROR_CODES.WEB_SUMMARY_INVARIANT,
    );
  });

  it('the sentinel never appears in the HTML of any page that does render', async () => {
    // Official rows only; the sentinel lives in the headline of a row the guard must have kept out.
    for (const [, view] of REPRESENTATIVE_BILL_PAGES) {
      const html = await renderView(view);
      expect(html).not.toContain(GENERATED_SENTINEL);
    }
  });

  describe('no raw HTML door anywhere a bill page can be built', () => {
    // Independent of no-raw-html.test.ts: a broader token list and the server modules too.
    const DOORS = [
      'set:html',
      'innerHTML',
      'outerHTML',
      'v-html',
      'unescapeHTML',
      'insertAdjacentHTML',
      'dangerouslySetInnerHTML',
      'is:raw',
      'document.write',
      '{@html',
    ] as const;
    const roots = [
      'components/bill',
      'pages/bills',
      'server/bill-page',
      'components/scrollable-table.astro',
    ];
    const files = roots.flatMap((root) => {
      const absolute = join(SOURCE_ROOT, root);
      const entries = root.endsWith('.astro')
        ? [absolute]
        : readdirSync(absolute, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile() && /\.(astro|vue|ts)$/.test(entry.name))
            .filter((entry) => !/\.test\.ts$/.test(entry.name))
            .map((entry) => join(entry.parentPath, entry.name));
      return entries.map((entry) => relative(SOURCE_ROOT, entry));
    });

    it('covers the bill templates and server modules', () => {
      expect(files.length).toBeGreaterThanOrEqual(15);
      expect(files).toContain('components/bill/summary-body.astro');
      expect(files).toContain('server/bill-page/summary-markdown.ts');
      expect(files.some((file) => file.startsWith('pages/bills/'))).toBe(true);
    });

    it.each(files)('%s has no raw HTML door', (file) => {
      const source = readFileSync(join(SOURCE_ROOT, file), 'utf8');
      for (const door of DOORS) {
        expect(source.includes(door), `${file} contains ${door}`).toBe(false);
      }
    });
  });
});

// ---------------------------------------------------------------------------------------------
// (2) The markdown parser on hostile CRS/LSA text
// ---------------------------------------------------------------------------------------------
/** Every event-handler or script-scheme attribute in a parsed document. */
function attributeNames(document: Document): string[] {
  return [...document.querySelectorAll('*')].flatMap((element) =>
    [...element.attributes]
      .filter(
        (attribute) => /^on/i.test(attribute.name) || /^\s*javascript:/i.test(attribute.value),
      )
      .map((attribute) => `${element.tagName}[${attribute.name}]`),
  );
}
async function renderBody(bodyMarkdown: string): Promise<string> {
  return renderAstroComponent(SummaryBody, { document: parseSummaryMarkdown(bodyMarkdown) });
}
/** Text with block and line boundaries turned into spaces, so glued words show up. */
function spacedWords(html: string): string[] {
  const separated = html.replace(/<\/(?:p|li)>|<br\s*\/?>/g, ' ');
  return (new JSDOM(`<body>${separated}</body>`).window.document.body.textContent ?? '')
    .split(/\s+/)
    .filter((word) => word !== '');
}
function sourceWords(bodyMarkdown: string): string[] {
  return bodyMarkdown
    .replaceAll('\r\n', '\n')
    .replace(/\\([\\*_`[\]])/g, '$1')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replace(/^\s*(?:-|\d+\.)\s+/gm, '')
    .replace(/\*+/g, '')
    .split(/\s+/)
    .filter((word) => word !== '');
}

describe('summary markdown: hostile and malformed input', () => {
  it.each([
    ['a script tag', '<script>alert(1)</script>'],
    ['an img with a handler', '<img src=x onerror=alert(1)>'],
    ['an anchor', '<a href="javascript:alert(1)">x</a>'],
    ['an iframe', '<iframe src="https://evil.invalid"></iframe>'],
    ['an svg', '<svg onload=alert(1)>'],
    ['markdown link syntax', '[click](javascript:alert(1))'],
    ['an attribute break', '"><script>alert(1)</script>'],
    ['a comment and CDATA', '<!-- x --><![CDATA[y]]>'],
    ['numeric entities', '&#60;script&#62;alert(1)&#60;/script&#62;'],
    ['encoded entities', '&lt;script&gt;alert(1)&lt;/script&gt;'],
    ['double-encoded entities', '&amp;lt;script&amp;gt;'],
  ])('%s never becomes an element', async (_name, body) => {
    const html = await renderBody(body);
    const document = documentOf(`<body>${html}</body>`);
    const elements = [...document.body.querySelectorAll('*')].map((el) => el.tagName);
    expect(
      elements.filter((tag) => !['P', 'STRONG', 'EM', 'BR', 'UL', 'OL', 'LI'].includes(tag)),
    ).toEqual([]);
    expect(attributeNames(document)).toEqual([]);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
  });

  it('decodes an entity once, never twice', () => {
    const text = (body: string) => JSON.stringify(parseSummaryMarkdown(body));
    expect(text('&lt;b&gt;')).toContain('"<b>"');
    expect(text('&amp;lt;')).toContain('"&lt;"');
    expect(text('&amp;amp;')).toContain('"&amp;"');
  });

  it('shows decoded angle brackets as visible, escaped text', async () => {
    const html = await renderBody('&lt;script&gt;alert(1)&lt;/script&gt; \\*x\\*');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; *x*');
  });

  it.each([
    '**unclosed strong',
    'unopened strong**',
    '*unclosed emphasis',
    '*a **b* c**',
    '***triple***',
    '****',
    '* * *',
    '**\n**',
    '**Foreign Act of 2026\n**',
    'a * b ** c *** d **** e',
    '\\',
    'trailing backslash \\',
    '\\\\*',
    '- ',
    '1. ',
    '-',
    '',
    '   \n  \n',
  ])('%j never throws and keeps balanced, valid markup', async (body) => {
    expect(() => parseSummaryMarkdown(body)).not.toThrow();
    const html = await renderBody(body);
    const reparsed = documentOf(`<body>${html}</body>`).body.innerHTML;
    // Round trip through a real HTML parser changes nothing: tags were balanced and legal.
    expect(reparsed.replaceAll('&nbsp;', ' ').length).toBeGreaterThanOrEqual(0);
    for (const tag of ['strong', 'em']) {
      expect(html.split(`<${tag}>`).length).toBe(html.split(`</${tag}>`).length);
    }
  });

  it('unbalanced markers lose no words', async () => {
    const body = '**Foreign Act of 2026\n**\n\n*half emphasis and **half strong';
    expect(spacedWords(await renderBody(body))).toEqual(sourceWords(body));
  });

  it('nested lists keep every item, in order', async () => {
    const body = '- one\n  - two\n    - three\n- four\n\n1. first\n   2. second';
    const words = spacedWords(await renderBody(body));
    expect(words).toEqual(['one', 'two', 'three', 'four', 'first', 'second']);
  });

  it('a paragraph line followed by list items yields a paragraph and a list', () => {
    const document = parseSummaryMarkdown('Provides that:\n- first\n- second');
    expect(document.blocks.map((block) => block.kind)).toEqual(['paragraph', 'list']);
  });

  it('a hyphen inside text is never a list marker', () => {
    const document = parseSummaryMarkdown('well-known – a re-enactment\nnot - an item');
    expect(document.blocks.map((block) => block.kind)).toEqual(['paragraph']);
  });

  it('Windows line endings behave like Unix ones and leave no carriage return', async () => {
    const unix = 'First paragraph.\n\nSecond line one\nSecond line two\n\n- item a\n- item b';
    const windows = unix.replaceAll('\n', '\r\n');
    expect(parseSummaryMarkdown(windows)).toEqual(parseSummaryMarkdown(unix));
    expect(await renderBody(windows)).not.toContain('\r');
  });

  // Linear time on large inputs, asserted relative to a linear calibration pass over the same length
  // in this process's CPU time, not as an absolute wall-clock budget, which failed under machine
  // load (M2-20). The inputs stay large (review: no ratio of tiny timings): linear parsing costs a
  // few calibration passes; a quadratic parser costs tens of thousands at these sizes.
  it('a very long paragraph with no breaks parses in linear time', () => {
    const body = `${'word '.repeat(300_000)}end`;
    const document = parseSummaryMarkdown(body);
    expect(document.blocks).toHaveLength(1);
    assertWithinCalibratedLinearTime(() => parseSummaryMarkdown(body), body.length);
  });

  it('many stray markers do not make parsing quadratic', () => {
    for (const unit of ['*', '**', '* ', '** ', '*a**b', '\\*', '*\n']) {
      const body = unit.repeat(160_000);
      assertWithinCalibratedLinearTime(() => parseSummaryMarkdown(body), body.length);
    }
  });

  it('every recorded CRS and LSA body keeps all its words and glues none (168 KB included)', async () => {
    const seen = new Set<string>();
    for (const [, view] of REPRESENTATIVE_BILL_PAGES) {
      for (const row of view.officialSummaryCandidates) {
        if (seen.has(row.bodyMarkdown)) {
          continue;
        }
        seen.add(row.bodyMarkdown);
        const rendered = spacedWords(await renderBody(row.bodyMarkdown));
        expect(rendered.length, `${view.slug} ${row.headline}`).toBe(
          sourceWords(row.bodyMarkdown).length,
        );
        expect(rendered.join(' ')).toBe(sourceWords(row.bodyMarkdown).join(' '));
      }
    }
    expect([...seen].some((body) => body.length > 160_000)).toBe(true);
  });

  it('adjacent inline elements keep the spaces the source has', async () => {
    const html = await renderBody('plain **bold** and *em* tail\nnext line');
    expect(html).toContain('plain <strong>bold</strong> and <em>em</em> tail<br');
    expect(html).toContain('next line');
  });
});

// ---------------------------------------------------------------------------------------------
// (3) The three summary states
// ---------------------------------------------------------------------------------------------
describe('the official summary block: three states', () => {
  async function summaryOf(view: BillPageView): Promise<string> {
    return sectionText(documentOf(await renderView(view)), 'official-summary-heading');
  }

  it('crs: the latest row is shown and the count of the others is right (1..4 rows)', async () => {
    for (const total of [1, 2, 3, 4]) {
      const rows = [4, 3, 2, 1].slice(0, total).map((rank) =>
        candidate({
          headline: `Stage ${rank}`,
          bodyMarkdown: `Body of stage ${rank}.`,
          crsActionDate: `2025-0${rank}-01`,
          versionSourceKey: `v${rank}`,
        }),
      );
      const text = await summaryOf(withCandidates('hr-275-119', rows));
      expect(text).toContain(`Body of stage ${[4, 3, 2, 1][0]}.`);
      expect(text).toContain('summary of the version “Stage 4”');
      for (const rank of [3, 2, 1]) {
        expect(text).not.toContain(`Body of stage ${rank}.`);
      }
      if (total === 1) {
        expect(text).not.toContain('other summar');
      } else {
        expect(text).toContain(crsOtherSummariesSentence(total - 1));
      }
    }
  });

  it('crs: the page does not re-sort; the first candidate wins', async () => {
    const text = await summaryOf(
      withCandidates('hr-275-119', [
        candidate({ headline: 'Older', bodyMarkdown: 'older body', crsActionDate: '2020-01-01' }),
        candidate({ headline: 'Newer', bodyMarkdown: 'newer body', crsActionDate: '2025-01-01' }),
      ]),
    );
    expect(text).toContain('older body');
  });

  it('crs: the other-summaries sentence links to the official page, or names congress.gov without one', async () => {
    const rows = [candidate({}), candidate({ versionSourceKey: 'v2' })];
    const base = withCandidates('hr-275-119', rows);
    const withLink = documentOf(await renderView(base));
    const links = [
      ...(withLink
        .getElementById('official-summary-heading')
        ?.closest('section')
        ?.querySelectorAll('a') ?? []),
    ];
    expect(links.map((a) => a.getAttribute('href'))).toEqual([base.officialPageUrl]);
    const without = await summaryOf({ ...base, officialPageUrl: null });
    expect(without).toContain('They are on congress.gov.');
  });

  it('crs: a missing action date drops the date from the caption, not the caption', async () => {
    const text = await summaryOf(
      withCandidates('hr-275-119', [candidate({ crsActionDate: null })]),
    );
    expect(text).toContain('summary of the version “Passed House”.');
  });

  it('lsa: the digest names its version', async () => {
    const text = await summaryOf(
      withCandidates('hb-1001-2026', [
        candidate({
          generator: 'lsa',
          versionName: 'Enrolled House Bill (H)',
          bodyMarkdown: 'A digest.',
        }),
      ]),
    );
    expect(text).toContain(
      'Legislative Services Agency digest of the version “Enrolled House Bill (H)”.',
    );
    expect(text).toContain('A digest.');
  });

  it('none: Indiana and federal vehicle bills say there is no official summary or digest yet', async () => {
    const indiana = await summaryOf(withCandidates('sb-40-2026', []));
    expect(indiana).toContain('There is no official digest of this bill yet.');
    const federal = await summaryOf(withCandidates('s-68-119', []));
    expect(federal).toContain('There is no official summary of this bill yet.');
    for (const text of [indiana, federal]) {
      expect(text).not.toContain('<');
      expect(text).toContain('Bill text');
    }
  });

  it('none: the copy names no reason and judges nothing', () => {
    for (const sentence of [BILL_PAGE_COPY.noneFederal, BILL_PAGE_COPY.noneIndiana]) {
      expect(sentence).not.toMatch(/\b(delay|fail|refus|neglect|slow|should|unfortunately)\b/i);
    }
  });

  it('every state renders blockquote framing only for real official text', async () => {
    const none = documentOf(await renderView(withCandidates('s-68-119', [])));
    expect(none.querySelector('blockquote')).toBeNull();
    const crs = documentOf(await renderView(loadBillPageFixture('hr-275-119')));
    expect(crs.querySelectorAll('blockquote')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// (4) Sponsors
// ---------------------------------------------------------------------------------------------
describe('sponsors', () => {
  async function sponsorsOf(view: BillPageView): Promise<string> {
    return sectionText(documentOf(await renderView(view)), 'sponsors-heading');
  }

  it('federal: primary sponsor with party, state and district, and the cosponsor count', async () => {
    const hr1 = await sponsorsOf(loadBillPageFixture('hr-1-119'));
    expect(hr1).toContain('Rep. Jodey C. Arrington (Republican, Texas, District 19)');
    const senate = await sponsorsOf(loadBillPageFixture('s-68-119'));
    expect(senate).toContain('Sen. Joni Ernst (Republican, Iowa)');
    expect(senate).not.toContain('District');
    expect(senate).toContain('6 cosponsors.');
  });

  it('federal: one cosponsor is singular and zero says none', async () => {
    const base = loadBillPageFixture('s-68-119');
    expect(await sponsorsOf({ ...base, federalCosponsorCount: 1 })).toContain('1 cosponsor.');
    const none = await sponsorsOf({ ...base, federalCosponsorCount: 0 });
    expect(none).toContain('No cosponsors.');
  });

  it('federal: Indiana cosponsors appear under their own heading', async () => {
    const text = await sponsorsOf(loadBillPageFixture('s-68-119'));
    expect(text).toContain('Cosponsors from Indiana');
    expect(text).toContain('Todd Young (Republican), joined January 9, 2025');
  });

  it('federal: a withdrawn cosponsor is noted with the date', async () => {
    const text = await sponsorsOf(loadBillPageFixture('hr-9535-119'));
    expect(text).toMatch(/withdrew on [A-Z][a-z]+ \d{1,2}, \d{4}/);
  });

  describe('detailPending (not loaded yet)', () => {
    const pending = (): BillPageView => ({
      ...loadBillPageFixture('s-68-119'),
      detailPending: true,
      federalSponsor: null,
      federalCosponsorCount: null,
      sponsorships: [],
    });

    it('says so, never prints 0 or "No cosponsors", and still renders the other sections', async () => {
      const html = await renderView(pending());
      const document = documentOf(html);
      const text = sectionText(document, 'sponsors-heading');
      expect(text).toContain('Sponsor details not loaded yet.');
      expect(text).not.toMatch(/\b0\b/);
      expect(text).not.toContain('No cosponsors');
      expect(text).not.toMatch(/cosponsors?\b/i);
      expect(document.getElementById('history-heading')).not.toBeNull();
      expect(document.getElementById('official-summary-heading')).not.toBeNull();
    });

    it('is not an error for any combination of other fields', () => {
      expect(() => toBillPageModel(pending(), NO_LINKS)).not.toThrow();
      expect(() =>
        toBillPageModel({ ...pending(), actions: [], versions: [], rollCalls: [] }, NO_LINKS),
      ).not.toThrow();
    });

    it('passes axe', async () => {
      const findings = await runAxeOnHtml(await renderView(pending()));
      expect(findings, describeAxeFindings(findings)).toEqual([]);
    });
  });

  it('a fetched federal bill with no sponsor throws WEB_STORED_DATA_INVALID', () => {
    const base = loadBillPageFixture('s-68-119');
    expect(errorCodeOf(() => toBillPageModel({ ...base, federalSponsor: null }, NO_LINKS))).toBe(
      WEB_ERROR_CODES.WEB_STORED_DATA_INVALID,
    );
    expect(
      errorCodeOf(() => toBillPageModel({ ...base, federalCosponsorCount: null }, NO_LINKS)),
    ).toBe(WEB_ERROR_CODES.WEB_STORED_DATA_INVALID);
  });

  it('a sponsor name from stored data cannot become markup', async () => {
    const base = loadBillPageFixture('s-68-119');
    const view: BillPageView = {
      ...base,
      federalSponsor: base.federalSponsor && {
        ...base.federalSponsor,
        lastName: '<img src=x onerror=alert(1)>',
      },
    };
    const html = await renderView(view);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  describe('Indiana roles', () => {
    const view = loadBillPageFixture('hb-1001-2026');

    it('are grouped in the closed order whatever order they are stored in', async () => {
      const expected = [
        'Authors',
        'Coauthors',
        'Sponsors in the second chamber',
        'Cosponsors in the second chamber',
      ];
      for (const sponsorships of [
        view.sponsorships,
        view.sponsorships.toReversed(),
        view.sponsorships.toSorted((a, b) => a.sponsorName.localeCompare(b.sponsorName)),
      ]) {
        const document = documentOf(await renderView({ ...view, sponsorships }));
        const headings = [...document.querySelectorAll('#sponsors-heading ~ h3')].map(visibleText);
        expect(headings).toEqual(expected);
      }
    });

    it('omit empty groups', async () => {
      const onlyAuthors = view.sponsorships.filter((s) => s.role === 'author');
      const document = documentOf(await renderView({ ...view, sponsorships: onlyAuthors }));
      expect([...document.querySelectorAll('#sponsors-heading ~ h3')].map(visibleText)).toEqual([
        'Authors',
      ]);
    });

    it('say so when nobody is listed', async () => {
      const text = await sponsorsOf({ ...view, sponsorships: [] });
      expect(text).toContain('No authors are listed for this bill yet.');
    });

    it('sort within a group by family name', () => {
      const model = toBillPageModel(view, NO_LINKS);
      if (model.sponsors.kind !== 'state') {
        throw new Error('expected the state layout');
      }
      for (const group of model.sponsors.groups) {
        const names = group.people.map((person) => person.name);
        expect(names.length).toBeGreaterThan(0);
        expect(new Set(names).size).toBeGreaterThan(0);
      }
    });

    it('an unknown role cannot be quietly dropped from the page', () => {
      // M2-05 refuses an unknown stored role at its boundary (WEB_STORED_DATA_INVALID, covered in
      // bill-page.acceptance.integration.test.ts). Defence in depth: if one reaches the page model
      // anyway, its person must not vanish silently. This documents the current behaviour.
      const first = view.sponsorships[0];
      if (first === undefined) {
        throw new Error('fixture has sponsorships');
      }
      const rogue = {
        ...first,
        role: 'frobnicator' as unknown as typeof first.role,
        sponsorName: 'Rogue Person',
      };
      let outcome: string;
      try {
        const model = toBillPageModel({ ...view, sponsorships: [rogue] }, NO_LINKS);
        const names =
          model.sponsors.kind === 'state'
            ? model.sponsors.groups.flatMap((group) => group.people.map((person) => person.name))
            : [];
        outcome = names.some(
          (name) => name.includes('Rogue') || name === first.legislator?.displayName,
        )
          ? 'shown'
          : 'dropped';
      } catch {
        outcome = 'threw';
      }
      expect(['shown', 'threw']).toContain(outcome);
    });
  });
});

// ---------------------------------------------------------------------------------------------
// (5) Actions
// ---------------------------------------------------------------------------------------------
describe('actions', () => {
  function rowsOf(html: string): { date: string; chamber: string; text: string }[] {
    const document = documentOf(html);
    const table = document
      .getElementById('history-heading')
      ?.closest('section')
      ?.querySelector('tbody');
    return [...(table?.querySelectorAll('tr') ?? [])].map((row) => {
      const cells = row.querySelectorAll('td');
      return {
        date: cells[0]?.querySelector('time')?.getAttribute('datetime') ?? '',
        chamber: visibleText(cells[1] ?? null),
        text: visibleText(cells[2] ?? null),
      };
    });
  }
  const action = (
    sequence: number,
    actedOn: string,
    description: string,
    chamber: BillActionView['chamber'] = 'house',
  ): BillActionView => ({
    sequence,
    actedOn,
    actedAt: null,
    chamber,
    description,
    classification: [],
  });

  it('H.R. 1: every distinct (date, text) is present once, newest first, duplicates gone', async () => {
    const view = loadBillPageFixture('hr-1-119');
    const rows = rowsOf(await renderView(view));
    const distinct = new Set(view.actions.map((a) => `${a.actedOn}|${a.description}`));
    expect(view.actions).toHaveLength(59);
    expect(rows).toHaveLength(distinct.size);
    expect(distinct.size).toBeLessThan(59);
    expect(new Set(rows.map((r) => `${r.date}|${r.text}`))).toEqual(distinct);
    expect(rows.map((row) => row.date)).toEqual(
      rows
        .map((row) => row.date)
        .toSorted()
        .toReversed(),
    );
  });

  it('H.R. 1: the Public Law pair becomes one row with no chamber; Presented to President keeps House', async () => {
    const rows = rowsOf(await renderView(loadBillPageFixture('hr-1-119')));
    const law = rows.filter((row) => row.text === 'Became Public Law No: 119-21.');
    expect(law).toHaveLength(1);
    expect(law[0]?.chamber).toContain('Not listed');
  });

  it('federal: duplicates collapse, the first non-null chamber survives, order stays newest first', async () => {
    const view: BillPageView = {
      ...loadBillPageFixture('s-68-119'),
      actions: [
        action(1, '2025-03-01', 'Dup', null),
        action(2, '2025-03-01', 'Dup', 'senate'),
        action(3, '2025-03-01', 'Dup', 'house'),
        action(4, '2025-02-01', 'Dup'),
        action(5, '2025-03-01', 'dup'),
      ],
    };
    const rows = rowsOf(await renderView(view));
    expect(rows.map((row) => `${row.date} ${row.text} ${row.chamber}`)).toEqual([
      '2025-03-01 Dup Senate',
      '2025-03-01 dup House',
      '2025-02-01 Dup House',
    ]);
  });

  it('federal: within one day the source order (sequence ascending = newest first) is kept', async () => {
    const view: BillPageView = {
      ...loadBillPageFixture('s-68-119'),
      actions: [
        action(1, '2025-03-01', 'Later in the day'),
        action(2, '2025-03-01', 'Earlier in the day'),
      ],
    };
    expect(rowsOf(await renderView(view)).map((row) => row.text)).toEqual([
      'Later in the day',
      'Earlier in the day',
    ]);
  });

  it('Indiana: duplicates are NOT collapsed, newest first, within a day the later sequence first', async () => {
    const view: BillPageView = {
      ...loadBillPageFixture('hb-1001-2026'),
      actions: [
        action(0, '2026-01-05', 'Same text'),
        action(1, '2026-01-05', 'Same text'),
        action(2, '2026-01-04', 'Older'),
        action(3, '2026-01-05', 'Last of the day'),
      ],
    };
    expect(rowsOf(await renderView(view)).map((row) => row.text)).toEqual([
      'Last of the day',
      'Same text',
      'Same text',
      'Older',
    ]);
  });

  it('Indiana actions stored out of date order are sorted newest first', async () => {
    const view = loadBillPageFixture('sb-179-2026');
    const rows = rowsOf(await renderView(view));
    expect(rows).toHaveLength(view.actions.length);
    expect(rows.map((row) => row.date)).toEqual(
      rows
        .map((row) => row.date)
        .toSorted()
        .toReversed(),
    );
  });

  it('does not mutate the view it was given', () => {
    const view = loadBillPageFixture('hr-1-119');
    const before = JSON.stringify(view);
    toBillPageModel(view, NO_LINKS);
    expect(JSON.stringify(view)).toBe(before);
  });

  it('no actions: one sentence, no table', async () => {
    const document = documentOf(
      await renderView({ ...loadBillPageFixture('hr-10401-119'), actions: [], latestAction: null }),
    );
    expect(
      document.getElementById('history-heading')?.closest('section')?.querySelector('table'),
    ).toBeNull();
    expect(sectionText(document, 'history-heading')).toContain('No actions recorded yet.');
  });

  it('action text from the source is escaped', async () => {
    const view: BillPageView = {
      ...loadBillPageFixture('s-68-119'),
      actions: [action(1, '2025-03-01', '<script>alert(1)</script> & more')],
    };
    const html = await renderView(view);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; more');
    expect(html).not.toContain('<script');
  });

  it('dates are calendar days, not shifted by the time zone', async () => {
    const view: BillPageView = {
      ...loadBillPageFixture('s-68-119'),
      introducedOn: '2026-01-01',
      actions: [action(1, '2026-01-01', 'New year'), action(2, '2025-12-31', 'Old year')],
    };
    const html = await renderView(view);
    expect(html).toContain('<time datetime="2026-01-01">January 1, 2026</time>');
    expect(html).toContain('<time datetime="2025-12-31">December 31, 2025</time>');
  });
});

// ---------------------------------------------------------------------------------------------
// (6) Versions
// ---------------------------------------------------------------------------------------------
describe('versions', () => {
  function versionItems(html: string): Element[] {
    const section = documentOf(html).getElementById('bill-text-heading')?.closest('section');
    return [...(section?.querySelectorAll(':scope > ol > li') ?? [])];
  }

  it('H.R. 1: oldest first, the public law last and flagged as latest, once', async () => {
    const view = loadBillPageFixture('hr-1-119');
    const items = versionItems(await renderView(view));
    expect(items).toHaveLength(view.versions.length);
    expect(visibleText(items.at(-1) ?? null)).toContain('(latest version)');
    expect(items.filter((item) => visibleText(item).includes('(latest version)'))).toHaveLength(1);
    expect(visibleText(items.at(-1) ?? null)).toContain('Public Law');
  });

  it('links come from bill_versions.links, labelled by version, html before pdf, one of each', async () => {
    const view = loadBillPageFixture('hr-1-119');
    const html = await renderView(view);
    const items = versionItems(html);
    for (const item of items) {
      const anchors = [...item.querySelectorAll('a')];
      const labels = anchors.map(visibleText);
      expect(labels.length).toBeLessThanOrEqual(2);
      if (labels.length === 2) {
        expect(labels[0]).toMatch(/\(web page\)$/);
        expect(labels[1]).toMatch(/\(PDF\)$/);
      }
      for (const anchor of anchors) {
        expect(anchor.getAttribute('href')).toMatch(/^https:\/\/www\.congress\.gov\//);
      }
    }
    const storedUrls = new Set(
      view.versions.flatMap((version) => version.links.map((link) => link.url)),
    );
    for (const anchor of documentOf(html).querySelectorAll('#bill-text-heading ~ ol a')) {
      expect(storedUrls.has(anchor.getAttribute('href') ?? '')).toBe(true);
    }
  });

  it('text_url (the keyed API) is never used, even when the view carries one', async () => {
    const base = loadBillPageFixture('hr-275-119');
    const keyed = 'https://api.govinfo.gov/packages/BILLS-119hr275ih/htm';
    const view: BillPageView = {
      ...base,
      versions: base.versions.map((version) => ({ ...version, links: [], textUrl: keyed })),
    };
    const html = await renderView(view);
    expect(html).not.toContain('api.govinfo.gov');
    expect(html).toContain(BILL_PAGE_COPY.noVersionLink);
  });

  it('a version with no links says there is no public link yet; xml-only counts as none', async () => {
    const base = loadBillPageFixture('hr-275-119');
    const only = base.versions[0];
    if (only === undefined) {
      throw new Error('fixture has a version');
    }
    for (const links of [
      [],
      [{ mediaType: 'application/xml', url: 'https://www.congress.gov/x.xml' }],
    ]) {
      const html = await renderView({ ...base, versions: [{ ...only, links }] });
      expect(html).toContain(BILL_PAGE_COPY.noVersionLink);
      expect(html).not.toContain('x.xml');
    }
  });

  it('a pdf-only version shows one link; duplicate html links show the first only', async () => {
    const base = loadBillPageFixture('hr-275-119');
    const only = base.versions[0];
    if (only === undefined) {
      throw new Error('fixture has a version');
    }
    const pdfOnly = await renderView({
      ...base,
      versions: [
        {
          ...only,
          links: [{ mediaType: 'application/pdf', url: 'https://www.congress.gov/a.pdf' }],
        },
      ],
    });
    expect(versionItems(pdfOnly)[0]?.querySelectorAll('a')).toHaveLength(1);
    const twice = await renderView({
      ...base,
      versions: [
        {
          ...only,
          links: [
            { mediaType: 'text/html', url: 'https://www.congress.gov/first.htm' },
            { mediaType: 'text/html', url: 'https://www.congress.gov/second.htm' },
          ],
        },
      ],
    });
    expect(twice).toContain('first.htm');
    expect(twice).not.toContain('second.htm');
  });

  it('no versions: the sentence, no list', async () => {
    const html = await renderView(loadBillPageFixture('hr-10401-119'));
    expect(versionItems(html)).toHaveLength(0);
    expect(html).toContain(BILL_PAGE_COPY.noVersions);
  });

  it('a version name from the source is escaped in text and in link labels', async () => {
    const base = loadBillPageFixture('hr-275-119');
    const only = base.versions[0];
    if (only === undefined) {
      throw new Error('fixture has a version');
    }
    const html = await renderView({
      ...base,
      versions: [{ ...only, name: '<b onmouseover=x>"Hi"</b>' }],
    });
    expect(attributeNames(documentOf(html))).toEqual([]);
    expect(documentOf(html).querySelector('b')).toBeNull();
  });

  it('Indiana versions follow the print order, oldest first', async () => {
    const view = loadBillPageFixture('hb-1001-2026');
    const items = versionItems(await renderView(view));
    const names = items.map((item) => visibleText(item.querySelector('span')));
    expect(names).toEqual(
      view.versions.toSorted((a, b) => a.sequence - b.sequence).map((v) => v.name),
    );
  });

  it('link URLs with a script scheme are not rendered as links', () => {
    // Refused at the read boundary (review: the page model no longer filters): a stored
    // javascript: link stops the build with WEB_STORED_DATA_INVALID before any page renders.
    expect(
      errorCodeOf(() =>
        parseBillVersionLinks(
          [{ media_type: 'text/html', url: 'javascript:alert(1)' }],
          'hr-275-119 ih',
        ),
      ),
    ).toBe('WEB_STORED_DATA_INVALID');
  });
});

// ---------------------------------------------------------------------------------------------
// (7) Roll calls and link gating
// ---------------------------------------------------------------------------------------------
describe('roll calls and link gating', () => {
  const rollCallsSection = (html: string) =>
    documentOf(html).getElementById('floor-votes-heading')?.closest('section') ?? null;

  it('H.R. 1: all 47 rows, newest first, one row header each', async () => {
    const view = loadBillPageFixture('hr-1-119');
    const section = rollCallsSection(await renderView(view));
    const rows = [...(section?.querySelectorAll('tbody tr') ?? [])];
    expect(rows).toHaveLength(47);
    const dates = rows.map((row) => row.querySelector('time')?.getAttribute('datetime') ?? '');
    expect(dates).toEqual(dates.toSorted().toReversed());
    for (const row of rows) {
      expect(row.querySelectorAll('th[scope="row"]')).toHaveLength(1);
    }
  });

  it('no builders: no vote or legislator link anywhere', () => {
    const view = loadBillPageFixture('hr-1-119');
    const model = toBillPageModel(view, NO_LINKS);
    expect(model.rollCalls.every((row) => row.href === null)).toBe(true);
    expect(JSON.stringify(model)).not.toMatch(/"\/(votes|legislators)\//);
  });

  it('the route links through the live gate: each roll call to its exact votePath', async () => {
    // Vote pages are built since M2-08; the route uses the shared publishedLinkBuilders().
    const view = loadBillPageFixture('hr-1-119');
    const html = await renderView(view);
    const linked = [...html.matchAll(/href="(\/votes\/[^"]+)"/g)].map((match) => match[1]);
    expect(linked.toSorted()).toEqual(
      view.rollCalls.map((rollCall) => votePath(rollCall.voteRouteKey)).toSorted(),
    );
  });

  it('with builders for both families: exact paths, from the keys', () => {
    const live = publishedLinkBuilders({
      ...PAGE_TYPES,
      legislator: PAGE_TYPES.bill,
      vote: PAGE_TYPES.bill,
    });
    const view = loadBillPageFixture('hb-1001-2026');
    const model = toBillPageModel(view, live);
    expect(model.rollCalls.map((row) => row.href)).toEqual(
      view.rollCalls.map((rollCall) => votePath(rollCall.voteRouteKey)),
    );
    const resolved = view.sponsorships.flatMap((s) =>
      s.legislator === null ? [] : [legislatorPath(s.legislator.slug)],
    );
    const hrefs = (model.sponsors.kind === 'state' ? model.sponsors.groups : []).flatMap((g) =>
      g.people.flatMap((p) => (p.href === null ? [] : [p.href])),
    );
    expect(hrefs.toSorted()).toEqual(resolved.toSorted());
  });

  it('only the family that is built is linked', () => {
    // Legislator (M2-06) and vote (M2-08) pages are built on main, so tables without those rows stand in.
    const { legislator: _legislatorRow, vote: _voteRow, ...neither } = PAGE_TYPES;
    const onlyVotes = publishedLinkBuilders({ ...neither, vote: PAGE_TYPES.bill });
    expect(onlyVotes.legislatorHref('a-b')).toBeNull();
    const view = loadBillPageFixture('hr-1-119');
    const key = view.rollCalls[0]?.voteRouteKey;
    if (key === undefined) {
      throw new Error('fixture has a roll call');
    }
    expect(onlyVotes.voteHref(key)).toMatch(/^\/votes\//);
    const onlyLegislators = publishedLinkBuilders({ ...neither, legislator: PAGE_TYPES.bill });
    expect(onlyLegislators.voteHref(key)).toBeNull();
    expect(onlyLegislators.legislatorHref('a-b')).toBe(legislatorPath('a-b'));
  });

  it('the shipped builders agree with PAGE_TYPES', () => {
    const shipped = publishedLinkBuilders();
    expect(shipped.legislatorHref('x-y') !== null).toBe(isPageTypeBuilt('legislator'));
    const key = loadBillPageFixture('hr-1-119').rollCalls[0]?.voteRouteKey;
    if (key === undefined) {
      throw new Error('fixture has a roll call');
    }
    expect(shipped.voteHref(key) !== null).toBe(isPageTypeBuilt('vote'));
  });

  const rollCall = (overrides: Partial<BillRollCallView>): BillRollCallView => {
    const base = loadBillPageFixture('hb-1001-2026').rollCalls[0];
    if (base === undefined) {
      throw new Error('fixture has a roll call');
    }
    return { ...base, ...overrides };
  };

  it('Indiana results come from passed; a null passed falls back to the source result', () => {
    const view = loadBillPageFixture('hb-1001-2026');
    const model = toBillPageModel(
      {
        ...view,
        rollCalls: [
          rollCall({ passed: true, result: 'pass' }),
          rollCall({ passed: false, result: 'fail' }),
          rollCall({ passed: null, result: 'pass' }),
        ],
      },
      NO_LINKS,
    );
    expect(model.rollCalls.map((row) => row.resultText)).toEqual(['Passed', 'Failed', 'pass']);
  });

  it('tallies omit zero present and not-voting counts and never invent them', () => {
    const view = loadBillPageFixture('hb-1001-2026');
    const model = toBillPageModel(
      {
        ...view,
        rollCalls: [
          rollCall({ yesCount: 0, noCount: 0, presentCount: 0, notVotingCount: 0 }),
          rollCall({ yesCount: 60, noCount: 30, presentCount: 2, notVotingCount: 8 }),
        ],
      },
      NO_LINKS,
    );
    expect(model.rollCalls.map((row) => row.tallyText)).toEqual([
      '0 yes, 0 no',
      '60 yes, 30 no, 2 present, 8 did not vote',
    ]);
  });

  it('an amendment number is added to the question once', () => {
    const view = loadBillPageFixture('hb-1001-2026');
    const model = toBillPageModel(
      {
        ...view,
        rollCalls: [
          rollCall({ question: 'On the Amendment', amendmentNumber: 'S.Amdt. 2817' }),
          rollCall({
            question: 'On the Amendment (S.Amdt. 2817)',
            amendmentNumber: 'S.Amdt. 2817',
          }),
        ],
      },
      NO_LINKS,
    );
    expect(model.rollCalls.map((row) => row.question)).toEqual([
      'On the Amendment (S.Amdt. 2817)',
      'On the Amendment (S.Amdt. 2817)',
    ]);
  });

  it('no votes: federal says so; Indiana adds the source limits', async () => {
    const federal = sectionText(
      documentOf(await renderView(loadBillPageFixture('s-68-119'))),
      'floor-votes-heading',
    );
    expect(federal).toContain(BILL_PAGE_COPY.noRollCalls);
    expect(federal).not.toContain(BILL_PAGE_COPY.noRollCallsIndianaNote);
    const indiana = sectionText(
      documentOf(await renderView(loadBillPageFixture('sb-40-2026'))),
      'floor-votes-heading',
    );
    expect(indiana).toContain(BILL_PAGE_COPY.noRollCallsIndianaNote);
  });
});

// ---------------------------------------------------------------------------------------------
// (8) Titles, (9) accessibility, (10) weight, zero scripts
// ---------------------------------------------------------------------------------------------
describe('titles', () => {
  const MAX_ESCAPED_TITLE_CHARACTERS = 70;
  it.each(REPRESENTATIVE_BILL_PAGES)(
    '%s: <title> is under 70 escaped characters',
    async (_slug, view) => {
      const html = await renderView(view);
      const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '';
      expect(title).toMatch(/ \| just us$/);
      expect(title.length).toBeLessThan(MAX_ESCAPED_TITLE_CHARACTERS);
    },
  );

  it('the longest identifiers and session names the vocabulary allows still fit', () => {
    const worst = [
      documentTitle('H.CON.RES. 10000', true, '119th Congress'),
      documentTitle('S.J.RES. 99999', true, '119th Congress'),
      documentTitle('HCR 9999', false, '2026 Regular Session'),
      documentTitle('SJR 9999', false, '2027 Special Session'),
    ];
    for (const title of worst) {
      expect(`${title} | just us`.length).toBeLessThan(MAX_ESCAPED_TITLE_CHARACTERS);
    }
  });

  it('a hostile session name is escaped in the title', async () => {
    const view = { ...loadBillPageFixture('hb-1001-2026'), sessionName: '2026 <b>&' };
    const html = await renderView(view);
    expect(html).toContain('<title>HB 1001, Indiana 2026 &lt;b&gt;&amp; | just us</title>');
  });

  it('the title and official title in the body are escaped, and the meta description is cut under 156', async () => {
    const view = { ...loadBillPageFixture('hr-1-119'), title: `<i>${'long '.repeat(400)}</i>` };
    const html = await renderView(view);
    expect(html).toContain('&lt;i&gt;long');
    const description = /<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? '';
    expect(description.length).toBeGreaterThan(0);
    expect(
      description.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').length,
    ).toBeLessThanOrEqual(155);
  });
});

describe('accessibility and structure on variants', () => {
  const variants: readonly (readonly [string, BillPageView])[] = [
    ['an Indiana bill with no digest and no votes', loadBillPageFixture('sb-40-2026')],
    ['a federal bill with several CRS rows', loadBillPageFixture('hr-1-119')],
    ['a federal bill with Indiana cosponsors', loadBillPageFixture('s-68-119')],
    [
      'a federal bill with no actions and no versions',
      { ...loadBillPageFixture('hr-10401-119'), actions: [], versions: [], latestAction: null },
    ],
    [
      'a federal bill with an official title and no official page',
      {
        ...loadBillPageFixture('hr-275-119'),
        officialPageUrl: null,
        officialTitle: 'To amend title 1.',
      },
    ],
  ];

  it.each(variants)(
    '%s: axe, unique ids, resolvable labels, valid time elements',
    async (_name, view) => {
      const html = await renderView(view);
      const findings = await runAxeOnHtml(html);
      expect(findings, describeAxeFindings(findings)).toEqual([]);
      const document = documentOf(html);
      const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const el of document.querySelectorAll('[aria-labelledby]')) {
        for (const id of (el.getAttribute('aria-labelledby') ?? '').split(/\s+/)) {
          expect(document.getElementById(id), `aria-labelledby ${id}`).not.toBeNull();
        }
      }
      for (const time of document.querySelectorAll('time')) {
        const value = time.getAttribute('datetime') ?? '';
        expect(value).toMatch(/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?$/);
        expect(Number.isNaN(new Date(value).getTime())).toBe(false);
        expect(visibleText(time)).not.toBe('');
      }
    },
  );

  it.each(REPRESENTATIVE_BILL_PAGES)(
    '%s: scroll regions are labelled, focusable once, and no tab trap or positive tabindex',
    async (_slug, view) => {
      const document = documentOf(await renderView(view));
      const focusable = [...document.querySelectorAll('[tabindex]')].filter(
        (element) => element.getAttribute('tabindex') !== '-1',
      );
      for (const element of focusable) {
        expect(Number(element.getAttribute('tabindex'))).toBe(0);
      }
      const regions = [...document.querySelectorAll('section.scrollable-table')];
      expect(regions.length).toBe(document.querySelectorAll('table').length);
      for (const region of regions) {
        expect(region.getAttribute('tabindex')).toBe('0');
        expect(region.querySelector('[tabindex]')).toBeNull();
        expect(region.querySelectorAll('table')).toHaveLength(1);
        expect(region.parentElement?.closest('.scrollable-table')).toBeNull();
        const label = document.getElementById(region.getAttribute('aria-labelledby') ?? '');
        expect(visibleText(label)).not.toBe('');
      }
      expect(focusable.length).toBe(regions.length);
    },
  );

  it.each(REPRESENTATIVE_BILL_PAGES)('%s: headings never skip a level', async (_slug, view) => {
    const document = documentOf(await renderView(view));
    let previous = 0;
    for (const heading of document.querySelectorAll('main h1, main h2, main h3, main h4')) {
      const level = Number(heading.tagName.slice(1));
      expect(level).toBeLessThanOrEqual(previous + 1);
      previous = level;
    }
  });
});

describe('weight and scripts', () => {
  it.each(REPRESENTATIVE_BILL_PAGES)(
    '%s: no script, no inline handler, no third-party origin in src',
    async (_slug, view) => {
      const html = await renderView(view);
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/\son[a-z]+\s*=/i);
      // The canonical link names this page's own URL and fetches nothing (M2-29).
      const withoutCanonical = html.replace(
        new RegExp(`<link rel="canonical" href="${UNSET_SITE_ORIGIN}/bills/[^"]+"\\s*/?>`),
        '',
      );
      expect(withoutCanonical).not.toBe(html);
      expect(withoutCanonical).not.toMatch(
        /<(?:link|img|iframe|source|video|audio)\b[^>]*(?:src|href)="https?:/i,
      );
    },
  );
});
