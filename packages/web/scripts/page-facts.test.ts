import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { extractPageFacts, type PageFacts } from './page-facts.js';

/**
 * The facts as the checks used to read them through jsdom before M2-16 (the same selectors and
 * getters audit-dist.ts and check-page-weight.ts called). extractPageFacts must agree on every page.
 */
function factsThroughJsdom(html: string): Omit<PageFacts, 'islands' | 'moduleUrls'> {
  const dom = new JSDOM(html);
  try {
    const document = dom.window.document;
    const all = [...document.querySelectorAll('*')];
    return {
      documentLanguage: document.documentElement.getAttribute('lang'),
      scriptCount: document.querySelectorAll('script').length,
      inlineHandlers: all.flatMap((element) =>
        element
          .getAttributeNames()
          .filter((attribute) => attribute.toLowerCase().startsWith('on'))
          .map((attributeName) => ({ elementName: element.localName, attributeName })),
      ),
      references: [...document.querySelectorAll('[href], [src]')].map(
        (element) => element.getAttribute('href') ?? element.getAttribute('src') ?? '',
      ),
      elementIds: new Set(all.map((element) => element.id).filter((id) => id !== '')),
      mainElementIds: [...document.querySelectorAll('main')].map((main) => main.id),
      headingLevelOneCount: document.querySelectorAll('h1').length,
      firstFocusableHref: (() => {
        const first = document.querySelector(
          'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        return first === null ? undefined : first.getAttribute('href');
      })(),
      stylesheetHrefs: [...document.querySelectorAll('link[rel~="stylesheet"][href]')].map(
        (link) => link.getAttribute('href') ?? '',
      ),
      moduleScriptSources: [...document.querySelectorAll('script[type="module"][src]')].map(
        (script) => script.getAttribute('src') ?? '',
      ),
      // M2-09's facts, read the way audit-dist read them through jsdom.
      scriptSources: [...document.querySelectorAll('script[src]')].map(
        (script) => script.getAttribute('src') ?? '',
      ),
      inlineScriptTexts: [...document.querySelectorAll('script:not([src])')].map(
        (script) => script.textContent ?? '',
      ),
      styleTexts: [...document.querySelectorAll('style')].map((style) => style.textContent ?? ''),
      styleAttributes: [...document.querySelectorAll('[style]')].map(
        (element) => element.getAttribute('style') ?? '',
      ),
      links: [...document.querySelectorAll('link[href]')].map((link) => ({
        href: link.getAttribute('href') ?? '',
        relations: (link.getAttribute('rel') ?? '')
          .toLowerCase()
          .split(/[ \t\n\f\r]+/)
          .filter((relation) => relation !== ''),
        as: link.getAttribute('as'),
      })),
      documentTitle:
        [...document.querySelectorAll('title')]
          .find((title) => title.namespaceURI === 'http://www.w3.org/1999/xhtml')
          ?.textContent?.trim() ?? null,
      metaTags: [...document.querySelectorAll('meta[name][content], meta[property][content]')].map(
        (meta) => ({
          attribute: meta.hasAttribute('property') ? 'property' : 'name',
          key: meta.getAttribute('property') ?? meta.getAttribute('name') ?? '',
          content: meta.getAttribute('content') ?? '',
          media: meta.getAttribute('media'),
        }),
      ),
    };
  } finally {
    dom.window.close();
  }
}

function withoutIslands(facts: PageFacts): Omit<PageFacts, 'islands' | 'moduleUrls'> {
  const { islands: _islands, moduleUrls: _moduleUrls, ...rest } = facts;
  return { ...rest, elementIds: new Set([...rest.elementIds].filter((id) => id !== '')) };
}

const LAYOUT_PAGE =
  '<!DOCTYPE html><html lang="en"> <head><meta charset="utf-8"><title>t | just us</title><link rel="stylesheet" href="/_astro/site.css"></head> <body> <a class="skip-link" href="#main-content">Skip to main content</a> <header><a href="/">just us</a><nav aria-label="Primary"><ul><li><a href="/">Home</a></li></ul></nav></header> <main id="main-content" tabindex="-1"> <h1>Title</h1> <p>Body &amp; more</p> </main> <footer><p>Data last updated <time datetime="2026-12-11">December 11, 2026</time>.</p></footer> </body> </html>';

/** Pages chosen to probe each place a tokenizer could disagree with the HTML parser. */
const PARITY_CASES: Readonly<Record<string, string>> = {
  'the M2-04 layout': LAYOUT_PAGE,
  'entities in attribute values':
    '<a href="/bills/a?x=1&amp;y=2&#38;z=&quot;3">x</a><a href="#caf&eacute;">y</a><p id="café">z</p>',
  'unquoted, single-quoted and valueless attributes':
    "<a href=/x>1</a><a href='/y'>2</a><button disabled>b</button><input type=hidden><input disabled>",
  'markup inside script, style, title, textarea and comments':
    '<head><title><a href="/in-title"></title><style>a[href="/in-style"]{}</style><script>document.write("<a href=\'/in-script\'>")</script></head><body><!-- <a href="/in-comment"> --><textarea><a href="/in-textarea"></textarea><a href="/real">r</a></body>',
  'implied html, head and body with no lang': '<title>t</title><p>no html tag<h1>a</h1><h1>b</h1>',
  'a second html tag adds lang':
    '<!DOCTYPE html><html><body><html lang="en"><p>x</p></body></html>',
  'uppercase tags and attributes':
    '<HTML LANG="en"><BODY><MAIN ID="main-content"><H1>x</H1></MAIN><A HREF="/up" ONCLICK="f()">u</A></BODY></HTML>',
  'svg links, scripts and namespaced attributes':
    '<body><svg><a xlink:href="/x" href="/y"><text>t</text></a><use xlink:href="#q"/><script>1</script></svg><span id="q"></span></body>',
  'template contents are not in the document':
    '<body><template><a href="/t" id="tid" onclick="x()"></a><main></main></template><a href="#tid">t</a></body>',
  'rel and type compare case-insensitively':
    '<head><link rel="STYLESHEET" href="/a.css"><link rel="preload\tstylesheet" href="/b.css"><link rel="stylesheets" href="/c.css"><link rel="stylesheet"><script type="MODULE" src="/m.js"></script><script type="module">inline()</script><script src="/classic.js"></script></head><body><input type="HIDDEN"><input type="text"></body>',
  'focusable order: tabindex -1 and disabled controls are skipped':
    '<body><span tabindex="-1">a</span><button disabled>b</button><select disabled></select><div tabindex=" -1">c</div><a href="#main-content">skip</a></body>',
  'first focusable without an href':
    '<body><button>go</button><a href="#main-content">skip</a></body>',
  'meta tags, a second title and an svg title (M2-29)':
    '<head><svg><title>svg</title></svg><title> First &amp; only </title><title>second</title><meta charset="utf-8"><meta name="description" content="d &quot;q&quot;"><meta property="og:title" content=""><meta name="x" property="og:y" content="z"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0a0a0a"><meta name="no-content"></head><body><p>x</p></body>',
  'nothing focusable': '<body><p>plain</p></body>',
  'misnested and unclosed markup':
    '<body><p><a href="/a"><div>block in a</div></a><table><tr><td><a href="/cell">c</td></tr><a href="/fostered">f</a></table></body>',
  'inline handlers on several elements in attribute order':
    '<body onload="a()"><p onClick="b()" data-x="1" onmouseover="c()">x</p><img src="/i.png" alt="" onerror="d()"></body>',
  'noscript content is markup (scripting off, as in jsdom)':
    '<head><noscript><link rel="stylesheet" href="/ns.css"></noscript></head><body><noscript><script src="/n.js"></script><a href="/in-noscript" onclick="x()">x</a><h1>h</h1></noscript></body>',
  'noscript inside template stays out of the document':
    '<body><template><noscript><a href="/t-ns">x</a></noscript></template><a href="#main-content">s</a></body>',
  'fragment links, empty ids and percent-encoding':
    '<body><a href="#">top</a><a href="#a%20b">enc</a><p id="a b"></p><p id="">empty</p><main id=""></main></body>',
};

describe('extractPageFacts', () => {
  for (const [name, html] of Object.entries(PARITY_CASES)) {
    it(`agrees with jsdom: ${name}`, () => {
      expect(withoutIslands(extractPageFacts(html))).toEqual(factsThroughJsdom(html));
    });
  }

  it('reads the facts the audit needs from the M2-04 layout', () => {
    const facts = extractPageFacts(LAYOUT_PAGE);
    expect(facts).toMatchObject({
      documentLanguage: 'en',
      scriptCount: 0,
      inlineHandlers: [],
      references: ['/_astro/site.css', '#main-content', '/', '/'],
      mainElementIds: ['main-content'],
      headingLevelOneCount: 1,
      firstFocusableHref: '#main-content',
      stylesheetHrefs: ['/_astro/site.css'],
      moduleScriptSources: [],
      islands: [],
      moduleUrls: [],
    });
    expect(facts.elementIds).toEqual(new Set(['main-content']));
  });

  it('reads island module attributes, skipping empty ones, and lists each module once', () => {
    const facts = extractPageFacts(
      [
        '<head><script type="module" src="/_astro/page.js"></script></head><body>',
        '<astro-island component-url="/_astro/form.js" renderer-url="/_astro/client.js" before-hydration-url="/_astro/before.js"></astro-island>',
        '<astro-island component-url="/_astro/other.js" renderer-url="/_astro/client.js" before-hydration-url=""></astro-island>',
        '</body>',
      ].join(''),
    );
    expect(facts.islands).toEqual([
      {
        'component-url': '/_astro/form.js',
        'renderer-url': '/_astro/client.js',
        'before-hydration-url': '/_astro/before.js',
      },
      { 'component-url': '/_astro/other.js', 'renderer-url': '/_astro/client.js' },
    ]);
    expect(facts.moduleUrls).toEqual([
      '/_astro/page.js',
      '/_astro/form.js',
      '/_astro/client.js',
      '/_astro/before.js',
      '/_astro/other.js',
    ]);
  });

  it('keeps cross-origin module URLs (the checks decide what they mean)', () => {
    const facts = extractPageFacts(
      '<astro-island component-url="https://cdn.example/form.js" renderer-url="//cdn.example/r.js"></astro-island>',
    );
    expect(facts.moduleUrls).toEqual(['https://cdn.example/form.js', '//cdn.example/r.js']);
  });

  it('walks a deeply nested page without overflowing the stack', () => {
    const depth = 20_000;
    const html = `<body>${'<div>'.repeat(depth)}<a href="/deep">d</a>${'</div>'.repeat(depth)}</body>`;
    expect(extractPageFacts(html).references).toEqual(['/deep']);
  });
});
