/** URL slugs for legislators. Pure. */

const COMBINING_MARKS = /\p{M}+/gu;
const NON_SLUG_CHARACTERS = /[^a-z0-9]+/g;
const EDGE_DASHES = /^-+|-+$/g;

/** NFKD, strip combining marks, lower-case, runs of anything else → '-', trimmed: 'André Carson' → 'andre-carson'. */
export function slugifyPersonName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(NON_SLUG_CHARACTERS, '-')
    .replace(EDGE_DASHES, '');
}

/**
 * URLs are permanent: an existing slug for this identity wins; otherwise the candidate if no other
 * legislator has it; otherwise `${candidate}-${bioguide lower-cased}`.
 */
export function resolveLegislatorSlug(input: {
  readonly candidate: string;
  readonly bioguideId: string;
  readonly existingSlug: string | undefined;
  readonly takenByOthers: ReadonlySet<string>;
}): string {
  if (input.existingSlug !== undefined) {
    return input.existingSlug;
  }
  if (input.candidate !== '' && !input.takenByOthers.has(input.candidate)) {
    return input.candidate;
  }
  const suffix = input.bioguideId.toLowerCase();
  return input.candidate === '' ? suffix : `${input.candidate}-${suffix}`;
}
