/**
 * M2-18 U5, tester round: worst-case rows at 320 px. Takes a built vote page with a real "Independent"
 * senator (dist/client, git-ignored: skipped when `just web-build` has not run), mutates rows in the
 * page to long names and the longest party/position words, and checks the page and the table region
 * still fit and no name word breaks mid-word.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { launchChromium } from './table-reflow-in-browser.js';

const CLIENT = fileURLToPath(new URL('../../dist/client', import.meta.url));
const PAGE = '/votes/us/119/2/senate/124/';
const built = existsSync(join(CLIENT, PAGE, 'index.html'));
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
};

const NAMES = [
  'Independent Alexandria Ocasio-Cortez',
  'Representative Maria Elena Rodriguez-Hernandez',
  'Dr. Christopher Montgomery-Featherstonehaugh',
  'Wu',
];

describe.skipIf(!built)('320 px worst-case rows (tester)', () => {
  it('names, "Independent", "Not Voting" and a two-digit district fit; no name word breaks', async () => {
    const server = createServer((request, response) => {
      const path = normalize(
        join(CLIENT, decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/')),
      );
      const file = path.endsWith('/') ? join(path, 'index.html') : path;
      readFile(file).then(
        (body) =>
          response
            .writeHead(200, {
              'content-type':
                TYPES[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream',
            })
            .end(body),
        () => response.writeHead(404).end(),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const browser = await launchChromium();
    try {
      const { port } = server.address() as AddressInfo;
      const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
      await page.goto(`http://127.0.0.1:${port}${PAGE}`);
      const result = await page.evaluate(
        ({ names }) => {
          const rows = [...document.querySelectorAll('.positions-table tbody tr')];
          rows.forEach((row, index) => {
            const cells = row.querySelectorAll('td');
            const link = row.querySelector('th a');
            if (link) link.textContent = names[index % names.length] ?? 'x';
            if (cells[0]) cells[0].textContent = 'Not Voting';
            if (cells[1]) cells[1].textContent = 'Independent';
            if (cells[2]) cells[2].textContent = '88';
          });
          const split: string[] = [];
          for (const cell of document.querySelectorAll('tbody th')) {
            const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
            for (
              let node = walker.nextNode() as Text | null;
              node !== null;
              node = walker.nextNode() as Text | null
            ) {
              for (const match of node.data.matchAll(/[^\s-]+/g)) {
                const range = document.createRange();
                range.setStart(node, match.index ?? 0);
                range.setEnd(node, (match.index ?? 0) + match[0].length);
                if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1)
                  split.push(match[0]);
              }
            }
          }
          return {
            rows: rows.length,
            doc: document.documentElement.scrollWidth,
            regions: [...document.querySelectorAll('.table-scroll')].map((r) => [
              r.scrollWidth,
              r.clientWidth,
            ]),
            split,
          };
        },
        { names: NAMES },
      );
      expect(result.rows).toBeGreaterThan(0);
      expect(result.doc).toBeLessThanOrEqual(320);
      for (const [scrollWidth, clientWidth] of result.regions) {
        expect(scrollWidth).toBeLessThanOrEqual(clientWidth as number);
      }
      expect(result.split).toEqual([]);
    } finally {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    }
  }, 60_000);
});
