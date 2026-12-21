/**
 * M2-18 fix pass: the reflow measurement treats a hyphen as a break opportunity. A name that wraps
 * after its hyphen is not a mid-word break; a name split inside a piece still is.
 */
import { describe, expect, it } from 'vitest';
import { launchChromium, MEASURE_IN_PAGE } from './table-reflow-in-browser.js';

function tableWith(cellStyle: string, name: string): string {
  return `<!doctype html><html><body style="margin:0;font:16px monospace">
    <table><tbody><tr><th style="${cellStyle}">${name}</th></tr></tbody></table></body></html>`;
}

describe('MEASURE_IN_PAGE word pieces', () => {
  it('a wrap at a hyphen is allowed; a break inside a piece is reported', async () => {
    const browser = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 320, height: 400 } });
      // Each half fits on its own line, so the browser wraps only after the hyphen.
      await page.setContent(tableWith('width:12ch;max-width:12ch', 'Montgomery-Featherstone'));
      const atHyphen = (await page.evaluate(MEASURE_IN_PAGE)) as { splitRowHeaderWords: string[] };
      expect(atHyphen.splitRowHeaderWords).toEqual([]);

      await page.setContent(
        tableWith('width:5ch;max-width:5ch;overflow-wrap:anywhere', 'Representative'),
      );
      const inside = (await page.evaluate(MEASURE_IN_PAGE)) as { splitRowHeaderWords: string[] };
      expect(inside.splitRowHeaderWords).toEqual(['Representative']);
    } finally {
      await browser.close();
    }
  });
});
