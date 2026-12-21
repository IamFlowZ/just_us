import { describe, expect, it } from 'vitest';
import {
  assertValidHostPolicy,
  DEFAULT_HOST_POLICIES,
  DEFAULT_HOST_POLICY,
  DEFAULT_RETRY_POLICY,
  GITHUB_ANONYMOUS_REQUESTS_PER_HOUR,
  type HostPolicy,
  isKnownHost,
  isRegisteredHost,
  KNOWN_HOSTS,
  MAX_TIMER_DELAY_MS,
  perHour,
  perMinute,
  perSecond,
  type RetryPolicy,
  resolveHostPolicy,
} from './host-policy.js';

describe('rate helpers', () => {
  it('convert to tokens per second', () => {
    expect(perSecond(2, 2)).toEqual({ tokensPerSecond: 2, burst: 2 });
    expect(perMinute(10, 2).tokensPerSecond).toBeCloseTo(10 / 60, 12);
    expect(perHour(5_000, 10).tokensPerSecond).toBeCloseTo(1.3889, 4);
  });
});

describe('DEFAULT_HOST_POLICIES', () => {
  it('encodes the per-host limits from the design', () => {
    const openStates = DEFAULT_HOST_POLICIES[KNOWN_HOSTS.openStates];
    // Burst 1 since M1-12 (M1-13 R1): 10/min in Open States' fixed server minutes.
    expect(openStates.rateLimit).toEqual(perMinute(10, 1));
    expect(openStates.rateLimit.burst).toBe(1);
    expect(openStates.rateLimit.tokensPerSecond * 60).toBeCloseTo(10, 10);
    expect(openStates.dailyBudget).toBe(250);
    expect(openStates.timeoutMs).toBe(60_000);
    expect(
      DEFAULT_HOST_POLICIES[KNOWN_HOSTS.congressGov].rateLimit.tokensPerSecond * 3_600,
    ).toBeCloseTo(5_000, 6);
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.govInfo].rateLimit.tokensPerSecond).toBe(10);
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.openStatesData].timeoutMs).toBe(300_000);
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.senateGov].rateLimit).toEqual(perSecond(2, 2));
  });

  it('never logs Census query strings or body previews and retries it once', () => {
    const census = DEFAULT_HOST_POLICIES[KNOWN_HOSTS.censusGeocoder];
    expect(census.logQueryString).toBe(false);
    expect(census.captureBodyPreview).toBe(false);
    expect(census.retry.maxAttempts).toBe(2);
    expect(census.timeoutMs).toBe(10_000);
  });

  it('registers unitedstates.github.io politely with a long timeout (M1-05 request)', () => {
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.unitedStatesGitHubPages]).toMatchObject({
      rateLimit: { tokensPerSecond: 2, burst: 2 },
      timeoutMs: 60_000,
      logQueryString: true,
    });
  });

  it('registers the two GitHub hosts for the term-history backfill without a daily budget (M2-17)', () => {
    expect(KNOWN_HOSTS.gitHubApi).toBe('api.github.com');
    expect(KNOWN_HOSTS.gitHubRaw).toBe('raw.githubusercontent.com');
    const api = DEFAULT_HOST_POLICIES[KNOWN_HOSTS.gitHubApi];
    expect(api.rateLimit).toEqual(perHour(GITHUB_ANONYMOUS_REQUESTS_PER_HOUR, 2));
    expect(api.rateLimit.tokensPerSecond * 3_600).toBeCloseTo(60, 10);
    expect(api).toMatchObject({
      dailyBudget: null,
      timeoutMs: 30_000,
      retry: DEFAULT_RETRY_POLICY,
      logQueryString: true,
      captureBodyPreview: true,
    });
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.gitHubRaw]).toMatchObject({
      rateLimit: perSecond(2, 2),
      dailyBudget: null,
      timeoutMs: 30_000,
      retry: DEFAULT_RETRY_POLICY,
      logQueryString: true,
      captureBodyPreview: true,
    });
  });

  it('keeps the unknown-host default conservative', () => {
    expect(DEFAULT_HOST_POLICY).toMatchObject({
      rateLimit: { tokensPerSecond: 1, burst: 1 },
      dailyBudget: null,
      timeoutMs: 30_000,
      logQueryString: false,
      captureBodyPreview: false,
    });
    expect(DEFAULT_RETRY_POLICY).toEqual({
      maxAttempts: 4,
      baseDelayMs: 1_000,
      maxDelayMs: 30_000,
      maxRetryAfterMs: 120_000,
      throttleRetryFloorMs: 1_000,
      maxHostPauseMs: 3_600_000,
    });
  });

  it('gives every host the 1 s 429 floor and the 1 h host-pause cap; none overrides them (M1-12)', () => {
    for (const policy of Object.values(DEFAULT_HOST_POLICIES)) {
      expect(policy.retry).toMatchObject({
        throttleRetryFloorMs: 1_000,
        maxHostPauseMs: 3_600_000,
      });
    }
    // The Census policy changes only its attempts, so it inherits both new fields.
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.censusGeocoder].retry).toEqual({
      ...DEFAULT_RETRY_POLICY,
      maxAttempts: 2,
    });
  });

  it('are all valid policies', () => {
    for (const [host, policy] of Object.entries(DEFAULT_HOST_POLICIES)) {
      expect(() => assertValidHostPolicy(host, policy)).not.toThrow();
    }
  });
});

describe('resolveHostPolicy', () => {
  it('returns the known default, or the unknown-host policy for anything else', () => {
    expect(resolveHostPolicy('api.congress.gov', {})).toBe(
      DEFAULT_HOST_POLICIES['api.congress.gov'],
    );
    expect(resolveHostPolicy('example.org', {})).toBe(DEFAULT_HOST_POLICY);
    const custom = { ...DEFAULT_HOST_POLICY, timeoutMs: 5_000 };
    expect(resolveHostPolicy('example.org', {}, custom)).toBe(custom);
  });

  it('honours a dailyBudget override shallowly over the known default (M1-06 R3)', () => {
    const resolved = resolveHostPolicy('v3.openstates.org', {
      'v3.openstates.org': { dailyBudget: 120 },
    });
    expect(resolved.dailyBudget).toBe(120);
    expect(resolved.timeoutMs).toBe(60_000);
    expect(resolved.rateLimit).toEqual(DEFAULT_HOST_POLICIES['v3.openstates.org'].rateLimit);
  });

  it('replaces a whole nested object and matches override keys case-insensitively', () => {
    const resolved = resolveHostPolicy('api.congress.gov', {
      'API.Congress.gov': { retry: { ...DEFAULT_RETRY_POLICY, maxAttempts: 1 } },
    });
    expect(resolved.retry.maxAttempts).toBe(1);
    expect(resolveHostPolicy('API.CONGRESS.GOV', {})).toBe(
      DEFAULT_HOST_POLICIES['api.congress.gov'],
    );
  });

  it('builds a registered policy from DEFAULT_HOST_POLICY for an overridden new host', () => {
    const overrides = { 'example.org': { rateLimit: perSecond(5, 5) } };
    expect(resolveHostPolicy('example.org', overrides)).toEqual({
      ...DEFAULT_HOST_POLICY,
      rateLimit: perSecond(5, 5),
    });
    expect(isRegisteredHost('example.org', overrides)).toBe(true);
    expect(isRegisteredHost('example.net', overrides)).toBe(false);
    expect(isKnownHost('example.org')).toBe(false);
    expect(isKnownHost('www.senate.gov')).toBe(true);
  });
});

describe('assertValidHostPolicy', () => {
  it('names every invalid field', () => {
    const invalid = {
      ...DEFAULT_HOST_POLICY,
      rateLimit: { tokensPerSecond: 0, burst: 0.5 },
      dailyBudget: -1,
      timeoutMs: 0,
      retry: {
        maxAttempts: 0,
        baseDelayMs: -1,
        maxDelayMs: Number.NaN,
        maxRetryAfterMs: 3e9,
        throttleRetryFloorMs: -1,
        maxHostPauseMs: Number.NaN,
      },
    };
    expect(() => assertValidHostPolicy('example.org', invalid)).toThrow(RangeError);
    try {
      assertValidHostPolicy('example.org', invalid);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      for (const field of [
        'tokensPerSecond',
        'burst',
        'dailyBudget',
        'timeoutMs',
        'maxAttempts',
        'baseDelayMs',
        'maxDelayMs',
        'maxRetryAfterMs',
        'throttleRetryFloorMs',
        'maxHostPauseMs',
      ]) {
        expect(message).toContain(field);
      }
    }
  });
});

describe('assertValidHostPolicy: the M1-12 retry fields', () => {
  function withRetry(overrides: Partial<RetryPolicy>): HostPolicy {
    return { ...DEFAULT_HOST_POLICY, retry: { ...DEFAULT_RETRY_POLICY, ...overrides } };
  }

  it.each([
    ['above maxRetryAfterMs', { throttleRetryFloorMs: 120_001 }],
    ['negative', { throttleRetryFloorMs: -1 }],
    ['not finite', { throttleRetryFloorMs: Number.POSITIVE_INFINITY }],
  ] as const)('rejects a throttleRetryFloorMs %s, naming it', (_label, overrides) => {
    expect(() => assertValidHostPolicy('example.org', withRetry(overrides))).toThrow(
      /retry\.throttleRetryFloorMs must be in 0\.\.retry\.maxRetryAfterMs/,
    );
  });

  it.each([
    ['below maxRetryAfterMs', { maxHostPauseMs: 119_999 }],
    ['above the largest timer delay', { maxHostPauseMs: MAX_TIMER_DELAY_MS + 1 }],
    ['not a number', { maxHostPauseMs: Number.NaN }],
  ] as const)('rejects a maxHostPauseMs %s, naming it', (_label, overrides) => {
    expect(() => assertValidHostPolicy('example.org', withRetry(overrides))).toThrow(
      /retry\.maxHostPauseMs must be in retry\.maxRetryAfterMs\.\.2147483647/,
    );
  });

  it('accepts the boundaries: a 0 floor, a floor equal to the cap, a pause cap equal to the retry cap', () => {
    for (const overrides of [
      { throttleRetryFloorMs: 0 },
      { throttleRetryFloorMs: 120_000 },
      { maxHostPauseMs: 120_000 },
      { maxHostPauseMs: MAX_TIMER_DELAY_MS },
    ]) {
      expect(() => assertValidHostPolicy('example.org', withRetry(overrides))).not.toThrow();
    }
  });
});
