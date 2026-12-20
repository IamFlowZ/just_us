import type { DatabaseExecutor } from '@just-us/db';
import { assembleLegislatorPageViews } from './assemble-legislator-page-views.js';
import {
  assertLegislatorPageLimits,
  LEGISLATOR_PAGE_LIMITS,
  type LegislatorPageLimits,
} from './legislator-page-limits.js';
import type { LegislatorPageView } from './legislator-page-view.js';
import { ALL_PAGES, type PageSelection } from './page-selection.js';
import { queryLegislatorPageRows } from './query-legislator-page-rows.js';

/**
 * Every row of `legislators` (active or not, with or without terms), ordered by slug, or only the
 * selected slugs. Never filtered by is_active, level or activity (M2-06 §4.1). Four queries
 * regardless of how many legislators.
 */
export async function readLegislatorPages(
  executor: DatabaseExecutor,
  limits: LegislatorPageLimits = LEGISLATOR_PAGE_LIMITS,
  selection: PageSelection<string> = ALL_PAGES,
): Promise<readonly LegislatorPageView[]> {
  assertLegislatorPageLimits(limits);
  return assembleLegislatorPageViews(await queryLegislatorPageRows(executor, limits, selection));
}
