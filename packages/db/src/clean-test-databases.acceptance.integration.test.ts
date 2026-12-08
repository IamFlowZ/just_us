/**
 * M1-09 A20 (acceptance, tester), I/O part. Every database this file creates is named after
 * TEST_DATABASE_URL's own database (`<test db>_fresh_<hex>`, `<stem>_acc_<hex>_test`), so it is this
 * worktree's alone, and is dropped in afterAll. The real script is only ever run with `--dry-run` or
 * with arguments it rejects: a real (dropping) run is server-wide and would drop other worktrees'
 * idle leftovers on the shared server. Dropping is proven on `dropDatabaseIfIdle` instead, which the
 * script calls for each planned name.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dropDatabase,
  dropDatabaseIfIdle,
  listDatabaseSessionCounts,
  parseDatabaseConnectionString,
  recreateDatabase,
} from './database-admin.js';
import { resolveTestDatabaseConnectionString } from './testing/test-database.js';

const execFileAsync = promisify(execFile);
const { PATH: inheritedPath = '' } = process.env;
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = 'packages/db/src/clean-test-databases.ts';
const TIMEOUT_MS = 60_000;

const testUrl = resolveTestDatabaseConnectionString();
const testDatabaseName = parseDatabaseConnectionString(testUrl).databaseName;
const stem = testDatabaseName.replace(/_test$/, '');

function connectionStringFor(databaseName: string): string {
  const url = new URL(testUrl);
  url.pathname = `/${databaseName}`;
  return url.toString();
}

const hex = (): string => randomBytes(6).toString('hex');
const IDLE = `${testDatabaseName}_fresh_${hex()}`;
const IDLE_INGEST = `${stem}_ingest_${hex()}_test`;
const HELD_OPEN = `${testDatabaseName}_fresh_${hex()}`;
const LOOKALIKES = [
  `${testDatabaseName}_fresh_${hex().toUpperCase()}`,
  `${testDatabaseName}_fresh_${hex()}0`,
  `${stem}_acc_${hex()}_test_fresh`,
  `${stem}_xtest_${hex()}`,
];
const OWNED = [IDLE, IDLE_INGEST, HELD_OPEN, ...LOOKALIKES];

async function existingDatabaseNames(): Promise<ReadonlyArray<string>> {
  return (await listDatabaseSessionCounts(testUrl)).map(({ name }) => name);
}

interface ScriptRun {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
}

async function runClean(
  argv: ReadonlyArray<string>,
  variables: Readonly<Record<string, string>>,
): Promise<ScriptRun> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--conditions=development', '--import', 'tsx', SCRIPT, ...argv],
      { cwd: REPO_ROOT, timeout: TIMEOUT_MS, env: { PATH: inheritedPath, ...variables } },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

describe('db-clean-test against real throwaway databases (A20)', () => {
  let heldOpenClient: pg.Client | undefined;

  beforeAll(async () => {
    for (const name of OWNED) {
      await recreateDatabase(connectionStringFor(name));
    }
    heldOpenClient = new pg.Client({ connectionString: connectionStringFor(HELD_OPEN) });
    await heldOpenClient.connect();
  }, TIMEOUT_MS);

  afterAll(async () => {
    await heldOpenClient?.end().catch(() => undefined);
    for (const name of OWNED) {
      await dropDatabase(connectionStringFor(name));
    }
  }, TIMEOUT_MS);

  it('listDatabaseSessionCounts reports zero sessions for an idle database and the held one as in use', async () => {
    const counts = new Map(
      (await listDatabaseSessionCounts(testUrl)).map(({ name, sessions }) => [name, sessions]),
    );
    expect(counts.get(IDLE)).toBe(0);
    expect(counts.get(HELD_OPEN)).toBeGreaterThanOrEqual(1);
    expect(counts.has('postgres')).toBe(true);
    expect([...counts.keys()]).not.toContain('template0');
    expect([...counts.keys()]).not.toContain('template1');
  });

  it('dropDatabaseIfIdle on a database with an open connection reports in-use, drops nothing, and leaves the connection alive', async () => {
    const outcome = await dropDatabaseIfIdle(testUrl, HELD_OPEN);

    expect(outcome).toBe('in-use');
    expect(await existingDatabaseNames()).toContain(HELD_OPEN);
    // Not terminated: the held-open session still answers.
    const answer = await heldOpenClient?.query('select 1 as one');
    expect(answer?.rows).toEqual([{ one: 1 }]);
  });

  it('dropDatabaseIfIdle never terminates a session, even when called repeatedly', async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await dropDatabaseIfIdle(testUrl, HELD_OPEN)).toBe('in-use');
    }
    expect((await heldOpenClient?.query('select 1 as one'))?.rows).toEqual([{ one: 1 }]);
  });

  it('dropDatabaseIfIdle drops an idle database, and a second call on the missing name is a harmless drop', async () => {
    const scratch = `${testDatabaseName}_fresh_${hex()}`;
    await recreateDatabase(connectionStringFor(scratch));
    try {
      expect(await existingDatabaseNames()).toContain(scratch);
      expect(await dropDatabaseIfIdle(testUrl, scratch)).toBe('dropped');
      expect(await existingDatabaseNames()).not.toContain(scratch);
      expect(await dropDatabaseIfIdle(testUrl, scratch)).toBe('dropped');
    } finally {
      await dropDatabase(connectionStringFor(scratch));
    }
  });

  it('a database that gains a session between listing and dropping is reported in-use, not dropped', async () => {
    const racing = `${testDatabaseName}_fresh_${hex()}`;
    await recreateDatabase(connectionStringFor(racing));
    const client = new pg.Client({ connectionString: connectionStringFor(racing) });
    try {
      const listed = (await listDatabaseSessionCounts(testUrl)).find(({ name }) => name === racing);
      expect(listed?.sessions).toBe(0); // planned as idle...
      await client.connect(); // ...then a session arrives
      expect(await dropDatabaseIfIdle(testUrl, racing)).toBe('in-use');
      expect(await existingDatabaseNames()).toContain(racing);
    } finally {
      await client.end().catch(() => undefined);
      await dropDatabase(connectionStringFor(racing));
    }
  });

  describe('the real script with --dry-run', () => {
    it(
      'exits 0, lists idle databases under "would drop" and the held-open one under "in use", and drops nothing',
      async () => {
        // Only the names this file owns: sibling files create and drop their own databases in
        // parallel, so the server's full list is not stable across the child process.
        const watched = async (): Promise<ReadonlyArray<string>> =>
          (await existingDatabaseNames()).filter((name) => OWNED.includes(name));
        const before = await watched();
        expect([...before].sort()).toEqual([...OWNED].sort());

        const run = await runClean(['--dry-run'], {
          TEST_DATABASE_URL: testUrl,
          DATABASE_URL: testUrl,
        });

        expect(run.code, run.stderr).toBe(0);
        const lines = run.stderr.split('\n');
        const wouldDrop = lines.find((line) => line.startsWith('would drop')) ?? '';
        const inUse = lines.find((line) => line.startsWith('in use')) ?? '';
        expect(wouldDrop).toContain(IDLE);
        expect(wouldDrop).toContain(IDLE_INGEST);
        expect(wouldDrop).not.toContain(HELD_OPEN);
        expect(inUse).toContain(HELD_OPEN);
        expect(inUse).not.toContain(IDLE);
        expect(run.stderr).toMatch(/nothing was dropped/i);
        expect(await watched()).toEqual(before);
      },
      TIMEOUT_MS,
    );

    it(
      'never lists look-alikes, the test database, the dev database or production, in either list',
      async () => {
        const run = await runClean(['--dry-run'], {
          TEST_DATABASE_URL: testUrl,
          DATABASE_URL: testUrl,
        });
        const lists = run.stderr
          .split('\n')
          .filter((line) => line.startsWith('would drop') || line.startsWith('in use'))
          .join('\n');
        for (const lookalike of LOOKALIKES) {
          expect(lists).not.toContain(lookalike);
        }
        // Names are comma separated: compare whole entries.
        const entries = new Set(
          lists
            .split('\n')
            .flatMap((line) => line.slice(line.indexOf(':') + 1).split(','))
            .map((entry) => entry.trim()),
        );
        for (const protectedName of [
          testDatabaseName,
          'justus',
          'justus_test',
          'justus_production',
          'postgres',
        ]) {
          expect(entries.has(protectedName)).toBe(false);
        }
      },
      TIMEOUT_MS,
    );

    it(
      'does not print the connection string or password',
      async () => {
        const run = await runClean(['--dry-run'], { TEST_DATABASE_URL: testUrl });
        const password = new URL(testUrl).password;
        if (password.length > 0) {
          expect(run.stderr).not.toContain(password);
          expect(run.stdout).not.toContain(password);
        }
        expect(run.stderr).not.toMatch(/postgres(ql)?:\/\//);
      },
      TIMEOUT_MS,
    );
  });

  describe('exit codes and usage', () => {
    it.each([['--force'], ['--dry-run', '--force'], ['--dryrun'], ['-n']])(
      'argv %j: exit 1 with DB_SCRIPT_USAGE, before any server is contacted (even with no environment)',
      async (...argv) => {
        const run = await runClean(argv, {});
        expect(run.code).toBe(1);
        expect(run.stderr).toContain('DB_SCRIPT_USAGE');
        expect(run.stderr).toContain('Usage: just db-clean-test [--dry-run]');
        expect(run.stderr).not.toContain('ENV_INVALID');
      },
      TIMEOUT_MS,
    );

    it(
      'a missing TEST_DATABASE_URL is DB_CONFIGURATION, exit 1',
      async () => {
        const run = await runClean(['--dry-run'], { DATABASE_URL: testUrl });
        expect(run.code).toBe(1);
        expect(run.stderr).toContain('DB_CONFIGURATION');
        expect(run.stderr).toContain('TEST_DATABASE_URL');
      },
      TIMEOUT_MS,
    );

    it(
      'an unreachable server is a failure (exit 1), never a silent success',
      async () => {
        const unreachable = 'postgres://justus:pw@localhost:1/anything_test';
        const run = await runClean(['--dry-run'], {
          TEST_DATABASE_URL: unreachable,
          DATABASE_URL: unreachable,
        });
        expect(run.code).toBe(1);
        expect(run.stderr).not.toMatch(/nothing was dropped/i);
      },
      TIMEOUT_MS,
    );
  });
});
