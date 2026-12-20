/**
 * Independent acceptance and adversarial tests for M2-04, driven through the real commands (child
 * processes), not the pure functions: the build against owner / unreachable / silent / malformed
 * database URLs, the read-only role's real privileges, `just web-role`'s password handling, and the
 * dist audit and weight CLIs against a planted-defect copy of a real build.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { listTablesWithAccess, quotePostgresIdentifier, TABLE_ACCESS_LEVEL } from '@just-us/db';
import { useFreshTestDatabase } from '@just-us/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPerProcessTestRoleName } from '../src/testing/web-login-role-for-tests.js';
import { ensureWebLoginRole } from './web-login-role.js';

const execFileAsync = promisify(execFile);
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPOSITORY_ROOT = join(WEB_PACKAGE_ROOT, '..', '..');
const ASTRO_CLI = join(
  dirname(fileURLToPath(import.meta.resolve('astro/package.json'))),
  'bin',
  'astro.mjs',
);
const BUILDS = join(WEB_PACKAGE_ROOT, '.integration-builds');
const SCRIPT_TIMEOUT_MILLIS = 120_000;
const BUILD_TIMEOUT_MILLIS = 180_000;

// Per process: roles are cluster-wide, so another worktree's run never drops these.
const ATTACK_ROLE = buildPerProcessTestRoleName('justus_web_tester_m2_04', process.pid);
const ATTACK_PASSWORD = 'Pw\'Sec$ret"x%40y'; // quote, dollar, double quote, percent
const SCRATCH_ROLE = buildPerProcessTestRoleName('justus_web_tester_m2_04_cli', process.pid);

interface RunResult {
  readonly exitCode: number;
  readonly output: string;
}

async function run(
  file: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  timeout = SCRIPT_TIMEOUT_MILLIS,
  cwd = REPOSITORY_ROOT,
): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(file, [...args], {
      cwd,
      timeout,
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: process.env['HOME'] ?? '',
        ASTRO_TELEMETRY_DISABLED: '1',
        ...env,
      },
    });
    return { exitCode: 0, output: `${stdout}\n${stderr}` };
  } catch (error) {
    const failure = error as {
      code?: number | string;
      killed?: boolean;
      stdout?: string;
      stderr?: string;
    };
    return {
      exitCode: failure.killed === true ? -1 : typeof failure.code === 'number' ? failure.code : 1,
      output: `${failure.stdout ?? ''}\n${failure.stderr ?? ''}`,
    };
  }
}

const runScript = (
  script: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
) =>
  run(
    process.execPath,
    [
      '--conditions=development',
      '--import',
      'tsx',
      join(WEB_PACKAGE_ROOT, 'scripts', script),
      ...args,
    ],
    env,
  );

const runBuild = (
  outDirectory: string,
  env: Readonly<Record<string, string>>,
  timeout = BUILD_TIMEOUT_MILLIS,
) =>
  run(
    process.execPath,
    [ASTRO_CLI, 'build', '--outDir', outDirectory],
    env,
    timeout,
    WEB_PACKAGE_ROOT,
  );

function urlAs(ownerUrl: string, user: string, password: string): string {
  const url = new URL(ownerUrl);
  url.username = encodeURIComponent(user);
  url.password = encodeURIComponent(password);
  return url.toString();
}

describe('M2-04 attacks (real commands, real Postgres)', () => {
  // Its own throwaway database, no shared lock: this suite runs real builds (M2-19).
  const testDatabase = useFreshTestDatabase();
  /** The owner URL of this file's database; set first thing in beforeAll. */
  let ownerUrl = '';
  let webUrl = '';
  let goodBuild = '';
  const scratchDirectories: string[] = [];

  async function scratchDirectory(): Promise<string> {
    await mkdir(BUILDS, { recursive: true });
    const directory = await mkdtemp(join(BUILDS, 'attack-'));
    scratchDirectories.push(directory);
    return directory;
  }

  beforeAll(async () => {
    ownerUrl = testDatabase.connectionString;
    const client = await testDatabase.pool.connect();
    try {
      await ensureWebLoginRole(client, { roleName: ATTACK_ROLE, password: ATTACK_PASSWORD });
    } finally {
      client.release();
    }
    webUrl = urlAs(ownerUrl, ATTACK_ROLE, ATTACK_PASSWORD);
    const directory = await scratchDirectory();
    const built = await runBuild(directory, { WEB_DATABASE_URL: webUrl });
    expect(built.exitCode, built.output).toBe(0);
    goodBuild = join(directory, 'client');
  }, BUILD_TIMEOUT_MILLIS + 30_000);

  afterAll(async () => {
    await Promise.all(scratchDirectories.map((path) => rm(path, { recursive: true, force: true })));
    for (const role of [ATTACK_ROLE, SCRATCH_ROLE]) {
      await testDatabase.pool.query(`drop role if exists ${quotePostgresIdentifier(role)}`);
    }
  });

  describe('the build refuses and reports (attack 1; WEB_DATABASE_UNAVAILABLE)', () => {
    it('fails loudly against the owner URL, names the code, never prints the password', async () => {
      const outDirectory = await scratchDirectory();
      const result = await runBuild(outDirectory, { WEB_DATABASE_URL: ownerUrl });
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toMatch(
        /WebDatabaseRoleNotReadOnlyError|WEB_DATABASE_ROLE_NOT_READ_ONLY/,
      );
      expect(result.output).not.toMatch(/postgres(ql)?:\/\//);
      const ownerPassword = decodeURIComponent(new URL(ownerUrl).password);
      if (
        ownerPassword.length > 0 &&
        ownerPassword !== decodeURIComponent(new URL(ownerUrl).username)
      ) {
        expect(result.output).not.toContain(ownerPassword);
      }
      const written = await readdir(outDirectory, { recursive: true }).catch(() => [] as string[]);
      expect(written.filter((path) => path.endsWith('.html'))).toEqual([]);
    });

    it('fails with WEB_DATABASE_UNAVAILABLE when nothing listens (database down), quickly', async () => {
      const outDirectory = await scratchDirectory();
      const started = Date.now();
      const result = await runBuild(outDirectory, {
        WEB_DATABASE_URL: 'postgres://nobody:hunter2secret@127.0.0.1:1/justus',
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toMatch(/WebDatabaseUnavailableError|WEB_DATABASE_UNAVAILABLE/);
      expect(result.output).not.toContain('hunter2secret');
      expect(Date.now() - started).toBeLessThan(60_000);
    });

    it('fails (does not hang) when the server accepts the connection but never answers', async () => {
      const silent: Server = createServer(() => undefined);
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      const address = silent.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      try {
        const outDirectory = await scratchDirectory();
        const started = Date.now();
        const result = await runBuild(
          outDirectory,
          { WEB_DATABASE_URL: `postgres://nobody:hunter2secret@127.0.0.1:${port}/justus` },
          75_000,
        );
        expect(result.exitCode, `killed after ${Date.now() - started} ms (hang)`).toBeGreaterThan(
          0,
        );
        expect(result.output).toMatch(/WebDatabaseUnavailableError|WEB_DATABASE_UNAVAILABLE/);
      } finally {
        silent.close();
      }
    }, 100_000);

    it('fails on a missing WEB_DATABASE_URL without falling back to DATABASE_URL', async () => {
      const outDirectory = await scratchDirectory();
      const result = await runBuild(outDirectory, {
        DATABASE_URL: ownerUrl,
        TEST_DATABASE_URL: ownerUrl,
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('WEB_DATABASE_URL');
    });

    it('does not echo the password of a malformed URL', async () => {
      const outDirectory = await scratchDirectory();
      const result = await runBuild(outDirectory, {
        WEB_DATABASE_URL: 'postgres://u:malformedsecret@host:notaport/db',
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.output).not.toContain('malformedsecret');
    });
  });

  describe('the read-only role, connected as itself (not impersonated)', () => {
    async function asWeb<T>(use: (client: pg.Client) => Promise<T>): Promise<T> {
      const client = new pg.Client({ connectionString: webUrl });
      await client.connect();
      try {
        return await use(client);
      } finally {
        await client.end();
      }
    }

    it('cannot select digest_issues or any private table', async () => {
      const privateTables = listTablesWithAccess(TABLE_ACCESS_LEVEL.private);
      expect(privateTables).toContain('digest_issues');
      await asWeb(async (client) => {
        for (const table of privateTables) {
          await expect(
            client.query(`select * from ${quotePostgresIdentifier(table)} limit 1`),
            table,
          ).rejects.toMatchObject({
            code: '42501',
          });
        }
      });
    });

    it('cannot select any existing table whose name suggests subscriber data', async () => {
      const { rows } = await testDatabase.pool.query<{ relname: string }>(
        `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind in ('r','p','v','m','f')
           and c.relname ~ '(subscri|digest|magic|token|email|account|user)'`,
      );
      await asWeb(async (client) => {
        for (const { relname } of rows) {
          await expect(
            client.query(`select 1 from ${quotePostgresIdentifier(relname)} limit 1`),
            relname,
          ).rejects.toMatchObject({
            code: '42501',
          });
        }
      });
    });

    it('can read public data, cannot write, truncate, create or escalate', async () => {
      await asWeb(async (client) => {
        await expect(client.query('select count(*) from legislators')).resolves.toBeDefined();
        await expect(client.query('select count(*) from ingest_runs')).resolves.toBeDefined();
        for (const statement of [
          'delete from legislators',
          'update legislators set is_active = false',
          'truncate legislators',
          'create table web_attack_probe (id int)',
          'create role web_attack_probe_role',
          'set role justus_web_reader; reset role; set role postgres',
        ]) {
          await expect(client.query(statement), statement).rejects.toBeDefined();
        }
      });
    });
  });

  describe('just web-role password handling (attack 5)', () => {
    it('fails closed and creates nothing when WEB_DATABASE_URL is missing', async () => {
      const result = await runScript('create-web-role.ts', [], { DATABASE_URL: ownerUrl });
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('WEB_DATABASE_URL');
    });

    it('refuses the owner as the web user and prints no password', async () => {
      const result = await runScript('create-web-role.ts', [], {
        DATABASE_URL: ownerUrl,
        WEB_DATABASE_URL: ownerUrl,
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('WEB_ROLE_SCRIPT_INVALID_URL');
      expect(result.output).not.toMatch(/postgres(ql)?:\/\//);
      const ownerPassword = decodeURIComponent(new URL(ownerUrl).password);
      if (
        ownerPassword.length > 0 &&
        ownerPassword !== decodeURIComponent(new URL(ownerUrl).username)
      ) {
        expect(result.output).not.toContain(ownerPassword);
      }
    });

    it('refuses an empty password and an upper-case user, without creating a role', async () => {
      for (const webUrlCandidate of [
        urlAs(ownerUrl, SCRATCH_ROLE, '').replace(/:@/, '@'),
        urlAs(ownerUrl, 'Justus_Web_Upper', 'secretvalue12'),
        urlAs(ownerUrl, 'bad-name;drop', 'secretvalue12'),
      ]) {
        const result = await runScript('create-web-role.ts', [], {
          DATABASE_URL: ownerUrl,
          WEB_DATABASE_URL: webUrlCandidate,
        });
        expect(result.exitCode, webUrlCandidate).not.toBe(0);
        expect(result.output).not.toContain('secretvalue12');
      }
      const { rowCount } = await testDatabase.pool.query(
        'select 1 from pg_roles where rolname = any($1)',
        [[SCRATCH_ROLE, 'Justus_Web_Upper', 'bad-name;drop']],
      );
      expect(rowCount).toBe(0);
    });

    it('creates a login whose awkward password works, never prints it, and is idempotent', async () => {
      const awkward = 'p\'a"s$s;--w%0Aord\\9z';
      const url = urlAs(ownerUrl, SCRATCH_ROLE, awkward);
      for (const expected of ['created', 'updated']) {
        const result = await runScript('create-web-role.ts', [], {
          DATABASE_URL: ownerUrl,
          WEB_DATABASE_URL: url,
        });
        expect(result.exitCode, result.output).toBe(0);
        expect(result.output).toContain(expected);
        expect(result.output).not.toContain(awkward);
        expect(result.output).not.toContain(encodeURIComponent(awkward));
        expect(result.output).not.toMatch(/postgres(ql)?:\/\//);
      }
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        await expect(client.query('select count(*) from legislators')).resolves.toBeDefined();
      } finally {
        await client.end();
      }
    });
  });

  describe('planted defects in a copy of a real build (attacks 2 and 3)', () => {
    async function plantedCopy(plant: (directory: string) => Promise<void>): Promise<string> {
      const directory = join(await scratchDirectory(), 'client');
      await cp(goodBuild, directory, { recursive: true });
      await plant(directory);
      return directory;
    }

    it('the untouched build passes the audit and the weight check', async () => {
      expect((await runScript('audit-dist.ts', [goodBuild])).exitCode).toBe(0);
      expect((await runScript('check-page-weight.ts', [goodBuild])).exitCode).toBe(0);
    });

    it('a planted inline <script> fails the audit (zero JavaScript)', async () => {
      const directory = await plantedCopy(async (dir) => {
        const page = await readFile(join(dir, 'index.html'), 'utf8');
        await writeFile(
          join(dir, 'index.html'),
          page.replace('</body>', '<script>alert(1)</script></body>'),
        );
      });
      const result = await runScript('audit-dist.ts', [directory]);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain('javascript-on-static-page');
    });

    it('a planted external module script fails the audit', async () => {
      const directory = await plantedCopy(async (dir) => {
        await writeFile(join(dir, '_astro', 'planted.js'), 'export {}');
        const page = await readFile(join(dir, '404.html'), 'utf8');
        await writeFile(
          join(dir, '404.html'),
          page.replace(
            '</head>',
            '<script type="module" src="/_astro/planted.js"></script></head>',
          ),
        );
      });
      const result = await runScript('audit-dist.ts', [directory]);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain('404.html');
    });

    it('an inline event handler and a javascript: free skip-link regression fail the audit', async () => {
      const directory = await plantedCopy(async (dir) => {
        const page = await readFile(join(dir, 'index.html'), 'utf8');
        await writeFile(join(dir, 'index.html'), page.replace('<h1', '<h1 onclick="x()"'));
      });
      const result = await runScript('audit-dist.ts', [directory]);
      expect(result.exitCode).toBe(1);
    });

    it('a planted module script heavier than 60 KiB gzip fails the weight check', async () => {
      const directory = await plantedCopy(async (dir) => {
        const noise = randomBytes(120_000).toString('base64');
        await writeFile(join(dir, '_astro', 'heavy.js'), `export default "${noise}"`);
        const page = await readFile(join(dir, 'index.html'), 'utf8');
        await writeFile(
          join(dir, 'index.html'),
          page.replace('</head>', '<script type="module" src="/_astro/heavy.js"></script></head>'),
        );
      });
      const result = await runScript('check-page-weight.ts', [directory]);
      expect(result.exitCode).toBe(1);
      expect(result.output).toMatch(/index\.html.*budget/);
    });

    it('latin font files over 40 KiB fail the weight check', async () => {
      const directory = await plantedCopy(async (dir) => {
        const css =
          (await readdir(join(dir, '_astro'))).find((name) => name.endsWith('.css')) ?? '';
        const text = await readFile(join(dir, '_astro', css), 'utf8');
        const latin = [...text.matchAll(/@font-face\s*\{[^}]*\}/g)]
          .map((match) => match[0])
          .find((block) => /unicode-range:U\+\?\?,/i.test(block));
        const fontName = /url\(([^)]*\.woff2)\)/
          .exec(latin ?? '')?.[1]
          ?.replace(/["']/g, '')
          .split('/')
          .pop();
        expect(fontName, 'a latin woff2 in the stylesheet').toBeDefined();
        await writeFile(join(dir, '_astro', fontName ?? ''), Buffer.alloc(45 * 1024, 1));
      });
      const result = await runScript('check-page-weight.ts', [directory]);
      expect(result.exitCode, result.output).toBe(1);
      expect(result.output).toContain('fonts');
    });

    it('an unclassified page makes both the audit and the weight check refuse', async () => {
      const directory = await plantedCopy(async (dir) => {
        await mkdir(join(dir, 'surprise'), { recursive: true });
        await cp(join(dir, 'index.html'), join(dir, 'surprise', 'index.html'));
      });
      const audit = await runScript('audit-dist.ts', [directory]);
      const weight = await runScript('check-page-weight.ts', [directory]);
      expect(audit.exitCode).toBe(1);
      expect(audit.output).toContain('WEB_PAGE_UNCLASSIFIED');
      expect(weight.exitCode).toBe(1);
      expect(weight.output).toContain('surprise/index.html');
    });

    it('a built page that loses the skip link, lang, or its stylesheet fails the audit', async () => {
      for (const mutate of [
        (html: string) => html.replace(/<a[^>]*skip[^>]*>.*?<\/a>/s, ''),
        (html: string) => html.replace(/<html[^>]*>/, '<html>'),
        (html: string) => html.replace(/<link rel="stylesheet"[^>]*>/g, ''),
      ]) {
        const directory = await plantedCopy(async (dir) => {
          const page = await readFile(join(dir, 'index.html'), 'utf8');
          const mutated = mutate(page);
          expect(mutated).not.toBe(page);
          await writeFile(join(dir, 'index.html'), mutated);
        });
        expect((await runScript('audit-dist.ts', [directory])).exitCode).toBe(1);
      }
    });
  });
});
