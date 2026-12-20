/**
 * WCAG 1.4.10 for data tables, in headless Chromium: at a 320 px viewport (1280 px at 400 % zoom)
 * neither the page nor any `.table-scroll` region may scroll sideways. The region's own scrolling is
 * only a fallback for exotic content; real pages must fit (M2-08 tester D1). Serves a built
 * dist/client with node:http on the loopback interface.
 */
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';
import { z } from 'zod';

export const REFLOW_VIEWPORT_WIDTH = 320;
const LOOPBACK_HOST = '127.0.0.1';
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
}

const measurementSchema = z.object({
  documentScrollWidth: z.number(),
  regions: z.array(z.tuple([z.number(), z.number()])),
});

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

/** Measures each URL path ('/votes/in/2026/senate/40') of the built site under `clientDirectory`. */
export async function measureTableReflow(
  clientDirectory: string,
  urlPaths: readonly string[],
): Promise<readonly TableReflowMeasurement[]> {
  const server = await serveDirectory(clientDirectory);
  const browser = await chromium.launch();
  try {
    const { port } = server.address() as AddressInfo;
    const page = await browser.newPage({ viewport: { width: REFLOW_VIEWPORT_WIDTH, height: 800 } });
    const measurements: TableReflowMeasurement[] = [];
    for (const urlPath of urlPaths) {
      await page.goto(`http://${LOOPBACK_HOST}:${port}${urlPath}`);
      const measured = measurementSchema.parse(
        await page.evaluate(
          "({ documentScrollWidth: document.documentElement.scrollWidth, regions: [...document.querySelectorAll('.table-scroll')].map((region) => [region.scrollWidth, region.clientWidth]) })",
        ),
      );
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
  ]);
}
