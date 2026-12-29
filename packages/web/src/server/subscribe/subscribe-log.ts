/**
 * The one log line per sign-up, confirm press, unsubscribe press and confirm mail. A closed vocabulary:
 * never the email address, a token, the hidden field, a district code (the lookup's own line has those,
 * and together with the time they could be matched to a subscriber) or an error's message.
 */
import type { SendFailure } from '@just-us/mail';
import { createLogger, type Logger } from '@just-us/shared';
import { describeWebhookError } from '../postmark-webhook/webhook-log.js';

export const SUBSCRIBE_LOG_COMPONENT = 'web-subscribe' as const;
export const SUBSCRIBE_FINISHED_MESSAGE = 'digest subscription request finished';
export const SUBSCRIPTION_OFFER_FAILED_MESSAGE = 'digest sign-up form left out of a lookup result';

export const SUBSCRIBE_LOG_KEYS = [
  'action',
  'outcome',
  'delivery',
  'httpStatus',
  'durationMs',
  'errorName',
  'errorCode',
] as const;
export type SubscribeLogKey = (typeof SUBSCRIBE_LOG_KEYS)[number];

export type SubscribeLogAction = 'subscribe' | 'confirm' | 'unsubscribe' | 'confirm-email';

export interface SubscribeLogRecord {
  readonly action: SubscribeLogAction;
  /** The outcome's kind; for `confirm-email`: sent, not-sent or failed. */
  readonly outcome: string;
  /** `confirm-email` only. */
  readonly delivery?: 'sent' | SendFailure['kind'];
  /** Null for `confirm-email`, which answers nobody. */
  readonly httpStatus: number | null;
  readonly durationMs: number;
  readonly errorName: string | null;
  readonly errorCode: string | null;
}

export type SubscribeLogError = Pick<SubscribeLogRecord, 'errorName' | 'errorCode'>;

export const NO_SUBSCRIBE_ERROR: SubscribeLogError = Object.freeze({
  errorName: null,
  errorCode: null,
});

/** Pure: an error's class and code, never its message or the error itself. */
export function describeSubscribeError(error: unknown): SubscribeLogError {
  const { errorName, errorCode } = describeWebhookError(error);
  return { errorName, errorCode };
}

/** Someone was refused, or a mail did not leave, for a reason that is ours to look at. */
const WARNING_OUTCOMES: ReadonlySet<string> = new Set([
  'service-capped',
  'mail-off',
  'unavailable',
  'not-sent',
]);

export function writeSubscribeLog(logger: Logger, record: SubscribeLogRecord): void {
  if (record.outcome === 'failed') {
    logger.error(record, SUBSCRIBE_FINISHED_MESSAGE);
  } else if (WARNING_OUTCOMES.has(record.outcome)) {
    logger.warn(record, SUBSCRIBE_FINISHED_MESSAGE);
  } else {
    logger.info(record, SUBSCRIBE_FINISHED_MESSAGE);
  }
}

/** For a request that failed before the services, and so their logger, existed. */
export function writeSubscribeServicesUnavailable(record: SubscribeLogRecord): void {
  writeSubscribeLog(createLogger({ bindings: { component: SUBSCRIBE_LOG_COMPONENT } }), record);
}

/** The lookup answered without the form, because signing its hidden field failed. */
export function writeSubscriptionOfferFailure(logger: Logger, error: unknown): void {
  logger.error(describeSubscribeError(error), SUBSCRIPTION_OFFER_FAILED_MESSAGE);
}
