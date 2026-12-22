/**
 * M1-08 AC7 / design §4.6.5 (tester): the recipes the backfill runbook and the operator use pass their
 * arguments through the real `just` and the real justfile exactly as typed. Complements the
 * implementer's argv test with `lookup` (an address must reach the CLI as one word and never be
 * echoed), the new `ingest federal` flags, argument-looking values, and the rule the production runbook
 * leans on: a `DATABASE_URL` set in the shell wins over `.env`. Touches neither the database nor the
 * network: `just --set node_ts` swaps the runner for a Node one-liner that prints what it received.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TIMEOUT_MS = 60_000;
const ARGV_PRINTER = "node -e 'console.log(JSON.stringify(process.argv.slice(1)))' --";
const ENV_PRINTER = "node -e 'console.log(JSON.stringify(process.env.DATABASE_URL ?? null))' --";

interface RecipeRun {
  readonly argv: readonly string[];
  readonly stderr: string;
}

async function runRecipe(
  printer: string,
  recipeAndArguments: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return execFileAsync('just', ['--set', 'node_ts', printer, ...recipeAndArguments], {
    cwd: REPO_ROOT,
    timeout: TIMEOUT_MS,
    env,
  });
}

async function argvOf(recipeAndArguments: readonly string[]): Promise<RecipeRun> {
  const { stdout, stderr } = await runRecipe(ARGV_PRINTER, recipeAndArguments);
  const parsed: unknown = JSON.parse(stdout.trim());
  if (!Array.isArray(parsed) || !parsed.every((word) => typeof word === 'string')) {
    throw new Error(`argv printer printed something else: ${stdout}`);
  }
  return { argv: parsed, stderr };
}

describe('lookup passes an address as one word, verbatim, and never echoes it', () => {
  const ADDRESSES = [
    '200 W Washington St, Indianapolis, IN 46204',
    "1 O'Neill Pl; echo pwned `id` $(whoami) #IN",
    '  leading and trailing spaces  ',
    '--help',
    '',
  ];

  it.each(ADDRESSES)('delivers %j to the geo CLI untouched', async (address) => {
    const { argv, stderr } = await argvOf(['lookup', address]);
    expect(argv).toEqual(['packages/geo/src/cli.ts', address]);
    // The recipe starts with `@`, so just does not print the command line (privacy rule).
    if (address.trim() !== '') {
      expect(stderr).not.toContain(address.trim());
    }
    expect(stderr).not.toMatch(/packages\/geo\/src\/cli\.ts/);
  });

  it('keeps several quoted words as several argv words', async () => {
    const { argv } = await argvOf(['lookup', '200 W Washington St', 'Indianapolis, IN 46204']);
    expect(argv).toEqual([
      'packages/geo/src/cli.ts',
      '200 W Washington St',
      'Indianapolis, IN 46204',
    ]);
  });
});

describe('ingest and qa carry every flag of the runbook as separate words', () => {
  it.each([
    [
      ['ingest', 'federal', '--congress', '119', '--only', 'votes', '--allow-stale-menu'],
      [
        'packages/ingest/src/cli.ts',
        'federal',
        '--congress',
        '119',
        '--only',
        'votes',
        '--allow-stale-menu',
      ],
    ],
    [
      ['ingest', 'federal', '--max-vanished', '0', '--dry-run'],
      ['packages/ingest/src/cli.ts', 'federal', '--max-vanished', '0', '--dry-run'],
    ],
    [
      ['ingest', 'federal', '--only', 'bills', '--hydrate', 'all'],
      ['packages/ingest/src/cli.ts', 'federal', '--only', 'bills', '--hydrate', 'all'],
    ],
    [
      [
        'ingest',
        'indiana',
        '--session',
        '2026',
        '--from-bulk',
        'https://data.openstates.org/csv/latest/IN_2026_csv_x.zip',
      ],
      [
        'packages/ingest/src/cli.ts',
        'indiana',
        '--session',
        '2026',
        '--from-bulk',
        'https://data.openstates.org/csv/latest/IN_2026_csv_x.zip',
      ],
    ],
    [
      ['ingest', 'indiana', '--session', '2026', '--bill', 'HB 1001', '--bill', 'SR 3', '--full'],
      [
        'packages/ingest/src/cli.ts',
        'indiana',
        '--session',
        '2026',
        '--bill',
        'HB 1001',
        '--bill',
        'SR 3',
        '--full',
      ],
    ],
    [['qa'], ['packages/ingest/src/cli.ts', 'qa']],
    [
      ['qa', '--json'],
      ['packages/ingest/src/cli.ts', 'qa', '--json'],
    ],
    [
      ['qa', '--bogus', 'a b'],
      ['packages/ingest/src/cli.ts', 'qa', '--bogus', 'a b'],
    ],
    [['board'], ['tools/board.ts']],
    [
      ['board', '--help'],
      ['tools/board.ts', '--help'],
    ],
    [
      ['card', 'M1-08'],
      ['tools/board.ts', 'card', 'M1-08'],
    ],
    [
      ['card', 'M1 08; rm -rf /'],
      ['tools/board.ts', 'card', 'M1 08; rm -rf /'],
    ],
  ] as const)(
    'just %j → %j',
    async (recipeAndArguments, expected) => {
      expect((await argvOf(recipeAndArguments)).argv).toEqual(expected);
    },
    TIMEOUT_MS,
  );

  it('does not let an argument that looks like a just option change what just does', async () => {
    // After the recipe name everything belongs to the recipe, even `--dry-run` or `--set`.
    const { argv } = await argvOf(['ingest', 'federal', '--dry-run', '--set', 'x', 'y']);
    expect(argv).toEqual(['packages/ingest/src/cli.ts', 'federal', '--dry-run', '--set', 'x', 'y']);
  });
});

describe('the production runbook’s safety rule (design §4.6.5)', () => {
  // A dummy that names no real database (`.invalid` never resolves): the printer only echoes it.
  const SHELL_DATABASE_URL = 'postgres://runbook-test:unused@db.invalid:5432/shell_value_wins';

  it('a DATABASE_URL set in the shell wins over the one in .env', async () => {
    const { stdout } = await runRecipe(ENV_PRINTER, ['qa'], {
      ...process.env,
      DATABASE_URL: SHELL_DATABASE_URL,
    });
    expect(JSON.parse(stdout.trim())).toBe(SHELL_DATABASE_URL);
  });

  it('without a shell value the recipe still gets the .env one (so an unprefixed run targets dev)', async () => {
    const { DATABASE_URL: _removed, ...withoutDatabaseUrl } = process.env;
    const { stdout } = await runRecipe(ENV_PRINTER, ['qa'], withoutDatabaseUrl);
    const value: unknown = JSON.parse(stdout.trim());
    // .env is git-ignored and absent in some checkouts; when present it names the dev database.
    expect(value === null || (typeof value === 'string' && value.endsWith('/justus'))).toBe(true);
  });
});

describe('bad flags are refused before any database or network access (exit 2 for federal)', () => {
  /** An unreachable database and no way to reach a source: only argument validation can answer. */
  const OFFLINE_ENV: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: 'postgres://justus:justus@127.0.0.1:1/unreachable',
  };

  async function ingest(args: readonly string[]) {
    try {
      const { stdout, stderr } = await execFileAsync('just', ['ingest', ...args], {
        cwd: REPO_ROOT,
        timeout: TIMEOUT_MS,
        env: OFFLINE_ENV,
      });
      return { code: 0, stdout, stderr };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
    }
  }

  it.each([
    [
      ['federal', '--max-vanished', 'x'],
      ['--max-vanished: must be a non-negative integer, got "x"'],
    ],
    [
      ['federal', '--only', 'bills', '--allow-stale-menu', '--max-vanished', '-1'],
      [
        'Invalid arguments (3 problems)',
        '--max-vanished: must be a non-negative integer, got "-1"',
        '--max-vanished: needs the votes step, but --only is bills',
        '--allow-stale-menu: needs the votes step, but --only is bills',
      ],
    ],
    [['federal', '--congress', '99'], ['--congress: must be between 117 and 119']],
    [['federal', '--since', '2999-01-01'], ['--since: must not be in the future']],
  ] as const)(
    'just ingest %j exits 2 and says why',
    async (args, expectedLines) => {
      const result = await ingest(args);
      expect(result.code).toBe(2);
      expect(result.stdout).toBe('');
      for (const line of expectedLines) {
        expect(result.stderr).toContain(line);
      }
    },
    TIMEOUT_MS,
  );

  it(
    'Indiana’s own validation still refuses contradictory flags (its exit code is 1, as in M1-06)',
    async () => {
      const result = await ingest(['indiana', '--from-bulk', 'x', '--full']);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('--full, --from-bulk are mutually exclusive');
    },
    TIMEOUT_MS,
  );
});

describe('the board recipes through the real board tool', () => {
  it(
    '`just card M1-08` prints the card, and a quoted multi-word id reaches the tool as ONE word',
    async () => {
      const { stdout } = await execFileAsync('just', ['card', 'M1-08'], {
        cwd: REPO_ROOT,
        timeout: TIMEOUT_MS,
      });
      expect(stdout).toContain('id: M1-08');
      let failure: { code: number; stderr: string } | undefined;
      try {
        await execFileAsync('just', ['card', 'M1 08'], { cwd: REPO_ROOT, timeout: TIMEOUT_MS });
      } catch (error) {
        failure = error as { code: number; stderr: string };
      }
      expect(failure?.code).toBe(1);
      // "M1 08" as a single word: had it split, the tool would have looked up "M1".
      expect(failure?.stderr).toContain('no card with id M1 08');
    },
    TIMEOUT_MS,
  );

  it(
    '`just board` lists the columns',
    async () => {
      const { stdout } = await execFileAsync('just', ['board'], {
        cwd: REPO_ROOT,
        timeout: TIMEOUT_MS,
      });
      // Empty columns are skipped by the renderer (an empty backlog is a normal state near launch),
      // so assert on the one column that always has cards once anything has shipped.
      expect(stdout).toMatch(/^DONE \(\d+\)/m);
    },
    TIMEOUT_MS,
  );
});
