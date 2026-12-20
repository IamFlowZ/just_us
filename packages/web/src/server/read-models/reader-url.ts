/**
 * Stored URLs a page links readers to (bills.source_url, bill_versions.links). Only absolute
 * http(s) URLs may reach a page: a stored `javascript:` or `data:` value, or a relative one, is data
 * drift and stops the build at the read boundary (M2-07 review), so the page model never filters.
 */
import { type StoredValueLocation, WebStoredDataInvalidError } from '../errors.js';

const READER_URL_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

/** True for an absolute http(s) URL. `javascript:`, `data:`, relative and unparsable URLs are not. */
export function isReaderUrl(url: string): boolean {
  return URL.canParse(url) && READER_URL_PROTOCOLS.has(new URL(url).protocol);
}

/** `stored` when null or an absolute http(s) URL; otherwise throws WebStoredDataInvalidError naming the row. */
export function parseNullableReaderUrl(
  stored: string | null,
  location: StoredValueLocation,
): string | null {
  if (stored !== null && !isReaderUrl(stored)) {
    throw new WebStoredDataInvalidError(location, 'not an absolute http(s) URL');
  }
  return stored;
}
