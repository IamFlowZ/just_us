import type { VotePageView } from '../read-models/vote-page-view.js';

/** 'senate_gov 119-2-00009': the vote's stored natural key (source, source_id), for error locations. */
export function describeVote(view: VotePageView): string {
  return `${view.source} ${view.routeKey.sourceId}`;
}
