/**
 * A scripted `fetch` for geocoder tests: answers each call from the next step and counts calls, so
 * tests can prove how many requests (and so how many copies of an address) left the process. A spy
 * does the same over any other fetch.
 */
import type { FetchFunction } from '@just-us/shared';

/** One scripted answer. A factory, because a Response body can be read only once. */
export type FetchStep = (url: URL, init: RequestInit) => Promise<Response>;

/** Answer with `body` as JSON. */
export function respondJson(body: unknown, status = 200): FetchStep {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json;charset=UTF-8' },
      }),
    );
}

/** Answer with raw text and a content type. */
export function respondText(text: string, status: number, contentType: string): FetchStep {
  return () =>
    Promise.resolve(new Response(text, { status, headers: { 'content-type': contentType } }));
}

/** Reject the way undici reports a refused connection. */
export function failWithNetworkError(): FetchStep {
  return () =>
    Promise.reject(
      new TypeError('fetch failed', {
        cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), {
          code: 'ECONNREFUSED',
        }),
      }),
    );
}

/** Never settle until the request's signal aborts (a hung server), then reject with its reason. */
export function hangUntilAborted(): FetchStep {
  return (_url, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init.signal;
      if (signal === null || signal === undefined) {
        return;
      }
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
}

/** A fetch plus a view of what it was asked for. */
export interface ScriptedFetch {
  readonly fetch: FetchFunction;
  /** How many requests were made. */
  readonly callCount: () => number;
  /** The URLs requested, in order. */
  readonly requestedUrls: () => ReadonlyArray<string>;
}

/** Serves `steps` in order; a call beyond the script fails the test loudly. */
export function scriptedFetch(steps: ReadonlyArray<FetchStep>): ScriptedFetch {
  const requestedUrls: string[] = [];
  const fetch: FetchFunction = (url, init) => {
    const step = steps[requestedUrls.length];
    requestedUrls.push(url.href);
    if (step === undefined) {
      return Promise.reject(new Error(`scriptedFetch: no step for call ${requestedUrls.length}`));
    }
    return step(url, init);
  };
  return {
    fetch,
    callCount: () => requestedUrls.length,
    requestedUrls: () => [...requestedUrls],
  };
}

/**
 * Delegates every call to `fetch` (replayFetch, currentGapFetch, or the real fetch in the live
 * canary) and records it, so tests can count and read the requests that left the process.
 */
export function spyOnFetch(fetch: FetchFunction): ScriptedFetch {
  const requestedUrls: string[] = [];
  return {
    fetch: (url, init) => {
      requestedUrls.push(url.href);
      return fetch(url, init);
    },
    callCount: () => requestedUrls.length,
    requestedUrls: () => [...requestedUrls],
  };
}
