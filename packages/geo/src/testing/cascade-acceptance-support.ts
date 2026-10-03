/**
 * Test support for the M1-14 acceptance tests (tester stage). Deliberately independent of the
 * implementer's own helpers where independence matters: requests are classified by URL path alone,
 * the expected URLs and texts are written out by the tests as literals, and the leak scans use
 * their own fragment lists. Everything here is test-only; nothing in `src/` outside `testing/` and
 * the `*.test.ts` files imports it.
 *
 * Privacy: every input is a public building or the invented no-match address, and the only point
 * ever used is the Indiana Statehouse's, read from the recorded 2020 location fixture.
 */
import { type FetchFunction, serializeError } from '@just-us/shared';
import { type FetchStep, respondJson } from './fake-fetch.js';
import {
  NO_MATCH_FIXTURE,
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
} from './geocoder-fixture-addresses.js';
import {
  fixtureAddressInput,
  loadRecordedGeocoderBody,
  loadRecordedLocationsBody,
  loadRecordedPointGeographiesBody,
  type RawGeocoderBody,
  type RawLocationsBody,
  type RawPointGeographiesBody,
} from './geocoder-fixtures.js';
import type { CapturedCommandOutput } from './lookup-command-harness.js';

/** Where every Census Geocoder request goes. */
export const CENSUS_ORIGIN = 'https://geocoding.geo.census.gov' as const;

/** The three requests a lookup can make, told apart by URL path alone. */
export const CASCADE_REQUEST_KINDS = [
  'current-geographies',
  'fallback-locations',
  'point-geographies',
] as const;

/** One of {@link CASCADE_REQUEST_KINDS}. */
export type CascadeRequestKind = (typeof CASCADE_REQUEST_KINDS)[number];

const REQUEST_KIND_BY_PATH: ReadonlyMap<string, CascadeRequestKind> = new Map([
  ['/geocoder/geographies/onelineaddress', 'current-geographies'],
  ['/geocoder/locations/onelineaddress', 'fallback-locations'],
  ['/geocoder/geographies/coordinates', 'point-geographies'],
]);

/** Which cascade request `url` is; undefined for anything else (another host, another path). */
export function classifyCascadeRequest(url: URL): CascadeRequestKind | undefined {
  return url.origin === CENSUS_ORIGIN ? REQUEST_KIND_BY_PATH.get(url.pathname) : undefined;
}

/** How each request kind is answered. A kind without a route fails the test loudly if it is requested. */
export interface CascadeRoutes {
  readonly currentGeographies: FetchStep;
  readonly fallbackLocations?: FetchStep | undefined;
  readonly pointGeographies?: FetchStep | undefined;
}

/** One request a routed fetch has served. */
export interface RoutedRequest {
  readonly kind: CascadeRequestKind;
  readonly href: string;
  /** What the HTTP client asked fetch for: method, headers, redirect mode. */
  readonly init: RequestInit;
}

/** A fetch that answers by request kind and remembers what it was asked. */
export interface RoutedFetch {
  readonly fetch: FetchFunction;
  /** Every request, in order. One entry per fetch call, so a retried request appears twice. */
  readonly requests: () => ReadonlyArray<RoutedRequest>;
  readonly kinds: () => ReadonlyArray<CascadeRequestKind>;
  readonly hrefs: () => ReadonlyArray<string>;
  readonly callCount: () => number;
}

/** What a routed fetch rejects with when the code under test asks for something no route answers. */
export const UNEXPECTED_REQUEST_MESSAGE = 'routedFetch: unexpected request';

/**
 * Routes by URL path. A request for another host or path, or for a kind with no route, rejects with
 * a plain Error (the HTTP client rethrows unknown failures unretried), so a stray request fails
 * the test instead of being silently answered.
 */
export function routedFetch(routes: CascadeRoutes): RoutedFetch {
  const requests: RoutedRequest[] = [];
  const stepByKind: Readonly<Record<CascadeRequestKind, FetchStep | undefined>> = {
    'current-geographies': routes.currentGeographies,
    'fallback-locations': routes.fallbackLocations,
    'point-geographies': routes.pointGeographies,
  };
  const fetch: FetchFunction = (url, init) => {
    const kind = classifyCascadeRequest(url);
    if (kind === undefined) {
      return Promise.reject(
        new Error(`${UNEXPECTED_REQUEST_MESSAGE}: ${url.origin}${url.pathname}`),
      );
    }
    requests.push({ kind, href: url.href, init });
    const step = stepByKind[kind];
    if (step === undefined) {
      return Promise.reject(new Error(`${UNEXPECTED_REQUEST_MESSAGE}: a ${kind} request`));
    }
    return step(url, init);
  };
  return {
    fetch,
    requests: () => [...requests],
    kinds: () => requests.map(({ kind }) => kind),
    hrefs: () => requests.map(({ href }) => href),
    callCount: () => requests.length,
  };
}

/** Call n gets steps[n]; a call beyond the list rejects loudly. For "fails, then succeeds" scripts. */
export function inOrder(...steps: readonly [FetchStep, ...FetchStep[]]): FetchStep {
  let calls = 0;
  return (url, init) => {
    const step = steps[calls];
    calls += 1;
    return step === undefined
      ? Promise.reject(new Error(`inOrder: no step for call ${calls}`))
      : step(url, init);
  };
}

/** Answer with a redirect that carries `location`. */
export function respondRedirect(location: string, status = 302): FetchStep {
  return () => Promise.resolve(new Response(null, { status, headers: { location } }));
}

/** Answer with an arbitrary status, body and headers. */
export function respondRaw(input: {
  readonly status: number;
  readonly body: string | null;
  readonly headers?: Readonly<Record<string, string>>;
}): FetchStep {
  return () =>
    Promise.resolve(
      new Response(input.body, { status: input.status, headers: { ...input.headers } }),
    );
}

/** Answer a request with a body computed from the URL it asked for, e.g. one that echoes its query. */
export function respondFromUrl(
  build: (url: URL) => {
    readonly status: number;
    readonly body: string;
    readonly contentType: string;
  },
): FetchStep {
  return (url) => {
    const { status, body, contentType } = build(url);
    return Promise.resolve(
      new Response(body, { status, headers: { 'content-type': contentType } }),
    );
  };
}

/** The Statehouse's point as the 2020 benchmark recorded it: a public building's coordinates. */
export interface RecordedPoint {
  readonly x: number;
  readonly y: number;
}

/** The recorded exchanges the cascade tests start from; every body is a real recording. */
export interface CascadeRecordings {
  /** Current's no-match body (recorded for the invented address): R1's answer in a simulated gap. */
  readonly currentNoMatch: RawGeocoderBody;
  /** The 2020 list's no-match body (recorded for the invented address): R2's answer for a miss everywhere. */
  readonly fallbackNoMatch: RawLocationsBody;
  readonly statehouseCurrent: RawGeocoderBody;
  readonly westOhioCurrent: RawGeocoderBody;
  /** R2 for the Statehouse: one match with its point. */
  readonly statehouseLocations: RawLocationsBody;
  /** R3 at the Statehouse's 2020 point. */
  readonly statehousePointGeographies: RawPointGeographiesBody;
  readonly statehousePoint: RecordedPoint;
}

/** Reads the recorded bodies once; throws when a fixture is missing. */
export async function loadCascadeRecordings(): Promise<CascadeRecordings> {
  const [
    currentNoMatch,
    fallbackNoMatch,
    statehouseCurrent,
    westOhioCurrent,
    statehouseLocations,
    statehousePointGeographies,
  ] = await Promise.all([
    loadRecordedGeocoderBody(NO_MATCH_FIXTURE.input),
    loadRecordedLocationsBody(NO_MATCH_FIXTURE.input, 'census2020'),
    loadRecordedGeocoderBody(STATEHOUSE_FIXTURE.input),
    loadRecordedGeocoderBody(WEST_OHIO_STREET_FIXTURE.input),
    loadRecordedLocationsBody(STATEHOUSE_FIXTURE.input, 'census2020'),
    loadRecordedPointGeographiesBody(STATEHOUSE_FIXTURE.input, 'census2020'),
  ]);
  const [match] = statehouseLocations.result.addressMatches;
  if (match === undefined) {
    throw new Error('The recorded Statehouse 2020 location has no match');
  }
  return {
    currentNoMatch,
    fallbackNoMatch,
    statehouseCurrent,
    westOhioCurrent,
    statehouseLocations,
    statehousePointGeographies,
    statehousePoint: { x: match.coordinates.x, y: match.coordinates.y },
  };
}

/** The Statehouse as if TIGER Current had no range for it: R1 misses; R2 and R3 are the recordings. */
export function statehouseGapRoutes(
  recordings: CascadeRecordings,
  overrides: Partial<CascadeRoutes> = {},
): CascadeRoutes {
  return {
    currentGeographies: respondJson(recordings.currentNoMatch),
    fallbackLocations: respondJson(recordings.statehouseLocations),
    pointGeographies: respondJson(recordings.statehousePointGeographies),
    ...overrides,
  };
}

/** The same address text the CLI would pass, as an AddressInput. */
export const addressInputOf = fixtureAddressInput;

/**
 * Fragments that identify the Statehouse's matched point in any plausible rendering: the number as
 * the URL carries it, its digit runs, and rounded prefixes.
 */
export function pointLeakFragments(point: RecordedPoint): ReadonlyArray<string> {
  const x = String(point.x);
  const y = String(point.y);
  const fractionDigits = (value: string): string => value.split('.')[1] ?? value;
  return [x, y, fractionDigits(x), fractionDigits(y), x.slice(0, 8), y.slice(0, 7)];
}

/**
 * Fragments of the request shapes that carry a location, and of a Secret printed by mistake. None of
 * them belongs in a log line, a stderr line or any error's message or context.
 */
export const LOCATION_REQUEST_FRAGMENTS: ReadonlyArray<string> = [
  '?x=',
  '&y=',
  'x=-86',
  'y=39',
  'coordinates?',
  'onelineaddress?',
  'address=',
  'redacted matched-point',
];

/** Fragments that identify the Statehouse's address (the resident's input, in any case). */
export const STATEHOUSE_ADDRESS_FRAGMENTS: ReadonlyArray<string> = [
  STATEHOUSE_FIXTURE.input,
  STATEHOUSE_FIXTURE.expected.matchedAddress,
  'washington',
  '46204',
];

/** One place something was found that must not be there. */
export interface FoundLeak {
  readonly channel: string;
  readonly fragment: string;
}

/**
 * Every (channel, fragment) pair where the lower-cased channel text contains the lower-cased
 * fragment. An empty list is the passing result, and a failure names exactly what leaked and where.
 */
export function findLeaks(
  channels: Readonly<Record<string, string>>,
  fragments: ReadonlyArray<string>,
): ReadonlyArray<FoundLeak> {
  return Object.entries(channels).flatMap(([channel, text]) =>
    fragments
      .filter((fragment) => text.toLowerCase().includes(fragment.toLowerCase()))
      .map((fragment) => ({ channel, fragment })),
  );
}

/**
 * Every log line of a run, re-serialized without its wall-clock `time`: an ISO timestamp such as
 * "…:39.763Z" would otherwise match a coordinate fragment now and then.
 */
export function logTextWithoutTimestamps(output: CapturedCommandOutput): string {
  return output
    .logRecords()
    .map(({ time: _time, ...rest }) => JSON.stringify(rest))
    .join('\n');
}

/**
 * Everything a log line, a stack trace or a stored run error would carry about a thrown value: the
 * logger's own serialization (message, code, context, stack and the whole `cause` chain).
 */
export function describeThrown(error: unknown): string {
  return JSON.stringify(serializeError(error));
}

/** Awaits a promise that must reject, and returns what it rejected with. */
export async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

/** A field of a parsed JSON record, by a key given at run time (so no dotted access on an index signature). */
export function fieldOf(record: Readonly<Record<string, unknown>>, key: string): unknown {
  return record[key];
}
