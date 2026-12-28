/** PAGES: the week's `page_views_daily` (M2-25), by page, status and referring site (M2-26 §4.5). */
import type { DatabaseExecutor } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  PAGE_TYPES,
  type PageType,
  STATUS_CLASSES,
  toUtcDay,
} from '../../page-views/page-view-key.js';
import type { OwnHosts } from '../../page-views/referrer-host.js';
import { countSchema, selectRows } from '../../qa/sections/sql-rows.js';
import type { CountedText, PageViewSection } from '../digest-model.js';
import { type DigestText, toPublishedPath, toReferrerHost } from '../digest-text.js';
import type { DigestWindow } from '../digest-window.js';
import { groupBy } from '../group-by.js';

const TOP_LIST_LENGTH = 10;
/** Pages looked up in the release directory: enough for a full list when some are gone. */
const MAX_PATH_CANDIDATES = 50;
/**
 * The types stored without a path: a submitted lookup has no page of its own (M2-25), and the path of a
 * digest link holds a token (M4-01). These names stand for them.
 */
const PATHS_OF_TYPES_WITHOUT_ONE: ReadonlyMap<PageType, string> = new Map([
  ['lookup_results', '/lookup/results'],
  ['subscribe', '/subscribe'],
  ['subscribe_confirm', '/subscribe/confirm'],
  ['unsubscribe', '/unsubscribe'],
]);
/** Requests that are not somebody reading a page. */
const NOT_PAGES: ReadonlySet<PageType> = new Set(['asset', 'robots', 'sitemap', 'other']);

const coverageSchema = z.object({
  days_with_data: countSchema,
  last_day_ever: z.iso.date().nullable(),
  last_day_before_end: z.iso.date().nullable(),
  is_sunday_folded: z.boolean(),
});
const countRowSchema = z.object({
  page_type: z.enum(PAGE_TYPES),
  page_path: z.string(),
  status_class: z.enum(STATUS_CLASSES),
  referrer_host: z.string(),
  view_count: countSchema,
});

/** One (page, status, referrer) summed over the week. */
export type PageViewCountRow = z.output<typeof countRowSchema>;
/** What the database says about the week. */
export interface PageViewRows {
  readonly coverage: z.output<typeof coverageSchema>;
  readonly counts: readonly PageViewCountRow[];
}

/** The week's rows, and how complete the week is. */
export async function readPageViewRows(
  executor: DatabaseExecutor,
  window: DigestWindow,
): Promise<PageViewRows> {
  const startDay = toUtcDay(new Date(window.startAt));
  const endDay = toUtcDay(new Date(window.endAt));
  // Any file rolled after Sunday ended holds Sunday's last lines. The names start with a UTC stamp, so
  // byte order is time order; the database's own collation need not be.
  const [coverage] = await selectRows(
    executor,
    sql`
      select
        (count(distinct day) filter (where day >= ${startDay}::date and day < ${endDay}::date))::int
          as days_with_data,
        to_char(max(day), 'YYYY-MM-DD') as last_day_ever,
        to_char(max(day) filter (where day < ${endDay}::date), 'YYYY-MM-DD') as last_day_before_end,
        exists (
          select 1 from page_view_log_files
          where file_name collate "C" >= ${`access-${endDay}T`}
        ) as is_sunday_folded
      from page_views_daily`,
    coverageSchema,
  );
  const counts = await selectRows(
    executor,
    sql`
      select page_type, page_path, status_class, referrer_host, sum(view_count)::int as view_count
      from page_views_daily
      where day >= ${startDay}::date and day < ${endDay}::date
      group by page_type, page_path, status_class, referrer_host
      order by page_type, page_path, status_class, referrer_host`,
    countRowSchema,
  );
  return { coverage: coverageSchema.parse(coverage), counts };
}

function totalOf(rows: readonly PageViewCountRow[]): number {
  return rows.reduce((sum, row) => sum + row.view_count, 0);
}

/** Totals by a text, largest first, then by name. */
function rank(
  rows: readonly PageViewCountRow[],
  textOf: (row: PageViewCountRow) => string,
): readonly { readonly raw: string; readonly count: number }[] {
  return [...groupBy(rows, textOf)]
    .map(([raw, group]) => ({ raw, count: totalOf(group) }))
    .toSorted((left, right) => right.count - left.count || (left.raw < right.raw ? -1 : 1));
}

function successfulPageRows(rows: PageViewRows): readonly PageViewCountRow[] {
  return rows.counts.filter((row) => row.status_class === '2xx' && !NOT_PAGES.has(row.page_type));
}

function pathOf(row: PageViewCountRow): string {
  return PATHS_OF_TYPES_WITHOUT_ONE.get(row.page_type) ?? row.page_path;
}

/** Pure. The most viewed paths, to be looked up in the current release. */
export function pagePathCandidates(rows: PageViewRows): readonly string[] {
  return rank(successfulPageRows(rows), pathOf)
    .slice(0, MAX_PATH_CANDIDATES)
    .map(({ raw }) => raw);
}

function topTexts(
  ranked: readonly { readonly raw: string; readonly count: number }[],
  toText: (raw: string) => DigestText | null,
): readonly CountedText[] {
  return ranked
    .flatMap(({ raw, count }) => {
      const text = toText(raw);
      return text === null ? [] : [{ text, count }];
    })
    .slice(0, TOP_LIST_LENGTH);
}

function countOf(texts: readonly CountedText[]): number {
  return texts.reduce((sum, { count }) => sum + count, 0);
}

/**
 * Pure. Only pages of the current release and hosts M2-25's rule accepts are printed; everything else
 * is a number. `publishedPaths` answers {@link pagePathCandidates}.
 */
export function summarizePageViews(
  rows: PageViewRows,
  publishedPaths: ReadonlySet<string>,
  ownHosts: OwnHosts,
): PageViewSection {
  const { coverage } = rows;
  if (coverage.last_day_ever === null) {
    return { kind: 'no-data' };
  }
  if (coverage.days_with_data === 0) {
    return {
      kind: 'nothing-this-week',
      lastDay: coverage.last_day_before_end,
      isSundayFolded: coverage.is_sunday_folded,
    };
  }
  const pageRows = successfulPageRows(rows);
  const printablePaths = new Set([...publishedPaths, ...PATHS_OF_TYPES_WITHOUT_ONE.values()]);
  const topPages = topTexts(rank(pageRows, pathOf), (raw) => toPublishedPath(raw, printablePaths));
  const referredRows = pageRows.filter((row) => row.referrer_host !== '');
  const topReferrers = topTexts(
    rank(referredRows, (row) => row.referrer_host),
    (raw) => toReferrerHost(raw, ownHosts),
  );
  const successfulViews = totalOf(pageRows);
  const requests = rows.counts.filter((row) => row.page_type !== 'asset');
  return {
    kind: 'views',
    daysWithData: coverage.days_with_data,
    isSundayFolded: coverage.is_sunday_folded,
    successfulViews,
    byStatusClass: STATUS_CLASSES.map((statusClass) => ({
      statusClass,
      count: totalOf(requests.filter((row) => row.status_class === statusClass)),
    })),
    topPages,
    otherPageViews: successfulViews - countOf(topPages),
    topReferrers,
    otherReferrerViews: totalOf(referredRows) - countOf(topReferrers),
    noReferrerViews: successfulViews - totalOf(referredRows),
  };
}
