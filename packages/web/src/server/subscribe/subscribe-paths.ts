/** The digest sign-up's URLs. An address never travels in one; a token does, only in the two link pages. */
import type { LinkToken, UnsubscribeToken } from '@just-us/mail';

/** The form's action. It has no page of its own: the form is on the lookup results page. */
export const SUBSCRIBE_PATH = '/subscribe' as const;
const CONFIRM_PATH_PREFIX = '/subscribe/confirm/' as const;
const UNSUBSCRIBE_PATH_PREFIX = '/unsubscribe/' as const;

/** What happens to an email address, on the methodology page. */
export const EMAIL_DIGEST_PRIVACY_PATH = '/methodology#email-digest' as const;

/** Both links hold a token: they go into the mail and nowhere else. `siteOrigin` has no trailing slash. */
export function confirmLinkUrl(siteOrigin: string, token: LinkToken): URL {
  return new URL(`${CONFIRM_PATH_PREFIX}${token.reveal()}`, siteOrigin);
}

export function unsubscribeLinkUrl(siteOrigin: string, token: UnsubscribeToken): URL {
  return new URL(`${UNSUBSCRIBE_PATH_PREFIX}${token.reveal()}`, siteOrigin);
}
