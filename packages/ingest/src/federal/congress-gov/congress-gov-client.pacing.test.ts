/**
 * M1-13 U2: the Congress.gov client judges its pacing against the key's x-ratelimit-limit once, on
 * the first response that carries a parsable header. Recorded bodies replayed through a real
 * HttpClient; the header is set per test.
 */
import { createHttpClient, createLogger, type FetchFunction } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { RateAboveKeyLimitError } from '../../common/errors.js';
import { createReplayFetch, FROZEN_CLOCK, TEST_API_KEY } from '../testing/federal-fixtures.js';
import {
  createCongressGovClient,
  KEY_ALLOWS_MORE_LOG_MESSAGE,
  KEY_BELOW_DEFAULT_PACING_LOG_MESSAGE,
} from './congress-gov-client.js';
import { type CongressGovPacing, congressGovPacing } from './congress-gov-pacing.js';

/** What the header says on each successive response; the last entry repeats. null drops it. */
function withKeyLimits(limits: readonly (string | null)[]) {
  const replay = createReplayFetch();
  let responses = 0;
  const fetch: FetchFunction = async (url, init) => {
    const response = await replay.fetch(url, init);
    const limit = limits[Math.min(responses, limits.length - 1)] ?? null;
    responses += 1;
    const headers = new Headers(response.headers);
    if (limit === null) {
      headers.delete('x-ratelimit-limit');
    } else {
      headers.set('x-ratelimit-limit', limit);
    }
    return new Response(await response.text(), { status: response.status, headers });
  };
  return { fetch, requestedUrls: replay.requestedUrls };
}

function capturedLogger() {
  const raw: string[] = [];
  const logger = createLogger({
    level: 'debug',
    destination: { write: (line: string) => raw.push(line) },
  });
  return {
    logger,
    lines: (): readonly Record<string, unknown>[] =>
      raw
        .flatMap((line) => line.split('\n'))
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

function clientWith(limits: readonly (string | null)[], pacing: CongressGovPacing) {
  const replay = withKeyLimits(limits);
  const captured = capturedLogger();
  const client = createCongressGovClient({
    http: createHttpClient({ fetch: replay.fetch, clock: FROZEN_CLOCK, random: () => 0 }),
    apiKey: TEST_API_KEY,
    pacing,
    logger: captured.logger,
  });
  return { client, requestedUrls: replay.requestedUrls, lines: captured.lines };
}

describe('the Congress.gov client checks --rate against x-ratelimit-limit', () => {
  it('--rate 25000 on a 20,000 key: the first call fails after one request, later calls send nothing', async () => {
    const { client, requestedUrls } = clientWith(['20000'], congressGovPacing(25_000));
    const first = await client.getMember('B001299').catch((error: unknown) => error);
    expect(first).toBeInstanceOf(RateAboveKeyLimitError);
    expect(first).toMatchObject({
      code: 'INGEST_RATE_ABOVE_KEY_LIMIT',
      requestsPerHour: 25_000,
      keyLimitPerHour: 20_000,
    });
    expect(String((first as Error).message)).toBe(
      "--rate 25000 exceeds this key's x-ratelimit-limit of 20000 requests per hour; rerun with --rate 20000 or less, leaving headroom for any other process using the key",
    );
    expect(requestedUrls).toHaveLength(1);
    await expect(client.listStateMembers(119, 'IN')).rejects.toBeInstanceOf(RateAboveKeyLimitError);
    await expect(client.getHouseVoteMembers(119, 2, 100)).rejects.toBeInstanceOf(
      RateAboveKeyLimitError,
    );
    expect(requestedUrls).toHaveLength(1);
  });

  it('--rate 15000 on a 20,000 key is silent', async () => {
    const { client, lines } = clientWith(['20000'], congressGovPacing(15_000));
    await client.getMember('B001299');
    await client.listStateMembers(119, 'IN');
    expect(lines()).toEqual([]);
  });

  it('the default pacing on a 20,000 key logs one info line naming --rate, however many calls', async () => {
    const { client, lines } = clientWith(['20000'], congressGovPacing(undefined));
    await client.getMember('B001299');
    await client.listStateMembers(119, 'IN');
    await client.getMember('B001299');
    expect(lines()).toEqual([
      expect.objectContaining({
        level: 30,
        msg: KEY_ALLOWS_MORE_LOG_MESSAGE,
        keyLimitPerHour: 20_000,
        requestsPerHour: 5_000,
        advice: expect.stringContaining('--rate'),
      }),
    ]);
  });

  it('the default pacing on a 1,000 key logs one warning advising --rate 1000, and keeps working', async () => {
    const { client, lines } = clientWith(['1000'], congressGovPacing(undefined));
    await client.getMember('B001299');
    await client.getMember('B001299');
    expect(lines()).toEqual([
      expect.objectContaining({
        level: 40,
        msg: KEY_BELOW_DEFAULT_PACING_LOG_MESSAGE,
        keyLimitPerHour: 1_000,
        requestsPerHour: 5_000,
        advice: 'pass --rate 1000',
      }),
    ]);
  });

  it('no header on the first response: judged on the next one that carries it', async () => {
    const { client, requestedUrls } = clientWith([null, '20000'], congressGovPacing(25_000));
    await expect(client.getMember('B001299')).resolves.toBeDefined();
    await expect(client.getMember('B001299')).rejects.toBeInstanceOf(RateAboveKeyLimitError);
    expect(requestedUrls).toHaveLength(2);
  });

  it('an unparsable header counts as absent', async () => {
    const { client, lines } = clientWith(['unlimited', '20000'], congressGovPacing(undefined));
    await client.getMember('B001299');
    expect(lines()).toEqual([]);
    await client.getMember('B001299');
    expect(lines().map((line) => line['msg'])).toEqual([KEY_ALLOWS_MORE_LOG_MESSAGE]);
  });

  it('without a pacing option the client assumes the default and stays silent by default', async () => {
    const replay = withKeyLimits(['20000']);
    const client = createCongressGovClient({
      http: createHttpClient({ fetch: replay.fetch, clock: FROZEN_CLOCK, random: () => 0 }),
      apiKey: TEST_API_KEY,
    });
    await expect(client.getMember('B001299')).resolves.toBeDefined();
    expect(client.rateLimitStatus()?.limit).toBe(20_000);
  });
});
