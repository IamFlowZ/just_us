/**
 * Acceptance tests for the `ingest federal` CLI command, independent of the implementer's own tests:
 * `--dry-run` end to end through the real command wiring, commander's bare-`--hydrate`-flag parsing
 * (its "boolean flag with an optional value" quirk) flowing correctly into validation, and every
 * invalid argument being reported together on one exit-2 failure.
 */
import { ingestRuns, legislators } from '@just-us/db';
import { createSecret, type Env } from '@just-us/shared';
import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';
import { EXIT_CODES } from '../federal/run-federal-ingest.js';
import { seedReferenceData } from '../federal/testing/federal-database.js';
import {
  createReplayFetch,
  FROZEN_CLOCK,
  TEST_API_KEY,
} from '../federal/testing/federal-fixtures.js';
import { captureLogger } from '../federal/testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { registerFederalCommand, runFederalCommand } from './federal.js';

const database = useIsolatedTestDatabase();

function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    DATABASE_URL: createSecret('DATABASE_URL', database.connectionString),
    CONGRESS_API_KEY: TEST_API_KEY,
    LOG_LEVEL: 'silent',
    ...overrides,
  };
}

function overrides(env: Env) {
  const replay = createReplayFetch();
  return {
    replay,
    value: {
      loadEnv: () => env,
      clock: FROZEN_CLOCK,
      fetch: replay.fetch,
      logger: captureLogger().logger,
    },
  };
}

describe('runFederalCommand: --dry-run end to end', () => {
  it('exits 0 and writes nothing at all, not even an ingest_runs row', async () => {
    await seedReferenceData(database.db);
    const { value } = overrides(testEnv());
    const exitCode = await runFederalCommand({ only: 'members', dryRun: true }, value);
    expect(exitCode).toBe(EXIT_CODES.ok);
    expect(await database.db.select().from(legislators)).toEqual([]);
    expect(await database.db.select().from(ingestRuns)).toEqual([]);
  });
});

describe('registerFederalCommand: real commander parsing of a bare --hydrate flag', () => {
  it('parses --hydrate with no value as present (true), which parseFederalOptions then rejects for --only members', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { value } = overrides(testEnv());
    const program = new Command('ingest');
    registerFederalCommand(program, value);

    await program.parseAsync(['federal', '--only', 'members', '--hydrate'], { from: 'user' });

    // If commander had parsed a bare --hydrate as absent, this combination would be valid (exit 0);
    // it is rejected specifically because --hydrate was seen, proving the flag's optional-value form
    // reached parseFederalOptions as true, not undefined.
    expect(process.exitCode).toBe(EXIT_CODES.invalidUsage);
    expect(errors.mock.calls[0]?.[0]).toContain('--hydrate');
    errors.mockRestore();
    process.exitCode = 0;
  });
});

describe('runFederalCommand: every invalid argument is reported on one exit-2 failure', () => {
  it('names both a bad --congress and an unparsable --since in the same error', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { replay, value } = overrides(testEnv());
    const exitCode = await runFederalCommand({ congress: '999', since: 'not-a-date' }, value);
    expect(exitCode).toBe(EXIT_CODES.invalidUsage);
    expect(replay.requestedUrls).toEqual([]); // no I/O before validation finishes
    const message = errors.mock.calls[0]?.[0] as string;
    expect(message).toContain('--congress');
    expect(message).toContain('--since');
    errors.mockRestore();
  });
});
