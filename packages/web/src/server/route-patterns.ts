/**
 * The URL shapes of the detail pages, as constants with no imports: `page-types.ts` (whose
 * PAGE_TYPES rows need the built-path patterns) and `site-routes.ts` (whose isPageTypeBuilt reads
 * PAGE_TYPES) both import this file instead of each other. Hierarchical routes (M2-05 Q1):
 * `/legislators/<slug>`, `/bills/<us|in>/<session>/<type>/<number>`,
 * `/votes/us/<congress>/<session>/<chamber>/<roll call>`, `/votes/in/<session>/<chamber>/<roll call>`.
 */

/** A legislator or bill slug: lower-case words joined by single hyphens ('andre-carson'). */
export const SLUG_PATTERN_SOURCE = '[a-z0-9]+(?:-[a-z0-9]+)*';

/** A legislative session identifier as stored ('119', '2026', '2018ss1'). */
export const SESSION_IDENTIFIER_PATTERN_SOURCE = '[a-z0-9]+';

/** A bill type as stored ('hr', 'hb', 'sjr'). */
export const BILL_TYPE_PATTERN_SOURCE = '[a-z]+';

/** Built file of a legislator page, relative to dist/client. */
export const LEGISLATOR_BUILT_PATH_PATTERN = /^legislators\/[a-z0-9]+(?:-[a-z0-9]+)*\/index\.html$/;

/** Built file of the legislators index, relative to dist/client (M2-15). */
export const LEGISLATOR_INDEX_BUILT_PATH_PATTERN = /^legislators\/index\.html$/;

/** Built file of the methodology page, relative to dist/client (M2-03). */
export const METHODOLOGY_BUILT_PATH_PATTERN = /^methodology\/index\.html$/;

/**
 * Built files of the policy documents under the methodology page (M2-03 fill): the contributor
 * license agreement and the trademark policy. page-types.test.ts proves it matches exactly the
 * paths of POLICY_DOCUMENTS.
 */
export const POLICY_DOCUMENT_BUILT_PATH_PATTERN =
  /^methodology\/(?:contributor-license-agreement|trademark-policy)\/index\.html$/;

/** Built file of a bill page, relative to dist/client (M2-07 §3.2). */
export const BILL_BUILT_PATH_PATTERN =
  /^bills\/(?:us|in)\/[a-z0-9]+\/[a-z]+\/[1-9]\d*\/index\.html$/;

/** Built file of a roll-call page, relative to dist/client (M2-08 §3.1). */
export const VOTE_BUILT_PATH_PATTERN =
  /^votes\/(?:us\/\d+\/[12]\/(?:house|senate)\/\d+|in\/[a-z0-9]+\/(?:house|senate)\/(?:\d+|h-[0-9a-f]{16}))\/index\.html$/;
