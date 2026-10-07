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
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
  TEST_DATABASE_URL_VARIABLE,
} from './testing/test-database.js';

const execFileAsync = promisify(execFile);
/** `packages/db`, resolved from this file's own location (`packages/db/src/`) so it works from any cwd. */
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Every table docs/design/schema.md documents (cross-checked in schema-conformance.*.test.ts). */
const EXPECTED_TABLE_COUNT = 18;
/**
 * Committed migrations: 0000_initial_schema (M1-02), 0001_soft_deletes (M1-10) and
 * 0002_ingest_runs_source_modified_at (M1-08).
 */
const EXPECTED_MIGRATION_COUNT = 3;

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

function scratchDatabaseUrl(baseConnectionString: string, label: string): string {
  const url = new URL(baseConnectionString);
  url.pathname = `/justus_test_m1_02_scratch_${label}_${randomBytes(4).toString('hex')}`;
  return url.toString();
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

function runScript(
  scriptPath: string,
  env: Record<string, string | undefined>,
  scriptArguments: ReadonlyArray<string> = [],
) {
  return execFileAsync(
    process.execPath,
    ['--conditions=development', '--import', 'tsx', scriptPath, ...scriptArguments],
    { cwd: PACKAGE_ROOT, env: { ...process.env, ...env } },
  );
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
    const baseUrl = resolveTestDatabaseConnectionString();
    const targetUrl = scratchDatabaseUrl(baseUrl, 'migrate');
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
    const baseUrl = resolveTestDatabaseConnectionString();
    const devUrl = scratchDatabaseUrl(baseUrl, 'reset_dev');
    const testUrl = scratchDatabaseUrl(baseUrl, 'reset_test');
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
    const baseUrl = resolveTestDatabaseConnectionString();
    const sameUrl = scratchDatabaseUrl(baseUrl, 'reset_same');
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
    const originalUrl = process.env[TEST_DATABASE_URL_VARIABLE];
    // Port 1 is a reserved, unlisted port: connections to it refuse immediately rather than hang.
    process.env[TEST_DATABASE_URL_VARIABLE] = 'postgres://justus:justus@localhost:1/justus_test';
    try {
      const startedAt = Date.now();
      await expect(connectTestDatabase()).rejects.toBeInstanceOf(TestDatabaseUnavailableError);
      expect(Date.now() - startedAt).toBeLessThan(10_000);
      await expect(connectTestDatabase()).rejects.toThrow(/just up/);
    } finally {
      if (originalUrl === undefined) {
        delete process.env[TEST_DATABASE_URL_VARIABLE];
      } else {
        process.env[TEST_DATABASE_URL_VARIABLE] = originalUrl;
      }
    }
  });
});
