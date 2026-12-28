/** The subscriber state machine (M4-02 §3.7). The only place a status rule is written. */
import type { SubscriberStatus } from '@just-us/db';
import { assertNever } from '@just-us/shared';
import type { DeliveryEventKind } from '../postmark/delivery-event.js';

export const SUBSCRIBER_EVENTS = [
  'confirmed',
  'unsubscribed-by-link',
  'unsubscribed',
  'bounced',
  'complained',
  'reactivated-by-recipient',
] as const;
export type SubscriberEvent = 'confirmed' | 'unsubscribed-by-link' | DeliveryEventKind;

export interface SubscriberState {
  readonly status: SubscriberStatus;
  readonly confirmedAt: Date | null;
  readonly suppressionReason: string | null;
  /** When the stop in `suppressionReason` happened. Without a reason: when the recipient lifted the last one. */
  readonly suppressedAt: Date | null;
}

/** The suppression reason of an unsubscribe made at Postmark, the only one a recipient can take back. */
export const RECIPIENT_UNSUBSCRIBE_REASON = 'ManualSuppression';

function isBefore(occurredAt: Date, reference: Date | null): boolean {
  return reference !== null && occurredAt.getTime() < reference.getTime();
}

function canReactivate(current: SubscriberState, occurredAt: Date): boolean {
  // Someone who used our own link has no suppression reason, so nothing at Postmark subscribes them
  // again. A reactivation older than the stop it would undo is a late retry of an earlier change.
  return (
    current.status === 'unsubscribed' &&
    current.confirmedAt !== null &&
    current.suppressionReason === RECIPIENT_UNSUBSCRIBE_REASON &&
    !isBefore(occurredAt, current.suppressedAt)
  );
}

/**
 * An unsubscribe the recipient has since taken back at Postmark. Webhooks are not ordered: the retry of an
 * old unsubscribe can arrive after the reactivation that undid it.
 */
function isOlderThanReactivation(current: SubscriberState, occurredAt: Date): boolean {
  return current.suppressionReason === null && isBefore(occurredAt, current.suppressedAt);
}

/**
 * A reactivation that overtook the unsubscribe it undoes: we never stopped, but its time must be kept, or
 * the late unsubscribe would stop someone who came back. A repeat of the same one is no news.
 */
function isUnseenReactivation(current: SubscriberState, occurredAt: Date): boolean {
  return (
    current.status === 'active' &&
    current.suppressionReason === null &&
    (current.suppressedAt === null || isBefore(current.suppressedAt, occurredAt))
  );
}

/**
 * Pure. The next status, or null for no change. `confirmed` on an active subscriber answers `active`:
 * the status stays and the districts are replaced. So does a reactivation we had no unsubscribe for: the
 * status stays and its time is kept.
 */
export function nextSubscriberStatus(
  current: SubscriberState,
  event: SubscriberEvent,
  occurredAt: Date,
): SubscriberStatus | null {
  const { status } = current;
  // A spam complaint is final: only a request to be deleted ends it.
  if (status === 'complained') {
    return null;
  }
  // Webhooks are retried for 51 minutes and can arrive after the person confirmed again.
  const isStale = isBefore(occurredAt, current.confirmedAt);
  switch (event) {
    case 'confirmed':
      return 'active';
    case 'complained':
      return 'complained';
    case 'unsubscribed-by-link':
      return status === 'pending' || status === 'active' ? 'unsubscribed' : null;
    case 'unsubscribed':
      return !isStale &&
        !isOlderThanReactivation(current, occurredAt) &&
        (status === 'pending' || status === 'active')
        ? 'unsubscribed'
        : null;
    case 'bounced':
      return !isStale && status !== 'bounced' ? 'bounced' : null;
    case 'reactivated-by-recipient':
      return !isStale &&
        (canReactivate(current, occurredAt) || isUnseenReactivation(current, occurredAt))
        ? 'active'
        : null;
    default:
      return assertNever(event, 'Unhandled subscriber event');
  }
}
