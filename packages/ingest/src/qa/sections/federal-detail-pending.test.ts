import { describe, expect, it } from 'vitest';
import {
  FEDERAL_DETAIL_PENDING_LIST_LIMIT,
  groupFederalDetailPending,
} from './federal-detail-pending.js';

const row = (congress: string, slug: string, runs: number) => ({
  congress,
  slug,
  runs_since_created: runs,
});

describe('groupFederalDetailPending (M2-18 U3)', () => {
  it('returns nothing for no partial bills', () => {
    expect(groupFederalDetailPending([], 12)).toEqual([]);
  });

  it('counts at N and 2N, keeps the input order, and lists only overdue bills', () => {
    const [entry] = groupFederalDetailPending(
      [
        row('119', 'hr-1-119', 30),
        row('119', 'hr-2-119', 24),
        row('119', 'hr-3-119', 12),
        row('119', 'hr-4-119', 11),
      ],
      12,
    );
    expect(entry).toEqual({
      congress: '119',
      scope: 'federal:bills:119',
      partialBills: 4,
      overdue: [
        { slug: 'hr-1-119', runsSinceCreated: 30 },
        { slug: 'hr-2-119', runsSinceCreated: 24 },
        { slug: 'hr-3-119', runsSinceCreated: 12 },
      ],
      overdueAtWarn: 3,
      overdueAtFail: 2,
      maxRunsSinceCreated: 30,
    });
  });

  it('lists at most 20 overdue bills but counts them all', () => {
    const rows = Array.from({ length: 25 }, (_, index) => row('119', `hr-${index}-119`, 40));
    const [entry] = groupFederalDetailPending(rows, 12);
    expect(entry?.overdue).toHaveLength(FEDERAL_DETAIL_PENDING_LIST_LIMIT);
    expect(entry?.overdueAtWarn).toBe(25);
  });

  it('one entry per congress', () => {
    expect(
      groupFederalDetailPending([row('119', 'a', 1), row('120', 'b', 0)], 12).map(
        (entry) => entry.scope,
      ),
    ).toEqual(['federal:bills:119', 'federal:bills:120']);
  });
});
