import { describe, expect, it } from 'vitest';
import {
  collectQuerySecrets,
  createFailureSanitizer,
  MAX_SANITIZED_CAUSE_DEPTH,
  MIN_QUERY_VALUE_SECRET_LENGTH,
  QUERY_WITHHELD_MARKER,
  SanitizedTransportError,
  sanitizeThrownValue,
  stripQuerySecrets,
  UNREADABLE_TRANSPORT_ERROR_MESSAGE,
} from './transport-error-sanitizer.js';

// Invented values only: a made-up street, and a point near (not at) any residence.
const INVENTED_ADDRESS = '200 Example Ave, Indianapolis, IN';
const COORDINATES_URL = new URL(
  'https://geocoding.geo.census.gov/geocoder/geographies/coordinates?x=-86.1581&y=39.7684&benchmark=Public_AR_Current',
);

function addressUrl(): URL {
  const url = new URL('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress');
  url.searchParams.set('address', INVENTED_ADDRESS);
  url.searchParams.set('benchmark', 'Public_AR_Census2020');
  url.searchParams.set('format', 'json');
  return url;
}

function chainOf(value: unknown): readonly unknown[] {
  const links: unknown[] = [];
  let current: unknown = value;
  while (current instanceof Error && links.length < 50) {
    links.push(current);
    current = current.cause;
  }
  return links;
}

describe('collectQuerySecrets', () => {
  it('returns [] for a URL with no query, and for a bare "?"', () => {
    expect(collectQuerySecrets(new URL('https://geocoding.geo.census.gov/geocoder'))).toEqual([]);
    expect(collectQuerySecrets(new URL('https://geocoding.geo.census.gov/geocoder?'))).toEqual([]);
  });

  it('includes the raw search with and without its "?"', () => {
    const secrets = collectQuerySecrets(COORDINATES_URL);
    expect(secrets).toContain('?x=-86.1581&y=39.7684&benchmark=Public_AR_Current');
    expect(secrets).toContain('x=-86.1581&y=39.7684&benchmark=Public_AR_Current');
  });

  it('includes the decoded search, reading "+" as a space', () => {
    const url = addressUrl();
    expect(url.search).toContain('200+Example+Ave%2C');
    const secrets = collectQuerySecrets(url);
    expect(secrets).toContain(
      `?address=${INVENTED_ADDRESS}&benchmark=Public_AR_Census2020&format=json`,
    );
    expect(secrets).toContain(
      `address=${INVENTED_ADDRESS}&benchmark=Public_AR_Census2020&format=json`,
    );
  });

  it('includes each value raw, decoded, and in the %20 spelling', () => {
    const secrets = collectQuerySecrets(addressUrl());
    expect(secrets).toContain('200+Example+Ave%2C+Indianapolis%2C+IN');
    expect(secrets).toContain(INVENTED_ADDRESS);
    expect(secrets).toContain('200%20Example%20Ave%2C%20Indianapolis%2C%20IN');
    expect(secrets).toContain('Public_AR_Census2020');
    expect(secrets).toContain('json');
    expect(collectQuerySecrets(COORDINATES_URL)).toEqual(
      expect.arrayContaining(['-86.1581', '39.7684']),
    );
  });

  it('never treats parameter names, or values shorter than the minimum, as secrets', () => {
    const secrets = collectQuerySecrets(
      new URL('https://example.test/path?layers=54&lang=en&n=1&zip=46204'),
    );
    expect(MIN_QUERY_VALUE_SECRET_LENGTH).toBe(3);
    expect(secrets).not.toContain('54');
    expect(secrets).not.toContain('en');
    expect(secrets).not.toContain('1');
    expect(secrets).not.toContain('layers');
    expect(secrets).not.toContain('zip');
    expect(secrets).toContain('46204');
    expect(secrets.every((secret) => secret.length >= MIN_QUERY_VALUE_SECRET_LENGTH)).toBe(true);
  });

  it('keeps the raw forms of a malformed escape and does not throw', () => {
    const url = new URL('https://example.test/path?q=%E0%A4abc');
    const secrets = collectQuerySecrets(url);
    expect(secrets).toContain('?q=%E0%A4abc');
    expect(secrets).toContain('q=%E0%A4abc');
    expect(secrets).toContain('%E0%A4abc');
    // decodeURIComponent throws on this search, so no strictly decoded search form exists.
    expect(secrets.some((secret) => secret.startsWith('?q=') && !secret.includes('%'))).toBe(false);
  });

  it('is deduplicated, never contains the empty string, and is longest first', () => {
    const secrets = collectQuerySecrets(new URL('https://example.test/p?a=same&b=same&c=&d'));
    expect(new Set(secrets).size).toBe(secrets.length);
    expect(secrets).not.toContain('');
    expect(secrets.filter((secret) => secret === 'same')).toHaveLength(1);
    const lengths = secrets.map((secret) => secret.length);
    expect(lengths).toEqual(lengths.toSorted((left, right) => right - left));
  });

  it('is deterministic for the same URL', () => {
    expect(collectQuerySecrets(addressUrl())).toEqual(collectQuerySecrets(addressUrl()));
  });
});

describe('stripQuerySecrets', () => {
  const secrets = collectQuerySecrets(COORDINATES_URL);

  it('strips a full href, leaving origin and path', () => {
    expect(stripQuerySecrets(`connect failed for ${COORDINATES_URL.href}`, secrets)).toBe(
      `connect failed for https://geocoding.geo.census.gov/geocoder/geographies/coordinates${QUERY_WITHHELD_MARKER}`,
    );
  });

  it('strips the search alone and a "?"-less fragment of it', () => {
    expect(stripQuerySecrets(`bad request ${COORDINATES_URL.search}`, secrets)).toBe(
      `bad request ${QUERY_WITHHELD_MARKER}`,
    );
    const stripped = stripQuerySecrets('upstream said x=-86.1581&y=39.7684 is invalid', secrets);
    expect(stripped).not.toContain('-86.1581');
    expect(stripped).not.toContain('39.7684');
    expect(stripped).toContain(QUERY_WITHHELD_MARKER);
  });

  it('strips a decoded address echo', () => {
    const addressSecrets = collectQuerySecrets(addressUrl());
    const stripped = stripQuerySecrets(`proxy: no route for ${INVENTED_ADDRESS}`, addressSecrets);
    expect(stripped).toBe(`proxy: no route for ${QUERY_WITHHELD_MARKER}`);
  });

  it('matches percent-escapes case-insensitively', () => {
    const addressSecrets = collectQuerySecrets(addressUrl());
    const lowerCased = '200+Example+Ave%2c+Indianapolis%2c+IN';
    expect(stripQuerySecrets(`refused ${lowerCased}`, addressSecrets)).toBe(
      `refused ${QUERY_WITHHELD_MARKER}`,
    );
  });

  it('prefers the longest overlapping secret, in one pass', () => {
    expect(stripQuerySecrets('abc abcdef', ['abc', 'abcdef'])).toBe(
      `${QUERY_WITHHELD_MARKER} ${QUERY_WITHHELD_MARKER}`,
    );
    expect(stripQuerySecrets('abcdef', ['abc', 'abcdef'])).toBe(QUERY_WITHHELD_MARKER);
  });

  it('treats regex metacharacters in secrets literally', () => {
    expect(stripQuerySecrets('a.c abc (x+y) xy', ['a.c', '(x+y)'])).toBe(
      `${QUERY_WITHHELD_MARKER} abc ${QUERY_WITHHELD_MARKER} xy`,
    );
  });

  it('returns the same string when there are no secrets', () => {
    const text = 'connect ECONNREFUSED 127.0.0.1:443';
    expect(stripQuerySecrets(text, [])).toBe(text);
    expect(stripQuerySecrets(text, [''])).toBe(text);
  });

  it('leaves no request text after a "?" once stripped', () => {
    const stripped = stripQuerySecrets(`GET ${COORDINATES_URL.href} failed`, secrets);
    expect(stripped).not.toMatch(/\?[^\s[]/);
    expect(QUERY_WITHHELD_MARKER).not.toMatch(/[?=]/);
  });
});

describe('sanitizeThrownValue', () => {
  const secrets = collectQuerySecrets(COORDINATES_URL);

  function undiciShaped(): TypeError {
    const cause = Object.assign(
      new Error(`connect ECONNREFUSED via proxy ${COORDINATES_URL.href}`),
      { code: 'ECONNREFUSED' },
    );
    return new TypeError('fetch failed', { cause });
  }

  it('copies name, string code, message and stack, stripping every one, down the cause chain', () => {
    const original = undiciShaped();
    const copy = sanitizeThrownValue(original, secrets);
    expect(copy).toBeInstanceOf(SanitizedTransportError);
    expect(copy).not.toBe(original);
    const [outer, inner] = chainOf(copy) as readonly SanitizedTransportError[];
    expect(outer?.name).toBe('TypeError');
    expect(outer?.message).toBe('fetch failed');
    expect(outer?.code).toBeUndefined();
    expect(inner?.name).toBe('Error');
    expect(inner?.code).toBe('ECONNREFUSED');
    expect(inner?.message).toBe(
      `connect ECONNREFUSED via proxy https://geocoding.geo.census.gov/geocoder/geographies/coordinates${QUERY_WITHHELD_MARKER}`,
    );
    expect(inner?.stack).toContain(`Error: ${inner?.message}`);
    expect(inner?.stack).toContain('    at ');
    for (const secret of secrets) {
      expect(JSON.stringify(chainOf(copy), ['name', 'message', 'stack', 'code'])).not.toContain(
        secret,
      );
    }
  });

  it('drops a numeric code and builds a frameless stack when the original has no string stack', () => {
    const original = Object.assign(new Error(`bad ${COORDINATES_URL.search}`), { code: 42 });
    Object.defineProperty(original, 'stack', { value: undefined });
    const copy = sanitizeThrownValue(original, secrets) as SanitizedTransportError;
    expect(copy.code).toBeUndefined();
    expect(copy.stack).toBe(`Error: bad ${QUERY_WITHHELD_MARKER}`);
  });

  it('ends a cyclic cause chain at the revisited link', () => {
    const first = new Error(`first ${COORDINATES_URL.search}`);
    const second = new Error('second', { cause: first });
    Object.defineProperty(first, 'cause', { value: second });
    const links = chainOf(sanitizeThrownValue(first, secrets));
    expect(links).toHaveLength(2);
    const selfCaused = new Error('self');
    Object.defineProperty(selfCaused, 'cause', { value: selfCaused });
    expect(chainOf(sanitizeThrownValue(selfCaused, secrets))).toHaveLength(1);
  });

  it('cuts the chain where serializeError stops: the link at depth MAX gets no cause', () => {
    let deep: Error = new Error(`root ${COORDINATES_URL.search}`);
    for (let index = 0; index < 20; index += 1) {
      deep = new Error(`link ${index}`, { cause: deep });
    }
    const links = chainOf(sanitizeThrownValue(deep, secrets));
    expect(MAX_SANITIZED_CAUSE_DEPTH).toBe(8);
    expect(links).toHaveLength(MAX_SANITIZED_CAUSE_DEPTH + 1);
  });

  it('strips strings, wraps other objects as NonError, and returns primitives as they are', () => {
    expect(sanitizeThrownValue(`aborted ${COORDINATES_URL.href}`, secrets)).toBe(
      `aborted https://geocoding.geo.census.gov/geocoder/geographies/coordinates${QUERY_WITHHELD_MARKER}`,
    );
    const objectCopy = sanitizeThrownValue(
      { toString: (): string => `object ${COORDINATES_URL.search}` },
      secrets,
    ) as SanitizedTransportError;
    expect(objectCopy).toBeInstanceOf(SanitizedTransportError);
    expect(objectCopy.name).toBe('NonError');
    expect(objectCopy.message).toBe(`object ${QUERY_WITHHELD_MARKER}`);
    const tagOnly = sanitizeThrownValue(Object.create(null), secrets) as SanitizedTransportError;
    expect(tagOnly.message).toBe('[object Object]');
    const symbol = Symbol('reason');
    for (const primitive of [undefined, null, 7, true, 9n, symbol]) {
      expect(sanitizeThrownValue(primitive, secrets)).toBe(primitive);
    }
  });

  it('never mutates the original, even a frozen chain', () => {
    const inner = Object.freeze(
      Object.assign(new Error(`inner ${COORDINATES_URL.href}`), { code: 'ECONNRESET' }),
    );
    const outer = Object.freeze(new TypeError('fetch failed', { cause: inner }));
    const before = JSON.stringify(chainOf(outer), ['name', 'message', 'stack', 'code']);
    expect(() => sanitizeThrownValue(outer, secrets)).not.toThrow();
    expect(JSON.stringify(chainOf(outer), ['name', 'message', 'stack', 'code'])).toBe(before);
    expect(outer.cause).toBe(inner);
    expect(inner.message).toContain(COORDINATES_URL.search);
  });

  it('never throws on an error whose properties throw when read', () => {
    const hostile = new Error('hostile');
    Object.defineProperty(hostile, 'message', {
      get: (): never => {
        throw new Error('no');
      },
    });
    const copy = sanitizeThrownValue(hostile, secrets) as SanitizedTransportError;
    expect(copy.message).toBe(UNREADABLE_TRANSPORT_ERROR_MESSAGE);
    expect(copy.stack).toBe(`Error: ${UNREADABLE_TRANSPORT_ERROR_MESSAGE}`);
  });

  it('never throws on a Proxy whose every trap throws, and never reads its text', () => {
    const proxy = new Proxy(new TypeError('fetch failed'), {
      get(): never {
        throw new Error(`trap ${COORDINATES_URL.href}`);
      },
      getPrototypeOf(): never {
        throw new Error(`trap ${COORDINATES_URL.href}`);
      },
    });
    const copy = sanitizeThrownValue(proxy, secrets) as SanitizedTransportError;
    expect(copy).toBeInstanceOf(SanitizedTransportError);
    expect(copy.message).toBe('[object Unknown]');
  });

  it('strips name and string code like the message', () => {
    const original = Object.assign(new Error('refused'), { code: `E_${COORDINATES_URL.search}` });
    original.name = `ProxyError(${COORDINATES_URL.href})`;
    const copy = sanitizeThrownValue(original, secrets) as SanitizedTransportError;
    expect(copy.name).toBe(
      `ProxyError(https://geocoding.geo.census.gov/geocoder/geographies/coordinates${QUERY_WITHHELD_MARKER})`,
    );
    expect(copy.code).toBe(`E_${QUERY_WITHHELD_MARKER}`);
  });

  it('returns every value by reference when there are no secrets', () => {
    const original = undiciShaped();
    expect(sanitizeThrownValue(original, [])).toBe(original);
    const object = { reason: 'x' };
    expect(sanitizeThrownValue(object, [])).toBe(object);
  });

  it('copies an AggregateError without its errors array', () => {
    const aggregate = new AggregateError(
      [new Error(`v4 ${COORDINATES_URL.href}`), new Error(`v6 ${COORDINATES_URL.href}`)],
      `all attempts failed for ${COORDINATES_URL.search}`,
    );
    const copy = sanitizeThrownValue(aggregate, secrets);
    expect(copy).toBeInstanceOf(SanitizedTransportError);
    expect(copy).not.toHaveProperty('errors');
    expect((copy as SanitizedTransportError).name).toBe('AggregateError');
    expect((copy as SanitizedTransportError).message).toBe(
      `all attempts failed for ${QUERY_WITHHELD_MARKER}`,
    );
  });
});

describe('sanitizeThrownValue on partly decoded echoes (fix-pass amendment 1)', () => {
  const secrets = collectQuerySecrets(addressUrl());

  it.each([
    ['%20 and + mixed, one comma escaped', '200%20Example+Ave, Indianapolis%2C IN'],
    ['spaces literal, commas escaped', '200 Example Ave%2C Indianapolis%2C IN'],
    ['escaped twice', '200%2520Example%2520Ave%252C%2520Indianapolis%252C%2520IN'],
    ['lower-case hex', '200%20example%20ave%2c%20indianapolis%2c%20in'],
  ])('withholds an echo with %s', (_label, echo) => {
    const copy = sanitizeThrownValue(new Error(`no route for ${echo}`), secrets) as Error;
    expect(copy.message).toBe(`no route for ${QUERY_WITHHELD_MARKER}`);
    expect(copy.stack).toContain(`no route for ${QUERY_WITHHELD_MARKER}`);
    expect(copy.stack?.toLowerCase()).not.toContain('example');
  });

  it('keeps a message with escapes but no echo byte for byte', () => {
    const text = 'proxy said 50%25 of a+b failed';
    expect((sanitizeThrownValue(new Error(text), secrets) as Error).message).toBe(text);
  });

  it('decodes malformed escapes tolerantly, without throwing', () => {
    const copy = sanitizeThrownValue(
      new Error(`bad %E0%A4 then 200%20Example+Ave%2C+Indianapolis, IN`),
      secrets,
    ) as Error;
    expect(copy.message).not.toContain('Example');
    expect(copy.message).toContain(QUERY_WITHHELD_MARKER);
  });
});

describe('sanitizeThrownValue, final-pass amendments', () => {
  it('normalises the original text, so a short secret cannot split a decoded echo', () => {
    const url = new URL(
      'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=Indianapolis%2C+IN+46204&zip=46204',
    );
    const copy = sanitizeThrownValue(
      new Error('no route for Indianapolis%2C IN 46204'),
      collectQuerySecrets(url),
      url.pathname,
    ) as Error;
    expect(copy.message).toBe(`no route for ${QUERY_WITHHELD_MARKER}`);
    expect(copy.message).not.toContain('Indianapolis');
  });

  it.each([
    [
      'a truncated raw echo',
      (href: string): string => `GET ${href.slice(0, href.indexOf('+Ave'))}… failed`,
    ],
    [
      'a truncated href inside JSON',
      (href: string): string => JSON.stringify({ url: href.slice(0, -12) }),
    ],
    ['a truncated href in angle brackets', (href: string): string => `<${href.slice(0, -5)}>`],
    ['a truncated href in parentheses', (href: string): string => `(${href.slice(0, -5)})`],
  ])('withholds everything after the request path and "?" in %s', (_label, build) => {
    const url = addressUrl();
    const text = build(url.href);
    const copy = sanitizeThrownValue(
      new Error(text),
      collectQuerySecrets(url),
      url.pathname,
    ) as Error;
    expect(copy.message).toContain(`${url.pathname}${QUERY_WITHHELD_MARKER}`);
    expect(copy.message).not.toContain('Exam');
    expect(copy.message).not.toMatch(/\?[^\s[]/);
    expect(copy.message).not.toContain(`${url.pathname}?`);
    expect(copy.stack).not.toContain('Exam');
  });

  it('keeps text after the terminator, and leaves an already withheld query alone', () => {
    const url = addressUrl();
    const copy = sanitizeThrownValue(
      new Error(`"${url.pathname}?address=200+Exam" was refused`),
      collectQuerySecrets(url),
      url.pathname,
    ) as Error;
    expect(copy.message).toBe(`"${url.pathname}${QUERY_WITHHELD_MARKER}" was refused`);
  });

  it('applies no prefix rule without a request path', () => {
    const url = addressUrl();
    const copy = sanitizeThrownValue(
      new Error(`${url.pathname}?address=200+Exam`),
      collectQuerySecrets(url),
    ) as Error;
    expect(copy.message).toBe(`${url.pathname}?address=200+Exam`);
  });
});

describe('createFailureSanitizer', () => {
  it('is the identity for a host that may log its query', () => {
    const original = new Error(`refused ${COORDINATES_URL.href}`);
    const sanitize = createFailureSanitizer(COORDINATES_URL, { logQueryString: true });
    expect(sanitize(original)).toBe(original);
  });

  it('is the identity for a URL with no query', () => {
    const original = new Error('refused');
    const sanitize = createFailureSanitizer(new URL('https://geocoding.geo.census.gov/geocoder'), {
      logQueryString: false,
    });
    expect(sanitize(original)).toBe(original);
  });

  it('withholds what the request sent even when the caller mutates its URL afterwards', () => {
    const url = new URL(COORDINATES_URL.href);
    const sanitize = createFailureSanitizer(url, { logQueryString: false });
    url.search = '?q=other';
    const copy = sanitize(new Error(`refused ${COORDINATES_URL.search}`)) as Error;
    expect(copy.message).toBe(`refused ${QUERY_WITHHELD_MARKER}`);
    const again = sanitize(new Error(`again ${COORDINATES_URL.search}`)) as Error;
    expect(again.message).toBe(`again ${QUERY_WITHHELD_MARKER}`);
  });

  it('strips the request query for a private host', () => {
    const sanitize = createFailureSanitizer(COORDINATES_URL, { logQueryString: false });
    const copy = sanitize(new Error(`refused ${COORDINATES_URL.href}`)) as Error;
    expect(copy.message).toBe(
      `refused https://geocoding.geo.census.gov/geocoder/geographies/coordinates${QUERY_WITHHELD_MARKER}`,
    );
  });
});
