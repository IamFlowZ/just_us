/**
 * `ingest qa` end to end against an isolated database: text and `--json` on stdout, and the exit
 * codes (0 clean, 3 a failing check, 2 invalid usage or environment, 1 an unexpected error).
 */
import { legislativeSessions, seedAll, votes } from '@just-us/db';
import { createSecret, type Env, loadEnv } from '@just-us/shared';
import { Command } from 'commander';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { QA_CHECK_IDS, QA_REPORT_SCHEMA_VERSION } from '../qa/qa-report.js';
import { QA_EXIT_CODES, registerQaCommand, runQaCommand } from './qa.js';

const database = useIsolatedTestDatabase();
const CLOCK = {
  now: (): number => Date.parse('2026-10-01T16:00:00Z'),
  sleep: () => Promise.resolve(),
};

function testEnv(databaseUrl: string = database.connectionString): Env {
  return { DATABASE_URL: createSecret('DATABASE_URL', databaseUrl), LOG_LEVEL: 'silent' };
}

function captureStdout(): { readonly write: (text: string) => void; readonly text: () => string } {
  const chunks: string[] = [];
  return { write: (text) => chunks.push(text), text: () => chunks.join('') };
}

async function seedIndianaVoteWithoutPositions(): Promise<void> {
  const [session] = await database.db
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(and(eq(legislativeSessions.level, 'state'), eq(legislativeSessions.identifier, '2026')));
  await database.db.insert(votes).values({
    level: 'state',
    chamber: 'house',
    source: 'openstates',
    sourceId: 'in:2026:house:rc:1',
    sessionId: session?.id ?? '',
    votedOn: '2026-02-10',
    question: 'HB 1 - 3rd Reading',
    result: 'Passed',
  });
}

describe('runQaCommand', () => {
  let errors: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    await seedAll(database.db);
    errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errors.mockRestore();
  });

  it('prints the text report and exits 0 when no check fails', async () => {
    const stdout = captureStdout();
    const exit = await runQaCommand(
      {},
      { loadEnv: () => testEnv(), clock: CLOCK, writeStdout: stdout.write },
    );
    expect(exit).toBe(QA_EXIT_CODES.ok);
    expect(stdout.text()).toMatch(/^just qa: data-quality report at 2026-10-01T16:00:00\.000Z/);
    expect(stdout.text()).toContain('\nCHECKS\n');
    expect(stdout.text()).toContain('\nIDENTITY\n');
  });

  it('prints one parseable JSON document with --json', async () => {
    const stdout = captureStdout();
    const exit = await runQaCommand(
      { json: true },
      { loadEnv: () => testEnv(), clock: CLOCK, writeStdout: stdout.write },
    );
    expect(exit).toBe(QA_EXIT_CODES.ok);
    const parsed = JSON.parse(stdout.text()) as {
      readonly schemaVersion: number;
      readonly checks: readonly { readonly id: string }[];
      readonly tables: readonly unknown[];
    };
    expect(parsed.schemaVersion).toBe(QA_REPORT_SCHEMA_VERSION);
    expect(parsed.checks.map((qaCheck) => qaCheck.id)).toEqual([...QA_CHECK_IDS]);
    expect(parsed.tables.length).toBeGreaterThan(0);
  });

  it('exits 3 when a check fails', async () => {
    await seedIndianaVoteWithoutPositions();
    const stdout = captureStdout();
    const exit = await runQaCommand(
      {},
      { loadEnv: () => testEnv(), clock: CLOCK, writeStdout: stdout.write },
    );
    expect(exit).toBe(QA_EXIT_CODES.checksFailed);
    expect(stdout.text()).toMatch(/FAIL\s+indiana-votes-have-positions/);
  });

  it('exits 2 on an invalid environment, before touching the database', async () => {
    const stdout = captureStdout();
    const exit = await runQaCommand({}, { loadEnv: () => loadEnv({}), writeStdout: stdout.write });
    expect(exit).toBe(QA_EXIT_CODES.invalidUsage);
    expect(stdout.text()).toBe('');
    expect(String(errors.mock.calls[0]?.[0])).toContain('DATABASE_URL');
  });

  it('exits 2 on an unknown option or argument, through commander', async () => {
    const stdout = captureStdout();
    const program = new Command('ingest');
    registerQaCommand(program, {
      loadEnv: () => {
        throw new Error('the environment must not be read');
      },
      writeStdout: stdout.write,
    });
    await program.parseAsync(['qa', '--scope', 'indiana'], { from: 'user' });
    expect(process.exitCode).toBe(QA_EXIT_CODES.invalidUsage);
    expect(String(errors.mock.calls[0]?.[0])).toContain('unknown arguments: --scope indiana');
    await program.parseAsync(['qa', 'two words'], { from: 'user' });
    expect(process.exitCode).toBe(QA_EXIT_CODES.invalidUsage);
    expect(stdout.text()).toBe('');
    process.exitCode = 0;
  });

  it('exits 1 with "ingest qa failed" when the database is unreachable', async () => {
    const stdout = captureStdout();
    const exit = await runQaCommand(
      {},
      {
        loadEnv: () => testEnv('postgres://justus:justus@127.0.0.1:1/unreachable'),
        clock: CLOCK,
        writeStdout: stdout.write,
      },
    );
    expect(exit).toBe(QA_EXIT_CODES.failure);
    expect(String(errors.mock.calls.at(-1)?.[0])).toMatch(/^ingest qa failed: /);
    expect(stdout.text()).toBe('');
  });
});
