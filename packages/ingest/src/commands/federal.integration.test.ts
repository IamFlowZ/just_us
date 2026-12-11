import { ingestRuns, legislators } from '@just-us/db';
import { type Clock, createSecret, type Env } from '@just-us/shared';
import { describe, expect, it, vi } from 'vitest';
import { withTryAdvisoryLock } from '../common/advisory-lock.js';
import { EXIT_CODES, FEDERAL_INGEST_ADVISORY_LOCK_KEY } from '../federal/run-federal-ingest.js';
import { seedReferenceData } from '../federal/testing/federal-database.js';
import {
  createReplayFetch,
  FIXED_NOW,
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

  it('--rate 3600 paces api.congress.gov at one request per second after the burst of 10 (M1-13 U2)', async () => {
    await seedReferenceData(database.db);
    // A clock that advances by every sleep, so the limiter's waits are measurable.
    const sleeps: number[] = [];
    let current = FIXED_NOW;
    const clock: Clock = {
      now: () => current,
      sleep: (ms) => {
        sleeps.push(ms);
        current += ms;
        return Promise.resolve();
      },
    };
    const { replay, value } = overrides(testEnv());
    expect(await runFederalCommand({ only: 'members', rate: '3600' }, { ...value, clock })).toBe(
      EXIT_CODES.ok,
    );
    // 12 requests: 10 leave with the burst, the 11th and 12th each wait one token (1 s at 3,600/h).
    expect(replay.requestedUrls).toHaveLength(12);
    expect(sleeps).toHaveLength(2);
    for (const sleep of sleeps) {
      expect(sleep).toBeGreaterThanOrEqual(990);
      expect(sleep).toBeLessThanOrEqual(1_010);
    }
  });

  it("--rate above the key's x-ratelimit-limit fails the step after one request and exits 1 (M1-13 U2)", async () => {
    await seedReferenceData(database.db);
    const { replay, value } = overrides(testEnv());
    // The recorded responses carry x-ratelimit-limit 20000.
    expect(await runFederalCommand({ only: 'members', rate: '25000' }, value)).toBe(
      EXIT_CODES.stepFailed,
    );
    expect(replay.requestedUrls).toHaveLength(1);
    const [run] = await database.db.select().from(ingestRuns);
    expect(run?.status).toBe('failed');
    expect(run?.error).toMatch(/^INGEST_RATE_ABOVE_KEY_LIMIT: --rate 25000 exceeds/);
  });

  it('--rate 0 exits 2 before the environment is read (M1-13 U2)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { replay, value } = overrides(testEnv());
    expect(
      await runFederalCommand(
        { rate: '0' },
        {
          ...value,
          loadEnv: () => {
            throw new Error('env must not be read');
          },
        },
      ),
    ).toBe(EXIT_CODES.invalidUsage);
    expect(replay.requestedUrls).toEqual([]);
    expect(errors.mock.calls[0]?.[0]).toContain('--rate');
    errors.mockRestore();
  });
});
