/**
 * Name normalisation shared by the voter resolver and slug assignment (design §3.9). Roll-call PDFs
 * print surnames with disambiguators ('Walker G', 'Jackson, L', 'Ford J.D.'), and the people
 * repo's `other_names` spell the same forms with punctuation variations ('Jackson, L.'), so both
 * sides are reduced to one comparable key.
 */

const COMBINING_MARKS = /\p{M}+/gu;
const DELETED_CHARACTERS = /[.'’`]/g;
const SPACE_LIKE_CHARACTERS = /[,\-‐‑–—_/]+/g;
const WHITESPACE_RUNS = /\s+/g;
const NON_SLUG_CHARACTERS = /[^a-z0-9]+/g;
const EDGE_DASHES = /^-+|-+$/g;

/**
 * NFKD, strip combining marks, lower-case, delete `. ' ’`, turn `, -` into spaces, collapse
 * whitespace. 'Walker G' → 'walker g'; 'Jackson, L.' → 'jackson l'; 'Ford J.D.' → 'ford jd';
 * 'Mr. Speaker' → 'mr speaker'; 'Reneé Pack' → 'renee pack'.
 */
export function normalizeNameKey(name: string): string {
  return name
    .normalize('NFKD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(DELETED_CHARACTERS, '')
    .replace(SPACE_LIKE_CHARACTERS, ' ')
    .replace(WHITESPACE_RUNS, ' ')
    .trim();
}

/** 'J.D. Ford' → 'jd-ford'; 'La Keisha Jackson' → 'la-keisha-jackson'; "Tim O'Brien" → 'tim-obrien'. */
export function toSlugSegment(name: string): string {
  return normalizeNameKey(name).replace(NON_SLUG_CHARACTERS, '-').replace(EDGE_DASHES, '');
}
