/**
 * Independent end-to-end tests for the bill page (M2-07): `astro build` against the test database as
 * the read-only web role, over a scenario this file adds to the shared one. Covers the neutrality
 * guard on built HTML (sentinels), stored-data and summary failures that must stop the build with a
 * stable code, page count, titles, whitespace in the compressed output, weight, and zero scripts.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { bills, seedAll } from '@just-us/db';
import {
  findSessionId,
  insertTestBill,
  insertTestSummary,
  replaceTestBillActions,
  replaceTestBillVersions,
  replaceTestSponsorships,
  useFreshTestDatabase,
} from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditBuiltSite, formatAuditFailures } from '../scripts/audit-dist.js';
import { listBuiltPages, readBuiltSite, readText } from '../scripts/built-site.js';
import { checkPageWeights } from '../scripts/check-page-weight.js';
import { PAGE_TYPES } from './server/page-types.js';
import { insertReadModelScenario, SCENARIO_BILL_SLUGS } from './testing/read-model-scenario.js';
import { loadBillPageFixture } from './testing/representative-bill-pages.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
  perProcessTestWebLoginRole,
  TEST_WEB_LOGIN_ROLE,
} from './testing/web-login-role-for-tests.js';

const execFileAsync = promisify(execFile);
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ASTRO_CLI = join(
  dirname(fileURLToPath(import.meta.resolve('astro/package.json'))),
  'bin',
  'astro.mjs',
);
const BUILD_TIMEOUT_MILLIS = 240_000;
const BUILDS_DIRECTORY = join(WEB_PACKAGE_ROOT, '.integration-builds');
const DETAIL_FETCHED_AT = new Date('2026-09-27T12:00:00.000Z');
const SENTINEL = 'ZZ-SENTINEL-NOT-OFFICIAL';
const MAX_ESCAPED_TITLE_CHARACTERS = 70;

interface BuildOutcome {
  readonly succeeded: boolean;
  readonly output: string;
  readonly outDirectory: string;
}

/**
 * This suite's own login role, named per process (as build.integration.test.ts does): roles are
 * cluster-wide, and the shared role name was dropped mid-build by the same suite in another worktree.
 */
const ACCEPTANCE_TEST_ROLE = perProcessTestWebLoginRole(
  'justus_web_bill_acceptance',
  TEST_WEB_LOGIN_ROLE.password,
);

describe('the bill page, built (M2-07 acceptance)', () => {
  /** [error class named in the log, whether its stable code is also in the log]. */
  const stableCodeSeenInLog: [string, boolean][] = [];
  // Its own throwaway database, no shared lock: this suite runs real builds (M2-19).
  const testDatabase = useFreshTestDatabase();
  const outDirectories: string[] = [];
  let webDatabaseUrl = '';

  beforeAll(async () => {
    webDatabaseUrl = await createTestWebLoginRole(
      testDatabase.pool,
      testDatabase.connectionString,
      ACCEPTANCE_TEST_ROLE,
    );
  });

  afterAll(async () => {
    await Promise.all(outDirectories.map((path) => rm(path, { recursive: true, force: true })));
    await dropTestWebLoginRole(testDatabase.pool, ACCEPTANCE_TEST_ROLE);
  });

  async function build(): Promise<BuildOutcome> {
    await mkdir(BUILDS_DIRECTORY, { recursive: true });
    const outDirectory = await mkdtemp(join(BUILDS_DIRECTORY, 'acceptance-'));
    outDirectories.push(outDirectory);
    try {
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        [ASTRO_CLI, 'build', '--outDir', outDirectory],
        {
          cwd: WEB_PACKAGE_ROOT,
          timeout: BUILD_TIMEOUT_MILLIS,
          maxBuffer: 64 * 1024 * 1024,
          env: {
            PATH: process.env['PATH'] ?? '',
            HOME: process.env['HOME'] ?? '',
            ASTRO_TELEMETRY_DISABLED: '1',
            WEB_DATABASE_URL: webDatabaseUrl,
          },
        },
      );
      return { succeeded: true, output: `${stdout}\n${stderr}`, outDirectory };
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string; message?: string };
      return {
        succeeded: false,
        output: `${failure.stdout ?? ''}\n${failure.stderr ?? ''}\n${failure.message ?? ''}`,
        outDirectory,
      };
    }
  }

  async function builtBillPagePaths(outDirectory: string): Promise<readonly string[]> {
    try {
      const site = await readBuiltSite(join(outDirectory, 'client'));
      return listBuiltPages(site)
        .map((page) => page.relativePath)
        .filter((path) => path.startsWith('bills/'));
    } catch {
      return [];
    }
  }

  async function rawOf(slug: string): Promise<unknown> {
    const [row] = await testDatabase.db
      .select({ raw: bills.raw })
      .from(bills)
      .where(eq(bills.slug, slug));
    return row?.raw;
  }

  interface BillSeed {
    readonly slug: string;
    readonly level: 'federal' | 'state';
    readonly number: number;
    readonly title?: string;
    readonly raw?: unknown;
    readonly detailFetched?: boolean;
  }
  async function insertBill(seed: BillSeed): Promise<string> {
    const federal = seed.level === 'federal';
    return insertTestBill(testDatabase.db, {
      sessionId: await findSessionId(testDatabase.db, seed.level, federal ? '119' : '2026'),
      level: seed.level,
      chamber: 'house',
      billType: federal ? 'hr' : 'hb',
      number: seed.number,
      identifier: federal ? `H.R. ${seed.number}` : `HB ${seed.number}`,
      slug: seed.slug,
      title: seed.title ?? `Acceptance bill ${seed.slug}`,
      introducedOn: '2025-02-03',
      latestActionOn: '2025-03-04',
      latestActionText: 'Referred to committee.',
      sourceUrl: federal ? 'https://www.congress.gov/bill/119th-congress/house-bill/1' : null,
      detailFetchedAt: seed.detailFetched === false ? null : DETAIL_FETCHED_AT,
      ...(seed.raw === undefined ? {} : { raw: seed.raw }),
    });
  }

  async function withVersions(billId: string, keys: readonly string[]) {
    const ids = await replaceTestBillVersions(
      testDatabase.db,
      billId,
      keys.map((sourceKey, index) => ({
        sourceKey,
        sequence: index + 1,
        name: `Version ${sourceKey}`,
        publishedOn: '2025-02-03',
      })),
    );
    return (key: string): string => {
      const id = ids.get(key);
      if (id === undefined) {
        throw new Error(`version ${key} missing`);
      }
      return id;
    };
  }

  async function seedBase(): Promise<{ readonly sponsorRaw: unknown }> {
    await seedAll(testDatabase.db);
    await insertReadModelScenario(testDatabase.db);
    return { sponsorRaw: await rawOf(SCENARIO_BILL_SLUGS.federalSenateBill) };
  }

  it(
    'builds the adversarial scenario: official text only, titles short, words not glued, weight and audit pass',
    async () => {
      const { sponsorRaw } = await seedBase();
      const crsStructured = { actionDate: '2025-06-01' };

      // Federal: two official CRS rows plus every kind of generated or marked row.
      const federalMatrix = await insertBill({
        slug: 'hr-9001-119',
        level: 'federal',
        number: 9001,
        raw: sponsorRaw,
      });
      const federalVersion = await withVersions(federalMatrix, [
        'v1',
        'v2',
        'v3',
        'v4',
        'v5',
        'v6',
        'v7',
      ]);
      const rows = [
        { key: 'v1', generator: 'crs', body: 'OFFICIAL-CRS-LATEST', date: '2025-06-01' },
        { key: 'v2', generator: 'crs', body: 'OFFICIAL-CRS-OLDER', date: '2025-01-01' },
        { key: 'v3', generator: 'llm', body: `${SENTINEL}-llm-model`, model: 'claude-test' },
        { key: 'v4', generator: 'llm', body: `${SENTINEL}-llm-bare` },
        { key: 'v5', generator: 'human', body: `${SENTINEL}-human-model`, model: 'person' },
        { key: 'v6', generator: 'human', body: `${SENTINEL}-human-bare` },
        {
          key: 'v7',
          generator: 'crs',
          body: `${SENTINEL}-crs-prompt`,
          promptVersion: 'p1',
          date: '2026-01-01',
        },
      ] as const;
      for (const row of rows) {
        await insertTestSummary(testDatabase.db, {
          billVersionId: federalVersion(row.key),
          generator: row.generator,
          headline: row.body.startsWith('OFFICIAL')
            ? 'Official stage'
            : `${SENTINEL}-headline-${row.key}`,
          bodyMarkdown: row.body,
          structured: 'date' in row ? { ...crsStructured, actionDate: row.date } : {},
          ...('model' in row ? { model: row.model } : {}),
          ...('promptVersion' in row ? { promptVersion: row.promptVersion } : {}),
        });
      }
      // A non-current generated row alongside the current official one.
      await insertTestSummary(testDatabase.db, {
        billVersionId: federalVersion('v1'),
        generator: 'llm',
        headline: SENTINEL,
        bodyMarkdown: `${SENTINEL}-noncurrent`,
        isCurrent: false,
        model: 'm',
      });

      // Indiana: lsa plus generated rows, and crs carrying a model.
      const indianaMatrix = await insertBill({
        slug: 'hb-9001-2026',
        level: 'state',
        number: 9001,
      });
      const indianaVersion = await withVersions(indianaMatrix, ['w1', 'w2', 'w3', 'w4', 'w5']);
      for (const row of [
        { key: 'w1', generator: 'lsa', body: 'OFFICIAL-LSA' },
        { key: 'w2', generator: 'llm', body: `${SENTINEL}-in-llm-model`, model: 'm' },
        { key: 'w3', generator: 'llm', body: `${SENTINEL}-in-llm-bare` },
        { key: 'w4', generator: 'human', body: `${SENTINEL}-in-human` },
        { key: 'w5', generator: 'crs', body: `${SENTINEL}-in-crs-model`, model: 'm' },
      ] as const) {
        await insertTestSummary(testDatabase.db, {
          billVersionId: indianaVersion(row.key),
          generator: row.generator,
          headline: row.body.startsWith('OFFICIAL')
            ? 'Official digest'
            : `${SENTINEL}-headline-${row.key}`,
          bodyMarkdown: row.body,
          ...('model' in row ? { model: row.model } : {}),
        });
      }

      // Markdown, hostile text and whitespace in the compressed output.
      const markdownBill = await insertBill({
        slug: 'hr-9003-119',
        level: 'federal',
        number: 9003,
        raw: sponsorRaw,
        title: 'Title with <b>markup</b> & "quotes"',
      });
      const markdownVersion = await withVersions(markdownBill, ['v1']);
      await insertTestSummary(testDatabase.db, {
        billVersionId: markdownVersion('v1'),
        generator: 'crs',
        headline: 'Passed <House>',
        bodyMarkdown:
          'Plain **bold** and *em* tail\r\nnext line <script>alert(1)</script>\r\n\r\nThen: one\r\n- item one\r\n  - nested two\r\n- item &amp; three **unclosed',
        structured: crsStructured,
      });

      // H.R. 1's recorded weight: its four CRS bodies (168 KB newest) and its actions.
      const hr1 = loadBillPageFixture('hr-1-119');
      const heavy = await insertBill({
        slug: 'hr-9002-119',
        level: 'federal',
        number: 9002,
        raw: sponsorRaw,
      });
      const heavyVersion = await withVersions(
        heavy,
        hr1.officialSummaryCandidates.map((_, index) => `h${index}`),
      );
      for (const [index, row] of hr1.officialSummaryCandidates.entries()) {
        await insertTestSummary(testDatabase.db, {
          billVersionId: heavyVersion(`h${index}`),
          generator: 'crs',
          headline: row.headline,
          bodyMarkdown: row.bodyMarkdown,
          structured: { actionDate: row.crsActionDate ?? '2025-01-01' },
        });
      }
      await replaceTestBillActions(
        testDatabase.db,
        heavy,
        hr1.actions.map((action) => ({
          sourceKey: `a${action.sequence}`,
          sequence: action.sequence,
          actedOn: action.actedOn,
          description: action.description,
          chamber: action.chamber,
          classification: action.classification,
        })),
      );
      await replaceTestSponsorships(testDatabase.db, heavy, []);

      const built = await build();
      expect(built.succeeded, built.output.slice(-3000)).toBe(true);
      const site = await readBuiltSite(join(built.outDirectory, 'client'));
      const paths = listBuiltPages(site)
        .map((page) => page.relativePath)
        .filter((path) => path.startsWith('bills/'));

      // Page count equals bills.
      const stored = await testDatabase.db.select({ slug: bills.slug }).from(bills);
      expect(paths).toHaveLength(stored.length);
      expect(new Set(paths).size).toBe(paths.length);

      // The audit, the weights and zero scripts, over everything built.
      const auditFailures = auditBuiltSite(site, PAGE_TYPES);
      expect(auditFailures, formatAuditFailures(auditFailures)).toEqual([]);
      expect(checkPageWeights(site, PAGE_TYPES).failures).toEqual([]);

      for (const path of paths) {
        const html = readText(site, path) ?? '';
        expect(html, path).not.toContain(SENTINEL);
        expect(html, path).not.toMatch(/<script/i);
        expect(html, path).not.toContain('api.govinfo.gov');
        const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '';
        expect(title.length, `${path}: ${title}`).toBeGreaterThan(0);
        expect(title.length, `${path}: ${title}`).toBeLessThan(MAX_ESCAPED_TITLE_CHARACTERS);
      }

      // Official rows reach the page; the older one is only counted.
      const federalHtml = readText(site, 'bills/us/119/hr/9001/index.html') ?? '';
      expect(federalHtml).toContain('OFFICIAL-CRS-LATEST');
      expect(federalHtml).not.toContain('OFFICIAL-CRS-OLDER');
      expect(federalHtml).toContain('has written 1 other summary of an earlier version');
      const indianaHtml = readText(site, 'bills/in/2026/hb/9001/index.html') ?? '';
      expect(indianaHtml).toContain('OFFICIAL-LSA');

      // Markdown: escaped, balanced, and no glued words in the compressed build.
      const markdownHtml = readText(site, 'bills/us/119/hr/9003/index.html') ?? '';
      expect(markdownHtml).toContain('Plain <strong>bold</strong> and <em>em</em> tail<br');
      expect(markdownHtml).toContain('next line &lt;script&gt;alert(1)&lt;/script&gt;');
      expect(markdownHtml).toContain('Title with &lt;b&gt;markup&lt;/b&gt; &amp;');
      expect(markdownHtml).not.toContain('\r');
      expect(markdownHtml).not.toContain('<script');
      expect(markdownHtml).toContain('item &amp; three unclosed');
      const document = new JSDOM(markdownHtml).window.document;
      expect(document.querySelector('main p.text-xl')?.textContent).toBe(
        'Title with <b>markup</b> & "quotes"',
      );
      expect(document.querySelector('main b')).toBeNull();
      const summary = document.getElementById('official-summary-heading')?.closest('section');
      expect(
        [...(summary?.querySelectorAll('li') ?? [])].map((item) => item.textContent?.trim()),
      ).toEqual(['item one', 'nested two', 'item & three unclosed']);
      const text = (selector: string): string =>
        (document.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
      // Sentences made of text and inline elements keep their spaces after whitespace compression.
      expect(text('main')).toMatch(/introduced February 3, 2025\. Official page on congress\.gov/);
      expect(text('main')).toMatch(/Latest action \(March 4, 2025\): Referred to committee\./);
      expect(text('#sponsors-heading ~ dl')).toMatch(/Sponsor .+ \(.*\) Cosponsors/);

      // The heaviest page stays under its budget and carries the whole 168 KB body.
      const heavyHtml = readText(site, 'bills/us/119/hr/9002/index.html') ?? '';
      expect(heavyHtml.length).toBeGreaterThan(160_000);
      expect(heavyHtml).toContain('has written 3 other summaries of earlier versions');
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'a federal bill with an lsa row stops the build with WEB_UNOFFICIAL_SUMMARY',
    async () => {
      await seedBase();
      const bill = await insertBill({
        slug: 'hr-9101-119',
        level: 'federal',
        number: 9101,
        raw: await rawOf(SCENARIO_BILL_SLUGS.federalSenateBill),
      });
      const version = await withVersions(bill, ['v1']);
      await insertTestSummary(testDatabase.db, {
        billVersionId: version('v1'),
        generator: 'lsa',
        headline: 'Wrong level',
        bodyMarkdown: `${SENTINEL}-lsa-on-federal`,
      });
      const built = await build();
      expect(built.succeeded).toBe(false);
      expect(built.output).toContain('WebUnofficialSummaryError');
      stableCodeSeenInLog.push([
        'WebUnofficialSummaryError',
        built.output.includes('WEB_UNOFFICIAL_SUMMARY'),
      ]);
      expect(built.output).not.toContain(SENTINEL);
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'an Indiana bill with a crs row stops the build with WEB_UNOFFICIAL_SUMMARY',
    async () => {
      await seedBase();
      const bill = await insertBill({ slug: 'hb-9102-2026', level: 'state', number: 9102 });
      const version = await withVersions(bill, ['w1']);
      await insertTestSummary(testDatabase.db, {
        billVersionId: version('w1'),
        generator: 'crs',
        headline: 'Wrong level',
        bodyMarkdown: `${SENTINEL}-crs-on-indiana`,
        structured: { actionDate: '2025-06-01' },
      });
      const built = await build();
      expect(built.succeeded).toBe(false);
      expect(built.output).toContain('WebUnofficialSummaryError');
      stableCodeSeenInLog.push([
        'WebUnofficialSummaryError',
        built.output.includes('WEB_UNOFFICIAL_SUMMARY'),
      ]);
      expect(built.output).not.toContain(SENTINEL);
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'two current lsa digests on one Indiana bill stop the build with WEB_SUMMARY_INVARIANT',
    async () => {
      await seedBase();
      const bill = await insertBill({ slug: 'hb-9103-2026', level: 'state', number: 9103 });
      const version = await withVersions(bill, ['w1', 'w2']);
      for (const key of ['w1', 'w2']) {
        await insertTestSummary(testDatabase.db, {
          billVersionId: version(key),
          generator: 'lsa',
          headline: 'Digest',
          bodyMarkdown: `digest ${key}`,
        });
      }
      const built = await build();
      expect(built.succeeded).toBe(false);
      expect(built.output).toContain('WebSummaryInvariantError');
      stableCodeSeenInLog.push([
        'WebSummaryInvariantError',
        built.output.includes('WEB_SUMMARY_INVARIANT'),
      ]);
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'an unknown sponsorship role stops the build before any bill page with WEB_STORED_DATA_INVALID',
    async () => {
      await seedBase();
      const bill = await insertBill({ slug: 'hb-9104-2026', level: 'state', number: 9104 });
      await replaceTestSponsorships(testDatabase.db, bill, [
        {
          sourceKey: 'odd',
          legislatorId: null,
          sponsorName: 'Odd Role',
          role: 'frobnicator',
          isPrimary: false,
        },
      ]);
      const built = await build();
      expect(built.succeeded).toBe(false);
      expect(built.output).toContain('WEB_STORED_DATA_INVALID');
      expect(await builtBillPagePaths(built.outDirectory)).toEqual([]);
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'a fetched federal bill whose stored sponsor is malformed stops the build with WEB_STORED_DATA_INVALID',
    async () => {
      await seedBase();
      await insertBill({
        slug: 'hr-9105-119',
        level: 'federal',
        number: 9105,
        raw: { sponsors: [{ bioguideId: 42 }] },
      });
      const built = await build();
      expect(built.succeeded).toBe(false);
      expect(built.output).toContain('WEB_STORED_DATA_INVALID');
      expect(await builtBillPagePaths(built.outDirectory)).toEqual([]);
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'a fetched federal bill with no stored sponsor at all stops the build with WEB_STORED_DATA_INVALID, not a page',
    async () => {
      await seedBase();
      await insertBill({
        slug: 'hr-9106-119',
        level: 'federal',
        number: 9106,
        raw: { cosponsors: { count: 3 } },
      });
      const built = await build();
      expect(built.succeeded).toBe(false);
      expect(built.output).toContain('WEB_STORED_DATA_INVALID');
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'a bill discovered from a listing (detail pending) builds, and says the sponsor details are not loaded',
    async () => {
      await seedBase();
      const built = await build();
      expect(built.succeeded, built.output.slice(-2000)).toBe(true);
      const site = await readBuiltSite(join(built.outDirectory, 'client'));
      const html = readText(site, 'bills/us/119/s/3257/index.html') ?? '';
      expect(html).toContain('Sponsor details not loaded yet.');
      expect(html).not.toMatch(/No cosponsors|\b0 cosponsors/);
      const files = await readdir(join(built.outDirectory, 'client'));
      expect(files).toContain('bills');
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it('operators can grep the build log for the stable code of a summary failure (M2-04 rule)', () => {
    // Runs after the failing builds above; each logged a class name, and its code must be there too.
    expect(stableCodeSeenInLog.length).toBeGreaterThan(0);
    for (const [className, hasCode] of stableCodeSeenInLog) {
      expect(hasCode, `${className} failed the build but the log has no WEB_ code`).toBe(true);
    }
  });
});
