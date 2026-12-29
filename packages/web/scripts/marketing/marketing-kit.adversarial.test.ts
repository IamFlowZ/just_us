/**
 * Tester's adversarial checks of the marketing kit (M2-28), written from the acceptance criteria and
 * the design's public interfaces: the rendered output, the publish gate, and copy that tries to get
 * past the checks.
 */
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CORRECTIONS_EMAIL_ADDRESS } from '../../src/server/methodology/site-operator.js';
import {
  JUDGEMENT_WORDS,
  MAX_MEAN_WORDS_PER_SENTENCE,
  MAX_WORDS_PER_SENTENCE,
  STRICT_JUDGEMENT_WORDS,
  wordCount,
} from '../../src/testing/plain-language.js';
import {
  FIGURES_FILE_NAME,
  MARKETING_DIRECTORY,
  renderMarketingKit,
  TEMPLATE_FILE_NAMES,
} from '../render-marketing.js';
import { toCheckableText } from './checkable-text.js';
import { findForbiddenClaims } from './forbidden-claims.js';
import { readKitFigures } from './marketing-kit-files.js';
import type { MarketingSource } from './marketing-sources.js';
import { renderTemplate } from './render-template.js';

/** 10 p.m. on January 5 in Indiana, already January 6 in UTC. */
const PUBLISH_NOW = new Date('2027-01-06T03:00:00.000Z');
const PUBLISH_DAY = '2027-01-05';
/** The one place "just_us" may appear: the repository's URL (M2-34). */
const REPOSITORY_ADDRESS = 'https://github.com/IamFlowZ/just_us';
const EXAMPLE_ADDRESS = '200 W Washington St, Indianapolis, IN 46204';

const isFlagged = (line: string): boolean =>
  JUDGEMENT_WORDS.test(line) ||
  STRICT_JUDGEMENT_WORDS.test(line) ||
  findForbiddenClaims(line).length > 0;

/** True when the checks stop `markdown`: the reader rejects it, or a word or claim rule sees it. */
function isStopped(markdown: string): boolean {
  try {
    return toCheckableText(markdown).allLines.some(isFlagged);
  } catch {
    return true;
  }
}

const directories: string[] = [];
async function copyOfKit(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'marketing-adversarial-'));
  directories.push(directory);
  await Promise.all(
    [FIGURES_FILE_NAME, ...TEMPLATE_FILE_NAMES].map((name) =>
      copyFile(join(MARKETING_DIRECTORY, name), join(directory, name)),
    ),
  );
  return directory;
}

/** A copy of the kit made publishable: figures read today on the instance, quote paragraph gone. */
async function publishableKit(): Promise<string> {
  const directory = await copyOfKit();
  const figures = {
    ...readKitFigures(),
    reading: { takenOn: PUBLISH_DAY, environment: 'production', digestSignupOpen: false },
  };
  await writeFile(join(directory, FIGURES_FILE_NAME), JSON.stringify(figures));
  const pressPath = join(directory, 'press-release.md');
  const press = await readFile(pressPath, 'utf8');
  await writeFile(pressPath, press.replace('{{quote}}[^no-claim]\n\n', ''));
  return directory;
}

async function readAll(directory: string): Promise<readonly (readonly [string, string])[]> {
  return Promise.all(
    TEMPLATE_FILE_NAMES.map(
      async (name) => [name, await readFile(join(directory, name), 'utf8')] as const,
    ),
  );
}

afterAll(async () => {
  await Promise.all(directories.map((path) => rm(path, { recursive: true, force: true })));
});

describe('the rendered kit', () => {
  let review: readonly (readonly [string, string])[] = [];
  let published: readonly (readonly [string, string])[] = [];
  let publishDirectory = '';

  beforeAll(async () => {
    review = await readAll(await renderMarketingKit(await copyOfKit(), 'review', PUBLISH_NOW));
    publishDirectory = await publishableKit();
    published = await readAll(await renderMarketingKit(publishDirectory, 'publish', PUBLISH_NOW));
  });

  it('publish output holds no mark, token, placeholder or reading environment', () => {
    for (const [name, text] of published) {
      expect(text, name).not.toMatch(/\[\^|\{\{|\}\}|QUOTE PLACEHOLDER|laptop|staging|no-claim/i);
    }
  });

  it('publishing the same day twice writes identical bytes', async () => {
    const again = await readAll(await renderMarketingKit(publishDirectory, 'publish', PUBLISH_NOW));
    expect(again).toEqual(published);
  });

  it('every rendered review sentence is short, and each file averages 16 words or fewer', () => {
    for (const [name, text] of review) {
      const body = text
        .split('\n\n')
        .filter((block) => !/^\[\^[a-z0-9-]+\]:/.test(block))
        .join('\n\n');
      const counts = toCheckableText(body).sentences.map((sentence) => wordCount(sentence.text));
      expect(Math.max(...counts), name).toBeLessThanOrEqual(MAX_WORDS_PER_SENTENCE);
      expect(
        counts.reduce((sum, words) => sum + words, 0) / counts.length,
        name,
      ).toBeLessThanOrEqual(MAX_MEAN_WORDS_PER_SENTENCE);
    }
  });

  it('no published line has a judgement word or a forbidden claim', () => {
    for (const [name, text] of published) {
      expect(toCheckableText(text).allLines.filter(isFlagged), name).toEqual([]);
    }
  });

  it('names only the published address, the Statehouse, the site and the repository', () => {
    for (const [name, text] of [...review, ...published]) {
      const body = text
        .split('\n')
        .filter((line) => !/^\[\^[a-z0-9-]+\]:/.test(line))
        .join('\n');
      const emails = body.match(/[^\s@()]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi) ?? [];
      expect(
        emails.filter((email) => email !== CORRECTIONS_EMAIL_ADDRESS),
        name,
      ).toEqual([]);
      expect(body.replaceAll(EXAMPLE_ADDRESS, ''), name).not.toMatch(
        /\b\d+ (?:[NSEW]\.? )?[A-Z][a-z]+ (?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Ct|Court|Blvd)\b/,
      );
      expect(body.replaceAll(REPOSITORY_ADDRESS, ''), name).not.toMatch(
        /just_us|lawmaker|plain-english|justus\.|just-us\.(?!fyi)/i,
      );
    }
  });
});

describe('the publish gate', () => {
  const figures = {
    ...readKitFigures(),
    reading: { takenOn: PUBLISH_DAY, environment: 'production' as const, digestSignupOpen: false },
  };
  const sources: Readonly<Record<string, MarketingSource>> = {
    tally: { factBaseSection: '§6', evidence: { kind: 'figures' } },
  };
  const problemKinds = (template: string, today = PUBLISH_DAY): readonly string[] => {
    const rendered = renderTemplate({
      template,
      figures,
      contact: CORRECTIONS_EMAIL_ADDRESS,
      mode: 'publish',
      today,
      sources,
    });
    return rendered.ok ? [] : rendered.error.map(({ kind }) => kind);
  };

  it.each([
    '{{figures.counts.nope}}',
    '{{figures}}',
    '{{ contact }}',
    '{{Quote}}',
    '{{figures.reading.environment}}',
    '{{figures.__proto__}}',
  ])('refuses the token %s', (token) => {
    expect(problemKinds(`${token}[^tally]`)).toContain('unknown-token');
  });

  it.each(['constructor', 'tostring', 'purpose-2'])('refuses the unregistered mark %s', (id) => {
    expect(problemKinds(`Text.[^${id}]`)).toEqual(['unknown-source']);
  });

  it.each(['2027-01-04', '2027-01-06'])(
    'refuses a reading that is not from today (%s)',
    (today) => {
      expect(problemKinds('Text.[^tally]', today)).toEqual(['reading-not-publishable']);
    },
  );

  it('a figures file with a missing key is refused by name', async () => {
    const directory = await copyOfKit();
    const { counts, ...rest } = readKitFigures();
    const { bills: _omitted, ...fewerCounts } = counts;
    await writeFile(
      join(directory, FIGURES_FILE_NAME),
      JSON.stringify({ ...rest, counts: fewerCounts }),
    );
    await expect(renderMarketingKit(directory, 'review', PUBLISH_NOW)).rejects.toThrow(
      /counts\.bills/,
    );
  });

  it('an unknown argument exits with code 1 and prints the usage line', () => {
    const script = fileURLToPath(new URL('../render-marketing.ts', import.meta.url));
    const run = spawnSync(
      process.execPath,
      ['--conditions=development', '--import', 'tsx', script, '--force'],
      { encoding: 'utf8' },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('usage: just marketing [--publish]');
  });
});

describe('a judging word cannot hide in Markdown (AC2)', () => {
  it.each([
    ['link text', '[best](https://just-us.fyi)'],
    ['link title', '[here](https://just-us.fyi "best")'],
    ['image alt', '![best](https://just-us.fyi/a.png)'],
    ['one-line comment', 'Text <!-- best --> here.'],
    ['multi-line comment', '<!--\nbest\n-->'],
    ['inline HTML', 'A <span title="best">page</span>.'],
    ['footnote definition', '[^purpose]: the best'],
    ['table cell', '| a |\n| - |\n| best |'],
    ['code span', 'A `best` page.'],
    ['reference link', '[here][r]\n\n[r]: https://just-us.fyi "best"'],
    ['heading', '### The best'],
    ['blockquote', '> best'],
    ['quote in a list', '- > best'],
    ['nested list', '- a\n  - best'],
    ['split by strong', 'The be**st** page.'],
    ['split by a link', 'The be[s](https://just-us.fyi)t page.'],
    ['smart quotes', 'The “best” page.'],
  ])('%s', (_name, markdown) => {
    expect(isStopped(markdown)).toBe(true);
  });

  // Each of these reads as the judging word once the Markdown is displayed or pasted.
  it.each([
    ['numeric HTML entity', 'A rad&#105;cal bill.'],
    ['named HTML entity', 'A rad&shy;ical bill.'],
    ['zero-width space', 'A rad\u200Bical bill.'],
    ['soft hyphen', 'A rad\u00ADical bill.'],
    ['backslash escape', 'A pro\\-life bill.'],
    ['backslash escape in a claim', 'Real\\-time votes.'],
  ])('%s', (_name, markdown) => {
    expect(isStopped(markdown)).toBe(true);
  });
});

describe('an unsourced sentence cannot borrow the next one’s mark (AC1)', () => {
  it.each([
    'It is free (and open.) The site has no errors.[^purpose]',
    'It is called ‘free.’ The site has no errors.[^purpose]',
    'It covers the U.S. The site has no errors.[^purpose]',
  ])('%s', (markdown) => {
    expect(toCheckableText(markdown).sentences).toHaveLength(2);
  });
});

describe('new phrasings of forbidden claims', () => {
  it.each([
    [1, 'Plain-language summaries.'],
    [1, 'Artificial intelligence writes summaries.'],
    [1, 'It tells you what each bill means.'],
    [2, 'Every Indiana bill has a summary.'],
    [4, 'The code is not published yet.'],
    [4, "The source code isn't available."],
    [4, 'The repository is still private.'],
    [4, 'The code will be made public later.'],
    [7, 'No logs are kept.'],
    [7, "It doesn't log anything."],
    [7, 'It collects nothing.'],
    [9, 'H.R. 1 passed.'],
    [9, 'H.B. 1001 passed.'],
    [9, 'House Bill 1001 passed.'],
    [9, 'The republican majority voted.'],
    [9, 'It is impartial.'],
    [11, 'The official Indiana website.'],
    [11, 'The League recommends it.'],
    [18, 'Ten thousand users.'],
  ])('rule %i catches "%s"', (ruleId, sentence) => {
    expect(findForbiddenClaims(sentence).map((finding) => finding.ruleId)).toContain(ruleId);
  });
});
