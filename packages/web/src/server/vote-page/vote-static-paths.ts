/**
 * The vote route's getStaticPaths (M2-08 §5.1): one page per live roll call in M2-05's snapshot,
 * each path checked distinct before Astro writes anything.
 */
import type { VotePageView } from '../read-models/vote-page-view.js';
import {
  assertDistinctRoutePaths,
  describeVoteRouteKey,
  toVoteRouteParameters,
  votePath,
} from '../site-routes.js';

export interface VoteStaticPath {
  readonly params: { readonly vote: string };
  readonly props: { readonly view: VotePageView };
}

/** Throws WebRouteKeyInvalidError on an impossible key or two votes on one path. */
export function toVoteStaticPaths(votes: readonly VotePageView[]): readonly VoteStaticPath[] {
  assertDistinctRoutePaths(
    'vote',
    votes.map((view) => ({
      path: votePath(view.routeKey),
      describe: describeVoteRouteKey(view.routeKey),
    })),
  );
  return votes.map((view) => ({ params: toVoteRouteParameters(view.routeKey), props: { view } }));
}
