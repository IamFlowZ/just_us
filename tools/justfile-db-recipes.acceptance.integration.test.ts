/**
 * M1-09 A12, A13, A20 through the real `just` and the real justfile: `just check` runs the
 * migration zero-diff step, `db-check-migrations` passes on the repository and fails (listing the
 * files drizzle-kit would write) on a migrations copy that lacks the latest migration, no scratch
 * copy survives, and `db-reset` / `db-clean-test` hand their arguments to the scripts. Touches no
 * database: the argv cases swap the runner (`just --set node_ts`) for a printer.
 */
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const DB_PACKAGE = join(REPO_ROOT, 'packages', 'db');
const TIMEOUT_MS = 120_000;
const ARGV_PRINTER = "node -e 'console.log(JSON.stringify(process.argv.slice(1)))' --";

interface JustRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function just(argv: ReadonlyArray<string>): Promise<JustRun> {
  try {
    const { stdout, stderr } = await execFileAsync('just', [...argv], {
      cwd: REPO_ROOT,
      timeout: TIMEOUT_MS,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

/**
 * How long a scratch copy may take to disappear. Other files in the same run also call the recipe,
 * and their copies exist only while their drizzle-kit runs (seconds); a leaked copy never goes away.
 */
const SCRATCH_GRACE_MS = 30_000;
const SCRATCH_POLL_MS = 500;

/** Scratch copies still present once concurrent runs have had time to finish and clean up. */
async function scratchCopiesLeft(): Promise<ReadonlyArray<string>> {
  const list = async (): Promise<ReadonlyArray<string>> =>
    (await readdir(DB_PACKAGE)).filter((name) => name.startsWith('.drizzle-check-'));
  const deadline = Date.now() + SCRATCH_GRACE_MS;
  let left = await list();
  while (left.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, SCRATCH_POLL_MS));
    left = await list();
  }
  return left;
}

describe('just check includes the migration zero-diff step (A13)', () => {
  it('lists db-check-migrations among check’s dependencies', async () => {
    const { stdout } = await just(['--show', 'check']);
    expect(stdout).toMatch(/^check: .*\bdb-check-migrations\b/m);
  });

  it(
    'passes on the repository and leaves no scratch copy',
    async () => {
      const result = await just(['db-check-migrations']);
      expect(result.code, result.stderr).toBe(0);
      expect(await scratchCopiesLeft()).toEqual([]);
    },
    TIMEOUT_MS,
  );

  describe('a migrations copy missing its latest migration', () => {
    let copy: string | undefined;

    beforeAll(async () => {
      copy = await mkdtemp(join(tmpdir(), 'm1-09-drizzle-'));
      await cp(join(DB_PACKAGE, 'drizzle'), copy, { recursive: true });
      const journalPath = join(copy, 'meta', '_journal.json');
      const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
        entries: Array<{ idx: number; tag: string }>;
      };
      const latest = journal.entries.at(-1);
      if (latest === undefined) {
        throw new Error('the committed journal has no entries');
      }
      await rm(join(copy, `${latest.tag}.sql`));
      await rm(join(copy, 'meta', `${String(latest.idx).padStart(4, '0')}_snapshot.json`));
      await writeFile(
        journalPath,
        JSON.stringify({ ...journal, entries: journal.entries.slice(0, -1) }, null, 2),
      );
    });

    afterAll(async () => {
      if (copy !== undefined) {
        await rm(copy, { recursive: true, force: true });
      }
    });

    it(
      'fails, naming the files drizzle-kit would write, and leaves no scratch copy',
      async () => {
        const result = await just([
          '--set',
          'drizzle_migrations',
          copy ?? '',
          'db-check-migrations',
        ]);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('disagree');
        expect(result.stderr).toContain('Only in');
        expect(await scratchCopiesLeft()).toEqual([]);
      },
      TIMEOUT_MS,
    );
  });
});

describe('db-reset and db-clean-test forward their arguments (A12, A20)', () => {
  it.each([
    [
      ['db-reset', '--i-know-this-is-remote'],
      ['packages/db/src/reset.ts', '--i-know-this-is-remote'],
    ],
    [['db-reset'], ['packages/db/src/reset.ts']],
    [
      ['db-clean-test', '--dry-run'],
      ['packages/db/src/clean-test-databases.ts', '--dry-run'],
    ],
  ] as const)('just %j → %j', async (recipeAndArguments, expected) => {
    const result = await just(['--set', 'node_ts', ARGV_PRINTER, ...recipeAndArguments]);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toEqual(expected);
  });
});
