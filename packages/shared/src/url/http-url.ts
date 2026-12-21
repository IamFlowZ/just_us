/**
 * Source-supplied URLs we store (M2-18 U2): absolute http(s) with a domain host, nothing else.
 * zod's own `z.url()` accepts `javascript:`, `data:`, `mailto:` and `ftp:` (research Q3), and a link
 * we print on a page must never be one of those, so mappers check every stored URL with this.
 */
import { z } from 'zod';
import { err, ok, type Result } from '../result.js';

/** The schemes a stored URL may have. */
export const HTTP_URL_SCHEMES = ['http', 'https'] as const;
/** One of {@link HTTP_URL_SCHEMES}. */
export type HttpUrlScheme = (typeof HTTP_URL_SCHEMES)[number];

/** Why a value was refused. */
export const HTTP_URL_REJECTION_REASONS = ['not-a-url', 'scheme', 'host', 'glued-urls'] as const;
/** One of {@link HTTP_URL_REJECTION_REASONS}. */
export type HttpUrlRejectionReason = (typeof HTTP_URL_REJECTION_REASONS)[number];

/** Why a value was refused. Scheme and host only: never the path, query, or fragment. */
export interface HttpUrlRejection {
  readonly reason: HttpUrlRejectionReason;
  /** Lower-case scheme without ':' ('javascript', 'ftp'); null when the value does not parse. */
  readonly scheme: string | null;
  /** Hostname; null when there is none or the value does not parse. */
  readonly host: string | null;
}

const SCHEME_SEPARATOR = '://';
const IPV4_HOST_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;
/** A domain has at least two labels; the last one is not all digits. */
const DOMAIN_HOST_PATTERN = /^(?:[a-z0-9-]+\.)+[a-z0-9-]*[a-z-][a-z0-9-]*\.?$/i;

function isHttpScheme(scheme: string): scheme is HttpUrlScheme {
  return (HTTP_URL_SCHEMES as readonly string[]).includes(scheme);
}

function isDomainHost(host: string): boolean {
  // An IPv6 literal keeps its brackets in `hostname`; an IPv4 literal is all digits and dots.
  return !host.startsWith('[') && !IPV4_HOST_PATTERN.test(host) && DOMAIN_HOST_PATTERN.test(host);
}

function rejection(
  reason: HttpUrlRejectionReason,
  scheme: string | null,
  host: string | null,
): HttpUrlRejection {
  return Object.freeze({ reason, scheme, host: host === '' ? null : host });
}

/**
 * Result-style check: ok(trimmed value) or err(rejection). Whitespace is trimmed; the value is
 * otherwise kept as given, so stored values do not change. Rejects:
 * - anything that does not parse as an absolute URL ('not-a-url');
 * - a scheme other than http/https ('scheme');
 * - a missing, IP-literal or single-label host, or any userinfo (`user:pass@`) ('host');
 * - two URLs glued together ('glued-urls'): a second '://' anywhere before the first '?' or '#'.
 *   That includes a '://' inside the path, so archive-style links such as
 *   'https://web.archive.org/web/2026/https://iga.in.gov/…' are refused on purpose; a '://' in the
 *   query or fragment is an ordinary parameter value. The URL parser accepts glued values (the first
 *   host gains an empty port: 'https://site.orghttps://www.site.org/s46').
 * Pure.
 */
export function parseHttpUrl(value: string): Result<string, HttpUrlRejection> {
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return err(rejection('not-a-url', null, null));
  }
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  const host = parsed.hostname.toLowerCase();
  if (!isHttpScheme(scheme)) {
    return err(rejection('scheme', scheme, host));
  }
  // Userinfo ('https://user:pass@host/') never belongs in a stored public link, and it is the classic
  // way to make a URL read as one host while pointing at another.
  if (!isDomainHost(host) || parsed.username !== '' || parsed.password !== '') {
    return err(rejection('host', scheme, host));
  }
  // Only the scheme, authority and path can be glued: a '://' inside the query or fragment
  // ('…/r?to=https://other.org') is an ordinary parameter value.
  const beforeQuery = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
  if (beforeQuery.indexOf(SCHEME_SEPARATOR) !== beforeQuery.lastIndexOf(SCHEME_SEPARATOR)) {
    return err(rejection('glued-urls', scheme, host));
  }
  return ok(trimmed);
}

/** null, undefined, or blank → ok(null), with no rejection (an absent link is not a bad link). */
export function parseOptionalHttpUrl(
  value: string | null | undefined,
): Result<string | null, HttpUrlRejection> {
  if (value === null || value === undefined || value.trim().length === 0) {
    return ok(null);
  }
  return parseHttpUrl(value);
}

/**
 * An absolute http(s) URL with a domain hostname, as a zod schema (output: the trimmed value). The
 * issue message names the reason, scheme and host only.
 */
export const httpUrlSchema: z.ZodType<string> = z.string().transform((value, context) => {
  const parsed = parseHttpUrl(value);
  if (parsed.ok) {
    return parsed.value;
  }
  const { reason, scheme, host } = parsed.error;
  context.addIssue({
    code: 'custom',
    message: `not an http(s) URL with a domain host (${reason}; ${scheme ?? '-'}://${host ?? '-'})`,
  });
  return z.NEVER;
});
