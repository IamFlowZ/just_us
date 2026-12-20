/**
 * Did the Census change the ZIP code? It silently corrects wrong ZIPs (CLAUDE.md, Census Geocoder
 * row), so the web page warns when the matched address carries a different ZIP from the one the
 * resident typed. This is an audited reveal site: both Secrets are revealed here, compared, and
 * dropped. Only a vocabulary word leaves, so nothing location-shaped can reach a log or a page.
 */
import type { AddressInput } from '../address-input.js';
import type { MatchedAddress } from '../census/geocoder-response-schema.js';

/** The outcomes of {@link checkZipCorrection}. */
export const ZIP_CHECKS = [
  'zip-changed',
  'zip-unchanged',
  'no-zip-entered',
  'no-zip-in-match',
] as const;

/** One of {@link ZIP_CHECKS}. */
export type ZipCheck = (typeof ZIP_CHECKS)[number];

/**
 * A five-digit group, optionally followed by a ZIP+4 extension, standing alone (not part of a longer
 * digit run). The group must follow some earlier text: the first token of an address is its house
 * number, never its ZIP, so "46204 Main St" has no ZIP.
 */
const ZIP_GROUP = /(?<=\S[\s,]*[\s,])(\d{5})(?:-\d{4})?(?![\d-])/g;

/** The last ZIP-like group of `text`, or undefined when it has none. */
function lastZipGroup(text: string): string | undefined {
  const matches = [...text.matchAll(ZIP_GROUP)];
  return matches.at(-1)?.[1];
}

/**
 * Pure. Compares the last five-digit group the resident typed (ZIP+4 allowed) with the matched
 * address's. Never throws and returns no part of either address.
 */
export function checkZipCorrection(typed: AddressInput, matched: MatchedAddress): ZipCheck {
  const typedZip = lastZipGroup(typed.reveal());
  if (typedZip === undefined) {
    return 'no-zip-entered';
  }
  const matchedZip = lastZipGroup(matched.reveal());
  if (matchedZip === undefined) {
    return 'no-zip-in-match';
  }
  return typedZip === matchedZip ? 'zip-unchanged' : 'zip-changed';
}
