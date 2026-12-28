/**
 * WCAG 1.4.10 for data tables, in headless Chromium: at a 320 px viewport (1280 px at 400 % zoom)
 * neither the page nor any `.table-scroll` region may scroll sideways, and no word of a row header
 * (a member's name) or of a date (`<time>`, M2-33) may break across lines (M2-18). The region's own scrolling is
 * only a fallback for exotic content; real pages must fit (M2-08 tester D1). Serves a built
 * dist/client with node:http on the loopback interface.
 */
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { type Browser, chromium } from 'playwright';
import { z } from 'zod';

export const REFLOW_VIEWPORT_WIDTH = 320;
const LOOPBACK_HOST = '127.0.0.1';
/** What `just test` runs before any suite (the justfile's `playwright_install`). */
export const CHROMIUM_INSTALL_COMMAND =
  'npx -w @just-us/web playwright install --only-shell chromium';
/** Playwright's message when the browser binary for this version is not downloaded yet. */
const MISSING_BROWSER = /Executable doesn't exist|browserType\.launch: .*(install|download)/i;
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
};

/** One page's widths at the reflow viewport. */
export interface TableReflowMeasurement {
  readonly urlPath: string;
  readonly documentScrollWidth: number;
  /** [scrollWidth, clientWidth] of each `.table-scroll` region, in document order. */
  readonly regions: readonly (readonly [number, number])[];
  /** M2-18. Words of a table row header (`tbody th`) laid out across two or more line boxes. */
  readonly splitRowHeaderWords: readonly string[];
  /** M2-33. Words of a `<time>` anywhere in the page laid out across two or more line boxes. */
  readonly splitDateWords: readonly string[];
}

const measurementSchema = z.object({
  documentScrollWidth: z.number(),
  regions: z.array(z.tuple([z.number(), z.number()])),
  splitRowHeaderWords: z.array(z.string()),
  splitDateWords: z.array(z.string()),
});

/**
 * Runs in the page. For every word piece (split at whitespace and after hyphens) of every `tbody th`
 * and `<time>` text node, a Range over the piece returns one client rect per line box it occupies; more than one
 * distinct top means the word was broken somewhere other than at a hyphen.
 */
// String.raw keeps the regex's backslash: a plain template literal would turn \S into S.
export const MEASURE_IN_PAGE = String.raw`(() => {
  const splitWordsWithin = (selector) => {
    const splitWords = [];
    for (const element of document.querySelectorAll(selector)) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        // A hyphen is a break opportunity ('SD-46' may wrap after 'SD-'), so each hyphen-ended piece
        // is measured on its own: only a break inside a piece is a mid-word break.
        for (const match of node.data.matchAll(/[^\s-]+-*|-+/g)) {
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const tops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
          if (tops.size > 1) {
            splitWords.push(match[0]);
          }
        }
      }
    }
    return splitWords;
  };
  return {
    documentScrollWidth: document.documentElement.scrollWidth,
    regions: [...document.querySelectorAll('.table-scroll')].map((region) => [region.scrollWidth, region.clientWidth]),
    splitRowHeaderWords: splitWordsWithin('tbody th'),
    splitDateWords: splitWordsWithin('time'),
  };
})()`;

function serveDirectory(root: string): Promise<Server> {
  const server = createServer((request, response) => {
    const decoded = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/');
    const base = normalize(join(root, decoded));
    const candidates = base.startsWith(normalize(root)) ? [base, join(base, 'index.html')] : [];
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

/**
 * Launches headless Chromium. Nothing is installed here: `just test` installs Playwright's headless
 * shell before any suite (M2-18), so a missing browser is a setup error that says what to run. Any
 * other launch failure propagates unchanged.
 */
export async function launchChromium(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch (error) {
    if (error instanceof Error && MISSING_BROWSER.test(error.message)) {
      throw new Error(`Chromium is not installed: run just test, or ${CHROMIUM_INSTALL_COMMAND}`, {
        cause: error,
      });
    }
    throw error;
  }
}

/** Measures each URL path ('/votes/in/2026/senate/40') of the built site under `clientDirectory`. */
export async function measureTableReflow(
  clientDirectory: string,
  urlPaths: readonly string[],
): Promise<readonly TableReflowMeasurement[]> {
  const server = await serveDirectory(clientDirectory);
  const browser = await launchChromium();
  try {
    const { port } = server.address() as AddressInfo;
    const page = await browser.newPage({ viewport: { width: REFLOW_VIEWPORT_WIDTH, height: 800 } });
    const measurements: TableReflowMeasurement[] = [];
    for (const urlPath of urlPaths) {
      await page.goto(`http://${LOOPBACK_HOST}:${port}${urlPath}`);
      const measured = measurementSchema.parse(await page.evaluate(MEASURE_IN_PAGE));
      measurements.push({ urlPath, ...measured });
    }
    return measurements;
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** Human-readable overflows; empty when every page and region fits. */
export function describeTableReflowFailures(
  measurements: readonly TableReflowMeasurement[],
): readonly string[] {
  return measurements.flatMap((measurement) => [
    ...(measurement.documentScrollWidth > REFLOW_VIEWPORT_WIDTH
      ? [`${measurement.urlPath}: page is ${measurement.documentScrollWidth}px wide`]
      : []),
    ...measurement.regions
      .filter(([scrollWidth, clientWidth]) => scrollWidth > clientWidth)
      .map(
        ([scrollWidth, clientWidth]) =>
          `${measurement.urlPath}: table region scrolls (${scrollWidth}px in ${clientWidth}px)`,
      ),
    ...measurement.splitRowHeaderWords.map(
      (word) => `${measurement.urlPath}: row header word "${word}" breaks across lines`,
    ),
    ...measurement.splitDateWords.map(
      (word) => `${measurement.urlPath}: date word "${word}" breaks across lines`,
    ),
  ]);
}
