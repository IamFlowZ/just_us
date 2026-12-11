import { DEFAULT_HOST_POLICIES, KNOWN_HOSTS } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import {
  congressGovHostOverrides,
  congressGovPacing,
  judgeCongressGovPacing,
} from './congress-gov-pacing.js';

describe('congressGovPacing', () => {
  it('defaults to M1-03’s 5,000 requests per hour', () => {
    expect(congressGovPacing(undefined)).toEqual({ requestsPerHour: 5_000, source: 'default' });
  });

  it('takes --rate as the flag pacing', () => {
    expect(congressGovPacing(15_000)).toEqual({ requestsPerHour: 15_000, source: 'flag' });
    // A flag equal to the default is still the operator's choice.
    expect(congressGovPacing(5_000).source).toBe('flag');
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 53])('rejects %s with a RangeError', (value) => {
    expect(() => congressGovPacing(value)).toThrow(RangeError);
  });
});

describe('congressGovHostOverrides', () => {
  it('leaves every policy untouched for the default pacing', () => {
    expect(congressGovHostOverrides(congressGovPacing(undefined))).toEqual({});
  });

  it('paces api.congress.gov at the flag rate with the default burst, and nothing else', () => {
    const overrides = congressGovHostOverrides(congressGovPacing(15_000));
    expect(Object.keys(overrides)).toEqual([KNOWN_HOSTS.congressGov]);
    expect(overrides[KNOWN_HOSTS.congressGov]).toEqual({
      rateLimit: { tokensPerSecond: 15_000 / 3_600, burst: 10 },
    });
    expect(DEFAULT_HOST_POLICIES[KNOWN_HOSTS.congressGov].rateLimit.burst).toBe(10);
  });
});

describe('judgeCongressGovPacing (design §4.3)', () => {
  const flag15k = congressGovPacing(15_000);
  const flag25k = congressGovPacing(25_000);
  const fallback = congressGovPacing(undefined);

  it('flag 15,000 under a 20,000 key is within the limit', () => {
    expect(judgeCongressGovPacing(flag15k, 20_000)).toEqual({ kind: 'within-key-limit' });
  });

  it('flag 25,000 over a 20,000 key is above it', () => {
    expect(judgeCongressGovPacing(flag25k, 20_000)).toEqual({
      kind: 'above-key-limit',
      keyLimitPerHour: 20_000,
    });
  });

  it('the default under a 20,000 key: the key allows more', () => {
    expect(judgeCongressGovPacing(fallback, 20_000)).toEqual({
      kind: 'key-allows-more',
      keyLimitPerHour: 20_000,
    });
  });

  it('the default over a key below 5,000 is above it (DEMO_KEY: 1,000)', () => {
    expect(judgeCongressGovPacing(fallback, 1_000)).toEqual({
      kind: 'above-key-limit',
      keyLimitPerHour: 1_000,
    });
  });

  it('a pacing equal to the key’s limit is within it, from either source', () => {
    expect(judgeCongressGovPacing(fallback, 5_000)).toEqual({ kind: 'within-key-limit' });
    expect(judgeCongressGovPacing(congressGovPacing(20_000), 20_000)).toEqual({
      kind: 'within-key-limit',
    });
  });

  it('a flag below the key’s limit never gets the "allows more" hint', () => {
    expect(judgeCongressGovPacing(congressGovPacing(1_000), 20_000)).toEqual({
      kind: 'within-key-limit',
    });
  });

  it('no header: unknown, whatever the pacing', () => {
    expect(judgeCongressGovPacing(fallback, null)).toEqual({ kind: 'key-limit-unknown' });
    expect(judgeCongressGovPacing(flag25k, null)).toEqual({ kind: 'key-limit-unknown' });
  });
});
