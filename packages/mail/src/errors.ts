/** Stable codes and classes for the errors `@just-us/mail` throws. No message or context holds an address. */
import { JustUsError } from '@just-us/shared';

export const MAIL_ERROR_CODES = {
  /** A programmer error: our own unsubscribe headers on the broadcast stream, or an empty part. */
  MAIL_MESSAGE_INVALID: 'MAIL_MESSAGE_INVALID',
  /** A database failure in a subscriber or sends function, stripped of its bound parameters. */
  MAIL_SUBSCRIBER_STORE: 'MAIL_SUBSCRIBER_STORE',
  /** A Postmark read endpoint answered in a shape we do not know. */
  MAIL_PROVIDER_CONTRACT: 'MAIL_PROVIDER_CONTRACT',
  /** Postmark refused to lift some suppressions. */
  MAIL_SUPPRESSION_NOT_LIFTED: 'MAIL_SUPPRESSION_NOT_LIFTED',
} as const;

export type MailErrorCode = (typeof MAIL_ERROR_CODES)[keyof typeof MAIL_ERROR_CODES];

/** The message cannot be sent as composed. Thrown before anything leaves. */
export class MailMessageInvalidError extends JustUsError<
  typeof MAIL_ERROR_CODES.MAIL_MESSAGE_INVALID
> {
  constructor(problem: string) {
    super({
      code: MAIL_ERROR_CODES.MAIL_MESSAGE_INVALID,
      message: `The mail cannot be sent: ${problem}`,
      context: { problem },
    });
  }
}

/**
 * A database failure. It has no `cause` on purpose: Drizzle puts bound parameters (an e-mail address,
 * a token) in its message, and the logger serialises causes (M4-02 §5).
 */
export class SubscriberStoreError extends JustUsError<
  typeof MAIL_ERROR_CODES.MAIL_SUBSCRIBER_STORE
> {
  readonly operation: string;
  /** The SQLSTATE ('23505') or the driver's code ('ECONNREFUSED'); null when there was none. */
  readonly databaseCode: string | null;

  constructor(operation: string, databaseCode: string | null, errorName: string) {
    super({
      code: MAIL_ERROR_CODES.MAIL_SUBSCRIBER_STORE,
      message: `The database refused "${operation}" (${databaseCode ?? errorName})`,
      context: { operation, databaseCode, errorName },
    });
    this.operation = operation;
    this.databaseCode = databaseCode;
  }
}

/** A Postmark endpoint we read answered in an unexpected shape. `problem` never quotes the body. */
export class MailProviderContractError extends JustUsError<
  typeof MAIL_ERROR_CODES.MAIL_PROVIDER_CONTRACT
> {
  constructor(operation: string, problem: string) {
    super({
      code: MAIL_ERROR_CODES.MAIL_PROVIDER_CONTRACT,
      message: `Postmark's answer to "${operation}" is not one we know: ${problem}`,
      context: { operation, problem },
    });
  }
}

/** Postmark kept some of the suppressions we asked it to delete (it never deletes a spam complaint). */
export class SuppressionNotLiftedError extends JustUsError<
  typeof MAIL_ERROR_CODES.MAIL_SUPPRESSION_NOT_LIFTED
> {
  readonly failedCount: number;

  constructor(failedCount: number) {
    super({
      code: MAIL_ERROR_CODES.MAIL_SUPPRESSION_NOT_LIFTED,
      message: `Postmark kept ${failedCount} suppression(s) we asked it to delete`,
      context: { failedCount },
    });
    this.failedCount = failedCount;
  }
}
