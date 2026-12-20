import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { PageTypeDefinition } from '../src/server/page-types.js';
import { type BuiltSite, builtSiteFromText } from './built-site.js';
import {
  checkPageWeights,
  createLinkedFileMeasure,
  gzipByteLength,
  latinFontFiles,
  unicodeRangeCovers,
} from './check-page-weight.js';

const pageType = (documentKib: number, fontKib: number): PageTypeDefinition => ({
  builtPathPattern: /^index\.html$/,
  javaScriptAllowed: false,
  documentBudgetKibibytes: documentKib,
  fontBudgetKibibytes: fontKib,
});

const FONT_CSS = [
  "@font-face{font-family:A;src:url(/_astro/latin-ext.woff2) format('woff2');unicode-range:U+0100-02BA}",
  "@font-face{font-family:A;src:url(./latin.woff2) format('woff2');unicode-range:U+0000-00FF,U+0131}",
].join('');

const HTML =
  '<!DOCTYPE html><html lang="en"><head><link rel="stylesheet" href="/_astro/site.css"></head><body><main><h1>x</h1></main></body></html>';

/** Deterministic pseudo-random printable text (an LCG), so gzip cannot shrink it much. */
function noise(length: number): string {
  let state = 20_261_208;
  return Array.from({ length }, () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return String.fromCharCode(48 + (state % 74));
  }).join('');
}

function site(extra: Readonly<Record<string, string>> = {}) {
  return builtSiteFromText({
    'index.html': HTML,
    '_astro/site.css': FONT_CSS,
    '_astro/latin.woff2': 'L'.repeat(3_000),
    '_astro/latin-ext.woff2': 'E'.repeat(9_000),
    ...extra,
  });
}

describe('unicodeRangeCovers', () => {
  it('reads ranges, single points and wildcards; absent means everything', () => {
    expect(unicodeRangeCovers('U+0000-00FF,U+0131', 0x41)).toBe(true);
    expect(unicodeRangeCovers('U+0100-02BA', 0x41)).toBe(false);
    expect(unicodeRangeCovers('U+00??', 0x41)).toBe(true);
    expect(unicodeRangeCovers('U+0041', 0x41)).toBe(true);
    expect(unicodeRangeCovers(undefined, 0x41)).toBe(true);
  });
});

describe('latinFontFiles', () => {
  it('keeps only the files serving latin, resolved against the stylesheet', () => {
    expect(latinFontFiles(FONT_CSS, '_astro/site.css')).toEqual(['_astro/latin.woff2']);
  });
});

describe('checkPageWeights', () => {
  it('passes within budget and counts only the latin font file', () => {
    const report = checkPageWeights(site(), { home: pageType(60, 40) });
    expect(report.failures).toEqual([]);
    expect(report.weights[0]?.fontBytes).toBe(3_000);
    expect(report.weights[0]?.documentBytes).toBeGreaterThan(0);
  });

  it('weighs HTML pages only: sitemap files and robots.txt are not pages (M2-15)', () => {
    const report = checkPageWeights(
      site({
        'sitemap.xml': `<?xml version="1.0"?><sitemapindex>${noise(200_000)}</sitemapindex>`,
        'sitemap-bills.xml': '<?xml version="1.0"?><urlset/>',
        'robots.txt': 'User-agent: *\n',
      }),
      { home: pageType(60, 40) },
    );
    expect(report.failures).toEqual([]);
    expect(report.weights.map((weight) => weight.relativePath)).toEqual(['index.html']);
  });

  it('fails a page whose HTML plus CSS exceeds the document budget', () => {
    const heavyCss = `${FONT_CSS}/*${noise(4_000)}*/`;
    const report = checkPageWeights(site({ '_astro/site.css': heavyCss }), {
      home: pageType(2, 40),
    });
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]?.detail).toMatch(/^document \d+ B gzip > 2048 B budget \(home\)$/);
  });

  it('counts module scripts and their static imports', () => {
    const withScript = HTML.replace(
      '</head>',
      '<script type="module" src="/_astro/island.js"></script></head>',
    );
    const report = checkPageWeights(
      site({
        'index.html': withScript,
        '_astro/island.js': `import "./chunk.js";//${noise(100)}`,
        '_astro/chunk.js': `//${noise(6_000)}`,
      }),
      { home: pageType(3, 40) },
    );
    expect(report.failures.map((failure) => failure.detail)).toEqual([
      expect.stringMatching(/^document \d+ B gzip > 3072 B budget/),
    ]);
  });

  it('counts an island’s component and renderer modules and their imports transitively', () => {
    const withIsland = HTML.replace(
      '<main>',
      '<main><astro-island component-url="/_astro/form.js" renderer-url="/_astro/client.js"></astro-island>',
    );
    const files = {
      'index.html': withIsland,
      '_astro/form.js': 'import{a as b}from"./runtime.js";',
      '_astro/client.js': 'import{c}from"./runtime.js";',
      '_astro/runtime.js': `export*from"./deep.js";//${noise(100)}`,
      '_astro/deep.js': `//${noise(6_000)}`,
    };
    const report = checkPageWeights(site(files), { home: pageType(3, 40) });
    expect(report.failures.map((failure) => failure.detail)).toEqual([
      expect.stringMatching(/^document \d+ B gzip > 3072 B budget/),
    ]);
    const withoutDeep = checkPageWeights(site({ ...files, '_astro/deep.js': '' }), {
      home: pageType(3, 40),
    });
    expect(withoutDeep.failures).toEqual([]);
  });

  it('fails fonts over budget', () => {
    const report = checkPageWeights(site({ '_astro/latin.woff2': 'L'.repeat(2_000) }), {
      home: pageType(60, 1),
    });
    expect(report.failures).toEqual([
      { relativePath: 'index.html', detail: 'fonts 2000 B > 1024 B budget (home)' },
    ]);
  });

  it('fails an unclassified page instead of skipping it', () => {
    const report = checkPageWeights(site({ 'other.html': HTML }), { home: pageType(60, 40) });
    expect(report.failures).toEqual([
      { relativePath: 'other.html', detail: 'unclassified page: no budget applies' },
    ]);
  });
});

describe('gzipByteLength', () => {
  it('is the length of gzip level 9 output, and 20 bytes for empty input', () => {
    const text = new TextEncoder().encode(`${noise(5_000)}${'a'.repeat(5_000)}`);
    expect(gzipByteLength(text)).toBe(gzipSync(text, { level: 9 }).length);
    expect(gzipByteLength(new Uint8Array())).toBe(20);
  });
});

describe('createLinkedFileMeasure', () => {
  /** A site whose reads are counted, to prove each linked file is read and compressed once. */
  function countingSite(files: Readonly<Record<string, string>>) {
    const inner = builtSiteFromText(files).files;
    const reads = new Map<string, number>();
    const site: BuiltSite = {
      files: {
        size: inner.size,
        has: (path: string) => inner.has(path),
        get: (path: string) => {
          reads.set(path, (reads.get(path) ?? 0) + 1);
          return inner.get(path);
        },
        keys: () => inner.keys(),
        values: () => inner.values(),
        entries: () => inner.entries(),
        forEach: (...args: Parameters<typeof inner.forEach>) => inner.forEach(...args),
        [Symbol.iterator]: () => inner[Symbol.iterator](),
      },
    };
    return { site, reads };
  }

  it('compresses each linked file once however many pages link it, and missing files weigh zero', () => {
    const { site, reads } = countingSite({ '_astro/site.css': noise(3_000) });
    const measure = createLinkedFileMeasure(site);
    const first = measure.gzipByteLength('_astro/site.css');
    expect(measure.gzipByteLength('_astro/site.css')).toBe(first);
    expect(measure.text('_astro/site.css')).toHaveLength(3_000);
    expect(measure.text('_astro/site.css')).toHaveLength(3_000);
    expect(measure.gzipByteLength('_astro/gone.css')).toBe(0);
    expect(measure.rawByteLength('_astro/gone.css')).toBe(0);
    expect(reads.get('_astro/site.css')).toBe(2);
  });

  it('checkPageWeights reads a shared stylesheet once per run, not once per page', () => {
    const { site, reads } = countingSite({
      'index.html': HTML,
      'other.html': HTML,
      '_astro/site.css': FONT_CSS,
      '_astro/latin.woff2': 'L'.repeat(3_000),
    });
    const pageTypes = {
      home: pageType(60, 40),
      other: { ...pageType(60, 40), builtPathPattern: /^other\.html$/ },
    };
    expect(checkPageWeights(site, pageTypes).failures).toEqual([]);
    expect(reads.get('_astro/site.css')).toBe(2);
    expect(reads.get('index.html')).toBe(1);
  });
});

describe('checkPageWeights report', () => {
  it('keeps only the heaviest page of each type', () => {
    const pageTypes = {
      home: pageType(60, 40),
      bill: { ...pageType(60, 40), builtPathPattern: /^bills\/.+\.html$/ },
    };
    const heavy = HTML.replace('<h1>x</h1>', `<h1>x</h1><p>${noise(2_000)}</p>`);
    const report = checkPageWeights(
      site({ 'bills/a.html': HTML, 'bills/b.html': heavy, 'bills/c.html': HTML }),
      pageTypes,
    );
    expect(report.weights.map((weight) => [weight.pageType, weight.relativePath])).toEqual([
      ['home', 'index.html'],
      ['bill', 'bills/b.html'],
    ]);
  });
});
