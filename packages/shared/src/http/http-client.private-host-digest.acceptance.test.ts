import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../logging/create-logger.js';
import { createHttpClient, requireHttpSuccess } from './http-client.js';
import { HttpHostPausedError } from './http-errors.js';
import { sha256Hex } from './response-body.js';
import {
  type FetchStep,
  logCapture,
  missOf,
  rejectionOf,
  rejectWith,
  respond,
  respondJson,
  scriptedFetch,
  settle,
  sleepRecordingClock,
  successOf,
} from './testing/fake-http.js';
import { GEOCODER_STATEHOUSE_JSON, STATEHOUSE_ADDRESS } from './testing/research-samples.js';

/**
 * M1-12 AC6: a miss from a `captureBodyPreview: false` host (Census, and any unregistered host)
 * carries no body digest, anywhere. Plus the privacy sweep over everything the Census host path
 * can print after M1-12 (host pause errors, retry-exhausted errors, warn lines).
 */

const START = Date.parse('2026-10-03T12:00:00.000Z');
const HEX_DIGEST = /[0-9a-f]{64}/;
const ADDRESS_FRAGMENTS = [
  STATEHOUSE_ADDRESS,
  '200 W Washington',
  '200+W+Washington',
  '200%20W%20Washington',
  'Washington St',
  '46204',
  'address=',
  'benchmark=',
] as const;

function censusUrl(): URL {
  const url = new URL('https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress');
  url.searchParams.set('address', STATEHOUSE_ADDRESS);
  url.searchParams.set('benchmark', 'Public_AR_Current');
  url.searchParams.set('format', 'json');
  return url;
}

const ECHOING_HTML = `<html><body><h1>Address not found</h1><p>${STATEHOUSE_ADDRESS}</p></body></html>`;
const anySchema = z.unknown();
const strictSchema = z.object({ definitely: z.literal('absent') });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

function build(url: URL, steps: readonly FetchStep[]) {
  const capture = logCapture();
  const logger = createLogger({ level: 'debug', destination: capture.destination });
  const fake = scriptedFetch(steps);
  const recording = sleepRecordingClock();
  const client = createHttpClient({
    fetch: fake.fetch,
    clock: recording.clock,
    random: () => 0,
    logger,
  });
  return { client, capture, calls: fake.calls, url };
}

/** Everything one thrown error can show: message, own fields, context and the whole cause chain. */
function everythingAbout(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 10 && current !== undefined && current !== null; depth += 1) {
    if (current instanceof Error) {
      parts.push(current.message, JSON.stringify(current, Object.getOwnPropertyNames(current)));
      const context: unknown = (current as { context?: unknown }).context;
      parts.push(JSON.stringify(context ?? null));
      current = current.cause;
    } else {
      parts.push(JSON.stringify(current));
      current = undefined;
    }
  }
  return parts.join('\n');
}

async function run<T>(promise: Promise<T>): Promise<Awaited<ReturnType<typeof settle<T>>>> {
  const settled = settle(promise);
  await vi.runAllTimersAsync();
  return settled;
}

describe('AC6: no bodySha256 in misses from the Census host', () => {
  it('a 302 whose HTML body echoes the address: not-found miss, digest null, location without query', async () => {
    const { client } = build(censusUrl(), [
      respond(302, ECHOING_HTML, {
        location: `https://geocoding.geo.census.gov/elsewhere?address=${encodeURIComponent(STATEHOUSE_ADDRESS)}`,
        'content-type': 'text/html',
      }),
    ]);
    const miss = missOf(await client.getJson(censusUrl(), anySchema));
    expect(miss.kind).toBe('not-found');
    expect(miss.meta.bodySha256).toBeNull();
    expect(miss.meta.bodyBytes).toBeGreaterThan(0);
    expect(JSON.stringify(miss)).not.toContain('address=');
    expect(JSON.stringify(miss)).not.toContain('Washington');
    expect(JSON.stringify(miss)).not.toMatch(HEX_DIGEST);
  });

  it('a 404 with a body: digest null', async () => {
    const { client } = build(censusUrl(), [
      respond(404, ECHOING_HTML, { 'content-type': 'text/html' }),
    ]);
    const miss = missOf(await client.getJson(censusUrl(), anySchema));
    expect(miss).toMatchObject({ kind: 'not-found', reason: 'status' });
    expect(miss.meta.bodySha256).toBeNull();
  });

  it('a 304: digest null (no body)', async () => {
    const { client } = build(censusUrl(), [respond(304)]);
    const miss = missOf(await client.getJson(censusUrl(), anySchema));
    expect(miss.kind).toBe('not-modified');
    expect(miss.meta.bodySha256).toBeNull();
  });

  it.each([
    ['text/html body', respond(200, ECHOING_HTML, { 'content-type': 'text/html' })],
    [
      'JSON content type but a markup body',
      respond(200, ECHOING_HTML, { 'content-type': 'application/json' }),
    ],
    [
      'JSON content type but not JSON',
      respond(200, `not json ${STATEHOUSE_ADDRESS}`, { 'content-type': 'application/json' }),
    ],
    [
      'XML content type',
      respond(200, `<a>${STATEHOUSE_ADDRESS}</a>`, { 'content-type': 'application/xml' }),
    ],
  ] as const)('unexpected content (%s): digest null and preview withheld', async (_name, step) => {
    const { client } = build(censusUrl(), [step]);
    const miss = missOf(await client.getJson(censusUrl(), anySchema));
    expect(miss.kind).toBe('unexpected-content');
    expect(miss.meta.bodySha256).toBeNull();
    if (miss.kind === 'unexpected-content') {
      expect(miss.bodyPreview).not.toContain('Washington');
    }
    const serialised = JSON.stringify(miss);
    expect(serialised).not.toMatch(HEX_DIGEST);
    expect(serialised).not.toContain('Washington');
  });

  it('getXml and getText/getBytes misses behave the same', async () => {
    const xml = build(censusUrl(), [respond(200, ECHOING_HTML, { 'content-type': 'text/html' })]);
    const xmlMiss = missOf(await xml.client.getXml(censusUrl(), anySchema));
    expect(xmlMiss.meta.bodySha256).toBeNull();
    const text = build(censusUrl(), [respond(404, ECHOING_HTML)]);
    expect(missOf(await text.client.getText(censusUrl())).meta.bodySha256).toBeNull();
    const bytes = build(censusUrl(), [respond(410, ECHOING_HTML)]);
    expect(missOf(await bytes.client.getBytes(censusUrl())).meta.bodySha256).toBeNull();
  });

  it('a schema mismatch carries no digest in the error, its context, or any cause', async () => {
    const { client, capture } = build(censusUrl(), [respondJson(GEOCODER_STATEHOUSE_JSON)]);
    const settled = await run(client.getJson(censusUrl(), strictSchema));
    const error = rejectionOf(settled);
    expect((error as { code?: string }).code).toBe('HTTP_SCHEMA_MISMATCH');
    expect(everythingAbout(error)).not.toMatch(HEX_DIGEST);
    expect(capture.raw()).not.toContain(
      sha256Hex(new TextEncoder().encode(GEOCODER_STATEHOUSE_JSON)),
    );
  });

  it('an exhausted 5xx (both attempts) carries no digest anywhere, and no address', async () => {
    const { client, capture } = build(censusUrl(), [
      respond(503, ECHOING_HTML),
      respond(503, ECHOING_HTML),
    ]);
    const error = rejectionOf(await run(client.getJson(censusUrl(), anySchema)));
    expect((error as { code?: string }).code).toBe('HTTP_RETRY_EXHAUSTED');
    const everything = `${everythingAbout(error)}\n${capture.raw()}`;
    expect(everything).not.toMatch(HEX_DIGEST);
    for (const fragment of ADDRESS_FRAGMENTS) {
      expect(everything, fragment).not.toContain(fragment);
    }
  });

  it('a fatal 4xx (HttpStatusError) withholds the preview and carries no digest', async () => {
    const { client } = build(censusUrl(), [respond(400, ECHOING_HTML)]);
    const error = rejectionOf(await run(client.getJson(censusUrl(), anySchema)));
    expect(everythingAbout(error)).not.toMatch(HEX_DIGEST);
    expect(everythingAbout(error)).not.toContain('Washington');
  });

  it('requireHttpSuccess on a miss: HttpMissError context, message and the log line hold no digest', async () => {
    const { client, capture } = build(censusUrl(), [
      respond(302, ECHOING_HTML, {
        location: 'https://geocoding.geo.census.gov/x?address=1+Main+St',
      }),
    ]);
    const result = await client.getJson(censusUrl(), anySchema);
    let thrown: unknown;
    try {
      requireHttpSuccess(result);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(everythingAbout(thrown)).not.toMatch(HEX_DIGEST);
    expect(capture.raw()).not.toMatch(HEX_DIGEST);
  });

  it('an unregistered host (default policy: captureBodyPreview false) is treated like Census', async () => {
    const url = new URL('https://example.invalid/some/path?token=secret');
    const { client } = build(url, [respond(404, 'body that might echo input')]);
    const miss = missOf(await client.getText(url));
    expect(miss.meta.bodySha256).toBeNull();
  });

  it('a success from Census still carries its digest', async () => {
    const { client } = build(censusUrl(), [respondJson(GEOCODER_STATEHOUSE_JSON)]);
    const success = successOf(await client.getJson(censusUrl(), anySchema));
    expect(success.meta.bodySha256).toBe(
      sha256Hex(new TextEncoder().encode(GEOCODER_STATEHOUSE_JSON)),
    );
  });

  it('public hosts keep the digest in every miss kind', async () => {
    const url = new URL(
      'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00999.xml',
    );
    const body = '<html><body>vote not available</body></html>';
    const digest = sha256Hex(new TextEncoder().encode(body));
    const redirect = build(url, [respond(302, body, { location: '/missing.htm' })]);
    expect(missOf(await redirect.client.getText(url)).meta.bodySha256).toBe(digest);
    const notFound = build(url, [respond(404, body)]);
    expect(missOf(await notFound.client.getText(url)).meta.bodySha256).toBe(digest);
    const html = build(url, [respond(200, body, { 'content-type': 'text/html' })]);
    const unexpected = missOf(await html.client.getXml(url, anySchema));
    expect(unexpected.kind).toBe('unexpected-content');
    expect(unexpected.meta.bodySha256).toBe(digest);
  });
});

describe('Privacy sweep: the Census host path after M1-12 (pause, floor, release)', () => {
  it('a Census 429 with a huge Retry-After: exhausted error, host-paused error, warn line, logs: no address, no query', async () => {
    const { client, capture } = build(censusUrl(), [
      respond(429, ECHOING_HTML, { 'retry-after': '7200' }),
    ]);
    const first = rejectionOf(await run(client.getJson(censusUrl(), anySchema)));
    vi.setSystemTime(START + 10_000);
    const second = rejectionOf(await run(client.getJson(censusUrl(), anySchema)));
    expect(second).toBeInstanceOf(HttpHostPausedError);
    const everything = [everythingAbout(first), everythingAbout(second), capture.raw()].join('\n');
    for (const fragment of ADDRESS_FRAGMENTS) {
      expect(everything, fragment).not.toContain(fragment);
    }
    expect(everything).not.toContain('?');
    expect(everything).not.toMatch(HEX_DIGEST);
    // The pause is named, with the endpoint as origin + path only.
    expect(
      capture
        .records()
        .some(
          (line) =>
            line.endpoint ===
            'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
        ),
    ).toBe(true);
    expect((second as HttpHostPausedError).endpoint).toBe(
      'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
    );
  });

  it('callers queued behind a Census pause are released with errors that hold no address or query', async () => {
    const capture = logCapture();
    const logger = createLogger({ level: 'debug', destination: capture.destination });
    const recording = sleepRecordingClock();
    let first = true;
    const client = createHttpClient({
      clock: recording.clock,
      logger,
      random: () => 0,
      hosts: { 'geocoding.geo.census.gov': { rateLimit: { tokensPerSecond: 10, burst: 1 } } },
      fetch: () => {
        if (first) {
          first = false;
          return new Promise<Response>((resolve) => {
            setTimeout(
              () =>
                resolve(
                  new Response(ECHOING_HTML, { status: 429, headers: { 'retry-after': '3600' } }),
                ),
              50,
            );
          });
        }
        return Promise.resolve(
          new Response(GEOCODER_STATEHOUSE_JSON, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      },
    });
    const callers = [0, 1, 2].map(() => settle(client.getJson(censusUrl(), anySchema)));
    await vi.advanceTimersByTimeAsync(100);
    const results = await Promise.all(callers);
    const released = results.slice(1).map(rejectionOf);
    for (const error of released) {
      expect(error).toBeInstanceOf(HttpHostPausedError);
    }
    const everything = [
      ...results.map((result) => everythingAbout(rejectionOf(result))),
      capture.raw(),
    ].join('\n');
    for (const fragment of ADDRESS_FRAGMENTS) {
      expect(everything, fragment).not.toContain(fragment);
    }
    expect(everything).not.toContain('?');
  });

  it('a network failure whose message embeds the request URL is scrubbed before it reaches an attempt history', async () => {
    const leaky = new TypeError('fetch failed', {
      cause: Object.assign(
        new Error(`read ECONNRESET: GET ${censusUrl().href} for ${STATEHOUSE_ADDRESS}`),
        {
          code: 'ECONNRESET',
        },
      ),
    });
    const { client, capture } = build(censusUrl(), [
      rejectWith(leaky),
      respond(429, 'x', { 'retry-after': '3600' }),
    ]);
    const first = rejectionOf(await run(client.getJson(censusUrl(), anySchema)));
    const second = rejectionOf(await run(client.getJson(censusUrl(), anySchema)));
    const everything = [everythingAbout(first), everythingAbout(second), capture.raw()].join('\n');
    // The address value is scrubbed everywhere. (The query KEYS of a URL that a transport error
    // happens to print survive scrubbing; that is M1-03 behaviour and not reachable with undici,
    // whose messages never embed the URL. Reported as an observation, not pinned here.)
    for (const fragment of ADDRESS_FRAGMENTS.filter((entry) => !entry.endsWith('='))) {
      expect(everything, fragment).not.toContain(fragment);
    }
  });
});
