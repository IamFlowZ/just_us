import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { FetchFunction } from './index.js';
import {
  createHttpClient,
  createLogger,
  createSecret,
  hasErrorCode,
  isErr,
  isJustUsError,
  isOk,
  isSecret,
  JustUsError,
  KNOWN_HOSTS,
  loadEnv,
  ok,
  requireHttpSuccess,
  SHARED_ERROR_CODES,
  summarizeSchemaIssues,
} from './index.js';

/**
 * Derived from the card's instruction to read the public surface (packages/shared/src/index.ts) as
 * part of the design: M1-04..07 import everything through this one barrel, so it must actually
 * expose (and correctly wire together) the pieces the design's §4 usage examples rely on.
 */
describe('public surface — every documented symbol is reachable from the one barrel', () => {
  it('exposes KNOWN_HOSTS with the documented hostnames', () => {
    expect(KNOWN_HOSTS.congressGov).toBe('api.congress.gov');
    expect(KNOWN_HOSTS.govInfo).toBe('api.govinfo.gov');
    expect(KNOWN_HOSTS.openStates).toBe('v3.openstates.org');
    expect(KNOWN_HOSTS.senateGov).toBe('www.senate.gov');
    expect(KNOWN_HOSTS.censusGeocoder).toBe('geocoding.geo.census.gov');
    expect(KNOWN_HOSTS.unitedStatesGitHubPages).toBe('unitedstates.github.io');
  });

  it('Result helpers round-trip through the barrel', () => {
    expect(isOk(ok(1))).toBe(true);
    expect(isErr(ok(1))).toBe(false);
  });

  it('error helpers recognise a JustUsError and its code through the barrel', () => {
    const error = new JustUsError({ code: SHARED_ERROR_CODES.HTTP_STATUS, message: 'x' });
    expect(isJustUsError(error)).toBe(true);
    expect(hasErrorCode(error, SHARED_ERROR_CODES.HTTP_STATUS)).toBe(true);
    expect(hasErrorCode(error, SHARED_ERROR_CODES.HTTP_ABORTED)).toBe(false);
  });

  it('Secret helpers round-trip through the barrel', () => {
    const secret = createSecret('TEST', 'value');
    expect(isSecret(secret)).toBe(true);
    expect(secret.reveal()).toBe('value');
  });

  it('summarizeSchemaIssues is reachable and usable against a real zod error (M1-06 cross-card export)', () => {
    const result = z.object({ a: z.string() }).safeParse({ a: 1 });
    if (result.success) {
      throw new Error('test setup expected safeParse to fail');
    }
    expect(summarizeSchemaIssues(result.error)[0]?.path).toBe('a');
  });
});

describe('public surface — the design §4(a) usage pattern composes end to end', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loadEnv → createLogger → createHttpClient → getJson, exactly as the design documents it', async () => {
    const env = loadEnv({
      DATABASE_URL: 'postgres://justus:justus@localhost:5433/justus',
      CONGRESS_API_KEY: 'test-key',
      LOG_LEVEL: 'debug',
    });
    const lines: string[] = [];
    const logger = createLogger({
      level: env.LOG_LEVEL,
      bindings: { component: 'ingest' },
      destination: {
        write: (chunk: string): boolean => {
          lines.push(chunk);
          return true;
        },
      },
    });
    const fetch: FetchFunction = async () =>
      new Response(
        JSON.stringify({
          members: [{ bioguideId: 'B001299', name: 'Banks' }],
          pagination: { count: 1 },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    // The design's own example constructs `createHttpClient({ logger })`; the test injects `fetch`
    // in the same call (in place of a real network) so the rest of the example runs unmodified.
    const http = createHttpClient({ fetch, logger });

    const memberListSchema = z.object({
      members: z.array(z.object({ bioguideId: z.string(), name: z.string() })),
      pagination: z.object({ count: z.number() }),
    });
    const url = new URL('https://api.congress.gov/v3/member/congress/119/IN');
    url.searchParams.set('currentMember', 'true');
    url.searchParams.set('format', 'json');

    const result = await http.getJson(url, memberListSchema, {
      headers: { 'X-Api-Key': env.CONGRESS_API_KEY?.reveal() ?? '' },
    });
    const { value, meta } = requireHttpSuccess(result);
    logger.info({ endpoint: meta.endpoint, count: value.pagination.count }, 'listed members');

    expect(value.members[0]?.bioguideId).toBe('B001299');
    const logged = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged.some((line) => line['msg'] === 'listed members' && line['count'] === 1)).toBe(
      true,
    );
    expect(logged.every((line) => line['component'] === 'ingest')).toBe(true);
  });
});
