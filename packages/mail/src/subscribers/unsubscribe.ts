/** The write behind our own unsubscribe link and the RFC 8058 one-click POST (M4-01 §4.3). */
import { type DatabaseExecutor, subscribers, withTransaction } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { retireConfirmTokens } from './confirm-subscription.js';
import type { LinkToken } from './link-token.js';
import { withSubscriberStoreErrors } from './subscriber-store-error.js';
import { nextSubscriberStatus } from './subscriber-transition.js';

export type UnsubscribeOutcome = 'unsubscribed' | 'already-stopped' | 'not-found';

/** The token never expires and works again and again. Throws SubscriberStoreError. */
export function unsubscribe(
  db: DatabaseExecutor,
  { token, now }: { readonly token: LinkToken; readonly now: Date },
): Promise<UnsubscribeOutcome> {
  return withSubscriberStoreErrors('unsubscribe', () =>
    withTransaction(db, async (transaction): Promise<UnsubscribeOutcome> => {
      const [current] = await transaction
        .select({
          id: subscribers.id,
          status: subscribers.status,
          confirmedAt: subscribers.confirmedAt,
          suppressionReason: subscribers.suppressionReason,
          suppressedAt: subscribers.suppressedAt,
        })
        .from(subscribers)
        .where(eq(subscribers.unsubscribeToken, token.reveal()))
        .for('update');
      if (current === undefined) {
        return 'not-found';
      }
      const status = nextSubscriberStatus(current, 'unsubscribed-by-link', now);
      if (status === null) {
        return 'already-stopped';
      }
      await transaction
        .update(subscribers)
        .set({ status, unsubscribedAt: now, updatedAt: now })
        .where(eq(subscribers.id, current.id));
      await retireConfirmTokens(transaction, current.id, now);
      return 'unsubscribed';
    }),
  );
}
