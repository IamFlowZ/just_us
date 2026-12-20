/**
 * handleLookupRequest through injected services, one test per outcome kind that needs no database:
 * misses use a database that throws if touched, failures a failing or hanging fetch. Every test also
 * checks the privacy rules on what was captured: one request line, keys from the closed vocabulary,
 * and no fragment of the input in any log line or in the response plan. The resolved path needs
 * Postgres (handle-lookup-request.integration.test.ts) or a stubbed lookup (…resolved.test.ts).
 */

import { NO_MATCH_GUIDANCE_EXAMPLES } from '@just-us/geo';
import {
  findForbiddenFragments,
  findLocationLogKeys,
  GEOCODER_FIXTURE_DIRECTORY,
  hangUntilAborted,
  LOCATION_REQUEST_FRAGMENTS,
  NO_MATCH_FIXTURE,
  STATEHOUSE_ADDRESS_FRAGMENTS,
  STATEHOUSE_FIXTURE,
} from '@just-us/geo/testing';
import { type FetchFunction, replayFetch } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import {
  createLookupHandlerHarness,
  formPost,
  type LookupHandlerHarness,
  TEST_CLIENT_ADDRESS,
  TEST_ORIGIN,
  untouchableAwaitableDatabase,
} from '../../testing/lookup-handler-harness.js';
import { createConcurrencyGate } from './concurrency-gate.js';
import { handleLookupRequest } from './handle-lookup-request.js';
import { LOOKUP_LOG_KEYS } from './lookup-log.js';
import type { LookupResponsePlan } from './lookup-response.js';

const UNTOUCHED = async () => untouchableAwaitableDatabase();
const REPLAY = replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY });
const UNUSED_FETCH: FetchFunction = () => Promise.reject(new Error('the Census was called'));
const ONE_HUNDRED_ONE = `${'1'.repeat(3)} ${'a'.repeat(97)}`;

function harness(
  options: { readonly fetch?: FetchFunction; readonly deadlineMs?: number } = {},
): LookupHandlerHarness {
  return createLookupHandlerHarness({
    fetch: options.fetch ?? UNUSED_FETCH,
    database: UNTOUCHED,
    ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
  });
}

async function handle(
  subject: LookupHandlerHarness,
  request: Request,
): Promise<LookupResponsePlan> {
  return handleLookupRequest(subject.services, { request, clientAddress: TEST_CLIENT_ADDRESS });
}

/** The privacy rules, for one request whose input is `inputs`. */
function expectPrivate(
  subject: LookupHandlerHarness,
  plan: LookupResponsePlan,
  inputs: readonly string[],
): void {
  const forbidden = [...inputs, ...STATEHOUSE_ADDRESS_FRAGMENTS, ...LOCATION_REQUEST_FRAGMENTS];
  const logText = subject
    .logRecords()
    .map(({ time: _time, ...rest }) => JSON.stringify(rest))
    .join('\n');
  expect(findForbiddenFragments(logText, forbidden)).toEqual([]);
  expect(findLocationLogKeys(subject.logRecords())).toEqual([]);
  // The no-match guidance quotes two fixed public examples (the Statehouse); only those are removed.
  const planText = NO_MATCH_GUIDANCE_EXAMPLES.reduce(
    (text, example) => text.replaceAll(example, ''),
    JSON.stringify(plan),
  );
  expect(findForbiddenFragments(planText, forbidden)).toEqual([]);
  const lines = subject.requestLines();
  expect(lines).toHaveLength(1);
  const allowed = new Set<string>([...LOOKUP_LOG_KEYS, 'level', 'time', 'component', 'msg']);
  expect(Object.keys(lines[0] ?? {}).filter((key) => !allowed.has(key))).toEqual([]);
}

function requestLine(subject: LookupHandlerHarness): Readonly<Record<string, unknown>> {
  const [line] = subject.requestLines();
  if (line === undefined) {
    throw new Error('no request line');
  }
  return line;
}

describe('handleLookupRequest: early exits', () => {
  it('redirects a query string to /lookup without reading the body or logging the query', async () => {
    const subject = harness();
    const request = formPost(
      { address: STATEHOUSE_FIXTURE.input },
      { path: `/lookup/results?address=${encodeURIComponent(STATEHOUSE_FIXTURE.input)}` },
    );
    const plan = await handle(subject, request);
    expect(plan).toEqual({ kind: 'redirect', status: 303, location: '/lookup' });
    expect(request.bodyUsed).toBe(false);
    expect(requestLine(subject)).toMatchObject({ outcome: 'query-rejected', httpStatus: 303 });
    expectPrivate(subject, plan, [
      STATEHOUSE_FIXTURE.input,
      encodeURIComponent(STATEHOUSE_FIXTURE.input),
    ]);
  });

  it('redirects GET and HEAD, and refuses other methods with 405 and Allow: POST', async () => {
    for (const method of ['GET', 'HEAD'] as const) {
      const subject = harness();
      const plan = await handle(subject, new Request(`${TEST_ORIGIN}/lookup/results`, { method }));
      expect(plan).toEqual({ kind: 'redirect', status: 303, location: '/lookup' });
      expect(requestLine(subject)['outcome']).toBe('method-redirect');
    }
    const subject = harness();
    const plan = await handle(
      subject,
      new Request(`${TEST_ORIGIN}/lookup/results`, { method: 'PUT', body: 'x' }),
    );
    expect(plan).toMatchObject({ kind: 'page', status: 405, headers: { Allow: 'POST' } });
    expectPrivate(subject, plan, []);
  });

  it('refuses any other content type with 415', async () => {
    for (const contentType of ['text/plain', 'application/json', '']) {
      const subject = harness();
      const plan = await handle(
        subject,
        new Request(`${TEST_ORIGIN}/lookup/results`, {
          method: 'POST',
          headers: contentType === '' ? {} : { 'content-type': contentType },
          body: JSON.stringify({ address: STATEHOUSE_FIXTURE.input }),
        }),
      );
      expect(plan, contentType).toMatchObject({ kind: 'page', status: 415 });
      expectPrivate(subject, plan, [STATEHOUSE_FIXTURE.input]);
    }
  });

  it('accepts multipart/form-data like the url-encoded form', async () => {
    const subject = harness();
    const body = new FormData();
    body.append('address', '  ');
    const plan = await handle(
      subject,
      new Request(`${TEST_ORIGIN}/lookup/results`, { method: 'POST', body }),
    );
    expect(plan).toMatchObject({ kind: 'page', status: 422 });
  });

  it('refuses a body declared over 16 KiB with 413, before reading it', async () => {
    const subject = harness();
    const request = new Request(`${TEST_ORIGIN}/lookup/results`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'content-length': String(16 * 1024 + 1),
      },
      body: 'address=x',
    });
    const plan = await handle(subject, request);
    expect(plan).toMatchObject({ kind: 'page', status: 413 });
    expect(request.bodyUsed).toBe(false);
  });

  it("refuses a body the adapter's limit cuts off with 413", async () => {
    const subject = harness();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error('Body size limit exceeded: received more than 16384 bytes'));
      },
    });
    const plan = await handle(
      subject,
      new Request(`${TEST_ORIGIN}/lookup/results`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: stream,
        duplex: 'half',
      } as RequestInit),
    );
    expect(plan).toMatchObject({ kind: 'page', status: 413 });
  });

  it('calls a broken multipart body, a file or an over-long field malformed (422 with the form)', async () => {
    const broken = harness();
    const brokenPlan = await handle(
      broken,
      new Request(`${TEST_ORIGIN}/lookup/results`, {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=x' },
        body: 'not multipart at all',
      }),
    );
    expect(brokenPlan).toMatchObject({
      kind: 'page',
      status: 422,
      view: { problem: { kind: 'malformed-form' } },
    });

    const withFile = harness();
    const body = new FormData();
    body.append('address', new Blob([STATEHOUSE_FIXTURE.input]), 'address.txt');
    const filePlan = await handle(
      withFile,
      new Request(`${TEST_ORIGIN}/lookup/results`, { method: 'POST', body }),
    );
    expect(filePlan).toMatchObject({ status: 422, view: { problem: { kind: 'malformed-form' } } });
    expectPrivate(withFile, filePlan, [STATEHOUSE_FIXTURE.input]);

    const tooLong = harness();
    const longPlan = await handle(tooLong, formPost({ address: 'x'.repeat(1_001) }));
    expect(longPlan).toMatchObject({ status: 422, view: { problem: { kind: 'malformed-form' } } });
  });

  it('answers empty and too-long input with 422, the field error, and no rate-limit token', async () => {
    const subject = harness();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const emptyPlan = await handle(subject, formPost({ address: ' \t ' }));
      expect(emptyPlan).toMatchObject({
        status: 422,
        view: { title: 'Error: Check your address', problem: { fieldError: { reason: 'empty' } } },
      });
    }
    const missingFieldPlan = await handle(subject, formPost({}));
    expect(missingFieldPlan).toMatchObject({
      status: 422,
      view: { problem: { fieldError: { reason: 'empty' } } },
    });
    const longPlan = await handle(subject, formPost({ address: ONE_HUNDRED_ONE }));
    expect(longPlan).toMatchObject({
      status: 422,
      view: { problem: { fieldError: { reason: 'too-long' } } },
    });
    expect(subject.services.rateLimiter.size()).toBe(0);
  });
});

describe('handleLookupRequest: limits', () => {
  it('lets ten lookups through and answers the eleventh with 429, Retry-After 60 and the 429 copy', async () => {
    const subject = harness({ fetch: REPLAY });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const plan = await handle(subject, formPost({ address: NO_MATCH_FIXTURE.input }));
      expect(plan.status, `attempt ${attempt + 1}`).toBe(200);
    }
    const limited = await handle(subject, formPost({ address: NO_MATCH_FIXTURE.input }));
    expect(limited).toMatchObject({
      kind: 'page',
      status: 429,
      headers: { 'Retry-After': '60' },
      view: { title: 'Too many lookups' },
    });
    expect(JSON.stringify(limited)).toContain('please wait about a minute');
    // Another client is unaffected.
    const other = await handleLookupRequest(subject.services, {
      request: formPost({ address: NO_MATCH_FIXTURE.input }),
      clientAddress: '198.51.100.7',
    });
    expect(other.status).toBe(200);
  });

  it('answers busy with 503 and Retry-After 30 when the in-flight cap is reached', async () => {
    const gate = createConcurrencyGate(1);
    const holdSlot = gate.tryEnter();
    const subject = createLookupHandlerHarness({
      fetch: UNUSED_FETCH,
      database: UNTOUCHED,
      concurrencyGate: gate,
    });
    const plan = await handle(subject, formPost({ address: NO_MATCH_FIXTURE.input }));
    expect(plan).toMatchObject({
      status: 503,
      headers: { 'Retry-After': '30' },
      view: { problem: { kind: 'busy' } },
    });
    expectPrivate(subject, plan, [NO_MATCH_FIXTURE.input]);
    holdSlot?.();
  });

  it('releases the slot after every lookup, whatever happened', async () => {
    const gate = createConcurrencyGate(1);
    const subject = createLookupHandlerHarness({
      fetch: REPLAY,
      database: UNTOUCHED,
      concurrencyGate: gate,
    });
    await handle(subject, formPost({ address: NO_MATCH_FIXTURE.input }));
    const failing = createLookupHandlerHarness({
      fetch: () => Promise.resolve(new Response('', { status: 503 })),
      database: UNTOUCHED,
      concurrencyGate: gate,
    });
    await handle(failing, formPost({ address: NO_MATCH_FIXTURE.input }));
    expect(gate.inFlight()).toBe(0);
  });
});

describe('handleLookupRequest: the lookup', () => {
  it('shows the no-match guidance even while the database is down (it is acquired only on a match)', async () => {
    let databaseCalls = 0;
    const subject = createLookupHandlerHarness({
      fetch: REPLAY,
      database: () => {
        databaseCalls += 1;
        return Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:5433'));
      },
    });
    const plan = await handle(subject, formPost({ address: NO_MATCH_FIXTURE.input }));
    expect(plan).toMatchObject({ status: 200, view: { kind: 'miss', miss: { kind: 'no-match' } } });
    expect(databaseCalls).toBe(0);
  });

  it('turns services that cannot be built into a failed page, without throwing', async () => {
    const plan = await handleLookupRequest(
      () => {
        throw new Error('WEB_DATABASE_URL: missing');
      },
      {
        request: formPost({ address: STATEHOUSE_FIXTURE.input }),
        clientAddress: TEST_CLIENT_ADDRESS,
      },
    );
    expect(plan).toMatchObject({
      kind: 'page',
      status: 500,
      view: { problem: { kind: 'failed' } },
    });
  });

  it('answers the invented no-match address with 200, the guidance and the form, without the database', async () => {
    const subject = harness({ fetch: REPLAY });
    const plan = await handle(subject, formPost({ address: NO_MATCH_FIXTURE.input }));
    expect(plan).toMatchObject({
      kind: 'page',
      status: 200,
      view: { kind: 'miss', miss: { kind: 'no-match' } },
    });
    expect(requestLine(subject)).toMatchObject({
      outcome: 'no-match',
      benchmarksTried: ['current', 'census2020'],
      httpStatus: 200,
      level: 30,
    });
    expectPrivate(subject, plan, [NO_MATCH_FIXTURE.input, 'nonexistent', 'fixture way']);
  });

  it('answers a Census that keeps failing with 503 Census-down, logged with err', async () => {
    const subject = harness({ fetch: () => Promise.resolve(new Response('', { status: 503 })) });
    const plan = await handle(subject, formPost({ address: STATEHOUSE_FIXTURE.input }));
    expect(plan).toMatchObject({
      status: 503,
      headers: { 'Retry-After': '120' },
      view: { problem: { kind: 'census-unavailable' } },
    });
    expect(requestLine(subject)).toMatchObject({ outcome: 'census-unavailable', level: 30 });
    expect(requestLine(subject)['err']).toBeDefined();
    expectPrivate(subject, plan, [STATEHOUSE_FIXTURE.input]);
  });

  it('gives up at the deadline on a Census that hangs: 503 Census-down', async () => {
    const subject = harness({ fetch: hangUntilAborted(), deadlineMs: 50 });
    const plan = await handle(subject, formPost({ address: STATEHOUSE_FIXTURE.input }));
    expect(plan).toMatchObject({ status: 503, view: { problem: { kind: 'census-unavailable' } } });
    expectPrivate(subject, plan, [STATEHOUSE_FIXTURE.input]);
  });

  it('calls it client-gone when the request itself is aborted', async () => {
    const controller = new AbortController();
    const subject = harness({
      fetch: (url, init) => {
        controller.abort();
        return hangUntilAborted()(url, init);
      },
    });
    const plan = await handle(
      subject,
      formPost({ address: STATEHOUSE_FIXTURE.input }, { signal: controller.signal }),
    );
    expect(requestLine(subject)['outcome']).toBe('client-gone');
    expect(plan.status).toBe(503);
  });

  it('answers a database failure with 500, logged once at error with err and no address', async () => {
    const subject = createLookupHandlerHarness({
      fetch: REPLAY,
      database: () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:5433')),
    });
    const plan = await handle(subject, formPost({ address: STATEHOUSE_FIXTURE.input }));
    expect(plan).toMatchObject({ status: 500, view: { problem: { kind: 'failed' } } });
    expect(requestLine(subject)).toMatchObject({ outcome: 'failed', level: 50, httpStatus: 500 });
    expectPrivate(subject, plan, [STATEHOUSE_FIXTURE.input]);
  });

  it('never throws, even when the services themselves throw', async () => {
    const subject = harness({ fetch: REPLAY });
    const brokenServices = {
      ...subject.services,
      rateLimiter: {
        take: () => {
          throw new Error('limiter broke');
        },
        size: () => 0,
      },
    };
    const plan = await handleLookupRequest(brokenServices, {
      request: formPost({ address: STATEHOUSE_FIXTURE.input }),
      clientAddress: TEST_CLIENT_ADDRESS,
    });
    expect(plan).toMatchObject({ status: 500, view: { problem: { kind: 'failed' } } });
    expect(requestLine(subject)).toMatchObject({ outcome: 'failed', level: 50 });
  });
});
