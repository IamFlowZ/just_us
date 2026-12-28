/**
 * Deletes addresses nobody confirmed and tokens that expired (M4-01 §4.4). Runs as the owner in the
 * jobs container: the web's role has no DELETE.
 */
import { type Database, magicLinkTokens, subscribers, withTransaction } from '@just-us/db';
import { and, eq, gt, inArray, isNull, lt, notExists } from 'drizzle-orm';
import { UNCONFIRMED_SUBSCRIBER_LIFETIME_MS } from '../mail-settings.js';
import { withSubscriberStoreErrors } from './subscriber-store-error.js';

export interface PurgeReport {
  readonly subscribersDeleted: number;
  readonly tokensDeleted: number;
}

/**
 * A bounced or complained row stays even when it was never confirmed: its reason keeps us from
 * writing to that address again. A row with a link that still works stays too.
 */
export function purgeSubscribers(db: Database, now: Date): Promise<PurgeReport> {
  const createdBefore = new Date(now.getTime() - UNCONFIRMED_SUBSCRIBER_LIFETIME_MS);
  return withSubscriberStoreErrors('purge subscribers', () =>
    withTransaction(db, async (transaction) => {
      const liveToken = transaction
        .select({ id: magicLinkTokens.id })
        .from(magicLinkTokens)
        .where(
          and(eq(magicLinkTokens.subscriberId, subscribers.id), gt(magicLinkTokens.expiresAt, now)),
        );
      const deletedSubscribers = await transaction
        .delete(subscribers)
        .where(
          and(
            isNull(subscribers.confirmedAt),
            inArray(subscribers.status, ['pending', 'unsubscribed']),
            lt(subscribers.createdAt, createdBefore),
            notExists(liveToken),
          ),
        )
        .returning({ id: subscribers.id });
      const deletedTokens = await transaction
        .delete(magicLinkTokens)
        .where(lt(magicLinkTokens.expiresAt, now))
        .returning({ id: magicLinkTokens.id });
      return { subscribersDeleted: deletedSubscribers.length, tokensDeleted: deletedTokens.length };
    }),
  );
}
