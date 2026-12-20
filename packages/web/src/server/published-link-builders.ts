/**
 * Link gating for page models (M2-06 §3.2, M2-07 §3.6): a link to another page family renders only
 * once that family has a PAGE_TYPES row, so the dist audit never sees a dangling link and the page
 * cards can merge in any order. Page models take the builders as an injected dependency to stay pure.
 * The one gating mechanism for every page family: the legislator page's LinkTargets alias it.
 */
import type { PageTypeDefinition } from './page-types.js';
import { PAGE_TYPES } from './page-types.js';
import type { BillRouteKey, VoteRouteKey } from './read-models/route-keys.js';
import {
  billPath,
  isPageTypeBuilt,
  LINKABLE_PAGE_TYPES,
  legislatorPath,
  votePath,
} from './site-routes.js';

/** Each returns the page's path, or null when its page type is not built (render the text unlinked). */
export interface PublishedLinkBuilders {
  readonly legislatorHref: (slug: string) => string | null;
  readonly billHref: (key: BillRouteKey) => string | null;
  readonly voteHref: (key: VoteRouteKey) => string | null;
}

/** The builders for the current PAGE_TYPES (`pageTypes` exists for tests). Paths throw on invalid keys. */
export function publishedLinkBuilders(
  pageTypes: Readonly<Record<string, PageTypeDefinition>> = PAGE_TYPES,
): PublishedLinkBuilders {
  const legislatorsBuilt = isPageTypeBuilt(LINKABLE_PAGE_TYPES.legislator, pageTypes);
  const billsBuilt = isPageTypeBuilt(LINKABLE_PAGE_TYPES.bill, pageTypes);
  const votesBuilt = isPageTypeBuilt(LINKABLE_PAGE_TYPES.vote, pageTypes);
  return {
    legislatorHref: (slug) => (legislatorsBuilt ? legislatorPath(slug) : null),
    billHref: (key) => (billsBuilt ? billPath(key) : null),
    voteHref: (key) => (votesBuilt ? votePath(key) : null),
  };
}
