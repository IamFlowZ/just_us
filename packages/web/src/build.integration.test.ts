/**
 * The empty site end to end: `astro build` as a child process against the test database through a
 * read-only login role, then html-validate, the dist audit and the weight budgets over the output,
 * with no data, with one succeeded ingest run, and with the read-model scenario (one legislator page
 * per `legislators` row, M2-06). Also checks that no credential reaches dist/.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ingestRuns, legislators, seedAll } from '@just-us/db';
import { resolveTestDatabaseConnectionString, useTestDatabase } from '@just-us/db/testing';
import { type ConfigData, HtmlValidate } from 'html-validate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditBuiltSite, formatAuditFailures } from '../scripts/audit-dist.js';
import { listBuiltPages, readBuiltSite, readText } from '../scripts/built-site.js';
import { checkPageWeights } from '../scripts/check-page-weight.js';
import { classifyBuiltPage, PAGE_TYPES } from './server/page-types.js';
import {
  insertReadModelScenario,
  SCENARIO_LEGISLATOR_SLUGS,
} from './testing/read-model-scenario.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
  TEST_WEB_LOGIN_ROLE,
} from './testing/web-login-role-for-tests.js';

const execFileAsync = promisify(execFile);
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** astro's bin script (not in its package exports, so resolved from the installed package.json). */
const ASTRO_CLI = join(
  dirname(fileURLToPath(import.meta.resolve('astro/package.json'))),
  'bin',
  'astro.mjs',
);
const BUILD_TIMEOUT_MILLIS = 180_000;
/**
 * Builds go inside the package (git-ignored), not the system temp directory: the server chunks
 * import third-party packages, which resolve only from below the repository's node_modules.
 */
const INTEGRATION_BUILDS_DIRECTORY = join(WEB_PACKAGE_ROOT, '.integration-builds');

async function buildInto(outDirectory: string, webDatabaseUrl: string): Promise<void> {
  await execFileAsync(process.execPath, [ASTRO_CLI, 'build', '--outDir', outDirectory], {
    cwd: WEB_PACKAGE_ROOT,
    timeout: BUILD_TIMEOUT_MILLIS,
    // Only what the build needs: no owner DATABASE_URL reaches it.
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      ASTRO_TELEMETRY_DISABLED: '1',
      WEB_DATABASE_URL: webDatabaseUrl,
    },
  });
}

async function validateHtml(clientDirectory: string): Promise<readonly string[]> {
  const config = JSON.parse(
    await readFile(join(WEB_PACKAGE_ROOT, '.htmlvalidate.json'), 'utf8'),
  ) as ConfigData;
  const validator = new HtmlValidate({ ...config, root: true });
  const site = await readBuiltSite(clientDirectory);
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

describe('the built site passes every web check (M2-04)', () => {
  const testDatabase = useTestDatabase();
  const outDirectories: string[] = [];
  let webDatabaseUrl = '';

  beforeAll(async () => {
    webDatabaseUrl = await createTestWebLoginRole(
      testDatabase.pool,
      resolveTestDatabaseConnectionString(),
    );
  });

  afterAll(async () => {
    await Promise.all(outDirectories.map((path) => rm(path, { recursive: true, force: true })));
    await dropTestWebLoginRole(testDatabase.pool);
  });

  async function buildAndCheck() {
    await mkdir(INTEGRATION_BUILDS_DIRECTORY, { recursive: true });
    const outDirectory = await mkdtemp(join(INTEGRATION_BUILDS_DIRECTORY, 'build-'));
    outDirectories.push(outDirectory);
    await buildInto(outDirectory, webDatabaseUrl);
    const clientDirectory = join(outDirectory, 'client');
    const site = await readBuiltSite(clientDirectory);
    const auditFailures = auditBuiltSite(site, PAGE_TYPES);
    expect(auditFailures, formatAuditFailures(auditFailures)).toEqual([]);
    expect(checkPageWeights(site, PAGE_TYPES).failures).toEqual([]);
    expect(await validateHtml(clientDirectory)).toEqual([]);
    return { outDirectory, site };
  }

  it(
    'with no data: the home page says nothing has been loaded',
    async () => {
      const { site } = await buildAndCheck();
      const home = readText(site, 'index.html') ?? '';
      expect(home).toMatch(/^<!DOCTYPE html>/);
      expect(home).toContain('We have not loaded any data yet.');
      expect(readText(site, '404.html')).toContain('We could not find that page');
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'with one succeeded run: the home page names its date, and no credential reaches dist/',
    async () => {
      await testDatabase.db.insert(ingestRuns).values({
        source: 'openstates',
        scope: 'indiana:bills:2026',
        status: 'succeeded',
        finishedAt: new Date('2026-11-15T14:30:00.000Z'),
      });
      const { outDirectory, site } = await buildAndCheck();
      expect(readText(site, 'index.html')).toMatch(
        /Data last updated\s+<time datetime="2026-11-15T14:30:00\.000Z">November 15, 2026<\/time>\./,
      );
      const everyFile = await readBuiltSite(outDirectory);
      for (const path of everyFile.files.keys()) {
        const text = readText(everyFile, path) ?? '';
        expect(text, path).not.toContain(TEST_WEB_LOGIN_ROLE.password);
        expect(text, path).not.toMatch(/postgres(ql)?:\/\/[^\s'"`]*@/);
      }
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'with the read-model scenario: one legislator page per legislators row, every status rendered',
    async () => {
      await seedAll(testDatabase.db);
      await insertReadModelScenario(testDatabase.db);
      const legislatorCount = await testDatabase.db.$count(legislators);
      const { site } = await buildAndCheck();
      const legislatorPages = listBuiltPages(site).filter(
        ({ relativePath }) =>
          classifyBuiltPage(relativePath).kind === 'classified' &&
          relativePath.startsWith('legislators/'),
      );
      expect(legislatorPages.map(({ relativePath }) => relativePath).toSorted()).toEqual(
        Object.values(SCENARIO_LEGISLATOR_SLUGS)
          .toSorted()
          .map((slug) => `legislators/${slug}/index.html`),
      );
      expect(legislatorPages).toHaveLength(legislatorCount);

      const page = (slug: string): string => readText(site, `legislators/${slug}/index.html`) ?? '';
      const inactive = page(SCENARIO_LEGISLATOR_SLUGS.inactiveLegislator);
      expect(inactive).toMatch(/^<!DOCTYPE html>/);
      expect(inactive).toContain('Test Former Member is not in office now.');
      expect(page(SCENARIO_LEGISLATOR_SLUGS.removedTermLegislator)).toContain(
        'is not in office now.',
      );
      expect(page(SCENARIO_LEGISLATOR_SLUGS.closedThenOpenLegislator)).toContain(
        'Test Closed Then Open is the Indiana State Senator for Senate District 20.',
      );
      expect(page(SCENARIO_LEGISLATOR_SLUGS.federalSenator)).toContain(
        '<title>Test Senator Class I, U.S. Senator for Indiana | just us</title>',
      );
      // Bill and vote pages are not built yet, so their names are plain text (M2-06 §3.2).
      expect(page(SCENARIO_LEGISLATOR_SLUGS.federalRepresentative)).not.toMatch(
        /href="\/(bills|votes)\//,
      );
    },
    BUILD_TIMEOUT_MILLIS,
  );
});
