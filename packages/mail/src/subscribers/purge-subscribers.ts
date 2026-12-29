/**
 * Deletes addresses nobody confirmed and tokens that expired (M4-01 §4.4). Runs as the owner in the
 * jobs container: the web's role has no DELETE.
 */
import { type Database, magicLinkTokens, subscribers, withTransaction } from '@just-us/db';
import { and, asc, eq, gt, inArray, isNull, lt, notExists } from 'drizzle-orm';
import {
  STOPPED_RECIPIENT_WINDOW_MS,
  UNCONFIRMED_SUBSCRIBER_LIFETIME_MS,
} from '../mail-settings.js';
import { withSubscriberStoreErrors } from './subscriber-store-error.js';

export interface PurgeReport {
  readonly subscribersDeleted: number;
  readonly tokensDeleted: number;
}

/**
 * Only `pending` rows go. A stopped, bounced or complained row stays even when it was never confirmed: it
 * keeps us from writing to that address again. A row with a link that still works stays too.
 *
 * Two statements, because a request can be adding a link to a row while this runs (tester D1). The first waits
 * for that request by locking the row; the second starts afterwards, so it sees the link and spares the row. One
 * DELETE would wait too, and then delete by what it saw before it waited.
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
      const neverConfirmed = and(
        isNull(subscribers.confirmedAt),
        eq(subscribers.status, 'pending'),
        lt(subscribers.createdAt, createdBefore),
        notExists(liveToken),
      );
      // In id order, so that two purges cannot wait for each other. The service cap keeps the list short.
      const candidates = await transaction
        .select({ id: subscribers.id })
        .from(subscribers)
        .where(neverConfirmed)
        .orderBy(asc(subscribers.id))
        .for('update');
      const candidateIds = candidates.map(({ id }) => id);
      const deletedSubscribers =
        candidateIds.length === 0
          ? []
          : await transaction
              .delete(subscribers)
              .where(and(inArray(subscribers.id, candidateIds), neverConfirmed))
              .returning({ id: subscribers.id });
      const countedNoLonger = new Date(now.getTime() - STOPPED_RECIPIENT_WINDOW_MS);
      const deletedTokens = await transaction
        .delete(magicLinkTokens)
        .where(
          and(lt(magicLinkTokens.expiresAt, now), lt(magicLinkTokens.createdAt, countedNoLonger)),
        )
        .returning({ id: magicLinkTokens.id });
      return { subscribersDeleted: deletedSubscribers.length, tokensDeleted: deletedTokens.length };
    }),
  );
}
