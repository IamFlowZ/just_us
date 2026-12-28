/** The Sender that speaks to Postmark. Tracking is off in every request; nothing can turn it on. */
import { err, ok, type Result } from '@just-us/shared';
import { MAIL_FROM, type PostmarkStreamIds } from '../mail-settings.js';
import {
  assertSendableMessage,
  type OutgoingMessage,
  type Sender,
  type SendFailure,
  type SendReceipt,
} from '../sender/sender.js';
import { classifySendFailure } from './classify-send-failure.js';
import type { PostmarkApi } from './postmark-api.js';
import type { PostmarkEmailRequest } from './postmark-schemas.js';

const TRACK_OPENS = false;
const TRACK_LINKS = 'None';

/** RFC 8058 one-click headers. Transactional only: assertSendableMessage refuses them on broadcast. */
function unsubscribeHeaders(url: URL | null): PostmarkEmailRequest['Headers'] {
  return url === null
    ? []
    : [
        { Name: 'List-Unsubscribe', Value: `<${url.href}>` },
        { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
      ];
}

/** Pure: the exact request Postmark receives (M4-02 §3.4). */
export function buildPostmarkEmailRequest(
  message: OutgoingMessage,
  streamIds: PostmarkStreamIds,
): PostmarkEmailRequest {
  return {
    From: MAIL_FROM,
    To: message.to.reveal(),
    Subject: message.subject,
    TextBody: message.textBody,
    HtmlBody: message.htmlBody,
    Tag: message.tag,
    MessageStream: streamIds[message.stream],
    TrackOpens: TRACK_OPENS,
    TrackLinks: TRACK_LINKS,
    Headers: unsubscribeHeaders(message.oneClickUnsubscribeUrl),
  };
}

export function createPostmarkSender(api: PostmarkApi): Sender {
  return Object.freeze({
    send: async (message: OutgoingMessage): Promise<Result<SendReceipt, SendFailure>> => {
      assertSendableMessage(message);
      const outcome = await api.sendEmail(buildPostmarkEmailRequest(message, api.streamIds));
      return outcome.ok
        ? ok({
            providerMessageId: outcome.value.messageId,
            acceptedAt: outcome.value.submittedAt,
          })
        : err(classifySendFailure(outcome.error));
    },
  });
}
