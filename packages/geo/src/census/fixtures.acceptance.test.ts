/**
 * Fixture integrity for `census/fixtures/`, derived from the card's privacy rule ("No address,
 * coordinates, or ZIP from the diagnosis may appear in code, fixtures, or docs") and design §8.2:
 * the directory holds recorded exchanges of public buildings and the invented no-match address
 * only; every request carries only the documented parameters; and every point in a coordinates
 * recording is the point a public building's address match recorded. The allowlist below is written
 * out here on purpose, independent of the code's own fixture list: adding a building to the
 * fixtures means adding it here, which is a privacy review.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAPTURED_RESPONSE_HEADERS,
  fixtureFileName,
  type RecordedExchange,
  recordedExchangeSchema,
  scrubStreetAddresses,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';

const FIXTURE_DIRECTORY = fileURLToPath(new URL('./fixtures/', import.meta.url));

/** Public buildings, and the invented address that does not exist, as typed. */
const PUBLIC_BUILDING_INPUTS: ReadonlySet<string> = new Set([
  '200 W Washington St, Indianapolis, IN 46204', // Indiana Statehouse
  '101 W Ohio St, Indianapolis, IN 46204', // downtown Indianapolis, public/commercial
  '715 S Calhoun St, Fort Wayne, IN 46802', // Allen County Courthouse
  '20 E Main St, Nashville, IN 47448', // Brown County Courthouse
  '1 Nonexistent Fixture Way, Indianapolis, IN 46204', // invented
]);

/** The Census's normalized echoes of those buildings. */
const PUBLIC_BUILDING_MATCHED_ADDRESSES: ReadonlySet<string> = new Set([
  '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204',
  '101 W OHIO ST, INDIANAPOLIS, IN, 46204',
  '715 S CALHOUN ST, FORT WAYNE, IN, 46802',
  '20 E MAIN ST, NASHVILLE, IN, 47448',
]);

/** The five recordings M1-07 made, which M1-14 must leave exactly where they were. */
const M1_07_RECORDED_REQUESTS: ReadonlyArray<string> = [
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json',
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=101+W+Ohio+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json',
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=715+S+Calhoun+St%2C+Fort+Wayne%2C+IN+46802&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json',
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=20+E+Main+St%2C+Nashville%2C+IN+47448&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json',
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=1+Nonexistent+Fixture+Way%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json',
];

/** The query parameters each request kind may carry, in the order the design fixes them. */
const DOCUMENTED_PARAMETERS: Readonly<Record<string, ReadonlyArray<string>>> = {
  '/geocoder/geographies/onelineaddress': ['address', 'benchmark', 'vintage', 'layers', 'format'],
  '/geocoder/locations/onelineaddress': ['address', 'benchmark', 'format'],
  '/geocoder/geographies/coordinates': ['x', 'y', 'benchmark', 'vintage', 'layers', 'format'],
};

const SECRET_WORDS = /api[_-]?key|token|secret|password|authorization|set-cookie|bearer|session/i;

interface Fixture {
  readonly file: string;
  readonly text: string;
  readonly exchange: RecordedExchange;
  readonly url: URL;
  readonly body: unknown;
}

function loadFixtures(): ReadonlyArray<Fixture> {
  return readdirSync(FIXTURE_DIRECTORY)
    .filter((name) => name.endsWith('.json'))
    .toSorted()
    .map((name): Fixture => {
      const file = join(FIXTURE_DIRECTORY, name);
      const text = readFileSync(file, 'utf8');
      const exchange = recordedExchangeSchema.parse(JSON.parse(text));
      const body: unknown =
        exchange.response.bodyEncoding === 'utf8' ? JSON.parse(exchange.response.body) : null;
      return { file, text, exchange, url: new URL(exchange.request.url), body };
    });
}

const FIXTURES = loadFixtures();

/** Every string anywhere in a JSON value. */
function allStrings(value: unknown): ReadonlyArray<string> {
  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(allStrings);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap(allStrings);
  }
  return [];
}

/** The `coordinates` x/y of every address match in a locations body. */
function matchedPoints(body: unknown): ReadonlyArray<{ readonly x: number; readonly y: number }> {
  const matches = (body as { result?: { addressMatches?: unknown } } | null)?.result
    ?.addressMatches;
  if (!Array.isArray(matches)) {
    return [];
  }
  return matches.flatMap((match: { coordinates?: { x?: unknown; y?: unknown } }) =>
    typeof match.coordinates?.x === 'number' && typeof match.coordinates.y === 'number'
      ? [{ x: match.coordinates.x, y: match.coordinates.y }]
      : [],
  );
}

describe('every fixture is a real recorded exchange that replay can find', () => {
  it('has at least one fixture of each of the three request kinds', () => {
    const paths = new Set(FIXTURES.map(({ url }) => url.pathname));
    expect([...paths].toSorted()).toEqual(Object.keys(DOCUMENTED_PARAMETERS).toSorted());
  });

  it.each(FIXTURES.map((fixture) => [basename(fixture.file), fixture] as const))(
    '%s is named for the hash of its own request and holds a 200 UTF-8 JSON answer',
    (name, { exchange, url, body }) => {
      expect(fixtureFileName(exchange.request.method, url)).toBe(name);
      expect(exchange.request.method).toBe('GET');
      expect(exchange.response.status).toBe(200);
      expect(exchange.response.bodyEncoding).toBe('utf8');
      expect(body).not.toBeNull();
    },
  );

  it('keeps the five M1-07 recordings under the same requests, so their names and replays do not move', () => {
    const recordedUrls = new Set(FIXTURES.map(({ exchange }) => exchange.request.url));
    for (const url of M1_07_RECORDED_REQUESTS) {
      expect(recordedUrls.has(url)).toBe(true);
    }
  });
});

describe('no fixture carries a parameter, key or query beyond the documented ones', () => {
  it.each(FIXTURES.map((fixture) => [basename(fixture.file), fixture] as const))(
    '%s: Census host, a documented path, and exactly its documented parameters in order',
    (_name, { url }) => {
      expect(url.origin).toBe('https://geocoding.geo.census.gov');
      expect(url.hash).toBe('');
      expect(url.username).toBe('');
      expect(url.password).toBe('');
      const documented = DOCUMENTED_PARAMETERS[url.pathname];
      expect(documented).toBeDefined();
      expect([...url.searchParams.keys()]).toEqual(documented);
      expect(url.searchParams.get('format')).toBe('json');
      if (url.pathname.includes('/geographies/')) {
        expect(url.searchParams.get('benchmark')).toBe('Public_AR_Current');
        expect(url.searchParams.get('vintage')).toBe('Current_Current');
        expect(url.searchParams.get('layers')).toBe('54,56,58');
      } else {
        expect(url.searchParams.get('benchmark')).toBe('Public_AR_Census2020');
      }
    },
  );

  it.each(FIXTURES.map((fixture) => [basename(fixture.file), fixture] as const))(
    '%s: no key, token or cookie in the file, and only allow-listed response headers',
    (_name, { text, exchange }) => {
      expect(text).not.toMatch(SECRET_WORDS);
      const allowed: ReadonlyArray<string> = CAPTURED_RESPONSE_HEADERS;
      for (const header of Object.keys(exchange.response.headers)) {
        expect(allowed).toContain(header);
      }
      expect(exchange.request).toEqual({ method: 'GET', url: exchange.request.url });
    },
  );
});

describe('the privacy rule: only public buildings and the invented address are ever recorded', () => {
  it.each(FIXTURES.map((fixture) => [basename(fixture.file), fixture] as const))(
    '%s: its address, when it has one, is on the public-building list',
    (_name, { url }) => {
      const address = url.searchParams.get('address');
      if (address !== null) {
        expect(PUBLIC_BUILDING_INPUTS.has(address)).toBe(true);
      }
    },
  );

  it.each(FIXTURES.map((fixture) => [basename(fixture.file), fixture] as const))(
    '%s: every address-shaped string in its answer is a public building’s',
    (_name, { body }) => {
      const allowed = new Set(
        [...PUBLIC_BUILDING_INPUTS, ...PUBLIC_BUILDING_MATCHED_ADDRESSES].map((address) =>
          address.toLowerCase(),
        ),
      );
      for (const value of allStrings(body)) {
        if (scrubStreetAddresses(value) !== value) {
          expect(allowed.has(value.toLowerCase())).toBe(true);
        }
      }
      const echoed = (body as { result?: { input?: { address?: { address?: unknown } } } } | null)
        ?.result?.input?.address?.address;
      if (typeof echoed === 'string') {
        expect(PUBLIC_BUILDING_INPUTS.has(echoed)).toBe(true);
      }
      const matches = (body as { result?: { addressMatches?: unknown } } | null)?.result
        ?.addressMatches;
      if (Array.isArray(matches)) {
        for (const match of matches as ReadonlyArray<{ matchedAddress?: unknown }>) {
          expect(typeof match.matchedAddress).toBe('string');
          expect(PUBLIC_BUILDING_MATCHED_ADDRESSES.has(String(match.matchedAddress))).toBe(true);
        }
      }
    },
  );

  it('every recorded point request is at a point a public building’s 2020 match recorded, and nowhere else', () => {
    const publicPoints = FIXTURES.filter(
      ({ url }) =>
        url.pathname === '/geocoder/locations/onelineaddress' &&
        PUBLIC_BUILDING_INPUTS.has(url.searchParams.get('address') ?? ''),
    ).flatMap(({ body }) => matchedPoints(body));
    expect(publicPoints.length).toBeGreaterThan(0);
    const pointRequests = FIXTURES.filter(
      ({ url }) => url.pathname === '/geocoder/geographies/coordinates',
    );
    expect(pointRequests.length).toBeGreaterThan(0);
    for (const { url, body } of pointRequests) {
      const x = Number(url.searchParams.get('x'));
      const y = Number(url.searchParams.get('y'));
      expect(publicPoints.some((point) => point.x === x && point.y === y)).toBe(true);
      // The echoed location in the answer is that same point, and no other.
      const echoed = (body as { result?: { input?: { location?: { x?: unknown; y?: unknown } } } })
        .result?.input?.location;
      expect(echoed).toEqual({ x, y });
    }
  });

  it('no recorded location answer holds a match for an address that is not on the public list', () => {
    const locationFixtures = FIXTURES.filter(
      ({ url }) => url.pathname === '/geocoder/locations/onelineaddress',
    );
    expect(locationFixtures.length).toBeGreaterThan(0);
    for (const { url, body } of locationFixtures) {
      const address = url.searchParams.get('address') ?? '';
      const matches = matchedPoints(body);
      if (address.startsWith('1 Nonexistent Fixture Way')) {
        expect(matches).toEqual([]);
      } else {
        expect(matches).toHaveLength(1);
      }
    }
  });

  it('the Census’s 2020 benchmark is asked about locations only: no 2020 geographies are recorded', () => {
    for (const { url } of FIXTURES) {
      if (url.searchParams.get('benchmark') === 'Public_AR_Census2020') {
        expect(url.pathname).toBe('/geocoder/locations/onelineaddress');
        expect(url.searchParams.has('vintage')).toBe(false);
        expect(url.searchParams.has('layers')).toBe(false);
      }
    }
  });
});
