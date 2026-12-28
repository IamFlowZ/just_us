/** Sends the confirm mail after the answer is on its way, and writes its own log line (M4-01 §4.1). */
import { buildConfirmMessage, type SubscriptionRequestOutcome } from '@just-us/mail';
import {
  describeSubscribeError,
  NO_SUBSCRIBE_ERROR,
  type SubscribeLogRecord,
  writeSubscribeLog,
} from './subscribe-log.js';
import { confirmLinkUrl, unsubscribeLinkUrl } from './subscribe-paths.js';
import type { SubscribeMailServices, SubscribeServices } from './subscribe-services.js';

export type ConfirmationToSend = Extract<
  SubscriptionRequestOutcome,
  { readonly kind: 'send-confirmation' }
>;

type DeliveryRecord = Pick<SubscribeLogRecord, 'outcome' | 'delivery' | 'errorName' | 'errorCode'>;

async function send(
  mail: SubscribeMailServices,
  confirmation: ConfirmationToSend,
): Promise<DeliveryRecord> {
  // Postmark refuses a bounced address until it is told to try again. If it will not, nothing is sent.
  if (confirmation.liftSuppression) {
    await mail.liftSuppression(confirmation.email);
  }
  const result = await mail.sender.send(
    buildConfirmMessage({
      to: confirmation.email,
      confirmUrl: confirmLinkUrl(mail.siteOrigin, confirmation.confirmToken),
      unsubscribeUrl: unsubscribeLinkUrl(mail.siteOrigin, confirmation.unsubscribeToken),
      siteOrigin: mail.siteOrigin,
    }),
  );
  return result.ok
    ? { outcome: 'sent', delivery: 'sent', ...NO_SUBSCRIBE_ERROR }
    : { outcome: 'not-sent', delivery: result.error.kind, ...NO_SUBSCRIBE_ERROR };
}

/** Never rejects: nobody waits for it, so a rejection would end the server. */
export async function deliverConfirmation(
  { logger, clock }: Pick<SubscribeServices, 'logger' | 'clock'>,
  mail: SubscribeMailServices,
  confirmation: ConfirmationToSend,
): Promise<void> {
  const startedAt = clock.now();
  const record = await send(mail, confirmation).catch(
    (error: unknown): DeliveryRecord => ({ outcome: 'failed', ...describeSubscribeError(error) }),
  );
  writeSubscribeLog(logger, {
    action: 'confirm-email',
    ...record,
    httpStatus: null,
    durationMs: clock.now() - startedAt,
  });
}
