import { type Clock, systemClock } from '../clock.js';
import type { FetchFunction, HttpMiss, HttpResult, HttpSuccess } from '../http-types.js';

/**
 * Scripted fetch and clock helpers for HttpClient unit tests. No network: every call is answered
 * from the script, in order. Not exported from the package index.
 */
export type FetchStep =
  | {
      readonly kind: 'respond';
      readonly status: number;
      readonly body: string | Uint8Array | ReadableStream<Uint8Array> | null;
      readonly headers: Readonly<Record<string, string>>;
    }
  | { readonly kind: 'reject'; readonly error: unknown }
  | { readonly kind: 'hang' };

/** Answer with a constructed Response. */
export function respond(
  status: number,
  body: string | Uint8Array | ReadableStream<Uint8Array> | null = null,
  headers: Readonly<Record<string, string>> = {},
): FetchStep {
  return { kind: 'respond', status, body, headers };
}

/** Answer 200 with a JSON content type. */
export function respondJson(
  body: string,
  headers: Readonly<Record<string, string>> = {},
): FetchStep {
  return respond(200, body, { 'content-type': 'application/json', ...headers });
}

/** Reject the fetch promise with `error`. */
export function rejectWith(error: unknown): FetchStep {
  return { kind: 'reject', error };
}

/** Never settle until the request's signal aborts, then reject with its reason (like undici). */
export const HANG_UNTIL_ABORTED: FetchStep = { kind: 'hang' };

/** A body stream that never produces data or closes (a stalled download). */
export function stalledBody(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({});
}

/** A body stream that fails mid-download the way undici reports a reset socket. */
export function terminatedBody(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller): void {
      controller.enqueue(new TextEncoder().encode('{"partial":'));
      controller.error(new TypeError('terminated'));
    },
  });
}

/** One request the fake received. */
export interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly redirect: RequestInit['redirect'];
  /** The request body as passed to fetch; null when none was sent. */
  readonly body: RequestInit['body'];
  /** Date.now() when the call was made (fake timers make this deterministic). */
  readonly at: number;
}

/** A fake fetch plus the calls it received, in order. */
export interface ScriptedFetch {
  readonly fetch: FetchFunction;
  readonly calls: readonly RecordedCall[];
}

/** Serves `steps` in order and records every call; a call beyond the script rejects loudly. */
export function scriptedFetch(steps: readonly FetchStep[]): ScriptedFetch {
  const calls: RecordedCall[] = [];
  const fetch: FetchFunction = (url, init) => {
    const step = steps[calls.length];
    calls.push({
      url: url.href,
      method: init.method ?? 'GET',
      headers: new Headers(init.headers),
      redirect: init.redirect,
      body: init.body ?? null,
      at: Date.now(),
    });
    if (step === undefined) {
      return Promise.reject(new Error(`scriptedFetch: no step scripted for call ${calls.length}`));
    }
    switch (step.kind) {
      case 'respond':
        return Promise.resolve(
          new Response(step.body, { status: step.status, headers: step.headers }),
        );
      case 'reject':
        return Promise.reject(step.error);
      case 'hang':
        return new Promise<Response>((_resolve, reject) => {
          const signal = init.signal;
          if (signal === null || signal === undefined) {
            return;
          }
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      default:
        return Promise.reject(new Error('scriptedFetch: unknown step'));
    }
  };
  return { fetch, calls };
}

/** systemClock (fake-timer controlled) that also records every sleep it is asked for. */
export function sleepRecordingClock(): {
  readonly clock: Clock;
  readonly sleeps: readonly number[];
} {
  const sleeps: number[] = [];
  const clock: Clock = {
    now: systemClock.now,
    sleep: (ms, signal) => {
      sleeps.push(ms);
      return systemClock.sleep(ms, signal);
    },
  };
  return { clock, sleeps };
}

/**
 * Far more sleeps than any test needs. A wait loop spinning on a frozen clock never yields to the
 * event loop, so vitest's timeout cannot interrupt it; past this many sleeps the clock rejects.
 */
export const SLEEP_LOOP_GUARD = 1_000;

/**
 * The fixture-replay clock the M1-04/05/07 designs prescribe, `{ now: () => fixedNow, sleep: ()
 * => Promise.resolve() }`, recording every sleep. It only adds {@link SLEEP_LOOP_GUARD}, so a
 * wait that never ends fails the test instead of hanging the suite.
 */
export function fixedNowReplayClock(fixedNow: number): {
  readonly clock: Clock;
  readonly sleeps: readonly number[];
} {
  const sleeps: number[] = [];
  const clock: Clock = {
    now: () => fixedNow,
    sleep: (ms) => {
      sleeps.push(ms);
      return sleeps.length > SLEEP_LOOP_GUARD
        ? Promise.reject(new Error(`clock.sleep called ${sleeps.length} times: a wait never ends`))
        : Promise.resolve();
    },
  };
  return { clock, sleeps };
}

/** The outcome of a promise, captured without an unhandled rejection. */
export type Settled<T> =
  | { readonly status: 'fulfilled'; readonly value: T }
  | { readonly status: 'rejected'; readonly reason: unknown };

/** Attaches handlers immediately so a rejection is never unhandled while timers are advanced. */
export function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  return promise.then(
    (value): Settled<T> => ({ status: 'fulfilled', value }),
    (reason: unknown): Settled<T> => ({ status: 'rejected', reason }),
  );
}

/** The rejection reason of a settled promise, failing the test if it fulfilled. */
export function rejectionOf<T>(settled: Settled<T>): unknown {
  if (settled.status === 'fulfilled') {
    throw new Error('expected the promise to reject, but it fulfilled');
  }
  return settled.reason;
}

/** The value of a settled promise, rethrowing the rejection so the test shows it. */
export function fulfilledValue<T>(settled: Settled<T>): T {
  if (settled.status === 'rejected') {
    throw settled.reason;
  }
  return settled.value;
}

/** The success of an HttpResult, failing the test on a miss. */
export function successOf<T>(result: HttpResult<T>): HttpSuccess<T> {
  if (!result.ok) {
    throw new Error(`expected a success, got a ${result.error.kind} miss`);
  }
  return result.value;
}

/** The miss of an HttpResult, failing the test on a success. */
export function missOf<T>(result: HttpResult<T>): HttpMiss {
  if (result.ok) {
    throw new Error('expected a miss, got a success');
  }
  return result.error;
}

/** A parsed log line; the declared keys are the ones the HTTP client writes and tests read. */
export interface CapturedLogRecord {
  readonly level?: unknown;
  readonly msg?: unknown;
  readonly endpoint?: unknown;
  readonly host?: unknown;
  readonly tokensPerSecond?: unknown;
  readonly attempt?: unknown;
  readonly outcome?: unknown;
  readonly delayMs?: unknown;
  readonly [field: string]: unknown;
}

/** An in-memory pino destination whose lines can be read back as parsed records. */
export function logCapture(): {
  readonly destination: { readonly write: (line: string) => void };
  readonly records: () => readonly CapturedLogRecord[];
  readonly raw: () => string;
} {
  const lines: string[] = [];
  return {
    destination: { write: (line: string): void => void lines.push(line) },
    records: () => lines.map((line) => JSON.parse(line) as CapturedLogRecord),
    raw: () => lines.join(''),
  };
}
