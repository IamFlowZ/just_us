/**
 * The one log line per webhook request. A closed vocabulary: never the body, the address, the subject,
 * the message id, the credentials or an error's message (M4-02 §4.3).
 */
import type { PostmarkWebhookRecordType } from '@just-us/mail';
import type { Logger } from '@just-us/shared';

export const WEBHOOK_REQUEST_FINISHED_MESSAGE = 'postmark webhook request finished';
export const SUBSCRIBER_POOL_ERROR_MESSAGE = 'subscriber database pool error';

export const WEBHOOK_OUTCOMES = [
  'applied',
  'unchanged',
  'no-subscriber',
  /** An event, or a change in an event we use, that asks nothing of us. */
  'ignored',
  'bad-credentials',
  'not-an-event',
  'unexpected-shape',
  'body-too-large',
  'not-configured',
  'wrong-method',
  'failed',
] as const;
export type WebhookOutcome = (typeof WEBHOOK_OUTCOMES)[number];

/** The outcomes after which Postmark drops an event we may have needed. */
const DROPPED_OUTCOMES: ReadonlySet<WebhookOutcome> = new Set([
  'bad-credentials',
  'not-an-event',
  'unexpected-shape',
  'body-too-large',
  'not-configured',
]);

export interface WebhookLogRecord {
  /** Null when the body was not read or named no event we use. */
  readonly recordType: PostmarkWebhookRecordType | null;
  readonly outcome: WebhookOutcome;
  readonly httpStatus: number;
  readonly durationMs: number;
  readonly errorName: string | null;
  readonly errorCode: string | null;
}

/** Codes look like WEB_DATABASE_UNAVAILABLE or 57P01; anything else might be text. */
const ERROR_CODE_PATTERN = /^[A-Z0-9_]{2,60}$/;

/** Pure: an error's class and code, never its message. */
export function describeWebhookError(
  error: unknown,
): Pick<WebhookLogRecord, 'errorName' | 'errorCode'> {
  if (!(error instanceof Error)) {
    return { errorName: 'non-error', errorCode: null };
  }
  const hasCode =
    'code' in error && typeof error.code === 'string' && ERROR_CODE_PATTERN.test(error.code);
  return { errorName: error.name, errorCode: hasCode ? String(error.code) : null };
}

export function writeWebhookLog(logger: Logger, record: WebhookLogRecord): void {
  if (record.outcome === 'failed') {
    logger.error(record, WEBHOOK_REQUEST_FINISHED_MESSAGE);
  } else if (DROPPED_OUTCOMES.has(record.outcome)) {
    logger.warn(record, WEBHOOK_REQUEST_FINISHED_MESSAGE);
  } else {
    logger.info(record, WEBHOOK_REQUEST_FINISHED_MESSAGE);
  }
}

export function writeSubscriberPoolError(logger: Logger, error: unknown): void {
  logger.error(describeWebhookError(error), SUBSCRIBER_POOL_ERROR_MESSAGE);
}
