/** An in-memory Sender for tests of the callers: same checks as the real one, no network. */
import { err, ok, type Result } from '@just-us/shared';
import {
  assertSendableMessage,
  type OutgoingMessage,
  type Sender,
  type SendFailure,
  type SendReceipt,
} from '../sender/sender.js';

export interface FakeSender extends Sender {
  /** Every message handed over, refused ones included, in order. */
  readonly attempted: readonly OutgoingMessage[];
  /** The messages it answered with a receipt. */
  readonly accepted: readonly OutgoingMessage[];
}

export interface FakeSenderOptions {
  /** Null accepts. Default: accepts everything. */
  readonly failWith?: (message: OutgoingMessage) => SendFailure | null;
  readonly now?: () => number;
}

export function createFakeSender(options: FakeSenderOptions = {}): FakeSender {
  const attempted: OutgoingMessage[] = [];
  const accepted: OutgoingMessage[] = [];
  const now = options.now ?? Date.now;
  return Object.freeze({
    attempted,
    accepted,
    send: async (message: OutgoingMessage): Promise<Result<SendReceipt, SendFailure>> => {
      assertSendableMessage(message);
      attempted.push(message);
      const failure = options.failWith?.(message) ?? null;
      if (failure !== null) {
        return err(failure);
      }
      accepted.push(message);
      return ok({ providerMessageId: `fake-${accepted.length}`, acceptedAt: new Date(now()) });
    },
  });
}
