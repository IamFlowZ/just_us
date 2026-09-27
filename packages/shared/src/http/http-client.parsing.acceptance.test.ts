import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createHttpClient, requireHttpSuccess } from './http-client.js';
import { HttpMissError, HttpSchemaMismatchError } from './http-errors.js';
import type { FetchFunction } from './http-types.js';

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

function jsonResponse(body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function xmlResponse(body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/xml', ...headers } });
}

const CONGRESS_MEMBER_URL = new URL(
  'https://api.congress.gov/v3/member/congress/119/IN?format=json',
);
const SENATE_VOTE_MENU_URL = new URL(
  'https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml',
);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('getJson — schema parsing (acceptance: caller-supplied zod schema)', () => {
  const memberListSchema = z.object({
    members: z.array(z.object({ bioguideId: z.string(), name: z.string() })),
    pagination: z.object({ count: z.number() }),
  });

  it('returns the schema output type, with transforms applied', async () => {
    const upperNameSchema = z.object({
      name: z.string().transform((value) => value.toUpperCase()),
    });
    const { fetch } = createQueuedFetch([jsonResponse(JSON.stringify({ name: 'jim banks' }))]);
    const client = createHttpClient({ fetch });
    const result = await client.getJson(CONGRESS_MEMBER_URL, upperNameSchema);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.value).toEqual({ name: 'JIM BANKS' });
    }
  });

  it('a schema mismatch throws HttpSchemaMismatchError naming the endpoint and the first issues', async () => {
    const { fetch } = createQueuedFetch([
      jsonResponse(
        JSON.stringify({
          members: [{ bioguideId: 42, name: 'Jim' }],
          pagination: { count: 'one' },
        }),
      ),
    ]);
    const client = createHttpClient({ fetch });
    await client.getJson(CONGRESS_MEMBER_URL, memberListSchema).catch((error: unknown) => {
      expect(error).toBeInstanceOf(HttpSchemaMismatchError);
      const schemaError = error as HttpSchemaMismatchError;
      expect(schemaError.endpoint).toBe(
        'GET https://api.congress.gov/v3/member/congress/119/IN?format=json',
      );
      expect(schemaError.issueCount).toBe(2);
      expect(schemaError.issues.map((issue) => issue.path)).toEqual([
        'members[0].bioguideId',
        'pagination.count',
      ]);
      expect(schemaError.message).toContain(schemaError.endpoint);
      expect(schemaError.message).toContain('members[0].bioguideId');
    });
  });

  it('keeps only the first 5 issues when more than 5 fields are wrong', async () => {
    const manyBadMembers = Array.from({ length: 7 }, () => ({ bioguideId: 1, name: 2 }));
    const { fetch } = createQueuedFetch([
      jsonResponse(JSON.stringify({ members: manyBadMembers, pagination: { count: 1 } })),
    ]);
    const client = createHttpClient({ fetch });
    await client.getJson(CONGRESS_MEMBER_URL, memberListSchema).catch((error: unknown) => {
      const schemaError = error as HttpSchemaMismatchError;
      expect(schemaError.issueCount).toBe(14); // 7 members × 2 bad fields each
      expect(schemaError.issues).toHaveLength(5);
      expect(schemaError.message).toContain('…');
    });
  });
});

describe('getJson / getXml — unexpected-content misses (never thrown, always a typed Result)', () => {
  it('a 200 with an XML content-type where JSON was expected is an unexpected-content miss', async () => {
    const { fetch } = createQueuedFetch([xmlResponse('<api-root><member/></api-root>')]);
    const client = createHttpClient({ fetch });
    const result = await client.getJson(CONGRESS_MEMBER_URL, z.unknown());
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.kind === 'unexpected-content') {
      expect(result.error.expected).toBe('json');
      expect(result.error.contentType).toContain('xml');
    } else {
      expect.unreachable('expected an unexpected-content miss');
    }
  });

  it('a body that starts with "<" is sniffed as markup even without a telling content-type', async () => {
    const misleadingResponse = new Response('<html><body>oops</body></html>', {
      status: 200,
      headers: { 'content-type': 'application/json' }, // wrong on purpose
    });
    const { fetch } = createQueuedFetch([misleadingResponse]);
    const client = createHttpClient({ fetch });
    const result = await client.getJson(CONGRESS_MEMBER_URL, z.unknown());
    expect(result.ok).toBe(false);
  });

  it('invalid JSON syntax with a JSON content-type is an unexpected-content miss, not a thrown SyntaxError', async () => {
    const { fetch } = createQueuedFetch([jsonResponse('{not valid json')]);
    const client = createHttpClient({ fetch });
    const result = await client.getJson(CONGRESS_MEMBER_URL, z.unknown());
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.kind === 'unexpected-content') {
      expect(result.error.expected).toBe('json');
    }
  });

  it('an HTML content-type where XML was expected is an unexpected-content miss', async () => {
    const html = new Response('<html><body>Not Found</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    const { fetch } = createQueuedFetch([html]);
    const client = createHttpClient({ fetch });
    const result = await client.getXml(SENATE_VOTE_MENU_URL, z.unknown());
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.kind === 'unexpected-content') {
      expect(result.error.expected).toBe('xml');
    }
  });

  it('a JSON body routed through getXml (not well-formed XML) is an unexpected-content miss', async () => {
    const { fetch } = createQueuedFetch([jsonResponse('{"json":true}')]);
    const client = createHttpClient({ fetch });
    const result = await client.getXml(SENATE_VOTE_MENU_URL, z.unknown());
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.kind === 'unexpected-content') {
      expect(result.error.expected).toBe('xml');
    }
  });
});

describe('getXml — parses real (trimmed, recorded) XML and validates it with a caller schema', () => {
  const rollCallVoteSchema = z.object({
    roll_call_vote: z.object({
      vote_number: z.string(),
      question: z.string(),
      members: z.object({
        member: z.array(z.object({ lis_member_id: z.string(), vote_cast: z.string() })),
      }),
    }),
  });

  it('happy path: XML parsed and zod-validated end to end', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<roll_call_vote>
  <vote_number>00241</vote_number>
  <question>On the Nomination</question>
  <members>
    <member>
      <member_full>Alsobrooks (D-MD)</member_full>
      <vote_cast>Not Voting</vote_cast>
      <lis_member_id>S428</lis_member_id>
    </member>
  </members>
</roll_call_vote>`;
    const detailUrl = new URL(
      'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00241.xml',
    );
    const { fetch } = createQueuedFetch([xmlResponse(xml)]);
    const client = createHttpClient({ fetch });
    const result = await client.getXml(detailUrl, rollCallVoteSchema, {
      xml: { arrayPaths: ['roll_call_vote.members.member'] },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.value.roll_call_vote.vote_number).toBe('00241');
      expect(result.value.value.roll_call_vote.members.member).toHaveLength(1);
    }
  });

  it('without the arrayPaths hint, a single member is not an array and fails the array-shaped schema', async () => {
    const xml = `<roll_call_vote><vote_number>00241</vote_number><question>On the Nomination</question><members><member><vote_cast>Not Voting</vote_cast><lis_member_id>S428</lis_member_id></member></members></roll_call_vote>`;
    const { fetch } = createQueuedFetch([xmlResponse(xml)]);
    const client = createHttpClient({ fetch });
    await expect(client.getXml(SENATE_VOTE_MENU_URL, rollCallVoteSchema)).rejects.toBeInstanceOf(
      HttpSchemaMismatchError,
    );
  });
});

describe('conditional requests and redirects', () => {
  it('a 304 is a not-modified miss carrying etag/last-modified in meta.headers', async () => {
    const { fetch } = createQueuedFetch([
      new Response(null, {
        status: 304,
        headers: { etag: '"v2"', 'last-modified': 'Sat, 26 Sep 2026 09:00:00 GMT' },
      }),
    ]);
    const client = createHttpClient({ fetch });
    const result = await client.getXml(SENATE_VOTE_MENU_URL, z.unknown());
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.kind === 'not-modified') {
      expect(result.error.meta.headers['etag']).toBe('"v2"');
      expect(result.error.meta.headers['last-modified']).toBe('Sat, 26 Sep 2026 09:00:00 GMT');
      expect(result.error.meta.bodySha256).toBeNull();
    } else {
      expect.unreachable('expected a not-modified miss');
    }
  });

  it('sends If-Modified-Since as an HTTP date string built from the caller Date', async () => {
    const { fetch, calls } = createQueuedFetch([new Response(null, { status: 304 })]);
    const client = createHttpClient({ fetch });
    const lastFetched = new Date(Date.UTC(2026, 8, 25, 9, 0, 0));
    await client.getXml(SENATE_VOTE_MENU_URL, z.unknown(), { ifModifiedSince: lastFetched });
    const headers = calls[0]?.init.headers as Headers;
    expect(headers.get('if-modified-since')).toBe(lastFetched.toUTCString());
  });

  it('sends If-None-Match verbatim', async () => {
    const { fetch, calls } = createQueuedFetch([new Response(null, { status: 304 })]);
    const client = createHttpClient({ fetch });
    await client.getXml(SENATE_VOTE_MENU_URL, z.unknown(), { ifNoneMatch: '"abc123"' });
    const headers = calls[0]?.init.headers as Headers;
    expect(headers.get('if-none-match')).toBe('"abc123"');
  });

  it.each([301, 302, 303, 307, 308])(
    'a %i redirect is a typed not-found miss carrying the Location',
    async (status) => {
      const { fetch } = createQueuedFetch([
        new Response(null, {
          status,
          headers: {
            location:
              'https://www.senate.gov/pagelayout/general/one_item_and_teasers/file_not_found.htm',
          },
        }),
      ]);
      const client = createHttpClient({ fetch });
      const result = await client.getXml(SENATE_VOTE_MENU_URL, z.unknown());
      expect(result.ok).toBe(false);
      if (!result.ok && result.error.kind === 'not-found') {
        expect(result.error.reason).toBe('redirect');
        expect(result.error.location).toContain('file_not_found.htm');
      } else {
        expect.unreachable(`expected a redirect miss for status ${status}`);
      }
    },
  );

  it('fetch is called with redirect: "manual" (never follows redirects itself)', async () => {
    const { fetch, calls } = createQueuedFetch([new Response(null, { status: 200 })]);
    const client = createHttpClient({ fetch });
    await client.getText(SENATE_VOTE_MENU_URL);
    expect(calls[0]?.init.redirect).toBe('manual');
  });
});

describe('requireHttpSuccess', () => {
  it('passes an Ok result through unchanged', async () => {
    const { fetch } = createQueuedFetch([jsonResponse('{"a":1}')]);
    const client = createHttpClient({ fetch });
    const result = await client.getJson(CONGRESS_MEMBER_URL, z.object({ a: z.number() }));
    expect(requireHttpSuccess(result).value).toEqual({ a: 1 });
  });

  it('throws HttpMissError carrying the original miss when given an Err', async () => {
    const { fetch } = createQueuedFetch([new Response(null, { status: 404 })]);
    const client = createHttpClient({ fetch });
    const result = await client.getJson(CONGRESS_MEMBER_URL, z.unknown());
    expect(() => requireHttpSuccess(result)).toThrow(HttpMissError);
    try {
      requireHttpSuccess(result);
    } catch (error) {
      expect((error as HttpMissError).miss).toEqual(!result.ok ? result.error : undefined);
    }
  });
});

describe('getText / getBytes — no content-type gate', () => {
  it('getText returns an HTML body as plain text (GovInfo /htm is text/html by design)', async () => {
    const htmUrl = new URL('https://api.govinfo.gov/packages/BILLS-119hr1ih/htm');
    const { fetch } = createQueuedFetch([
      new Response('<html><body>Bill text</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    ]);
    const client = createHttpClient({ fetch });
    const result = await client.getText(htmUrl);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.value).toContain('Bill text');
    }
  });

  it('getBytes returns the raw bytes regardless of content type', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const { fetch } = createQueuedFetch([
      new Response(bytes, { status: 200, headers: { 'content-type': 'application/zip' } }),
    ]);
    const client = createHttpClient({ fetch });
    const result = await client.getBytes(
      new URL('https://data.openstates.org/sessions/in/2026.zip'),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.value).toEqual(bytes);
    }
  });
});

describe('Accept headers and header precedence', () => {
  it.each([
    ['getJson', 'application/json'],
    ['getXml', 'application/xml, text/xml;q=0.9, */*;q=0.1'],
    ['getText', '*/*'],
    ['getBytes', '*/*'],
  ] as const)('%s sends the documented default Accept header', async (method, expectedAccept) => {
    const { fetch, calls } = createQueuedFetch([new Response('ok', { status: 200 })]);
    const client = createHttpClient({ fetch });
    if (method === 'getJson' || method === 'getXml') {
      await client[method](CONGRESS_MEMBER_URL, z.unknown());
    } else {
      await client[method](CONGRESS_MEMBER_URL);
    }
    const headers = calls[0]?.init.headers as Headers;
    expect(headers.get('accept')).toBe(expectedAccept);
  });

  it('a caller-supplied Accept header wins over the helper default', async () => {
    const { fetch, calls } = createQueuedFetch([jsonResponse('{}')]);
    const client = createHttpClient({ fetch });
    await client.getJson(CONGRESS_MEMBER_URL, z.unknown(), {
      headers: { accept: 'application/vnd.custom+json' },
    });
    const headers = calls[0]?.init.headers as Headers;
    expect(headers.get('accept')).toBe('application/vnd.custom+json');
  });

  it('no User-Agent header is sent by default (gate-1 decision 1)', async () => {
    const { fetch, calls } = createQueuedFetch([jsonResponse('{}')]);
    const client = createHttpClient({ fetch });
    await client.getJson(CONGRESS_MEMBER_URL, z.unknown());
    const headers = calls[0]?.init.headers as Headers;
    expect(headers.has('user-agent')).toBe(false);
  });

  it('a configured userAgent is sent when supplied', async () => {
    const { fetch, calls } = createQueuedFetch([jsonResponse('{}')]);
    const client = createHttpClient({
      fetch,
      userAgent: 'just-us/0.1 (+https://example.org/just-us)',
    });
    await client.getJson(CONGRESS_MEMBER_URL, z.unknown());
    const headers = calls[0]?.init.headers as Headers;
    expect(headers.get('user-agent')).toBe('just-us/0.1 (+https://example.org/just-us)');
  });
});
