/**
 * The daily settlement with Postmark (M4-02 §4.2): tracking must be off, suppressions we missed are
 * applied, stale ones are lifted, and `unknown` sends are looked up. It never sends anything.
 */
import { type Database, sends, subscribers } from '@just-us/db';
import type { Clock } from '@just-us/shared';
import { and, eq, lt } from 'drizzle-orm';
import type { EmailAddress } from '../email-address.js';
import { SuppressionNotLiftedError } from '../errors.js';
import { UNKNOWN_SEND_SETTLE_AFTER_MS } from '../mail-settings.js';
import { type DeliveryEvent, suppressionToDeliveryEvent } from '../postmark/delivery-event.js';
import type { PostmarkApi } from '../postmark/postmark-api.js';
import { MESSAGE_STREAMS, type MessageStream } from '../sender/sender.js';
import { applyDeliveryEvent } from '../subscribers/apply-delivery-event.js';
import { subscriberEmailIs } from '../subscribers/subscriber-email-match.js';
import { withSubscriberStoreErrors } from '../subscribers/subscriber-store-error.js';

/** Counts only: nothing here can name a person. */
export interface ReconcileReport {
  /** True when the Postmark server would track opens or links. No digest may be sent then. */
  readonly trackingOn: boolean;
  readonly suppressions: {
    readonly listed: number;
    readonly withoutSubscriber: number;
    /** Webhooks we had lost. */
    readonly applied: number;
    readonly unchanged: number;
    /** Deleted at Postmark: the person confirmed again after it. */
    readonly lifted: number;
    readonly notLifted: number;
  };
  /** False: a send Postmark has no message for stayed `unknown`. True: it was marked `failed`. */
  readonly isMessageSearchVerified: boolean;
  readonly unknownSends: { readonly foundSent: number; readonly notFound: number };
}

export const RECONCILE_FINDINGS = [
  'tracking-on',
  'suppressions-not-lifted',
  'sends-not-found',
] as const;
export type ReconcileFinding = (typeof RECONCILE_FINDINGS)[number];

/** Pure: what an operator has to look at. */
export function listReconcileFindings(report: ReconcileReport): readonly ReconcileFinding[] {
  return [
    ...(report.trackingOn ? (['tracking-on'] as const) : []),
    ...(report.suppressions.notLifted > 0 ? (['suppressions-not-lifted'] as const) : []),
    ...(report.unknownSends.notFound > 0 ? (['sends-not-found'] as const) : []),
  ];
}

export interface ReconcileDependencies {
  readonly db: Database;
  readonly api: PostmarkApi;
  readonly clock: Pick<Clock, 'now'>;
  /**
   * Whether "Postmark has no such message" may be believed. The job passes POSTMARK_SEARCH_VERIFIED,
   * false until rollout step 5 has checked the search against a real account.
   */
  readonly isMessageSearchVerified: boolean;
}

const LINK_TRACKING_OFF = 'None';
/** `sends.error` of an unknown send Postmark has no message for. */
export const NOT_FOUND_AT_PROVIDER_ERROR = 'not_found_at_provider';

async function readTrackingOn(api: PostmarkApi): Promise<boolean> {
  const tracking = await api.readServerTracking();
  return tracking.trackOpens || tracking.trackLinks !== LINK_TRACKING_OFF;
}

type SuppressionDecision =
  | { readonly kind: 'without-subscriber' | 'applied' | 'unchanged' }
  | { readonly kind: 'lift'; readonly email: EmailAddress };

/** True when the person confirmed after the suppression: they came back, so Postmark's entry is stale. */
async function confirmedSince(db: Database, event: DeliveryEvent): Promise<boolean> {
  const [subscriber] = await withSubscriberStoreErrors('read subscriber', () =>
    db
      .select({ status: subscribers.status, confirmedAt: subscribers.confirmedAt })
      .from(subscribers)
      .where(subscriberEmailIs(event.email)),
  );
  return (
    subscriber?.status === 'active' &&
    subscriber.confirmedAt !== null &&
    subscriber.confirmedAt.getTime() > event.occurredAt.getTime()
  );
}

async function decideSuppression(
  db: Database,
  event: DeliveryEvent | null,
  now: Date,
): Promise<SuppressionDecision> {
  if (event === null) {
    return { kind: 'without-subscriber' };
  }
  if (event.kind !== 'complained' && (await confirmedSince(db, event))) {
    return { kind: 'lift', email: event.email };
  }
  const outcome = await applyDeliveryEvent(db, event, now);
  return { kind: outcome === 'no-subscriber' ? 'without-subscriber' : outcome };
}

type SuppressionCounts = ReconcileReport['suppressions'];

/** How many of `addresses` Postmark kept; the others are lifted. */
async function liftSuppressions(
  api: PostmarkApi,
  stream: MessageStream,
  addresses: readonly EmailAddress[],
): Promise<number> {
  if (addresses.length === 0) {
    return 0;
  }
  try {
    await api.deleteSuppressions(stream, addresses);
    return 0;
  } catch (error) {
    if (error instanceof SuppressionNotLiftedError) {
      return error.failedCount;
    }
    throw error;
  }
}

/** Suppressions are per stream at Postmark; a subscriber's status is one for both. */
async function reconcileStream(
  deps: ReconcileDependencies,
  stream: MessageStream,
): Promise<SuppressionCounts> {
  const { db, api, clock } = deps;
  const listed = await api.listSuppressions(stream);
  const decisions: SuppressionDecision[] = [];
  // One at a time: this runs at night, and the pool is small.
  for (const suppression of listed) {
    decisions.push(
      await decideSuppression(db, suppressionToDeliveryEvent(suppression), new Date(clock.now())),
    );
  }
  const count = (kind: SuppressionDecision['kind']): number =>
    decisions.filter((decision) => decision.kind === kind).length;
  const toLift = decisions.flatMap((decision) =>
    decision.kind === 'lift' ? [decision.email] : [],
  );
  const notLifted = await liftSuppressions(api, stream, toLift);
  return {
    listed: listed.length,
    withoutSubscriber: count('without-subscriber'),
    applied: count('applied'),
    unchanged: count('unchanged'),
    lifted: toLift.length - notLifted,
    notLifted,
  };
}

function addCounts(left: SuppressionCounts, right: SuppressionCounts): SuppressionCounts {
  return {
    listed: left.listed + right.listed,
    withoutSubscriber: left.withoutSubscriber + right.withoutSubscriber,
    applied: left.applied + right.applied,
    unchanged: left.unchanged + right.unchanged,
    lifted: left.lifted + right.lifted,
    notLifted: left.notLifted + right.notLifted,
  };
}

const NO_SUPPRESSIONS: SuppressionCounts = {
  listed: 0,
  withoutSubscriber: 0,
  applied: 0,
  unchanged: 0,
  lifted: 0,
  notLifted: 0,
};

/**
 * Found → `sent`. Not found → `failed` when the search is verified, otherwise only counted. Never back to
 * `queued`: the person misses one digest. A lookup that throws leaves its row `unknown`.
 * A row claimed again during the lookup belongs to that claim: it is not changed, nor counted as settled.
 */
async function settleUnknownSends(
  deps: ReconcileDependencies,
): Promise<ReconcileReport['unknownSends']> {
  const { db, api, clock, isMessageSearchVerified } = deps;
  const claimedBefore = new Date(clock.now() - UNKNOWN_SEND_SETTLE_AFTER_MS);
  const isSettleable = and(eq(sends.status, 'unknown'), lt(sends.claimedAt, claimedBefore));
  const unknown = await withSubscriberStoreErrors('list unknown sends', () =>
    db.select({ id: sends.id }).from(sends).where(isSettleable).orderBy(sends.claimedAt),
  );
  let foundSent = 0;
  let notFound = 0;
  for (const { id } of unknown) {
    const message = await api.findMessageByTag(id);
    if (message === null && !isMessageSearchVerified) {
      notFound += 1;
      continue;
    }
    const settled = await withSubscriberStoreErrors('settle unknown send', () =>
      db
        .update(sends)
        .set(
          message === null
            ? { status: 'failed', error: NOT_FOUND_AT_PROVIDER_ERROR }
            : { status: 'sent', providerMessageId: message.providerMessageId, error: null },
        )
        .where(and(eq(sends.id, id), isSettleable))
        .returning({ id: sends.id }),
    );
    if (message === null) {
      notFound += settled.length;
    } else {
      foundSent += settled.length;
    }
  }
  return { foundSent, notFound };
}

/** Safe to run at any time and to repeat. Throws when Postmark or the database cannot be read. */
export async function reconcileSends(deps: ReconcileDependencies): Promise<ReconcileReport> {
  const trackingOn = await readTrackingOn(deps.api);
  let suppressions = NO_SUPPRESSIONS;
  for (const stream of MESSAGE_STREAMS) {
    suppressions = addCounts(suppressions, await reconcileStream(deps, stream));
  }
  return {
    trackingOn,
    suppressions,
    isMessageSearchVerified: deps.isMessageSearchVerified,
    unknownSends: await settleUnknownSends(deps),
  };
}
