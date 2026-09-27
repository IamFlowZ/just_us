import { describe, expect, it } from 'vitest';
import { DEFAULT_RETRY_POLICY } from './host-policy.js';
import {
  classifyFetchFailure,
  classifyStatus,
  computeBackoffDelayMs,
  parseRetryAfterMs,
} from './retry.js';

const NOW = Date.parse('2026-09-27T12:00:00.000Z');

describe('classifyStatus', () => {
  it.each([
    [200, 'success'],
    [203, 'success'],
    [299, 'success'],
    [304, 'not-modified'],
    [301, 'redirect'],
    [302, 'redirect'],
    [303, 'redirect'],
    [307, 'redirect'],
    [308, 'redirect'],
    [404, 'not-found'],
    [410, 'not-found'],
    [408, 'retryable'],
    [425, 'retryable'],
    [429, 'retryable'],
    [500, 'retryable'],
    [502, 'retryable'],
    [503, 'retryable'],
    [504, 'retryable'],
    [400, 'fatal'],
    [401, 'fatal'],
    [403, 'fatal'],
    [405, 'fatal'],
    [422, 'fatal'],
    [451, 'fatal'],
    [501, 'fatal'],
    [505, 'fatal'],
    [100, 'fatal'],
  ] as const)('%i → %s', (status, expected) => {
    expect(classifyStatus(status)).toBe(expected);
  });
});

describe('parseRetryAfterMs', () => {
  it.each([
    ['30', 30_000],
    ['0', 0],
    [' 7 ', 7_000],
    ['3600', 3_600_000],
    [new Date(NOW + 45_000).toUTCString(), 45_000],
    [new Date(NOW - 60_000).toUTCString(), 0],
    ['Sunday, 27-Sep-26 12:01:00 GMT', 60_000],
  ] as const)('%j → %s', (header, expected) => {
    expect(parseRetryAfterMs(header, NOW)).toBe(expected);
  });

  it.each([null, '', 'soon', '-5', '1.5', '30s', 'Wed, 99 Foo 2026 00:00:00 GMT'])(
    'rejects %j',
    (header) => {
      expect(parseRetryAfterMs(header, NOW)).toBeNull();
    },
  );
});

describe('computeBackoffDelayMs (full jitter)', () => {
  it('scales the ceiling by 2^(attempt − 1) and multiplies by random()', () => {
    expect(
      [1, 2, 3].map((attempt) => computeBackoffDelayMs(attempt, DEFAULT_RETRY_POLICY, () => 1)),
    ).toEqual([1_000, 2_000, 4_000]);
    expect(
      [1, 2, 3].map((attempt) => computeBackoffDelayMs(attempt, DEFAULT_RETRY_POLICY, () => 0.5)),
    ).toEqual([500, 1_000, 2_000]);
    expect(
      [1, 2, 3].map((attempt) => computeBackoffDelayMs(attempt, DEFAULT_RETRY_POLICY, () => 0)),
    ).toEqual([0, 0, 0]);
  });

  it('caps at maxDelayMs and stays within [0, ceiling] for any random()', () => {
    expect(computeBackoffDelayMs(10, DEFAULT_RETRY_POLICY, () => 1)).toBe(30_000);
    expect(computeBackoffDelayMs(1_000, DEFAULT_RETRY_POLICY, () => 1)).toBe(30_000);
    expect(computeBackoffDelayMs(1, DEFAULT_RETRY_POLICY, () => 7)).toBe(1_000);
    expect(computeBackoffDelayMs(1, DEFAULT_RETRY_POLICY, () => -1)).toBe(0);
    for (let sample = 0; sample < 200; sample += 1) {
      const delay = computeBackoffDelayMs(3, DEFAULT_RETRY_POLICY, Math.random);
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThanOrEqual(4_000);
    }
  });

  it('rejects a non-positive or fractional attempt', () => {
    expect(() => computeBackoffDelayMs(0, DEFAULT_RETRY_POLICY, () => 1)).toThrow(RangeError);
    expect(() => computeBackoffDelayMs(1.5, DEFAULT_RETRY_POLICY, () => 1)).toThrow(RangeError);
  });
});

describe('classifyFetchFailure', () => {
  const timeoutReason = new DOMException('timed out', 'TimeoutError');

  it('recognises our timeout by identity, not by name or message', () => {
    expect(classifyFetchFailure(timeoutReason, timeoutReason, undefined)).toBe('timeout');
    const lookalike = new DOMException('timed out', 'TimeoutError');
    expect(classifyFetchFailure(lookalike, timeoutReason, undefined)).toBe('unknown');
  });

  it('reports a caller abort', () => {
    const controller = new AbortController();
    controller.abort();
    expect(classifyFetchFailure(controller.signal.reason, timeoutReason, controller.signal)).toBe(
      'aborted',
    );
  });

  it('treats undici transport failures as network errors, with or without cause.code', () => {
    const dns = new TypeError('fetch failed', {
      cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.congress.gov'), {
        code: 'ENOTFOUND',
      }),
    });
    expect(classifyFetchFailure(dns, timeoutReason, undefined)).toBe('network');
    expect(classifyFetchFailure(new TypeError('fetch failed'), timeoutReason, undefined)).toBe(
      'network',
    );
    // A socket closed mid-body surfaces from response.arrayBuffer() as TypeError('terminated').
    expect(classifyFetchFailure(new TypeError('terminated'), timeoutReason, undefined)).toBe(
      'network',
    );
  });

  it('leaves anything else unknown (a programmer error to rethrow)', () => {
    expect(
      classifyFetchFailure(new TypeError('x is not a function'), timeoutReason, undefined),
    ).toBe('unknown');
    expect(classifyFetchFailure(new Error('fetch failed'), timeoutReason, undefined)).toBe(
      'unknown',
    );
    expect(classifyFetchFailure('boom', timeoutReason, undefined)).toBe('unknown');
  });
});
