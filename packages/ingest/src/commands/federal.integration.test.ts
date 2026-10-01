import { ingestRuns, legislators } from '@just-us/db';
import { createSecret, type Env } from '@just-us/shared';
import { describe, expect, it, vi } from 'vitest';
import { withTryAdvisoryLock } from '../common/advisory-lock.js';
import { EXIT_CODES, FEDERAL_INGEST_ADVISORY_LOCK_KEY } from '../federal/run-federal-ingest.js';
import { seedReferenceData } from '../federal/testing/federal-database.js';
import {
  createReplayFetch,
  FROZEN_CLOCK,
  TEST_API_KEY,
} from '../federal/testing/federal-fixtures.js';
import { captureLogger } from '../federal/testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { runFederalCommand } from './federal.js';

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

describe('runFederalCommand', () => {
  it('exits 2 on invalid arguments before any I/O', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { replay, value } = overrides(testEnv());
    expect(
      await runFederalCommand(
        { only: 'senate', since: 'soon' },
        {
          ...value,
          loadEnv: () => {
            throw new Error('env must not be read');
          },
        },
      ),
    ).toBe(EXIT_CODES.invalidUsage);
    expect(replay.requestedUrls).toEqual([]);
    expect(errors.mock.calls[0]?.[0]).toContain('--only');
    errors.mockRestore();
  });

  it('exits 2 when CONGRESS_API_KEY is missing', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { CONGRESS_API_KEY: _key, ...withoutKey } = testEnv();
    const { replay, value } = overrides(withoutKey);
    expect(await runFederalCommand({ only: 'members' }, value)).toBe(EXIT_CODES.invalidUsage);
    expect(replay.requestedUrls).toEqual([]);
    expect(errors.mock.calls[0]?.[0]).toContain('CONGRESS_API_KEY');
    errors.mockRestore();
  });

  it('runs --only members end to end and exits 0', async () => {
    await seedReferenceData(database.db);
    const { replay, value } = overrides(testEnv());
    expect(await runFederalCommand({ only: 'members' }, value)).toBe(EXIT_CODES.ok);
    expect(replay.requestedUrls).toHaveLength(12);
    expect(await database.db.select().from(legislators)).toHaveLength(11);
    expect(await database.db.select().from(ingestRuns)).toHaveLength(1);
  });

  it('exits 1 while another run holds the lock', async () => {
    await seedReferenceData(database.db);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { value } = overrides(testEnv());
    const exitCode = await withTryAdvisoryLock(
      database.pool,
      FEDERAL_INGEST_ADVISORY_LOCK_KEY,
      () => runFederalCommand({ only: 'members' }, value),
    );
    expect(exitCode).toBe(EXIT_CODES.stepFailed);
    expect(errors.mock.calls[0]?.[0]).toContain('Another ingest run holds advisory lock');
    errors.mockRestore();
  });
});
