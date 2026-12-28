import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MarketingKitInvalidError } from '../src/server/errors.js';
import type { MarketingFigures } from './marketing/marketing-figures.js';
import { readKitFigures } from './marketing/marketing-kit-files.js';
import {
  FIGURES_FILE_NAME,
  MARKETING_DIRECTORY,
  parseRenderMode,
  renderMarketingKit,
  TEMPLATE_FILE_NAMES,
} from './render-marketing.js';

const NOW = new Date('2027-01-05T17:00:00.000Z');
const TODAY = '2027-01-05';

describe('parseRenderMode', () => {
  it('is review by default and publish with the flag', () => {
    expect(parseRenderMode([])).toBe('review');
    expect(parseRenderMode(['--publish'])).toBe('publish');
  });

  it('refuses anything else with the usage line', () => {
    expect(() => parseRenderMode(['--publish', '--force'])).toThrow(MarketingKitInvalidError);
    expect(() => parseRenderMode(['--force'])).toThrow(/--force; usage: just marketing/);
  });
});

describe('renderMarketingKit', () => {
  let directory = '';
  const path = (name: string): string => join(directory, name);
  const setReading = (reading: MarketingFigures['reading']): Promise<void> =>
    writeFile(path(FIGURES_FILE_NAME), JSON.stringify({ ...readKitFigures(), reading }));
  /** Puts `paragraph` in place of the quote paragraph, whatever the committed release has there. */
  const setQuote = async (paragraph: string): Promise<void> => {
    const press = await readFile(path('press-release.md'), 'utf8');
    const unquoted = press.replace(/^(?:\{\{quote\}\}|.*\[\^quote\]).*\n\n/m, '');
    await writeFile(path('press-release.md'), `${unquoted}\n${paragraph}\n`);
  };
  const outputs = async (): Promise<readonly string[]> =>
    (await readdir(directory)).includes('dist') ? readdir(path('dist')) : [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'marketing-kit-'));
    await Promise.all(
      TEMPLATE_FILE_NAMES.map((name) => copyFile(join(MARKETING_DIRECTORY, name), path(name))),
    );
    await setReading({ takenOn: TODAY, environment: 'production' });
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('writes all six review files, the same bytes each time', async () => {
    const output = await renderMarketingKit(directory, 'review', NOW);
    expect(output).toBe(path('dist/review'));
    expect([...(await readdir(output))].sort()).toEqual([...TEMPLATE_FILE_NAMES].sort());
    const first = await readFile(join(output, 'faq.md'), 'utf8');
    await renderMarketingKit(directory, 'review', NOW);
    expect(await readFile(join(output, 'faq.md'), 'utf8')).toBe(first);
  });

  it('publishes all six files from a production reading of today, with a filled quote', async () => {
    await setQuote('“I built this so people can look up a vote.”[^quote]');
    const output = await renderMarketingKit(directory, 'publish', NOW);
    expect(output).toBe(path('dist/publish'));
    expect([...(await readdir(output))].sort()).toEqual([...TEMPLATE_FILE_NAMES].sort());
    const press = await readFile(join(output, 'press-release.md'), 'utf8');
    expect(press).toContain('January 5, 2027');
    expect(press).toContain('“I built this so people can look up a vote.”\n');
    expect(press).not.toMatch(/\[\^|\{\{/);
  });

  it('writes nothing when one file has a problem, and names every file and problem', async () => {
    await writeFile(path('faq.md'), 'Text {{nope}}.[^purpose]\n');
    await writeFile(path('one-pager.md'), '1. Numbered.[^purpose]\n');
    const failure = renderMarketingKit(directory, 'review', NOW);
    await expect(failure).rejects.toThrow(/faq\.md: unknown token \{\{nope\}\}/);
    await expect(failure).rejects.toThrow(/one-pager\.md: unsupported Markdown: 1\. Numbered/);
    expect(await outputs()).toEqual([]);
  });

  it.each([
    ['a staging reading', { takenOn: TODAY, environment: 'staging' }],
    ['a laptop reading', { takenOn: TODAY, environment: 'laptop-copy' }],
    ['a reading of another day', { takenOn: '2027-01-04', environment: 'production' }],
  ] as const)(
    'refuses to publish %s, and removes what was published before',
    async (_name, reading) => {
      await setQuote('');
      await renderMarketingKit(directory, 'publish', NOW);
      expect(await outputs()).toEqual(['publish']);
      await setReading(reading);
      await expect(renderMarketingKit(directory, 'publish', NOW)).rejects.toMatchObject({
        code: 'WEB_MARKETING_KIT_INVALID',
      });
      expect(await outputs()).toEqual([]);
    },
  );

  it('refuses to publish a banned word or a forbidden claim, naming the file', async () => {
    await setQuote('“The best site.”[^quote]');
    await writeFile(path('faq.md'), 'H.R. 1 passed.[^purpose]\n');
    const failure = renderMarketingKit(directory, 'publish', NOW);
    await expect(failure).rejects.toThrow(/press-release\.md: banned word "best"/);
    await expect(failure).rejects.toThrow(/faq\.md: forbidden claim 9 in: H\.R\. 1 passed\./);
  });

  it('refuses a quote mark outside the press release', async () => {
    await writeFile(path('faq.md'), '“I made it.”[^quote]\n');
    await expect(renderMarketingKit(directory, 'review', NOW)).rejects.toThrow(
      /faq\.md: \[\^quote\] is for the press release only/,
    );
  });

  it('names a missing template', async () => {
    await rm(path('faq.md'));
    await expect(renderMarketingKit(directory, 'review', NOW)).rejects.toThrow(
      /cannot read .*faq\.md/,
    );
  });
});
