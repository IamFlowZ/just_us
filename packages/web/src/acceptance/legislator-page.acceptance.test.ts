/**
 * Independent acceptance and adversarial tests for the M2-06 legislator page, derived from the card's
 * criteria and the design's public interfaces (model, copy, templates), not from the implementer's
 * tests. Covers title fitting, status copy and spacing, reflow hygiene, accessibility structure,
 * link gating, list limits and neutral wording.
 */
import { readFileSync } from 'node:fs';
import { HtmlValidate } from 'html-validate';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import LegislatorProfile from '@/components/legislator/legislator-profile.astro';
import BaseLayout from '@/layouts/base-layout.astro';
import { formatDocumentTitle, MAX_DOCUMENT_TITLE_CHARACTERS } from '@/server/document-title';
import { SEAT_DATE_NOTE } from '@/server/legislator-copy';
import {
  DEFAULT_LINK_TARGETS,
  type LegislatorPageModel,
  type LinkTargets,
  toLegislatorPageModel,
} from '@/server/legislator-page-model';
import type {
  LegislatorPageView,
  RecentVoteView,
  SponsoredBillView,
} from '@/server/read-models/legislator-page-view';
import { billPath, isPageTypeBuilt, legislatorPath, votePath } from '@/server/site-routes';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import {
  LEGISLATOR_FIXTURE_SLUGS,
  type LegislatorFixtureSlug,
  loadLegislatorFixture,
} from '@/testing/legislator-page-fixtures';
import { renderAstroComponent } from '@/testing/render-astro';
import { LOADED } from '@/testing/representative-data';

/** True when the text has no lone surrogate (so it encodes to valid UTF-8). */
const isWellFormedText = (text: string): boolean =>
  !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

const AS_OF = '2026-12-19';
const FAKE_BUILT: LinkTargets = { billHref: billPath, voteHref: votePath };
const GATED: LinkTargets = { billHref: () => null, voteHref: () => null };
const TITLE_SUFFIX_LENGTH = formatDocumentTitle('').length;

function view(slug: LegislatorFixtureSlug): LegislatorPageView {
  return loadLegislatorFixture(slug);
}
function modelOf(
  slug: LegislatorFixtureSlug,
  links: LinkTargets = DEFAULT_LINK_TARGETS,
  asOf: string = AS_OF,
): LegislatorPageModel {
  return toLegislatorPageModel(view(slug), asOf, links);
}
function withName(slug: LegislatorFixtureSlug, displayName: string): LegislatorPageView {
  return { ...view(slug), displayName };
}

async function renderPage(model: LegislatorPageModel): Promise<Document> {
  const body = await renderAstroComponent(LegislatorProfile, { model });
  const html = await renderAstroComponent(
    BaseLayout,
    {
      pageTitle: model.pageTitle,
      description: model.description,
      heading: model.displayName,
      freshness: LOADED,
      share: { pageType: 'legislator', canonicalPath: legislatorPath(model.slug) },
    },
    body,
  );
  return new JSDOM(html).window.document;
}
const normalised = (text: string | null | undefined): string =>
  (text ?? '').replace(/\s+/g, ' ').trim();

/** A name of exactly `length` UTF-16 units made of 'Abcde'-style words (so there are spaces to cut at). */
function nameOfLength(length: number): string {
  const words: string[] = [];
  let remaining = length;
  while (remaining > 0) {
    const wordLength = Math.min(5, remaining);
    words.push('Abcdefghij'.slice(0, wordLength));
    remaining -= wordLength + 1;
  }
  const name = words.join(' ');
  return name.padEnd(length, 'x');
}

describe('(1) document title fitting', () => {
  const SEAT_CASES = [
    ['mark-genda', 'serving state house'],
    ['allissa-impink', 'serving state senate'],
    ['andre-carson', 'serving federal house (long seat phrase)'],
    ['todd-young', 'serving federal senate'],
    ['greg-walker', 'former'],
    ['andy-zay', 'no seat on record'],
  ] as const;

  it.each(SEAT_CASES)(
    '%s (%s): the document title is never over 70 for names of 1..140 characters',
    (slug) => {
      for (let length = 1; length <= 140; length += 1) {
        const model = toLegislatorPageModel(withName(slug, nameOfLength(length)), AS_OF);
        expect(
          formatDocumentTitle(model.pageTitle).length,
          `${slug} name ${length}`,
        ).toBeLessThanOrEqual(MAX_DOCUMENT_TITLE_CHARACTERS);
        expect(model.pageTitle.trim()).toBe(model.pageTitle);
        expect(model.pageTitle.length).toBeGreaterThan(0);
      }
    },
  );

  it('serving state senator: 69 and 70 keep the seat phrase, 71 drops it, never over 70', () => {
    // 'N, Indiana State Senator for Senate District 46 | just us'
    const fixed = ', Indiana State Senator for Senate District 46'.length + TITLE_SUFFIX_LENGTH;
    for (const [nameLength, expectsSeatPhrase] of [
      [MAX_DOCUMENT_TITLE_CHARACTERS - fixed - 1, true],
      [MAX_DOCUMENT_TITLE_CHARACTERS - fixed, true],
      [MAX_DOCUMENT_TITLE_CHARACTERS - fixed + 1, false],
    ] as const) {
      const name = nameOfLength(nameLength);
      const model = toLegislatorPageModel(withName('allissa-impink', name), AS_OF);
      expect(model.pageTitle.includes('Senate District 46'), `name ${nameLength}`).toBe(
        expectsSeatPhrase,
      );
      expect(model.pageTitle.startsWith(name), `name ${nameLength}`).toBe(true);
      expect(formatDocumentTitle(model.pageTitle).length).toBeLessThanOrEqual(70);
    }
  });

  it('a name that fits alone but with no office title keeps the whole name', () => {
    const name = nameOfLength(MAX_DOCUMENT_TITLE_CHARACTERS - TITLE_SUFFIX_LENGTH);
    const model = toLegislatorPageModel(withName('allissa-impink', name), AS_OF);
    expect(model.pageTitle).toBe(name);
    expect(formatDocumentTitle(model.pageTitle)).toHaveLength(70);
  });

  it('a name longer than 70 alone is cut at a word, with an ellipsis, inside the limit', () => {
    const name = `${'Alexandria '.repeat(9)}Ocasio`;
    expect(name.length).toBeGreaterThan(70);
    const model = toLegislatorPageModel(withName('allissa-impink', name), AS_OF);
    expect(model.pageTitle.endsWith('…')).toBe(true);
    const kept = model.pageTitle.slice(0, -1);
    expect(name.startsWith(kept)).toBe(true);
    expect(name[kept.length]).toBe(' ');
    expect(formatDocumentTitle(model.pageTitle).length).toBeLessThanOrEqual(70);
    // The visible heading still carries the full name.
    expect(model.displayName).toBe(name);
  });

  it('every cut title ends at a word boundary when the name has spaces', () => {
    for (let length = 61; length <= 140; length += 1) {
      const name = nameOfLength(length);
      const { pageTitle } = toLegislatorPageModel(withName('mark-genda', name), AS_OF);
      if (pageTitle.endsWith('…')) {
        const kept = pageTitle.slice(0, -1);
        expect(name.startsWith(kept), `length ${length}`).toBe(true);
        expect([' ', undefined], `length ${length}`).toContain(name[kept.length]);
        expect(kept.endsWith(' ')).toBe(false);
      }
    }
  });

  it.each([
    ['José Ramón de la Santísima Trinidad Fernández-Castañeda y Villalobos-Núñez Jr.'],
    ["Seán Ó Briain-D'Angelo de los Ángeles Macías-Hernández de O'Connell Montenegro"],
    ['İsmail Ağaoğlu-Çelebi Şükrü Yıldırım Öztürk Gürsoy Karaçorlu Büyükkuşçu Demirtaş'],
  ])('non-ASCII name %s fits and is well-formed', (name) => {
    expect(name.length).toBeGreaterThan(60);
    for (const slug of ['mark-genda', 'greg-walker', 'andy-zay', 'andre-carson'] as const) {
      const { pageTitle } = toLegislatorPageModel(withName(slug, name), AS_OF);
      expect(formatDocumentTitle(pageTitle).length).toBeLessThanOrEqual(70);
      expect(isWellFormedText(pageTitle)).toBe(true);
      if (pageTitle.endsWith('…')) {
        const kept = pageTitle.slice(0, -1);
        expect([' ', undefined]).toContain(name[kept.length]);
      }
    }
  });

  it('a name of astral characters (surrogate pairs) is never cut inside a pair', () => {
    for (let count = 25; count <= 45; count += 1) {
      const name = '𝔄'.repeat(count);
      const { pageTitle } = toLegislatorPageModel(withName('mark-genda', name), AS_OF);
      expect(isWellFormedText(pageTitle), `count ${count}`).toBe(true);
      expect(formatDocumentTitle(pageTitle).length).toBeLessThanOrEqual(70);
    }
  });

  it("html-validate's long-title counts the escaped title: names with apostrophes and ampersands still pass it", async () => {
    const validator = new HtmlValidate({
      root: true,
      extends: ['html-validate:recommended'],
      rules: { 'long-title': 'error' },
    });
    const failures: string[] = [];
    for (const decoration of ["'", '&', '"', '<']) {
      for (let length = 20; length <= 80; length += 1) {
        const name = `${decoration}${nameOfLength(length - 1)}`;
        for (const slug of ['mark-genda', 'greg-walker', 'andy-zay'] as const) {
          const model = toLegislatorPageModel(withName(slug, name), AS_OF);
          const html = await renderAstroComponent(
            BaseLayout,
            {
              pageTitle: model.pageTitle,
              description: model.description,
              heading: model.displayName,
              freshness: LOADED,
              share: { pageType: 'legislator', canonicalPath: legislatorPath(model.slug) },
            },
            '',
          );
          const report = await validator.validateString(html);
          const longTitle = report.results
            .flatMap((entry) => entry.messages)
            .some((message) => message.ruleId === 'long-title');
          if (longTitle)
            failures.push(
              `${slug} ${JSON.stringify(decoration)} name length ${length}: ${JSON.stringify(model.pageTitle)}`,
            );
        }
      }
    }
    expect(failures.slice(0, 5), `${failures.length} titles break long-title`).toEqual([]);
  });

  it('a one-word name over the limit is hard-cut and still inside the limit', () => {
    const { pageTitle } = toLegislatorPageModel(withName('mark-genda', 'W'.repeat(90)), AS_OF);
    expect(formatDocumentTitle(pageTitle).length).toBeLessThanOrEqual(70);
    expect(pageTitle.endsWith('…')).toBe(true);
  });
});

describe('(2) rendered copy and spacing', () => {
  it('serving: state senator sentence is exact with no stray spaces', async () => {
    const document = await renderPage(modelOf('allissa-impink'));
    expect(document.querySelector('main > p')?.textContent).toBe(
      'Allissa Impink is the Indiana State Senator for Senate District 46.',
    );
    expect(document.title).toBe(
      'Allissa Impink, Indiana State Senator for Senate District 46 | just us',
    );
  });

  it('serving: a U.S. Senator is "a" U.S. Senator for Indiana; a Representative is "the" one for the district', async () => {
    expect(modelOf('todd-young').statusSentence.text).toBe(
      'Todd Young is a U.S. Senator for Indiana.',
    );
    expect(modelOf('andre-carson').statusSentence.text).toBe(
      "André Carson is the U.S. Representative for Indiana's 7th congressional district.",
    );
  });

  it('former: names the end date inside <time> with no space before the full stop', async () => {
    const document = await renderPage(modelOf('greg-walker'));
    const paragraph = document.querySelector('main > p');
    expect(paragraph?.textContent).toBe(
      'Greg Walker was the Indiana State Senator for Senate District 41 until November 3, 2026.',
    );
    expect(paragraph?.querySelector('time')?.getAttribute('datetime')).toBe('2026-11-03');
    expect(paragraph?.innerHTML).toMatch(
      /until <time datetime="2026-11-03">November 3, 2026<\/time>\.$/,
    );
  });

  it('incoming (in memory): the same legislator before the start date', async () => {
    const model = modelOf('allissa-impink', DEFAULT_LINK_TARGETS, '2026-11-03');
    expect(model.seat.kind).toBe('incoming');
    const document = await renderPage(model);
    const paragraph = document.querySelector('main > p');
    expect(paragraph?.textContent).toBe(
      'Allissa Impink becomes the Indiana State Senator for Senate District 46 on November 4, 2026.',
    );
    expect(paragraph?.innerHTML).toMatch(
      / on <time datetime="2026-11-04">November 4, 2026<\/time>\.$/,
    );
    expect(model.pageTitle).toBe('Allissa Impink, incoming Indiana State Senator');
    const rows = [...document.querySelectorAll('dt')].map((term) => term.textContent);
    expect(rows).toContain('Takes this seat on:');
    expect(rows).not.toContain('In this seat since:');
    expect(document.body.textContent).not.toContain(SEAT_DATE_NOTE);
  });

  it('the start date is serving on its first day and the end date is still serving on its last day', () => {
    expect(modelOf('allissa-impink', DEFAULT_LINK_TARGETS, '2026-11-04').seat.kind).toBe('serving');
    expect(modelOf('greg-walker', DEFAULT_LINK_TARGETS, '2026-11-03').seat.kind).toBe('serving');
    expect(modelOf('greg-walker', DEFAULT_LINK_TARGETS, '2026-11-04').seat.kind).toBe('former');
  });

  it('no seat on record: no seat claim, party and website only', async () => {
    const model = modelOf('andy-zay');
    expect(model.seat.kind).toBe('no-seat-on-record');
    const document = await renderPage(model);
    expect(document.querySelector('main > p')?.textContent).toBe(
      'Andy Zay is not in office now. Our records do not show which seat they held.',
    );
    expect(model.pageTitle).toBe('Andy Zay, Indiana legislator');
    expect(document.querySelector('main > p time')).toBeNull();
    expect([...document.querySelectorAll('dt')].map((term) => term.textContent)).toEqual([
      'Party:',
      'Official website:',
    ]);
  });

  it('a legislator with no terms and no website renders without a website row and a "Not in our records" party', async () => {
    const bare: LegislatorPageView = {
      ...view('andy-zay'),
      party: null,
      websiteUrl: null,
      recentVotes: [],
      voteTotal: 0,
    };
    const document = await renderPage(toLegislatorPageModel(bare, AS_OF));
    expect(normalised(document.querySelector('dl')?.textContent)).toBe('Party: Not in our records');
    expect(document.body.textContent).toContain('We have no recorded votes for Andy Zay.');
  });

  it('serving legislators carry the earliest-date caveat; former and no-seat do not', async () => {
    const serving = await renderPage(modelOf('mark-genda'));
    expect(serving.body.textContent).toContain(
      'This is the earliest date our records show them holding this seat without a break. They may have served longer.',
    );
    for (const slug of ['greg-walker', 'andy-zay'] as const) {
      expect((await renderPage(modelOf(slug))).body.textContent).not.toContain('earliest date');
    }
  });

  it.each(LEGISLATOR_FIXTURE_SLUGS)(
    '%s: ":" labels, "." and "," hug the text before them; no double spaces',
    async (slug) => {
      const document = await renderPage(modelOf(slug, FAKE_BUILT));
      for (const term of document.querySelectorAll('dt')) {
        expect(term.textContent).toMatch(/^[^\s:][^:]*:$/);
      }
      for (const paragraph of document.querySelectorAll('main > p, main section > p')) {
        expect(paragraph.textContent, paragraph.outerHTML).not.toMatch(/\s[.,:;]/);
      }
      for (const item of document.querySelectorAll('main li')) {
        const identifier = item.querySelector('a, span')?.textContent ?? '';
        // "H.R. 1: Title" : the colon directly follows the identifier, one space after it.
        expect(normalised(item.textContent).startsWith(`${identifier}: `), item.outerHTML).toBe(
          true,
        );
        const dateLine = item.querySelector('span.block');
        expect(dateLine?.textContent, item.outerHTML).not.toMatch(/\s{2,}|\s\.|^\s|\s$/);
      }
      for (const time of document.querySelectorAll('main time')) {
        const before = time.previousSibling?.textContent ?? '';
        if (time.closest('dd, td') === null) {
          // In running text exactly one space (or none after '. ') precedes the date.
          expect(before, time.outerHTML).not.toMatch(/\s{2,}$/);
          expect(before, time.outerHTML).not.toMatch(/\n/);
        }
      }
    },
  );

  it('bill date lines read "Cosponsored March 3, 2025" / "Introduced January 8, 2026" with the date in <time>', async () => {
    const document = await renderPage(modelOf('mark-genda'));
    const dateLines = [...document.querySelectorAll('main li span.block')];
    expect(dateLines.length).toBeGreaterThan(0);
    for (const line of dateLines) {
      expect(normalised(line.textContent)).toMatch(
        /^.+ (Congress|Session)(\. (Authored|Coauthored|Sponsored|Cosponsored|Introduced) [A-Z][a-z]+ \d{1,2}, \d{4})?$/,
      );
    }
  });

  const JUDGEMENT_WORDS =
    /\b(controversial|landmark|historic|radical|extreme|extremist|partisan|bipartisan|disastrous|reckless|corrupt|heroic|bold|brave|shameful|outrageous|sweeping|win|wins|victory|defeat|good|bad|great|terrible|worst|best|unfortunately|fortunately|only|merely|even|just|still)\b/i;

  it.each(LEGISLATOR_FIXTURE_SLUGS)('%s: the copy we write contains no judgement words', (slug) => {
    for (const asOf of ['2026-10-01', AS_OF, '2030-01-01']) {
      const model = modelOf(slug, FAKE_BUILT, asOf);
      const written = [
        model.statusSentence.text,
        ...model.details.map((row) => `${row.term} ${row.definition}`),
        model.seatDateNote ?? '',
        model.billsIntro,
        ...model.sponsorshipSections.flatMap((section) => [
          section.heading,
          section.explanation,
          section.countSentence,
        ]),
        model.votesIntro,
        model.voteCaption,
        model.votesEmptySentence ?? '',
        model.sourcesSentence,
        model.authoritySentence,
        model.description,
        ...model.voteRows.map((row) => `${row.detailLine} ${row.positionLabel}`),
      ].join('\n');
      expect(written).not.toMatch(JUDGEMENT_WORDS);
    }
  });

  it('vote positions are words (Yes, No, Present, Did not vote, Excused, Other: …), never symbols or colours', async () => {
    const document = await renderPage(modelOf('todd-young'));
    const positions = new Set(
      [...document.querySelectorAll('tbody tr td:last-child')].map((cell) =>
        normalised(cell.textContent),
      ),
    );
    for (const position of positions) {
      expect(position).toMatch(/^(Yes|No|Present|Did not vote|Excused|Other(: .+)?)$/);
    }
    expect(
      document.querySelector(
        'tbody [style], tbody [class*="text-red"], tbody [class*="text-green"]',
      ),
    ).toBeNull();
  });

  it('an "other" vote option shows the recorded wording', () => {
    const base = view('todd-young');
    const [first, ...rest] = base.recentVotes;
    if (first === undefined) throw new Error('fixture has votes');
    const model = toLegislatorPageModel(
      { ...base, recentVotes: [{ ...first, option: 'other', rawOption: 'Johnson (LA)' }, ...rest] },
      AS_OF,
    );
    expect(model.voteRows[0]?.positionLabel).toBe('Other: Johnson (LA)');
    const empty = toLegislatorPageModel(
      { ...base, recentVotes: [{ ...first, option: 'other', rawOption: '  ' }, ...rest] },
      AS_OF,
    );
    expect(empty.voteRows[0]?.positionLabel).toBe('Other');
  });
});

describe('(3) reflow hygiene (jsdom cannot measure; the browser run covers layout)', () => {
  it.each(LEGISLATOR_FIXTURE_SLUGS)(
    '%s: no fixed widths, nowrap, fixed table layout or scroll containers in the page body',
    async (slug) => {
      const document = await renderPage(modelOf(slug, FAKE_BUILT));
      const main = document.querySelector('main');
      const html = main?.outerHTML ?? '';
      expect(html).not.toMatch(/style="[^"]*(width|white-space|overflow)/i);
      expect(html).not.toMatch(
        /class="[^"]*\b(whitespace-nowrap|table-fixed|overflow-x-(auto|scroll)|overflow-auto|min-w-\S+|w-\[[^\]]+\]|w-\d{2,}|truncate)\b/,
      );
      expect(main?.querySelectorAll('[width], [nowrap]')).toHaveLength(0);
    },
  );

  it('long unbroken text can wrap anywhere in every cell, list item and definition that carries free text', async () => {
    const base = view('todd-young');
    const withoutBill = base.recentVotes.find((vote) => vote.bill === null);
    if (withoutBill === undefined) throw new Error('fixture has a bill-less vote');
    const long = 'S'.repeat(400);
    const longBillTitle = 'T'.repeat(300);
    const unbrokenPosition = 'P'.repeat(30);
    const [firstBill, ...otherBills] = base.sponsorships[0]?.recent ?? [];
    if (firstBill === undefined) throw new Error('fixture has a bill');
    const crafted: LegislatorPageView = {
      ...base,
      websiteUrl: `https://example.org/${'p'.repeat(200)}`,
      sponsorships: [
        {
          ...(base.sponsorships[0] ?? { role: 'sponsor', total: 1 }),
          recent: [{ ...firstBill, billTitle: longBillTitle }, ...otherBills],
        },
        ...base.sponsorships.slice(1),
      ],
      recentVotes: [
        { ...withoutBill, description: long, option: 'other', rawOption: unbrokenPosition },
        ...base.recentVotes.slice(1),
      ],
    };
    const model = toLegislatorPageModel(crafted, AS_OF);
    // The long description is shortened, with room for the ellipsis, before it reaches the page.
    expect(model.voteRows[0]?.label.length).toBeLessThanOrEqual(240);
    const document = await renderPage(model);
    const wrapAnywhere = (element: Element | null): boolean =>
      element?.closest('[class*="wrap-anywhere"], [class*="break-words"], [class*="break-all"]') !==
      null;
    // The votes table's wrapping is in global.css (M2-33): table-reflow-recent-votes.browser.test.ts lays it out.
    const table = document.querySelector('table.recent-votes-table');
    expect(table?.querySelector('tbody th[scope="row"]')).not.toBeNull();
    expect(table?.querySelector('tbody td:last-child')?.textContent).toBe(
      `Other: ${unbrokenPosition}`,
    );
    const stylesheet = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
    for (const selector of ['tbody th', 'td:last-child']) {
      expect(stylesheet).toMatch(
        new RegExp(`\\.recent-votes-table ${selector} \\{[^}]*overflow-wrap: anywhere;`),
      );
    }
    for (const item of document.querySelectorAll('main li')) expect(wrapAnywhere(item)).toBe(true);
    for (const definition of document.querySelectorAll('dd'))
      expect(wrapAnywhere(definition)).toBe(true);
  });
});

describe('(4) accessibility structure', () => {
  const VIEW_STATES = [
    ['gated', GATED],
    ['linked', FAKE_BUILT],
  ] as const;

  describe.each(VIEW_STATES)('links %s', (_label, links) => {
    it.each(LEGISLATOR_FIXTURE_SLUGS)('%s: axe finds nothing in the full page', async (slug) => {
      const model = modelOf(slug, links);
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
      const findings = await runAxeOnHtml(html);
      expect(findings, describeAxeFindings(findings)).toEqual([]);
    });
  });

  it.each(['gated', 'incoming'] as const)(
    'axe finds nothing for the in-memory %s case',
    async (kind) => {
      const model =
        kind === 'incoming'
          ? modelOf('allissa-impink', FAKE_BUILT, '2026-10-01')
          : toLegislatorPageModel({ ...view('andy-zay'), websiteUrl: null, party: null }, AS_OF);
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
      expect(await runAxeOnHtml(html)).toEqual([]);
    },
  );

  it.each(LEGISLATOR_FIXTURE_SLUGS)(
    '%s: skip link first, one banner/main/contentinfo, h1 then h2 then h3 in order, no empty links',
    async (slug) => {
      const model = modelOf(slug, FAKE_BUILT);
      const document = await renderPage(model);
      const firstFocusable = document.querySelector(
        'a[href], button, input, select, textarea, [tabindex="0"]',
      );
      expect(firstFocusable?.getAttribute('href')).toBe('#main-content');
      expect(document.getElementById('main-content')?.tagName).toBe('MAIN');
      expect(document.querySelectorAll('header, [role="banner"]')).toHaveLength(1);
      expect(document.querySelectorAll('main, [role="main"]')).toHaveLength(1);
      expect(document.querySelectorAll('footer, [role="contentinfo"]')).toHaveLength(1);
      expect(document.documentElement.getAttribute('lang')).toBe('en');
      const levels = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((heading) =>
        Number(heading.tagName[1]),
      );
      expect(levels[0]).toBe(1);
      expect(levels.filter((level) => level === 1)).toHaveLength(1);
      levels.forEach((level, index) => {
        if (index > 0)
          expect(
            level - (levels[index - 1] ?? 0),
            `heading ${index} of ${slug}`,
          ).toBeLessThanOrEqual(1);
      });
      expect(normalised(document.querySelector('h1')?.textContent)).toBe(model.displayName);
      for (const heading of document.querySelectorAll('h1, h2, h3')) {
        expect(normalised(heading.textContent).length).toBeGreaterThan(0);
      }
      for (const link of document.querySelectorAll('a[href]')) {
        expect(normalised(link.textContent).length, link.outerHTML).toBeGreaterThan(0);
      }
      // No two bill links share text but go to different places.
      const targetsByText = new Map<string, Set<string>>();
      // Bill links in the lists (vote rows may share a label across roll calls on one bill; the row header's question tells them apart).
      for (const link of document.querySelectorAll('main li a[href]')) {
        const text = normalised(link.textContent);
        targetsByText.set(
          text,
          (targetsByText.get(text) ?? new Set()).add(link.getAttribute('href') ?? ''),
        );
      }
      for (const [text, targets] of targetsByText) expect(targets.size, text).toBe(1);
    },
  );

  it.each(LEGISLATOR_FIXTURE_SLUGS)(
    '%s: the votes table has a caption, column headers and row headers; no layout tables',
    async (slug) => {
      const document = await renderPage(modelOf(slug, FAKE_BUILT));
      const tables = [...document.querySelectorAll('table')];
      expect(tables.length).toBeLessThanOrEqual(1);
      for (const table of tables) {
        expect(table.querySelector('caption')?.textContent?.trim().length).toBeGreaterThan(0);
        expect(
          [...table.querySelectorAll('thead th')].map((header) => header.getAttribute('scope')),
        ).toEqual(['col', 'col', 'col']);
        const bodyRows = [...table.querySelectorAll('tbody tr')];
        expect(bodyRows.length).toBeGreaterThan(0);
        for (const row of bodyRows) {
          expect(row.querySelectorAll('th[scope="row"]')).toHaveLength(1);
          expect(row.children).toHaveLength(3);
        }
        expect(table.getAttribute('role')).toBeNull();
      }
    },
  );

  it.each(LEGISLATOR_FIXTURE_SLUGS)(
    '%s: every <time datetime> is a real calendar date that matches its visible words',
    async (slug) => {
      const document = await renderPage(modelOf(slug, FAKE_BUILT));
      const times = [...document.querySelectorAll('main time')];
      for (const time of times) {
        const iso = time.getAttribute('datetime') ?? '';
        expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        const parsed = new Date(`${iso}T00:00:00Z`);
        expect(parsed.toISOString().slice(0, 10), iso).toBe(iso);
        const label = normalised(time.textContent);
        const labelDate = new Date(`${label} 00:00:00 UTC`);
        expect(labelDate.toISOString().slice(0, 10), `${label} vs ${iso}`).toBe(iso);
      }
    },
  );

  it.each(LEGISLATOR_FIXTURE_SLUGS)(
    '%s: no images, scripts, iframes, forms, inline handlers or third-party resources',
    async (slug) => {
      const document = await renderPage(modelOf(slug, FAKE_BUILT));
      expect(
        document.querySelectorAll(
          'script, img, iframe, form, link[rel="stylesheet"][href^="http"], link[href^="//"]',
        ),
      ).toHaveLength(0);
      expect(document.documentElement.outerHTML).not.toMatch(/\son[a-z]+=/i);
    },
  );

  it('the official website link is the only off-site link and says what it is', async () => {
    const document = await renderPage(modelOf('andre-carson', FAKE_BUILT));
    const external = [...document.querySelectorAll('a[href^="http"]')];
    expect(external).toHaveLength(1);
    expect(external[0]?.textContent).toBe("André Carson's official website");
    expect(external[0]?.getAttribute('href')).toBe('https://carson.house.gov/');
    expect(normalised(external[0]?.parentElement?.textContent)).toBe(
      "André Carson's official website (carson.house.gov)",
    );
  });
});

describe('(5) link gating', () => {
  it.each(LEGISLATOR_FIXTURE_SLUGS)(
    '%s: with bill and vote pages not built (an explicit gate), bills and votes are plain text',
    async (slug) => {
      // An explicit gate: live PAGE_TYPES changes as page cards merge.
      const model = modelOf(slug, GATED);
      const document = await renderPage(model);
      expect(
        document.querySelectorAll(
          'main a[href^="/bills"], main a[href^="/votes"], main a[href*="bill"], main a[href*="vote"]',
        ),
      ).toHaveLength(0);
      for (const item of model.sponsorshipSections.flatMap((section) => section.items)) {
        expect(item.href).toBeNull();
      }
      for (const row of model.voteRows) expect(row.href).toBeNull();
      // Every name is still there as text.
      for (const item of document.querySelectorAll('main li')) {
        expect(item.querySelector('.font-semibold')?.textContent?.length).toBeGreaterThan(0);
      }
      for (const label of document.querySelectorAll('tbody th span.font-semibold')) {
        expect(label.textContent?.length).toBeGreaterThan(0);
      }
    },
  );

  it.each(LEGISLATOR_FIXTURE_SLUGS)(
    '%s: through the live gate (bill and vote pages built), bills and votes link to their exact paths',
    async (slug) => {
      expect(isPageTypeBuilt('bill') && isPageTypeBuilt('vote')).toBe(true);
      const model = modelOf(slug, DEFAULT_LINK_TARGETS);
      expect(model).toEqual(modelOf(slug, FAKE_BUILT));
      for (const item of model.sponsorshipSections.flatMap((section) => section.items)) {
        expect(item.href).toMatch(/^\/bills\/(?:us|in)\//);
      }
      for (const row of model.voteRows) expect(row.href).toMatch(/^\/votes\/(?:us|in)\//);
    },
  );

  it.each(LEGISLATOR_FIXTURE_SLUGS)(
    '%s: with the bill and vote pages reported built, each name links to the exact path',
    async (slug) => {
      const source = view(slug);
      const document = await renderPage(modelOf(slug, FAKE_BUILT));
      const expectedBillHrefs = source.sponsorships.flatMap((entry) =>
        entry.recent.map((bill) => billPath(bill.billRouteKey)),
      );
      const expectedVoteHrefs = source.recentVotes.map((vote) => votePath(vote.voteRouteKey));
      const billLinks = [...document.querySelectorAll('main li a')].map((link) =>
        link.getAttribute('href'),
      );
      const voteLinks = [...document.querySelectorAll('tbody th a')].map((link) =>
        link.getAttribute('href'),
      );
      // Roles render in the level's fixed order, so compare as sets with counts.
      expect(billLinks.toSorted()).toEqual(expectedBillHrefs.toSorted());
      expect(voteLinks).toEqual(expectedVoteHrefs);
      for (const href of [...billLinks, ...voteLinks]) {
        expect(href).toMatch(/^\/(bills|votes)\/[A-Za-z0-9._~%/-]+$/);
      }
    },
  );

  it('gates each page type independently', () => {
    const onlyBills: LinkTargets = { billHref: billPath, voteHref: () => null };
    const model = modelOf('mark-genda', onlyBills);
    expect(
      model.sponsorshipSections
        .flatMap((section) => section.items)
        .every((item) => item.href !== null),
    ).toBe(true);
    expect(model.voteRows.every((row) => row.href === null)).toBe(true);
  });

  it('a link target that throws propagates (no silent plain-text fallback)', () => {
    const exploding: LinkTargets = {
      billHref: () => {
        throw new Error('route key broke');
      },
      voteHref: () => null,
    };
    expect(() => modelOf('mark-genda', exploding)).toThrow('route key broke');
  });
});

describe('(8) list limits and totals', () => {
  it('lists exactly 10 per role with the true total; 20 roll calls', async () => {
    const model = modelOf('andre-carson');
    expect(
      model.sponsorshipSections.map((section) => [section.role, section.items.length]),
    ).toEqual([
      ['sponsor', 10],
      ['cosponsor', 10],
    ]);
    expect(model.sponsorshipSections.map((section) => section.countSentence)).toEqual([
      'Listed as a sponsor on 16 bills. The 10 most recent:',
      'Listed as a cosponsor on 915 bills. The 10 most recent:',
    ]);
    expect(model.voteRows).toHaveLength(20);
    expect(model.voteCaption).toBe(
      'How André Carson voted on the 20 most recent roll calls, newest first',
    );
    const document = await renderPage(model);
    expect(document.querySelectorAll('main section section ul')).toHaveLength(2);
    expect(document.querySelectorAll('main li')).toHaveLength(20);
    expect(document.querySelectorAll('tbody tr')).toHaveLength(20);
  });

  it('Greg Walker: 11 authored shows 10 and says 11; 25 coauthored shows 10 and says 25; small totals show all', () => {
    const model = modelOf('greg-walker');
    const bySlug = Object.fromEntries(
      model.sponsorshipSections.map((section) => [section.role, section]),
    );
    expect(bySlug['author']?.items).toHaveLength(10);
    expect(bySlug['author']?.countSentence).toBe(
      'Listed as an author on 11 bills. The 10 most recent:',
    );
    expect(bySlug['coauthor']?.items).toHaveLength(10);
    expect(bySlug['coauthor']?.countSentence).toBe(
      'Listed as a coauthor on 25 bills. The 10 most recent:',
    );
    expect(bySlug['sponsor']?.items).toHaveLength(6);
    expect(bySlug['sponsor']?.countSentence).toBe('Listed as a sponsor on 6 bills:');
    expect(bySlug['cosponsor']?.countSentence).toBe('Listed as a cosponsor on 4 bills:');
  });

  it('boundaries: total 0, 1, 10, 11 and 1,204', () => {
    const base = view('mark-genda');
    const template = base.sponsorships.find((entry) => entry.role === 'author')?.recent[0];
    if (template === undefined) throw new Error('fixture has an authored bill');
    const bills = (count: number): readonly SponsoredBillView[] =>
      Array.from({ length: Math.min(count, 10) }, (_, index) => ({
        ...template,
        billSlug: `${template.billSlug}-${index}`,
      }));
    const sentenceFor = (total: number): string | undefined =>
      toLegislatorPageModel(
        { ...base, sponsorships: [{ role: 'author', total, recent: bills(total) }] },
        AS_OF,
      ).sponsorshipSections.find((section) => section.role === 'author')?.countSentence;
    expect(sentenceFor(0)).toBe('None in our records.');
    expect(sentenceFor(1)).toBe('Listed as an author on 1 bill:');
    expect(sentenceFor(10)).toBe('Listed as an author on 10 bills:');
    expect(sentenceFor(11)).toBe('Listed as an author on 11 bills. The 10 most recent:');
    expect(sentenceFor(1204)).toBe('Listed as an author on 1,204 bills. The 10 most recent:');
  });

  it('roles with nothing are still shown, in the level order', async () => {
    const federal = modelOf('todd-young');
    expect(federal.sponsorshipSections.map((section) => section.role)).toEqual([
      'sponsor',
      'cosponsor',
    ]);
    const state = await renderPage(modelOf('allissa-impink'));
    expect([...state.querySelectorAll('main h3')].map((heading) => heading.textContent)).toEqual([
      'Authored',
      'Coauthored',
      'Sponsored',
      'Cosponsored',
    ]);
    expect(state.querySelectorAll('main ul')).toHaveLength(0);
    expect(state.body.textContent?.match(/None in our records\./g)).toHaveLength(4);
    expect(state.querySelector('table')).toBeNull();
    const partial = modelOf('mark-genda');
    expect(partial.sponsorshipSections).toHaveLength(4);
  });

  it('the vote caption counts what is shown: 6 rolls, 1 roll, 0 rolls', () => {
    expect(modelOf('andy-zay').voteCaption).toBe(
      'How Andy Zay voted on the 6 most recent roll calls, newest first',
    );
    const base = view('andy-zay');
    const [first] = base.recentVotes;
    if (first === undefined) throw new Error('fixture has votes');
    expect(toLegislatorPageModel({ ...base, recentVotes: [first] }, AS_OF).voteCaption).toBe(
      'How Andy Zay voted on the most recent roll call, newest first',
    );
    const none = toLegislatorPageModel({ ...base, recentVotes: [] }, AS_OF);
    expect(none.voteRows).toEqual([]);
    expect(none.votesEmptySentence).toBe('We have no recorded votes for Andy Zay.');
  });

  it('a reader that returns more than the limits is a programmer error, not a silently longer page', () => {
    const base = view('andre-carson');
    const extra: readonly RecentVoteView[] = [...base.recentVotes, ...base.recentVotes.slice(0, 1)];
    expect(() => toLegislatorPageModel({ ...base, recentVotes: extra }, AS_OF)).toThrow(
      /impossible/,
    );
    const firstEntry = base.sponsorships[0];
    if (firstEntry === undefined) throw new Error('fixture has sponsorships');
    const eleven = [...firstEntry.recent, ...firstEntry.recent.slice(0, 1)];
    expect(() =>
      toLegislatorPageModel({ ...base, sponsorships: [{ ...firstEntry, recent: eleven }] }, AS_OF),
    ).toThrow(/impossible/);
  });

  it('a role the level does not use is a stored-data error naming the code', () => {
    const base = view('todd-young');
    const entry = base.sponsorships[0];
    if (entry === undefined) throw new Error('fixture has sponsorships');
    let thrown: unknown;
    try {
      toLegislatorPageModel({ ...base, sponsorships: [{ ...entry, role: 'author' }] }, AS_OF);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'WEB_STORED_DATA_INVALID' });
  });

  it.each(['javascript:alert(1)', 'ftp://example.org/', 'not a url', '//example.org/x'])(
    'a website of %s is refused, never rendered as a link',
    (websiteUrl) => {
      expect(() => toLegislatorPageModel({ ...view('mark-genda'), websiteUrl }, AS_OF)).toThrow(
        /website/,
      );
    },
  );

  it('a date that is not a calendar date is refused', () => {
    for (const bad of ['2026-02-30', '2026-13-01', 'yesterday', '']) {
      expect(() => toLegislatorPageModel(view('mark-genda'), bad)).toThrow(RangeError);
    }
  });
});
