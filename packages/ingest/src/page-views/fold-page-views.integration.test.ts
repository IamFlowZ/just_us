/**
 * The fold end to end: the recorded Caddy log in a real directory, a real database, and the
 * `ingest_runs` row (M2-25 AC 2). Then the command around it: arguments, environment, exit codes.
 */
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ingestRuns, pageViewLogFiles, pageViewsDaily } from '@just-us/db';
import { createLogger, createSecret, type Env } from '@just-us/shared';
import { asc } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FOLD_EXIT_CODES,
  type FoldPageViewsOverrides,
  runFoldPageViewsCommand,
} from '../commands/fold-page-views.js';
import { withTryAdvisoryLock } from '../common/advisory-lock.js';
import { createIngestRunStore } from '../common/ingest-run-store.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import {
  type FoldPageViewsDependencies,
  foldPageViews,
  PAGE_VIEW_FOLD_ADVISORY_LOCK_KEY,
} from './fold-page-views.js';
import { createPageViewStore } from './page-view-store.js';
import { buildOwnHosts } from './referrer-host.js';
import { openRolledLogDirectory } from './rolled-log-directory.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/access-log.ndjson', import.meta.url));
const MIDNIGHT_FILE = 'access-2026-12-29T00-00-00.002-time.log';
const OLDER_FILE = 'access-2026-12-28T14-24-09.953-size.log';
/** 00:20 UTC on the day after the fixture was recorded. */
const NOW = Date.parse('2026-12-29T00:20:00.000Z');
const SITE_ADDRESS = 'just-us.fyi';

const database = useIsolatedTestDatabase();
let path = '';
let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  path = mkdtempSync(join(tmpdir(), 'fold-page-views-'));
  errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  errors.mockRestore();
  rmSync(path, { recursive: true, force: true });
});

const place = (fileName: string): void => copyFileSync(FIXTURE, join(path, fileName));

function dependencies(
  overrides: Partial<FoldPageViewsDependencies> = {},
): FoldPageViewsDependencies {
  const clock = { now: (): number => NOW };
  return {
    directory: openRolledLogDirectory(path),
    store: createPageViewStore(database.db),
    runs: createIngestRunStore(database.db, clock),
    clock,
    logger: createLogger({ level: 'silent' }),
    ownHosts: buildOwnHosts([SITE_ADDRESS]),
    ...overrides,
  };
}

const storedViews = async () =>
  (
    await database.db
      .select()
      .from(pageViewsDaily)
      .orderBy(
        asc(pageViewsDaily.pageType),
        asc(pageViewsDaily.statusClass),
        asc(pageViewsDaily.referrerHost),
      )
  ).map((row) =>
    [row.day, row.pageType, row.pagePath, row.statusClass, row.referrerHost, row.viewCount].join(
      ' ',
    ),
  );
const storedRuns = () => database.db.select().from(ingestRuns).orderBy(asc(ingestRuns.startedAt));

/** The recorded log's 28 requests: 27 counted, 1 HEAD not. */
const FIXTURE_VIEWS = [
  '2026-12-28 asset  2xx  1',
  '2026-12-28 bill /bills/us/119/hr/1 2xx www.google.com 1',
  '2026-12-28 home / 2xx www.google.com 2',
  '2026-12-28 legislator /legislators/andre-carson 2xx www.google.com 1',
  '2026-12-28 lookup /lookup 2xx  7',
  '2026-12-28 lookup /lookup 2xx site-under-test.example.evil.example 1',
  '2026-12-28 lookup /lookup 2xx site-under-testxexample.example 1',
  '2026-12-28 lookup_results  2xx www.google.com 1',
  '2026-12-28 lookup_results  5xx www.google.com 1',
  '2026-12-28 other  3xx  1',
  '2026-12-28 other  3xx www.google.com 3',
  '2026-12-28 other  4xx  7',
];

describe('foldPageViews', () => {
  it('turns the recorded log into exact rows, deletes the file, and records one succeeded run', async () => {
    place(MIDNIGHT_FILE);
    const report = await foldPageViews(dependencies());
    expect(report).toEqual({
      filesFolded: 1,
      filesAlreadyFolded: 0,
      filesFailed: 0,
      lines: 28,
      malformedLines: 0,
      rowsWritten: FIXTURE_VIEWS.length,
    });
    expect(await storedViews()).toEqual(FIXTURE_VIEWS);
    expect(readdirSync(path)).toEqual([]);
    expect(await storedRuns()).toEqual([
      expect.objectContaining({
        source: 'access_log',
        scope: 'page_views:2026-12-28',
        status: 'succeeded',
        since: null,
        watermark: null,
        error: null,
        counts: { fetched: 28, inserted: FIXTURE_VIEWS.length, skipped: 1, failed: 0 },
      }),
    ]);
  });

  it('a leftover file already in the ledger is deleted without counting', async () => {
    place(MIDNIGHT_FILE);
    await foldPageViews(dependencies());
    place(MIDNIGHT_FILE);
    const report = await foldPageViews(dependencies());
    expect(report).toMatchObject({ filesFolded: 0, filesAlreadyFolded: 1, rowsWritten: 0 });
    expect(await storedViews()).toEqual(FIXTURE_VIEWS);
    expect(readdirSync(path)).toEqual([]);
  });

  it('keeps a file whose format changed, folds the others, and fails the run without its text', async () => {
    writeFileSync(join(path, OLDER_FILE), '{"page_type":"secret-new-type"}\nnot json\n');
    place(MIDNIGHT_FILE);
    const report = await foldPageViews(dependencies());
    expect(report).toMatchObject({ filesFolded: 1, filesFailed: 1 });
    expect(readdirSync(path)).toEqual([OLDER_FILE]);
    expect(await storedViews()).toEqual(FIXTURE_VIEWS);
    const [run] = await storedRuns();
    expect(run).toMatchObject({ status: 'failed', counts: { failed: 1, fetched: 28 } });
    expect(run?.error).toContain('INGEST_ACCESS_LOG_FORMAT');
    expect(run?.error).toContain(OLDER_FILE);
    expect(run?.error).not.toContain('secret-new-type');
  });

  it('a file that cannot be deleted fails the run; the next run deletes it without counting twice', async () => {
    place(MIDNIGHT_FILE);
    const real = openRolledLogDirectory(path);
    const denied = Object.assign(new Error('EACCES: permission denied'), {
      code: 'EACCES',
      syscall: 'unlink',
    });
    const report = await foldPageViews(
      dependencies({ directory: { ...real, deleteFile: () => Promise.reject(denied) } }),
    );
    expect(report).toMatchObject({ filesFolded: 1, filesFailed: 1 });
    expect(await foldPageViews(dependencies())).toMatchObject({ filesAlreadyFolded: 1 });
    expect(await storedViews()).toEqual(FIXTURE_VIEWS);
    expect(readdirSync(path)).toEqual([]);
  });

  it('a database failure stops the run, keeps every file and marks the run failed', async () => {
    place(OLDER_FILE);
    place(MIDNIGHT_FILE);
    const failure = new Error('connection terminated');
    await expect(
      foldPageViews(dependencies({ store: { foldFile: () => Promise.reject(failure) } })),
    ).rejects.toBe(failure);
    expect(readdirSync(path)).toHaveLength(2);
    expect(await storedRuns()).toEqual([expect.objectContaining({ status: 'failed' })]);
  });

  it('closes a run a killed fold left running, of any day', async () => {
    await database.db.insert(ingestRuns).values({
      source: 'access_log',
      scope: 'page_views:2026-12-20',
      status: 'running',
      startedAt: new Date('2026-12-21T00:20:00Z'),
    });
    await foldPageViews(dependencies());
    expect((await storedRuns()).map((run) => [run.status, run.error])).toEqual([
      ['failed', 'abandoned'],
      ['succeeded', null],
    ]);
  });

  it('keys rows by each line’s own time, never by the file name or its age', async () => {
    place(OLDER_FILE);
    utimesSync(join(path, OLDER_FILE), new Date(0), new Date(0));
    await foldPageViews(dependencies());
    expect((await storedViews()).every((row) => row.startsWith('2026-12-28 '))).toBe(true);
  });
});

describe('runFoldPageViewsCommand', () => {
  const overrides = (extra: FoldPageViewsOverrides = {}): FoldPageViewsOverrides => ({
    loadEnv: (): Env => ({
      DATABASE_URL: createSecret('DATABASE_URL', database.connectionString),
      LOG_LEVEL: 'silent',
    }),
    siteEnvironment: { SITE_ADDRESS: 'site-under-testxexample.example', WWW_SITE_ADDRESS: '' },
    ...extra,
  });

  it('folds the directory and exits 0, reading its own host from SITE_ADDRESS', async () => {
    place(MIDNIGHT_FILE);
    expect(await runFoldPageViewsCommand([path], overrides())).toBe(FOLD_EXIT_CODES.ok);
    const views = await storedViews();
    expect(views.some((row) => row.includes('site-under-testxexample'))).toBe(false);
    expect(views).toContain('2026-12-28 lookup /lookup 2xx  8');
    expect(await database.db.$count(pageViewLogFiles)).toBe(1);
  });

  it('exits 1 when a file could not be folded', async () => {
    writeFileSync(join(path, MIDNIGHT_FILE), 'x\ny\n');
    expect(await runFoldPageViewsCommand([path], overrides())).toBe(FOLD_EXIT_CODES.failure);
    expect(existsSync(join(path, MIDNIGHT_FILE))).toBe(true);
  });

  it('exits 1 when the directory is missing, and records the failed run', async () => {
    const missing = join(path, 'missing');
    expect(await runFoldPageViewsCommand([missing], overrides())).toBe(FOLD_EXIT_CODES.failure);
    expect(await storedRuns()).toEqual([expect.objectContaining({ status: 'failed' })]);
  });

  it('exits 1 while another fold holds the lock, and touches nothing', async () => {
    place(MIDNIGHT_FILE);
    const code = await withTryAdvisoryLock(database.pool, PAGE_VIEW_FOLD_ADVISORY_LOCK_KEY, () =>
      runFoldPageViewsCommand([path], overrides()),
    );
    expect(code).toBe(FOLD_EXIT_CODES.failure);
    expect(readdirSync(path)).toEqual([MIDNIGHT_FILE]);
    expect(await storedRuns()).toEqual([]);
  });

  it.each([
    ['no directory', []],
    ['a relative directory', ['logs']],
    ['an extra argument', ['/a', '/b']],
  ])('%s is a usage error (exit 2)', async (_name, rawArguments) => {
    expect(await runFoldPageViewsCommand(rawArguments, overrides())).toBe(
      FOLD_EXIT_CODES.invalidUsage,
    );
  });

  it.each([{}, { SITE_ADDRESS: ' ' }])(
    'without SITE_ADDRESS (%j) it exits 2 and folds nothing',
    async (siteEnvironment) => {
      place(MIDNIGHT_FILE);
      expect(await runFoldPageViewsCommand([path], overrides({ siteEnvironment }))).toBe(
        FOLD_EXIT_CODES.invalidUsage,
      );
      expect(readdirSync(path)).toEqual([MIDNIGHT_FILE]);
    },
  );
});
