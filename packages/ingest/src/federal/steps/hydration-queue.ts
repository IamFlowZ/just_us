/** The hydration queue: tiers, the refresh rule for date-only feed dates, and merging. Pure. */
import { type BillKey, billSourceId } from '../bill-types.js';
import { compareCodeUnits } from '../compare.js';
import { addCalendarDays, utcMidnight } from '../eastern-time.js';

/** Queue tiers, in priority order. `text-missing` re-checks hydrated bills whose text is not out yet. */
export const HYDRATION_TIERS = [
  'feed-updated',
  'vote-linked',
  'sponsored',
  'cosponsored',
  'text-missing',
] as const;
/** One of {@link HYDRATION_TIERS}. */
export type HydrationTier = (typeof HYDRATION_TIERS)[number];

/** Re-hydrate a text-less hydrated bill at most every 3 days… */
export const TEXT_MISSING_RECHECK_AFTER_MS = 3 * 86_400_000;
/** …while it was introduced within the last 60 days (the feed ignores text-only updates). */
export const TEXT_MISSING_LOOKBACK_DAYS = 60;
/** A list-level date's day has ended everywhere in the US Eastern zone 29 hours after its 00:00 UTC. */
export const DATE_ONLY_DAY_END_MS = 29 * 3_600_000;
/** Congress.gov responses are edge-cached for 30 minutes (`cache-control: max-age=1800`). */
export const EDGE_CACHE_SLACK_MS = 30 * 60_000;

/** A bill waiting for hydration. */
export interface HydrationCandidate {
  readonly key: BillKey;
  readonly tier: HydrationTier;
}

/**
 * Due unless our detail was fetched after the listed update day ended (plus the cache slack): a
 * date-only value cannot say when during that day the bill changed.
 */
export function isBillRefreshDue(input: {
  readonly listedUpdateDate: string;
  readonly detailFetchedAt: Date;
}): boolean {
  const safeAfter =
    utcMidnight(input.listedUpdateDate).getTime() + DATE_ONLY_DAY_END_MS + EDGE_CACHE_SLACK_MS;
  return input.detailFetchedAt.getTime() <= safeAfter;
}

/**
 * Feed-updated partial bills first (feed order), then the reader's candidates in their order; each
 * key once; cut to `budget` (`Number.POSITIVE_INFINITY` = all).
 */
export function mergeHydrationQueue(input: {
  readonly feedUpdatedPartials: readonly BillKey[];
  readonly candidates: readonly HydrationCandidate[];
  readonly budget: number;
}): readonly HydrationCandidate[] {
  const seen = new Set<string>();
  const merged: HydrationCandidate[] = [];
  const all: readonly HydrationCandidate[] = [
    ...input.feedUpdatedPartials.map((key) => ({ key, tier: 'feed-updated' as const })),
    ...input.candidates,
  ];
  for (const candidate of all) {
    if (merged.length >= input.budget) {
      break;
    }
    const sourceId = billSourceId(candidate.key);
    if (!seen.has(sourceId)) {
      seen.add(sourceId);
      merged.push(candidate);
    }
  }
  return merged;
}

/** What the reader knows about one stored bill when building the queue. */
export interface HydrationCandidateRow {
  readonly sourceId: string;
  readonly key: BillKey;
  readonly detailFetchedAt: Date | null;
  readonly introducedOn: string | null;
  readonly latestActionOn: string | null;
  readonly hasVote: boolean;
  readonly hasPrimarySponsor: boolean;
  readonly hasVersion: boolean;
}

function candidateTier(row: HydrationCandidateRow): HydrationTier {
  if (row.detailFetchedAt !== null) {
    return 'text-missing';
  }
  if (row.hasVote) {
    return 'vote-linked';
  }
  return row.hasPrimarySponsor ? 'sponsored' : 'cosponsored';
}

function compareDescending(left: string | null, right: string | null): number {
  if (left === right) {
    return 0;
  }
  if (left === null) {
    return 1;
  }
  if (right === null) {
    return -1;
  }
  return left < right ? 1 : -1;
}

/**
 * The queue order of design §4.3 D.1: partial bills first; within them vote-linked, then with a
 * tracked primary sponsor; then latest action (newest first, undated last); then source id. A
 * hydrated bill qualifies only for the `text-missing` re-check: no live version, introduced within
 * the lookback, fetched longer ago than the re-check interval. Pure.
 */
export function orderHydrationCandidates(
  rows: readonly HydrationCandidateRow[],
  input: { readonly today: string; readonly now: Date; readonly limit: number },
): readonly HydrationCandidate[] {
  const introducedSince = addCalendarDays(input.today, -TEXT_MISSING_LOOKBACK_DAYS);
  const recheckBefore = input.now.getTime() - TEXT_MISSING_RECHECK_AFTER_MS;
  const eligible = rows.filter(
    (row) =>
      row.detailFetchedAt === null ||
      (!row.hasVersion &&
        row.introducedOn !== null &&
        row.introducedOn >= introducedSince &&
        row.detailFetchedAt.getTime() < recheckBefore),
  );
  const rank = (row: HydrationCandidateRow): readonly number[] => [
    row.detailFetchedAt === null ? 0 : 1,
    row.hasVote ? 0 : 1,
    row.hasPrimarySponsor ? 0 : 1,
  ];
  const ordered = eligible.toSorted((left, right) => {
    const leftRank = rank(left);
    const rightRank = rank(right);
    for (let index = 0; index < leftRank.length; index += 1) {
      const difference = (leftRank[index] ?? 0) - (rightRank[index] ?? 0);
      if (difference !== 0) {
        return difference;
      }
    }
    return (
      compareDescending(left.latestActionOn, right.latestActionOn) ||
      compareCodeUnits(left.sourceId, right.sourceId)
    );
  });
  return ordered
    .slice(0, Math.max(0, input.limit))
    .map((row) => ({ key: row.key, tier: candidateTier(row) }));
}
