/** The digest from a real database, the fixture captures and a site directory on disk (M2-26 §8.1). */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type IngestRunInsert,
  ingestRuns,
  type PageViewDailyInsert,
  pageViewLogFiles,
  pageViewsDaily,
} from '@just-us/db';
import { createLogger, envSchema, instantClock } from '@just-us/shared';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIGEST_EXIT_CODES, DIGEST_FILE_NAME, runDigestCommand } from '../commands/digest.js';
import { DigestWindowError } from '../common/errors.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { QA_CHECK_IDS } from '../qa/qa-report.js';
import { DIGEST_CAPTURES, type DigestCaptureName } from './captures.js';
import { collectOperatorDigest } from './collect-operator-digest.js';
import { type OperatorDigest, unavailableSections } from './digest-model.js';
import { openPublishedSite } from './published-site.js';
import { captureReaderOf, FIXTURE_DIRECTORY, fixtureCaptures } from './testing/digest-fixtures.js';

const database = useIsolatedTestDatabase();
const NOW = Date.parse('2026-12-28T12:00:00.000Z');
const RELEASE = '20261227T090008Z-6ab14a7';
const silentLogger = createLogger({ level: 'silent', stream: 'stderr' });

let siteRoot = '';
let outputDirectory = '';

beforeEach(async () => {
  siteRoot = await mkdtemp(join(tmpdir(), 'digest-site-'));
  outputDirectory = await mkdtemp(join(tmpdir(), 'digest-out-'));
  const release = join(siteRoot, 'releases', RELEASE);
  await mkdir(join(release, 'client', 'lookup'), { recursive: true });
  await writeFile(join(release, 'client', 'index.html'), '');
  await writeFile(join(release, 'client', 'lookup', 'index.html'), '');
  await writeFile(
    join(release, 'release.json'),
    JSON.stringify({ releaseName: RELEASE, builtAt: '2026-12-27T09:00:08.000Z', htmlPageCount: 2 }),
  );
  await mkdir(join(siteRoot, 'releases', '20261228T120000Z-6ab14a7.partial'));
  await symlink(join('releases', RELEASE), join(siteRoot, 'current'));
});

afterEach(async () => {
  await rm(siteRoot, { recursive: true, force: true });
  await rm(outputDirectory, { recursive: true, force: true });
});

const collect = (
  captures: Readonly<Partial<Record<DigestCaptureName, string>>> = fixtureCaptures(),
): Promise<OperatorDigest> =>
  collectOperatorDigest({
    db: database.db,
    clock: instantClock(NOW),
    logger: silentLogger,
    captures: captureReaderOf(captures),
    site: openPublishedSite(siteRoot),
    ownHosts: new Set(),
  });

const run = (overrides: Partial<IngestRunInsert> = {}): IngestRunInsert => ({
  source: 'congress_gov',
  scope: 'federal:bills:119',
  startedAt: new Date('2026-12-23T12:00:00.000Z'),
  finishedAt: new Date('2026-12-23T12:05:00.000Z'),
  status: 'succeeded',
  counts: { inserted: 2, updated: 3, failed: 1 },
  ...overrides,
});
const views = (overrides: Partial<PageViewDailyInsert> = {}): PageViewDailyInsert => ({
  day: '2026-12-21',
  pageType: 'home',
  pagePath: '/',
  statusClass: '2xx',
  referrerHost: '',
  viewCount: 4,
  ...overrides,
});
const ledger = (fileName: string) => ({ fileName, lineCount: 1, foldedAt: new Date(NOW) });

describe('collectOperatorDigest', () => {
  it('fills every section', async () => {
    const digest = await collect();
    expect(unavailableSections(digest)).toEqual([]);
    expect(digest.releases).toMatchObject({
      value: { built: 2, failed: 1, current: { name: RELEASE, htmlPageCount: 2 }, held: false },
    });
    expect(digest.qa.ok && digest.qa.value.checks.map(({ id }) => id)).toEqual(QA_CHECK_IDS);
    expect(digest.pageViews).toEqual({ ok: true, value: { kind: 'no-data' } });
  });

  it('summarises the runs started in the week, by scope', async () => {
    await database.db.insert(ingestRuns).values([
      run(),
      run({ startedAt: new Date('2026-12-21T00:00:00.000Z'), counts: {} }),
      run({
        status: 'failed',
        error: 'refused by 203.0.113.7',
        startedAt: new Date('2026-12-27T23:59:59.000Z'),
      }),
      run({ status: 'running', finishedAt: null, startedAt: new Date('2026-12-24T00:00:00.000Z') }),
      // Outside the week: only its success counts, as the last one.
      run({
        startedAt: new Date('2026-12-28T00:00:00.000Z'),
        finishedAt: new Date('2026-12-28T00:09:00.000Z'),
      }),
      run({
        scope: 'indiana:bills:2027',
        source: 'openstates',
        startedAt: new Date('2026-12-20T23:59:59.000Z'),
      }),
      run({ source: 'access_log', scope: 'page_views:2026-12-22' }),
      run({ source: 'access_log', scope: 'page_views:2026-12-23', status: 'failed' }),
    ]);
    const digest = await collect();
    expect(digest.ingest).toEqual({
      ok: true,
      value: {
        scopes: [
          {
            scope: 'federal:bills:119',
            succeeded: 2,
            failed: 1,
            running: 1,
            inserted: 6,
            updated: 9,
            failedItems: 3,
            lastSucceededAt: '2026-12-28T00:09:00.000Z',
          },
        ],
        pageViewFolds: { succeeded: 1, failed: 1 },
      },
    });
    expect(JSON.stringify(digest)).not.toContain('203.0.113.7');
  });

  it('page views: full week, with pages checked against the current release', async () => {
    await database.db.insert(pageViewsDaily).values([
      ...['21', '22', '23', '24', '25', '26', '27'].map((day) => views({ day: `2026-12-${day}` })),
      views({
        pageType: 'lookup',
        pagePath: '/lookup',
        viewCount: 3,
        referrerHost: 'www.example.org',
      }),
      views({ pageType: 'bill', pagePath: '/bills/gone', viewCount: 50 }),
      views({ day: '2026-12-20', viewCount: 1_000 }),
      views({ day: '2026-12-28', viewCount: 1_000 }),
    ]);
    await database.db
      .insert(pageViewLogFiles)
      .values(ledger('access-2026-12-28T00-00-00.002-time.log'));
    expect((await collect()).pageViews).toMatchObject({
      value: {
        kind: 'views',
        daysWithData: 7,
        isSundayFolded: true,
        successfulViews: 81,
        topPages: [
          { text: '/', count: 28 },
          { text: '/lookup', count: 3 },
        ],
        otherPageViews: 50,
        topReferrers: [{ text: 'www.example.org', count: 3 }],
        noReferrerViews: 78,
      },
    });
  });

  it('prints a referrer only from the week stored in page_views_daily', async () => {
    await database.db
      .insert(pageViewsDaily)
      .values([
        views({ referrerHost: 'inside.example.org' }),
        views({ day: '2026-12-20', referrerHost: 'before.example.org' }),
        views({ day: '2026-12-28', referrerHost: 'after.example.org' }),
      ]);
    const captures = fixtureCaptures();
    const digest = await collect({
      ...captures,
      [DIGEST_CAPTURES.lookups]: captures[DIGEST_CAPTURES.lookups].replaceAll(
        'address lookup request finished',
        'address lookup request finished journal.example.org',
      ),
    });
    expect(digest.pageViews).toMatchObject({
      value: { topReferrers: [{ text: 'inside.example.org', count: 4 }] },
    });
    expect(JSON.stringify(digest)).not.toMatch(/(?:before|after|journal)\.example/);
  });

  it('names the failed latest runs as QA picks them, without their errors', async () => {
    await database.db
      .insert(ingestRuns)
      .values([
        run({ status: 'failed', error: 'zebra one' }),
        run({ scope: 'federal:members:119', status: 'failed', error: 'zebra two' }),
        run({ scope: 'federal:members:119', startedAt: new Date('2026-12-24T12:00:00.000Z') }),
        run({ source: 'access_log', scope: 'page_views:2026-12-22', status: 'failed' }),
      ]);
    const digest = await collect();
    const check =
      digest.qa.ok && digest.qa.value.checks.find(({ id }) => id === 'latest-runs-succeeded');
    expect(check).toMatchObject({
      status: 'fail',
      detail: { observed: expect.stringMatching(/^run [0-9a-f-]{36} congress_gov failed$/) },
    });
    expect(JSON.stringify(digest)).not.toContain('zebra');
  });

  it('page views: partial week, Sunday not folded', async () => {
    await database.db.insert(pageViewsDaily).values([views(), views({ day: '2026-12-22' })]);
    // Rolled by size during Sunday: Sunday's last lines are still to come.
    await database.db
      .insert(pageViewLogFiles)
      .values(ledger('access-2026-12-27T14-24-09.953-size.log'));
    expect((await collect()).pageViews).toMatchObject({
      value: { kind: 'views', daysWithData: 2, isSundayFolded: false },
    });
  });

  it('page views: the fold stopped before the week', async () => {
    await database.db.insert(pageViewsDaily).values([views({ day: '2026-12-18' })]);
    expect((await collect()).pageViews).toEqual({
      ok: true,
      value: { kind: 'nothing-this-week', lastDay: '2026-12-18', isSundayFolded: false },
    });
  });

  it('contains a failed capture in its own section', async () => {
    const { [DIGEST_CAPTURES.disk]: _disk, ...captures } = fixtureCaptures();
    const digest = await collect({ ...captures, [DIGEST_CAPTURES.lookups]: 'not a journal' });
    expect(unavailableSections(digest)).toEqual(['lookups', 'host']);
    expect(digest.lookups).toEqual({ ok: false, error: 'capture-malformed' });
    expect(digest.host).toEqual({ ok: false, error: 'capture-missing' });
  });

  it('contains an unreadable site directory', async () => {
    await writeFile(join(siteRoot, 'releases', RELEASE, 'release.json'), '{');
    const digest = await collect();
    expect(unavailableSections(digest)).toEqual(['releases']);
    expect(digest.releases).toEqual({ ok: false, error: 'site-unreadable' });
  });

  it('contains a query that fails, and still runs the others', async () => {
    await database.db.execute(sql`alter table page_views_daily rename to page_views_away`);
    try {
      const digest = await collect();
      // QA counts the rows of every table, so it needs this one too.
      expect(unavailableSections(digest)).toEqual(['pageViews', 'qa']);
      expect(digest.pageViews).toEqual({ ok: false, error: 'database-error' });
    } finally {
      await database.db.execute(sql`alter table page_views_away rename to page_views_daily`);
    }
  });

  it('throws without a window', async () => {
    const { [DIGEST_CAPTURES.window]: _window, ...captures } = fixtureCaptures();
    await expect(collect(captures)).rejects.toThrow(DigestWindowError);
  });
});

describe('ingest digest', () => {
  const command = (
    options: unknown,
    connectionString: string,
    unexpected: readonly string[] = [],
  ) =>
    runDigestCommand(options, unexpected, {
      loadEnv: () => envSchema.parse({ DATABASE_URL: connectionString, LOG_LEVEL: 'silent' }),
      siteEnvironment: { JUST_US_SITE_ROOT: siteRoot },
      clock: instantClock(NOW),
    });

  it('writes digest.txt and exits 0', async () => {
    const status = await command(
      { input: FIXTURE_DIRECTORY, output: outputDirectory },
      database.connectionString,
    );
    expect(status).toBe(DIGEST_EXIT_CODES.ok);
    const body = await readFile(join(outputDirectory, DIGEST_FILE_NAME), 'utf8');
    expect(body).toMatch(/^JUST US, WEEK 2026-W52: /);
  });

  it('writes what it has and exits 4 when the database is gone', async () => {
    const status = await command(
      { input: FIXTURE_DIRECTORY, output: outputDirectory },
      'postgres://nobody:none@127.0.0.1:1/none',
    );
    expect(status).toBe(DIGEST_EXIT_CODES.incomplete);
    const body = await readFile(join(outputDirectory, DIGEST_FILE_NAME), 'utf8');
    expect(body.match(/Not available: the database could not be read\./g)).toHaveLength(3);
  });

  it('exits 1 and writes nothing without a window, 2 for bad usage', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { connectionString } = database;
    expect(await command({ input: siteRoot, output: outputDirectory }, connectionString)).toBe(
      DIGEST_EXIT_CODES.failure,
    );
    await expect(readFile(join(outputDirectory, DIGEST_FILE_NAME))).rejects.toThrow('ENOENT');
    const usable = { input: FIXTURE_DIRECTORY, output: outputDirectory };
    expect(await command({}, connectionString)).toBe(DIGEST_EXIT_CODES.invalidUsage);
    expect(await command({ ...usable, output: 'relative' }, connectionString)).toBe(
      DIGEST_EXIT_CODES.invalidUsage,
    );
    expect(await command(usable, connectionString, ['extra'])).toBe(DIGEST_EXIT_CODES.invalidUsage);
    error.mockRestore();
  });
});
