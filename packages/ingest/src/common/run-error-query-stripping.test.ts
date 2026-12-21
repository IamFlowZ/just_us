import {
  createHttpClient,
  createLogger,
  HttpRetryExhaustedError,
  instantClock,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { describeErrorForRun } from './errors.js';

/**
 * M1-15: what lands in `ingest_runs.error` (describeErrorForRun) for an exhausted network failure on a
 * private host carries no query, even when the transport echoes the full request URL. Invented address.
 */
describe('describeErrorForRun on a retry-exhausted network failure from a private host', () => {
  it('carries no part of the request query', async () => {
    const url = new URL('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress');
    url.searchParams.set('address', '200 Example Ave, Indianapolis, IN 46204');
    const client = createHttpClient({
      fetch: () =>
        Promise.reject(
          new TypeError('fetch failed', {
            cause: Object.assign(new Error(`connect ECONNREFUSED ${url.href}`), {
              code: 'ECONNREFUSED',
            }),
          }),
        ),
      clock: instantClock(),
      random: () => 0,
      logger: createLogger({ level: 'silent' }),
    });
    const thrown = await client.getJson(url, z.unknown()).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(HttpRetryExhaustedError);
    const described = describeErrorForRun(thrown);
    expect(described).toContain('HTTP_RETRY_EXHAUSTED');
    expect(described.toLowerCase()).not.toContain('example');
    expect(described).not.toContain('46204');
    expect(described).not.toMatch(/\?[A-Za-z0-9%+_=&.-]/);
  });
});
