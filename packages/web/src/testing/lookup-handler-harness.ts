/**
 * Services for handleLookupRequest tests: a fake clock, an HTTP client over a given fetch (never the
 * real Census), the real limiter and gate, and a logger whose every line is captured for the privacy
 * scans. Requests are built the way a browser without JavaScript sends the form.
 */
import type { DatabaseExecutor } from '@just-us/db';
import { untouchableDatabase } from '@just-us/geo/testing';
import {
  createHttpClient,
  createLogger,
  type FetchFunction,
  instantClock,
  type Logger,
} from '@just-us/shared';
import { createClientRateLimiter } from '../server/lookup/client-rate-limiter.js';
import { type ConcurrencyGate, createConcurrencyGate } from '../server/lookup/concurrency-gate.js';
import { LOOKUP_REQUEST_FINISHED_MESSAGE } from '../server/lookup/lookup-log.js';
import { LOOKUP_RESULTS_PATH } from '../server/lookup/lookup-paths.js';
import { LOOKUP_LOG_COMPONENT, type LookupServices } from '../server/lookup/lookup-services.js';
import { LOOKUP_SETTINGS } from '../server/lookup/lookup-settings.js';

/**
 * A database handle a miss must never use: any property access throws, except the `then` probe a
 * promise makes when it resolves to an object (the handler awaits `services.database()`).
 */
export function untouchableAwaitableDatabase(): DatabaseExecutor {
  const untouchable = untouchableDatabase();
  return new Proxy(
    {},
    {
      get(_target, property): unknown {
        return property === 'then' ? undefined : Reflect.get(untouchable, property);
      },
    },
  ) as DatabaseExecutor;
}

export const TEST_ORIGIN = 'http://127.0.0.1:4321';
export const TEST_CLIENT_ADDRESS = '203.0.113.9';
export const HARNESS_NOW = Date.parse('2026-12-19T15:00:00.000Z');

export interface LookupHandlerHarness {
  readonly services: LookupServices;
  /** Every log line, parsed. */
  readonly logRecords: () => ReadonlyArray<Readonly<Record<string, unknown>>>;
  /** Every log line as written. */
  readonly rawLog: () => string;
  /** The request lines only (the HTTP client logs too). */
  readonly requestLines: () => ReadonlyArray<Readonly<Record<string, unknown>>>;
}

export function createLookupHandlerHarness(input: {
  readonly fetch: FetchFunction;
  readonly database: () => Promise<DatabaseExecutor>;
  readonly deadlineMs?: number;
  readonly concurrencyGate?: ConcurrencyGate;
  readonly now?: number;
}): LookupHandlerHarness {
  const lines: string[] = [];
  const logger: Logger = createLogger({
    level: 'trace',
    destination: { write: (line: string): void => void lines.push(line) },
    bindings: { component: LOOKUP_LOG_COMPONENT },
  });
  const now = input.now ?? HARNESS_NOW;
  // Frozen for the route (rate limit, durations); the HTTP client has its own instant clock, whose
  // host waits move only its own time.
  const clock = { now: (): number => now };
  const logRecords = (): ReadonlyArray<Readonly<Record<string, unknown>>> =>
    lines.map((line) => {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('A log line is not a JSON object');
      }
      return Object.fromEntries(Object.entries(parsed));
    });
  return {
    services: {
      http: createHttpClient({ fetch: input.fetch, clock: instantClock(now), logger }),
      database: input.database,
      clock,
      logger,
      rateLimiter: createClientRateLimiter({
        policy: LOOKUP_SETTINGS.perClientRateLimit,
        maxTrackedClients: LOOKUP_SETTINGS.maxTrackedClients,
      }),
      concurrencyGate:
        input.concurrencyGate ?? createConcurrencyGate(LOOKUP_SETTINGS.maxConcurrentLookups),
      deadlineMs: input.deadlineMs ?? LOOKUP_SETTINGS.deadlineMs,
    },
    logRecords,
    rawLog: () => lines.join(''),
    requestLines: () =>
      logRecords().filter((record) => record['msg'] === LOOKUP_REQUEST_FINISHED_MESSAGE),
  };
}

/** A POST of the form, url-encoded, as a browser without JavaScript sends it. */
export function formPost(
  fields: Readonly<Record<string, string>>,
  options: { readonly path?: string; readonly signal?: AbortSignal } = {},
): Request {
  return new Request(`${TEST_ORIGIN}${options.path ?? LOOKUP_RESULTS_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
}
