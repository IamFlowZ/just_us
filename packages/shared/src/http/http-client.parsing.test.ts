import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createHttpClient, requireHttpSuccess } from './http-client.js';
import { HttpMissError, HttpSchemaMismatchError } from './http-errors.js';
import { BODY_PREVIEW_WITHHELD } from './response-body.js';
import {
  type FetchStep,
  fulfilledValue,
  missOf,
  rejectionOf,
  respond,
  respondJson,
  scriptedFetch,
  settle,
  successOf,
} from './testing/fake-http.js';
import {
  CONGRESS_MEMBER_LIST_JSON,
  CONGRESS_XML_DEFAULT_BODY,
  GEOCODER_STATEHOUSE_JSON,
  SENATE_VOTE_119_2_00241_XML,
  STATEHOUSE_ADDRESS,
} from './testing/research-samples.js';

const START = Date.parse('2026-09-27T12:00:00.000Z');
const CONGRESS_MEMBERS_URL = new URL(
  'https://api.congress.gov/v3/member/congress/119/IN?currentMember=true&format=json',
);
const SENATE_DETAIL_URL = new URL(
  'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00241.xml',
);

const memberListSchema = z.object({
  members: z.array(z.object({ bioguideId: z.string(), name: z.string() }).loose()),
  pagination: z.object({ count: z.number() }),
});

const rollCallSchema = z.object({
  roll_call_vote: z.object({
    congress: z.coerce.number(),
    vote_number: z.coerce.number(),
    question: z.string(),
    members: z.object({
      member: z.array(z.object({ lis_member_id: z.string(), vote_cast: z.string() })),
    }),
  }),
});

function clientFor(steps: readonly FetchStep[]) {
  const fake = scriptedFetch(steps);
  return { client: createHttpClient({ fetch: fake.fetch }), calls: fake.calls };
}

async function run<T>(promise: Promise<T>): Promise<Awaited<ReturnType<typeof settle<T>>>> {
  const settled = settle(promise);
  await vi.runAllTimersAsync();
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('getJson: parsed through the caller-supplied zod schema (AC)', () => {
  it('returns the schema output (transforms applied) with response meta', async () => {
    const { client } = clientFor([
      respondJson(CONGRESS_MEMBER_LIST_JSON, {
        'x-ratelimit-remaining': '4987',
        'set-cookie': 'session=abc',
      }),
    ]);
    const schema = memberListSchema.transform((list) =>
      list.members.map((member) => member.bioguideId),
    );
    const success = successOf(
      fulfilledValue(await run(client.getJson(CONGRESS_MEMBERS_URL, schema))),
    );
    expect(success.value).toEqual(['S001229']);
    expect(success.meta).toEqual({
      endpoint:
        'GET https://api.congress.gov/v3/member/congress/119/IN?currentMember=true&format=json',
      status: 200,
      headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '4987' },
      fetchedAt: '2026-09-27T12:00:00.000Z',
      bodySha256: createHash('sha256').update(CONGRESS_MEMBER_LIST_JSON).digest('hex'),
      bodyBytes: Buffer.byteLength(CONGRESS_MEMBER_LIST_JSON),
      attempts: 1,
      totalDurationMs: 0,
    });
  });

  it('throws HttpSchemaMismatchError with the endpoint and the first issues', async () => {
    const body = JSON.stringify({
      members: [{ bioguideId: 7, name: 'Shreve, Jefferson' }],
      pagination: { count: 11 },
    });
    const { client } = clientFor([respondJson(body)]);
    const error = rejectionOf(await run(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema)));
    expect(error).toBeInstanceOf(HttpSchemaMismatchError);
    expect(error).toMatchObject({
      code: 'HTTP_SCHEMA_MISMATCH',
      endpoint:
        'GET https://api.congress.gov/v3/member/congress/119/IN?currentMember=true&format=json',
      issueCount: 1,
      issues: [
        {
          path: 'members[0].bioguideId',
          code: 'invalid_type',
          message: 'Invalid input: expected string, received number',
        },
      ],
    });
    const message = error instanceof Error ? error.message : '';
    expect(message).toContain('GET https://api.congress.gov/v3/member/congress/119/IN');
    expect(message).toContain(
      'members[0].bioguideId: Invalid input: expected string, received number',
    );
  });

  it('keeps only the first five of seven issues', async () => {
    const body = JSON.stringify({
      members: Array.from({ length: 7 }, () => ({ bioguideId: null, name: 'x' })),
      pagination: { count: 7 },
    });
    const { client } = clientFor([respondJson(body)]);
    const error = rejectionOf(await run(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema)));
    expect(error).toMatchObject({ issueCount: 7 });
    expect(error instanceof HttpSchemaMismatchError ? error.issues : []).toHaveLength(5);
  });

  it('treats XML where JSON was expected as unexpected content (forgotten format=json)', async () => {
    const { client } = clientFor([
      respond(200, CONGRESS_XML_DEFAULT_BODY, { 'content-type': 'application/xml' }),
    ]);
    const miss = missOf(
      fulfilledValue(
        await run(
          client.getJson(
            new URL('https://api.congress.gov/v3/member/congress/119/IN'),
            memberListSchema,
          ),
        ),
      ),
    );
    expect(miss).toMatchObject({
      kind: 'unexpected-content',
      expected: 'json',
      contentType: 'application/xml',
      bodyPreview: '<?xml version="1.0" encoding="utf-8"?> <api-root></api-root>',
      meta: { status: 200 },
    });
  });

  it('sniffs markup and invalid JSON even when the content type claims JSON', async () => {
    const { client } = clientFor([
      respondJson('<!DOCTYPE html><html><body>Service outage</body></html>'),
      respondJson('{"members": ['),
      respondJson(''),
    ]);
    for (let request = 0; request < 3; request += 1) {
      const miss = missOf(
        fulfilledValue(await run(client.getJson(CONGRESS_MEMBERS_URL, z.unknown()))),
      );
      expect(miss).toMatchObject({ kind: 'unexpected-content', expected: 'json' });
    }
  });

  it('withholds the body preview for the Census host (bodies echo the address)', async () => {
    const url = new URL('https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress');
    url.searchParams.set('address', STATEHOUSE_ADDRESS);
    const { client } = clientFor([
      respond(200, `<html><body>Request for ${STATEHOUSE_ADDRESS} rejected</body></html>`, {
        'content-type': 'text/html',
      }),
    ]);
    const miss = missOf(fulfilledValue(await run(client.getJson(url, z.unknown()))));
    expect(miss).toMatchObject({ kind: 'unexpected-content', bodyPreview: BODY_PREVIEW_WITHHELD });
    expect(JSON.stringify(miss)).not.toMatch(/Washington/i);
  });

  it('parses the Statehouse geocoder response', async () => {
    const url = new URL('https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress');
    url.searchParams.set('address', STATEHOUSE_ADDRESS);
    const { client } = clientFor([respondJson(GEOCODER_STATEHOUSE_JSON)]);
    const schema = z.object({
      result: z.object({ addressMatches: z.array(z.object({ matchedAddress: z.string() })) }),
    });
    const success = successOf(fulfilledValue(await run(client.getJson(url, schema))));
    expect(success.value.result.addressMatches).toHaveLength(1);
    expect(success.meta.endpoint).toBe(
      'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
    );
  });
});

describe('getXml (AC: XML parsed into a zod-validated object)', () => {
  it('parses the vote-241 detail with arrayPaths and validates it', async () => {
    const { client } = clientFor([
      respond(200, SENATE_VOTE_119_2_00241_XML, { 'content-type': 'text/xml' }),
    ]);
    const success = successOf(
      fulfilledValue(
        await run(
          client.getXml(SENATE_DETAIL_URL, rollCallSchema, {
            xml: { arrayPaths: ['roll_call_vote.members.member'] },
          }),
        ),
      ),
    );
    expect(success.value.roll_call_vote).toEqual({
      congress: 119,
      vote_number: 241,
      question: 'On the Nomination',
      members: { member: [{ lis_member_id: 'S428', vote_cast: 'Not Voting' }] },
    });
    expect(success.meta.headers['content-type']).toBe('text/xml');
  });

  it('never parses an HTML page, by content type or by sniffing', async () => {
    const schema = z.unknown();
    const safeParse = vi.spyOn(schema, 'safeParse');
    const { client } = clientFor([
      respond(200, '<!DOCTYPE html><html><body>Not available</body></html>', {
        'content-type': 'text/html; charset=UTF-8',
      }),
      respond(200, '<html><body><p>Not available</p></body></html>', {
        'content-type': 'text/xml',
      }),
    ]);
    for (let request = 0; request < 2; request += 1) {
      const miss = missOf(fulfilledValue(await run(client.getXml(SENATE_DETAIL_URL, schema))));
      expect(miss).toMatchObject({ kind: 'unexpected-content', expected: 'xml' });
    }
    expect(safeParse).not.toHaveBeenCalled();
  });

  it('treats malformed XML as unexpected content and schema failures as errors', async () => {
    const { client } = clientFor([
      respond(200, '<roll_call_vote><congress>119</roll_call_vote>', {
        'content-type': 'text/xml',
      }),
      respond(200, '<roll_call_vote><congress>119</congress></roll_call_vote>', {
        'content-type': 'text/xml',
      }),
    ]);
    expect(
      missOf(fulfilledValue(await run(client.getXml(SENATE_DETAIL_URL, rollCallSchema)))),
    ).toMatchObject({
      kind: 'unexpected-content',
      expected: 'xml',
    });
    expect(rejectionOf(await run(client.getXml(SENATE_DETAIL_URL, rollCallSchema)))).toBeInstanceOf(
      HttpSchemaMismatchError,
    );
  });
});

describe('getText / getBytes', () => {
  it('decodes text without a content-type check (GovInfo /htm is text/html)', async () => {
    const { client } = clientFor([
      respond(200, '<html><body><pre>A BILL</pre></body></html>', { 'content-type': 'text/html' }),
    ]);
    const success = successOf(
      fulfilledValue(
        await run(client.getText(new URL('https://api.govinfo.gov/packages/BILLS-119hr1ih/htm'))),
      ),
    );
    expect(success.value).toBe('<html><body><pre>A BILL</pre></body></html>');
  });

  it('returns raw bytes and their sha256 (bulk zips)', async () => {
    const zipHeader = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const { client } = clientFor([respond(200, zipHeader, { 'content-type': 'application/zip' })]);
    const success = successOf(
      fulfilledValue(
        await run(
          client.getBytes(new URL('https://data.openstates.org/json/latest/in_2026_json.zip')),
        ),
      ),
    );
    expect([...success.value]).toEqual([...zipHeader]);
    expect(success.meta.bodySha256).toBe(createHash('sha256').update(zipHeader).digest('hex'));
    expect(success.meta.bodyBytes).toBe(8);
  });
});

describe('requireHttpSuccess', () => {
  it('returns the success and throws HttpMissError carrying the miss otherwise', async () => {
    const { client } = clientFor([respondJson(CONGRESS_MEMBER_LIST_JSON), respond(404)]);
    const found = fulfilledValue(await run(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema)));
    expect(requireHttpSuccess(found).value.pagination.count).toBe(11);
    const missing = fulfilledValue(
      await run(client.getJson(CONGRESS_MEMBERS_URL, memberListSchema)),
    );
    expect(() => requireHttpSuccess(missing)).toThrow(HttpMissError);
    try {
      requireHttpSuccess(missing);
    } catch (error) {
      expect(error).toMatchObject({ code: 'HTTP_UNEXPECTED_MISS', miss: { kind: 'not-found' } });
    }
  });
});
