/** Mail constants, reviewed like code. Secrets and the broadcast stream id come from the environment. */
import type { MessageStream } from './sender/sender.js';

/** From, and where replies go: digest@ forwards to the operator. */
export const MAIL_FROM = 'just us <digest@just-us.fyi>' as const;

/** Postmark's fixed id of a server's transactional stream. */
export const POSTMARK_TRANSACTIONAL_STREAM = 'outbound' as const;
/** Default of POSTMARK_BROADCAST_STREAM; Postmark's docs spell the id two ways, so it is configurable. */
export const POSTMARK_BROADCAST_STREAM_DEFAULT = 'broadcast' as const;

/** Our stream words → the ids of this Postmark server. */
export type PostmarkStreamIds = Readonly<Record<MessageStream, string>>;

const MILLISECONDS_PER_HOUR = 60 * 60 * 1_000;
const HOURS_PER_DAY = 24;

/** An `unknown` send is settled only this long after it was claimed: its request may still be on its way. */
export const UNKNOWN_SEND_SETTLE_AFTER_MS = MILLISECONDS_PER_HOUR;

/** A subscriber who never confirmed is deleted after this many days (M4-01 §4.4). */
export const UNCONFIRMED_SUBSCRIBER_LIFETIME_DAYS = 7;
export const UNCONFIRMED_SUBSCRIBER_LIFETIME_MS =
  UNCONFIRMED_SUBSCRIBER_LIFETIME_DAYS * HOURS_PER_DAY * MILLISECONDS_PER_HOUR;
