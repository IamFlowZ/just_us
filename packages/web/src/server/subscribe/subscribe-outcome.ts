/** Every way a sign-up or a link request can end, as data. The response and the log line follow from it. */
import { type EmailAddressProblem, SubscriberStoreError } from '@just-us/mail';
import { WebSubscriberDatabaseUnavailableError } from '../errors.js';
import type { FormRequestRefusal } from '../forms/read-form-request.js';

export type SubscribeOutcome =
  /** DIGEST_SIGNUP_OPEN is off in this release: nothing of the request is read. */
  | { readonly kind: 'signup-closed' }
  | { readonly kind: FormRequestRefusal }
  /** A mail is on its way. */
  | { readonly kind: 'accepted' }
  /** No mail goes out, and the page must not say so: it is the page of `accepted`. */
  | { readonly kind: 'complained' | 'recipient-capped' }
  | { readonly kind: 'invalid-selection' }
  | {
      readonly kind: 'invalid-email';
      readonly reason: EmailAddressProblem;
      /** The signed field as we made it, shown again so nobody repeats the lookup. */
      readonly selectionValue: string;
    }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number }
  | { readonly kind: 'service-capped' | 'mail-off' }
  | { readonly kind: 'unavailable' | 'failed'; readonly error: unknown };

export const LINK_ACTIONS = ['confirm', 'unsubscribe'] as const;
export type LinkAction = (typeof LINK_ACTIONS)[number];

export type LinkOutcome =
  /** GET: the page with the button. Nothing was read. */
  | { readonly kind: 'button' }
  | { readonly kind: 'method-not-allowed' }
  | { readonly kind: 'confirmed' | 'already-confirmed' | 'link-not-valid' }
  | { readonly kind: 'unsubscribed' | 'already-stopped' | 'not-found' }
  | { readonly kind: 'mail-off' }
  | { readonly kind: 'unavailable' | 'failed'; readonly error: unknown };

/**
 * A driver's network code, or the SQLSTATEs of a server that is away: class 08 (connection exceptions),
 * 57P01 to 57P03 (shutting or starting up) and 53300 (too many connections).
 */
const UNAVAILABLE_DATABASE_CODE = /^(?:E[A-Z_]+|08[0-9A-Z]{3}|57P0[123]|53300)$/;

/** Pure. A database that is away is `unavailable` (503, try again); anything else is our own fault. */
export function classifySubscribeFailure(error: unknown): 'unavailable' | 'failed' {
  if (error instanceof WebSubscriberDatabaseUnavailableError) {
    return 'unavailable';
  }
  return error instanceof SubscriberStoreError &&
    error.databaseCode !== null &&
    UNAVAILABLE_DATABASE_CODE.test(error.databaseCode)
    ? 'unavailable'
    : 'failed';
}
