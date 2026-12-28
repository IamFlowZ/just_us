/** What the rest of the code knows about sending mail: one method, and no provider. */
import type { Result, Secret } from '@just-us/shared';
import type { EmailAddress } from '../email-address.js';
import { MailMessageInvalidError } from '../errors.js';

export const MESSAGE_STREAMS = ['transactional', 'broadcast'] as const;
export type MessageStream = (typeof MESSAGE_STREAMS)[number];

export interface OutgoingMessage {
  readonly to: EmailAddress;
  readonly subject: string;
  readonly textBody: string;
  readonly htmlBody: string;
  readonly stream: MessageStream;
  /** sends.id for a digest, a fixed word for the rest. Searchable at Postmark, so never personal. */
  readonly tag: string;
  /**
   * Transactional only: on the broadcast stream Postmark writes the List-Unsubscribe headers itself, so
   * a sender throws MailMessageInvalidError (M4-02 §4.5). The URL holds a token: never log it.
   */
  readonly oneClickUnsubscribeUrl: URL | null;
}

export interface SendReceipt {
  readonly providerMessageId: string;
  readonly acceptedAt: Date;
}

export type SendFailure =
  /** Postmark will not deliver to this address (406). */
  | { readonly kind: 'recipient-suppressed' }
  /** This message or address is invalid (300). Do not try it again. */
  | { readonly kind: 'message-rejected'; readonly providerCode: number }
  /** Token, approval, plan, stream or an unknown code. Every message would fail: stop the run. */
  | { readonly kind: 'account-problem'; readonly providerCode: number | null }
  /** Certainly not accepted. Safe to send again. */
  | {
      readonly kind: 'not-accepted';
      readonly reason: 'throttled' | 'maintenance' | 'unreachable' | 'paused';
    }
  /** The request may have been accepted. Never send again automatically. */
  | {
      readonly kind: 'ambiguous';
      readonly reason: 'timeout' | 'connection-lost' | 'server-error' | 'unreadable-reply';
    };

/** Sends one message, once: no implementation retries. */
export interface Sender {
  readonly send: (message: OutgoingMessage) => Promise<Result<SendReceipt, SendFailure>>;
}

/** The unsubscribe token as it is stored; every digest prints it in a link. */
export type UnsubscribeToken = Secret<'unsubscribe token'>;

/** Every sender's first step. Throws MailMessageInvalidError before anything leaves. */
export function assertSendableMessage(message: OutgoingMessage): void {
  const emptyPart = (['subject', 'textBody', 'htmlBody', 'tag'] as const).find(
    (part) => message[part].trim() === '',
  );
  if (emptyPart !== undefined) {
    throw new MailMessageInvalidError(`its ${emptyPart} is empty`);
  }
  if (message.stream === 'broadcast' && message.oneClickUnsubscribeUrl !== null) {
    throw new MailMessageInvalidError(
      'the broadcast stream carries List-Unsubscribe headers written by Postmark, never ours',
    );
  }
}
