/**
 * Everything Postmark sends us or we send it, as zod schemas. From its documentation only (no account
 * existed on 2026-12-28); the fixtures say which example each shape comes from.
 */
import { err, ok, type Result } from '@just-us/shared';
import { z } from 'zod';

/** ISO-8601 with an offset or Z; Postmark writes seven fraction digits. */
const postmarkInstant = z.iso.datetime({ offset: true });

/** Our request to POST /email. Field names are Postmark's. */
export interface PostmarkEmailRequest {
  readonly From: string;
  readonly To: string;
  readonly Subject: string;
  readonly TextBody: string;
  readonly HtmlBody: string;
  readonly Tag: string;
  readonly MessageStream: string;
  readonly TrackOpens: false;
  readonly TrackLinks: 'None';
  readonly Headers: readonly { readonly Name: string; readonly Value: string }[];
}

/** POST /email 200. ErrorCode is 0 exactly; anything else in a 200 is a reply we cannot read. */
export const postmarkSendResponseSchema = z.object({
  ErrorCode: z.literal(0),
  MessageID: z.string().min(1),
  SubmittedAt: postmarkInstant,
});

/**
 * Every refusal's body. The `Message` is dropped here on purpose: it quotes the recipient, so it must
 * not even reach the code that builds errors.
 */
export const postmarkErrorSchema = z.object({ ErrorCode: z.number().int() });
export type PostmarkErrorBody = z.output<typeof postmarkErrorSchema>;

/** GET /server, the two settings that must be off. */
export const postmarkServerSchema = z.object({ TrackOpens: z.boolean(), TrackLinks: z.string() });

export const SUPPRESSION_REASONS = ['HardBounce', 'SpamComplaint', 'ManualSuppression'] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];
export const SUPPRESSION_ORIGINS = ['Recipient', 'Customer', 'Admin'] as const;

/** GET /message-streams/{id}/suppressions/dump. */
export const postmarkSuppressionDumpSchema = z.object({
  Suppressions: z.array(
    z.object({
      EmailAddress: z.string(),
      SuppressionReason: z.enum(SUPPRESSION_REASONS),
      Origin: z.enum(SUPPRESSION_ORIGINS),
      CreatedAt: postmarkInstant,
    }),
  ),
});

/** POST …/suppressions/delete: 200 even when some items failed. */
export const postmarkSuppressionDeleteSchema = z.object({
  Suppressions: z.array(z.object({ Status: z.string() })),
});
export const SUPPRESSION_DELETED_STATUS = 'Deleted';

/**
 * The reply to MESSAGE_SEARCH (postmark-api.ts), unverified until rollout step 5: from the designer's
 * memory, not from the documentation. TotalCount counts every match, Messages is one page of them. A message with another tag means the filter does not work as we think.
 */
export const postmarkMessageSearchSchema = z.object({
  TotalCount: z.number().int().nonnegative(),
  Messages: z.array(z.object({ MessageID: z.string().min(1), Tag: z.string().nullish() })),
});

/** The three webhook events we subscribe to. */
export const postmarkWebhookSchema = z.discriminatedUnion('RecordType', [
  z.object({
    RecordType: z.literal('Bounce'),
    Type: z.string().max(60),
    Email: z.string(),
    Inactive: z.boolean(),
    BouncedAt: postmarkInstant,
  }),
  z.object({
    RecordType: z.literal('SpamComplaint'),
    Email: z.string(),
    BouncedAt: postmarkInstant,
  }),
  z.object({
    RecordType: z.literal('SubscriptionChange'),
    Recipient: z.string(),
    ChangedAt: postmarkInstant,
    Origin: z.enum(SUPPRESSION_ORIGINS),
    SuppressSending: z.boolean(),
    SuppressionReason: z.enum(SUPPRESSION_REASONS).nullable(),
  }),
]);
export type PostmarkWebhookPayload = z.output<typeof postmarkWebhookSchema>;

export const POSTMARK_WEBHOOK_RECORD_TYPES = [
  'Bounce',
  'SpamComplaint',
  'SubscriptionChange',
] as const satisfies readonly PostmarkWebhookPayload['RecordType'][];
export type PostmarkWebhookRecordType = (typeof POSTMARK_WEBHOOK_RECORD_TYPES)[number];

export type PostmarkWebhookProblem =
  /** Not an object with a RecordType word. */
  | { readonly kind: 'not-an-event' }
  /** Another event (Delivery, Open, …): nothing to do. The label is safe to log. */
  | { readonly kind: 'unused-event'; readonly recordTypeLabel: string }
  /** One of our three events in a shape we do not know: the contract changed. */
  | { readonly kind: 'unexpected-shape'; readonly recordType: PostmarkWebhookRecordType };

/** Postmark's event names are one word. Anything else could be text from a message, so it is not repeated. */
const LOGGABLE_RECORD_TYPE = /^[A-Za-z]{1,32}$/;
const OTHER_RECORD_TYPE_LABEL = 'other';

const webhookEnvelopeSchema = z.object({ RecordType: z.string() });

/** Parses a webhook body. A problem never carries the body or a zod issue: both can quote an address. */
export function parsePostmarkWebhook(
  json: unknown,
): Result<PostmarkWebhookPayload, PostmarkWebhookProblem> {
  const envelope = webhookEnvelopeSchema.safeParse(json);
  if (!envelope.success) {
    return err({ kind: 'not-an-event' });
  }
  const sentRecordType = envelope.data.RecordType;
  const recordType = POSTMARK_WEBHOOK_RECORD_TYPES.find((known) => known === sentRecordType);
  if (recordType === undefined) {
    return err({
      kind: 'unused-event',
      recordTypeLabel: LOGGABLE_RECORD_TYPE.test(sentRecordType)
        ? sentRecordType
        : OTHER_RECORD_TYPE_LABEL,
    });
  }
  const parsed = postmarkWebhookSchema.safeParse(json);
  return parsed.success ? ok(parsed.data) : err({ kind: 'unexpected-shape', recordType });
}
