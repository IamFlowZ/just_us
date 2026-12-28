/**
 * The vote route's getStaticPaths (M2-08 §5.1): one page per live roll call in M2-05's snapshot,
 * each path checked distinct and each page model built before Astro writes anything, so bad stored
 * data stops the build naming the vote and an error code (the route wraps this in
 * withErrorCodeAsync, as M2-06's does).
 */
import { isJustUsError } from '@just-us/shared';
import { WebStoredDataInvalidError } from '../errors.js';
import type { PublishedLinkBuilders } from '../published-link-builders.js';
import type { VotePageView } from '../read-models/vote-page-view.js';
import {
  assertDistinctRoutePaths,
  describeVoteRouteKey,
  LINKABLE_PAGE_TYPES,
  toVoteRouteParameters,
  votePath,
} from '../site-routes.js';
import { describeVote } from './vote-key.js';
import { toVotePageModel, type VotePageModel } from './vote-page-model.js';

export interface VoteStaticPath {
  readonly params: { readonly vote: string };
  readonly props: { readonly model: VotePageModel; readonly canonicalPath: `/votes/${string}` };
}

/**
 * The model of one vote. A project error passes through (each names its stored location); anything
 * else (a malformed date's RangeError) becomes WebStoredDataInvalidError naming the vote.
 */
function buildModel(view: VotePageView, links: PublishedLinkBuilders): VotePageModel {
  try {
    return toVotePageModel(view, links);
  } catch (error) {
    if (isJustUsError(error)) {
      throw error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new WebStoredDataInvalidError(
      { table: 'votes', naturalKey: describeVote(view), column: 'row' },
      `the vote page cannot be built: ${reason}`,
      error,
    );
  }
}

/** Throws WebRouteKeyInvalidError on an impossible key or two votes on one path, WebStoredDataInvalidError on bad data. */
export function toVoteStaticPaths(
  votes: readonly VotePageView[],
  links: PublishedLinkBuilders,
): readonly VoteStaticPath[] {
  assertDistinctRoutePaths(
    LINKABLE_PAGE_TYPES.vote,
    votes.map((view) => ({
      path: votePath(view.routeKey),
      describe: describeVoteRouteKey(view.routeKey),
    })),
  );
  return votes.map((view) => ({
    params: toVoteRouteParameters(view.routeKey),
    props: { model: buildModel(view, links), canonicalPath: votePath(view.routeKey) },
  }));
}
