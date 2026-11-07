/**
 * M1-09 A12 (acceptance, tester): the real `reset.ts` entry point refuses before touching any
 * server. Every case runs the script as a child process with a private environment. No case can
 * reach the shared Postgres: the "local" URLs use port 1 (nothing listens there) and a made-up
 * database name, and the "remote" ones use the reserved `.invalid` TLD, which never resolves. So a
 * guard that failed to come first would surface as ECONNREFUSED / ENOTFOUND, not as a refusal, and
 * could not drop anything.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const { PATH: inheritedPath = '' } = process.env;
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = 'packages/db/src/reset.ts';
const TIMEOUT_MS = 60_000;
const PASSWORD = 'Zx9-never-print-me';

const NOTHING_LISTENS_LOCAL = `postgres://justus:${PASSWORD}@localhost:1/m1_09_guard_probe`;
const NOTHING_LISTENS_LOCAL_TEST = `postgres://justus:${PASSWORD}@127.0.0.1:1/m1_09_guard_probe_test`;
const REMOTE = `postgres://justus:${PASSWORD}@db.m1-09.invalid:5432/m1_09_guard_probe`;
const REMOTE_TEST = `postgres://justus:${PASSWORD}@db.m1-09.invalid:5432/m1_09_guard_probe_test`;

interface ScriptRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runReset(
  argv: ReadonlyArray<string>,
  variables: Readonly<Record<string, string>>,
): Promise<ScriptRun> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--conditions=development', '--import', 'tsx', SCRIPT, ...argv],
      {
        cwd: REPO_ROOT,
        timeout: TIMEOUT_MS,
        // Private environment: only PATH and the variables under test, never the parent's.
        env: { PATH: inheritedPath, ...variables },
      },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

function expectNoPassword(run: ScriptRun): void {
  expect(run.stdout).not.toContain(PASSWORD);
  expect(run.stderr).not.toContain(PASSWORD);
}

describe('db-reset refuses before any connection (A12)', () => {
  it(
    'a remote DATABASE_URL without the flag: exit 1, DB_RESET_REFUSED naming the variable, no password',
    async () => {
      const run = await runReset([], {
        DATABASE_URL: REMOTE,
        TEST_DATABASE_URL: NOTHING_LISTENS_LOCAL_TEST,
      });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('DB_RESET_REFUSED');
      expect(run.stderr).toContain('DATABASE_URL');
      expect(run.stderr).toContain('db.m1-09.invalid');
      expect(run.stderr).toContain('--i-know-this-is-remote');
      expect(run.stderr).not.toMatch(/ENOTFOUND|ECONNREFUSED|Recreated/);
      expectNoPassword(run);
    },
    TIMEOUT_MS,
  );

  it(
    'a remote TEST_DATABASE_URL alone is enough to refuse, and the message names it',
    async () => {
      const run = await runReset([], {
        DATABASE_URL: NOTHING_LISTENS_LOCAL,
        TEST_DATABASE_URL: REMOTE_TEST,
      });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('DB_RESET_REFUSED');
      expect(run.stderr).toContain('TEST_DATABASE_URL');
      expect(run.stderr).not.toMatch(/ENOTFOUND|ECONNREFUSED|Recreated/);
      expectNoPassword(run);
    },
    TIMEOUT_MS,
  );

  it.each([
    ['justus_production', `postgres://justus:${PASSWORD}@localhost:1/justus_production`],
    ['JUSTUS_PRODUCTION', `postgres://justus:${PASSWORD}@localhost:1/JUSTUS_PRODUCTION`],
  ])(
    'a %s DATABASE_URL is refused even with --i-know-this-is-remote',
    async (_label, productionUrl) => {
      const run = await runReset(['--i-know-this-is-remote'], {
        DATABASE_URL: productionUrl,
        TEST_DATABASE_URL: NOTHING_LISTENS_LOCAL_TEST,
      });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('DB_RESET_REFUSED');
      expect(run.stderr).toMatch(/_production/i);
      expect(run.stderr).not.toMatch(/ECONNREFUSED|Recreated/);
      expectNoPassword(run);
    },
    TIMEOUT_MS,
  );

  it(
    'a _production TEST_DATABASE_URL is refused with the flag too',
    async () => {
      const run = await runReset(['--i-know-this-is-remote'], {
        DATABASE_URL: NOTHING_LISTENS_LOCAL,
        TEST_DATABASE_URL: `postgres://justus:${PASSWORD}@localhost:1/justus_production`,
      });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('DB_RESET_REFUSED');
      expect(run.stderr).toContain('TEST_DATABASE_URL');
      expect(run.stderr).not.toMatch(/ECONNREFUSED|Recreated/);
    },
    TIMEOUT_MS,
  );

  it(
    'with the flag a remote host passes the guard and the script then tries to connect (and fails to resolve)',
    async () => {
      const run = await runReset(['--i-know-this-is-remote'], {
        DATABASE_URL: REMOTE,
        TEST_DATABASE_URL: REMOTE_TEST,
      });
      expect(run.code).toBe(1);
      expect(run.stderr).not.toContain('DB_RESET_REFUSED');
      expect(run.stderr).toMatch(/ENOTFOUND|EAI_AGAIN|getaddrinfo/);
    },
    TIMEOUT_MS,
  );

  it.each([
    [['--force']],
    [['--i-know-this-is-remot']],
    [['--i-know-this-is-remote=yes']],
    [['--i-know-this-is-remote', '--i-know-this-is-remote']],
    [['--I-KNOW-THIS-IS-REMOTE']],
  ])(
    'argv %j: DB_SCRIPT_USAGE with the usage line, exit 1, before the environment is even read',
    async (argv) => {
      // No variables at all: if the environment were read first, the error would be ENV_INVALID.
      const run = await runReset(argv, {});
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('DB_SCRIPT_USAGE');
      expect(run.stderr).toContain('Usage: just db-reset [--i-know-this-is-remote]');
      expect(run.stderr).not.toContain('ENV_INVALID');
    },
    TIMEOUT_MS,
  );

  it(
    'DATABASE_URL and TEST_DATABASE_URL naming one database is a configuration error, not a reset',
    async () => {
      const run = await runReset([], {
        DATABASE_URL: NOTHING_LISTENS_LOCAL,
        TEST_DATABASE_URL: NOTHING_LISTENS_LOCAL,
      });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('DB_CONFIGURATION');
      expect(run.stderr).not.toMatch(/ECONNREFUSED|Recreated/);
      expectNoPassword(run);
    },
    TIMEOUT_MS,
  );

  it(
    'a missing TEST_DATABASE_URL is a configuration error naming the variable',
    async () => {
      const run = await runReset([], { DATABASE_URL: NOTHING_LISTENS_LOCAL });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('DB_CONFIGURATION');
      expect(run.stderr).toContain('TEST_DATABASE_URL');
      expect(run.stderr).not.toMatch(/ECONNREFUSED|Recreated/);
    },
    TIMEOUT_MS,
  );

  it(
    'a missing DATABASE_URL is an ENV_INVALID listing, not a crash',
    async () => {
      const run = await runReset([], { TEST_DATABASE_URL: NOTHING_LISTENS_LOCAL_TEST });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('ENV_INVALID');
      expect(run.stderr).toContain('DATABASE_URL');
    },
    TIMEOUT_MS,
  );

  it(
    'local databases pass the guard (then fail at the connection, proving the guard let them through)',
    async () => {
      const run = await runReset([], {
        DATABASE_URL: NOTHING_LISTENS_LOCAL,
        TEST_DATABASE_URL: NOTHING_LISTENS_LOCAL_TEST,
      });
      expect(run.code).toBe(1);
      expect(run.stderr).not.toContain('DB_RESET_REFUSED');
      expect(run.stderr).toMatch(/ECONNREFUSED/);
      expectNoPassword(run);
    },
    TIMEOUT_MS,
  );
});
