/**
 * The rule that makes a digest run safe to repeat (M4-02 §4.1): a row says `unknown` before its mail
 * leaves, and only an answer changes that. Postmark has no idempotency key, so this ledger is the only
 * thing between a subscriber and the same digest twice.
 */
import { type Database, type SendStatus, sends, subscribers } from '@just-us/db';
import { assertNever, type Clock, createSecret, type Result } from '@just-us/shared';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { type EmailAddress, parseEmailAddress } from '../email-address.js';
import { MailMessageInvalidError } from '../errors.js';
import type {
  OutgoingMessage,
  Sender,
  SendFailure,
  SendReceipt,
  UnsubscribeToken,
} from '../sender/sender.js';
import { withSubscriberStoreErrors } from '../subscribers/subscriber-store-error.js';

export interface DeliverSendInput {
  readonly sendId: string;
  readonly contentSha256: string;
  /** Called only after the row is claimed. */
  readonly buildMessage: (recipient: {
    readonly email: EmailAddress;
    readonly unsubscribeToken: UnsubscribeToken;
  }) => Omit<OutgoingMessage, 'to' | 'tag'>;
}

export type DeliverSendOutcome =
  | { readonly kind: 'sent' }
  | { readonly kind: 'skipped'; readonly reason: 'not_active' }
  /** Not `queued` any more (sent, unknown, …), or no such row. */
  | { readonly kind: 'already-handled' }
  /** Back to `queued`: a rerun sends it. */
  | { readonly kind: 'not-accepted' }
  /** Back to `queued`; every other message would fail too, so the caller stops the run. */
  | { readonly kind: 'account-problem' }
  | { readonly kind: 'failed' }
  /** It may have been delivered. Only the reconcile settles it. */
  | { readonly kind: 'unknown' };

export interface DeliverSendDependencies {
  readonly db: Database;
  readonly sender: Sender;
  /** Dates the claim. The send time recorded is Postmark's own. */
  readonly clock: Pick<Clock, 'now'>;
}

const PROVIDER = 'postmark';
const NOT_ACTIVE_REASON = 'not_active';
/** `sends.error` when the stored address no longer parses; nothing was sent. */
const INVALID_ADDRESS_ERROR = 'invalid-address';

interface ClaimedRecipient {
  readonly email: string;
  readonly unsubscribeToken: string;
}

/**
 * One statement: the status check, the suppression check (`status = 'active'`) and the write of
 * `unknown`. Two runs at once cannot both claim a row.
 */
async function claimSend(
  db: Database,
  input: DeliverSendInput,
  claimedAt: Date,
): Promise<ClaimedRecipient | undefined> {
  const [claimed] = await db
    .update(sends)
    .set({
      status: 'unknown',
      provider: PROVIDER,
      contentSha256: input.contentSha256,
      claimedAt,
      sentAt: null,
      error: null,
    })
    .from(subscribers)
    .where(
      and(
        eq(sends.id, input.sendId),
        eq(sends.status, 'queued'),
        eq(subscribers.id, sends.subscriberId),
        eq(subscribers.status, 'active'),
      ),
    )
    .returning({ email: subscribers.email, unsubscribeToken: subscribers.unsubscribeToken });
  return claimed;
}

/** Still `queued` after a failed claim means the subscriber is not active. */
async function skipInactive(db: Database, sendId: string): Promise<DeliverSendOutcome> {
  const skipped = await db
    .update(sends)
    .set({ status: 'skipped', skipReason: NOT_ACTIVE_REASON })
    .from(subscribers)
    .where(
      and(
        eq(sends.id, sendId),
        eq(sends.status, 'queued'),
        eq(subscribers.id, sends.subscriberId),
        ne(subscribers.status, 'active'),
      ),
    )
    .returning({ id: sends.id });
  return skipped.length === 0
    ? { kind: 'already-handled' }
    : { kind: 'skipped', reason: NOT_ACTIVE_REASON };
}

type SendUpdate = Partial<typeof sends.$inferInsert>;

interface RecordedAnswer {
  readonly outcome: DeliverSendOutcome;
  /** Null leaves the row `unknown`. */
  readonly update: SendUpdate | null;
}

/** Pure: what the provider's answer writes to the row. */
function toRecordedAnswer(result: Result<SendReceipt, SendFailure>): RecordedAnswer {
  if (result.ok) {
    const { providerMessageId, acceptedAt } = result.value;
    return {
      outcome: { kind: 'sent' },
      update: { status: 'sent', providerMessageId, sentAt: acceptedAt, error: null },
    };
  }
  const failure = result.error;
  switch (failure.kind) {
    case 'not-accepted':
    case 'account-problem':
      return { outcome: { kind: failure.kind }, update: { status: 'queued' } };
    case 'recipient-suppressed':
    case 'message-rejected':
      return {
        outcome: { kind: 'failed' },
        update: { status: 'failed', error: failure.kind },
      };
    case 'ambiguous':
      return { outcome: { kind: 'unknown' }, update: null };
    default:
      return assertNever(failure, 'Unhandled send failure');
  }
}

/**
 * Sends one queued row at most once. Throws SubscriberStoreError when the database fails, and whatever
 * `buildMessage` throws, after putting the row back to `queued`: nothing had left.
 */
export async function deliverSend(
  deps: DeliverSendDependencies,
  input: DeliverSendInput,
): Promise<DeliverSendOutcome> {
  const { db, sender, clock } = deps;
  const { sendId } = input;
  const claimed = await withSubscriberStoreErrors('claim send', () =>
    claimSend(db, input, new Date(clock.now())),
  );
  if (claimed === undefined) {
    return withSubscriberStoreErrors('skip send', () => skipInactive(db, sendId));
  }
  // Guarded, so nothing is overwritten that this claim does not own. A receipt also corrects `failed`: a
  // reconcile that ran while this request was on its way could not find the message yet.
  const record = (update: SendUpdate): Promise<void> =>
    withSubscriberStoreErrors('record send', async () => {
      const replaceable: readonly SendStatus[] =
        update.status === 'sent' ? ['unknown', 'failed'] : ['unknown'];
      await db
        .update(sends)
        .set(update)
        .where(and(eq(sends.id, sendId), inArray(sends.status, [...replaceable])));
    });

  const email = parseEmailAddress(claimed.email);
  if (!email.ok) {
    await record({ status: 'failed', error: INVALID_ADDRESS_ERROR });
    return { kind: 'failed' };
  }
  let content: Omit<OutgoingMessage, 'to' | 'tag'>;
  try {
    content = input.buildMessage({
      email: email.value,
      unsubscribeToken: createSecret('unsubscribe token', claimed.unsubscribeToken),
    });
  } catch (error) {
    await record({ status: 'queued' });
    throw error;
  }
  let result: Result<SendReceipt, SendFailure>;
  try {
    result = await sender.send({ ...content, to: email.value, tag: sendId });
  } catch (error) {
    // Refused before the request was built. Any other throw leaves `unknown`, which is the truth.
    if (error instanceof MailMessageInvalidError) {
      await record({ status: 'queued' });
    }
    throw error;
  }
  const { outcome, update } = toRecordedAnswer(result);
  if (update !== null) {
    await record(update);
  }
  return outcome;
}
