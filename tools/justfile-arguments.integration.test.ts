/**
 * M1-08 P7 (the M1-07 review's re-check, now a test): recipe arguments reach the commands as shell
 * positionals ("$@"), so a quoted multi-word argument arrives as one argv word. Integration tier
 * because it spawns processes; it touches neither the database nor the network.
 *
 * `just --set node_ts …` swaps the recipes' runner for a Node one-liner that prints its argv as JSON,
 * so every recipe line runs exactly as written, minus the command itself.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Prints the arguments after `--` as one JSON array on stdout. */
const ARGV_PRINTER = "node -e 'console.log(JSON.stringify(process.argv.slice(1)))' --";
const PROCESS_TIMEOUT_MS = 60_000;

/** The argv a recipe hands its command, through the real `just` and the real justfile. */
async function argvOf(recipeAndArguments: readonly string[]): Promise<readonly string[]> {
  const { stdout } = await execFileAsync(
    'just',
    ['--set', 'node_ts', ARGV_PRINTER, ...recipeAndArguments],
    { cwd: REPO_ROOT, timeout: PROCESS_TIMEOUT_MS },
  );
  const parsed: unknown = JSON.parse(stdout.trim());
  if (!Array.isArray(parsed) || !parsed.every((word) => typeof word === 'string')) {
    throw new Error(`argv printer printed something else: ${stdout}`);
  }
  return parsed;
}

describe('justfile recipes pass arguments as positionals', () => {
  it.each([
    [
      [
        'ingest',
        'federal',
        '--congress',
        '119',
        '--since',
        '2026-09-01',
        '--only',
        'votes',
        '--max-vanished',
        '6',
      ],
      [
        'packages/ingest/src/cli.ts',
        'federal',
        '--congress',
        '119',
        '--since',
        '2026-09-01',
        '--only',
        'votes',
        '--max-vanished',
        '6',
      ],
    ],
    [
      ['ingest', 'indiana', '--bill', 'HB 1065', '--bill', 'SB164'],
      ['packages/ingest/src/cli.ts', 'indiana', '--bill', 'HB 1065', '--bill', 'SB164'],
    ],
    [
      ['qa', '--json'],
      ['packages/ingest/src/cli.ts', 'qa', '--json'],
    ],
    [
      ['qa', '--json', 'two words'],
      ['packages/ingest/src/cli.ts', 'qa', '--json', 'two words'],
    ],
    [
      ['board', 'a b'],
      ['tools/board.ts', 'a b'],
    ],
    [
      ['card', 'M1-08'],
      ['tools/board.ts', 'card', 'M1-08'],
    ],
    [
      ['card', 'M1 08'],
      ['tools/board.ts', 'card', 'M1 08'],
    ],
  ] as const)(
    'just %j → %j',
    async (recipeAndArguments, expected) => {
      expect(await argvOf(recipeAndArguments)).toEqual(expected);
    },
    PROCESS_TIMEOUT_MS,
  );

  it(
    'passes shell metacharacters through verbatim (no splicing into the command line)',
    async () => {
      const tricky = "HB 1065; echo $HOME `id` #1 O'Brien";
      expect(await argvOf(['ingest', 'indiana', '--bill', tricky])).toEqual([
        'packages/ingest/src/cli.ts',
        'indiana',
        '--bill',
        tricky,
      ]);
    },
    PROCESS_TIMEOUT_MS,
  );

  it('every recipe with parameters passes "$@" or "$1", and none splices {{ARGS}}', () => {
    const justfile = readFileSync(`${REPO_ROOT}/justfile`, 'utf8');
    expect(justfile).not.toContain('{{ARGS}}');
    expect(justfile).toMatch(/^set positional-arguments := true$/m);
    const recipes = [...justfile.matchAll(/^([a-z][a-z-]*)((?: [^:\n]+)?):\n((?:[ \t]+.*\n?)*)/gm)];
    const withParameters = recipes.filter(([, , parameters]) => (parameters ?? '').trim() !== '');
    expect(withParameters.map(([, name]) => name)).toEqual(
      expect.arrayContaining(['test', 'ingest', 'lookup', 'qa', 'board', 'card']),
    );
    for (const [, name, , body] of withParameters) {
      expect(body ?? '', `recipe ${name}`).toMatch(/"\$@"|"\$1"/);
    }
  });

  it(
    'the real `just qa --help` reaches commander and exits 0',
    async () => {
      const { stdout } = await execFileAsync('just', ['qa', '--help'], {
        cwd: REPO_ROOT,
        timeout: PROCESS_TIMEOUT_MS,
      });
      expect(stdout).toContain('Usage: ingest qa [options]');
      expect(stdout).toContain('--json');
    },
    PROCESS_TIMEOUT_MS,
  );
});
