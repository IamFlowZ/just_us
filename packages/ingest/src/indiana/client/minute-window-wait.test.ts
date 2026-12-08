import {
  createLogger,
  HttpAbortedError,
  type HttpAttempt,
  HttpDailyBudgetExhaustedError,
  HttpRetryExhaustedError,
  type Logger,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { OPENSTATES_MINUTE_WINDOW_WAIT_MS } from '../constants.js';
import { OpenStatesRateLimitPersistedError } from '../errors.js';
import {
  MINUTE_WINDOW_WAIT_LOG_MESSAGE,
  rateLimitedEndpoint,
  sendWithMinuteWindowWait,
} from './minute-window-wait.js';

const ENDPOINT = 'GET https://v3.openstates.org/people?jurisdiction=in&page=1';

function attempt(number: number, status: number, last: boolean): HttpAttempt {
  return {
    attempt: number,
    startedAt: '2026-10-02T12:00:00.000Z',
    durationMs: 40,
    outcome: { kind: 'status', status, retryAfterMs: null },
    delayBeforeNextMs: last ? null : 1_000,
  };
}

function exhaustion(
  status: number,
  reason: 'max-attempts' | 'retry-after-exceeds-cap' = 'max-attempts',
): HttpRetryExhaustedError {
  return new HttpRetryExhaustedError({
    endpoint: ENDPOINT,
    reason,
    attempts: [1, 2, 3, 4].map((number) => attempt(number, status, number === 4)),
  });
}

function budgetSpent(): HttpDailyBudgetExhaustedError {
  return new HttpDailyBudgetExhaustedError({
    host: 'v3.openstates.org',
    limit: 250,
    used: 250,
    resetsAt: '2026-10-03T00:00:00.000Z',
  });
}

/** A clock that records its sleeps and returns at once (or rejects, to model an abort). */
function recordingClock(onSleep?: (ms: number, signal?: AbortSignal) => Promise<void>) {
  const sleeps: number[] = [];
  return {
    sleeps,
    clock: {
      sleep: (ms: number, signal?: AbortSignal): Promise<void> => {
        sleeps.push(ms);
        return onSleep === undefined ? Promise.resolve() : onSleep(ms, signal);
      },
    },
  };
}

function capturedLogger(): { readonly logger: Logger; readonly lines: () => unknown[] } {
  const raw: string[] = [];
  const logger = createLogger({
    level: 'debug',
    destination: { write: (line: string) => raw.push(line) },
  });
  return {
    logger,
    lines: () =>
      raw
        .flatMap((line) => line.split('\n'))
        .filter((line) => line.trim() !== '')
        .map((line): unknown => JSON.parse(line)),
  };
}

/** A `send` that answers each call from the script: a value to return or an error to throw. */
function scripted<T>(script: readonly ({ readonly value: T } | { readonly error: unknown })[]) {
  let calls = 0;
  return {
    calls: () => calls,
    send: (): Promise<T> => {
      const step = script[calls];
      calls += 1;
      if (step === undefined) {
        return Promise.reject(new Error('send called more often than scripted'));
      }
      return 'value' in step ? Promise.resolve(step.value) : Promise.reject(step.error);
    },
  };
}

describe('rateLimitedEndpoint', () => {
  it('names the endpoint of retries that ran out on 429', () => {
    expect(rateLimitedEndpoint(exhaustion(429))).toBe(ENDPOINT);
  });

  it('is null for anything that is not a minute window', () => {
    expect(rateLimitedEndpoint(exhaustion(503))).toBeNull();
    // A Retry-After above the shared cap is a server pause, not Open States' fixed minute.
    expect(rateLimitedEndpoint(exhaustion(429, 'retry-after-exceeds-cap'))).toBeNull();
    expect(rateLimitedEndpoint(budgetSpent())).toBeNull();
    expect(rateLimitedEndpoint(new TypeError('fetch failed'))).toBeNull();
    expect(rateLimitedEndpoint('not an error')).toBeNull();
    // Retries that ended on a timeout after an earlier 429.
    const endedOnTimeout = new HttpRetryExhaustedError({
      endpoint: ENDPOINT,
      reason: 'max-attempts',
      attempts: [
        attempt(1, 429, false),
        {
          attempt: 2,
          startedAt: '2026-10-02T12:00:01.000Z',
          durationMs: 60_000,
          outcome: { kind: 'timeout', timeoutMs: 60_000 },
          delayBeforeNextMs: null,
        },
      ],
    });
    expect(rateLimitedEndpoint(endedOnTimeout)).toBeNull();
  });
});

describe('sendWithMinuteWindowWait', () => {
  it('returns a first success without waiting or logging', async () => {
    const { clock, sleeps } = recordingClock();
    const logs = capturedLogger();
    const send = scripted([{ value: 'page' }]);
    await expect(sendWithMinuteWindowWait(send.send, { clock, logger: logs.logger })).resolves.toBe(
      'page',
    );
    expect(sleeps).toEqual([]);
    expect(logs.lines()).toEqual([]);
    expect(send.calls()).toBe(1);
  });

  it('after a 429 exhaustion waits one minute window, logs once, and returns the retry', async () => {
    const { clock, sleeps } = recordingClock();
    const logs = capturedLogger();
    const send = scripted([{ error: exhaustion(429) }, { value: 'page' }]);
    await expect(sendWithMinuteWindowWait(send.send, { clock, logger: logs.logger })).resolves.toBe(
      'page',
    );
    expect(sleeps).toEqual([OPENSTATES_MINUTE_WINDOW_WAIT_MS]);
    expect(OPENSTATES_MINUTE_WINDOW_WAIT_MS).toBe(61_000);
    expect(send.calls()).toBe(2);
    expect(logs.lines()).toEqual([
      expect.objectContaining({
        level: 40,
        msg: MINUTE_WINDOW_WAIT_LOG_MESSAGE,
        endpoint: ENDPOINT,
        waitMs: 61_000,
        attempts: 4,
      }),
    ]);
  });

  it('a second 429 exhaustion is OpenStatesRateLimitPersistedError, and send is not called again', async () => {
    const { clock, sleeps } = recordingClock();
    const second = exhaustion(429);
    const send = scripted([{ error: exhaustion(429) }, { error: second }]);
    const error = await sendWithMinuteWindowWait(send.send, {
      clock,
      logger: capturedLogger().logger,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OpenStatesRateLimitPersistedError);
    expect(error).toMatchObject({
      code: 'OPENSTATES_RATE_LIMIT_PERSISTED',
      endpoint: ENDPOINT,
      waitedMs: 61_000,
      cause: second,
    });
    expect(String((error as Error).message)).toBe(
      `${ENDPOINT} still answered 429 after a 61 s wait for a new minute window: the Open States daily quota is probably spent, or another process is using the key`,
    );
    expect(send.calls()).toBe(2);
    expect(sleeps).toEqual([61_000]);
  });

  it('any other error after the wait propagates unchanged', async () => {
    const { clock } = recordingClock();
    const unavailable = exhaustion(503);
    const send = scripted([{ error: exhaustion(429) }, { error: unavailable }]);
    await expect(
      sendWithMinuteWindowWait(send.send, { clock, logger: capturedLogger().logger }),
    ).rejects.toBe(unavailable);
    const spent = budgetSpent();
    const budget = scripted([{ error: exhaustion(429) }, { error: spent }]);
    await expect(
      sendWithMinuteWindowWait(budget.send, { clock, logger: capturedLogger().logger }),
    ).rejects.toBe(spent);
  });

  it('any other first error propagates unchanged, without a wait or a second send', async () => {
    for (const first of [
      budgetSpent(),
      exhaustion(503),
      exhaustion(429, 'retry-after-exceeds-cap'),
    ]) {
      const { clock, sleeps } = recordingClock();
      const send = scripted([{ error: first }]);
      await expect(
        sendWithMinuteWindowWait(send.send, { clock, logger: capturedLogger().logger }),
      ).rejects.toBe(first);
      expect(sleeps).toEqual([]);
      expect(send.calls()).toBe(1);
    }
  });

  it('an abort during the wait throws HttpAbortedError and sends nothing more', async () => {
    const controller = new AbortController();
    const reason = new Error('operator interrupt');
    const { clock } = recordingClock((_ms, signal) => {
      controller.abort(reason);
      return Promise.reject(signal?.reason);
    });
    const send = scripted([{ error: exhaustion(429) }, { value: 'never' }]);
    const error = await sendWithMinuteWindowWait(send.send, {
      clock,
      logger: capturedLogger().logger,
      signal: controller.signal,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpAbortedError);
    expect(error).toMatchObject({ endpoint: ENDPOINT, cause: reason });
    expect(send.calls()).toBe(1);
  });
});
