/** `@just-us/mail`: sending mail, the sends ledger, and every rule about a subscriber's status. */
export {
  mailJobEnvironmentSchema,
  postmarkServerTokenSchema,
  toPostmarkStreamIds,
} from './command/mail-job-environment.js';
export {
  EMAIL_ADDRESS_MAX_CHARACTERS,
  EMAIL_ADDRESS_PROBLEMS,
  type EmailAddress,
  type EmailAddressProblem,
  parseEmailAddress,
} from './email-address.js';
export {
  MAIL_ERROR_CODES,
  type MailErrorCode,
  MailMessageInvalidError,
  MailProviderContractError,
  SubscriberStoreError,
  SuppressionNotLiftedError,
} from './errors.js';
export {
  CONFIRM_LINK_LIFETIME_HOURS,
  CONFIRM_LINK_LIFETIME_MS,
  MAIL_FROM,
  MAX_CONFIRM_EMAILS_PER_RECIPIENT,
  MAX_CONFIRM_EMAILS_PER_SERVICE,
  POSTMARK_BROADCAST_STREAM_DEFAULT,
  POSTMARK_TRANSACTIONAL_STREAM,
  type PostmarkStreamIds,
  UNCONFIRMED_SUBSCRIBER_LIFETIME_DAYS,
} from './mail-settings.js';
export {
  buildConfirmMessage,
  CONFIRM_MESSAGE_TAG,
  type ConfirmMessageInput,
} from './messages/confirm-message.js';
export {
  type DeliveryEvent,
  type DeliveryEventKind,
  toDeliveryEvent,
} from './postmark/delivery-event.js';
export {
  createPostmarkApi,
  type PostmarkApi,
  type PostmarkSuppression,
} from './postmark/postmark-api.js';
export {
  POSTMARK_WEBHOOK_RECORD_TYPES,
  type PostmarkWebhookPayload,
  type PostmarkWebhookProblem,
  type PostmarkWebhookRecordType,
  parsePostmarkWebhook,
} from './postmark/postmark-schemas.js';
export { createPostmarkSender } from './postmark/postmark-sender.js';
export {
  MESSAGE_STREAMS,
  type MessageStream,
  type OutgoingMessage,
  type Sender,
  type SendFailure,
  type SendReceipt,
  type UnsubscribeToken,
} from './sender/sender.js';
export {
  type DeliverSendDependencies,
  type DeliverSendInput,
  type DeliverSendOutcome,
  deliverSend,
} from './sends/deliver-send.js';
export {
  listReconcileFindings,
  type ReconcileDependencies,
  type ReconcileFinding,
  type ReconcileReport,
  reconcileSends,
} from './sends/reconcile-sends.js';
export {
  type ApplyDeliveryEventOutcome,
  applyDeliveryEvent,
} from './subscribers/apply-delivery-event.js';
export {
  type ConfirmSubscriptionOutcome,
  confirmSubscription,
} from './subscribers/confirm-subscription.js';
export { deleteSubscriber } from './subscribers/delete-subscriber.js';
export {
  createLinkToken,
  createUnsubscribeToken,
  hashLinkToken,
  type LinkToken,
  parseLinkToken,
} from './subscribers/link-token.js';
export { type PurgeReport, purgeSubscribers } from './subscribers/purge-subscribers.js';
export {
  type DistrictSelection,
  requestSubscription,
  type SubscriptionRequestInput,
  type SubscriptionRequestOutcome,
} from './subscribers/request-subscription.js';
export { subscriberEmailIs } from './subscribers/subscriber-email-match.js';
export { withSubscriberStoreErrors } from './subscribers/subscriber-store-error.js';
export {
  nextSubscriberStatus,
  SUBSCRIBER_EVENTS,
  type SubscriberEvent,
  type SubscriberState,
} from './subscribers/subscriber-transition.js';
export { type UnsubscribeOutcome, unsubscribe } from './subscribers/unsubscribe.js';
