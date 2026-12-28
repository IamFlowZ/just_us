/**
 * A synthetic dist/client at full-site scale, for measuring and testing the web-check scripts
 * without a database build. Pages use the M2-04 base layout (skip link, header, one main and h1,
 * footer) and the shapes M2-05's spike produced: a few legislator pages with long vote tables,
 * thousands of bill pages (some with long official summaries) and roll-call vote pages, all
 * linking to one another; a lookup page carries an Astro island. Assets mirror the real build: one
 * stylesheet with latin and latin-ext @font-face rules and the reduced-motion block, two woff2
 * files, a client chunk, and island modules with a static import.
 *
 * Everything is deterministic (a seeded generator), so sizes and timings are comparable run to run.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { HOME_PAGE_DESCRIPTION } from '../server/home-page-copy.js';
import type { PageTypeDefinition } from '../server/page-types.js';

/** Page types for the synthetic site, with the Milestone 2 budgets. */
export const SYNTHETIC_PAGE_TYPES = {
  home: {
    builtPathPattern: /^index\.html$/,
    javaScriptAllowed: false,
    documentBudgetKibibytes: 60,
    fontBudgetKibibytes: 40,
  },
  notFound: {
    builtPathPattern: /^404\.html$/,
    javaScriptAllowed: false,
    documentBudgetKibibytes: 60,
    fontBudgetKibibytes: 40,
  },
  legislator: {
    builtPathPattern: /^legislators\/[^/]+\/index\.html$/,
    javaScriptAllowed: false,
    documentBudgetKibibytes: 60,
    fontBudgetKibibytes: 40,
  },
  bill: {
    builtPathPattern: /^bills\/[^/]+\/index\.html$/,
    javaScriptAllowed: false,
    documentBudgetKibibytes: 60,
    fontBudgetKibibytes: 40,
  },
  vote: {
    builtPathPattern: /^votes\/[^/]+\/index\.html$/,
    javaScriptAllowed: false,
    documentBudgetKibibytes: 60,
    fontBudgetKibibytes: 40,
  },
  lookup: {
    builtPathPattern: /^lookup\/index\.html$/,
    javaScriptAllowed: true,
    documentBudgetKibibytes: 90,
    fontBudgetKibibytes: 40,
  },
  methodology: {
    builtPathPattern: /^methodology\/index\.html$/,
    javaScriptAllowed: false,
    documentBudgetKibibytes: 60,
    fontBudgetKibibytes: 40,
  },
} as const satisfies Readonly<Record<string, PageTypeDefinition>>;

/** The defects `plantDefects` adds, one page each, so a test can assert exactly these failures. */
export const PLANTED_DEFECT_PAGES = {
  scriptOnStaticPage: 'bills/planted-script/index.html',
  deadInternalLink: 'votes/planted-dead-link/index.html',
  overBudgetPage: 'bills/planted-over-budget/index.html',
} as const;

/** The dead link's target: no page is generated there. */
export const PLANTED_DEAD_LINK_TARGET = '/bills/never-built/';

export interface SyntheticDistOptions {
  /** Total HTML pages, including home, 404, lookup and methodology. M2-05's dev build had 6,372. */
  readonly pageCount: number;
  /** Adds the three PLANTED_DEFECT_PAGES (counted inside pageCount). */
  readonly plantDefects?: boolean;
}

export interface SyntheticDistSummary {
  readonly pageCount: number;
  readonly totalHtmlBytes: number;
}

/** Shares of the page set, from M2-05's dev build: 162 legislators, 3,928 bills, 2,280 votes. */
const LEGISLATOR_SHARE = 162 / 6370;
const VOTE_SHARE = 2280 / 6370;
/** Every BILL_LONG_SUMMARY_EVERY-th bill carries a long summary (H.R. 1 was 52.8 of 60 KiB). */
const BILL_LONG_SUMMARY_EVERY = 97;
const FIXED_PAGES = [
  'index.html',
  '404.html',
  'lookup/index.html',
  'methodology/index.html',
] as const;
const STYLESHEET = '_astro/build-database.Synth01.css';
const LATIN_FONT = '_astro/atkinson-hyperlegible-next-latin-wght-normal.Synth01.woff2';
const LATIN_EXT_FONT = '_astro/atkinson-hyperlegible-next-latin-ext-wght-normal.Synth01.woff2';
const CLIENT_CHUNK = '_astro/client.Synth01.js';
const ISLAND_COMPONENT = '_astro/lookup-form.Synth01.js';
const ISLAND_RUNTIME = '_astro/runtime-dom.Synth01.js';
/** Byte sizes of the real M2-04 build's assets. */
const ASSET_SIZES = {
  latinFont: 33_996,
  latinExtFont: 19_092,
  clientChunk: 74_394,
  utilityCss: 18_000,
} as const;
const WORDS = [
  'the',
  'bill',
  'amends',
  'requires',
  'state',
  'county',
  'department',
  'provides',
  'that',
  'a',
  'person',
  'may',
  'not',
  'school',
  'corporation',
  'public',
  'health',
  'funding',
  'for',
  'and',
  'establishes',
  'program',
  'repeals',
  'section',
  'tax',
  'credit',
  'Indiana',
  'code',
  'board',
  'commission',
  'report',
  'annual',
  'local',
  'unit',
  'election',
  'voter',
  'office',
  'agency',
  'certain',
  'under',
  'law',
  'fiscal',
  'year',
  'fund',
  'transfers',
  'appropriation',
  'of',
  'to',
] as const;
const PARTIES = ['Democratic', 'Republican', 'Independent'] as const;
const POSITIONS = ['Yes', 'No', 'Not voting', 'Excused'] as const;

/**
 * mulberry32: a seeded 32-bit generator in integer arithmetic (a float LCG loses precision past
 * 2^53 and falls into a short cycle, which gzip then compresses away).
 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<Item>(random: () => number, items: readonly Item[]): Item {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) {
    throw new Error('pick from an empty list');
  }
  return item;
}

function sentence(random: () => number, wordCount: number): string {
  const words = Array.from({ length: wordCount }, () => pick(random, WORDS));
  const text = words.join(' ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

function paragraph(random: () => number, sentences: number): string {
  return Array.from({ length: sentences }, () =>
    sentence(random, 8 + Math.floor(random() * 14)),
  ).join(' ');
}

/** Printable noise, so gzip cannot shrink it much (for script chunks and the over-budget page). */
function noise(random: () => number, length: number): string {
  return Array.from({ length }, () => String.fromCharCode(48 + Math.floor(random() * 74))).join('');
}

function noiseBytes(random: () => number, length: number): Uint8Array {
  return Uint8Array.from({ length }, () => Math.floor(random() * 256));
}

interface PageSlugs {
  readonly legislators: readonly string[];
  readonly bills: readonly string[];
  readonly votes: readonly string[];
}

function planSlugs(pageCount: number, plantDefects: boolean): PageSlugs {
  const plantedCount = plantDefects ? Object.keys(PLANTED_DEFECT_PAGES).length : 0;
  const generated = Math.max(0, pageCount - FIXED_PAGES.length - plantedCount);
  const legislatorCount = Math.max(1, Math.round(generated * LEGISLATOR_SHARE));
  const voteCount = Math.max(1, Math.round(generated * VOTE_SHARE));
  const billCount = Math.max(1, generated - legislatorCount - voteCount);
  return {
    legislators: Array.from({ length: legislatorCount }, (_, index) => `in-member-${index + 1}`),
    bills: Array.from({ length: billCount }, (_, index) => `in-2027-hb-${1000 + index}`),
    votes: Array.from({ length: voteCount }, (_, index) => `in-2027-house-rc-${index + 1}`),
  };
}

const escapeHtml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** The M2-04 base layout, as Astro renders it (see dist/client/index.html of a real build). */
function layout(options: {
  readonly title: string;
  readonly heading?: string;
  readonly body: string;
  readonly head?: string;
}): string {
  return [
    '<!DOCTYPE html><html lang="en"> <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(options.title)} | just us</title>`,
    `<meta name="description" content="${HOME_PAGE_DESCRIPTION}">`,
    `<link rel="stylesheet" href="/${STYLESHEET}">${options.head ?? ''}</head>`,
    ' <body class="flex min-h-screen flex-col"> <a class="skip-link bg-background px-4 py-2 text-link focus:absolute focus:left-2 focus:top-2 focus:z-50" href="#main-content">Skip to main content</a>',
    ' <header class="border-b border-border"> <div class="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-4 px-4 py-4"> <a href="/" class="text-xl font-bold text-foreground">just us</a> <nav aria-label="Primary"> <ul class="flex flex-wrap gap-4"> <li><a href="/">Home</a></li> <li><a href="/lookup/">Find your legislators</a></li> </ul> </nav> </div> </header>',
    ' <main id="main-content" class="mx-auto w-full max-w-3xl flex-1 px-4 py-8" tabindex="-1">',
    ` <h1 class="mb-6 text-3xl font-bold leading-tight">${escapeHtml(options.heading ?? options.title)}</h1> `,
    options.body,
    ' </main> <footer class="border-t border-border"> <div class="mx-auto w-full max-w-3xl px-4 py-6 text-muted-foreground"> <p>',
    'Data last updated  <time datetime="2026-12-11T22:29:31.598Z">December 11, 2026</time>.',
    '</p> <p>We describe what legislators did using official records. <a href="/methodology">Read how this site works</a>.</p> </div> </footer> </body> </html>',
  ].join('');
}

function table(caption: string, headers: readonly string[], rows: readonly string[]): string {
  const head = headers.map((header) => `<th scope="col">${header}</th>`).join('');
  return `<table class="w-full text-left"><caption class="sr-only">${caption}</caption><thead><tr>${head}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function legislatorPage(random: () => number, slugs: PageSlugs, index: number): string {
  const name = `Member ${index + 1}`;
  const rows = Array.from({ length: 150 }, (_, row) => {
    const vote = pick(random, slugs.votes);
    const bill = pick(random, slugs.bills);
    return `<tr><th scope="row"><a href="/votes/${vote}/">Roll call ${row + 1}</a></th><td><a href="/bills/${bill}/">${bill.toUpperCase()}</a></td><td>${pick(random, POSITIONS)}</td><td><time datetime="2027-02-${String(1 + (row % 27)).padStart(2, '0')}">February ${1 + (row % 27)}, 2027</time></td></tr>`;
  });
  const authored = Array.from(
    { length: 25 },
    () =>
      `<li><a href="/bills/${pick(random, slugs.bills)}/">${escapeHtml(sentence(random, 9))}</a></li>`,
  );
  return layout({
    title: `State Representative ${name}`,
    body: [
      `<nav aria-label="On this page"><ul><li><a href="#bills">Bills</a></li><li><a href="#votes">Votes</a></li></ul></nav>`,
      `<p>${name} (${pick(random, PARTIES)}) represents House District ${index + 1}.</p>`,
      `<h2 id="bills">Bills they wrote or supported</h2><ul>${authored.join('')}</ul>`,
      `<h2 id="votes">How they voted</h2>`,
      table('Floor votes', ['Vote', 'Bill', 'Position', 'Date'], rows),
    ].join(''),
  });
}

function billPage(random: () => number, slugs: PageSlugs, index: number, slug: string): string {
  const long = index % BILL_LONG_SUMMARY_EVERY === 0;
  const summary = Array.from(
    { length: long ? 60 : 4 + Math.floor(random() * 6) },
    () => `<p>${paragraph(random, 4)}</p>`,
  );
  const sponsors = Array.from(
    { length: 1 + Math.floor(random() * 6) },
    () => `<li><a href="/legislators/${pick(random, slugs.legislators)}/">Member</a></li>`,
  );
  const actions = Array.from(
    { length: 5 + Math.floor(random() * 20) },
    (_, row) =>
      `<tr><th scope="row"><time datetime="2027-01-${String(1 + (row % 28)).padStart(2, '0')}">January ${1 + (row % 28)}, 2027</time></th><td>${escapeHtml(sentence(random, 7))}</td></tr>`,
  );
  const votes = Array.from(
    { length: Math.floor(random() * 4) },
    () => `<li><a href="/votes/${pick(random, slugs.votes)}/">Roll call</a></li>`,
  );
  return layout({
    title: slug.toUpperCase(),
    heading: `${slug.toUpperCase()}: ${sentence(random, 8)}`,
    body: [
      '<nav aria-label="On this page"><ul><li><a href="#summary">Summary</a></li><li><a href="#actions">Actions</a></li></ul></nav>',
      `<h2 id="summary">What the official digest says</h2>${summary.join('')}`,
      `<h2>Sponsors</h2><ul>${sponsors.join('')}</ul>`,
      `<h2 id="actions">What happened</h2>`,
      table('Actions', ['Date', 'Action'], actions),
      votes.length > 0 ? `<h2>Floor votes</h2><ul>${votes.join('')}</ul>` : '',
    ].join(''),
  });
}

function votePage(random: () => number, slugs: PageSlugs, index: number): string {
  const rows = Array.from(
    { length: 100 },
    () =>
      `<tr><th scope="row"><a href="/legislators/${pick(random, slugs.legislators)}/">Member</a></th><td>${pick(random, PARTIES)}</td><td>${pick(random, POSITIONS)}</td></tr>`,
  );
  return layout({
    title: `House roll call ${index + 1}`,
    body: [
      `<p>On <a href="/bills/${pick(random, slugs.bills)}/">the bill</a>: ${escapeHtml(sentence(random, 14))}</p>`,
      '<p><a href="#positions">Skip to how each member voted</a></p>',
      `<h2 id="positions">How each member voted</h2>`,
      table('Positions', ['Member', 'Party', 'Position'], rows),
    ].join(''),
  });
}

function lookupPage(): string {
  const island = `<astro-island uid="Z1" component-url="/${ISLAND_COMPONENT}" component-export="default" renderer-url="/${CLIENT_CHUNK}" props="{}" ssr client="visible" before-hydration-url="" opts="{&quot;name&quot;:&quot;LookupForm&quot;,&quot;value&quot;:true}"><form method="post" action="/lookup/results"><label for="address">Street address</label><input id="address" name="address" type="text" autocomplete="address-line1"><button type="submit">Find my legislators</button></form></astro-island>`;
  return layout({
    title: 'Find your legislators',
    head: '<script>(()=>{var e=async t=>{await(await t())()};(self.Astro||(self.Astro={})).visible=e;})();</script>',
    body: island,
  });
}

function stylesheet(random: () => number): string {
  const fontFace = (file: string, range: string): string =>
    `@font-face{font-family:Atkinson Hyperlegible Next Variable;font-style:normal;font-display:swap;font-weight:200 800;src:url(/${file})format("woff2-variations");unicode-range:${range}}`;
  const utilities: string[] = [];
  let length = 0;
  while (length < ASSET_SIZES.utilityCss) {
    const rule = `.u-${noise(random, 6)}{margin:${Math.floor(random() * 64)}px;color:oklch(${random().toFixed(3)} 0.1 ${Math.floor(random() * 360)})}`;
    utilities.push(rule);
    length += rule.length;
  }
  return [
    fontFace(LATIN_EXT_FONT, 'U+100-2BA,U+2BD-2C5,U+1E00-1E9F'),
    fontFace(LATIN_FONT, 'U+??,U+131,U+152-153,U+2000-206F'),
    ...utilities,
    '@media (prefers-reduced-motion:reduce){*,:before,:after{animation-duration:.01ms!important;transition-duration:.01ms!important}}',
  ].join('\n');
}

async function writeSiteFile(
  directory: string,
  relativePath: string,
  contents: string | Uint8Array,
): Promise<number> {
  const absolutePath = join(directory, relativePath);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, contents);
  return typeof contents === 'string' ? Buffer.byteLength(contents) : contents.byteLength;
}

/** Writes the synthetic site into `directory` (which should be empty). */
export async function writeSyntheticDist(
  directory: string,
  options: SyntheticDistOptions,
): Promise<SyntheticDistSummary> {
  const random = createRandom(20_261_219);
  const plantDefects = options.plantDefects ?? false;
  const slugs = planSlugs(options.pageCount, plantDefects);

  await writeSiteFile(directory, STYLESHEET, stylesheet(random));
  await writeSiteFile(directory, LATIN_FONT, noiseBytes(random, ASSET_SIZES.latinFont));
  await writeSiteFile(directory, LATIN_EXT_FONT, noiseBytes(random, ASSET_SIZES.latinExtFont));
  await writeSiteFile(directory, CLIENT_CHUNK, `//${noise(random, ASSET_SIZES.clientChunk)}`);
  await writeSiteFile(
    directory,
    ISLAND_COMPONENT,
    `import{h as e}from"./${ISLAND_RUNTIME.slice('_astro/'.length)}";//${noise(random, 2_000)}`,
  );
  await writeSiteFile(directory, ISLAND_RUNTIME, `export const h=1;//${noise(random, 8_000)}`);

  const regularPages: readonly (readonly [string, () => string])[] = [
    [
      'index.html',
      () =>
        layout({
          title: 'What your Indiana legislators did',
          body: `<p>${paragraph(random, 3)}</p><p><a href="/lookup/">Find your legislators</a></p>`,
        }),
    ],
    [
      '404.html',
      () =>
        layout({
          title: 'Page not found',
          heading: 'We could not find that page',
          body: '<p>The address may be mistyped, or the page may have moved.</p><p><a href="/">Go to the home page</a></p>',
        }),
    ],
    ['lookup/index.html', lookupPage],
    [
      'methodology/index.html',
      () =>
        layout({
          title: 'How this site works',
          body: `<p>${paragraph(random, 2)}</p><section aria-labelledby="sources"><h2 id="sources">Sources</h2><p>${paragraph(random, 4)}</p></section>`,
        }),
    ],
    ...slugs.legislators.map(
      (slug, index) =>
        [`legislators/${slug}/index.html`, () => legislatorPage(random, slugs, index)] as const,
    ),
    ...slugs.bills.map(
      (slug, index) =>
        [`bills/${slug}/index.html`, () => billPage(random, slugs, index, slug)] as const,
    ),
    ...slugs.votes.map(
      (slug, index) => [`votes/${slug}/index.html`, () => votePage(random, slugs, index)] as const,
    ),
  ];
  const plantedPages: readonly (readonly [string, () => string])[] = plantDefects
    ? [
        [
          PLANTED_DEFECT_PAGES.scriptOnStaticPage,
          () =>
            layout({
              title: 'Planted script',
              head: `<script type="module" src="/${ISLAND_COMPONENT}"></script>`,
              body: '<p>A static page type with a script.</p>',
            }),
        ],
        [
          PLANTED_DEFECT_PAGES.deadInternalLink,
          () =>
            layout({
              title: 'Planted dead link',
              body: `<p><a href="${PLANTED_DEAD_LINK_TARGET}">A bill that was never built</a></p>`,
            }),
        ],
        [
          PLANTED_DEFECT_PAGES.overBudgetPage,
          () =>
            layout({
              title: 'Planted over budget',
              body: `<p>${escapeHtml(noise(random, 120_000))}</p>`,
            }),
        ],
      ]
    : [];
  const pages = [...regularPages, ...plantedPages];

  let totalHtmlBytes = 0;
  // Sequential on purpose: thousands of concurrent writes would hold every page in memory at once.
  for (const [relativePath, render] of pages) {
    totalHtmlBytes += await writeSiteFile(directory, relativePath, render());
  }
  return { pageCount: pages.length, totalHtmlBytes };
}
