import { describe, expect, it } from 'vitest';
import { CHILD_SET_ADVISORY_LOCK_NAMESPACE, computeChildSetLockKey } from './child-set-lock.js';

const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;
const PARENT_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_PARENT_ID = '00000000-0000-4000-8000-000000000002';

describe('computeChildSetLockKey', () => {
  it('derives a pinned key: every process must lock a parent under the same key, so it must not drift', () => {
    expect(computeChildSetLockKey('sponsorships', PARENT_ID)).toBe(422_150_662);
  });

  it('is the same for the same table and parent, and differs by table and by parent', () => {
    const key = computeChildSetLockKey('sponsorships', PARENT_ID);

    expect(computeChildSetLockKey('sponsorships', PARENT_ID)).toBe(key);
    expect(computeChildSetLockKey('bill_actions', PARENT_ID)).not.toBe(key);
    expect(computeChildSetLockKey('sponsorships', OTHER_PARENT_ID)).not.toBe(key);
  });

  it('keeps table and parent apart: moving characters between them changes the key', () => {
    expect(computeChildSetLockKey('ab', 'c')).not.toBe(computeChildSetLockKey('a', 'bc'));
  });

  it('fits the signed 32-bit key pg_advisory_xact_lock(integer, integer) takes', () => {
    const keys = Array.from({ length: 64 }, (_, index) =>
      computeChildSetLockKey('vote_positions', `parent-${index}`),
    );

    for (const key of [...keys, CHILD_SET_ADVISORY_LOCK_NAMESPACE]) {
      expect(Number.isInteger(key)).toBe(true);
      expect(key).toBeGreaterThanOrEqual(INT32_MIN);
      expect(key).toBeLessThanOrEqual(INT32_MAX);
    }
    // A hash spreads over the whole range, sign bit included.
    expect(keys.some((key) => key < 0)).toBe(true);
  });
});
