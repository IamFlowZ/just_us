import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Clock } from './clock.js';
import {
  fixtureFileName,
  type RecordedExchange,
  recordedExchangeSchema,
  recordingFetch,
  replayFetch,
} from './fixtures.js';
import { createHttpClient } from './http-client.js';
import { HttpFixtureInvalidError, HttpFixtureMissingError } from './http-errors.js';
import { respond, scriptedFetch, successOf } from './testing/fake-http.js';
import {
  CONGRESS_MEMBER_LIST_JSON,
  SENATE_VOTE_MENU_119_2_XML,
  SENATE_VOTE_NOT_AVAILABLE_LOCATION,
} from './testing/research-samples.js';

const MEMBERS_URL = new URL(
  'https://api.congress.gov/v3/member/congress/119/IN?currentMember=true&format=json',
);
const MENU_URL = new URL(
  'https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml',
);
const FIXED_NOW = Date.parse('2026-09-27T12:00:00.000Z');
/** Replay tests: fixed time, and sleeps resolve at once so rate limits do not slow the suite. */
const INSTANT_CLOCK: Clock = { now: () => FIXED_NOW, sleep: () => Promise.resolve() };
const GET_INIT: RequestInit = { method: 'GET', redirect: 'manual' };

let directory = '';

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'just-us-fixtures-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function readFixture(url: URL): Promise<RecordedExchange> {
  const text = await readFile(join(directory, fixtureFileName('GET', url)), 'utf8');
  return recordedExchangeSchema.parse(JSON.parse(text));
}

describe('fixtureFileName', () => {
  it('is a readable slug plus a 12-hex hash of method + URL', () => {
    const name = fixtureFileName('GET', MEMBERS_URL);
    expect(name).toMatch(/^api-congress-gov-v3-member-congress-119-in\.[0-9a-f]{12}\.json$/);
    expect(fixtureFileName('get', MEMBERS_URL)).toBe(name);
    expect(fixtureFileName('GET', new URL(MEMBERS_URL.href))).toBe(name);
  });

  it('differs by query string and by method', () => {
    const otherQuery = new URL(MEMBERS_URL.href);
    otherQuery.searchParams.set('offset', '250');
    expect(fixtureFileName('GET', otherQuery)).not.toBe(fixtureFileName('GET', MEMBERS_URL));
    expect(fixtureFileName('HEAD', MEMBERS_URL)).not.toBe(fixtureFileName('GET', MEMBERS_URL));
  });

  it('caps the slug at 80 characters without a trailing dash', () => {
    const long = new URL(`https://api.congress.gov/${'segment/'.repeat(30)}end`);
    const [slug] = fixtureFileName('GET', long).split('.');
    expect(slug?.length).toBeLessThanOrEqual(80);
    expect(slug?.endsWith('-')).toBe(false);
  });
});

describe('recordingFetch (AC: writes trimmed fixtures to a caller-supplied path)', () => {
  it('writes a valid exchange with allow-listed headers only and no request headers', async () => {
    const inner = scriptedFetch([
      respond(200, CONGRESS_MEMBER_LIST_JSON, {
        'content-type': 'application/json',
        'x-ratelimit-remaining': '4987',
        'set-cookie': 'session=secret-cookie',
        'x-api-umbrella-request-id': 'abc',
      }),
    ]);
    const nestedDirectory = join(directory, 'congress-gov', 'fixtures');
    const fetch = recordingFetch({ directory: nestedDirectory, fetch: inner.fetch });
    const response = await fetch(MEMBERS_URL, {
      ...GET_INIT,
      headers: { 'X-Api-Key': 'super-secret-key' },
    });
    expect(await response.text()).toBe(CONGRESS_MEMBER_LIST_JSON);
    const files = await readdir(nestedDirectory);
    expect(files).toEqual([fixtureFileName('GET', MEMBERS_URL)]);
    const raw = await readFile(join(nestedDirectory, files[0] ?? ''), 'utf8');
    expect(raw).not.toContain('super-secret-key');
    expect(raw).not.toContain('secret-cookie');
    const exchange = recordedExchangeSchema.parse(JSON.parse(raw));
    expect(exchange).toMatchObject({
      version: 1,
      request: { method: 'GET', url: MEMBERS_URL.href },
      response: {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '4987' },
        bodyEncoding: 'utf8',
        body: CONGRESS_MEMBER_LIST_JSON,
      },
    });
    expect(Object.keys(exchange.response.headers).sort()).toEqual([
      'content-type',
      'x-ratelimit-remaining',
    ]);
    expect(Number.isNaN(Date.parse(exchange.recordedAt))).toBe(false);
  });

  it('applies the caller-supplied trim before writing', async () => {
    const inner = scriptedFetch([
      respond(200, SENATE_VOTE_MENU_119_2_XML, { 'content-type': 'text/xml' }),
    ]);
    const trim = (exchange: RecordedExchange): RecordedExchange => ({
      ...exchange,
      response: {
        ...exchange.response,
        body: exchange.response.body.replace(/<vote>\s*<vote_number>00242[\s\S]*?<\/vote>\s*/, ''),
      },
    });
    const fetch = recordingFetch({ directory, fetch: inner.fetch, trim });
    const response = await fetch(MENU_URL, GET_INIT);
    expect(await response.text()).toContain('00242');
    const exchange = await readFixture(MENU_URL);
    expect(exchange.response.body).toContain('00244');
    expect(exchange.response.body).not.toContain('00242');
  });

  it('records 304 and redirects bodiless, and binary bodies as base64', async () => {
    const zipHeader = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x00]);
    const zipUrl = new URL('https://data.openstates.org/json/latest/in_2026_json.zip');
    const detailUrl = new URL(
      'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00999.xml',
    );
    const inner = scriptedFetch([
      respond(304, null, { 'last-modified': 'Sat, 26 Sep 2026 09:02:00 GMT' }),
      respond(301, '<html>Moved</html>', {
        location: SENATE_VOTE_NOT_AVAILABLE_LOCATION,
        'content-type': 'text/html',
      }),
      respond(200, zipHeader, { 'content-type': 'application/zip' }),
    ]);
    const fetch = recordingFetch({ directory, fetch: inner.fetch });
    await fetch(MENU_URL, GET_INIT);
    await fetch(detailUrl, GET_INIT);
    await fetch(zipUrl, GET_INIT);
    expect((await readFixture(MENU_URL)).response).toEqual({
      status: 304,
      headers: { 'last-modified': 'Sat, 26 Sep 2026 09:02:00 GMT' },
      bodyEncoding: 'none',
      body: '',
    });
    expect((await readFixture(detailUrl)).response).toEqual({
      status: 301,
      headers: { location: SENATE_VOTE_NOT_AVAILABLE_LOCATION, 'content-type': 'text/html' },
      bodyEncoding: 'none',
      body: '',
    });
    expect((await readFixture(zipUrl)).response).toMatchObject({
      bodyEncoding: 'base64',
      body: Buffer.from(zipHeader).toString('base64'),
    });

    const replay = replayFetch({ directory });
    const notModified = await replay(MENU_URL, GET_INIT);
    expect(notModified.status).toBe(304);
    expect(notModified.body).toBeNull();
    const redirect = await replay(detailUrl, GET_INIT);
    expect(redirect.status).toBe(301);
    expect(redirect.body).toBeNull();
    expect(redirect.headers.get('location')).toBe(SENATE_VOTE_NOT_AVAILABLE_LOCATION);
    expect(new Uint8Array(await (await replay(zipUrl, GET_INIT)).arrayBuffer())).toEqual(zipHeader);
  });

  it('refuses a trim that breaks the exchange and writes nothing', async () => {
    const inner = scriptedFetch([respond(200, 'x')]);
    const fetch = recordingFetch({
      directory,
      fetch: inner.fetch,
      trim: (exchange) => ({ ...exchange, version: 2 }) as unknown as RecordedExchange,
    });
    await expect(fetch(MENU_URL, GET_INIT)).rejects.toBeInstanceOf(HttpFixtureInvalidError);
    expect(await readdir(directory)).toEqual([]);
  });
});

describe('replayFetch (AC: replay mode serves recorded fixtures)', () => {
  it('round-trips through the client with the same body hash as the recording run', async () => {
    const schema = z.object({ members: z.array(z.object({ bioguideId: z.string() }).loose()) });
    const inner = scriptedFetch([
      respond(200, CONGRESS_MEMBER_LIST_JSON, { 'content-type': 'application/json' }),
    ]);
    const recordingClient = createHttpClient({
      fetch: recordingFetch({ directory, fetch: inner.fetch }),
      clock: INSTANT_CLOCK,
    });
    const recorded = successOf(await recordingClient.getJson(MEMBERS_URL, schema));
    const replayingClient = createHttpClient({
      fetch: replayFetch({ directory }),
      clock: INSTANT_CLOCK,
    });
    const replayed = successOf(await replayingClient.getJson(MEMBERS_URL, schema));
    expect(replayed.value).toEqual(recorded.value);
    expect(replayed.meta).toEqual(recorded.meta);
    expect(replayed.meta.bodySha256).not.toBeNull();
    expect(inner.calls).toHaveLength(1);
  });

  it('throws HttpFixtureMissingError naming the URL and the expected file', async () => {
    const replay = replayFetch({ directory });
    const error = await replay(MEMBERS_URL, GET_INIT).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpFixtureMissingError);
    expect(error).toMatchObject({
      code: 'HTTP_FIXTURE_MISSING',
      method: 'GET',
      url: MEMBERS_URL.href,
      file: join(directory, fixtureFileName('GET', MEMBERS_URL)),
    });
  });

  it('rejects corrupt fixtures and fixtures recorded for another URL', async () => {
    const file = join(directory, fixtureFileName('GET', MEMBERS_URL));
    const replay = replayFetch({ directory });
    await writeFile(file, '{not json', 'utf8');
    await expect(replay(MEMBERS_URL, GET_INIT)).rejects.toBeInstanceOf(HttpFixtureInvalidError);
    await writeFile(file, JSON.stringify({ version: 1 }), 'utf8');
    await expect(replay(MEMBERS_URL, GET_INIT)).rejects.toThrow(/Invalid fixture/);
    const otherUrl: RecordedExchange = {
      version: 1,
      recordedAt: '2026-09-27T12:00:00.000Z',
      request: { method: 'GET', url: 'https://api.congress.gov/v3/member/congress/119/OH' },
      response: { status: 200, headers: {}, bodyEncoding: 'utf8', body: '{}' },
    };
    await writeFile(file, JSON.stringify(otherUrl), 'utf8');
    await expect(replay(MEMBERS_URL, GET_INIT)).rejects.toThrow(/recorded for GET/);
  });

  it('rejects with the abort reason when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(
      replayFetch({ directory })(MEMBERS_URL, { ...GET_INIT, signal: controller.signal }),
    ).rejects.toThrow('cancelled');
  });
});
