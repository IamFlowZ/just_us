/**
 * M1-13 U4 (AC4): `just dump-production` through the real `just`, the real justfile and the compose
 * Postgres container. It never touches justus_production: every run overrides `production_database`
 * with a throwaway database made here (and dropped in `finally`) and `dumps_directory` with a
 * temporary directory. Imports nothing from the packages, like the other `tools/` tests.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONTAINER = 'just_us_postgres';
const TIMEOUT_MS = 60_000;
const DUMP_NAME = /^(?<database>.+)-(?<stamp>\d{4}-\d{2}-\d{2}T\d{6}Z)\.dump$/;
const OWNER_READ_WRITE_ONLY = 0o600;
const PERMISSION_BITS = 0o777;

interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a command; a non-zero exit is a result, not a throw. */
async function run(command: string, args: readonly string[]): Promise<ProcessResult> {
  try {
    const { stdout, stderr } = await execFileAsync(command, [...args], {
      cwd: REPO_ROOT,
      timeout: TIMEOUT_MS,
      encoding: 'utf8',
    });
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: unknown; stdout?: unknown; stderr?: unknown };
    return {
      exitCode: typeof failed.code === 'number' ? failed.code : 1,
      stdout: typeof failed.stdout === 'string' ? failed.stdout : '',
      stderr: typeof failed.stderr === 'string' ? failed.stderr : String(error),
    };
  }
}

async function dockerExec(args: readonly string[]): Promise<ProcessResult> {
  return run('docker', ['exec', CONTAINER, ...args]);
}

/** `just --set production_database <database> --set dumps_directory <directory> dump-production`. */
async function dumpProduction(
  database: string,
  directory: string,
  withoutRowsOf: readonly string[] = [],
): Promise<ProcessResult> {
  return run('just', [
    '--set',
    'production_database',
    database,
    '--set',
    'dumps_directory',
    directory,
    ...(withoutRowsOf.length === 0
      ? []
      : ['--set', 'dump_without_rows_of', withoutRowsOf.join(' ')]),
    'dump-production',
  ]);
}

/** 'YYYY-MM-DDTHHMMSSZ' for an instant, as the recipe stamps it. */
function stampOf(instant: Date): string {
  return instant
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replaceAll(':', '');
}

describe('just dump-production', () => {
  let directory = '';
  let database = '';

  beforeAll(async () => {
    const probe = await dockerExec(['true']);
    if (probe.exitCode !== 0) {
      throw new Error(
        `The ${CONTAINER} container is not running (start Postgres with \`just up\`): ${probe.stderr}`,
      );
    }
  });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'just-us-dumps-'));
    database = `justus_dump_check_${randomBytes(6).toString('hex')}`;
  });

  afterEach(async () => {
    await dockerExec(['dropdb', '--username=justus', '--if-exists', database]);
    await rm(directory, { recursive: true, force: true });
  });

  async function createThrowawayDatabase(): Promise<void> {
    expect((await dockerExec(['createdb', '--username=justus', database])).exitCode).toBe(0);
    const seeded = await dockerExec([
      'psql',
      '--username=justus',
      `--dbname=${database}`,
      '--set=ON_ERROR_STOP=1',
      '--command=create table dump_check (id integer primary key, label text); insert into dump_check values (1, $$one$$);',
    ]);
    expect(seeded.exitCode, seeded.stderr).toBe(0);
  }

  it('writes one owner-only custom-format dump, names it by UTC time, and prints the restore and the reminder', async () => {
    await createThrowawayDatabase();
    const result = await dumpProduction(database, directory);
    expect(result.exitCode, result.stderr).toBe(0);

    const files = await readdir(directory);
    expect(files).toHaveLength(1);
    const [file = ''] = files;
    const match = DUMP_NAME.exec(file);
    expect(match?.groups?.['database']).toBe(database);
    expect(file).not.toContain('.partial');
    const path = join(directory, file);
    expect((await stat(path)).mode & PERMISSION_BITS).toBe(OWNER_READ_WRITE_ONLY);
    const bytes = await readFile(path);
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('PGDMP');

    expect(result.stdout).toContain(`Wrote ${path}`);
    expect(result.stdout).toContain('Restore: docker exec just_us_postgres createdb -U justus');
    expect(result.stdout).toContain(`pg_restore -U justus --no-owner -d <name> < ${path}`);
    expect(result.stdout).toContain(`REMINDER: copy ${path} off this laptop`);
    // No connection string, password or credential is ever printed.
    expect(`${result.stdout}${result.stderr}`).not.toMatch(/postgres(?:ql)?:\/\/|password/i);
  });

  it('the dump restores: its table of contents lists the throwaway table', async () => {
    await createThrowawayDatabase();
    const result = await dumpProduction(database, directory);
    expect(result.exitCode, result.stderr).toBe(0);
    const [file = ''] = await readdir(directory);
    const listed = await run('bash', [
      '-c',
      `docker exec -i ${CONTAINER} pg_restore --list < "$1"`,
      'list',
      join(directory, file),
    ]);
    expect(listed.exitCode, listed.stderr).toBe(0);
    expect(listed.stdout).toMatch(/TABLE public dump_check/);
  });

  /** What the monthly dump on the server leaves out (deploy/bin/just-us-dump, M4-01 §4.6). */
  const SUBSCRIBER_TABLES = ['subscribers', 'subscriber_districts', 'magic_link_tokens', 'sends'];

  it('a dump without the rows of the four subscriber tables restores with them empty, and every other row', async () => {
    await createThrowawayDatabase();
    const restored = `${database}_restored`;
    const statements = SUBSCRIBER_TABLES.map(
      (table) => `create table ${table} (id integer); insert into ${table} values (1);`,
    ).join(' ');
    const seeded = await dockerExec([
      ...['psql', '--username=justus', `--dbname=${database}`, '--set=ON_ERROR_STOP=1'],
      `--command=${statements}`,
    ]);
    expect(seeded.exitCode, seeded.stderr).toBe(0);
    const result = await dumpProduction(database, directory, SUBSCRIBER_TABLES);
    expect(result.exitCode, result.stderr).toBe(0);
    const [file = ''] = await readdir(directory);
    try {
      expect((await dockerExec(['createdb', '--username=justus', restored])).exitCode).toBe(0);
      const restore = await run('bash', [
        '-c',
        `docker exec -i ${CONTAINER} pg_restore --username=justus --exit-on-error -d "$2" < "$1"`,
        ...['restore', join(directory, file), restored],
      ]);
      expect(restore.exitCode, restore.stderr).toBe(0);
      const counts = await dockerExec([
        ...['psql', '--username=justus', `--dbname=${restored}`, '--tuples-only', '--no-align'],
        `--command=${['dump_check', ...SUBSCRIBER_TABLES].map((table) => `select count(*) from ${table};`).join(' ')}`,
      ]);
      expect(counts.stdout.trim().split('\n')).toEqual(['1', '0', '0', '0', '0']);
    } finally {
      await dockerExec(['dropdb', '--username=justus', '--if-exists', restored]);
    }
  });

  it('refuses to leave out the rows of a table that does not exist (a renamed one would be in the dump)', async () => {
    await createThrowawayDatabase();
    const result = await dumpProduction(database, directory, ['subscribers']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('subscribers is missing from the dump');
    expect(await readdir(directory)).toEqual([]);
  });

  it('a missing database fails, and leaves no file behind (not even the partial one)', async () => {
    const result = await dumpProduction(database, directory);
    expect(result.exitCode).not.toBe(0);
    expect(await readdir(directory)).toEqual([]);
  });

  it('never overwrites an existing dump', async () => {
    await createThrowawayDatabase();
    // Claim every name the recipe could pick in the next half minute.
    const now = Date.now();
    const claimed = Array.from(
      { length: 30 },
      (_, second) => `${database}-${stampOf(new Date(now + second * 1_000))}.dump`,
    );
    for (const name of claimed) {
      await writeFile(join(directory, name), 'an earlier dump');
    }
    const result = await dumpProduction(database, directory);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('already exists; not overwriting it');
    expect((await readdir(directory)).toSorted()).toEqual(claimed.toSorted());
    for (const name of claimed) {
      expect(await readFile(join(directory, name), 'utf8')).toBe('an earlier dump');
    }
  });

  it('defaults to justus_production in .claude/dumps, which git ignores', async () => {
    const database = await run('just', ['--evaluate', 'production_database']);
    const dumps = await run('just', ['--evaluate', 'dumps_directory']);
    expect(database.stdout.trim()).toBe('justus_production');
    expect(dumps.stdout.trim()).toBe('.claude/dumps');
    expect((await run('git', ['check-ignore', '.claude/dumps/x.dump'])).exitCode).toBe(0);
  });
});
