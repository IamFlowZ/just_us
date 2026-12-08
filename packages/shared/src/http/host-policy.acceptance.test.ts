import { describe, expect, it } from 'vitest';
import {
  assertValidHostPolicy,
  CONGRESS_GOV_REQUESTS_PER_HOUR,
  DEFAULT_HOST_POLICIES,
  DEFAULT_HOST_POLICY,
  DEFAULT_RETRY_POLICY,
  GOVINFO_REQUESTS_PER_HOUR,
  isKnownHost,
  isRegisteredHost,
  KNOWN_HOSTS,
  OPENSTATES_REQUESTS_PER_DAY,
  OPENSTATES_REQUESTS_PER_MINUTE,
  POLITE_REQUESTS_PER_SECOND,
  perHour,
  perMinute,
  perSecond,
  resolveHostPolicy,
} from './host-policy.js';

/**
 * Acceptance criterion (contract edge from the design): "KNOWN_HOSTS includes congress.gov,
 * govinfo, openstates, senate.gov, census, and unitedstates.github.io with the documented rates."
 */
describe('KNOWN_HOSTS — the documented registry', () => {
  it('includes every host the card names, by the exact hostname CLAUDE.md / research use', () => {
    expect(KNOWN_HOSTS.congressGov).toBe('api.congress.gov');
    expect(KNOWN_HOSTS.govInfo).toBe('api.govinfo.gov');
    expect(KNOWN_HOSTS.openStates).toBe('v3.openstates.org');
    expect(KNOWN_HOSTS.senateGov).toBe('www.senate.gov');
    expect(KNOWN_HOSTS.censusGeocoder).toBe('geocoding.geo.census.gov');
    expect(KNOWN_HOSTS.unitedStatesGitHubPages).toBe('unitedstates.github.io');
  });

  it('registers every KNOWN_HOSTS entry as known and gives each one a default policy', () => {
    for (const host of Object.values(KNOWN_HOSTS)) {
      expect(isKnownHost(host)).toBe(true);
      expect(DEFAULT_HOST_POLICIES[host]).toBeDefined();
    }
  });

  it.each([
    ['congress.gov', KNOWN_HOSTS.congressGov, perHour(CONGRESS_GOV_REQUESTS_PER_HOUR, 10)],
    ['govinfo', KNOWN_HOSTS.govInfo, perHour(GOVINFO_REQUESTS_PER_HOUR, 10)],
    // Burst 1 since M1-12 (M1-13 R1): a burst of 2 let 11 requests into one server minute.
    ['openstates', KNOWN_HOSTS.openStates, perMinute(OPENSTATES_REQUESTS_PER_MINUTE, 1)],
    ['senate.gov', KNOWN_HOSTS.senateGov, perSecond(POLITE_REQUESTS_PER_SECOND, 2)],
    ['census', KNOWN_HOSTS.censusGeocoder, perSecond(POLITE_REQUESTS_PER_SECOND, 2)],
    [
      'unitedstates.github.io',
      KNOWN_HOSTS.unitedStatesGitHubPages,
      perSecond(POLITE_REQUESTS_PER_SECOND, 2),
    ],
  ])('%s has the documented rate limit', (_label, host, expectedRateLimit) => {
    expect(DEFAULT_HOST_POLICIES[host].rateLimit).toEqual(expectedRateLimit);
  });

  it('Open States also carries the 250/UTC-day budget; the others have none', () => {
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.openStates].dailyBudget).toBe(
      OPENSTATES_REQUESTS_PER_DAY,
    );
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.congressGov].dailyBudget).toBeNull();
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.censusGeocoder].dailyBudget).toBeNull();
  });

  it('the Census Geocoder never logs its query string or a body preview (the address lives there)', () => {
    const census = DEFAULT_HOST_POLICIES[KNOWN_HOSTS.censusGeocoder];
    expect(census.logQueryString).toBe(false);
    expect(census.captureBodyPreview).toBe(false);
    expect(census.retry.maxAttempts).toBe(2); // design §7: Census gets only 2 attempts, not 4
  });

  it('congress.gov and govinfo do log query strings (no PII there) so run reports stay useful', () => {
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.congressGov].logQueryString).toBe(true);
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.govInfo].logQueryString).toBe(true);
  });
});

describe('perSecond / perMinute / perHour', () => {
  it('convert to a per-second rate while preserving burst', () => {
    expect(perSecond(2, 5)).toEqual({ tokensPerSecond: 2, burst: 5 });
    expect(perMinute(60, 3)).toEqual({ tokensPerSecond: 1, burst: 3 });
    expect(perHour(3_600, 1)).toEqual({ tokensPerSecond: 1, burst: 1 });
  });
});

describe('resolveHostPolicy — merge order (design §3.6: DEFAULT ← DEFAULT_HOST_POLICIES[host] ← overrides[host])', () => {
  it('falls back to the conservative default for a completely unknown, unregistered host', () => {
    const policy = resolveHostPolicy('example.invalid', {});
    expect(policy).toEqual(DEFAULT_HOST_POLICY);
  });

  it('uses a known host default when there is no override', () => {
    const policy = resolveHostPolicy(KNOWN_HOSTS.openStates, {});
    expect(policy).toEqual(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.openStates]);
  });

  it('a shallow override replaces only the given keys, keeping the rest of the known default', () => {
    const policy = resolveHostPolicy(KNOWN_HOSTS.openStates, {
      [KNOWN_HOSTS.openStates]: { dailyBudget: 120 },
    });
    expect(policy.dailyBudget).toBe(120);
    expect(policy.rateLimit).toEqual(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.openStates].rateLimit);
  });

  it('a supplied `retry` (or `rateLimit`) replaces the whole nested object, not a deep merge', () => {
    const policy = resolveHostPolicy(KNOWN_HOSTS.congressGov, {
      [KNOWN_HOSTS.congressGov]: { retry: { ...DEFAULT_RETRY_POLICY, maxAttempts: 1 } },
    });
    expect(policy.retry).toEqual({ ...DEFAULT_RETRY_POLICY, maxAttempts: 1 });
  });

  it('registers a brand-new host purely through an override (M1-05 request: unitedstates.github.io was itself once new)', () => {
    const policy = resolveHostPolicy('example.newhost.org', {
      'example.newhost.org': { rateLimit: perSecond(2, 2) },
    });
    expect(policy.rateLimit).toEqual(perSecond(2, 2));
    // Everything not overridden falls back to the generic default, not a known-host default.
    expect(policy.timeoutMs).toBe(DEFAULT_HOST_POLICY.timeoutMs);
  });

  it('override host keys match case-insensitively, as hostnames from URL always arrive lower-cased', () => {
    const policy = resolveHostPolicy('api.congress.gov', {
      'API.CONGRESS.GOV': { dailyBudget: 42 },
    });
    expect(policy.dailyBudget).toBe(42);
  });

  it('an explicit unknownHostPolicy is used instead of DEFAULT_HOST_POLICY for unregistered hosts', () => {
    const customUnknown = { ...DEFAULT_HOST_POLICY, timeoutMs: 1_234 };
    const policy = resolveHostPolicy('example.invalid', {}, customUnknown);
    expect(policy.timeoutMs).toBe(1_234);
  });
});

describe('isRegisteredHost', () => {
  it('is true for a known host and for an override-only host, false otherwise', () => {
    expect(isRegisteredHost(KNOWN_HOSTS.senateGov, {})).toBe(true);
    expect(isRegisteredHost('example.newhost.org', { 'example.newhost.org': {} })).toBe(true);
    expect(isRegisteredHost('example.invalid', {})).toBe(false);
  });
});

describe('assertValidHostPolicy — a bad policy is a programmer error caught at startup', () => {
  it('accepts every shipped default policy', () => {
    expect(() => assertValidHostPolicy('unregistered', DEFAULT_HOST_POLICY)).not.toThrow();
    for (const [host, policy] of Object.entries(DEFAULT_HOST_POLICIES)) {
      expect(() => assertValidHostPolicy(host, policy)).not.toThrow();
    }
  });

  it.each([
    [
      'zero tokensPerSecond',
      { ...DEFAULT_HOST_POLICY, rateLimit: { tokensPerSecond: 0, burst: 1 } },
    ],
    ['zero burst', { ...DEFAULT_HOST_POLICY, rateLimit: { tokensPerSecond: 1, burst: 0 } }],
    ['negative dailyBudget', { ...DEFAULT_HOST_POLICY, dailyBudget: -1 }],
    ['zero timeoutMs', { ...DEFAULT_HOST_POLICY, timeoutMs: 0 }],
    [
      'zero maxAttempts',
      { ...DEFAULT_HOST_POLICY, retry: { ...DEFAULT_RETRY_POLICY, maxAttempts: 0 } },
    ],
    [
      'negative baseDelayMs',
      { ...DEFAULT_HOST_POLICY, retry: { ...DEFAULT_RETRY_POLICY, baseDelayMs: -1 } },
    ],
  ])('rejects %s naming the problem', (_label, policy) => {
    expect(() => assertValidHostPolicy('bad-host', policy)).toThrow(RangeError);
    expect(() => assertValidHostPolicy('bad-host', policy)).toThrow(/bad-host/);
  });

  it('names every invalid field at once, not just the first', () => {
    const doublyBad = {
      ...DEFAULT_HOST_POLICY,
      rateLimit: { tokensPerSecond: 0, burst: 0 },
    };
    try {
      assertValidHostPolicy('bad-host', doublyBad);
      expect.unreachable('expected assertValidHostPolicy to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(RangeError);
      const message = (error as RangeError).message;
      expect(message).toContain('tokensPerSecond');
      expect(message).toContain('burst');
    }
  });
});
