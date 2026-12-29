/** The write behind our own unsubscribe link and the RFC 8058 one-click POST (M4-01 §4.3). */
import { type DatabaseExecutor, subscribers, withTransaction } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { retireConfirmTokens } from './confirm-subscription.js';
import type { LinkToken } from './link-token.js';
import { withSubscriberStoreErrors } from './subscriber-store-error.js';
import { nextSubscriberStatus } from './subscriber-transition.js';

export type UnsubscribeOutcome = 'unsubscribed' | 'already-stopped' | 'not-found';

/**
 * The token never expires and works again and again. Every press, in any status, ends the confirm links that still
 * work, so nothing sent before it can start the email again (tester D3). Throws SubscriberStoreError.
 */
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
          unsubscribedAt: subscribers.unsubscribedAt,
          suppressionReason: subscribers.suppressionReason,
          suppressedAt: subscribers.suppressedAt,
        })
        .from(subscribers)
        .where(eq(subscribers.unsubscribeToken, token.reveal()))
        .for('update');
      if (current === undefined) {
        return 'not-found';
      }
      await retireConfirmTokens(transaction, current.id, now);
      const status = nextSubscriberStatus(current, 'unsubscribed-by-link', now);
      if (status === null) {
        // A bounced row keeps its status, but the stop counts: it limits later confirm mails.
        if (current.status === 'bounced' && current.unsubscribedAt === null) {
          await transaction
            .update(subscribers)
            .set({ unsubscribedAt: now, updatedAt: now })
            .where(eq(subscribers.id, current.id));
        }
        return 'already-stopped';
      }
      await transaction
        .update(subscribers)
        .set({ status, unsubscribedAt: now, updatedAt: now })
        .where(eq(subscribers.id, current.id));
      return 'unsubscribed';
    }),
  );
}
