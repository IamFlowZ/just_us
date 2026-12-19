/**
 * The whole site's page data from one snapshot: the three reads in one `repeatable read, read only`
 * transaction, so every link a page makes resolves to a page the same build emits (link closure).
 */
import type { DatabaseExecutor } from '@just-us/db';
import type { BillPageView } from './bill-page-view.js';
import { assertLegislatorPageLimits, type LegislatorPageLimits } from './legislator-page-limits.js';
import type { LegislatorPageView } from './legislator-page-view.js';
import { ALL_PAGES } from './page-selection.js';
import { readBillPages } from './read-bill-pages.js';
import { readLegislatorPages } from './read-legislator-pages.js';
import { readVotePages } from './read-vote-pages.js';
import type { VotePageView } from './vote-page-view.js';

export interface SitePages {
  readonly legislators: readonly LegislatorPageView[];
  readonly bills: readonly BillPageView[];
  readonly votes: readonly VotePageView[];
}

/**
 * The three reads in one `repeatable read, read only` transaction. Call it with a root database, not
 * inside a transaction: nested, Drizzle opens a savepoint and the isolation setting has no effect.
 * 12 selects plus begin and commit, whatever the data size. A read-only transaction at repeatable
 * read never fails to serialise.
 */
export async function readSitePages(
  database: DatabaseExecutor,
  limits: LegislatorPageLimits,
): Promise<SitePages> {
  assertLegislatorPageLimits(limits);
  return database.transaction(
    async (snapshot) => {
      const legislators = await readLegislatorPages(snapshot, limits, ALL_PAGES);
      const bills = await readBillPages(snapshot, ALL_PAGES);
      const votes = await readVotePages(snapshot, ALL_PAGES);
      return Object.freeze({ legislators, bills, votes });
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
