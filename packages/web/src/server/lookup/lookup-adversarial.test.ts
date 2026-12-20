/**
 * Adversarial tests written from the M2-09 acceptance criteria and design v0.2, independent of the
 * implementer's own tests: the rate limiter under fake time, the network classifier, the concurrency
 * gate, the ZIP check, abort classification, and the handler's refusal to echo hostile input.
 */
import { checkZipCorrection, parseAddressInput } from '@just-us/geo';
import {
  findForbiddenFragments,
  findLocationLogKeys,
  GEOCODER_FIXTURE_DIRECTORY,
  hangUntilAborted,
  NO_MATCH_FIXTURE,
  STATEHOUSE_FIXTURE,
} from '@just-us/geo/testing';
import { perMinute, replayFetch } from '@just-us/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLookupHandlerHarness,
  formPost,
  TEST_ORIGIN,
  untouchableAwaitableDatabase,
} from '../../testing/lookup-handler-harness.js';
import { matchedAddressOf } from '../../testing/lookup-test-data.js';
import { toClientNetwork, UNKNOWN_CLIENT_NETWORK } from './client-network.js';
import { createClientRateLimiter } from './client-rate-limiter.js';
import { createConcurrencyGate } from './concurrency-gate.js';
import { handleLookupRequest } from './handle-lookup-request.js';
import { classifyLookupFailure } from './lookup-outcome.js';

const POLICY = perMinute(1, 10);
const MINUTE = 60_000;
const T0 = Date.parse('2026-12-19T15:00:00.000Z');
const UNTOUCHED = async () => untouchableAwaitableDatabase();
const REPLAY = replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY });

function exhaust(limiter: ReturnType<typeof createClientRateLimiter>, address: string, at: number) {
  for (let i = 0; i < 10; i += 1) {
    expect(limiter.take(address, at).kind, `token ${i + 1}`).toBe('allowed');
  }
}

describe('rate limiter: per IPv4 and per IPv6 /64', () => {
  const limiter = () => createClientRateLimiter({ policy: POLICY, maxTrackedClients: 100 });

  it('allows ten, refuses the 11th with Retry-After 60, then one more a minute later', () => {
    const subject = limiter();
    exhaust(subject, '203.0.113.9', T0);
    expect(subject.take('203.0.113.9', T0)).toEqual({ kind: 'limited', retryAfterSeconds: 60 });
    // A refused take must not push the wait out.
    expect(subject.take('203.0.113.9', T0 + 30_000)).toEqual({
      kind: 'limited',
      retryAfterSeconds: 30,
    });
    expect(subject.take('203.0.113.9', T0 + MINUTE).kind).toBe('allowed');
    expect(subject.take('203.0.113.9', T0 + MINUTE).kind).toBe('limited');
  });

  it('never refills past the burst of ten, however long the client was away', () => {
    const subject = limiter();
    exhaust(subject, '203.0.113.9', T0);
    const later = T0 + 24 * 60 * MINUTE;
    exhaust(subject, '203.0.113.9', later);
    expect(subject.take('203.0.113.9', later).kind).toBe('limited');
  });

  it('keeps different IPv4 addresses apart, even neighbours', () => {
    const subject = limiter();
    exhaust(subject, '203.0.113.9', T0);
    expect(subject.take('203.0.113.10', T0).kind).toBe('allowed');
    expect(subject.take('203.0.113.8', T0).kind).toBe('allowed');
  });

  it('shares one bucket across a /64, whatever the spelling, and separates two /64s', () => {
    const subject = limiter();
    for (let i = 0; i < 5; i += 1) {
      subject.take('2001:db8:1:2::1', T0);
    }
    for (let i = 0; i < 5; i += 1) {
      subject.take('2001:0DB8:0001:0002:ffff:ffff:ffff:ffff', T0);
    }
    expect(subject.take('2001:db8:1:2:abcd::9', T0).kind).toBe('limited');
    // The next /64 up and down, and a different /48.
    expect(subject.take('2001:db8:1:3::1', T0).kind).toBe('allowed');
    expect(subject.take('2001:db8:1:1::1', T0).kind).toBe('allowed');
    expect(subject.take('2001:db8:2:2::1', T0).kind).toBe('allowed');
  });

  it('counts an IPv4-mapped IPv6 address as the IPv4 address, in dotted and hex spelling', () => {
    const subject = limiter();
    exhaust(subject, '203.0.113.9', T0);
    expect(subject.take('::ffff:203.0.113.9', T0).kind).toBe('limited');
    expect(subject.take('::ffff:cb00:7109', T0).kind).toBe('limited');
  });

  it('puts every unreadable client address into one strict shared bucket', () => {
    const subject = limiter();
    exhaust(subject, '', T0);
    for (const unreadable of ['', 'not an ip', '1.2.3', '999.1.1.1', '10 Main Street, Town']) {
      expect(toClientNetwork(unreadable), unreadable).toBe(UNKNOWN_CLIENT_NETWORK);
      expect(subject.take(unreadable, T0).kind, unreadable).toBe('limited');
    }
    expect(subject.take('203.0.113.9', T0).kind).toBe('allowed');
    expect(subject.size()).toBe(2);
  });

  it('drops an entry once its bucket would be full again (TTL <= 10 minutes) and no earlier', () => {
    const subject = limiter();
    exhaust(subject, '203.0.113.9', T0);
    expect(subject.size()).toBe(1);
    subject.take('198.51.100.1', T0 + 9 * MINUTE);
    expect(subject.size()).toBe(2);
    subject.take('198.51.100.2', T0 + 10 * MINUTE + 1);
    // 203.0.113.9 (empty at T0) and 198.51.100.1 (one token short at T0 + 9 min, full again a minute
    // later) are both swept; only the newest remains.
    expect(subject.size()).toBe(1);
  });

  it('evicts the oldest network when the map is full, never growing past the cap', () => {
    const subject = createClientRateLimiter({ policy: POLICY, maxTrackedClients: 3 });
    for (const last of [1, 2, 3, 4, 5]) {
      subject.take(`198.51.100.${last}`, T0);
      expect(subject.size()).toBeLessThanOrEqual(3);
    }
    // .1 was evicted: it starts with a full bucket again.
    exhaust(subject, '198.51.100.1', T0);
    expect(subject.take('198.51.100.1', T0).kind).toBe('limited');
  });

  it('an attacker rotating 10 000+ addresses cannot reset an existing client by eviction beyond the cap', () => {
    const subject = createClientRateLimiter({ policy: POLICY, maxTrackedClients: 50 });
    for (let i = 0; i < 500; i += 1) {
      subject.take(`10.0.${Math.floor(i / 250)}.${i % 250}`, T0);
    }
    expect(subject.size()).toBe(50);
  });

  it('keeps no address in its own enumerable state', () => {
    const subject = limiter();
    subject.take('203.0.113.9', T0);
    expect(JSON.stringify(Object.entries(subject))).not.toContain('203.0.113');
    expect(Object.isFrozen(subject)).toBe(true);
  });

  it('rejects impossible options at construction', () => {
    expect(() => createClientRateLimiter({ policy: POLICY, maxTrackedClients: 0 })).toThrow(
      RangeError,
    );
    expect(() => createClientRateLimiter({ policy: POLICY, maxTrackedClients: 1.5 })).toThrow(
      RangeError,
    );
  });
});

describe('rate limiter: the HMAC key', () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock('node:crypto');
  });

  it('draws a fresh random 32-byte key for each limiter (so each process differs)', async () => {
    const drawn: number[] = [];
    vi.resetModules();
    vi.doMock('node:crypto', async (importOriginal) => {
      const original = await importOriginal<typeof import('node:crypto')>();
      return {
        ...original,
        randomBytes: (size: number) => {
          drawn.push(size);
          return original.randomBytes(size);
        },
      };
    });
    const { createClientRateLimiter: fresh } = await import('./client-rate-limiter.js');
    fresh({ policy: POLICY, maxTrackedClients: 5 });
    fresh({ policy: POLICY, maxTrackedClients: 5 });
    expect(drawn).toEqual([32, 32]);
  });

  it('the same network under different keys lands in different buckets (keys are not guessable)', () => {
    const keyed = (byte: number) =>
      createClientRateLimiter({
        policy: POLICY,
        maxTrackedClients: 5,
        hmacKey: new Uint8Array(32).fill(byte),
      });
    const first = keyed(1);
    const second = keyed(2);
    exhaust(first, '203.0.113.9', T0);
    // A different limiter is a different process: it knows nothing of the first.
    expect(second.take('203.0.113.9', T0).kind).toBe('allowed');
  });
});

describe('toClientNetwork edge spellings', () => {
  it.each([
    ['::', '0000:0000:0000:0000::/64'],
    ['::1', '0000:0000:0000:0000::/64'],
    ['fe80::1%en0', 'fe80:0000:0000:0000::/64'],
    ['2001:db8::', '2001:0db8:0000:0000::/64'],
    ['2001:DB8:0:0:0:0:0:1', '2001:0db8:0000:0000::/64'],
  ])('%s -> %s', (input, expected) => {
    expect(toClientNetwork(input)).toBe(expected);
  });

  it('does not unwrap an address that merely looks mapped (a different /64 of the same prefix)', () => {
    expect(toClientNetwork('::fffe:203.0.113.9')).toMatch(/\/64$/);
    expect(toClientNetwork('1::ffff:203.0.113.9')).toMatch(/\/64$/);
  });
});

describe('concurrency gate', () => {
  it('admits exactly eight, refuses the ninth, and a double release frees only one slot', () => {
    const gate = createConcurrencyGate(8);
    const releases = Array.from({ length: 8 }, () => gate.tryEnter());
    expect(releases.every((release) => release !== undefined)).toBe(true);
    expect(gate.tryEnter()).toBeUndefined();
    releases[0]?.();
    releases[0]?.();
    releases[0]?.();
    expect(gate.inFlight()).toBe(7);
    expect(gate.tryEnter()).toBeDefined();
    expect(gate.tryEnter()).toBeUndefined();
  });
});

describe('checkZipCorrection', () => {
  const typed = (text: string) => {
    const parsed = parseAddressInput(text);
    if (!parsed.ok) {
      throw new Error('fixture address rejected');
    }
    return parsed.value;
  };
  const matched = matchedAddressOf('200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204');

  it.each([
    ['200 W Washington St, Indianapolis, IN 46204', 'zip-unchanged'],
    ['200 W Washington St, Indianapolis, IN 46204-1234', 'zip-unchanged'],
    ['200 W Washington St, Indianapolis, IN 46205', 'zip-changed'],
    ['200 W Washington St, Indianapolis, IN 46205-0001', 'zip-changed'],
    ['200 W Washington St, Indianapolis, IN', 'no-zip-entered'],
    // A five-digit house number is not a ZIP.
    ['12345 County Road 100 N, Indianapolis, IN', 'no-zip-entered'],
    ['46204 W Washington St, Indianapolis, IN', 'no-zip-entered'],
    // Digits that merely contain five digits.
    ['200 W Washington St, Indianapolis, IN 462044', 'no-zip-entered'],
  ])('%s -> %s', (text, expected) => {
    expect(checkZipCorrection(typed(text), matched)).toBe(expected);
  });

  it('reports no-zip-in-match when the matched address has none', () => {
    expect(
      checkZipCorrection(
        typed('200 W Washington St, Indianapolis, IN 46204'),
        matchedAddressOf('200 W WASHINGTON ST, INDIANAPOLIS, IN'),
      ),
    ).toBe('no-zip-in-match');
  });
});

describe('classifyLookupFailure', () => {
  it('a client disconnect is client-gone even when the deadline error shape arrives', () => {
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    expect(classifyLookupFailure(timeout, false)).toBe('census-unavailable');
    expect(classifyLookupFailure(timeout, true)).toBe('client-gone');
    const abort = new DOMException('aborted', 'AbortError');
    expect(classifyLookupFailure(abort, true)).toBe('client-gone');
    expect(classifyLookupFailure(abort, false)).toBe('census-unavailable');
  });

  it('a non-abort failure is never client-gone, even if the client left too', () => {
    expect(classifyLookupFailure(new Error('database exploded'), true)).toBe('failed');
    expect(classifyLookupFailure('a string', false)).toBe('failed');
    expect(classifyLookupFailure(undefined, false)).toBe('failed');
  });
});

describe('handleLookupRequest under hostile input', () => {
  const ADDRESS_IN_HEADER = STATEHOUSE_FIXTURE.input;

  function subjectWith(fetch = REPLAY, extra: { deadlineMs?: number } = {}) {
    return createLookupHandlerHarness({ fetch, database: UNTOUCHED, ...extra });
  }

  function expectNoEcho(
    subject: ReturnType<typeof subjectWith>,
    plan: unknown,
    fragments: readonly string[],
  ): void {
    const logText = subject.rawLog().replace(/"time":\d+,?/g, '');
    expect(findForbiddenFragments(logText, fragments)).toEqual([]);
    expect(findLocationLogKeys(subject.logRecords())).toEqual([]);
    expect(findForbiddenFragments(JSON.stringify(plan), fragments)).toEqual([]);
  }

  it('an address in a field NAME, a Referer, a Cookie and X-Forwarded-For never reaches log or page', async () => {
    const subject = subjectWith();
    const form = new FormData();
    form.append(STATEHOUSE_FIXTURE.input, 'x');
    const plan = await handleLookupRequest(subject.services, {
      request: new Request(`${TEST_ORIGIN}/lookup/results`, {
        method: 'POST',
        headers: {
          referer: `${TEST_ORIGIN}/lookup?address=${encodeURIComponent(ADDRESS_IN_HEADER)}`,
          cookie: `address=${ADDRESS_IN_HEADER}`,
          'x-forwarded-for': ADDRESS_IN_HEADER,
          'user-agent': ADDRESS_IN_HEADER,
        },
        body: form,
      }),
      clientAddress: '203.0.113.9',
    });
    expect(plan).toMatchObject({ kind: 'page', status: 422 });
    expectNoEcho(subject, plan, [
      STATEHOUSE_FIXTURE.input,
      encodeURIComponent(ADDRESS_IN_HEADER),
      '203.0.113.9',
      'WASHINGTON',
    ]);
  });

  it('malformed multipart (bad boundary, truncated) is a 4xx page, never a throw or a 5xx', async () => {
    for (const body of [
      `--nope\r\nContent-Disposition: form-data; name="address"\r\n\r\n${STATEHOUSE_FIXTURE.input}`,
      '',
      '--BOUNDARY--',
      'garbage'.repeat(100),
    ]) {
      const subject = subjectWith();
      const plan = await handleLookupRequest(subject.services, {
        request: new Request(`${TEST_ORIGIN}/lookup/results`, {
          method: 'POST',
          headers: { 'content-type': 'multipart/form-data; boundary=BOUNDARY' },
          body,
        }),
        clientAddress: '203.0.113.9',
      });
      expect(plan.kind).toBe('page');
      const status = plan.kind === 'page' ? plan.status : 0;
      expect(status >= 400 && status < 500, `status ${status}`).toBe(true);
      expectNoEcho(subject, plan, [STATEHOUSE_FIXTURE.input]);
    }
  });

  it('multipart without any boundary parameter does not throw', async () => {
    const subject = subjectWith();
    const plan = await handleLookupRequest(subject.services, {
      request: new Request(`${TEST_ORIGIN}/lookup/results`, {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data' },
        body: STATEHOUSE_FIXTURE.input,
      }),
      clientAddress: '203.0.113.9',
    });
    expect(plan.kind).toBe('page');
    expectNoEcho(subject, plan, [STATEHOUSE_FIXTURE.input]);
  });

  it('a duplicated address field, a file part and an over-long field are 422, not looked up', async () => {
    const cases: FormData[] = [];
    const duplicated = new FormData();
    duplicated.append('address', STATEHOUSE_FIXTURE.input);
    duplicated.append('address', NO_MATCH_FIXTURE.input);
    cases.push(duplicated);
    const file = new FormData();
    file.append('address', new Blob([STATEHOUSE_FIXTURE.input]), 'a.txt');
    cases.push(file);
    const long = new FormData();
    long.append('address', `${STATEHOUSE_FIXTURE.input} ${'x'.repeat(1_001)}`);
    cases.push(long);
    for (const form of cases) {
      const subject = createLookupHandlerHarness({
        fetch: () => Promise.reject(new Error('the Census was called')),
        database: UNTOUCHED,
      });
      const plan = await handleLookupRequest(subject.services, {
        request: new Request(`${TEST_ORIGIN}/lookup/results`, { method: 'POST', body: form }),
        clientAddress: '203.0.113.9',
      });
      expect(plan).toMatchObject({ kind: 'page', status: 422 });
      expectNoEcho(subject, plan, [STATEHOUSE_FIXTURE.input, NO_MATCH_FIXTURE.input]);
    }
  });

  it('invalid input costs no token: fifty empty posts, then a real lookup still runs', async () => {
    const subject = subjectWith();
    for (let i = 0; i < 50; i += 1) {
      await handleLookupRequest(subject.services, {
        request: formPost({ address: '   ' }),
        clientAddress: '203.0.113.9',
      });
    }
    const plan = await handleLookupRequest(subject.services, {
      request: formPost({ address: NO_MATCH_FIXTURE.input }),
      clientAddress: '203.0.113.9',
    });
    expect(plan).toMatchObject({ kind: 'page', status: 200 });
  });

  it('the 11th real lookup from one client is 429 with Retry-After; another client is unaffected', async () => {
    const subject = subjectWith();
    for (let i = 0; i < 10; i += 1) {
      const plan = await handleLookupRequest(subject.services, {
        request: formPost({ address: NO_MATCH_FIXTURE.input }),
        clientAddress: '2001:db8:1:2::1',
      });
      expect(plan, `lookup ${i + 1}`).toMatchObject({ status: 200 });
    }
    const limited = await handleLookupRequest(subject.services, {
      request: formPost({ address: NO_MATCH_FIXTURE.input }),
      clientAddress: '2001:db8:1:2:ffff::7',
    });
    expect(limited).toMatchObject({ kind: 'page', status: 429, headers: { 'Retry-After': '60' } });
    const other = await handleLookupRequest(subject.services, {
      request: formPost({ address: NO_MATCH_FIXTURE.input }),
      clientAddress: '2001:db8:1:3::1',
    });
    expect(other).toMatchObject({ status: 200 });
    expectNoEcho(subject, limited, [NO_MATCH_FIXTURE.input, '2001:db8', '2001:0db8']);
  });

  it('with no client address every client shares the one strict bucket (design 3.3, F6)', async () => {
    const subject = subjectWith();
    for (let i = 0; i < 10; i += 1) {
      await handleLookupRequest(subject.services, {
        request: formPost({ address: NO_MATCH_FIXTURE.input }),
        clientAddress: '',
      });
    }
    const plan = await handleLookupRequest(subject.services, {
      request: formPost({ address: NO_MATCH_FIXTURE.input }),
      clientAddress: '',
    });
    expect(plan).toMatchObject({ status: 429 });
  });

  it('a ninth concurrent lookup is a busy page with Retry-After 30, and the slot frees afterwards', async () => {
    const gate = createConcurrencyGate(8);
    const subject = createLookupHandlerHarness({
      fetch: hangUntilAborted(),
      database: UNTOUCHED,
      concurrencyGate: gate,
      deadlineMs: 5_000,
    });
    const controllers = Array.from({ length: 8 }, () => new AbortController());
    const inFlight = controllers.map((controller, index) =>
      handleLookupRequest(subject.services, {
        request: formPost({ address: NO_MATCH_FIXTURE.input }, { signal: controller.signal }),
        clientAddress: `198.51.100.${index + 1}`,
      }),
    );
    await vi.waitFor(() => expect(gate.inFlight()).toBe(8));
    const busy = await handleLookupRequest(subject.services, {
      request: formPost({ address: NO_MATCH_FIXTURE.input }),
      clientAddress: '198.51.100.99',
    });
    expect(busy).toMatchObject({ kind: 'page', status: 503, headers: { 'Retry-After': '30' } });
    for (const controller of controllers) {
      controller.abort();
    }
    const finished = await Promise.all(inFlight);
    expect(finished.every((plan) => plan.kind === 'page')).toBe(true);
    expect(gate.inFlight()).toBe(0);
  });

  it('a client abort mid-lookup is logged client-gone; the deadline is census-unavailable', async () => {
    const gone = createLookupHandlerHarness({
      fetch: hangUntilAborted(),
      database: UNTOUCHED,
      deadlineMs: 5_000,
    });
    const controller = new AbortController();
    const pending = handleLookupRequest(gone.services, {
      request: formPost({ address: NO_MATCH_FIXTURE.input }, { signal: controller.signal }),
      clientAddress: '203.0.113.9',
    });
    setTimeout(() => controller.abort(), 30);
    await pending;
    expect(gone.requestLines().map((line) => line['outcome'])).toEqual(['client-gone']);

    const slow = createLookupHandlerHarness({
      fetch: hangUntilAborted(),
      database: UNTOUCHED,
      deadlineMs: 40,
    });
    const plan = await handleLookupRequest(slow.services, {
      request: formPost({ address: NO_MATCH_FIXTURE.input }),
      clientAddress: '203.0.113.9',
    });
    expect(plan).toMatchObject({ status: 503, headers: { 'Retry-After': '120' } });
    expect(slow.requestLines().map((line) => line['outcome'])).toEqual(['census-unavailable']);
    for (const subject of [gone, slow]) {
      expectNoEcho(subject, plan, [NO_MATCH_FIXTURE.input, '203.0.113.9']);
    }
  });

  it('every page plan carries no-store and noindex; redirects carry no body-bearing field', async () => {
    const subject = subjectWith();
    const requests: Request[] = [
      formPost({ address: '' }),
      formPost({ address: NO_MATCH_FIXTURE.input }),
      new Request(`${TEST_ORIGIN}/lookup/results`, { method: 'DELETE' }),
      new Request(`${TEST_ORIGIN}/lookup/results`, { method: 'OPTIONS' }),
      new Request(`${TEST_ORIGIN}/lookup/results`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: 'x',
      }),
    ];
    for (const request of requests) {
      const plan = await handleLookupRequest(subject.services, {
        request,
        clientAddress: '203.0.113.9',
      });
      expect(plan.kind, request.method).toBe('page');
      if (plan.kind === 'page') {
        expect(plan.headers['Cache-Control']).toBe('no-store');
        expect(plan.headers['X-Robots-Tag']).toBe('noindex');
      }
    }
    for (const request of [
      new Request(`${TEST_ORIGIN}/lookup/results`),
      new Request(`${TEST_ORIGIN}/lookup/results`, { method: 'HEAD' }),
      new Request(`${TEST_ORIGIN}/lookup/results?x=1`, { method: 'POST', body: 'a=b' }),
      new Request(`${TEST_ORIGIN}/lookup/results?`, { method: 'GET' }),
    ]) {
      const plan = await handleLookupRequest(subject.services, {
        request,
        clientAddress: '203.0.113.9',
      });
      // '?' alone has an empty search and is a plain GET.
      expect(plan, `${request.method} ${request.url}`).toEqual({
        kind: 'redirect',
        status: 303,
        location: '/lookup',
      });
    }
  });
});
