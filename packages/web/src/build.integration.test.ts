/**
 * The empty site end to end: `astro build` as a child process against the test database through a
 * read-only login role, then html-validate, the dist audit and the weight budgets over the output,
 * with no data, with one succeeded ingest run, and with the read-model scenario (one legislator page
 * per `legislators` row, M2-06; one bill page per `bills` row, M2-07). Also checks that no
 * credential reaches dist/, and that the legislators index and the sitemap list exactly the built
 * pages (M2-15), and that every page type carries its link-preview tags and image (M2-29).
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { bills, ingestRuns, legislators, notRemoved, seedAll, votes } from '@just-us/db';
import { resolveTestDatabaseConnectionString, useFreshTestDatabase } from '@just-us/db/testing';
import { type ConfigData, HtmlValidate } from 'html-validate';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditBuiltSite, formatAuditFailures } from '../scripts/audit-dist.js';
import {
  type BuiltSite,
  listBuiltPagePaths,
  listBuiltPages,
  readBuiltSite,
  readText,
} from '../scripts/built-site.js';
import { checkPageWeights } from '../scripts/check-page-weight.js';
import { checkShareAssets, formatShareAssetFailures } from '../scripts/check-share-assets.js';
import {
  checkSitemap,
  formatSitemapFailures,
  type SitemapReport,
} from '../scripts/check-sitemap.js';
import { PLACEHOLDER_MARKER } from './server/methodology/methodology-placeholders.js';
import { POLICY_DOCUMENTS } from './server/methodology/policy-documents.js';
import { classifyBuiltPage, PAGE_TYPE_NAMES, PAGE_TYPES } from './server/page-types.js';
import { publishedLinkBuilders } from './server/published-link-builders.js';
import type { VoteRouteKey } from './server/read-models/route-keys.js';
import { shareImagePath } from './server/share/share-cards.js';
import { UNSET_SITE_ORIGIN } from './server/site-origin.js';
import { SITEMAP_GROUP_OF_PAGE_TYPE } from './server/sitemap/sitemap-groups.js';
import { STATIC_SITEMAP_PATHS } from './server/sitemap/sitemap-paths.js';
import {
  insertReadModelScenario,
  SCENARIO_BILL_ROUTE_KEYS,
  SCENARIO_LEGISLATOR_SLUGS,
} from './testing/read-model-scenario.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
  perProcessTestWebLoginRole,
  TEST_WEB_LOGIN_ROLE,
} from './testing/web-login-role-for-tests.js';

/**
 * This suite's own login role, named per process: roles are cluster-wide, and the same file running
 * in another worktree drops its role in afterAll, which failed this build mid-run (2026-12-20).
 */
const BUILD_TEST_ROLE = perProcessTestWebLoginRole(
  'justus_web_build',
  TEST_WEB_LOGIN_ROLE.password,
);

const execFileAsync = promisify(execFile);
/** The scenario's House vote (SCENARIO_VOTE_KEYS.houseVote), on which the federal representative voted. */
const SCENARIO_HOUSE_VOTE_ROUTE_KEY: VoteRouteKey = {
  level: 'federal',
  chamber: 'house',
  sessionIdentifier: '119',
  congressSession: 1,
  rollCallNumber: 17,
  sourceId: '119-1-17',
};
/** Example connection strings in @just-us/db's parser (database-admin.ts), bundled since M2-09. */
const DOCUMENTED_CONNECTION_STRING_TEMPLATES = [
  'postgres://user:password@host:port/database',
  'postgres://u:pa%ss@host/just%2Dus',
] as const;
/** Strings only the test-only fixture services (and the geo fixtures they load) contain. */
const FIXTURE_LOOKUP_MARKERS = [
  'LOOKUP_FIXTURE_SCENARIO',
  'GEOCODER_FIXTURE_DIRECTORY',
  'census-slow',
  'SUBSCRIBE_FIXTURE_OUTBOX',
] as const;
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

/** The five index headings in page order (M2-15 §3.3). */
const INDEX_HEADINGS = [
  'U.S. Senate',
  'U.S. House',
  'Indiana Senate',
  'Indiana House',
  'Former members',
] as const;

/** check-sitemap over a build with SITE_ORIGIN unset, as web-check runs it. */
function checkBuiltSitemap(site: BuiltSite): SitemapReport {
  const report = checkSitemap(site, UNSET_SITE_ORIGIN, PAGE_TYPES, SITEMAP_GROUP_OF_PAGE_TYPE);
  expect(report.failures, formatSitemapFailures(report.failures)).toEqual([]);
  // Every built HTML page but the 404 page is listed exactly once.
  expect(report.listedUrlCount).toBe(listBuiltPagePaths(site).length - 1);
  expect(report.listablePageCount).toBe(report.listedUrlCount);
  return report;
}

/**
 * M2-03: every built page links the methodology page from its footer (T13), and no page sets a
 * cookie through a meta element or touches document.cookie (the page says "no cookies", T9).
 */
function expectFooterLinkAndNoCookieOnEveryPage(site: BuiltSite): void {
  for (const { relativePath, html } of listBuiltPages(site)) {
    expect(html, relativePath).toContain('<a href="/methodology">Read how this site works</a>');
    expect(html, relativePath).not.toMatch(/http-equiv\s*=\s*["']?set-cookie/i);
    expect(html, relativePath).not.toMatch(/document\.cookie|cookieStore/);
  }
  for (const path of site.files.keys()) {
    if (path.endsWith('.js')) {
      expect(readText(site, path), path).not.toMatch(/document\.cookie|cookieStore/);
    }
  }
}

/** M2-29: tags, images, icons and manifest pass, and exactly one image per page type is built. */
function checkBuiltShareAssets(site: BuiltSite): ReadonlyMap<string, number> {
  const report = checkShareAssets(site, UNSET_SITE_ORIGIN);
  expect(report.failures, formatShareAssetFailures(report.failures)).toEqual([]);
  expect([...site.files.keys()].filter((path) => path.startsWith('share/'))).toEqual(
    PAGE_TYPE_NAMES.map((pageType) => shareImagePath(pageType).slice(1)).toSorted(),
  );
  return report.pageCountByType;
}

/** What a link preview shows for a built page: its title, image and image description. */
function linkPreviewOf(site: BuiltSite, relativePath: string): Readonly<Record<string, unknown>> {
  const document = parseHtml(readText(site, relativePath) ?? '');
  const content = (key: string): string | null | undefined =>
    document.querySelector(`meta[property="${key}"]`)?.getAttribute('content');
  return {
    title: content('og:title'),
    url: content('og:url'),
    image: content('og:image')?.replace(UNSET_SITE_ORIGIN, ''),
    alt: content('og:image:alt'),
  };
}

function parseHtml(html: string): Document {
  return new JSDOM(html).window.document;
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
  // Its own throwaway database, no shared lock: this suite runs real builds (M2-19).
  const testDatabase = useFreshTestDatabase();
  const outDirectories: string[] = [];
  let webDatabaseUrl = '';

  beforeAll(async () => {
    webDatabaseUrl = await createTestWebLoginRole(
      testDatabase.pool,
      testDatabase.connectionString,
      BUILD_TEST_ROLE,
    );
  });

  afterAll(async () => {
    await Promise.all(outDirectories.map((path) => rm(path, { recursive: true, force: true })));
    await dropTestWebLoginRole(testDatabase.pool, BUILD_TEST_ROLE);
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
    const sitemap = checkBuiltSitemap(site);
    const pageCountByType = checkBuiltShareAssets(site);
    expectFooterLinkAndNoCookieOnEveryPage(site);
    // M2-03: the methodology page and its policy documents are built and in sitemap-pages.xml, and
    // no page carries a placeholder marker (Dakota's facts were filled on 2026-12-21).
    expect(readText(site, 'sitemap-pages.xml')).toContain(`${UNSET_SITE_ORIGIN}/methodology</loc>`);
    for (const { path } of POLICY_DOCUMENTS) {
      expect(readText(site, 'sitemap-pages.xml')).toContain(`${UNSET_SITE_ORIGIN}${path}</loc>`);
      expect(readText(site, `${path.slice(1)}/index.html`), path).toContain('<h1');
    }
    for (const { relativePath, html } of listBuiltPages(site)) {
      expect(html, relativePath).not.toContain(PLACEHOLDER_MARKER);
    }
    expect(readText(site, 'robots.txt')).toBe(
      `User-agent: *\nDisallow: /lookup/results\n\nSitemap: ${UNSET_SITE_ORIGIN}/sitemap.xml\n`,
    );
    return { outDirectory, site, sitemap, pageCountByType };
  }

  it(
    'with no data: the home page says nothing has been loaded',
    async () => {
      const { site, sitemap } = await buildAndCheck();
      const home = readText(site, 'index.html') ?? '';
      expect(home).toMatch(/^<!DOCTYPE html>/);
      expect(home).toContain('We have not loaded any data yet.');
      expect(readText(site, '404.html')).toContain('We could not find that page');
      expect(readText(site, 'lookup/index.html')).toMatch(
        /<form method="post" action="\/lookup\/results"/,
      );
      // M2-15: the index builds with its empty sentence; only the pages group has a sitemap file.
      expect(readText(site, 'legislators/index.html')).toContain(
        'We have no legislators in our records yet.',
      );
      expect([...site.files.keys()].filter((path) => /^sitemap.*\.xml$/.test(path))).toEqual([
        'sitemap-pages.xml',
        'sitemap.xml',
      ]);
      // home, lookup, legislators index, methodology and its two policy documents (M2-03 fill)
      expect(STATIC_SITEMAP_PATHS).toHaveLength(6);
      expect([...sitemap.urlCountByGroup]).toEqual([['pages', STATIC_SITEMAP_PATHS.length]]);
      expect(readText(site, 'sitemap.xml')).not.toContain('<lastmod>');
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
      // lastmod is the data's freshness (M2-15 Q3), on the index and on every URL.
      expect(readText(site, 'sitemap.xml')).toContain(
        '<lastmod>2026-11-15T14:30:00.000Z</lastmod>',
      );
      expect(
        readText(site, 'sitemap-pages.xml')?.match(
          /<lastmod>2026-11-15T14:30:00\.000Z<\/lastmod>/g,
        ),
      ).toHaveLength(STATIC_SITEMAP_PATHS.length);
      const everyFile = await readBuiltSite(outDirectory);
      for (const path of everyFile.files.keys()) {
        const text = readText(everyFile, path) ?? '';
        expect(text, path).not.toContain(BUILD_TEST_ROLE.password);
        // The on-demand server chunk bundles @just-us/db's connection-string parser, whose message and
        // doc comment quote two templates; they are not credentials, so they are removed first.
        const withoutTemplates = DOCUMENTED_CONNECTION_STRING_TEMPLATES.reduce(
          (remaining, template) => remaining.replaceAll(template, ''),
          text,
        );
        expect(withoutTemplates, path).not.toMatch(/postgres(ql)?:\/\/[^\s'"`]*@/);
        expect(text, path).not.toContain(webDatabaseUrl);
        expect(text, path).not.toContain(testDatabase.connectionString);
        expect(text, path).not.toContain(resolveTestDatabaseConnectionString());
        // M2-09 spike gate: the production build has no trace of the fixture lookup services.
        for (const fixtureMarker of FIXTURE_LOOKUP_MARKERS) {
          expect(text, path).not.toContain(fixtureMarker);
        }
      }
      expect([...everyFile.files.keys()].some((path) => path.startsWith('server/'))).toBe(true);
    },
    BUILD_TIMEOUT_MILLIS,
  );

  it(
    'with the read-model scenario: one legislator page per legislators row, every status rendered',
    async () => {
      await seedAll(testDatabase.db);
      await insertReadModelScenario(testDatabase.db);
      const legislatorCount = await testDatabase.db.$count(legislators);
      const { site, sitemap, pageCountByType } = await buildAndCheck();
      // M2-29 AC 4: the link-preview checks above ran over at least one page of every type.
      expect([...pageCountByType].filter(([, count]) => count === 0)).toEqual([]);
      expect(linkPreviewOf(site, 'votes/us/119/1/house/17/index.html')).toMatchObject({
        url: `${UNSET_SITE_ORIGIN}/votes/us/119/1/house/17`,
        image: '/share/vote-v1.png',
        alt: expect.stringMatching(/^just us\. A vote\. Page: .+ roll call 17, 2025\.$/),
      });
      expect(
        linkPreviewOf(site, `legislators/${SCENARIO_LEGISLATOR_SLUGS.federalSenator}/index.html`),
      ).toEqual({
        title: 'Test Senator Class I, U.S. Senator for Indiana',
        url: `${UNSET_SITE_ORIGIN}/legislators/${SCENARIO_LEGISLATOR_SLUGS.federalSenator}`,
        image: '/share/legislator-v1.png',
        alt: 'just us. An Indiana legislator. Page: Test Senator Class I, U.S. Senator for Indiana.',
      });
      const legislatorPages = listBuiltPages(site).filter(({ relativePath }) => {
        const classified = classifyBuiltPage(relativePath);
        return classified.kind === 'classified' && classified.pageType === 'legislator';
      });
      expect(legislatorPages.map(({ relativePath }) => relativePath).toSorted()).toEqual(
        Object.values(SCENARIO_LEGISLATOR_SLUGS)
          .toSorted()
          .map((slug) => `legislators/${slug}/index.html`),
      );
      expect(legislatorPages).toHaveLength(legislatorCount);

      // M2-15 AC 1: the index lists every legislators row (inactive included), each with a party.
      const index = parseHtml(readText(site, 'legislators/index.html') ?? '');
      const slugRows = await testDatabase.db.select({ slug: legislators.slug }).from(legislators);
      const indexLinks = [...index.querySelectorAll('main section li > a')];
      expect(indexLinks.map((link) => link.getAttribute('href')).toSorted()).toEqual(
        slugRows.map(({ slug }) => `/legislators/${slug}`).toSorted(),
      );
      for (const link of indexLinks) {
        expect(link.nextElementSibling?.textContent, link.textContent ?? '').toMatch(
          /^(Republican|Democratic|Independent|Party not in our records), /,
        );
      }
      const headings = [...index.querySelectorAll('main h2')].map((heading) => heading.textContent);
      expect(headings).toEqual(INDEX_HEADINGS.filter((heading) => headings.includes(heading)));
      expect(
        index.querySelector(
          `section#former-members a[href="/legislators/${SCENARIO_LEGISLATOR_SLUGS.inactiveLegislator}"]`,
        ),
      ).not.toBeNull();

      // M2-15 AC 2: the sitemap groups match the database's counts.
      const liveVoteCount = await testDatabase.db.$count(votes, notRemoved(votes));
      expect([...sitemap.urlCountByGroup]).toEqual([
        ['pages', STATIC_SITEMAP_PATHS.length],
        ['legislators', legislatorCount],
        ['bills', await testDatabase.db.$count(bills)],
        ['votes', liveVoteCount],
      ]);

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
      // Links follow the live gate (M2-06 §3.2): with bill (M2-07) and vote (M2-08) pages built, the
      // representative's bill and roll call link to their exact paths.
      const representative = page(SCENARIO_LEGISLATOR_SLUGS.federalRepresentative);
      const links = publishedLinkBuilders();
      const billHref = links.billHref(SCENARIO_BILL_ROUTE_KEYS.federalHouseBill);
      expect(billHref).toBe('/bills/us/119/hr/5');
      expect(representative).toContain(`href="${billHref}"`);
      const houseVotePath = '/votes/us/119/1/house/17';
      expect(links.voteHref(SCENARIO_HOUSE_VOTE_ROUTE_KEY)).toBe(houseVotePath);
      expect(representative).toContain(`href="${houseVotePath}"`);
      const billPages = listBuiltPages(site)
        .map((page) => page.relativePath)
        .filter((path) => path.startsWith('bills/'))
        .sort();
      expect(billPages).toEqual([
        'bills/in/2026/hb/1001/index.html',
        'bills/in/2026/hb/1002/index.html',
        'bills/in/2026/sjr/1/index.html',
        'bills/us/119/hr/5/index.html',
        'bills/us/119/s/3257/index.html',
        'bills/us/119/s/7/index.html',
      ]);
      const federal = readText(site, 'bills/us/119/hr/5/index.html') ?? '';
      // The latest current CRS summary on a live version (rh), and a count of the other (ih).
      expect(federal).toContain('The reported text summary.');
      expect(federal).toContain('has written 1 other summary of an earlier version');
      expect(federal).toContain('Official title: To test the read models.');
      // Generated, superseded and removed-version text never reaches any page.
      for (const path of billPages) {
        const html = readText(site, path) ?? '';
        expect(html, path).not.toContain('Generated text must never be a candidate.');
        expect(html, path).not.toContain('Human text is not official text.');
        expect(html, path).not.toContain('A superseded summary.');
        expect(html, path).not.toContain('A summary on a version that is later removed.');
        expect(html, path).not.toContain('api.govinfo.gov');
        // Every legislator and vote link resolves (the audit in buildAndCheck fails on a link to
        // an unbuilt page).
      }
      const indiana = readText(site, 'bills/in/2026/hb/1001/index.html') ?? '';
      expect(indiana).toContain('The digest of the introduced bill.');
      expect(indiana).toContain('Unresolved Coauthor');
      expect(indiana).toContain(
        `href="/legislators/${SCENARIO_LEGISLATOR_SLUGS.stateRepresentative}"`,
      );
      expect(readText(site, 'bills/in/2026/sjr/1/index.html')).toContain(
        'There is no official digest of this bill yet.',
      );
      expect(readText(site, 'bills/us/119/s/3257/index.html')).toContain(
        'Sponsor details not loaded yet.',
      );
      // The federal bill's roll call links to its vote page, which links back to the bill.
      expect(federal).toContain(`href="${houseVotePath}"`);
      expect(readText(site, 'votes/us/119/1/house/17/index.html')).toContain(`href="${billHref}"`);
    },
    BUILD_TIMEOUT_MILLIS,
  );
});
