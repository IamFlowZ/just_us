/**
 * Test support: HTTP doubles over the recorded fixtures. Nothing here touches the network.
 */
import {
  type Clock,
  createHttpClient,
  type FetchFunction,
  type HttpClient,
  instantClock,
  replayFetch,
} from '@just-us/shared';
import {
  CROSSWALK_FIXTURE_DIRECTORY,
  fixtureDirectoryFor,
  SENATE_FIXTURE_DIRECTORY,
} from './fixture-directories.js';
import { readRecordedExchange } from './fixture-documents.js';

/** One request a test double saw. */
export interface ObservedRequest {
  readonly url: string;
  readonly ifModifiedSince: string | null;
}

/** Replays both fixture directories, chosen by host. */
export function replayFixtures(): FetchFunction {
  const senate = replayFetch({ directory: SENATE_FIXTURE_DIRECTORY });
  const crosswalk = replayFetch({ directory: CROSSWALK_FIXTURE_DIRECTORY });
  return (url, init) =>
    fixtureDirectoryFor(url) === CROSSWALK_FIXTURE_DIRECTORY
      ? crosswalk(url, init)
      : senate(url, init);
}

/**
 * Emulates the server's If-Modified-Since handling over any fetch: when the request carries the
 * header and the response's Last-Modified is not after it, answer 304 with the same validators.
 * (Fixtures are keyed by method + URL only, so a recorded 304 cannot exist.)
 */
export function conditionalFetch(inner: FetchFunction): FetchFunction {
  return async (url, init) => {
    const response = await inner(url, init);
    const ifModifiedSince = new Headers(init.headers).get('if-modified-since');
    const lastModified = response.headers.get('last-modified');
    if (ifModifiedSince === null || lastModified === null || response.status !== 200) {
      return response;
    }
    if (Date.parse(lastModified) > Date.parse(ifModifiedSince)) {
      return response;
    }
    await response.body?.cancel();
    const headers = new Headers();
    headers.set('last-modified', lastModified);
    const date = response.headers.get('date');
    if (date !== null) {
      headers.set('date', date);
    }
    return new Response(null, { status: 304, headers });
  };
}

/** Records every request (URL and If-Modified-Since) before delegating. */
export function observeRequests(inner: FetchFunction): {
  readonly fetch: FetchFunction;
  readonly requests: () => readonly ObservedRequest[];
} {
  const seen: ObservedRequest[] = [];
  return {
    fetch: (url, init) => {
      seen.push({
        url: url.href,
        ifModifiedSince: new Headers(init.headers).get('if-modified-since'),
      });
      return inner(url, init);
    },
    requests: () => [...seen],
  };
}

/** Answers matching URLs from `routes`, everything else from `fallback`. */
export function routeFetch(
  routes: ReadonlyMap<string, (url: URL, init: RequestInit) => Promise<Response>>,
  fallback: FetchFunction,
): FetchFunction {
  return (url, init) => (routes.get(url.href) ?? fallback)(url, init);
}

/** Serves the exchange recorded for `recordedUrl` (e.g. the 301 of vote 00999) under any URL. */
export function serveRecorded(recordedUrl: URL): () => Promise<Response> {
  const exchange = readRecordedExchange(recordedUrl);
  return () =>
    Promise.resolve(
      new Response(exchange.response.bodyEncoding === 'none' ? null : exchange.response.body, {
        status: exchange.response.status,
        headers: exchange.response.headers,
      }),
    );
}

/** Answers every request with `status` and a short text body (a failing server). */
export function serveStatus(status: number): () => Promise<Response> {
  return () =>
    Promise.resolve(
      new Response(`HTTP ${status}`, { status, headers: { 'content-type': 'text/plain' } }),
    );
}

/** An HttpClient over `fetch` whose waits (rate limit, backoff) finish at once. */
export function createTestHttpClient(fetch: FetchFunction): HttpClient {
  return createHttpClient({ fetch, clock: instantClock(), random: () => 0 });
}

/** A clock tests move by hand; `sleep` resolves at once. */
export interface ManualClock extends Clock {
  readonly advanceBy: (ms: number) => void;
  readonly setTo: (instant: Date) => void;
}

/** Starts at `start`. */
export function createManualClock(start: Date): ManualClock {
  let current = start.getTime();
  return {
    now: () => current,
    sleep: () => Promise.resolve(),
    advanceBy: (ms) => {
      current += ms;
    },
    setTo: (instant) => {
      current = instant.getTime();
    },
  };
}
