/**
 * Source-supplied URLs a mapper refused (M2-18 U2). A refusal is a typed outcome, never thrown: the
 * field is nulled (or the link dropped, or the next candidate used) and the run counts it as
 * `rejectedUrls`. Logs carry the field, reason, scheme and host only, never the URL itself.
 */
import {
  type HttpUrlRejection,
  type Logger,
  parseOptionalHttpUrl,
  type Result,
} from '@just-us/shared';

/** Every stored URL field a source supplies (fields we build from constants are not validated). */
export const URL_FIELDS = [
  'bill.source_url',
  'bill_version.links.url',
  'legislator.image_url',
  'legislator.website_url',
  'legislator.source_url',
  'vote.source_url',
] as const;
/** One of {@link URL_FIELDS}. */
export type UrlField = (typeof URL_FIELDS)[number];

/** A typed outcome, never thrown: the field is nulled (or the link dropped) and the run counts it. */
export interface RejectedUrl extends HttpUrlRejection {
  readonly field: UrlField;
}

/** The warn line of one refused URL. */
export const REJECTED_URL_LOG_MESSAGE = 'Source URL rejected: not http(s) with a domain host';

/** Pure: a rejection tagged with the field it came from. */
export function toRejectedUrl(field: UrlField, rejection: HttpUrlRejection): RejectedUrl {
  return Object.freeze({ field, ...rejection });
}

/** The outcome of checking one optional URL: the value to store and the rejection, if any. */
export interface CheckedUrl {
  readonly url: string | null;
  readonly rejected: readonly RejectedUrl[];
}

/** Pure: `parseOptionalHttpUrl` with the field attached; a refused value becomes null. */
export function checkOptionalUrl(field: UrlField, value: string | null | undefined): CheckedUrl {
  const parsed: Result<string | null, HttpUrlRejection> = parseOptionalHttpUrl(value);
  return parsed.ok
    ? { url: parsed.value, rejected: [] }
    : { url: null, rejected: [toRejectedUrl(field, parsed.error)] };
}

/**
 * Pure: the first acceptable candidate (in order) and the rejections met before it. Absent
 * candidates are skipped without a rejection. A refused candidate after the chosen one is not
 * reported: it never would have been stored.
 */
export function firstAcceptedUrl(
  field: UrlField,
  candidates: readonly (string | null | undefined)[],
): CheckedUrl {
  const rejected: RejectedUrl[] = [];
  for (const candidate of candidates) {
    const checked = checkOptionalUrl(field, candidate);
    if (checked.url !== null) {
      return { url: checked.url, rejected };
    }
    rejected.push(...checked.rejected);
  }
  return { url: null, rejected };
}

/** One warn line per rejection: { key, field, reason, scheme, host }. Never the URL itself. */
export function logRejectedUrls(
  logger: Logger,
  key: string,
  rejected: readonly RejectedUrl[],
): void {
  for (const entry of rejected) {
    logger.warn(
      { key, field: entry.field, reason: entry.reason, scheme: entry.scheme, host: entry.host },
      REJECTED_URL_LOG_MESSAGE,
    );
  }
}
