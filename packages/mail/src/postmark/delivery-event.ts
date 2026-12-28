/** Pure: Postmark's three webhook events and its suppression list → one event our state machine knows. */
import { assertNever } from '@just-us/shared';
import { type EmailAddress, parseEmailAddress } from '../email-address.js';
import type { PostmarkSuppression } from './postmark-api.js';
import type { PostmarkWebhookPayload, SuppressionReason } from './postmark-schemas.js';

export const DELIVERY_EVENT_KINDS = [
  'bounced',
  'complained',
  'unsubscribed',
  'reactivated-by-recipient',
] as const;
export type DeliveryEventKind = (typeof DELIVERY_EVENT_KINDS)[number];

export interface DeliveryEvent {
  readonly kind: DeliveryEventKind;
  readonly email: EmailAddress;
  /** Postmark's word: 'HardBounce', 'SpamComplaint', 'ManualSuppression', a bounce type. */
  readonly reason: string;
  readonly occurredAt: Date;
}

const KIND_BY_SUPPRESSION_REASON = {
  HardBounce: 'bounced',
  SpamComplaint: 'complained',
  ManualSuppression: 'unsubscribed',
} as const satisfies Readonly<Record<SuppressionReason, DeliveryEventKind>>;

const SPAM_COMPLAINT_REASON = 'SpamComplaint' satisfies SuppressionReason;
/** A stop without a reason, which the documentation does not show. We stop; nothing restarts it. */
const UNSPECIFIED_REASON = 'Unspecified';
const REACTIVATED_REASON = 'Reactivated';
/** Our own API calls ('Customer') and Postmark's staff ('Admin') also reactivate; they subscribe nobody. */
const RECIPIENT_ORIGIN = 'Recipient';

/** Null when the address is not one we could have stored, so there is no subscriber to change. */
function createEvent(
  kind: DeliveryEventKind,
  rawEmail: string,
  reason: string,
  occurredAt: Date,
): DeliveryEvent | null {
  const email = parseEmailAddress(rawEmail);
  return email.ok ? Object.freeze({ kind, email: email.value, reason, occurredAt }) : null;
}

/** Null: nothing to do (a soft bounce, a reactivation we or an operator made). */
export function toDeliveryEvent(payload: PostmarkWebhookPayload): DeliveryEvent | null {
  switch (payload.RecordType) {
    case 'Bounce':
      // Only `Inactive` says that Postmark stopped delivering; soft bounces arrive here too.
      return payload.Inactive
        ? createEvent('bounced', payload.Email, payload.Type, new Date(payload.BouncedAt))
        : null;
    case 'SpamComplaint':
      return createEvent(
        'complained',
        payload.Email,
        SPAM_COMPLAINT_REASON,
        new Date(payload.BouncedAt),
      );
    case 'SubscriptionChange': {
      const changedAt = new Date(payload.ChangedAt);
      if (payload.SuppressSending) {
        const { SuppressionReason: reason } = payload;
        return createEvent(
          reason === null ? 'unsubscribed' : KIND_BY_SUPPRESSION_REASON[reason],
          payload.Recipient,
          reason ?? UNSPECIFIED_REASON,
          changedAt,
        );
      }
      return payload.Origin === RECIPIENT_ORIGIN
        ? createEvent('reactivated-by-recipient', payload.Recipient, REACTIVATED_REASON, changedAt)
        : null;
    }
    default:
      return assertNever(payload, 'Unhandled webhook payload');
  }
}

/** One entry of the suppression list, read by the daily reconcile. Null as in {@link toDeliveryEvent}. */
export function suppressionToDeliveryEvent(suppression: PostmarkSuppression): DeliveryEvent | null {
  return createEvent(
    KIND_BY_SUPPRESSION_REASON[suppression.reason],
    suppression.rawEmail.reveal(),
    suppression.reason,
    suppression.createdAt,
  );
}
