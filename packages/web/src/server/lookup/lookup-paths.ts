/** The two URLs of the address lookup. Neither ever carries input: the address travels in a POST body. */

/** The static form page (prerendered). */
export const LOOKUP_FORM_PATH = '/lookup' as const;

/** The on-demand result route; accepts POST only, and redirects anything else to the form. */
export const LOOKUP_RESULTS_PATH = '/lookup/results' as const;
