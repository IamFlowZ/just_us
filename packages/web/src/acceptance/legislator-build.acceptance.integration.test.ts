/**
 * Independent M2-06 build tests against real Postgres and real `astro build` child processes:
 * one page per legislators row (including awkward names), titles within html-validate's limit on
 * every built page, zero scripts and budgets on legislator pages, and a stored-data error that
 * stops the build before anything is written while the error code stays visible in Astro's output.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { legislators, seedAll } from '@just-us/db';
import { insertTestLegislator, insertTestTerm, useFreshTestDatabase } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { type ConfigData, HtmlValidate } from 'html-validate';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listBuiltPages, readBuiltSite, readText } from '../../scripts/built-site.js';
import { checkPageWeights, measurePageWeight } from '../../scripts/check-page-weight.js';
import { MAX_DOCUMENT_TITLE_CHARACTERS } from '../server/document-title.js';
import { SEAT_DATE_NOTE } from '../server/legislator-copy.js';
import { BYTES_PER_KIBIBYTE, PAGE_TYPES } from '../server/page-types.js';
import { LEGISLATOR_BUILT_PATH_PATTERN } from '../server/route-patterns.js';
import {
  insertReadModelScenario,
  SCENARIO_LEGISLATOR_SLUGS,
} from '../testing/read-model-scenario.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
} from '../testing/web-login-role-for-tests.js';

/** True when the text has no lone surrogate (so it encodes to valid UTF-8). */
const isWellFormedText = (text: string): boolean =>
  !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

const execFileAsync = promisify(execFile);
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ASTRO_CLI = join(
  dirname(fileURLToPath(import.meta.resolve('astro/package.json'))),
  'bin',
  'astro.mjs',
);
const BUILDS = join(WEB_PACKAGE_ROOT, '.integration-builds');
const BUILD_TIMEOUT_MILLIS = 180_000;
const MAX_LEGISLATOR_DOCUMENT_KIBIBYTES = 60;
const MAX_FONT_KIBIBYTES = 40;

interface BuildResult {
  readonly exitCode: number;
  readonly output: string;
  readonly outDirectory: string;
}

describe('M2-06 build attacks (real astro build, real Postgres)', () => {
  // Its own throwaway database, no shared lock: this suite runs real builds (M2-19).
  const testDatabase = useFreshTestDatabase();
  const directories: string[] = [];
  let webUrl = '';

  beforeAll(async () => {
    webUrl = await createTestWebLoginRole(testDatabase.pool, testDatabase.connectionString);
  }, 120_000);

  /** Tables are truncated before every test, so each test seeds its own world. */
  async function seedWorld(): Promise<void> {
    await seedAll(testDatabase.db);
    await insertReadModelScenario(testDatabase.db);
  }

  afterAll(async () => {
    await Promise.all(directories.map((path) => rm(path, { recursive: true, force: true })));
    await dropTestWebLoginRole(testDatabase.pool);
  });

  async function build(databaseUrl: string = webUrl): Promise<BuildResult> {
    await mkdir(BUILDS, { recursive: true });
    const outDirectory = await mkdtemp(join(BUILDS, 'm2-06-'));
    directories.push(outDirectory);
    try {
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        [ASTRO_CLI, 'build', '--outDir', outDirectory],
        {
          cwd: WEB_PACKAGE_ROOT,
          timeout: BUILD_TIMEOUT_MILLIS,
          env: {
            PATH: process.env['PATH'] ?? '',
            HOME: process.env['HOME'] ?? '',
            ASTRO_TELEMETRY_DISABLED: '1',
            WEB_DATABASE_URL: databaseUrl,
          },
        },
      );
      return { exitCode: 0, output: `${stdout}\n${stderr}`, outDirectory };
    } catch (error) {
      const failure = error as { code?: number; stdout?: string; stderr?: string };
      return {
        exitCode: typeof failure.code === 'number' ? failure.code : 1,
        output: `${failure.stdout ?? ''}\n${failure.stderr ?? ''}`,
        outDirectory,
      };
    }
  }

  async function htmlFilesUnder(directory: string): Promise<readonly string[]> {
    try {
      const entries = await readdir(directory, { recursive: true });
      return entries.filter((entry) => entry.endsWith('.html'));
    } catch {
      return [];
    }
  }

  it(
    'builds one page per legislator row, awkward names included; every title fits; no scripts; budgets hold',
    async () => {
      await seedWorld();
      const awkward = [
        ['maria-jose', 'María José de la Concepción-Fernández y Rodríguez-Martínez III'],
        ['sean-obrien', "Seán Ó Briain-D'Angelo de los Ángeles Macías-Hernández de O'Connell Jr."],
        ['long-single-token', `${'Wolfeschlegelstein'.repeat(5)}`],
        ['ampersand', 'X <b>'],
        ['exact-fit', 'A'.repeat(MAX_DOCUMENT_TITLE_CHARACTERS - ' | just us'.length)],
        ['one-over', 'B'.repeat(MAX_DOCUMENT_TITLE_CHARACTERS - ' | just us'.length + 1)],
      ] as const;
      const districtRows = await testDatabase.pool.query<{ id: string }>(
        `select id from districts where code = 'IN-SD-30'`,
      );
      const districtId = districtRows.rows[0]?.id ?? '';
      expect(districtId).not.toBe('');
      for (const [slug, displayName] of awkward) {
        const id = await insertTestLegislator(testDatabase.db, {
          slug,
          displayName,
          level: 'state',
          party: 'Republican',
          source: 'openstates',
        });
        await insertTestTerm(testDatabase.db, {
          legislatorId: id,
          districtId,
          chamber: 'senate',
          startOn: '2024-11-06',
          party: 'Republican',
        });
      }
      const rowCount = await testDatabase.db.$count(legislators);
      const result = await build();
      expect(result.exitCode, result.output).toBe(0);

      const site = await readBuiltSite(join(result.outDirectory, 'client'));
      // Detail pages only: legislators/index.html is the index (M2-15).
      const legislatorPages = listBuiltPages(site).filter(({ relativePath }) =>
        LEGISLATOR_BUILT_PATH_PATTERN.test(relativePath),
      );
      expect(legislatorPages).toHaveLength(rowCount);

      const validator = new HtmlValidate({
        ...(JSON.parse(
          await readFile(join(WEB_PACKAGE_ROOT, '.htmlvalidate.json'), 'utf8'),
        ) as ConfigData),
        root: true,
      });
      const longTitlePages: string[] = [];
      for (const { relativePath, html } of listBuiltPages(site)) {
        const document = new JSDOM(html).window.document;
        expect(document.title.length, relativePath).toBeLessThanOrEqual(
          MAX_DOCUMENT_TITLE_CHARACTERS,
        );
        expect(isWellFormedText(document.title), relativePath).toBe(true);
        const report = await validator.validateString(html, relativePath);
        const messages = report.results.flatMap((entry) => entry.messages);
        for (const message of messages) {
          if (message.ruleId === 'long-title') longTitlePages.push(relativePath);
        }
        expect(
          messages
            .filter((message) => message.ruleId !== 'long-title')
            .map((message) => `${message.ruleId}: ${message.message}`),
          relativePath,
        ).toEqual([]);
        if (relativePath.startsWith('legislators/')) {
          expect(document.querySelectorAll('script'), relativePath).toHaveLength(0);
          expect(html, relativePath).not.toMatch(/<script|javascript:|\son[a-z]+=/i);
          expect(document.querySelectorAll('h1'), relativePath).toHaveLength(1);
        }
      }
      // html-validate counts the escaped title (O&#39;Brien is 8 characters): asserted after the other checks.
      const checkLongTitles = (): void =>
        expect(longTitlePages, 'html-validate long-title').toEqual([]);
      // Escaping: the markup in a name is text, never elements.
      const ampersand = new JSDOM(readText(site, 'legislators/ampersand/index.html') ?? '').window
        .document;
      expect(ampersand.querySelector('h1')?.textContent).toBe('X <b>');
      expect(ampersand.querySelectorAll('main b')).toHaveLength(0);
      // A name that fits as a title alone is kept whole in the heading and the title.
      const exact = new JSDOM(readText(site, 'legislators/exact-fit/index.html') ?? '').window
        .document;
      expect(exact.title).toBe(`${'A'.repeat(60)} | just us`);
      expect(exact.querySelector('h1')?.textContent).toBe('A'.repeat(60));
      const over = new JSDOM(readText(site, 'legislators/one-over/index.html') ?? '').window
        .document;
      expect(over.querySelector('h1')?.textContent).toBe('B'.repeat(61));
      expect(over.title.length).toBeLessThanOrEqual(70);
      // M2-21 decision (i): a published Indiana start keeps the "may have served longer" note.
      const publishedStart = new JSDOM(
        readText(site, `legislators/${SCENARIO_LEGISLATOR_SLUGS.stateSenator}/index.html`) ?? '',
      ).window.document;
      const seatSince = [...publishedStart.querySelectorAll('dt')].find(
        (term) => term.textContent?.trim() === 'In this seat since:',
      );
      expect(
        seatSince?.nextElementSibling?.querySelector('time')?.getAttribute('datetime'),
        'In this seat since',
      ).toBe('2022-11-09');
      // The note is the paragraph right after the details list that holds the seat date.
      expect(seatSince?.closest('dl')?.nextElementSibling?.textContent?.trim()).toBe(
        SEAT_DATE_NOTE,
      );

      // M2-21 tester: the same note on a derived Indiana start and on a federal member (every serving member).
      for (const [slug, isoDate] of [
        [SCENARIO_LEGISLATOR_SLUGS.stateRepresentative, '2024-11-06'],
        [SCENARIO_LEGISLATOR_SLUGS.federalRepresentative, '2025-01-03'],
        [SCENARIO_LEGISLATOR_SLUGS.federalSenator, '2025-01-03'],
        // M2-23: the 2023, 2025 and 2027 CD-04 terms chain on any build date (before 2027-01-03
        // the 119th serves, from then the 120th); the 2019 term lies past a gap and never joins.
        [SCENARIO_LEGISLATOR_SLUGS.reelectedFederalRepresentative, '2023-01-03'],
        // M2-23: a chamber mover whose House term ends the day before the Senate term: no chain.
        [SCENARIO_LEGISLATOR_SLUGS.closedThenOpenLegislator, '2022-11-09'],
      ] as const) {
        const page = new JSDOM(readText(site, `legislators/${slug}/index.html`) ?? '').window
          .document;
        const since = [...page.querySelectorAll('dt')].find(
          (term) => term.textContent?.trim() === 'In this seat since:',
        );
        expect(
          since?.nextElementSibling?.querySelector('time')?.getAttribute('datetime'),
          slug,
        ).toBe(isoDate);
        expect(since?.closest('dl')?.nextElementSibling?.textContent?.trim(), slug).toBe(
          SEAT_DATE_NOTE,
        );
      }

      const { failures } = checkPageWeights(site, PAGE_TYPES);
      expect(failures).toEqual([]);
      // checkPageWeights keeps only the heaviest page per type (M2-16), so each page is measured here.
      const legislatorWeights = listBuiltPages(site)
        .filter(({ relativePath }) => LEGISLATOR_BUILT_PATH_PATTERN.test(relativePath))
        .map(({ relativePath, html }) =>
          measurePageWeight(site, relativePath, html, 'legislator', PAGE_TYPES.legislator),
        );
      expect(legislatorWeights).toHaveLength(rowCount);
      for (const weight of legislatorWeights) {
        expect(weight.documentBytes, weight.relativePath).toBeLessThan(
          MAX_LEGISLATOR_DOCUMENT_KIBIBYTES * BYTES_PER_KIBIBYTE,
        );
        expect(weight.fontBytes, weight.relativePath).toBeLessThan(
          MAX_FONT_KIBIBYTES * BYTES_PER_KIBIBYTE,
        );
      }
      checkLongTitles();
    },
    BUILD_TIMEOUT_MILLIS * 2,
  );

  it(
    'a stored website that is not http(s) stops the build before any page is written, with its code and slug in the output',
    async () => {
      await seedWorld();
      await testDatabase.db
        .update(legislators)
        .set({ websiteUrl: 'javascript:alert(1)' })
        .where(eq(legislators.slug, 'test-former-member'));
      const result = await build();
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('WEB_STORED_DATA_INVALID');
      expect(result.output).toContain('test-former-member');
      expect(await htmlFilesUnder(result.outDirectory)).toEqual([]);
      await testDatabase.db
        .update(legislators)
        .set({ websiteUrl: null })
        .where(eq(legislators.slug, 'test-former-member'));
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'the owner login stops the build with WEB_DATABASE_ROLE_NOT_READ_ONLY visible, and nothing is written',
    async () => {
      await seedWorld();
      const result = await build(testDatabase.connectionString);
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('WEB_DATABASE_ROLE_NOT_READ_ONLY');
      expect(await htmlFilesUnder(result.outDirectory)).toEqual([]);
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'an unreachable database stops the build with WEB_DATABASE_UNAVAILABLE visible, never the password',
    async () => {
      await seedWorld();
      const result = await build('postgres://nobody:hunter2secret@127.0.0.1:1/justus');
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('WEB_DATABASE_UNAVAILABLE');
      expect(result.output).not.toContain('hunter2secret');
      expect(await htmlFilesUnder(result.outDirectory)).toEqual([]);
    },
    BUILD_TIMEOUT_MILLIS,
  );
});
