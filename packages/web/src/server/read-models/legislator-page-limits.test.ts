import { describe, expect, it } from 'vitest';
import {
  assertLegislatorPageLimits,
  LEGISLATOR_PAGE_LIMITS,
  MAX_LEGISLATOR_PAGE_LIST_LENGTH,
} from './legislator-page-limits.js';

describe('assertLegislatorPageLimits', () => {
  it('accepts the defaults (M2-06 Q4: 10 per role, 20 votes) and both bounds', () => {
    expect(LEGISLATOR_PAGE_LIMITS).toEqual({ sponsorshipsPerRole: 10, recentVotes: 20 });
    expect(() => assertLegislatorPageLimits(LEGISLATOR_PAGE_LIMITS)).not.toThrow();
    expect(() =>
      assertLegislatorPageLimits({ sponsorshipsPerRole: 1, recentVotes: 1 }),
    ).not.toThrow();
    expect(() =>
      assertLegislatorPageLimits({
        sponsorshipsPerRole: MAX_LEGISLATOR_PAGE_LIST_LENGTH,
        recentVotes: MAX_LEGISLATOR_PAGE_LIST_LENGTH,
      }),
    ).not.toThrow();
  });

  it.each([0, -1, 51, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'throws RangeError on %d for either limit',
    (value) => {
      expect(() =>
        assertLegislatorPageLimits({ sponsorshipsPerRole: value, recentVotes: 20 }),
      ).toThrow(/sponsorshipsPerRole/);
      expect(() =>
        assertLegislatorPageLimits({ sponsorshipsPerRole: 10, recentVotes: value }),
      ).toThrow(RangeError);
    },
  );
});
