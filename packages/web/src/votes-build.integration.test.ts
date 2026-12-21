/**
 * Vote pages end to end (M2-08 §8.2): `astro build` as a child process against the test database,
 * seeded with M2-05's read-model scenario, through a read-only login role of this suite's own. Every
 * live vote is emitted at its votePath with the expected caption, the removed vote emits nothing,
 * and the whole output passes html-validate, the dist audit and the weight budgets.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { seedAll } from '@just-us/db';
import { truncateAllTables, useFreshTestDatabase } from '@just-us/db/testing';
import { type ConfigData, HtmlValidate } from 'html-validate';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditBuiltSite, formatAuditFailures } from '../scripts/audit-dist.js';
import { type BuiltSite, listBuiltPages, readBuiltSite, readText } from '../scripts/built-site.js';
import { checkPageWeights } from '../scripts/check-page-weight.js';
import type { WebLoginRoleCredentials } from '../scripts/web-login-role.js';
import { PAGE_TYPES } from './server/page-types.js';
import { publishedLinkBuilders } from './server/published-link-builders.js';
import {
  insertReadModelScenario,
  SCENARIO_BILL_ROUTE_KEYS,
  SCENARIO_LEGISLATOR_SLUGS,
} from './testing/read-model-scenario.js';
import {
  describeTableReflowFailures,
  measureTableReflow,
} from './testing/table-reflow-in-browser.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
  perProcessTestWebLoginRole,
} from './testing/web-login-role-for-tests.js';

const execFileAsync = promisify(execFile);
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ASTRO_CLI = join(
  dirname(fileURLToPath(import.meta.resolve('astro/package.json'))),
  'bin',
  'astro.mjs',
);
const BUILD_TIMEOUT_MILLIS = 180_000;
/** Inside the package (git-ignored), so server chunks resolve third-party packages (M2-04). */
const INTEGRATION_BUILDS_DIRECTORY = join(WEB_PACKAGE_ROOT, '.integration-builds');

/** This suite's own login role, per process: roles are cluster-wide, so no other run shares it. */
const VOTE_BUILD_TEST_WEB_LOGIN_ROLE: WebLoginRoleCredentials = perProcessTestWebLoginRole(
  'justus_web_m2_08_integration',
  'integration-only-password-08b2',
);

/** The gate the build itself uses (live PAGE_TYPES). */
const BUILD_LINKS = publishedLinkBuilders();

/** The scenario's vote pages (SCENARIO_VOTE_KEYS) at their votePath. */
const BUILT_VOTE_PAGES = {
  house: 'votes/us/119/1/house/17/index.html',
  senate: 'votes/us/119/2/senate/31/index.html',
  indianaSenate: 'votes/in/2026/senate/40/index.html',
  removed: 'votes/in/2026/house/5/index.html',
} as const;

async function validateHtml(site: BuiltSite): Promise<readonly string[]> {
  const config = JSON.parse(
    await readFile(join(WEB_PACKAGE_ROOT, '.htmlvalidate.json'), 'utf8'),
  ) as ConfigData;
  const validator = new HtmlValidate({ ...config, root: true });
  const reports = await Promise.all(
    listBuiltPages(site).map(async (page) => ({
      page: page.relativePath,
      report: await validator.validateString(page.html, page.relativePath),
    })),
  );
  return reports.flatMap(({ page, report }) =>
    report.results.flatMap((result) =>
      result.messages.map((message) => `${page}: ${message.ruleId} ${message.message}`),
    ),
  );
}

function documentOf(site: BuiltSite, relativePath: string): Document {
  const html = readText(site, relativePath);
  if (html === undefined) {
    throw new Error(`${relativePath} was not built`);
  }
  return new JSDOM(html).window.document;
}

function textOf(document: Document, selector: string): string {
  return (document.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe('vote pages build from the database (M2-08)', () => {
  // Its own throwaway database, no shared lock: this suite runs real builds (M2-19).
  const testDatabase = useFreshTestDatabase();
  let outDirectory = '';
  let site: BuiltSite;
  let liveVoteCount = 0;

  beforeAll(async () => {
    // useFreshTestDatabase truncates before each test, not before beforeAll; the database is new,
    // so this only keeps beforeAll independent of that.
    await truncateAllTables(testDatabase.db);
    await seedAll(testDatabase.db);
    await insertReadModelScenario(testDatabase.db);
    const { rows } = await testDatabase.pool.query<{ live: string }>(
      'select count(*)::text as live from votes where removed_at is null',
    );
    liveVoteCount = Number(rows[0]?.live);
    const webDatabaseUrl = await createTestWebLoginRole(
      testDatabase.pool,
      testDatabase.connectionString,
      VOTE_BUILD_TEST_WEB_LOGIN_ROLE,
    );
    await mkdir(INTEGRATION_BUILDS_DIRECTORY, { recursive: true });
    outDirectory = await mkdtemp(join(INTEGRATION_BUILDS_DIRECTORY, 'votes-'));
    await execFileAsync(process.execPath, [ASTRO_CLI, 'build', '--outDir', outDirectory], {
      cwd: WEB_PACKAGE_ROOT,
      timeout: BUILD_TIMEOUT_MILLIS,
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: process.env['HOME'] ?? '',
        ASTRO_TELEMETRY_DISABLED: '1',
        WEB_DATABASE_URL: webDatabaseUrl,
      },
    });
    site = await readBuiltSite(join(outDirectory, 'client'));
  }, BUILD_TIMEOUT_MILLIS);

  afterAll(async () => {
    if (outDirectory !== '') {
      await rm(outDirectory, { recursive: true, force: true });
    }
    await dropTestWebLoginRole(testDatabase.pool, VOTE_BUILD_TEST_WEB_LOGIN_ROLE);
  });

  it('emits one page per live vote and none for the removed vote', () => {
    const votePages = listBuiltPages(site)
      .map((page) => page.relativePath)
      .filter((path) => path.startsWith('votes/'))
      .sort();
    expect(votePages).toEqual(
      [BUILT_VOTE_PAGES.house, BUILT_VOTE_PAGES.indianaSenate, BUILT_VOTE_PAGES.senate].sort(),
    );
    expect(readText(site, BUILT_VOTE_PAGES.removed)).toBeUndefined();
    // Counted by SQL, not by the scenario's constants (folded in from the tester's attack file).
    expect(votePages).toHaveLength(liveVoteCount);
  });

  it('passes the dist audit, the weight budgets and html-validate', async () => {
    const auditFailures = auditBuiltSite(site, PAGE_TYPES);
    expect(auditFailures, formatAuditFailures(auditFailures)).toEqual([]);
    expect(checkPageWeights(site, PAGE_TYPES).failures).toEqual([]);
    expect(await validateHtml(site)).toEqual([]);
  });

  it('House vote: Indiana-only caption, chamber-wide totals, an unresolved voter printed unlinked', () => {
    const document = documentOf(site, BUILT_VOTE_PAGES.house);
    expect(textOf(document, 'h1')).toBe('On Passage: H.R. 5');
    expect(textOf(document, 'caption')).toBe("Indiana's 2 U.S. House members: 2 yes");
    expect(textOf(document, '.vote-totals')).toContain('430');
    const rows = [...document.querySelectorAll('tbody th')];
    expect(rows.map((cell) => cell.textContent?.trim())).toEqual([
      'Test Representative CD-07',
      'Unresolved',
    ]);
    // The build links through the live gate: the matched member links to their exact
    // legislatorPath once legislator pages are built, and is plain text before; the unresolved
    // voter never links. (Both gate states over every fixture: vote.a11y.test.ts.)
    const expectedHref = BUILD_LINKS.legislatorHref(
      SCENARIO_LEGISLATOR_SLUGS.federalRepresentative,
    );
    expect(rows[0]?.querySelector('a')?.getAttribute('href') ?? null).toBe(expectedHref);
    expect(rows[1]?.querySelector('a')).toBeNull();
    expect(document.querySelector('main a[href^="/bills/"]')?.getAttribute('href') ?? null).toBe(
      BUILD_LINKS.billHref(SCENARIO_BILL_ROUTE_KEYS.federalHouseBill),
    );
    expect(document.body.textContent).toContain('Names without a link are printed as they appear');
  });

  it('Senate vote: tie-break sentence, en bloc document list, no District column', () => {
    const document = documentOf(site, BUILT_VOTE_PAGES.senate);
    expect(document.body.textContent).toContain(
      'The vote was tied. The Vice President of the United States broke the tie by voting yes.',
    );
    expect(document.querySelectorAll('ul.vote-documents li')).toHaveLength(3);
    expect([...document.querySelectorAll('thead th')].map((cell) => cell.textContent)).toEqual([
      'Name',
      'Vote',
      'Party',
    ]);
  });

  it('Indiana Senate vote: the member seated in the House is printed by name, and the counts fall back', () => {
    const document = documentOf(site, BUILT_VOTE_PAGES.indianaSenate);
    expect(textOf(document, 'h1')).toBe('HB 1001 - Third Reading');
    expect(textOf(document, 'caption')).toBe(
      '4 members of the Indiana Senate: 2 yes, 1 no, 1 excused',
    );
    const rowHeaders = [...document.querySelectorAll('tbody th')].map((cell) =>
      cell.textContent?.trim(),
    );
    expect(rowHeaders).toContain('Representative');
    expect(rowHeaders).not.toContain('Test State Representative HD-97');
    // The guard's printed name never links, whatever the gate.
    const printed = [...document.querySelectorAll('tbody th')].find(
      (cell) => cell.textContent?.trim() === 'Representative',
    );
    expect(printed?.querySelector('a')).toBeNull();
    // Stored counts (3 yes, 1 no, 1 not voting) disagree with the live positions: shown as stored.
    expect(textOf(document, '.vote-totals')).toContain('Did not vote (includes excused)');
  });
  it('fits every positions table in a 320 px viewport without sideways scrolling or a name broken mid-word (1.4.10)', async () => {
    const urlPaths = listBuiltPages(site)
      .map((page) => page.relativePath)
      .filter((path) => path.startsWith('votes/'))
      .map((path) => `/${path.replace(/\/index\.html$/, '')}`);
    const measurements = await measureTableReflow(join(outDirectory, 'client'), urlPaths);
    expect(measurements.every((measurement) => measurement.regions.length === 1)).toBe(true);
    // M2-18: no word of any row header (a member's name) spans two line boxes.
    expect(measurements.flatMap((measurement) => measurement.splitRowHeaderWords)).toEqual([]);
    expect(describeTableReflowFailures(measurements)).toEqual([]);
  });
});
