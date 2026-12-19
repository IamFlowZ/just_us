/**
 * Stand-in for M2-05's `src/server/site-routes.ts` until it merges: the two route helpers the lookup
 * needs, with M2-05 §3.5's exact signatures. Every import of them in this card goes through this
 * one file, so the swap is a one-line change.
 *
 * TODO(M2-05): replace with ../site-routes.js when M2-05 merges (re-export legislatorPath and
 * isPageTypeBuilt from there, then delete the bodies below).
 */

/** The page types other pages link to (M2-05 §3.5 LINKABLE_PAGE_TYPES). */
export const LINKABLE_PAGE_TYPES = {
  legislator: 'legislator',
  bill: 'bill',
  vote: 'vote',
} as const;

/** One of {@link LINKABLE_PAGE_TYPES}. */
export type LinkablePageType = (typeof LINKABLE_PAGE_TYPES)[keyof typeof LINKABLE_PAGE_TYPES];

/** '/legislators/todd-young'. M2-05's version also validates the slug; legislator slugs are kebab-case. */
export function legislatorPath(slug: string): `/legislators/${string}` {
  return `/legislators/${slug}`;
}

/**
 * True when the page type is built (M2-05: PAGE_TYPES has a row for it). No legislator, bill or vote
 * page exists on this branch, so every name renders as plain text until M2-05 and M2-06 merge.
 */
export function isPageTypeBuilt(_pageType: LinkablePageType): boolean {
  return false;
}
