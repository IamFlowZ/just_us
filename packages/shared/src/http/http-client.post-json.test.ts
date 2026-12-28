import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLogger, serializeError } from '../logging/create-logger.js';
import { DEFAULT_HOST_POLICIES, KNOWN_HOSTS } from './host-policy.js';
import { createHttpClient, type HttpClientOptions } from './http-client.js';
import {
  HttpRetryExhaustedError,
  HttpSchemaMismatchError,
  HttpStatusError,
} from './http-errors.js';
import {
  type FetchStep,
  logCapture,
  rejectionOf,
  rejectWith,
  respond,
  respondJson,
  scriptedFetch,
  settle,
} from './testing/fake-http.js';

const URL_UNDER_TEST = new URL('https://api.postmarkapp.com/email');
/** A host whose policy allows body previews: a POST must withhold them there too. */
const PREVIEWED_HOST_URL = new URL('https://api.congress.gov/v3/post-probe');
const REQUEST_CANARY = 'request-canary@example.invalid';
const RESPONSE_CANARY = 'response-canary@example.invalid';

const REQUEST = {
  body: { To: REQUEST_CANARY, Subject: 'héllo' },
  schema: z.object({ id: z.string() }),
  rejectionSchema: z.object({ ErrorCode: z.number(), Message: z.string() }),
} as const;

function clientFor(steps: readonly FetchStep[], options: Omit<HttpClientOptions, 'fetch'> = {}) {
  const fake = scriptedFetch(steps);
  return {
    client: createHttpClient({ random: () => 0, ...options, fetch: fake.fetch }),
    calls: fake.calls,
  };
}

async function run<T>(promise: Promise<T>): Promise<Awaited<ReturnType<typeof settle<T>>>> {
  const settled = settle(promise);
  await vi.runAllTimersAsync();
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse('2026-12-28T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('postJson: what is sent', () => {
  it('POSTs the serialised body as JSON and parses a 200', async () => {
    const { client, calls } = clientFor([respondJson('{"id":"a1"}')]);
    const settled = await run(
      client.postJson(URL_UNDER_TEST, REQUEST, { headers: { 'X-Token': 't' } }),
    );
    expect(settled).toMatchObject({
      status: 'fulfilled',
      value: {
        ok: true,
        value: {
          value: { id: 'a1' },
          meta: { endpoint: 'POST https://api.postmarkapp.com/email' },
        },
      },
    });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.method).toBe('POST');
    expect(call?.redirect).toBe('manual');
    expect(call?.body).toBe(JSON.stringify(REQUEST.body));
    expect(call?.headers.get('content-type')).toBe('application/json');
    expect(call?.headers.get('accept')).toBe('application/json');
    expect(call?.headers.get('x-token')).toBe('t');
  });

  it('refuses a body JSON cannot hold, before anything is sent', async () => {
    const { client, calls } = clientFor([]);
    const error = rejectionOf(
      await run(client.postJson(URL_UNDER_TEST, { ...REQUEST, body: undefined })),
    );
    expect(error).toBeInstanceOf(TypeError);
    expect(calls).toHaveLength(0);
  });

  it('still sends a GET without a body or a content type', async () => {
    const { client, calls } = clientFor([respondJson('{}')]);
    await run(client.getJson(URL_UNDER_TEST, z.unknown()));
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.body).toBeNull();
    expect(calls[0]?.headers.has('content-type')).toBe(false);
  });
});

describe('postJson: attempts', () => {
  it.each([429, 500, 503])('makes one attempt by default (synthetic %i)', async (status) => {
    const { client, calls } = clientFor([respond(status, ''), respondJson('{"id":"never"}')]);
    const error = rejectionOf(await run(client.postJson(URL_UNDER_TEST, REQUEST)));
    expect(error).toBeInstanceOf(HttpRetryExhaustedError);
    expect(calls).toHaveLength(1);
  });

  it('does not repeat a dropped connection, although the host policy allows four attempts', async () => {
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.postmark].retry.maxAttempts).toBeGreaterThan(1);
    const { client, calls } = clientFor([
      rejectWith(new TypeError('fetch failed')),
      respondJson('{"id":"never"}'),
    ]);
    expect(rejectionOf(await run(client.postJson(URL_UNDER_TEST, REQUEST)))).toBeInstanceOf(
      HttpRetryExhaustedError,
    );
    expect(calls).toHaveLength(1);
  });

  it('retries when the caller says the call is idempotent', async () => {
    const { client, calls } = clientFor([respond(503, ''), respondJson('{"id":"b2"}')]);
    const settled = await run(client.postJson(URL_UNDER_TEST, REQUEST, { maxAttempts: 2 }));
    expect(settled.status).toBe('fulfilled');
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toBe(JSON.stringify(REQUEST.body));
  });
});

describe('postJson: refusals', () => {
  const REFUSAL = JSON.stringify({ ErrorCode: 406, Message: `inactive: ${RESPONSE_CANARY}` });

  it('returns a refusal whose body matches as data, without a body digest', async () => {
    const { client } = clientFor([respond(422, REFUSAL)]);
    expect(await run(client.postJson(URL_UNDER_TEST, REQUEST))).toMatchObject({
      status: 'fulfilled',
      value: {
        ok: false,
        error: {
          kind: 'rejected',
          status: 422,
          body: { ErrorCode: 406 },
          meta: { status: 422, bodySha256: null },
        },
      },
    });
  });

  it.each([
    ['another shape', JSON.stringify({ problem: RESPONSE_CANARY })],
    ['no JSON', `<p>${RESPONSE_CANARY}</p>`],
    ['nothing', ''],
  ])('throws HttpStatusError when the body is %s', async (_name, body) => {
    const { client } = clientFor([respond(422, body)]);
    const error = rejectionOf(await run(client.postJson(URL_UNDER_TEST, REQUEST)));
    expect(error).toBeInstanceOf(HttpStatusError);
    expect(JSON.stringify(serializeError(error))).not.toContain(RESPONSE_CANARY);
  });

  it('returns a 404 as a miss', async () => {
    const { client } = clientFor([respond(404, REFUSAL)]);
    expect(await run(client.postJson(URL_UNDER_TEST, REQUEST))).toMatchObject({
      value: { ok: false, error: { kind: 'not-found', meta: { bodySha256: null } } },
    });
  });
});

describe('postJson: neither body reaches an error, a log line or meta', () => {
  const steps: readonly (readonly [string, readonly FetchStep[]])[] = [
    ['a success', [respondJson(`{"id":"${RESPONSE_CANARY}"}`)]],
    ['a success of another shape', [respondJson(`{"other":"${RESPONSE_CANARY}"}`)]],
    ['a success that is not JSON', [respond(200, RESPONSE_CANARY)]],
    ['a matching refusal', [respond(422, `{"ErrorCode":1,"Message":"${RESPONSE_CANARY}"}`)]],
    ['a refusal of another shape', [respond(400, `{"x":"${RESPONSE_CANARY}"}`)]],
    ['retries', [respond(503, RESPONSE_CANARY), respond(500, RESPONSE_CANARY)]],
  ];

  it.each(
    [URL_UNDER_TEST, PREVIEWED_HOST_URL].flatMap((url) =>
      steps.map(([name, script]) => [name, url.hostname, url, script] as const),
    ),
  )('%s from %s', async (name, hostname, url, script) => {
    const capture = logCapture();
    const { client } = clientFor(script, {
      logger: createLogger({ level: 'trace', destination: capture.destination }),
    });
    const settled = await run(client.postJson(url, REQUEST, { maxAttempts: script.length }));
    const exposed =
      settled.status === 'rejected'
        ? JSON.stringify([serializeError(settled.reason), String(settled.reason)])
        : JSON.stringify(settled.value.ok ? settled.value.value.meta : settled.value.error.meta);
    const everything = exposed + capture.raw();
    expect(everything).not.toContain(REQUEST_CANARY);
    // A GET of a previewed host may show a 2xx body that is not JSON; only refusals are withheld there.
    if (!(name === 'a success that is not JSON' && hostname !== URL_UNDER_TEST.hostname)) {
      expect(everything).not.toContain(RESPONSE_CANARY);
    }
  });

  it('names the schema issue of a 2xx, never the value', async () => {
    const { client } = clientFor([respondJson(`{"id":5,"x":"${RESPONSE_CANARY}"}`)]);
    const error = rejectionOf(await run(client.postJson(URL_UNDER_TEST, REQUEST)));
    expect(error).toBeInstanceOf(HttpSchemaMismatchError);
    expect(String(error)).not.toContain(RESPONSE_CANARY);
  });
});

describe('the Postmark host policy', () => {
  it('sends five a second and shows neither queries nor bodies', () => {
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.postmark]).toMatchObject({
      rateLimit: { tokensPerSecond: 5, burst: 5 },
      timeoutMs: 15_000,
      logQueryString: false,
      captureBodyPreview: false,
    });
  });
});
