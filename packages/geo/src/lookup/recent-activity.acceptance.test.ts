/**
 * Acceptance tests for the recent-activity limit bounds, derived from design §3.7 ("limit ∈ 1..50,
 * else RangeError (programmer error)"). Uses `untouchableDatabase()` to prove the bound is checked
 * before any query runs -- no Postgres needed for this file. Independent of the implementer's own
 * tests; the softer-delete filtering itself is covered in recent-activity.acceptance.integration.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { untouchableDatabase } from '../testing/untouchable-database.js';
import {
  listRecentSponsorships,
  listRecentVotePositions,
  MAX_RECENT_ACTIVITY_LIMIT,
} from './recent-activity.js';

const LEGISLATOR_ID = 'does-not-matter-the-bound-check-runs-first';

describe('listRecentSponsorships / listRecentVotePositions (limit bounds, fail fast before any query)', () => {
  it.each([0, -1, 51, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'listRecentSponsorships rejects limit %s with RangeError, never touching the database',
    async (limit) => {
      const db = untouchableDatabase();
      await expect(listRecentSponsorships(db, LEGISLATOR_ID, limit)).rejects.toThrow(RangeError);
    },
  );

  it.each([0, -1, 51, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'listRecentVotePositions rejects limit %s with RangeError, never touching the database',
    async (limit) => {
      const db = untouchableDatabase();
      await expect(listRecentVotePositions(db, LEGISLATOR_ID, limit)).rejects.toThrow(RangeError);
    },
  );

  it(`MAX_RECENT_ACTIVITY_LIMIT is ${50}, matching the CLI's --limit ceiling`, () => {
    expect(MAX_RECENT_ACTIVITY_LIMIT).toBe(50);
  });
});
