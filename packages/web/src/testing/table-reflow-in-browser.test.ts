import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CHROMIUM_INSTALL_COMMAND,
  describeTableReflowFailures,
  REFLOW_VIEWPORT_WIDTH,
} from './table-reflow-in-browser.js';

describe('describeTableReflowFailures', () => {
  it('is empty when the page and its regions fit and no row header or date word breaks', () => {
    expect(
      describeTableReflowFailures([
        {
          urlPath: '/votes/a',
          documentScrollWidth: 320,
          regions: [[288, 288]],
          splitRowHeaderWords: [],
          splitDateWords: [],
        },
      ]),
    ).toEqual([]);
  });

  it('names a wide page, a scrolling region and each broken word (M2-18, M2-33)', () => {
    expect(
      describeTableReflowFailures([
        {
          urlPath: '/votes/b',
          documentScrollWidth: REFLOW_VIEWPORT_WIDTH + 1,
          regions: [[292, 288]],
          splitRowHeaderWords: ['Representative'],
          splitDateWords: ['February'],
        },
      ]),
    ).toEqual([
      '/votes/b: page is 321px wide',
      '/votes/b: table region scrolls (292px in 288px)',
      '/votes/b: row header word "Representative" breaks across lines',
      '/votes/b: date word "February" breaks across lines',
    ]);
  });

  it('the install command in the error message is the justfile’s playwright_install', () => {
    const justfile = readFileSync(
      fileURLToPath(new URL('../../../../justfile', import.meta.url)),
      'utf8',
    );
    expect(justfile).toContain(`playwright_install := "${CHROMIUM_INSTALL_COMMAND}"`);
  });
});
