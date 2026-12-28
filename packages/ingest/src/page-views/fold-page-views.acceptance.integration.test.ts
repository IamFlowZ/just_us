/**
 * Independent acceptance and adversarial tests of the fold (M2-25 AC 2 and 4): idempotency, partial failure,
 * odd files, and what may reach `page_views_daily`. Real directory, real database, the real command.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ingestRuns, pageViewLogFiles, pageViewsDaily } from '@just-us/db';
import { createSecret, type Env } from '@just-us/shared';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runFoldPageViewsCommand } from '../commands/fold-page-views.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { createPageViewStore } from './page-view-store.js';
import { buildOwnHosts, toStoredReferrerHost } from './referrer-host.js';

const SMOKE = fileURLToPath(new URL('../../../../deploy/bin/just-us-smoke', import.meta.url));
const FILE_A = 'access-2026-12-29T00-00-00.002-time.log';
const FILE_B = 'access-2026-12-29T09-00-00.000-size.log';

const database = useIsolatedTestDatabase();
let path = '';
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  path = mkdtempSync(join(tmpdir(), 'fold-acceptance-'));
  errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  errors.mockRestore();
  rmSync(path, { recursive: true, force: true });
});

const line = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    level: 'info',
    ts: Date.parse('2026-12-28T12:00:00.000Z') / 1000,
    logger: 'http.log.access.access',
    msg: 'handled request',
    duration: 0.001,
    size: 4,
    status: 200,
    referrer_host: '',
    method: 'GET',
    page_type: 'home',
    page_path: '/',
    ...overrides,
  });
const write = (name: string, lines: readonly string[]): void =>
  writeFileSync(join(path, name), lines.length === 0 ? '' : `${lines.join('\n')}\n`);
const good = (count: number): string[] => Array.from({ length: count }, () => line());

const fold = () =>
  runFoldPageViewsCommand([path], {
    loadEnv: (): Env =>
      ({
        DATABASE_URL: createSecret('DATABASE_URL', database.connectionString),
        LOG_LEVEL: 'silent',
      }) as Env,
    siteEnvironment: {
      SITE_ADDRESS: 'just-us.fyi',
      WWW_SITE_ADDRESS: 'www.just-us.fyi',
    },
  });
const total = async (): Promise<number> =>
  (await database.db.select().from(pageViewsDaily)).reduce((sum, row) => sum + row.viewCount, 0);
const ledger = () => database.db.select().from(pageViewLogFiles);
const runs = () => database.db.select().from(ingestRuns).orderBy(ingestRuns.startedAt);

describe('fold idempotency (AC 2)', () => {
  it('the same file folded twice counts once', async () => {
    write(FILE_A, good(3));
    expect(await fold()).toBe(0);
    write(FILE_A, good(3));
    expect(await fold()).toBe(0);
    expect(await total()).toBe(3);
    expect(readdirSync(path)).toEqual([]);
  });

  it('two files holding the same day add up, in one run', async () => {
    write(FILE_A, good(3));
    write(FILE_B, good(2));
    expect(await fold()).toBe(0);
    expect(await total()).toBe(5);
    expect(await database.db.select().from(pageViewsDaily)).toHaveLength(1);
  });

  it('a name the ledger has with another line count is deleted and never counted', async () => {
    write(FILE_A, good(2));
    await fold();
    write(FILE_A, good(9));
    expect(await fold()).toBe(0);
    expect(await total()).toBe(2);
    expect((await ledger()).map((row) => row.lineCount)).toEqual([2]);
    expect(existsSync(join(path, FILE_A))).toBe(false);
  });

  it('an empty rolled file is claimed, deleted and writes no row', async () => {
    write(FILE_A, []);
    expect(await fold()).toBe(0);
    expect((await ledger()).map((row) => row.lineCount)).toEqual([0]);
    expect(await total()).toBe(0);
    expect(readdirSync(path)).toEqual([]);
    expect((await runs())[0]?.status).toBe('succeeded');
  });

  it('an empty directory is a succeeded run', async () => {
    expect(await fold()).toBe(0);
    expect((await runs()).map((run) => run.status)).toEqual(['succeeded']);
  });
});

describe('unreadable input', () => {
  it('a mostly-good file with bad lines in the middle (over 1%) commits nothing and is kept', async () => {
    write(FILE_A, [...good(50), '{"torn', line({ ts: '2026-12-28' }), ...good(50)]);
    write(FILE_B, good(4));
    expect(await fold()).toBe(1);
    expect(existsSync(join(path, FILE_A))).toBe(true);
    expect((await ledger()).map((row) => row.fileName)).toEqual([FILE_B]);
    expect(await total()).toBe(4);
    expect((await runs())[0]?.status).toBe('failed');
  });

  it.each([
    ['a text date', { ts: '2026-12-28T12:00:00Z' }],
    ['a negative date', { ts: -1 }],
    ['a date past year 9999', { ts: 1e15 }],
    ['no date', { ts: undefined }],
    ['no status', { status: undefined }],
    ['an unknown page type', { page_type: 'brand_new' }],
    ['a path with capitals', { page_path: '/1-Fixture' }],
    ['a path with a query', { page_path: '/lookup?x=1' }],
  ])(
    '%s is malformed: counted as skipped, the rest of the file folded',
    async (_name, overrides) => {
      write(FILE_A, [...good(5), line(overrides), ...good(5)]);
      expect(await fold()).toBe(0);
      expect(await total()).toBe(10);
      expect((await runs())[0]?.counts).toMatchObject({ fetched: 11, skipped: 1 });
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'a file without read permission is kept, the others fold, the run fails',
    async () => {
      write(FILE_A, good(3));
      write(FILE_B, good(2));
      chmodSync(join(path, FILE_A), 0);
      expect(await fold()).toBe(1);
      expect(await total()).toBe(2);
      expect(existsSync(join(path, FILE_A))).toBe(true);
      chmodSync(join(path, FILE_A), 0o600);
      expect(await fold()).toBe(0);
      expect(await total()).toBe(5);
    },
  );

  it('ignores the live log, stray names, directories and symlinks, and leaves them where they are', async () => {
    write('access.log', good(1));
    write('access-old.log', good(1));
    write(`${FILE_A}.gz`, good(1));
    mkdirSync(join(path, FILE_B));
    const outside = join(tmpdir(), `fold-outside-${process.pid}`);
    writeFileSync(outside, `${line()}\n`);
    symlinkSync(outside, join(path, 'access-2026-12-30T00-00-00.000-time.log'));
    expect(await fold()).toBe(0);
    expect(await total()).toBe(0);
    expect(readdirSync(path)).toHaveLength(5);
    expect(readFileSync(outside, 'utf8')).not.toBe('');
    rmSync(outside);
  });

  it('a database failure in a later chunk rolls back the ledger claim and the earlier chunks', async () => {
    const counts = Array.from({ length: 20_001 }, (_, index) => ({
      day: '2026-12-28',
      pageType: 'legislator' as const,
      pagePath: `/legislators/${index}`,
      statusClass: '2xx' as const,
      referrerHost: '',
      viewCount: index === 20_000 ? 0 : 1,
    }));
    await expect(
      createPageViewStore(database.db).foldFile({
        fileName: FILE_A,
        lineCount: counts.length,
        counts,
        foldedAt: new Date('2026-12-29T00:20:00Z'),
      }),
    ).rejects.toThrow();
    expect(await ledger()).toEqual([]);
    expect(await total()).toBe(0);
  });
});

describe('own-host referrers', () => {
  const own = buildOwnHosts(['just-us.fyi', 'www.just-us.fyi']);
  it.each([
    'just-us.fyi',
    'www.just-us.fyi',
    'JUST-US.FYI',
    'Www.Just-Us.Fyi:8443',
    'just-us.fyi:443',
    'just-us.fyi.',
  ])('%s is not stored', (host) => {
    expect(toStoredReferrerHost(host, own)).toBe('');
  });
  it.each([
    'notjust-us.fyi',
    'just-us.fyi.evil.example',
    'just-usxfyi.example',
    'www.www.just-us.fyi',
    'news.just-us.fyi',
    'just-us.fy',
  ])('%s is another site and is stored', (host) => {
    expect(toStoredReferrerHost(host, own)).toBe(host);
  });
});

describe('AC 4: nothing that reaches page_views_daily holds an IP or the fixture address', () => {
  // The Referer is chosen by the visitor. The table is permanent, and S15 counts matching rows on every
  // deploy, so one accepted request would fail every later deploy until a row is deleted by hand.
  // The predicate is read out of the smoke script, so this is always the query a deploy runs.
  it.each(['203.0.113.9.example', 'ip.203.0.113.9.example', 'nonexistent.example'])(
    'the referrer %s is either refused or not flagged by the smoke query',
    async (host) => {
      write(FILE_A, [line({ referrer_host: host })]);
      await fold();
      const script = readFileSync(SMOKE, 'utf8');
      const ipv4 = /IPV4_PATTERN='([^']+)'/.exec(script)?.[1] ?? '';
      const prefix = /TOKEN_PREFIX='([^']+)'/.exec(script)?.[1] ?? '';
      const query = /select count\(\*\) from page_views_daily where [^;]+;/.exec(script)?.[0] ?? '';
      expect([ipv4, prefix, query]).not.toContain('');
      const smokeQuery = query.replace('$TOKEN_PREFIX', prefix).replace('$IPV4_PATTERN', ipv4);
      expect(smokeQuery).not.toContain('$');
      const flagged = await database.db.execute(sql.raw(smokeQuery));
      expect(flagged.rows[0]).toEqual({ count: '0' });
      // Whatever the smoke query looks at, an IP is never stored.
      const withIp = await database.db.execute(
        sql`select count(*)::int as n from page_views_daily where page_path || ' ' || referrer_host ~ ${ipv4}`,
      );
      expect(withIp.rows[0]).toEqual({ n: 0 });
    },
  );
});

describe('smoke S15 (AC 4)', () => {
  /** The real script with a stub curl; `onRequest` is extra shell run on every request. */
  function smoke(options: { before: number; loggedLine: string; onRequest?: string }): string {
    const bin = join(path, 'bin');
    const logs = join(path, 'caddy');
    const release = join(path, 'release', 'client');
    for (const directory of [bin, logs, release]) {
      mkdirSync(directory, { recursive: true });
    }
    writeFileSync(join(release, 'index.html'), '<!doctype html>');
    writeFileSync(join(logs, 'access.log'), `${good(options.before).join('\n')}\n`);
    writeFileSync(join(path, 'line'), `${options.loggedLine}\n`);
    const stub = (name: string, body: string): void => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    };
    stub(
      'curl',
      `${options.onRequest ?? ''}
       cat "${path}/line" >>"${logs}/access.log"
       while [ $# -gt 0 ]; do case "$1" in -D|-o) : >"$2" ;; esac; shift; done
       printf 404`,
    );
    stub('id', 'echo 0');
    stub('sleep', 'exit 0');
    stub('docker', 'exit 1');
    return spawnSync('bash', [SMOKE, 'http://127.0.0.1:9', join(path, 'release')], {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
        JUST_US_CADDY_LOG_DIR: logs,
      },
    }).stdout;
  }

  it('a roll at 00:00 UTC during the smoke run does not fail a healthy log', {
    timeout: 60_000,
  }, () => {
    const output = smoke({
      before: 500,
      loggedLine: line(),
      onRequest: `[ -e "${path}/rolled" ] || { mv "${path}/caddy/access.log" "${path}/rolled"; }`,
    });
    expect(output).not.toContain('FAIL  access log did not grow');
  });

  it('a visitor’s referrer hostname cannot fail the log scan of a clean log', {
    timeout: 60_000,
  }, () => {
    for (const referrer_host of ['www.spaceprobe.example', '1.2.3.4.example']) {
      const output = smoke({ before: 1, loggedLine: line({ referrer_host }) });
      expect(output).not.toContain('FAIL  access log holds');
    }
  });
});
