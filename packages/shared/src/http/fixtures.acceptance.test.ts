import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  FIXTURE_FORMAT_VERSION,
  fixtureFileName,
  recordedExchangeSchema,
  recordingFetch,
  replayFetch,
} from './fixtures.js';
import { createHttpClient } from './http-client.js';
import { HttpFixtureInvalidError, HttpFixtureMissingError } from './http-errors.js';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'just-us-shared-fixtures-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const MEMBER_URL = new URL('https://api.congress.gov/v3/member/congress/119/IN?format=json');

describe('fixtureFileName', () => {
  it('is a pure function of METHOD + full URL (query included)', () => {
    const first = fixtureFileName('GET', MEMBER_URL);
    const again = fixtureFileName('GET', new URL(MEMBER_URL.href));
    expect(first).toBe(again);
    expect(first).toMatch(/^api-congress-gov-v3-member-congress-119-in\.[0-9a-f]{12}\.json$/);
  });

  it('differs when the query string differs (so pagination pages do not collide)', () => {
    const page1 = fixtureFileName('GET', new URL(`${MEMBER_URL.href}&offset=0`));
    const page2 = fixtureFileName('GET', new URL(`${MEMBER_URL.href}&offset=250`));
    expect(page1).not.toBe(page2);
  });

  it('is case-insensitive on method', () => {
    expect(fixtureFileName('get', MEMBER_URL)).toBe(fixtureFileName('GET', MEMBER_URL));
  });
});

describe('recordingFetch — writes a trimmed fixture to the caller-supplied directory', () => {
  it('writes a file that validates against recordedExchangeSchema, and returns the original response untouched', async () => {
    const innerFetch = async (): Promise<Response> =>
      new Response(JSON.stringify({ members: [{ bioguideId: 'B001299' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'session=secret' },
      });
    const fetch = recordingFetch({ directory, fetch: innerFetch });
    const response = await fetch(MEMBER_URL, { method: 'GET' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ members: [{ bioguideId: 'B001299' }] });

    const file = join(directory, fixtureFileName('GET', MEMBER_URL));
    const written = recordedExchangeSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    expect(written.version).toBe(FIXTURE_FORMAT_VERSION);
    expect(written.request).toEqual({ method: 'GET', url: MEMBER_URL.href });
    expect(Object.keys(written.request)).toEqual(['method', 'url']); // never request headers
    expect(written.response.status).toBe(200);
    expect(written.response.headers).toEqual({ 'content-type': 'application/json' });
    expect(written.response.headers).not.toHaveProperty('set-cookie'); // never an auth/session header
    expect(written.response.bodyEncoding).toBe('utf8');
    expect(JSON.parse(written.response.body)).toEqual({ members: [{ bioguideId: 'B001299' }] });
  });

  it('creates the directory when it does not exist yet', async () => {
    const nested = join(directory, 'a', 'b', 'c');
    const fetch = recordingFetch({
      directory: nested,
      fetch: async () => new Response('ok', { status: 200 }),
    });
    await fetch(MEMBER_URL, { method: 'GET' });
    const file = join(nested, fixtureFileName('GET', MEMBER_URL));
    await expect(readFile(file, 'utf8')).resolves.toContain('"ok"');
  });

  it('overwrites an existing fixture for the same method + URL', async () => {
    const respond = (body: string) =>
      recordingFetch({ directory, fetch: async () => new Response(body, { status: 200 }) });
    await respond('"first"')(MEMBER_URL, { method: 'GET' });
    await respond('"second"')(MEMBER_URL, { method: 'GET' });
    const file = join(directory, fixtureFileName('GET', MEMBER_URL));
    const written = recordedExchangeSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    expect(written.response.body).toBe('"second"');
  });

  it('applies caller-supplied trimming before writing, without altering what the caller receives', async () => {
    const bigBody = JSON.stringify({ members: Array.from({ length: 250 }, (_, i) => ({ id: i })) });
    const fetch = recordingFetch({
      directory,
      fetch: async () =>
        new Response(bigBody, { status: 200, headers: { 'content-type': 'application/json' } }),
      trim: (exchange) => ({
        ...exchange,
        response: { ...exchange.response, body: JSON.stringify({ members: [{ id: 0 }] }) },
      }),
    });
    const response = await fetch(MEMBER_URL, { method: 'GET' });
    // The caller (and the client wrapping it) still sees the full, untrimmed body.
    expect(await response.json()).toEqual(JSON.parse(bigBody));
    const file = join(directory, fixtureFileName('GET', MEMBER_URL));
    const written = recordedExchangeSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    expect(JSON.parse(written.response.body)).toEqual({ members: [{ id: 0 }] });
  });

  it('records a bodiless status (304) as bodyEncoding "none"', async () => {
    const fetch = recordingFetch({
      directory,
      fetch: async () => new Response(null, { status: 304, headers: { etag: '"abc"' } }),
    });
    await fetch(MEMBER_URL, { method: 'GET' });
    const file = join(directory, fixtureFileName('GET', MEMBER_URL));
    const written = recordedExchangeSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    expect(written.response.bodyEncoding).toBe('none');
    expect(written.response.body).toBe('');
  });

  it('records a redirect (302) as bodyEncoding "none", keeping the Location header', async () => {
    const fetch = recordingFetch({
      directory,
      fetch: async () =>
        new Response(null, {
          status: 302,
          headers: {
            location:
              'https://www.senate.gov/pagelayout/general/one_item_and_teasers/file_not_found.htm',
          },
        }),
    });
    await fetch(MEMBER_URL, { method: 'GET' });
    const file = join(directory, fixtureFileName('GET', MEMBER_URL));
    const written = recordedExchangeSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    expect(written.response.bodyEncoding).toBe('none');
    expect(written.response.headers['location']).toContain('file_not_found.htm');
  });

  it('records a binary body as base64', async () => {
    const binary = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]); // JPEG-ish magic bytes
    const fetch = recordingFetch({
      directory,
      fetch: async () =>
        new Response(binary, { status: 200, headers: { 'content-type': 'image/jpeg' } }),
    });
    await fetch(MEMBER_URL, { method: 'GET' });
    const file = join(directory, fixtureFileName('GET', MEMBER_URL));
    const written = recordedExchangeSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    expect(written.response.bodyEncoding).toBe('base64');
    expect(new Uint8Array(Buffer.from(written.response.body, 'base64'))).toEqual(binary);
  });
});

describe('replayFetch — serves a recorded fixture without touching the network', () => {
  it('round-trips status, headers, and body for a plain JSON fixture', async () => {
    await recordingFetch({
      directory,
      fetch: async () =>
        new Response('{"ok":true}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    })(MEMBER_URL, { method: 'GET' });
    const replayed = await replayFetch({ directory })(MEMBER_URL, { method: 'GET' });
    expect(replayed.status).toBe(200);
    expect(replayed.headers.get('content-type')).toBe('application/json');
    expect(await replayed.json()).toEqual({ ok: true });
  });

  it('throws HttpFixtureMissingError naming the URL and the expected file when nothing was recorded', async () => {
    const fetch = replayFetch({ directory });
    await expect(fetch(MEMBER_URL, { method: 'GET' })).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(HttpFixtureMissingError);
      const missing = error as HttpFixtureMissingError;
      expect(missing.method).toBe('GET');
      expect(missing.url).toBe(MEMBER_URL.href);
      expect(missing.file).toBe(join(directory, fixtureFileName('GET', MEMBER_URL)));
      return true;
    });
  });

  it('throws HttpFixtureInvalidError for a file that is not valid JSON', async () => {
    const file = join(directory, fixtureFileName('GET', MEMBER_URL));
    await mkdir(directory, { recursive: true });
    await writeFile(file, 'not json at all', 'utf8');
    await expect(replayFetch({ directory })(MEMBER_URL, { method: 'GET' })).rejects.toBeInstanceOf(
      HttpFixtureInvalidError,
    );
  });

  it('throws HttpFixtureInvalidError for well-formed JSON that does not match the recorded-exchange shape', async () => {
    const file = join(directory, fixtureFileName('GET', MEMBER_URL));
    await mkdir(directory, { recursive: true });
    await writeFile(file, JSON.stringify({ hello: 'world' }), 'utf8');
    await expect(replayFetch({ directory })(MEMBER_URL, { method: 'GET' })).rejects.toBeInstanceOf(
      HttpFixtureInvalidError,
    );
  });

  it('throws HttpFixtureInvalidError when the file was recorded for a different method or URL', async () => {
    const file = join(directory, fixtureFileName('GET', MEMBER_URL));
    await mkdir(directory, { recursive: true });
    await writeFile(
      file,
      JSON.stringify({
        version: FIXTURE_FORMAT_VERSION,
        recordedAt: new Date().toISOString(),
        request: { method: 'GET', url: 'https://api.congress.gov/v3/member/congress/119/OH' },
        response: { status: 200, headers: {}, bodyEncoding: 'none', body: '' },
      }),
      'utf8',
    );
    await expect(replayFetch({ directory })(MEMBER_URL, { method: 'GET' })).rejects.toBeInstanceOf(
      HttpFixtureInvalidError,
    );
  });

  it('rejects immediately with the signal reason when called with an already-aborted signal, never touching disk', async () => {
    const controller = new AbortController();
    const abortReason = new DOMException('cancelled', 'AbortError');
    controller.abort(abortReason);
    const fetch = replayFetch({ directory }); // directory has no fixtures at all
    await expect(fetch(MEMBER_URL, { method: 'GET', signal: controller.signal })).rejects.toBe(
      abortReason,
    );
  });
});

describe('fixture round-trips through the full HttpClient (record → replay)', () => {
  async function recordThenReplay(
    response: Response,
  ): Promise<ReturnType<typeof createHttpClient>> {
    const record = recordingFetch({ directory, fetch: async () => response });
    await record(MEMBER_URL, { method: 'GET' });
    return createHttpClient({ fetch: replayFetch({ directory }) });
  }

  it('a BOM-prefixed UTF-8 body survives the round trip byte-for-byte', async () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
    const text = new TextEncoder().encode('{"hello":"world"}');
    const original = new Uint8Array([...bom, ...text]);
    const client = await recordThenReplay(
      new Response(original, { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const result = await client.getBytes(MEMBER_URL);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.value).toEqual(original);
    }
  });

  it('a binary body survives the round trip byte-for-byte', async () => {
    const original = new Uint8Array([0x00, 0x01, 0xfe, 0xff, 0x10, 0x20, 0x7f, 0x80]);
    const client = await recordThenReplay(new Response(original, { status: 200 }));
    const result = await client.getBytes(MEMBER_URL);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.value).toEqual(original);
    }
  });

  it('a bodiless 304 replays with bodySha256 null (not-modified miss)', async () => {
    const client = await recordThenReplay(
      new Response(null, { status: 304, headers: { etag: '"v1"' } }),
    );
    const result = await client.getJson(MEMBER_URL, z.unknown());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('not-modified');
      expect(result.error.meta.bodySha256).toBeNull();
    }
  });

  it('a bodiless 3xx redirect replays with bodySha256 null (not-found miss, redirect reason)', async () => {
    const client = await recordThenReplay(
      new Response(null, {
        status: 302,
        headers: {
          location:
            'https://www.senate.gov/pagelayout/general/one_item_and_teasers/file_not_found.htm',
        },
      }),
    );
    const result = await client.getJson(MEMBER_URL, z.unknown());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('not-found');
      expect(result.error.meta.bodySha256).toBeNull();
      if (result.error.kind === 'not-found') {
        expect(result.error.location).toContain('file_not_found.htm');
      }
    }
  });
});
