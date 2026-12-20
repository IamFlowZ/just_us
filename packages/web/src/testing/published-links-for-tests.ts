/** Link gates for page-model tests: every family built, or none (M2-06 §3.2 link gating). */
import { PAGE_TYPES } from '../server/page-types.js';
import {
  type PublishedLinkBuilders,
  publishedLinkBuilders,
} from '../server/published-link-builders.js';

/** Legislator, bill and vote pages all built: every name links. */
export const ALL_PAGE_TYPES_BUILT: PublishedLinkBuilders = publishedLinkBuilders({
  ...PAGE_TYPES,
  legislator: PAGE_TYPES.home,
  bill: PAGE_TYPES.home,
  vote: PAGE_TYPES.home,
});

/** No detail page built: every name is plain text. */
export const NO_PAGE_TYPES_BUILT: PublishedLinkBuilders = publishedLinkBuilders({});
