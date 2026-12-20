/**
 * `just a11y-browser` (optional; joins `check` from M2-06): the checks that need a real browser.
 * Serves dist/client with node:http, visits one page per page type in headless Chromium, and
 * fails on any axe violation in light and dark (colour contrast and target size on), on
 * horizontal scrolling at a 320 px viewport (WCAG 1.4.10 reflow), or on a running animation under
 * prefers-reduced-motion.
 */
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import { chromium, type Page } from 'playwright';
import { z } from 'zod';
import { classifyBuiltPage, type PageTypeName } from '../src/server/page-types.js';
import { listBuiltPages, readBuiltSite } from './built-site.js';
import { runWebScript } from './run-web-script.js';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const REFLOW_VIEWPORT = { width: 320, height: 800 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 900 } as const;
const LOOPBACK_HOST = '127.0.0.1';
/** Both token sets are checked with real compositing (the site follows the OS setting). */
const COLOUR_SCHEMES = ['light', 'dark'] as const;
/**
 * Worst cases visited besides the first page of each type, when built: H.R. 1 (the longest summary,
 * widest tables) and HB 1001 (all four Indiana roles) for the bill page's reflow (M2-07 W4).
 */
const WORST_CASE_PAGES = [
  'bills/us/119/hr/1/index.html',
  'bills/in/2026/hb/1001/index.html',
] as const;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
};

/** The file a request path maps to under `root`, or undefined when it escapes `root`. */
function resolveRequestPath(root: string, urlPath: string): string | undefined {
  const decoded = decodeURIComponent(urlPath.split('?')[0] ?? '/');
  const relativePath = decoded.endsWith('/') ? `${decoded}index.html` : decoded;
  const candidate = normalize(join(root, relativePath));
  return candidate.startsWith(normalize(root)) ? candidate : undefined;
}

function serveDirectory(root: string): Promise<Server> {
  const server = createServer((request, response) => {
    const path = resolveRequestPath(root, request.url ?? '/');
    const candidates = path === undefined ? [] : [path, `${path}.html`, join(path, 'index.html')];
    const tryNext = async (index: number): Promise<void> => {
      const candidate = candidates[index];
      if (candidate === undefined) {
        response.writeHead(404).end();
        return;
      }
      try {
        const body = await readFile(candidate);
        response
          .writeHead(200, {
            'content-type': CONTENT_TYPES[extname(candidate)] ?? 'application/octet-stream',
          })
          .end(body);
      } catch {
        await tryNext(index + 1);
      }
    };
    void tryNext(0);
  });
  return new Promise((resolve) => server.listen(0, LOOPBACK_HOST, () => resolve(server)));
}

/** The URL path a built file is served at: 'index.html' → '/', 'a/index.html' → '/a'. */
function urlPathOf(relativePath: string): string {
  const withoutIndex = relativePath.replace(/(^|\/)index\.html$/, '');
  return `/${withoutIndex.replace(/\.html$/, '')}`;
}

async function checkPage(page: Page, url: string): Promise<readonly string[]> {
  const problems: string[] = [];
  await page.setViewportSize(DESKTOP_VIEWPORT);
  for (const colorScheme of COLOUR_SCHEMES) {
    await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme });
    await page.goto(url);
    const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    for (const violation of axe.violations) {
      const targets = violation.nodes.map((node) => node.target.join(' ')).join(', ');
      problems.push(
        `axe ${colorScheme} ${violation.id} (${violation.impact ?? 'n/a'}): ${violation.help} at ${targets}`,
      );
    }
  }

  await page.setViewportSize(REFLOW_VIEWPORT);
  const scrollWidth = z.number().parse(await page.evaluate('document.documentElement.scrollWidth'));
  if (scrollWidth > REFLOW_VIEWPORT.width) {
    problems.push(
      `reflow: ${scrollWidth}px wide at a ${REFLOW_VIEWPORT.width}px viewport (1.4.10)`,
    );
  }

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  const running = z
    .number()
    .parse(
      await page.evaluate(
        "document.getAnimations().filter((animation) => animation.playState === 'running' && (animation.effect?.getTiming().duration ?? 0) > 1).length",
      ),
    );
  if (running > 0) {
    problems.push(`reduced motion: ${running} animation(s) still running`);
  }
  return problems;
}

runWebScript(async () => {
  const directory = process.argv[2];
  if (directory === undefined) {
    throw new Error('usage: a11y-browser.ts <dist/client directory>');
  }
  const site = await readBuiltSite(directory);
  const onePagePerType = new Map<PageTypeName, string>();
  for (const { relativePath } of listBuiltPages(site)) {
    const classified = classifyBuiltPage(relativePath);
    if (classified.kind === 'classified' && !onePagePerType.has(classified.pageType)) {
      onePagePerType.set(classified.pageType, relativePath);
    }
  }
  const builtPaths = new Set(listBuiltPages(site).map((page) => page.relativePath));
  const pagesToVisit: readonly (readonly [string, string])[] = [
    ...onePagePerType,
    ...WORST_CASE_PAGES.filter(
      (path) => builtPaths.has(path) && ![...onePagePerType.values()].includes(path),
    ).map((path) => ['worst case', path] as const),
  ];
  const server = await serveDirectory(directory);
  const { port } = server.address() as AddressInfo;
  const browser = await chromium.launch();
  let failures = 0;
  try {
    // AxeBuilder opens helper pages in the page's context, so the context must be explicit.
    const context = await browser.newContext();
    const page = await context.newPage();
    for (const [pageType, relativePath] of pagesToVisit) {
      const problems = await checkPage(
        page,
        `http://${LOOPBACK_HOST}:${port}${urlPathOf(relativePath)}`,
      );
      failures += problems.length;
      console.error(`${pageType} (${relativePath}): ${problems.length === 0 ? 'pass' : 'FAIL'}`);
      for (const problem of problems) {
        console.error(`  ${problem}`);
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
  if (failures > 0) {
    process.exitCode = 1;
  }
});
