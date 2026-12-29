/**
 * The write behind POST /subscribe (M4-01 §4.1). Anyone can type anyone's address, so asking changes
 * nothing on a row that exists: the wanted districts wait on the token until the link is confirmed.
 */
import {
  type DatabaseExecutor,
  magicLinkTokens,
  type SubscriberStatus,
  subscribers,
  withTransaction,
} from '@just-us/db';
import { createSecret } from '@just-us/shared';
import { and, count, eq, gt, sql } from 'drizzle-orm';
import type { EmailAddress } from '../email-address.js';
import {
  CONFIRM_LINK_LIFETIME_MS,
  MAX_CONFIRM_EMAILS_PER_RECIPIENT,
  MAX_CONFIRM_EMAILS_PER_SERVICE,
  STOPPED_RECIPIENT_WINDOW_MS,
} from '../mail-settings.js';
import type { UnsubscribeToken } from '../sender/sender.js';
import {
  createLinkToken,
  createUnsubscribeToken,
  hashLinkToken,
  type LinkToken,
} from './link-token.js';
import { subscriberEmailIs } from './subscriber-email-match.js';
import { withSubscriberStoreErrors } from './subscriber-store-error.js';

/** Four districts.id values, one map cycle. */
export interface DistrictSelection {
  readonly districtIds: readonly [string, string, string, string];
  readonly districtCycle: string;
}

export interface SubscriptionRequestInput {
  readonly email: EmailAddress;
  readonly selection: DistrictSelection;
  readonly now: Date;
}

export type SubscriptionRequestOutcome =
  | {
      readonly kind: 'send-confirmation';
      /** The stored address: for an existing row, not the one just typed. */
      readonly email: EmailAddress;
      readonly confirmToken: LinkToken;
      readonly unsubscribeToken: UnsubscribeToken;
      /** The row is 'bounced': Postmark must be told to try the address again first. */
      readonly liftSuppression: boolean;
    }
  | { readonly kind: 'recipient-capped' }
  | { readonly kind: 'complained' }
  | { readonly kind: 'service-capped' };

interface LockedSubscriber {
  readonly id: string;
  readonly email: string;
  readonly status: SubscriberStatus;
  readonly unsubscribeToken: string;
  readonly unsubscribedAt: Date | null;
}

/** pg_advisory_xact_lock key: requests take turns, so the service cap cannot be overrun by requests at once. */
const SUBSCRIPTION_REQUEST_LOCK_KEY = 726_020_401;
/** One confirm mail to someone who stopped, per STOPPED_RECIPIENT_WINDOW_MS. */
const MAX_CONFIRM_EMAILS_AFTER_STOP = 1;

/** The purge can delete the row between our insert and our lock. A second attempt inserts it again. */
const MAX_ATTEMPTS = 2;

/** Confirm tokens made since `since`, of one subscriber or of everyone: one token is one mail. */
async function countConfirmTokens(
  transaction: DatabaseExecutor,
  since: Date,
  subscriberId?: string,
): Promise<number> {
  const [row] = await transaction
    .select({ tokens: count() })
    .from(magicLinkTokens)
    .where(
      and(
        eq(magicLinkTokens.purpose, 'confirm'),
        gt(magicLinkTokens.createdAt, since),
        subscriberId === undefined ? undefined : eq(magicLinkTokens.subscriberId, subscriberId),
      ),
    );
  return row?.tokens ?? 0;
}

/** The row for this address, made if it was missing, and locked: two requests for it take turns. */
async function ensureLockedSubscriber(
  transaction: DatabaseExecutor,
  email: EmailAddress,
  now: Date,
): Promise<LockedSubscriber | undefined> {
  // No conflict target: Drizzle cannot name the index on lower(email), and a clash of two random
  // unsubscribe tokens does not happen.
  await transaction
    .insert(subscribers)
    .values({
      email: email.reveal(),
      status: 'pending',
      unsubscribeToken: createUnsubscribeToken().reveal(),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const [locked] = await transaction
    .select({
      id: subscribers.id,
      email: subscribers.email,
      status: subscribers.status,
      unsubscribeToken: subscribers.unsubscribeToken,
      unsubscribedAt: subscribers.unsubscribedAt,
    })
    .from(subscribers)
    .where(subscriberEmailIs(email))
    .for('update');
  return locked;
}

/**
 * True when this address may get no further confirm mail now. Someone who stopped, whatever happened to the row
 * since (a stopped address can bounce), gets one a week, as the stop page promises; links from before the stop
 * do not count, because they answered other requests. Everyone else gets three a day.
 */
async function isRecipientCapped(
  transaction: DatabaseExecutor,
  { id, status, unsubscribedAt }: LockedSubscriber,
  now: Date,
): Promise<boolean> {
  if (status !== 'unsubscribed' && unsubscribedAt === null) {
    const dayAgo = new Date(now.getTime() - CONFIRM_LINK_LIFETIME_MS);
    return (await countConfirmTokens(transaction, dayAgo, id)) >= MAX_CONFIRM_EMAILS_PER_RECIPIENT;
  }
  const weekAgo = now.getTime() - STOPPED_RECIPIENT_WINDOW_MS;
  const since = new Date(Math.max(weekAgo, unsubscribedAt?.getTime() ?? weekAgo));
  return (await countConfirmTokens(transaction, since, id)) >= MAX_CONFIRM_EMAILS_AFTER_STOP;
}

/** One transaction. Null: the purge won the race for the row and nothing was written. */
function attemptRequest(
  db: DatabaseExecutor,
  { email, selection, now }: SubscriptionRequestInput,
): Promise<SubscriptionRequestOutcome | null> {
  const windowStart = new Date(now.getTime() - CONFIRM_LINK_LIFETIME_MS);
  return withTransaction(db, async (transaction): Promise<SubscriptionRequestOutcome | null> => {
    // Held until the commit: the next request counts this one's token. Always taken before a row is locked.
    await transaction.execute(sql`select pg_advisory_xact_lock(${SUBSCRIPTION_REQUEST_LOCK_KEY})`);
    // First, so that this refusal says nothing about the address.
    if ((await countConfirmTokens(transaction, windowStart)) >= MAX_CONFIRM_EMAILS_PER_SERVICE) {
      return { kind: 'service-capped' };
    }
    const subscriber = await ensureLockedSubscriber(transaction, email, now);
    if (subscriber === undefined) {
      return null;
    }
    // The confirm mail does not go through deliverSend, so this is where a complaint stops it.
    if (subscriber.status === 'complained') {
      return { kind: 'complained' };
    }
    if (await isRecipientCapped(transaction, subscriber, now)) {
      return { kind: 'recipient-capped' };
    }
    const confirmToken = createLinkToken();
    await transaction.insert(magicLinkTokens).values({
      subscriberId: subscriber.id,
      tokenHash: hashLinkToken(confirmToken),
      purpose: 'confirm',
      expiresAt: new Date(now.getTime() + CONFIRM_LINK_LIFETIME_MS),
      districtIds: [...selection.districtIds],
      districtCycle: selection.districtCycle,
      createdAt: now,
    });
    return {
      kind: 'send-confirmation',
      email: createSecret('email address', subscriber.email),
      confirmToken,
      unsubscribeToken: createSecret('unsubscribe token', subscriber.unsubscribeToken),
      liftSuppression: subscriber.status === 'bounced',
    };
  });
}

/** Stores a request to subscribe and answers what to send, if anything. Throws SubscriberStoreError. */
export function requestSubscription(
  db: DatabaseExecutor,
  input: SubscriptionRequestInput,
): Promise<SubscriptionRequestOutcome> {
  return withSubscriberStoreErrors('request subscription', async () => {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const outcome = await attemptRequest(db, input);
      if (outcome !== null) {
        return outcome;
      }
    }
    throw new Error('the subscriber row vanished twice between the insert and the lock');
  });
}
