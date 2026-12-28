/**
 * Which referring hostnames may be stored (M2-25 §3.3). The Referer is text a visitor controls, so a
 * host that could spell an address, a ZIP code, an IP or a key is refused before it reaches the database.
 */

const MAX_HOST_LENGTH = 60;
const MAX_LABEL_LENGTH = 30;
/** A label this long that mixes letters and digits looks like a key or token. */
const MIN_KEY_LIKE_LENGTH = 16;
const LABEL = /^[a-z0-9-]+$/;
const LAST_LABEL = /^[a-z]/;
const FIVE_DIGITS_IN_A_ROW = /\d{5}/;
const HOUSE_NUMBER_PREFIX = /^\d+-/;
/** `203.0.113.7.nip.io`, `ec2-203-0-113-7.compute.example`: names that carry somebody's IP address. */
const EMBEDDED_IPV4 = /\d{1,3}(?:[.-]\d{1,3}){3}/;
const PORT_SUFFIX = /:\d+$/;
const WWW_PREFIX = 'www.';

/** This site's own lower-case hostnames, whose referrers are internal clicks. */
export type OwnHosts = ReadonlySet<string>;

function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(PORT_SUFFIX, '');
}

/**
 * Pure: the site's own hosts from its addresses (SITE_ADDRESS, WWW_SITE_ADDRESS): each one with and
 * without `www.`. Empty addresses are skipped.
 */
export function buildOwnHosts(siteAddresses: readonly string[]): OwnHosts {
  return new Set(
    siteAddresses
      .map(normalizeHost)
      .filter((host) => host !== '')
      .map((host) => (host.startsWith(WWW_PREFIX) ? host.slice(WWW_PREFIX.length) : host))
      .flatMap((host) => [host, `${WWW_PREFIX}${host}`]),
  );
}

function isStorableLabel(label: string): boolean {
  const looksLikeKey =
    label.length >= MIN_KEY_LIKE_LENGTH && /[a-z]/.test(label) && /\d/.test(label);
  return (
    LABEL.test(label) &&
    label.length <= MAX_LABEL_LENGTH &&
    !FIVE_DIGITS_IN_A_ROW.test(label) &&
    !HOUSE_NUMBER_PREFIX.test(label) &&
    !looksLikeKey
  );
}

/**
 * Pure. The lower-cased hostname without a port, or '' when it may not be stored or is one of
 * `ownHosts`: the site sends `Referrer-Policy: same-origin` (M2-30), so every internal click names us.
 */
export function toStoredReferrerHost(raw: string, ownHosts: OwnHosts): string {
  const host = normalizeHost(raw);
  if (host.length > MAX_HOST_LENGTH || ownHosts.has(host) || EMBEDDED_IPV4.test(host)) {
    return '';
  }
  const labels = host.split('.');
  const lastLabel = labels.at(-1) ?? '';
  return labels.length > 1 && LAST_LABEL.test(lastLabel) && labels.every(isStorableLabel)
    ? host
    : '';
}
