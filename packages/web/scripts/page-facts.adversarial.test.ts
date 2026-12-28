import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { extractPageFacts } from './page-facts.js';

/** Independent jsdom oracle: what the pre-M2-16 checks read from each page. */
function oracle(html: string) {
  const dom = new JSDOM(html);
  try {
    const document = dom.window.document;
    const all = [...document.querySelectorAll('*')];
    const first = document.querySelector(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    return {
      documentLanguage: document.documentElement.getAttribute('lang'),
      scriptCount: document.querySelectorAll('script').length,
      inlineHandlers: all.flatMap((element) =>
        element
          .getAttributeNames()
          .filter((name) => name.toLowerCase().startsWith('on'))
          .map((attributeName) => ({ elementName: element.localName, attributeName })),
      ),
      references: [...document.querySelectorAll('[href], [src]')].map(
        (element) => element.getAttribute('href') ?? element.getAttribute('src') ?? '',
      ),
      elementIds: [...new Set(all.map((element) => element.id).filter((id) => id !== ''))].sort(),
      mainElementIds: [...document.querySelectorAll('main')].map((main) => main.id),
      headingLevelOneCount: document.querySelectorAll('h1').length,
      firstFocusableHref: first === null ? undefined : first.getAttribute('href'),
      stylesheetHrefs: [...document.querySelectorAll('link[rel~="stylesheet"][href]')].map(
        (link) => link.getAttribute('href') ?? '',
      ),
      moduleScriptSources: [...document.querySelectorAll('script[type="module"][src]')].map(
        (script) => script.getAttribute('src') ?? '',
      ),
      islands: [...document.querySelectorAll('astro-island')].map((island) =>
        Object.fromEntries(
          ['component-url', 'renderer-url', 'before-hydration-url']
            .map((name) => [name, island.getAttribute(name)] as const)
            .filter(([, value]) => value !== null && value !== ''),
        ),
      ),
      // M2-09: the facts the self-hosting and third-party checks read.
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
      // M2-29: the facts check-share-assets reads.
      documentTitle:
        all
          .find(
            (element) =>
              element.localName === 'title' &&
              element.namespaceURI === 'http://www.w3.org/1999/xhtml',
          )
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

function actual(html: string) {
  const facts = extractPageFacts(html);
  const { moduleUrls: _moduleUrls, elementIds, ...rest } = facts;
  return { ...rest, elementIds: [...elementIds].sort() };
}

const CASES: Readonly<Record<string, string>> = {
  empty: '',
  whitespaceOnly: '   \n  ',
  unclosedTags:
    '<html lang="en"><body><main id="main-content"><h1>x<p><a href="/a">a<div><script src="/s.js">',
  unquotedAttributes:
    '<html lang=en><body><a href=/x/y?z=1 id=a1>t</a><img src=/i.png onclick=go()>',
  uppercaseTags:
    '<HTML LANG="en"><BODY><MAIN ID="main-content"><H1>t</H1><A HREF="/x">x</A><SCRIPT SRC="/a.js" TYPE="MODULE"></SCRIPT>',
  scriptInNoscript:
    '<html lang="en"><body><noscript><script src="/n.js"></script><a href="/in-noscript">x</a></noscript>',
  scriptInTemplate:
    '<html lang="en"><body><template><script src="/t.js"></script><a href="/in-template" id="tid">x</a></template><a href="#tid">y</a>',
  scriptInComment:
    '<html lang="en"><body><!-- <script src="/c.js"></script><a href="/c"> --><a href="/real">r</a>',
  scriptInCdata:
    '<html lang="en"><body><![CDATA[<script src="/cd.js"></script>]]><a href="/after">r</a>',
  scriptInSvgCdata:
    '<html lang="en"><body><svg><![CDATA[<script src="/cd.js"></script>]]><script href="/svg.js"></script></svg>',
  svgXlinkHref: '<html lang="en"><body><svg><use xlink:href="#a"></use><a href="/svg-a"></a></svg>',
  srcset:
    '<html lang="en"><body><img src="/a.png" srcset="/b.png 2x, /c.png 3x"><source srcset="/d.png">',
  baseHref: '<html lang="en"><head><base href="/sub/"></head><body><a href="rel">x</a>',
  protocolRelative:
    '<html lang="en"><body><a href="//evil.example/x">x</a><script src="//cdn.example/a.js"></script>',
  dataAndJavascript:
    '<html lang="en"><body><a href="data:text/html,<script>1</script>">d</a><a href="javascript:alert(1)">j</a>',
  emptyHref: '<html lang="en"><body><a href="">e</a><a href>n</a><img src>',
  islandMissingAttributes:
    '<html lang="en"><body><astro-island></astro-island><astro-island component-url=""></astro-island><astro-island renderer-url="/r.js"></astro-island>',
  islandFull:
    '<html lang="en"><body><astro-island component-url="/c.js" renderer-url="/r.js" before-hydration-url="/b.js"></astro-island>',
  islandUppercase: '<html lang="en"><body><ASTRO-ISLAND COMPONENT-URL="/c.js"></ASTRO-ISLAND>',
  entitiesInUrls:
    '<html lang="en"><body><a href="/a?x=1&amp;y=2">a</a><a href="/b&#x3F;c">b</a><a href="#a&amp;b" id="a&b">c</a>',
  duplicateAttributes: '<html lang="en" lang="fr"><body><a href="/one" href="/two">x</a>',
  duplicateIds:
    '<html lang="en"><body><p id="d"></p><p id="d"></p><main></main><main id="m"></main>',
  firstFocusableCases:
    '<html lang="en"><body><input type="HIDDEN"><button disabled>b</button><div tabindex="-1"></div><div tabindex="0"><a href="#main-content">s</a></div>',
  firstFocusableButtonNoHref:
    '<html lang="en"><body><button>b</button><a href="#main-content">s</a>',
  anchorNoHref: '<html lang="en"><body><a name="x">n</a><a href="#main-content">s</a>',
  stylesheetRelVariants:
    '<html lang="en"><head><link rel="STYLESHEET" href="/a.css"><link rel="preload stylesheet" href="/b.css"><link rel="alternate stylesheet" href="/c.css"><link rel="stylesheets" href="/d.css"><link rel="stylesheet"></head>',
  inlineHandlers:
    '<html lang="en"><body onload="x()"><p ONCLICK="a()" onMouseOver="b()" one="1">x</p><svg onload="z"></svg>',
  moduleScriptVariants:
    '<html lang="en"><head><script type="module" src="/a.js"></script><script type="Module" src="/b.js"></script><script type="module"></script><script src="/c.js"></script></head>',
  nestedMainAndMultipleH1:
    '<html lang="en"><body><main id="main-content"><h1>a</h1><main><h1>b</h1></main></main>',
  headTagsAfterBody:
    '<body><title>t</title><link rel="stylesheet" href="/late.css"><html lang="de">',
  doctypeOnly: '<!doctype html>',
  nulAndControlBytes: '<html lang="en"><body>\u0000<a href="/x\u0000y">z</a>\u0001',
  rawTextElements:
    '<html lang="en"><body><textarea><a href="/in-textarea"></textarea><title><a href="/in-title"></title><style>a{}<a href="/in-style"></style><xmp><a href="/xmp"></xmp>',
  scriptWithHtmlInside:
    '<html lang="en"><body><script>document.write("<a href=\\"/w\\">")</script><a href="/ok">o</a>',
  mathMl:
    '<html lang="en"><body><math><mi href="/m">x</mi><annotation-xml encoding="text/html"><a href="/in-mathml">a</a></annotation-xml></math>',
  tableFosterParenting:
    '<html lang="en"><body><table><a href="/foster">f</a><tr><td>c</td></tr></table>',
  formattingMisnest: '<html lang="en"><body><b><p><a href="/x"></b></p></a><h1>a<h1>b',
  isindexAndFrameset: '<html lang="en"><frameset><frame src="/f1"></frameset>',
  selectNested: '<html lang="en"><body><select><option><a href="/s">x</a></select><button><button>',
  linksStylesAndInlineScripts:
    '<html lang="en"><head><LINK REL="Preload  Font" AS="font" HREF="https://f.example/x.woff2" crossorigin><link rel="icon" href="//cdn.example/i.ico"><link href="/no-rel.css"><link rel="canonical"><style>@import url(https://f.example/a.css);</style><STYLE>b{}</STYLE><script>fetch("//t.example/p")</script><script src="/s.js">ignored</script><script type="module">import("/m.js")</script></head><body><div style="background:url(//cdn.example/x.png)"></div><p STYLE="">s</p><svg><style>c{}</style><script>svg()</script></svg><noscript><style>n{}</style></noscript><template><style>t{}</style></template></body></html>',
};

describe('extractPageFacts against a jsdom oracle on hostile markup', () => {
  for (const [name, html] of Object.entries(CASES)) {
    it(`agrees on ${name}`, () => {
      expect(actual(html)).toEqual(oracle(html));
    });
  }

  it('agrees on a 5 MB page without a stack overflow', () => {
    const body = '<div><a href="/x">x</a></div>'.repeat(Math.ceil((5 * 1024 * 1024) / 29));
    const html = `<html lang="en"><body>${body}</body></html>`;
    expect(html.length).toBeGreaterThan(5 * 1024 * 1024);
    const facts = extractPageFacts(html);
    expect(facts.references.length).toBe(Math.ceil((5 * 1024 * 1024) / 29));
  });

  it('agrees with jsdom on a 2,000-deep nest (jsdom itself is quadratic beyond this)', () => {
    const html = `<html lang="en"><body>${'<div>'.repeat(2_000)}<a href="/deep">x</a>`;
    expect(actual(html)).toEqual(oracle(html));
  });

  it('reads a 50,000-deep nest without a stack overflow', () => {
    const html = `<html lang="en"><body>${'<div>'.repeat(50_000)}<a href="/deep">x</a>`;
    expect(extractPageFacts(html).references).toEqual(['/deep']);
  });

  it('survives 100,000 sibling elements', () => {
    const html = `<html lang="en"><body>${'<i></i>'.repeat(100_000)}<a href="/z">x</a>`;
    expect(extractPageFacts(html).references).toEqual(['/z']);
  });

  it('decoding non-UTF-8 bytes through TextDecoder gives the same facts either way', () => {
    const bytes = Uint8Array.from([
      ...new TextEncoder().encode('<html lang="en"><body><a href="/caf'),
      0xe9,
      0xff,
      0xfe,
      ...new TextEncoder().encode('">x</a>'),
    ]);
    const html = new TextDecoder().decode(bytes);
    expect(actual(html)).toEqual(oracle(html));
  });

  it('moduleUrls lists module scripts and island modules once each, in document order', () => {
    const html =
      '<html lang="en"><body><script type="module" src="/a.js"></script><astro-island component-url="/b.js" renderer-url="/a.js" before-hydration-url="/c.js"></astro-island><script type="module" src="/b.js"></script>';
    expect(extractPageFacts(html).moduleUrls).toEqual(['/a.js', '/b.js', '/c.js']);
  });

  it('does not treat the data: or javascript: href as anything but a reference (the audit decides)', () => {
    const facts = extractPageFacts(CASES['dataAndJavascript'] ?? '');
    expect(facts.references).toEqual(['data:text/html,<script>1</script>', 'javascript:alert(1)']);
    expect(facts.scriptCount).toBe(0);
  });
});
