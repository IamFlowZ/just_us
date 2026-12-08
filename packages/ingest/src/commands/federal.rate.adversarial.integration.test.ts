/**
 * M1-13 U2 (AC2), tester: `--rate` against the key's x-ratelimit-limit (the recorded responses carry
 * 20000) through the whole command, on every step, with logs captured. Replayed fixtures only.
 */
import { ingestRuns } from '@just-us/db';
import { createSecret, type Env } from '@just-us/shared';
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
import { runFederalCommand } from './federal.js';

const database = useIsolatedTestDatabase();
const KEY_LIMIT = 20_000;

function setup() {
  const env: Env = {
    DATABASE_URL: createSecret('DATABASE_URL', database.connectionString),
    CONGRESS_API_KEY: TEST_API_KEY,
    LOG_LEVEL: 'silent',
  };
  const replay = createReplayFetch();
  const captured = captureLogger();
  return {
    replay,
    captured,
    value: {
      loadEnv: () => env,
      clock: FROZEN_CLOCK,
      fetch: replay.fetch,
      logger: captured.logger,
    },
  };
}

const congressRequests = (urls: readonly string[]): readonly string[] =>
  urls.filter((url) => new URL(url).hostname === 'api.congress.gov');

describe('--rate against the key limit, whole-command', () => {
  it('a full run with --rate above the limit sends exactly one api.congress.gov request in total, exits 1', async () => {
    await seedReferenceData(database.db);
    const { replay, value } = setup();
    const exit = await runFederalCommand({ rate: String(KEY_LIMIT + 1), hydrate: 'all' }, value);
    expect(exit).toBe(EXIT_CODES.stepFailed);
    expect(congressRequests(replay.requestedUrls)).toHaveLength(1);
    const runs = await database.db.select().from(ingestRuns);
    expect(
      runs.some(
        (run) => run.status === 'failed' && /INGEST_RATE_ABOVE_KEY_LIMIT/.test(run.error ?? ''),
      ),
    ).toBe(true);
    expect(
      runs.filter((run) => run.status === 'succeeded' && run.scope.startsWith('federal:bills')),
    ).toEqual([]);
  });

  it('--only bills with --rate above the limit also fails after one request, writing no watermark', async () => {
    await seedReferenceData(database.db);
    const { replay, value } = setup();
    expect(await runFederalCommand({ only: 'bills', rate: '999999', hydrate: 'all' }, value)).toBe(
      EXIT_CODES.stepFailed,
    );
    expect(congressRequests(replay.requestedUrls).length).toBeLessThanOrEqual(1);
    const runs = await database.db.select().from(ingestRuns);
    for (const run of runs) {
      expect(run.watermark).toBeNull();
    }
  });

  it('--rate equal to the limit is accepted; the API key never reaches a log line', async () => {
    await seedReferenceData(database.db);
    const { value, captured } = setup();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await runFederalCommand({ only: 'members', rate: String(KEY_LIMIT) }, value)).toBe(
      EXIT_CODES.ok,
    );
    expect(JSON.stringify(captured.lines())).not.toContain('test-api-key-0000');
    expect(errors.mock.calls.flat().join('\n')).not.toContain('test-api-key-0000');
    errors.mockRestore();
  });

  it('the default pacing against a 20,000/h key logs one info hint naming --rate, no key, and still succeeds', async () => {
    await seedReferenceData(database.db);
    const { value, captured } = setup();
    expect(await runFederalCommand({ only: 'members' }, value)).toBe(EXIT_CODES.ok);
    const lines = JSON.stringify(captured.lines());
    expect(lines).not.toContain('test-api-key-0000');
    const hints = captured.lines().filter((line) => JSON.stringify(line).includes('--rate'));
    expect(hints.length).toBe(1);
  });

  it.each(['0', '-1', '1.5', '1e3', '0x10', ' ', '', 'abc', '5000x', '99999999999999999999'])(
    '--rate %j is invalid usage (exit 2) before any I/O',
    async (rate) => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { replay, value } = setup();
      const exit = await runFederalCommand(
        { rate },
        {
          ...value,
          loadEnv: () => {
            throw new Error('env must not be read');
          },
        },
      );
      errors.mockRestore();
      expect(exit).toBe(EXIT_CODES.invalidUsage);
      expect(replay.requestedUrls).toEqual([]);
    },
  );
});
