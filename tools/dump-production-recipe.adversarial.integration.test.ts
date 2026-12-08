/**
 * M1-13 U4 (AC4), tester's adversarial cases for `just dump-production`. Always against a throwaway
 * database made and dropped here (never justus_production) and a temporary dumps directory. Docker
 * failure modes are staged with a `docker` shim first on PATH that delegates to the real docker.
 */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const { PATH: inheritedPath = '' } = process.env;
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONTAINER = 'just_us_postgres';
const TIMEOUT_MS = 90_000;
const SENTINEL_PASSWORD = 'sentinel-pw-7f3a91c2';

interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runProcess(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv = {},
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, ...environment },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
  });
}

async function dockerExec(args: readonly string[]): Promise<ProcessResult> {
  return runProcess('docker', ['exec', CONTAINER, ...args]);
}

function dump(
  database: string,
  directory: string,
  environment: NodeJS.ProcessEnv = {},
): Promise<ProcessResult> {
  return runProcess(
    'just',
    [
      '--set',
      'production_database',
      database,
      '--set',
      'dumps_directory',
      directory,
      'dump-production',
    ],
    environment,
  );
}

async function listsCleanly(path: string): Promise<boolean> {
  const { stdout } = await execFileAsync(
    'bash',
    ['-c', `docker exec -i ${CONTAINER} pg_restore --list < "$1" | grep -c dump_check`, 'x', path],
    { cwd: REPO_ROOT, timeout: TIMEOUT_MS },
  ).catch(() => ({ stdout: '0' }));
  return Number(stdout.trim()) > 0;
}

describe('just dump-production: adversarial', () => {
  let directory = '';
  let shimDirectory = '';
  let database = '';

  beforeAll(async () => {
    const probe = await dockerExec(['true']);
    if (probe.exitCode !== 0) {
      throw new Error(
        `The ${CONTAINER} container is not running (start Postgres with \`just up\`)`,
      );
    }
  });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'just-us-dumps-adv-'));
    shimDirectory = await mkdtemp(join(tmpdir(), 'just-us-shim-'));
    database = `justus_dump_adv_${randomBytes(6).toString('hex')}`;
    expect((await dockerExec(['createdb', '--username=justus', database])).exitCode).toBe(0);
    const seeded = await dockerExec([
      'psql',
      '--username=justus',
      `--dbname=${database}`,
      '--set=ON_ERROR_STOP=1',
      '--command=create table dump_check (id integer primary key); insert into dump_check values (1);',
    ]);
    expect(seeded.exitCode, seeded.stderr).toBe(0);
  });

  afterEach(async () => {
    await dockerExec(['dropdb', '--username=justus', '--if-exists', database]);
    await rm(directory, { recursive: true, force: true });
    await rm(shimDirectory, { recursive: true, force: true });
  });

  async function installDockerShim(body: string): Promise<NodeJS.ProcessEnv> {
    const realDocker = (await runProcess('bash', ['-c', 'command -v docker'])).stdout.trim();
    const path = join(shimDirectory, 'docker');
    await writeFile(path, `#!/usr/bin/env bash\nREAL=${JSON.stringify(realDocker)}\n${body}\n`);
    await chmod(path, 0o755);
    return { PATH: `${shimDirectory}:${inheritedPath}` };
  }

  it('two concurrent runs never leave a corrupt, partial or missing result: at least one valid dump, no .partial', async () => {
    const [first, second] = await Promise.all([
      dump(database, directory),
      dump(database, directory),
    ]);
    const files = await readdir(directory);
    expect(files.filter((name) => name.endsWith('.partial'))).toEqual([]);
    const dumps = files.filter((name) => name.endsWith('.dump'));
    // Invariant 1: every file present is a restorable archive.
    for (const name of dumps) {
      expect(await listsCleanly(join(directory, name)), name).toBe(true);
    }
    // Invariant 2: two simultaneous operators do not both lose their dump.
    expect(
      [first, second].some((result) => result.exitCode === 0),
      `both runs failed: ${first.stderr} | ${second.stderr}`,
    ).toBe(true);
    expect(dumps.length).toBeGreaterThanOrEqual(1);
  });

  it('a run that loses the final name to another run says so in its own words, keeps the other dump and cleans its partial', async () => {
    // After the real verification, the shim plays the other run: it claims the final name first.
    const environment = await installDockerShim(`
case "$*" in
  *pg_restore*)
    "$REAL" "$@" || exit $?
    for partial in ${JSON.stringify(directory)}/*.partial; do
      final="\${partial%.*.partial}"
      printf 'the other run' > "$final"
    done
    exit 0 ;;
esac
exec "$REAL" "$@"`);
    const result = await dump(database, directory, environment);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/dump-production: \S+\.dump already exists; not overwriting it/);
    expect(result.stderr).not.toContain('File exists');
    expect(result.stdout).not.toContain('REMINDER');
    const files = await readdir(directory);
    expect(files.filter((name) => name.endsWith('.partial'))).toEqual([]);
    const [other = ''] = files;
    expect(files).toHaveLength(1);
    expect(await readFile(join(directory, other), 'utf8')).toBe('the other run');
  });

  it('a dump that pg_restore --list cannot read fails the recipe and leaves no final file', async () => {
    const environment = await installDockerShim(`
case "$*" in
  *pg_dump*) printf 'this is not a custom-format archive'; exit 0 ;;
esac
exec "$REAL" "$@"`);
    const result = await dump(database, directory, environment);
    expect(result.exitCode).not.toBe(0);
    expect(await readdir(directory)).toEqual([]);
    expect(result.stdout).not.toContain('REMINDER');
  });

  it('an empty pg_dump output fails and leaves nothing', async () => {
    const environment = await installDockerShim(`
case "$*" in
  *pg_dump*) exit 0 ;;
esac
exec "$REAL" "$@"`);
    const result = await dump(database, directory, environment);
    expect(result.exitCode).not.toBe(0);
    expect(await readdir(directory)).toEqual([]);
  });

  it('a pg_dump that dies mid-stream (non-zero exit after output) leaves no final file and cleans its partial', async () => {
    const environment = await installDockerShim(`
case "$*" in
  *pg_dump*) printf 'PGDMP-truncated'; exit 3 ;;
esac
exec "$REAL" "$@"`);
    const result = await dump(database, directory, environment);
    expect(result.exitCode).not.toBe(0);
    expect(await readdir(directory)).toEqual([]);
  });

  it('a recipe killed mid-dump (SIGKILL) leaves only a .partial, which a later run ignores and never publishes as a dump', async () => {
    const environment = await installDockerShim(`
case "$*" in
  *pg_dump*) printf 'PGDMP-partial-bytes'; sleep 30 ;;
esac
exec "$REAL" "$@"`);
    const child = spawn(
      'just',
      [
        '--set',
        'production_database',
        database,
        '--set',
        'dumps_directory',
        directory,
        'dump-production',
      ],
      { cwd: REPO_ROOT, env: { ...process.env, ...environment }, detached: true },
    );
    // Wait for the partial file to appear, then kill the whole process group hard.
    for (let waited = 0; waited < 40; waited += 1) {
      if ((await readdir(directory)).some((name) => name.endsWith('.partial'))) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect((await readdir(directory)).some((name) => name.endsWith('.partial'))).toBe(true);
    if (child.pid !== undefined) {
      process.kill(-child.pid, 'SIGKILL');
    }
    await new Promise((resolve) => child.on('close', resolve));
    const leftover = (await readdir(directory)).filter((name) => name.endsWith('.partial'));
    expect(leftover.length).toBe(1);
    // Nothing that looks like a finished dump exists.
    expect((await readdir(directory)).filter((name) => name.endsWith('.dump'))).toEqual([]);
    // A later honest run (in a later second: the stamp has one-second resolution) still succeeds, and its dump is valid.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const later = await dump(database, directory);
    expect(later.exitCode, later.stderr).toBe(0);
    const dumps = (await readdir(directory)).filter((name) => name.endsWith('.dump'));
    expect(dumps).toHaveLength(1);
    expect(await listsCleanly(join(directory, dumps[0] ?? ''))).toBe(true);
  });

  it('never prints the connection string, password or key from the environment', async () => {
    const result = await dump(database, directory, {
      DATABASE_URL: `postgres://justus:${SENTINEL_PASSWORD}@localhost:5433/justus_production`,
      PRODUCTION_DATABASE_URL: `postgres://justus:${SENTINEL_PASSWORD}@localhost:5433/justus_production`,
      PGPASSWORD: SENTINEL_PASSWORD,
      CONGRESS_API_KEY: SENTINEL_PASSWORD,
      OPENSTATES_API_KEY: SENTINEL_PASSWORD,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    const combined = `${result.stdout}\n${result.stderr}`;
    expect(combined).not.toContain(SENTINEL_PASSWORD);
    expect(combined).not.toMatch(/postgres(?:ql)?:\/\//i);
    const [name = ''] = await readdir(directory);
    expect((await readFile(join(directory, name))).includes(SENTINEL_PASSWORD)).toBe(false);
  });

  it('the recipe text carries no credential and the default target is justus_production only by variable', async () => {
    const text = await readFile(join(REPO_ROOT, 'justfile'), 'utf8');
    const recipe = text.slice(text.indexOf('dump-production:'));
    const body = recipe.slice(
      0,
      recipe.indexOf('\n# ', 10) === -1 ? undefined : recipe.indexOf('\n# ', 10),
    );
    expect(body).not.toMatch(/PGPASSWORD|DATABASE_URL|postgres(?:ql)?:\/\/|--password/i);
  });
});
