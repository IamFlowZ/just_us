/**
 * Open States' per-minute limit vs its daily quota (M1-13 U1, design §1.4). Open States counts per
 * key in fixed minutes of its own clock and sends no Retry-After, so a 429 alone cannot say which
 * limit refused us. Timing can: a request sent 61 s after a refused one lands in a later server
 * minute, so if it is refused again the minute is not the cause, and the day is spent (or another
 * process is using the key). The rule never reads a 429 body.
 */
import {
  type Clock,
  HttpAbortedError,
  HttpRetryExhaustedError,
  type Logger,
} from '@just-us/shared';
import { OPENSTATES_MINUTE_WINDOW_WAIT_MS } from '../constants.js';
import { OpenStatesRateLimitPersistedError } from '../errors.js';

/** The warn line of a minute-window wait. Fields: endpoint, waitMs, attempts. */
export const MINUTE_WINDOW_WAIT_LOG_MESSAGE =
  'Open States per-minute limit reached; waiting for a new minute window';

const HTTP_STATUS_TOO_MANY_REQUESTS = 429;

/** What the wait needs; injected so tests drive it with fake timers or an instant clock. */
export interface MinuteWindowWaitDependencies {
  readonly clock: Pick<Clock, 'sleep'>;
  readonly logger: Logger;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Pure. The endpoint of an HttpRetryExhaustedError that ran out of attempts on 429 (reason
 * 'max-attempts', last attempt outcome { kind: 'status', status: 429 }), else null. A 429 whose
 * Retry-After exceeded the shared cap ('retry-after-exceeds-cap') is not a minute window: null.
 */
export function rateLimitedEndpoint(error: unknown): string | null {
  if (!(error instanceof HttpRetryExhaustedError) || error.reason !== 'max-attempts') {
    return null;
  }
  const last = error.attempts.at(-1)?.outcome;
  return last?.kind === 'status' && last.status === HTTP_STATUS_TOO_MANY_REQUESTS
    ? error.endpoint
    : null;
}

/**
 * Calls `send`. When it throws a 429 exhaustion (rateLimitedEndpoint ≠ null): logs
 * MINUTE_WINDOW_WAIT_LOG_MESSAGE, sleeps OPENSTATES_MINUTE_WINDOW_WAIT_MS on `clock`, calls `send`
 * once more. A second 429 exhaustion throws OpenStatesRateLimitPersistedError (cause: that
 * exhaustion). Any other error, before or after the wait, propagates unchanged. An abort while
 * waiting throws HttpAbortedError (the endpoint; the abort reason as cause).
 */
export async function sendWithMinuteWindowWait<T>(
  send: () => Promise<T>,
  dependencies: MinuteWindowWaitDependencies,
): Promise<T> {
  try {
    return await send();
  } catch (firstError) {
    const endpoint = rateLimitedEndpoint(firstError);
    if (endpoint === null || !(firstError instanceof HttpRetryExhaustedError)) {
      throw firstError;
    }
    dependencies.logger.warn(
      {
        endpoint,
        waitMs: OPENSTATES_MINUTE_WINDOW_WAIT_MS,
        attempts: firstError.attempts.length,
      },
      MINUTE_WINDOW_WAIT_LOG_MESSAGE,
    );
    try {
      await dependencies.clock.sleep(OPENSTATES_MINUTE_WINDOW_WAIT_MS, dependencies.signal);
    } catch (abortReason) {
      throw new HttpAbortedError({ endpoint, cause: abortReason });
    }
  }
  try {
    return await send();
  } catch (secondError) {
    if (
      rateLimitedEndpoint(secondError) !== null &&
      secondError instanceof HttpRetryExhaustedError
    ) {
      throw new OpenStatesRateLimitPersistedError({
        endpoint: secondError.endpoint,
        waitedMs: OPENSTATES_MINUTE_WINDOW_WAIT_MS,
        cause: secondError,
      });
    }
    throw secondError;
  }
}
