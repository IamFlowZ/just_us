import type { DatabaseExecutor } from '@just-us/db';
import { assembleBillPageViews } from './assemble-bill-page-views.js';
import type { BillPageView } from './bill-page-view.js';
import { ALL_PAGES, type PageSelection } from './page-selection.js';
import { queryBillPageRows } from './query-bill-page-rows.js';

/**
 * Every row of `bills` (no filter: bills are never removed), ordered by level, session, type,
 * number, slug, or only the selected slugs. Six queries regardless of how many bills.
 */
export async function readBillPages(
  executor: DatabaseExecutor,
  selection: PageSelection<string> = ALL_PAGES,
): Promise<readonly BillPageView[]> {
  return assembleBillPageViews(await queryBillPageRows(executor, selection));
}
