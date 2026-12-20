/**
 * Links from the bill page to the other page families, gated by whether that family is built
 * (M2-07 §3.6; M2-05's site-routes). A link to an unbuilt family would fail the dist audit, so it
 * becomes plain text until the family's card adds its PAGE_TYPES row. Injected into the page model
 * so the model stays pure.
 */
import type { PageTypeDefinition } from '../page-types.js';
import { PAGE_TYPES } from '../page-types.js';
import type { VoteRouteKey } from '../read-models/route-keys.js';
import { isPageTypeBuilt, LINKABLE_PAGE_TYPES, legislatorPath, votePath } from '../site-routes.js';

export interface PublishedLinkBuilders {
  /** legislatorPath(slug) when legislator pages are built, else null. */
  readonly legislatorHref: (slug: string) => string | null;
  /** votePath(key) when vote pages are built, else null. */
  readonly voteHref: (key: VoteRouteKey) => string | null;
}

/** From isPageTypeBuilt and site-routes' path functions. `pageTypes` exists for tests. */
export function publishedLinkBuilders(
  pageTypes: Readonly<Record<string, PageTypeDefinition>> = PAGE_TYPES,
): PublishedLinkBuilders {
  const legislatorsBuilt = isPageTypeBuilt(LINKABLE_PAGE_TYPES.legislator, pageTypes);
  const votesBuilt = isPageTypeBuilt(LINKABLE_PAGE_TYPES.vote, pageTypes);
  return {
    legislatorHref: (slug) => (legislatorsBuilt ? legislatorPath(slug) : null),
    voteHref: (key) => (votesBuilt ? votePath(key) : null),
  };
}
