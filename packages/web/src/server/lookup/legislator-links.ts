/**
 * The lookup's one import point for M2-05's route helpers. Kept as its own module (not inlined) so
 * the lookup tests can mock the link state in either direction.
 */
export {
  isPageTypeBuilt,
  LINKABLE_PAGE_TYPES,
  type LinkablePageType,
  legislatorPath,
} from '../site-routes.js';
