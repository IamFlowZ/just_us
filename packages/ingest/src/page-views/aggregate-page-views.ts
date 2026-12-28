/** Folds the lines of one rolled access-log file into counts (M2-25 §3.4). Pure: no I/O of its own. */
import { parseAccessLogLine } from './access-log-line.js';
import { type PageViewKey, toPageViewKey } from './page-view-key.js';
import type { OwnHosts } from './referrer-host.js';

/** One `page_views_daily` increment. */
export interface PageViewCount extends PageViewKey {
  readonly viewCount: number;
}

/** What one file holds. */
export interface FileAggregate {
  /** Non-empty lines. */
  readonly lineCount: number;
  readonly malformedCount: number;
  /** HEAD requests and requests whose client left before any response. */
  readonly notCounted: number;
  /** Sorted by key, so concurrent upserts lock rows in one order. */
  readonly counts: readonly PageViewCount[];
}

/** One torn last line is normal after a crash; more than 1% unreadable means the format changed. */
export const MAX_MALFORMED_SHARE = 0.01;

/**
 * Referring hosts kept per file, the most frequent first. Without a cap, one bot sending random
 * Referers could add hundreds of thousands of permanent rows.
 */
export const MAX_REFERRER_HOSTS_PER_FILE = 200;

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

function comparePageViewKeys(left: PageViewKey, right: PageViewKey): number {
  return (
    compareCodeUnits(left.day, right.day) ||
    compareCodeUnits(left.pageType, right.pageType) ||
    compareCodeUnits(left.pagePath, right.pagePath) ||
    compareCodeUnits(left.statusClass, right.statusClass) ||
    compareCodeUnits(left.referrerHost, right.referrerHost)
  );
}

/** Local to one aggregation: counts by key. Never leaves this module. */
type CountsByKey = Map<string, PageViewCount>;

function addTo(counts: CountsByKey, view: PageViewCount): void {
  const id = JSON.stringify([
    view.day,
    view.pageType,
    view.pagePath,
    view.statusClass,
    view.referrerHost,
  ]);
  const viewCount = (counts.get(id)?.viewCount ?? 0) + view.viewCount;
  counts.set(id, { ...view, viewCount });
}

/** Moves the views of every host beyond the {@link MAX_REFERRER_HOSTS_PER_FILE} most frequent under ''. */
function capReferrerHosts(counts: readonly PageViewCount[]): readonly PageViewCount[] {
  const viewsByHost = new Map<string, number>();
  for (const { referrerHost, viewCount } of counts) {
    if (referrerHost !== '') {
      viewsByHost.set(referrerHost, (viewsByHost.get(referrerHost) ?? 0) + viewCount);
    }
  }
  if (viewsByHost.size <= MAX_REFERRER_HOSTS_PER_FILE) {
    return counts;
  }
  const kept = new Set(
    [...viewsByHost]
      .toSorted(
        ([leftHost, leftViews], [rightHost, rightViews]) =>
          rightViews - leftViews || compareCodeUnits(leftHost, rightHost),
      )
      .slice(0, MAX_REFERRER_HOSTS_PER_FILE)
      .map(([host]) => host),
  );
  const capped: CountsByKey = new Map();
  for (const count of counts) {
    addTo(capped, kept.has(count.referrerHost) ? count : { ...count, referrerHost: '' });
  }
  return [...capped.values()];
}

/** Counts the lines of one file. `ownHosts`: this site's hosts, whose referrers count as none. */
export async function aggregatePageViews(
  lines: AsyncIterable<string>,
  ownHosts: OwnHosts,
): Promise<FileAggregate> {
  const counts: CountsByKey = new Map();
  let lineCount = 0;
  let malformedCount = 0;
  let notCounted = 0;
  for await (const line of lines) {
    if (line.trim() === '') {
      continue;
    }
    lineCount += 1;
    const parsed = parseAccessLogLine(line);
    if (!parsed.ok) {
      malformedCount += 1;
      continue;
    }
    const key = toPageViewKey(parsed.value, ownHosts);
    if (key === null) {
      notCounted += 1;
      continue;
    }
    addTo(counts, { ...key, viewCount: 1 });
  }
  return {
    lineCount,
    malformedCount,
    notCounted,
    counts: capReferrerHosts([...counts.values()]).toSorted(comparePageViewKeys),
  };
}

/** Pure: at most one unreadable line, or 1% of them. */
export function isReadableLog(
  aggregate: Pick<FileAggregate, 'lineCount' | 'malformedCount'>,
): boolean {
  return aggregate.malformedCount <= Math.max(1, aggregate.lineCount * MAX_MALFORMED_SHARE);
}
