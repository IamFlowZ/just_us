import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MarketingKitInvalidError } from '../src/server/errors.js';
import {
  FIGURES_FILE_NAME,
  MARKETING_DIRECTORY,
  parseRenderMode,
  renderMarketingKit,
  TEMPLATE_FILE_NAMES,
} from './render-marketing.js';

const NOW = new Date('2027-01-05T17:00:00.000Z');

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
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'marketing-kit-'));
    await Promise.all(
      [FIGURES_FILE_NAME, ...TEMPLATE_FILE_NAMES].map((name) =>
        copyFile(join(MARKETING_DIRECTORY, name), join(directory, name)),
      ),
    );
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  const outputs = async (): Promise<readonly string[]> =>
    (await readdir(directory)).includes('dist') ? readdir(join(directory, 'dist')) : [];

  it('writes all six review files, the same bytes each time', async () => {
    const output = await renderMarketingKit(directory, 'review', NOW);
    expect(output).toBe(join(directory, 'dist', 'review'));
    expect([...(await readdir(output))].sort()).toEqual([...TEMPLATE_FILE_NAMES].sort());
    const first = await readFile(join(output, 'faq.md'), 'utf8');
    await renderMarketingKit(directory, 'review', NOW);
    expect(await readFile(join(output, 'faq.md'), 'utf8')).toBe(first);
  });

  it('writes nothing when one file has a problem, and names every file and problem', async () => {
    await writeFile(join(directory, 'faq.md'), 'Text {{nope}}.[^purpose]\n');
    await writeFile(join(directory, 'one-pager.md'), '1. Numbered.[^purpose]\n');
    const failure = renderMarketingKit(directory, 'review', NOW);
    await expect(failure).rejects.toThrow(/faq\.md: unknown token \{\{nope\}\}/);
    await expect(failure).rejects.toThrow(/one-pager\.md: unsupported Markdown: 1\. Numbered/);
    expect(await outputs()).toEqual([]);
  });

  it('publishes nothing from figures read on another day', async () => {
    await expect(renderMarketingKit(directory, 'publish', NOW)).rejects.toMatchObject({
      code: 'WEB_MARKETING_KIT_INVALID',
    });
    expect(await outputs()).toEqual([]);
  });

  it('names a missing template', async () => {
    await rm(join(directory, 'faq.md'));
    await expect(renderMarketingKit(directory, 'review', NOW)).rejects.toThrow(
      /cannot read .*faq\.md/,
    );
  });
});
