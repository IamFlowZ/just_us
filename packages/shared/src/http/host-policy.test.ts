import { describe, expect, it } from 'vitest';
import {
  assertValidHostPolicy,
  DEFAULT_HOST_POLICIES,
  DEFAULT_HOST_POLICY,
  DEFAULT_RETRY_POLICY,
  isKnownHost,
  isRegisteredHost,
  KNOWN_HOSTS,
  perHour,
  perMinute,
  perSecond,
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
    expect(openStates.rateLimit.burst).toBe(2);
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
      retry: { maxAttempts: 0, baseDelayMs: -1, maxDelayMs: Number.NaN, maxRetryAfterMs: 3e9 },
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
      ]) {
        expect(message).toContain(field);
      }
    }
  });
});
