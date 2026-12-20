import type { DatabaseExecutor } from '@just-us/db';
import { assembleVotePageViews } from './assemble-vote-page-views.js';
import { ALL_PAGES, type PageSelection } from './page-selection.js';
import { queryVotePageRows } from './query-vote-page-rows.js';
import type { VoteSourceKey } from './route-keys.js';
import type { VotePageView } from './vote-page-view.js';

/**
 * Every live vote (notRemoved), ordered by level, session, chamber, congress session, roll call,
 * source id, or only the selected (source, source_id) keys. Two queries regardless of how many votes.
 */
export async function readVotePages(
  executor: DatabaseExecutor,
  selection: PageSelection<VoteSourceKey> = ALL_PAGES,
): Promise<readonly VotePageView[]> {
  return assembleVotePageViews(await queryVotePageRows(executor, selection));
}
