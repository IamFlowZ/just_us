/** Writes what a webhook (or the daily reconcile) says about one address. */
import { type DatabaseExecutor, subscribers, withTransaction } from '@just-us/db';
import { eq } from 'drizzle-orm';
import type { DeliveryEvent } from '../postmark/delivery-event.js';
import { subscriberEmailIs } from './subscriber-email-match.js';
import { withSubscriberStoreErrors } from './subscriber-store-error.js';
import { nextSubscriberStatus } from './subscriber-transition.js';

export type ApplyDeliveryEventOutcome = 'applied' | 'unchanged' | 'no-subscriber';

type SubscriberChange = Partial<typeof subscribers.$inferInsert>;

/** The columns besides `status`: why and when delivery stopped, or when the recipient lifted that. */
function suppressionColumns(event: DeliveryEvent): SubscriberChange {
  if (event.kind === 'reactivated-by-recipient') {
    return { unsubscribedAt: null, suppressionReason: null, suppressedAt: event.occurredAt };
  }
  return {
    suppressionReason: event.reason,
    suppressedAt: event.occurredAt,
    ...(event.kind === 'unsubscribed' ? { unsubscribedAt: event.occurredAt } : {}),
  };
}

/**
 * Locks the subscriber's row, asks the state machine, and writes. A repeated event finds nothing to
 * change. The address itself is never changed or deleted. Throws SubscriberStoreError.
 */
export function applyDeliveryEvent(
  db: DatabaseExecutor,
  event: DeliveryEvent,
  now: Date,
): Promise<ApplyDeliveryEventOutcome> {
  return withSubscriberStoreErrors('apply delivery event', () =>
    withTransaction(db, async (transaction) => {
      const [current] = await transaction
        .select({
          id: subscribers.id,
          status: subscribers.status,
          confirmedAt: subscribers.confirmedAt,
          suppressionReason: subscribers.suppressionReason,
          suppressedAt: subscribers.suppressedAt,
        })
        .from(subscribers)
        .where(subscriberEmailIs(event.email))
        .for('update');
      if (current === undefined) {
        return 'no-subscriber';
      }
      const status = nextSubscriberStatus(current, event.kind, event.occurredAt);
      if (status === null) {
        return 'unchanged';
      }
      await transaction
        .update(subscribers)
        .set({ status, ...suppressionColumns(event), updatedAt: now })
        .where(eq(subscribers.id, current.id));
      return 'applied';
    }),
  );
}
