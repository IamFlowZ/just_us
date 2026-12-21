import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLogger, serializeError } from '../logging/create-logger.js';
import { createHttpClient } from './http-client.js';
import { HttpAbortedError, HttpRetryExhaustedError } from './http-errors.js';
import {
  type FetchStep,
  HANG_UNTIL_ABORTED,
  logCapture,
  rejectionOf,
  rejectWith,
  settle,
  sleepRecordingClock,
} from './testing/fake-http.js';
import { QUERY_WITHHELD_MARKER } from './transport-error-sanitizer.js';

/**
 * M1-15 tester attack suite. Independent of the implementer's tests: hostile error shapes, spelling
 * variants of the echoed query, caller abort reasons, and the ingest run-error serialisation. All
 * addresses are invented. No network.
 */

const START = Date.parse('2026-12-21T12:00:00.000Z');
const anySchema = z.unknown();
const INVENTED_ADDRESS = '200 Example Ave, Indianapolis, IN 46204';
const COORD_X = '-86.1581';
const COORD_Y = '39.7684';

function addressUrl(): URL {
  const url = new URL('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress');
  url.searchParams.set('address', INVENTED_ADDRESS);
  url.searchParams.set('benchmark', 'Public_AR_Current');
  url.searchParams.set('format', 'json');
  return url;
}

function coordinatesUrl(): URL {
  const url = new URL('https://geocoding.geo.census.gov/geocoder/geographies/coordinates');
  url.searchParams.set('x', COORD_X);
  url.searchParams.set('y', COORD_Y);
  url.searchParams.set('benchmark', 'Public_AR_Current');
  return url;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

function build(steps: readonly FetchStep[] | ((url: URL) => Promise<Response>)) {
  const capture = logCapture();
  const logger = createLogger({ level: 'debug', destination: capture.destination });
  const recording = sleepRecordingClock();
  let calls = 0;
  const client = createHttpClient({
    fetch: (url, init) => {
      calls += 1;
      if (typeof steps === 'function') {
        return steps(url);
      }
      const step = steps[calls - 1];
      if (step === undefined) {
        return Promise.reject(new Error('no step scripted'));
      }
      if (step.kind === 'reject') {
        return Promise.reject(step.error);
      }
      if (step.kind === 'hang') {
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        });
      }
      return Promise.resolve(new Response(step.body, { status: step.status }));
    },
    clock: recording.clock,
    random: () => 0,
    logger,
  });
  return { client, capture, logger };
}

async function run<T>(promise: Promise<T>): Promise<unknown> {
  const settled = settle(promise);
  await vi.runAllTimersAsync();
  return rejectionOf(await settled);
}

/** Every text surface of a thrown value plus the captured log, after a caller-style `err:` log. */
function visible(thrown: unknown, built: ReturnType<typeof build>): string {
  built.logger.error({ err: thrown }, 'lookup failed');
  const own =
    thrown instanceof Error ? JSON.stringify(thrown, Object.getOwnPropertyNames(thrown)) : '';
  return [String(thrown), JSON.stringify(serializeError(thrown)), own, built.capture.raw()].join(
    '\n',
  );
}

const SECRET_FRAGMENTS = [COORD_X, COORD_Y, 'Example', '200+Example', '46204'] as const;

function expectNoFragments(text: string, fragments: readonly string[]): void {
  for (const fragment of fragments) {
    expect(text.toLowerCase(), `leaked ${fragment}`).not.toContain(fragment.toLowerCase());
  }
  expect(text).not.toMatch(/\?[A-Za-z0-9%+_=&.-]/);
}

function networkErrorSaying(text: string): TypeError {
  return new TypeError('fetch failed', {
    cause: Object.assign(new Error(text), { code: 'ECONNREFUSED' }),
  });
}

async function exhaust(url: URL, error: unknown) {
  const built = build(Array.from({ length: 10 }, () => rejectWith(error)));
  const thrown = await run(built.client.getJson(url, anySchema));
  return { built, thrown };
}

describe('echo spellings of the address query', () => {
  const url = addressUrl();
  const decodedAddress = INVENTED_ADDRESS;
  const spellings: ReadonlyArray<readonly [string, string]> = [
    ['upper case', `bad request ${INVENTED_ADDRESS.toUpperCase()}`],
    ['lower case', `bad request ${INVENTED_ADDRESS.toLowerCase()}`],
    ['+ spelling raw', `GET ${url.search}`],
    ['%20 spelling', `address=${encodeURIComponent(decodedAddress)}`],
    ['%20 spelling, lower-case hex', encodeURIComponent(decodedAddress).toLowerCase()],
    ['decoded value only', `for "${decodedAddress}" failed`],
    ['href with fragment', `${url.href}#top`],
    ['href followed by punctuation', `(${url.href}).`],
    ['inside JSON', JSON.stringify({ url: url.href, address: decodedAddress })],
    ['coordinates as separate values', `point ${COORD_X},${COORD_Y}`],
  ];

  it.each(spellings)(
    'removes the %s echo from the error, attempts and logs',
    async (label, text) => {
      const target = label === 'coordinates as separate values' ? coordinatesUrl() : url;
      const { built, thrown } = await exhaust(target, networkErrorSaying(text));
      expect(thrown).toBeInstanceOf(HttpRetryExhaustedError);
      const all = visible(thrown, built);
      expectNoFragments(
        all,
        label === 'coordinates as separate values' ? [COORD_X, COORD_Y] : SECRET_FRAGMENTS,
      );
    },
  );

  it('removes an echo that mixes %20 and + and decoded commas (partially decoded)', async () => {
    // A proxy that normalises only some escapes; the whole address still must not survive.
    const partial = '200%20Example+Ave, Indianapolis%2C IN 46204';
    const { built, thrown } = await exhaust(url, networkErrorSaying(partial));
    expectNoFragments(visible(thrown, built), SECRET_FRAGMENTS);
  });

  it('removes a decoded echo with the comma percent-encoded but spaces literal', async () => {
    const partial = '200 Example Ave%2C Indianapolis%2C IN 46204';
    const { built, thrown } = await exhaust(url, networkErrorSaying(partial));
    expectNoFragments(visible(thrown, built), SECRET_FRAGMENTS);
  });
});

describe('hostile error shapes', () => {
  const url = coordinatesUrl();

  function throwingGetter(property: string, base: Error): Error {
    Object.defineProperty(base, property, {
      get(): never {
        throw new Error(`getter ${property} exploded for ${url.href}`);
      },
    });
    return base;
  }

  it.each(['name', 'message', 'cause', 'stack', 'code'])(
    'survives a throwing %s getter without leaking or throwing',
    async (property) => {
      const base = new TypeError(`fetch failed ${url.href}`);
      const hostile = throwingGetter(property, base);
      const built = build([rejectWith(hostile)]);
      const thrown = await run(built.client.getJson(url, anySchema));
      expect(thrown).toBeInstanceOf(Error);
      expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
    },
  );

  it('survives a Proxy error whose every trap throws', async () => {
    const proxy = new Proxy(new TypeError('fetch failed'), {
      get(): never {
        throw new Error(`trap ${url.href}`);
      },
    });
    const built = build([rejectWith(proxy)]);
    const thrown = await run(built.client.getJson(url, anySchema));
    expect(thrown).toBeDefined();
    expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
  });

  it('does not carry enumerable own properties that echo the URL (err.url, err.input)', async () => {
    const error = Object.assign(new Error('proxy refused'), { url: url.href, input: url.search });
    const built = build([rejectWith(error)]);
    const thrown = await run(built.client.getJson(url, anySchema));
    expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
  });

  it('strips a URL echoed in the error name', async () => {
    const error = new Error('refused');
    error.name = `ProxyError(${url.href})`;
    const built = build([rejectWith(error)]);
    const thrown = await run(built.client.getJson(url, anySchema));
    expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
  });

  it('strips a URL echoed in a string code', async () => {
    const error = Object.assign(new Error('refused'), { code: `E_${url.search}` });
    const built = build([rejectWith(error)]);
    const thrown = await run(built.client.getJson(url, anySchema));
    expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
  });

  it('strips a cause that is a plain string, an object, or a number', async () => {
    for (const cause of [`via ${url.href}`, { href: url.href }, 42]) {
      const built = build([rejectWith(new Error('outer', { cause }))]);
      const thrown = await run(built.client.getJson(url, anySchema));
      expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
    }
  });

  it('strips an object with a throwing toString and a thrown string', async () => {
    const exploding = {
      toString(): never {
        throw new Error(url.href);
      },
    };
    for (const value of [exploding, `plain string ${url.href}`]) {
      const built = build([rejectWith(value)]);
      const thrown = await run(built.client.getJson(url, anySchema));
      expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
    }
  });

  it('strips an AggregateError whose members echo the URL', async () => {
    const aggregate = new AggregateError(
      [new Error(`connect ${url.href}`), new Error(url.search)],
      `all failed ${url.href}`,
    );
    const built = build([rejectWith(aggregate)]);
    const thrown = await run(built.client.getJson(url, anySchema));
    expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
  });

  it('strips a very long, cyclic cause chain without hanging', async () => {
    const first = new Error(`link0 ${url.href}`);
    let current = first;
    for (let index = 1; index < 40; index += 1) {
      const next = new Error(`link${index} ${url.href}`);
      current.cause = next;
      current = next;
    }
    current.cause = first;
    const built = build([rejectWith(first)]);
    const thrown = await run(built.client.getJson(url, anySchema));
    expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
  });

  it('strips a stream error raised while the body is being read', async () => {
    const built = build(() =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller): void {
              controller.error(new TypeError(`terminated ${url.href}`));
            },
          }),
          { status: 200 },
        ),
      ),
    );
    const thrown = await run(built.client.getJson(url, anySchema));
    expect(thrown).toBeInstanceOf(Error);
    expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
  });

  it('keeps the identity of a JustUsError thrown by the transport but not a URL in its cause', async () => {
    const { HttpFixtureMissingError } = await import('./http-errors.js');
    const own = new HttpFixtureMissingError({ method: 'GET', url: 'fixture-only', file: 'f.json' });
    Object.defineProperty(own, 'cause', { value: new Error(`under ${url.href}`) });
    const built = build([rejectWith(own)]);
    const thrown = await run(built.client.getJson(url, anySchema));
    expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
  });
});

describe('caller abort reasons on a private host', () => {
  const url = coordinatesUrl();

  async function abortWith(reason: unknown, inFlight: boolean) {
    const built = build([HANG_UNTIL_ABORTED]);
    const controller = new AbortController();
    if (!inFlight) {
      controller.abort(reason);
    }
    const pending = settle(built.client.getJson(url, anySchema, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(0);
    if (inFlight) {
      controller.abort(reason);
    }
    await vi.runAllTimersAsync();
    return { built, thrown: rejectionOf(await pending) };
  }

  it.each([
    ['a string', `stop ${url.href}`],
    ['an object', { href: url.href, search: url.search }],
    [
      'an object with a throwing toString',
      {
        toString(): never {
          throw new Error(url.href);
        },
      },
    ],
    ['an Error with a URL in its cause', new Error('x', { cause: `y ${url.search}` })],
    ['a number', 7],
    ['null', null],
  ])('aborting with %s leaks nothing (in flight and pre-aborted)', async (_label, reason) => {
    for (const inFlight of [true, false]) {
      const { built, thrown } = await abortWith(reason, inFlight);
      expect(thrown).toBeInstanceOf(HttpAbortedError);
      expectNoFragments(visible(thrown, built), [COORD_X, COORD_Y]);
    }
  });
});

describe('scope', () => {
  it('strips on an unregistered host (default policy withholds the query)', async () => {
    const url = new URL('https://unregistered.invalid/lookup');
    url.searchParams.set('address', INVENTED_ADDRESS);
    const { built, thrown } = await exhaust(url, networkErrorSaying(url.href));
    expectNoFragments(visible(thrown, built), SECRET_FRAGMENTS);
  });

  it('leaves a message that does not contain the query byte-for-byte unchanged apart from the copy', async () => {
    const url = coordinatesUrl();
    const built = build([rejectWith(new Error('getaddrinfo ENOTFOUND geocoding.geo.census.gov'))]);
    const thrown = (await run(built.client.getJson(url, anySchema))) as Error;
    expect(thrown.message).toBe('getaddrinfo ENOTFOUND geocoding.geo.census.gov');
    expect(thrown.message).not.toContain(QUERY_WITHHELD_MARKER);
  });
});
