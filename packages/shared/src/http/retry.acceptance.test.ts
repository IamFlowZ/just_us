import { describe, expect, it } from 'vitest';
import type { RetryPolicy } from './host-policy.js';
import {
  classifyFetchFailure,
  classifyStatus,
  computeBackoffDelayMs,
  NOT_FOUND_STATUSES,
  parseRetryAfterMs,
  RETRYABLE_STATUSES,
} from './retry.js';

describe('classifyStatus', () => {
  it.each([200, 201, 204, 299])('%i is success', (status) => {
    expect(classifyStatus(status)).toBe('success');
  });

  it('304 is not-modified', () => {
    expect(classifyStatus(304)).toBe('not-modified');
  });

  it.each([300, 301, 302, 303, 307, 308, 399])('%i is redirect', (status) => {
    expect(classifyStatus(status)).toBe('redirect');
  });

  it.each([404, 410])('%i is not-found', (status) => {
    expect(classifyStatus(status)).toBe('not-found');
  });

  it.each([408, 425, 429, 500, 502, 503, 504])('%i is retryable', (status) => {
    expect(classifyStatus(status)).toBe('retryable');
  });

  it.each([400, 401, 403, 405, 406, 409, 411, 422, 451, 501, 599])('%i is fatal', (status) => {
    expect(classifyStatus(status)).toBe('fatal');
  });

  it('RETRYABLE_STATUSES and NOT_FOUND_STATUSES are disjoint', () => {
    for (const status of RETRYABLE_STATUSES) {
      expect(NOT_FOUND_STATUSES.has(status)).toBe(false);
    }
  });
});

describe('parseRetryAfterMs — delta-seconds and HTTP-date forms', () => {
  const NOW = Date.UTC(2026, 8, 26, 12, 0, 0); // whole-second instant, avoids UTCString rounding

  it('parses a plain integer as seconds', () => {
    expect(parseRetryAfterMs('7', NOW)).toBe(7_000);
    expect(parseRetryAfterMs('0', NOW)).toBe(0);
  });

  it('trims surrounding whitespace on the seconds form', () => {
    expect(parseRetryAfterMs('  30  ', NOW)).toBe(30_000);
  });

  it('parses an HTTP-date (IMF-fixdate) in the future relative to `now`', () => {
    const future = new Date(NOW + 45_000).toUTCString();
    expect(parseRetryAfterMs(future, NOW)).toBe(45_000);
  });

  it('returns null when the header is absent', () => {
    expect(parseRetryAfterMs(null, NOW)).toBeNull();
  });

  it('returns 120,000 ms unchanged (the client, not this function, enforces the cap)', () => {
    // parseRetryAfterMs is a pure parser; the 120 s cap in design §7 is enforced by the caller
    // (maxRetryAfterMs), so a huge value must still come back parsed, not clamped here.
    expect(parseRetryAfterMs('3600', NOW)).toBe(3_600_000);
  });
});

describe('parseRetryAfterMs — adversarial: past and malformed values', () => {
  const NOW = Date.UTC(2026, 8, 26, 12, 0, 0);

  it('an HTTP-date strictly in the past clamps to 0, never negative', () => {
    const past = new Date(NOW - 100_000).toUTCString();
    expect(parseRetryAfterMs(past, NOW)).toBe(0);
  });

  it('is null for garbage text', () => {
    expect(parseRetryAfterMs('soon', NOW)).toBeNull();
    expect(parseRetryAfterMs('', NOW)).toBeNull();
    expect(parseRetryAfterMs('   ', NOW)).toBeNull();
  });

  it("does not let a decimal be misread as a date by V8's lenient Date.parse", () => {
    // Date.parse('1.5') can otherwise resolve to a real (wrong) instant; the design explicitly
    // guards against this by requiring an hh:mm:ss time-of-day before ever trying Date.parse.
    expect(parseRetryAfterMs('1.5', NOW)).toBeNull();
  });

  it('rejects a negative delta-seconds string rather than parsing it as a date', () => {
    expect(parseRetryAfterMs('-5', NOW)).toBeNull();
  });

  it('rejects a value with a decimal point even if otherwise digit-heavy', () => {
    expect(parseRetryAfterMs('30.0', NOW)).toBeNull();
  });

  it('is null for a string that merely contains a time-of-day but is not a real date', () => {
    expect(parseRetryAfterMs('definitely not a date 12:34:56 anything', NOW)).toBeNull();
  });

  it('is null for a unit-suffixed number ("30s"), not silently truncated to 30', () => {
    expect(parseRetryAfterMs('30s', NOW)).toBeNull();
  });
});

describe('computeBackoffDelayMs — full jitter bounds (design §7: DEFAULT_RETRY_POLICY)', () => {
  const policy: RetryPolicy = {
    maxAttempts: 4,
    baseDelayMs: 1_000,
    maxDelayMs: 30_000,
    maxRetryAfterMs: 120_000,
    throttleRetryFloorMs: 1_000,
    maxHostPauseMs: 3_600_000,
  };

  it('random() → 0 always yields a 0 ms delay', () => {
    expect(computeBackoffDelayMs(1, policy, () => 0)).toBe(0);
    expect(computeBackoffDelayMs(2, policy, () => 0)).toBe(0);
    expect(computeBackoffDelayMs(3, policy, () => 0)).toBe(0);
  });

  it('random() → 1 yields exactly the doubling ceiling for each attempt', () => {
    expect(computeBackoffDelayMs(1, policy, () => 1)).toBe(1_000);
    expect(computeBackoffDelayMs(2, policy, () => 1)).toBe(2_000);
    expect(computeBackoffDelayMs(3, policy, () => 1)).toBe(4_000);
  });

  it('random() → 0.5 yields half of the ceiling', () => {
    expect(computeBackoffDelayMs(1, policy, () => 0.5)).toBe(500);
    expect(computeBackoffDelayMs(2, policy, () => 0.5)).toBe(1_000);
    expect(computeBackoffDelayMs(3, policy, () => 0.5)).toBe(2_000);
  });

  it('the ceiling never exceeds maxDelayMs, however large the attempt number', () => {
    expect(computeBackoffDelayMs(10, policy, () => 1)).toBe(policy.maxDelayMs);
    expect(computeBackoffDelayMs(30, policy, () => 1)).toBe(policy.maxDelayMs);
  });

  it('every delay produced across the random() range stays within [0, ceiling]', () => {
    for (const randomValue of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.999999]) {
      for (let attempt = 1; attempt <= 6; attempt += 1) {
        const ceiling = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
        const delay = computeBackoffDelayMs(attempt, policy, () => randomValue);
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThanOrEqual(ceiling);
      }
    }
  });

  it('rejects attempt 0, negative, or non-integer attempts as a programmer error', () => {
    expect(() => computeBackoffDelayMs(0, policy, () => 0)).toThrow(RangeError);
    expect(() => computeBackoffDelayMs(-1, policy, () => 0)).toThrow(RangeError);
    expect(() => computeBackoffDelayMs(1.5, policy, () => 0)).toThrow(RangeError);
  });
});

describe('classifyFetchFailure', () => {
  it('classifies by identity with the timeout reason, never by message sniffing', () => {
    const timeoutReason = new DOMException('Request timed out after 5000 ms', 'TimeoutError');
    const lookalike = new DOMException('Request timed out after 5000 ms', 'TimeoutError');
    expect(classifyFetchFailure(timeoutReason, timeoutReason, undefined)).toBe('timeout');
    // Same message and name, different object: must NOT be classified as a timeout.
    expect(classifyFetchFailure(lookalike, timeoutReason, undefined)).not.toBe('timeout');
  });

  it('ADVERSARIAL: an abort landing together with a timeout is still classified as the timeout', () => {
    // Card attack scenario: the caller's AbortSignal fires at the same moment the per-attempt
    // timeout fires. The timeout identity check runs first, so the attempt history correctly
    // records *why* it really ended, rather than bucketing every simultaneous failure as "aborted".
    const controller = new AbortController();
    const timeoutReason = new DOMException('Request timed out after 5000 ms', 'TimeoutError');
    controller.abort(new DOMException('cancelled', 'AbortError'));
    expect(classifyFetchFailure(timeoutReason, timeoutReason, controller.signal)).toBe('timeout');
  });

  it('classifies as aborted when the caller signal fired and the error is not the timeout reason', () => {
    const controller = new AbortController();
    const timeoutReason = new DOMException('Request timed out after 5000 ms', 'TimeoutError');
    controller.abort(new DOMException('cancelled', 'AbortError'));
    expect(classifyFetchFailure(controller.signal.reason, timeoutReason, controller.signal)).toBe(
      'aborted',
    );
  });

  it.each(['fetch failed', 'terminated'])(
    "classifies undici's TypeError(%j) as a network failure",
    (message) => {
      const timeoutReason = new DOMException('x', 'TimeoutError');
      expect(classifyFetchFailure(new TypeError(message), timeoutReason, undefined)).toBe(
        'network',
      );
    },
  );

  it('a network TypeError classifies the same whether or not `cause.code` is present', () => {
    const timeoutReason = new DOMException('x', 'TimeoutError');
    const withCause = new TypeError('fetch failed', { cause: new Error('ENOTFOUND') });
    const withoutCause = new TypeError('fetch failed');
    expect(classifyFetchFailure(withCause, timeoutReason, undefined)).toBe('network');
    expect(classifyFetchFailure(withoutCause, timeoutReason, undefined)).toBe('network');
  });

  it('classifies an unrecognised error as unknown (rethrown by the client as a programmer error)', () => {
    const timeoutReason = new DOMException('x', 'TimeoutError');
    expect(classifyFetchFailure(new Error('boom'), timeoutReason, undefined)).toBe('unknown');
    expect(
      classifyFetchFailure(new TypeError('some other message'), timeoutReason, undefined),
    ).toBe('unknown');
    expect(classifyFetchFailure('not even an error', timeoutReason, undefined)).toBe('unknown');
  });
});
