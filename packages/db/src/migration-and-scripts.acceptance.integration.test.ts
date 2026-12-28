/**
 * Independent acceptance tests for card M1-02's migration, reset, and connectivity criteria:
 *   - "`just db-migrate` applies the generated migration to a fresh database; the migration is committed."
 *   - "`just db-reset` drops and recreates dev + test databases and migrates both."
 *   - "Integration tests fail fast with a clear message when TEST_DATABASE_URL is unreachable."
 *
 * `migrate.ts` and `reset.ts` read DATABASE_URL/TEST_DATABASE_URL from the environment rather than
 * hard-coding `justus`/`justus_test` (confirmed by reading the scripts), so both are exercised here
 * as real child processes against disposable, randomly-named throwaway databases on the same
 * Postgres server as TEST_DATABASE_URL — never against the shared dev or test database.
 *
 * M1-09: the scripts read the environment through `loadEnv()` (A11), `db-reset` refuses remote and
 * `*_production` databases before any statement (A12), scratch databases carry the throwaway shape
 * `db-clean-test` recognizes (A20), and nothing here mutates `process.env` (A18): children get
 * `{ ...process.env, ...overrides }` or an environment built by destructuring, and the unreachable
 * case injects its connection string. The refusal tests point at `.invalid` hosts or names that do
 * not exist, so a guard that failed would touch nothing real.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createDatabase } from './client.js';
import {
  dropDatabase,
  listDatabaseSessionCounts,
  parseDatabaseConnectionString,
  recreateDatabase,
} from './database-admin.js';
import { TestDatabaseUnavailableError } from './errors.js';
import { applyMigrations, MIGRATIONS_FOLDER } from './migrations.js';
import { buildFreshDatabaseConnectionString, withFreshDatabase } from './testing/fresh-database.js';
import {
  connectTestDatabase,
  resolveTestDatabaseConnectionString,
} from './testing/test-database.js';

const execFileAsync = promisify(execFile);
/** `packages/db`, resolved from this file's own location (`packages/db/src/`) so it works from any cwd. */
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Every table docs/design/schema.md documents (cross-checked in schema-conformance.*.test.ts). */
const EXPECTED_TABLE_COUNT = 20;
/**
 * Committed migrations: 0000_initial_schema (M1-02), 0001_soft_deletes (M1-10),
 * 0002_ingest_runs_source_modified_at (M1-08), 0003_summary_generator_lsa (M2-11), 0004_web_reader_role (M2-04),
 * 0005_term_date_sources (M2-17), 0006_page_views (M2-25) and 0007_subscriber_suppression (M4-02).
 */
const EXPECTED_MIGRATION_COUNT = 8;

/** The `tag` of every entry in the committed migration journal, in journal order. */
async function readJournalTags(): Promise<ReadonlyArray<string>> {
  const parsed: unknown = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  );
  const entries: unknown =
    typeof parsed === 'object' && parsed !== null && 'entries' in parsed ? parsed.entries : [];
  if (!Array.isArray(entries)) {
    throw new Error('meta/_journal.json: entries is not an array');
  }
  return entries.map((entry: unknown, index) => {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('tag' in entry) ||
      typeof entry.tag !== 'string'
    ) {
      throw new Error(`meta/_journal.json: entry ${index} has no tag`);
    }
    return entry.tag;
  });
}

/** A throwaway-shaped scratch database URL beside TEST_DATABASE_URL (nothing is created). */
function scratchDatabaseUrl(): string {
  return buildFreshDatabaseConnectionString(resolveTestDatabaseConnectionString());
}

/** TEST_DATABASE_URL's server, pointed at `databaseName` (nothing is created). */
function sameServerUrl(databaseName: string): string {
  const url = new URL(resolveTestDatabaseConnectionString());
  url.pathname = `/${databaseName}`;
  return url.toString();
}

/** How a failed child process rejects (`execFile`'s error). */
interface ChildFailure {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** The parent environment without one variable: built by destructuring, never by `delete`. */
function environmentWithout(variable: 'DATABASE_URL' | 'TEST_DATABASE_URL'): NodeJS.ProcessEnv {
  const { [variable]: _omitted, ...rest } = process.env;
  return rest;
}

/** Runs a package script as a child process with exactly `env`. */
function runScriptInEnvironment(
  scriptPath: string,
  env: NodeJS.ProcessEnv,
  scriptArguments: ReadonlyArray<string> = [],
) {
  return execFileAsync(
    process.execPath,
    ['--conditions=development', '--import', 'tsx', scriptPath, ...scriptArguments],
    { cwd: PACKAGE_ROOT, env },
  );
}

/** Runs a package script with the parent environment plus `overrides` (process.env is untouched). */
function runScript(
  scriptPath: string,
  overrides: Record<string, string | undefined>,
  scriptArguments: ReadonlyArray<string> = [],
) {
  return runScriptInEnvironment(scriptPath, { ...process.env, ...overrides }, scriptArguments);
}

/** Awaits a script run that must fail, and returns its exit code and output. */
async function expectScriptFailure(run: Promise<unknown>): Promise<ChildFailure> {
  try {
    await run;
  } catch (error) {
    return error as ChildFailure;
  }
  throw new Error('the script was expected to fail, but it exited 0');
}

/** Runs the script with `overrides`, expecting it to fail. */
function runFailingScript(
  scriptPath: string,
  overrides: Record<string, string | undefined>,
  scriptArguments: ReadonlyArray<string> = [],
): Promise<ChildFailure> {
  return expectScriptFailure(runScript(scriptPath, overrides, scriptArguments));
}

async function countBaseTables(connectionString: string): Promise<number> {
  const handle = createDatabase({ connectionString, maxConnections: 1 });
  try {
    const result = await handle.pool.query<{ count: number }>(
      `select count(*)::int as count from information_schema.tables
       where table_schema = 'public' and table_type = 'BASE TABLE'`,
    );
    return result.rows[0]?.count ?? 0;
  } finally {
    await handle.close();
  }
}

describe('migration and scripts: acceptance (M1-02)', () => {
  it('applying migrations to an already-migrated database is a no-op', async () => {
    await withFreshDatabase(async ({ handle, connectionString }) => {
      await applyMigrations(handle);
      const tablesAfterFirst = await countBaseTables(connectionString);
      const migrationsAfterFirst = await handle.pool.query<{ count: number }>(
        'select count(*)::int as count from drizzle.__drizzle_migrations',
      );
      expect(migrationsAfterFirst.rows[0]?.count).toBe(EXPECTED_MIGRATION_COUNT);
      expect(tablesAfterFirst).toBe(EXPECTED_TABLE_COUNT);

      await applyMigrations(handle);

      const tablesAfterSecond = await countBaseTables(connectionString);
      const migrationsAfterSecond = await handle.pool.query<{ count: number }>(
        'select count(*)::int as count from drizzle.__drizzle_migrations',
      );
      expect(migrationsAfterSecond.rows[0]?.count).toBe(EXPECTED_MIGRATION_COUNT);
      expect(tablesAfterSecond).toBe(EXPECTED_TABLE_COUNT);
    });
  }, 60_000);

  it('every generated migration file in the journal is committed, not just present on disk', async () => {
    const tags = await readJournalTags();
    expect(tags).toHaveLength(EXPECTED_MIGRATION_COUNT);
    for (const tag of tags) {
      const migrationFile = join(MIGRATIONS_FOLDER, `${tag}.sql`);
      const { stdout } = await execFileAsync(
        'git',
        ['ls-files', '--error-unmatch', migrationFile],
        { cwd: PACKAGE_ROOT },
      );
      expect(stdout.trim().length, `${tag}.sql is tracked by git`).toBeGreaterThan(0);
    }
  });

  it('the migrate script applies the migration to a fresh, disposable database (just db-migrate)', async () => {
    const targetUrl = scratchDatabaseUrl();
    // migrate.ts only migrates; it does not create the database, so create it empty first.
    await recreateDatabase(targetUrl);
    try {
      await runScript('src/migrate.ts', { DATABASE_URL: targetUrl });
      expect(await countBaseTables(targetUrl)).toBe(EXPECTED_TABLE_COUNT);
    } finally {
      await dropDatabase(targetUrl);
    }
  }, 30_000);

  it('the reset script drops, recreates, and migrates two disposable databases (just db-reset)', async () => {
    const devUrl = scratchDatabaseUrl();
    const testUrl = scratchDatabaseUrl();
    try {
      await runScript('src/reset.ts', { DATABASE_URL: devUrl, TEST_DATABASE_URL: testUrl });
      expect(await countBaseTables(devUrl)).toBe(EXPECTED_TABLE_COUNT);
      expect(await countBaseTables(testUrl)).toBe(EXPECTED_TABLE_COUNT);
    } finally {
      await dropDatabase(devUrl);
      await dropDatabase(testUrl);
    }
  }, 30_000);

  it('the reset script refuses when DATABASE_URL and TEST_DATABASE_URL name the same database', async () => {
    const sameUrl = scratchDatabaseUrl();
    // No pre-create and no cleanup needed: the equality check runs before either database is
    // touched, so this never creates `sameUrl`.
    await expect(
      runScript('src/reset.ts', { DATABASE_URL: sameUrl, TEST_DATABASE_URL: sameUrl }),
    ).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('must be different databases'),
    });
  }, 30_000);

  it('clean-test-databases --dry-run lists an idle throwaway database under "would drop" and drops nothing (just db-clean-test)', async () => {
    // Never run without --dry-run here: a server-wide sweep could drop another file's idle database.
    const throwawayUrl = buildFreshDatabaseConnectionString(resolveTestDatabaseConnectionString());
    const { databaseName } = parseDatabaseConnectionString(throwawayUrl);
    await recreateDatabase(throwawayUrl);
    try {
      const { stderr } = await runScript('src/clean-test-databases.ts', {}, ['--dry-run']);

      const wouldDrop = stderr.split('\n').find((line) => line.startsWith('would drop (idle): '));
      expect(wouldDrop?.split(': ')[1]?.split(', ')).toContain(databaseName);
      expect(stderr).toContain('nothing was dropped');
      const stillThere = await listDatabaseSessionCounts(throwawayUrl);
      expect(stillThere.map(({ name }) => name)).toContain(databaseName);
    } finally {
      await dropDatabase(throwawayUrl);
    }
  }, 30_000);

  it('clean-test-databases rejects an unknown argument before reading the environment', async () => {
    await expect(runScript('src/clean-test-databases.ts', {}, ['--force'])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('DB_SCRIPT_USAGE: db-clean-test does not accept "--force"'),
    });
  }, 30_000);

  it('connectTestDatabase fails fast with an actionable message when the port is unreachable', async () => {
    // Port 1 is a reserved, unlisted port: connections to it refuse immediately rather than hang.
    // Injected, never written to process.env: sibling files in this worker read it (M1-09 A18).
    const unreachable = { connectionString: 'postgres://justus:justus@localhost:1/justus_test' };
    // Wall-clock by nature (M2-20): a hang guard, asserting the failure arrives at once rather than
    // after a timeout; the bound is orders of magnitude above the expected cost, not a performance
    // budget.
    const startedAt = Date.now();
    await expect(connectTestDatabase(unreachable)).rejects.toBeInstanceOf(
      TestDatabaseUnavailableError,
    );
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    await expect(connectTestDatabase(unreachable)).rejects.toThrow(/just up/);
  });

  it('the migrate script reports a missing DATABASE_URL through loadEnv (ENV_INVALID)', async () => {
    const failure = await expectScriptFailure(
      runScriptInEnvironment('src/migrate.ts', environmentWithout('DATABASE_URL')),
    );

    expect(failure.code).toBe(1);
    expect(failure.stderr).toContain('ENV_INVALID: Invalid environment');
    expect(failure.stderr).toContain('DATABASE_URL: missing');
  }, 30_000);

  it('the reset script requires TEST_DATABASE_URL, which it recreates too', async () => {
    const failure = await expectScriptFailure(
      runScriptInEnvironment('src/reset.ts', environmentWithout('TEST_DATABASE_URL')),
    );

    expect(failure.code).toBe(1);
    expect(failure.stderr).toContain('DB_CONFIGURATION: TEST_DATABASE_URL is not set');
  }, 30_000);
});

describe('the db-reset guard (M1-09 A12)', () => {
  /** A remote server that never resolves: reaching it fails with ENOTFOUND, never touches anything. */
  const REMOTE_URL = 'postgres://u:p@db.example.invalid:5432/justus_x';

  it('refuses a remote DATABASE_URL before connecting to anything', async () => {
    const failure = await runFailingScript('src/reset.ts', {
      DATABASE_URL: REMOTE_URL,
      TEST_DATABASE_URL: scratchDatabaseUrl(),
    });

    expect(failure.code).toBe(1);
    expect(failure.stderr).toContain(
      'DB_RESET_REFUSED: Refusing to reset DATABASE_URL (db.example.invalid:5432/justus_x): it is not on this machine.',
    );
    expect(failure.stderr).toContain('--i-know-this-is-remote');
    expect(failure.stderr).not.toContain('ENOTFOUND');
  }, 30_000);

  it('lets a remote DATABASE_URL through with --i-know-this-is-remote (it then fails to connect)', async () => {
    // The remote database is reset first, so its connection error stops the script before the
    // local test URL (a fresh name that is never created) is touched.
    const testUrl = scratchDatabaseUrl();
    try {
      const failure = await runFailingScript(
        'src/reset.ts',
        { DATABASE_URL: REMOTE_URL, TEST_DATABASE_URL: testUrl },
        ['--i-know-this-is-remote'],
      );

      expect(failure.code).toBe(1);
      expect(failure.stderr).toContain('ENOTFOUND');
      expect(failure.stderr).not.toContain('DB_RESET_REFUSED');
    } finally {
      await dropDatabase(testUrl);
    }
  }, 30_000);

  it('refuses a *_production database even with --i-know-this-is-remote', async () => {
    // Neither database exists; a broken guard would create them, and the finally drops them.
    const productionNamedUrl = sameServerUrl('m1_09_guard_production');
    const testUrl = scratchDatabaseUrl();
    try {
      const failure = await runFailingScript(
        'src/reset.ts',
        { DATABASE_URL: productionNamedUrl, TEST_DATABASE_URL: testUrl },
        ['--i-know-this-is-remote'],
      );

      expect(failure.code).toBe(1);
      expect(failure.stderr).toContain('DB_RESET_REFUSED: Refusing to reset DATABASE_URL');
      expect(failure.stderr).toContain('databases named *_production are never reset');
    } finally {
      await dropDatabase(productionNamedUrl);
      await dropDatabase(testUrl);
    }
  }, 30_000);

  it('refuses a *_production TEST_DATABASE_URL too', async () => {
    const devUrl = scratchDatabaseUrl();
    const productionNamedUrl = sameServerUrl('m1_09_guard_test_production');
    try {
      const failure = await runFailingScript('src/reset.ts', {
        DATABASE_URL: devUrl,
        TEST_DATABASE_URL: productionNamedUrl,
      });

      expect(failure.code).toBe(1);
      expect(failure.stderr).toContain('DB_RESET_REFUSED: Refusing to reset TEST_DATABASE_URL');
    } finally {
      await dropDatabase(devUrl);
      await dropDatabase(productionNamedUrl);
    }
  }, 30_000);

  it('rejects an unknown argument before reading the environment (DB_SCRIPT_USAGE)', async () => {
    const failure = await runFailingScript('src/reset.ts', { DATABASE_URL: REMOTE_URL }, [
      '--force',
    ]);

    expect(failure.code).toBe(1);
    expect(failure.stderr).toContain('DB_SCRIPT_USAGE: db-reset does not accept "--force"');
    expect(failure.stderr).toContain('Usage: just db-reset [--i-know-this-is-remote]');
  }, 30_000);
});
