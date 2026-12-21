/**
 * Integration tier (M1-11): these spawn a real `just` process, an external tool, so they run with
 * the `*.integration.test.ts` files rather than with the I/O-free unit tests.
 *
 * Acceptance tests for the attack list's "argument quoting through `just lookup` (spaces, commas,
 * #, unicode) using a subprocess". These spawn the REAL `just lookup` recipe (child_process.spawn,
 * array argv -- no shell of our own in between) to prove the resident's address survives `just`'s
 * `{{ARGS}}` re-splitting and commander's variadic join intact.
 *
 * Network safety: every case here sets DATABASE_URL to a value that fails `envSchema` validation
 * before spawning. Argument parsing (parseLookupArguments) always runs BEFORE loadEnv() in
 * runLookupCli, so whatever the address ends up being, the process can only ever reach one of two
 * places: exit 2 (the address/flags were rejected) or exit 1 (env-invalid, meaning parsing
 * SUCCEEDED). Neither path constructs an HttpClient or a Database, so no network call and no
 * Postgres connection can happen here, however the quoting resolves -- including under a shell
 * metacharacter injection, where the worst case is an extra, harmless, local `echo`/`printf`.
 *
 * Where content (not just exit code) needs checking without ever having the CLI print the address
 * (it never does, by design), each case uses a length oracle: a payload is sized so that surviving
 * the trip intact keeps the joined address on one side of the 100-character limit, while the
 * specific corruption under test (truncation, command substitution, variable expansion) would move
 * it to the other side, flipping the observed exit code between 1 (valid; env-invalid) and 2
 * (usage; too-long).
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

/** packages/geo/src/command/ -> repo root (four levels up). */
const WORKTREE_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SUBPROCESS_TIMEOUT_MS = 15_000;
/** Fails envSchema's `postgres://` check, so loadEnv() always throws before any client is built. */
const SABOTAGED_DATABASE_URL = 'not-a-postgres-url';
const ENV_INVALID_MESSAGE = 'Invalid environment';
const INJECTION_MARKER = 'INJECTION_MARKER_9c4b1a';
const DOLLAR_PAYLOAD_VARIABLE = 'LOOKUP_TEST_QUOTING_PAYLOAD';
const DOLLAR_PAYLOAD_VALUE = 'Y'.repeat(110);
/** A command substitution whose OUTPUT is long but whose literal text is short (~18 chars). */
const BACKTICK_LENGTH_PROBE = '`yes X|head -c110`';

interface SubprocessResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function runLookupSubprocess(
  words: ReadonlyArray<string>,
  envOverrides: Readonly<Record<string, string>> = {},
): Promise<SubprocessResult> {
  try {
    const { stdout, stderr } = await execFileAsync('just', ['lookup', ...words], {
      cwd: WORKTREE_ROOT,
      env: { ...process.env, DATABASE_URL: SABOTAGED_DATABASE_URL, ...envOverrides },
      timeout: SUBPROCESS_TIMEOUT_MS,
      encoding: 'utf8',
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as {
      readonly code?: number | null;
      readonly stdout?: string;
      readonly stderr?: string;
      readonly signal?: string | null;
    };
    if (failure.signal != null) {
      throw new Error(
        `just lookup was killed by signal ${failure.signal} (likely hung -- possible network access)`,
      );
    }
    return {
      code: failure.code ?? null,
      stdout: failure.stdout ?? '',
      stderr: failure.stderr ?? '',
    };
  }
}

beforeAll(() => {
  if (!existsSync(`${WORKTREE_ROOT}justfile`)) {
    throw new Error(`Computed worktree root ${WORKTREE_ROOT} has no justfile; fix WORKTREE_ROOT`);
  }
});

describe('just lookup argument quoting (harness sanity)', () => {
  it('a whitespace-only address still exits 2 (usage) with an address-free "empty address" message, proving DATABASE_URL sabotage never masks argument validation', async () => {
    // Since the justfile quoting fix (`set positional-arguments := true` and `"$@"` in every
    // variadic recipe), a single all-whitespace argv word reaches node verbatim as one argv word --
    // it is no longer spliced into unquoted whitespace on the recipe's shell line. Commander
    // therefore sees one address word (not zero), so argument parsing succeeds structurally;
    // parseAddressInput then collapses and trims that word down to the empty string and reports
    // "empty", not commander's "missing-address" (that reason is covered by the no-arguments case
    // below). Both reasons are exit 2 with a safe, address-free message either way.
    const result = await runLookupSubprocess(['   ']);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/address is empty/i);
  });

  it('no address at all still exits 2 (usage) with "no address given", proving DATABASE_URL sabotage never masks argument validation', async () => {
    // Zero argv words is commander's actual "missing-address" case, distinct from the
    // whitespace-only case above (which supplies one argv word that normalizes to empty).
    const result = await runLookupSubprocess([]);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/no address given/i);
  });

  it('a normal, valid address reaches env validation (exit 1), proving the harness itself works', async () => {
    const result = await runLookupSubprocess([
      '200',
      'W',
      'Washington',
      'St,',
      'Indianapolis,',
      'IN',
      '46204',
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(ENV_INVALID_MESSAGE);
  });
});

describe("just lookup argument quoting (the attack list's minimum set: spaces, commas, #, unicode)", () => {
  it('spaces and commas across many argv words survive intact', async () => {
    const result = await runLookupSubprocess([
      '715',
      'S',
      'Calhoun',
      'St,',
      'Fort',
      'Wayne,',
      'IN',
      '46802',
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(ENV_INVALID_MESSAGE);
  });

  it('unicode letters (accented Latin, German eszett, CJK) survive intact', async () => {
    const result = await runLookupSubprocess(['Café', 'Núñez', '中文街', 'Straße', 'test']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(ENV_INVALID_MESSAGE);
  });

  it('a mid-word "#" with no leading space (e.g. "Apt#4") is a literal character, not a comment', async () => {
    const result = await runLookupSubprocess(['Apt#4', 'Indianapolis', 'IN']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(ENV_INVALID_MESSAGE);
  });

  it('a "#" preceded by a space (e.g. "Apt #4", a completely ordinary US address element) must not truncate the address', async () => {
    // Correct behaviour: the whole address (well over 100 chars) is too-long -> exit 2.
    // A shell-comment truncation bug drops everything from "#4," onward, leaving a short, VALID
    // prefix ("123 Main St, Apt") -> exit 1 instead. This is the length oracle.
    const result = await runLookupSubprocess(['123', 'Main', 'St,', 'Apt', '#4,', 'X'.repeat(100)]);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/longer than 100 characters/);
  });
});

describe('just lookup argument quoting (beyond the minimum set: shell metacharacters found while investigating "#")', () => {
  it('an apostrophe in an address (e.g. "O\'Brien", an ordinary Indiana surname) must not crash the recipe', async () => {
    const result = await runLookupSubprocess(['123', "O'Brien", 'Street', 'Indianapolis', 'IN']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(ENV_INVALID_MESSAGE);
  });

  it('a semicolon in an address must be a literal character, never a shell command separator', async () => {
    const result = await runLookupSubprocess(['123', 'Main', 'St', ';', 'echo', INJECTION_MARKER]);
    const combined = `${result.stdout}${result.stderr}`;
    expect(combined).not.toContain(INJECTION_MARKER);
  });

  it('a backtick command substitution in an address must not execute; it should stay short, literal text', async () => {
    const result = await runLookupSubprocess(['123', 'Main', BACKTICK_LENGTH_PROBE, 'St']);
    // Literal (safe): "123 Main `yes X|head -c110` St" (~34 chars) -> valid -> exit 1.
    // Executed (vulnerable): the backtick is replaced by 110 X's -> well over 100 -> exit 2.
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(ENV_INVALID_MESSAGE);
  });

  it('a $VARIABLE reference in an address must not expand; it should stay short, literal text', async () => {
    const result = await runLookupSubprocess(['123', 'Main', `$${DOLLAR_PAYLOAD_VARIABLE}`, 'St'], {
      [DOLLAR_PAYLOAD_VARIABLE]: DOLLAR_PAYLOAD_VALUE,
    });
    // Literal (safe): "123 Main $LOOKUP_TEST_QUOTING_PAYLOAD St" (~41 chars) -> valid -> exit 1.
    // Expanded (vulnerable): substituted with 110 Y's -> well over 100 -> exit 2.
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(ENV_INVALID_MESSAGE);
  });
});
