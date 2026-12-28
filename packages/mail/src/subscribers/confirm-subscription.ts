/** The write behind the confirm button (M4-01 §4.2). */
import {
  type DatabaseExecutor,
  magicLinkTokens,
  markRowsRemoved,
  subscriberDistricts,
  subscribers,
  upsertByNaturalKey,
  withTransaction,
} from '@just-us/db';
import { and, eq, isNull } from 'drizzle-orm';
import { hashLinkToken, type LinkToken } from './link-token.js';
import { withSubscriberStoreErrors } from './subscriber-store-error.js';
import { nextSubscriberStatus } from './subscriber-transition.js';

export type ConfirmSubscriptionOutcome = 'confirmed' | 'already-confirmed' | 'link-not-valid';

/** Makes `districtIds` the subscriber's live districts. Marks the others removed: the role has no DELETE. */
async function replaceDistricts(
  transaction: DatabaseExecutor,
  subscriberId: string,
  districtIds: readonly string[],
): Promise<void> {
  await upsertByNaturalKey(
    transaction,
    subscriberDistricts,
    districtIds.map((districtId) => ({ subscriberId, districtId })),
    {
      conflictTarget: [subscriberDistricts.subscriberId, subscriberDistricts.districtId],
      managedColumns: [],
    },
  );
  await markRowsRemoved(transaction, {
    table: subscriberDistricts,
    scope: [{ column: subscriberDistricts.subscriberId, value: subscriberId }],
    keyColumn: subscriberDistricts.districtId,
    keepKeys: districtIds,
  });
}

/** Single use, and safe to press twice. Throws SubscriberStoreError. */
export function confirmSubscription(
  db: DatabaseExecutor,
  { token, now }: { readonly token: LinkToken; readonly now: Date },
): Promise<ConfirmSubscriptionOutcome> {
  return withSubscriberStoreErrors('confirm subscription', () =>
    withTransaction(db, async (transaction): Promise<ConfirmSubscriptionOutcome> => {
      const [found] = await transaction
        .select({ id: magicLinkTokens.id, subscriberId: magicLinkTokens.subscriberId })
        .from(magicLinkTokens)
        .where(
          and(
            eq(magicLinkTokens.tokenHash, hashLinkToken(token)),
            eq(magicLinkTokens.purpose, 'confirm'),
          ),
        );
      if (found === undefined) {
        return 'link-not-valid';
      }
      // The subscriber first, then the token: every writer takes the locks in this order.
      const [subscriber] = await transaction
        .select({
          status: subscribers.status,
          confirmedAt: subscribers.confirmedAt,
          suppressionReason: subscribers.suppressionReason,
          suppressedAt: subscribers.suppressedAt,
        })
        .from(subscribers)
        .where(eq(subscribers.id, found.subscriberId))
        .for('update');
      const [link] = await transaction
        .select({
          usedAt: magicLinkTokens.usedAt,
          expiresAt: magicLinkTokens.expiresAt,
          createdAt: magicLinkTokens.createdAt,
          districtIds: magicLinkTokens.districtIds,
          districtCycle: magicLinkTokens.districtCycle,
        })
        .from(magicLinkTokens)
        .where(eq(magicLinkTokens.id, found.id))
        .for('update');
      // The purge or a deletion request can remove both between the two reads.
      if (subscriber === undefined || link === undefined) {
        return 'link-not-valid';
      }
      if (link.usedAt !== null) {
        return subscriber.status === 'active' ? 'already-confirmed' : 'link-not-valid';
      }
      const status = nextSubscriberStatus(subscriber, 'confirmed', now);
      if (status === null || link.expiresAt.getTime() <= now.getTime()) {
        return 'link-not-valid';
      }
      if (link.districtIds === null) {
        throw new Error('a confirm token has no districts, which its CHECK forbids');
      }
      await transaction
        .update(subscribers)
        .set({
          status,
          confirmedAt: now,
          districtCycle: link.districtCycle,
          districtsResolvedAt: link.createdAt,
          unsubscribedAt: null,
          suppressionReason: null,
          suppressedAt: null,
          updatedAt: now,
        })
        .where(eq(subscribers.id, found.subscriberId));
      await replaceDistricts(transaction, found.subscriberId, link.districtIds);
      await retireConfirmTokens(transaction, found.subscriberId, now);
      return 'confirmed';
    }),
  );
}

/** Marks every unused confirm token of the subscriber used, so an older link cannot undo this change. */
export async function retireConfirmTokens(
  transaction: DatabaseExecutor,
  subscriberId: string,
  now: Date,
): Promise<void> {
  await transaction
    .update(magicLinkTokens)
    .set({ usedAt: now })
    .where(
      and(
        eq(magicLinkTokens.subscriberId, subscriberId),
        eq(magicLinkTokens.purpose, 'confirm'),
        isNull(magicLinkTokens.usedAt),
      ),
    );
}
