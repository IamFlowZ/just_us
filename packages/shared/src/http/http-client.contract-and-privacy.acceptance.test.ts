import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../logging/create-logger.js';
import {
  createHttpClient,
  DEFAULT_USER_AGENT,
  describeEndpoint,
  requireHttpSuccess,
} from './http-client.js';
import type { HttpStatusError } from './http-errors.js';
import type { FetchFunction, HttpMiss, HttpResult } from './http-types.js';
import { BODY_PREVIEW_WITHHELD, sha256Hex } from './response-body.js';
import { GEOCODER_STATEHOUSE_JSON, STATEHOUSE_ADDRESS } from './testing/research-samples.js';

interface FetchCall {
  readonly url: URL;
  readonly init: RequestInit;
}

function createQueuedFetch(steps: readonly Response[]): {
  readonly fetch: FetchFunction;
  readonly calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  let index = 0;
  const fetch: FetchFunction = async (url, init) => {
    calls.push({ url, init });
    const step = steps[index];
    index += 1;
    if (step === undefined) {
      throw new Error(`createQueuedFetch: no queued step for call #${index}`);
    }
    return step;
  };
  return { fetch, calls };
}

const okSchema = z.object({ ok: z.boolean() });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('DEFAULT_USER_AGENT — gate-1 decision 1', () => {
  it('is undefined (no header sent) but remains a named, fillable config slot', () => {
    expect(DEFAULT_USER_AGENT).toBeUndefined();
  });
});

describe('describeEndpoint', () => {
  it('renders METHOD origin+pathname without the query string when includeQuery is false', () => {
    const url = new URL(
      'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=x',
    );
    expect(describeEndpoint('GET', url, false)).toBe(
      'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
    );
  });

  it('includes the query string when includeQuery is true', () => {
    const url = new URL('https://api.congress.gov/v3/member/congress/119/IN?format=json');
    expect(describeEndpoint('GET', url, true)).toBe(
      'GET https://api.congress.gov/v3/member/congress/119/IN?format=json',
    );
  });
});

describe('programmer-error guards fail fast (CLAUDE.md: crash on unexpected states)', () => {
  it('rejects a non-URL argument instead of silently stringifying it', async () => {
    const { fetch } = createQueuedFetch([new Response('{}', { status: 200 })]);
    const client = createHttpClient({ fetch });
    // @ts-expect-error — deliberately passing a string to exercise the runtime guard.
    await expect(client.getJson('https://api.congress.gov/v3/member', okSchema)).rejects.toThrow(
      TypeError,
    );
  });

  it('rejects an unsupported protocol', async () => {
    const { fetch } = createQueuedFetch([new Response('{}', { status: 200 })]);
    const client = createHttpClient({ fetch });
    await expect(client.getJson(new URL('ftp://example.com/file'), okSchema)).rejects.toThrow(
      TypeError,
    );
  });

  it.each([0, -1, 1.5])('rejects an invalid maxAttempts (%s)', async (maxAttempts) => {
    const { fetch } = createQueuedFetch([new Response('{}', { status: 200 })]);
    const client = createHttpClient({ fetch });
    await expect(
      client.getJson(new URL('https://api.congress.gov/v3/member'), okSchema, { maxAttempts }),
    ).rejects.toThrow(RangeError);
  });

  it.each([0, -1, Number.NaN])('rejects an invalid timeoutMs (%s)', async (timeoutMs) => {
    const { fetch } = createQueuedFetch([new Response('{}', { status: 200 })]);
    const client = createHttpClient({ fetch });
    await expect(
      client.getJson(new URL('https://api.congress.gov/v3/member'), okSchema, { timeoutMs }),
    ).rejects.toThrow(RangeError);
  });

  it('rejects an invalid ifModifiedSince Date', async () => {
    const { fetch } = createQueuedFetch([new Response('{}', { status: 200 })]);
    const client = createHttpClient({ fetch });
    await expect(
      client.getJson(new URL('https://api.congress.gov/v3/member'), okSchema, {
        ifModifiedSince: new Date('not-a-real-date'),
      }),
    ).rejects.toThrow(RangeError);
  });
});

describe("a Secret used as a request header value never surfaces anywhere in the client's output", () => {
  it("an API-key header is absent from the thrown error's headers, bodyPreview, message, and meta.endpoint", async () => {
    const apiKey = 'super-secret-congress-api-key-value';
    const { fetch, calls } = createQueuedFetch([new Response('forbidden', { status: 403 })]);
    const client = createHttpClient({ fetch });
    await client
      .getJson(new URL('https://api.congress.gov/v3/member?format=json'), okSchema, {
        headers: { 'X-Api-Key': apiKey },
      })
      .catch((error: unknown) => {
        const statusError = error as HttpStatusError;
        expect(statusError.message).not.toContain(apiKey);
        expect(statusError.bodyPreview).not.toContain(apiKey);
        expect(JSON.stringify(statusError.headers)).not.toContain(apiKey);
        expect(statusError.endpoint).not.toContain(apiKey);
        expect(JSON.stringify(statusError.context)).not.toContain(apiKey);
      });
    // Confirm the key really was sent (so the test is meaningful), just never echoed back by the client.
    const headers = calls[0]?.init.headers as Headers;
    expect(headers.get('x-api-key')).toBe(apiKey);
  });
});

describe('ADVERSARIAL: a response whose Content-Length header lies', () => {
  it('an over-stated Content-Length does not corrupt the actual byte count or hash', async () => {
    const actualBody = 'short';
    const { fetch } = createQueuedFetch([
      new Response(actualBody, {
        status: 200,
        headers: { 'content-length': '999999', 'content-type': 'text/plain' },
      }),
    ]);
    const client = createHttpClient({ fetch });
    const result = await client.getText(new URL('https://api.congress.gov/v3/member'));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.value).toBe(actualBody);
      expect(result.value.meta.bodyBytes).toBe(new TextEncoder().encode(actualBody).byteLength);
      // The header is recorded verbatim (never trusted for parsing), independent of the true length.
      expect(result.value.meta.headers['content-length']).toBe('999999');
    }
  });

  it('an under-stated Content-Length does not truncate the actual body', async () => {
    const actualBody = 'a much longer body than the header claims';
    const { fetch } = createQueuedFetch([
      new Response(actualBody, {
        status: 200,
        headers: { 'content-length': '1', 'content-type': 'text/plain' },
      }),
    ]);
    const client = createHttpClient({ fetch });
    const result = await client.getText(new URL('https://api.congress.gov/v3/member'));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.value).toBe(actualBody);
      expect(result.value.meta.bodyBytes).toBe(new TextEncoder().encode(actualBody).byteLength);
    }
  });
});

describe('Census Geocoder privacy paths (M1-07 addendum: the query string and body echo the address)', () => {
  const CENSUS_URL = new URL(
    'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=200%20W%20Washington%20St&benchmark=Public_AR_Current&format=json',
  );

  it('never includes a body preview on a thrown status error', async () => {
    const { fetch } = createQueuedFetch([
      new Response('address=200 W Washington St could not be matched', { status: 400 }),
    ]);
    const client = createHttpClient({ fetch });
    await client.getJson(CENSUS_URL, okSchema).catch((error: unknown) => {
      expect((error as HttpStatusError).bodyPreview).toBe(BODY_PREVIEW_WITHHELD);
    });
  });

  it('never includes a body preview on an unexpected-content miss', async () => {
    const { fetch } = createQueuedFetch([
      new Response('<html>address echoed here</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    ]);
    const client = createHttpClient({ fetch });
    const result = await client.getJson(CENSUS_URL, okSchema);
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.kind === 'unexpected-content') {
      expect(result.error.bodyPreview).toBe(BODY_PREVIEW_WITHHELD);
    }
  });

  it('never includes the query string in meta.endpoint, even though the request itself carries it', async () => {
    const { fetch, calls } = createQueuedFetch([
      new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }),
    ]);
    const client = createHttpClient({ fetch });
    const result = await client.getJson(CENSUS_URL, okSchema);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.meta.endpoint).toBe(
        'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
      );
    }
    // The request sent to fetch still carries the real query (the server needs it); only logging/errors hide it.
    expect(calls[0]?.url.search).toContain('address=');
  });

  it('strips the query string from a captured redirect Location on a privacy-sensitive host', async () => {
    const { fetch } = createQueuedFetch([
      new Response(null, {
        status: 302,
        headers: {
          location:
            'https://geocoding.geo.census.gov/redirected?matchedAddress=200%20W%20Washington%20St',
        },
      }),
    ]);
    const client = createHttpClient({ fetch });
    const result = await client.getJson(CENSUS_URL, okSchema);
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.kind === 'not-found') {
      expect(result.error.location).toBe('https://geocoding.geo.census.gov/redirected');
      expect(result.error.location).not.toContain('matchedAddress');
    } else {
      expect.unreachable('expected a redirect miss');
    }
  });
});

describe('M1-12 AC6: misses from a captureBodyPreview:false host carry no body digest', () => {
  const SHA256_HEX = /[0-9a-f]{64}/;
  /** The Census request a resident's lookup makes: the address is the query string. */
  function censusLookupUrl(): URL {
    const url = new URL('https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress');
    url.searchParams.set('address', STATEHOUSE_ADDRESS);
    url.searchParams.set('benchmark', 'Public_AR_Current');
    url.searchParams.set('format', 'json');
    return url;
  }
  /** An HTML page that echoes the address, as a Census redirect target or error page may. */
  const ECHOING_HTML = `<html><body>No match for ${STATEHOUSE_ADDRESS}</body></html>`;

  function missOf<T>(result: HttpResult<T>): HttpMiss {
    if (result.ok) {
      throw new Error('expected a miss');
    }
    return result.error;
  }

  it('a 302 with an HTML body: a not-found miss whose meta has bodySha256 null, and nothing 64-hex reaches an error or a log line', async () => {
    const { fetch } = createQueuedFetch([
      new Response(ECHOING_HTML, {
        status: 302,
        headers: {
          location: `https://geocoding.geo.census.gov/redirected?address=${encodeURIComponent(STATEHOUSE_ADDRESS)}`,
          'content-type': 'text/html',
        },
      }),
    ]);
    const client = createHttpClient({ fetch });
    const result = await client.getJson(censusLookupUrl(), okSchema);
    const miss = missOf(result);
    expect(miss).toMatchObject({ kind: 'not-found', reason: 'redirect' });
    expect(miss.meta.bodySha256).toBeNull();
    expect(miss.meta.bodyBytes).toBe(new TextEncoder().encode(ECHOING_HTML).byteLength);

    let thrown: unknown;
    try {
      requireHttpSuccess(result);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'HTTP_UNEXPECTED_MISS' });
    const context = (thrown as { readonly context?: unknown }).context;
    expect(JSON.stringify(context)).not.toMatch(SHA256_HEX);
    const lines: string[] = [];
    const logger = createLogger({
      level: 'error',
      destination: { write: (line: string): boolean => lines.push(line) > 0 },
    });
    logger.error({ err: thrown }, 'geocoder lookup failed');
    expect(lines).toHaveLength(1);
    expect(lines.join('')).not.toMatch(SHA256_HEX);
  });

  it('a 404 with a body: bodySha256 null', async () => {
    const { fetch } = createQueuedFetch([new Response(ECHOING_HTML, { status: 404 })]);
    const client = createHttpClient({ fetch });
    const miss = missOf(await client.getJson(censusLookupUrl(), okSchema));
    expect(miss).toMatchObject({ kind: 'not-found', reason: 'status' });
    expect(miss.meta.bodySha256).toBeNull();
  });

  it('a 200 text/html (unexpected content): bodySha256 null', async () => {
    const { fetch } = createQueuedFetch([
      new Response(ECHOING_HTML, { status: 200, headers: { 'content-type': 'text/html' } }),
    ]);
    const client = createHttpClient({ fetch });
    const miss = missOf(await client.getJson(censusLookupUrl(), okSchema));
    expect(miss).toMatchObject({ kind: 'unexpected-content', bodyPreview: BODY_PREVIEW_WITHHELD });
    expect(miss.meta.bodySha256).toBeNull();
  });

  it('a Census success keeps its digest', async () => {
    const { fetch } = createQueuedFetch([
      new Response(GEOCODER_STATEHOUSE_JSON, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ]);
    const client = createHttpClient({ fetch });
    const result = await client.getJson(censusLookupUrl(), z.unknown());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.meta.bodySha256).toBe(
        sha256Hex(new TextEncoder().encode(GEOCODER_STATEHOUSE_JSON)),
      );
    }
  });

  it('the same 302 on a captureBodyPreview:true host (www.senate.gov) keeps its digest', async () => {
    const { fetch } = createQueuedFetch([
      new Response(ECHOING_HTML, {
        status: 302,
        headers: { location: '/pagelayout/general/one_item_and_teasers/file_not_found.htm' },
      }),
    ]);
    const client = createHttpClient({ fetch });
    const miss = missOf(
      await client.getText(
        new URL('https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_120_1.xml'),
      ),
    );
    expect(miss.meta.bodySha256).toBe(sha256Hex(new TextEncoder().encode(ECHOING_HTML)));
  });
});

describe('FOLLOW-UP: the URL-encoding redaction gap (see logging/redaction.acceptance.test.ts) reaches a real logged endpoint', () => {
  it("a logQueryString:true host's URL-encoded address in the query string is not scrubbed from the actual log line", async () => {
    // congress.gov has logQueryString: true (no PII expected there in normal use), but nothing stops
    // a caller from building a URL with a resident-shaped value in a query param. This test wires a
    // REAL createLogger (with a capturing destination) into createHttpClient end to end, to see
    // whether the previously identified pattern gap (URL-encoded spaces are not literal whitespace)
    // reaches an actual emitted log line, not just the pure scrubStreetAddresses function.
    const lines: string[] = [];
    const destination = {
      write: (chunk: string): boolean => {
        lines.push(chunk);
        return true;
      },
    };
    const logger = createLogger({ destination, level: 'debug' });
    const urlWithEncodedAddress = new URL(
      'https://api.congress.gov/v3/search?q=200%20W%20Washington%20St%2C%20Indianapolis%2C%20IN%2046204',
    );
    const { fetch } = createQueuedFetch([
      new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }),
    ]);
    const client = createHttpClient({ fetch, logger });
    await client.getJson(urlWithEncodedAddress, okSchema);
    const loggedText = lines.join('');
    expect(decodeURIComponent(urlWithEncodedAddress.search)).toContain('200 W Washington St');
    // DEFECT CHECK: encodes the acceptance guarantee end to end; currently expected to fail, same
    // root cause as logging/redaction.acceptance.test.ts's URL-encoded-address case.
    expect(loggedText).not.toContain('200%20W%20Washington%20St');
  });
});
