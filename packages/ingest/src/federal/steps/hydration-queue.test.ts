import { describe, expect, it } from 'vitest';
import {
  DATE_ONLY_DAY_END_MS,
  EDGE_CACHE_SLACK_MS,
  type HydrationCandidate,
  type HydrationCandidateRow,
  isBillRefreshDue,
  mergeHydrationQueue,
  orderHydrationCandidates,
  TEXT_MISSING_LOOKBACK_DAYS,
  TEXT_MISSING_RECHECK_AFTER_MS,
} from './hydration-queue.js';

const key = (number: number) => ({ congress: 119, type: 'hr', number }) as const;

describe('constants', () => {
  it('pins the queue timing', () => {
    expect(TEXT_MISSING_RECHECK_AFTER_MS).toBe(259_200_000);
    expect(TEXT_MISSING_LOOKBACK_DAYS).toBe(60);
    expect(DATE_ONLY_DAY_END_MS).toBe(104_400_000);
    expect(EDGE_CACHE_SLACK_MS).toBe(1_800_000);
  });
});

describe('isBillRefreshDue', () => {
  const boundary = Date.parse('2026-09-26T00:00:00Z') + DATE_ONLY_DAY_END_MS + EDGE_CACHE_SLACK_MS;
  it('is due when fetched up to the end of the listed day plus the cache slack', () => {
    expect(
      isBillRefreshDue({ listedUpdateDate: '2026-09-26', detailFetchedAt: new Date(boundary - 1) }),
    ).toBe(true);
    expect(
      isBillRefreshDue({ listedUpdateDate: '2026-09-26', detailFetchedAt: new Date(boundary) }),
    ).toBe(true);
  });
  it('is not due when fetched after that', () => {
    expect(
      isBillRefreshDue({ listedUpdateDate: '2026-09-26', detailFetchedAt: new Date(boundary + 1) }),
    ).toBe(false);
  });
});

describe('mergeHydrationQueue', () => {
  const candidates: readonly HydrationCandidate[] = [
    { key: key(1), tier: 'vote-linked' },
    { key: key(2), tier: 'sponsored' },
    { key: key(3), tier: 'cosponsored' },
  ];
  it('puts feed-updated partials first, dedupes, and cuts to the budget', () => {
    expect(
      mergeHydrationQueue({ feedUpdatedPartials: [key(3), key(9)], candidates, budget: 3 }),
    ).toEqual([
      { key: key(3), tier: 'feed-updated' },
      { key: key(9), tier: 'feed-updated' },
      { key: key(1), tier: 'vote-linked' },
    ]);
  });
  it('takes everything with an infinite budget, nothing with zero', () => {
    expect(
      mergeHydrationQueue({
        feedUpdatedPartials: [],
        candidates,
        budget: Number.POSITIVE_INFINITY,
      }),
    ).toHaveLength(3);
    expect(mergeHydrationQueue({ feedUpdatedPartials: [key(9)], candidates, budget: 0 })).toEqual(
      [],
    );
  });
});

describe('orderHydrationCandidates', () => {
  const now = new Date('2026-09-26T12:00:00Z');
  const row = (
    number: number,
    overrides: Partial<HydrationCandidateRow> = {},
  ): HydrationCandidateRow => ({
    sourceId: `119-hr-${number}`,
    key: key(number),
    detailFetchedAt: null,
    introducedOn: '2026-09-01',
    latestActionOn: null,
    hasVote: false,
    hasPrimarySponsor: false,
    hasVersion: false,
    ...overrides,
  });

  it('orders partial bills by vote, primary sponsor, latest action (undated last), then source id', () => {
    const ordered = orderHydrationCandidates(
      [
        row(1, { latestActionOn: '2026-01-01' }),
        row(2, { hasPrimarySponsor: true, latestActionOn: '2026-02-01' }),
        row(3, { hasVote: true }),
        row(4, { hasPrimarySponsor: true, latestActionOn: '2026-03-01' }),
        row(5),
        row(10),
      ],
      { today: '2026-09-26', now, limit: 10 },
    );
    expect(ordered.map((candidate) => `${candidate.tier}:${candidate.key.number}`)).toEqual([
      'vote-linked:3',
      'sponsored:4',
      'sponsored:2',
      'cosponsored:1',
      'cosponsored:10',
      'cosponsored:5',
    ]);
  });

  it('re-checks hydrated bills only without text, recently introduced, and not fetched lately', () => {
    const fourDaysAgo = new Date(now.getTime() - 4 * 86_400_000);
    const ordered = orderHydrationCandidates(
      [
        row(1, { detailFetchedAt: fourDaysAgo }),
        row(2, { detailFetchedAt: fourDaysAgo, hasVersion: true }),
        row(3, { detailFetchedAt: fourDaysAgo, introducedOn: '2026-06-01' }),
        row(4, { detailFetchedAt: new Date(now.getTime() - 86_400_000) }),
        row(5, { detailFetchedAt: fourDaysAgo, introducedOn: null }),
      ],
      { today: '2026-09-26', now, limit: 10 },
    );
    expect(ordered).toEqual([{ key: key(1), tier: 'text-missing' }]);
  });

  it('respects the limit', () => {
    expect(
      orderHydrationCandidates([row(1), row(2)], { today: '2026-09-26', now, limit: 1 }),
    ).toHaveLength(1);
    expect(orderHydrationCandidates([row(1)], { today: '2026-09-26', now, limit: 0 })).toEqual([]);
  });
});
