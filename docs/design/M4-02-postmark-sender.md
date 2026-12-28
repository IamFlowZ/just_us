# M4-02 design: Postmark sender, bounces and complaints

Date: 2026-12-28. Card: `kanban/cards/M4-02-postmark-sender-bounces-complaints.md`. Research:
`docs/research/M4-02-postmark.md` (cited as R§n). Written together with `M4-01-subscribe-flow.md`, which uses the
role, the migration, the package and the state machine defined here.

**[unverified]** marks a statement about Postmark that nobody has observed. Everything we know about Postmark is from
its documentation. Each such statement has a rollout step (§11) that settles it. **[memory]** marks one that is not
even in the research and comes from the designer's recollection.

## 1. Context and scope

Delivers:

- `Sender`, a one-method interface, with `PostmarkSender` and `FakeSender`.
- A POST method on our `HttpClient` that can read a 4xx body and does not retry by default.
- `deliverSend`: the ledger rule that makes a digest run safe to repeat.
- `POST /hooks/postmark`: bounces, complaints and provider-side unsubscribes update the subscriber.
- `sends-reconcile`: a daily job that settles unknown sends, recovers lost webhooks and checks tracking is off.
- The write path both M4 cards share: migration 0007, the role `justus_subscribe`, a second pool in the web process.

**Non-goals**

- Subscribe, confirm, unsubscribe pages, purge and deletion (M4-01). Composing or scheduling digests (M4-03).
- Batch sending, attachments, templates, inbound mail, a second provider, delivery and open events.
- Our own `List-Unsubscribe` headers on the broadcast stream. That needs Postmark's approval (§4.5).
- Updating `sends` from webhooks. The subscriber's status is what stops the next send. The role cannot write `sends`.

### 1.1 Where this departs from the orchestrator's decisions

| Decision | Here | Why |
|---|---|---|
| 1: the web role may delete expired tokens and never-confirmed rows | The web role gets **no DELETE at all** | Postgres cannot limit a DELETE grant to some rows. The purge runs in the jobs container as the owner (M4-01) |
| 7: Caddy requires Basic auth, credential in `web.env` | Caddy checks the source IP; **Node** checks Basic auth | Caddy reads `host.env`, which is world-readable. It has no access to `web.env` |
| 7: `SubscriptionChange` reactivates | Only when the **recipient** did it, after a provider-side unsubscribe | Our own API calls also emit reactivations. They must not subscribe anyone (§4.3) |
| 6: `sends-reconcile` queries by Tag | It also reads the suppression lists and the server's tracking setting | A webhook answered 4xx is never re-sent, and an open-tracking server setting overrides ours (R§3.3, R§5.2) |

## 2. Module layout

A new workspace package, `@just-us/mail`. Both `packages/web` (confirm mail, webhook) and the jobs container (digest,
reconcile) need the sender. Web cannot depend on `ingest`, and `shared` must not depend on `db`.

```
packages/mail/
  package.json, tsconfig.json
  src/index.ts
  src/errors.ts                          MAIL_ERROR_CODES and classes
  src/email-address.ts                   EmailAddress (a Secret), parseEmailAddress
  src/mail-settings.ts                   from address, reply-to, stream ids, limits
  src/sender/sender.ts                   OutgoingMessage, SendResult, Sender
  src/postmark/postmark-schemas.ts       zod for requests, responses, webhooks
  src/postmark/postmark-api.ts           the only file that knows URLs and the token header
  src/postmark/postmark-sender.ts        Sender over postmark-api
  src/postmark/classify-send-failure.ts  pure: HTTP failure → SendFailure
  src/postmark/delivery-event.ts         pure: webhook payload or suppression → DeliveryEvent
  src/subscribers/subscriber-transition.ts   pure: the state machine (all of it, M4-01's part too)
  src/subscribers/apply-delivery-event.ts    writes one event
  src/subscribers/subscriber-store-error.ts  strips bound parameters from database errors
  src/sends/deliver-send.ts              claim → send → record
  src/sends/reconcile-sends.ts           unknown rows, suppressions, tracking
  src/cli.ts                             `sends-reconcile` (M4-01 adds two commands)
  src/testing/index.ts                   FakeSender, sender contract suite (exported as ./testing)
  src/**/fixtures/documentation/*.json   verbatim documentation examples (§8.2)
```

Changed:

| File | Change |
|---|---|
| `packages/shared/src/http/{http-client,http-types,host-policy}.ts` | `postJson`, `HttpRejection`, `KNOWN_HOSTS.postmark` |
| `packages/db/src/schema/{subscribers,enums,table-access}.ts`, migration 0007 | §3.1 |
| `packages/web/src/server/read-only-role.ts` | the report gains `deletableTables`; `assertReadOnlyRole` behaves as today |
| `packages/web/src/server/subscriber-database.ts` (new) | the second pool and `assertSubscriberWriterRole` |
| `packages/web/src/server/mail-environment.ts` (new) | all-or-nothing mail configuration |
| `packages/web/src/server/postmark-webhook/{handle-postmark-webhook,webhook-log}.ts` (new) | the route's logic and its one log line |
| `packages/web/src/pages/hooks/postmark.ts` (new) | endpoint wiring, `prerender = false` |
| `packages/web/scripts/{web-login-role,create-web-role}.ts` | the group role and variable name become parameters |
| `packages/web/scripts/create-subscribe-role.ts` (new), `justfile` | `just subscribe-role` |
| `deploy/caddy/Caddyfile` | §4.4 |
| `deploy/jobs/entrypoint.sh`, `deploy/bin/just-us-job` | words `subscribe-role`, `sends-reconcile` |
| `deploy/bin/just-us-{deploy,restore,write-secrets,smoke}`, `deploy/laptop/local-stack.sh` | §7.3 |
| `deploy/systemd/just-us-subscribers.{service,timer}` (new) | daily 03:30 Indianapolis |
| `deploy/Dockerfile`, `tsconfig.json`, `package-lock.json`, `packages/web/package.json` | the new workspace package |

**Dependencies.** No third-party package. The `postmark` client has no dependencies of its own, but it would bypass
our rate limit, redaction and zod boundary (R§7).

## 3. Public interfaces

### 3.1 Schema changes (migration 0007, both cards)

One migration, delivered by this card, so M4-01 adds none.

```sql
ALTER TYPE "public"."send_status" ADD VALUE 'unknown' BEFORE 'skipped';
ALTER TABLE "subscribers" ADD COLUMN "suppression_reason" text;       -- Postmark's word: 'HardBounce', 'SpamComplaint', …
ALTER TABLE "subscribers" ADD COLUMN "suppressed_at" timestamptz;     -- when it happened, by Postmark's clock
ALTER TABLE "magic_link_tokens" ADD COLUMN "district_ids" uuid[];     -- what a confirm token will subscribe to (M4-01)
ALTER TABLE "magic_link_tokens" ADD COLUMN "district_cycle" text;
ALTER TABLE "magic_link_tokens" ADD CONSTRAINT "magic_link_tokens_confirm_has_districts"
  CHECK (purpose <> 'confirm' OR (district_ids IS NOT NULL AND cardinality(district_ids) = 4 AND district_cycle IS NOT NULL));

-- By hand: roles and grants, as migration 0004 does for the reader.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'justus_subscriber_writer') THEN
    CREATE ROLE justus_subscriber_writer NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO justus_subscriber_writer;
GRANT SELECT, INSERT, UPDATE ON subscribers, subscriber_districts, magic_link_tokens TO justus_subscriber_writer;
```

- `'unknown'` may not be used elsewhere in the same transaction, so no index or check mentions it.
- `cardinality(NULL)` is NULL and a CHECK passes on NULL, hence the explicit `district_ids IS NOT NULL`. A test inserts
  the null case.
- The pattern is M2-04's: a `NOLOGIN` group role holds the grants, a script creates the login, no password in a
  migration. `justus_subscribe` is a member of `justus_subscriber_writer` only.
- `districts` needs no grant: foreign keys are checked with the table owner's rights.
- `table-access.ts` gains `SUBSCRIBER_WRITER_ROLE` and `SUBSCRIBER_WRITER_TABLES`; its test compares them with the
  migration's GRANT. The five tables stay `private`, so `justus_web` is unchanged.
- `docs/design/schema.md` changes: the enum, the four columns, the role paragraph, `skip_reason` words.
- `subscribers.geocode_match_type` stays null: nothing supplies it (M4-01 research §3.1).

### 3.2 HTTP: `postJson`

```ts
/** A 4xx whose JSON body matched the caller's error schema. Data, not an exception. */
export interface HttpRejection<E> {
  readonly kind: 'rejected';
  readonly status: number;
  readonly body: E;
  readonly meta: HttpResponseMeta;
}

export interface PostJsonRequest<T, E> {
  readonly body: unknown;
  readonly schema: ZodType<T>;
  readonly rejectionSchema: ZodType<E>;
}

// HttpClient gains:
readonly postJson: <T, E>(
  url: URL,
  request: PostJsonRequest<T, E>,
  options?: RequestOptions,
) => Promise<Result<HttpSuccess<T>, HttpMiss | HttpRejection<E>>>;
```

- **`maxAttempts` defaults to 1 for a POST**, whatever the host policy says. A POST is not safe to repeat. A caller
  whose call is idempotent (deleting a suppression) passes a number.
- The attempt lifecycle (pause, rate limit, timeout) is shared with GET. `executeRequest` takes a method and body.
- A non-retryable status with a body that does not match `rejectionSchema` throws `HttpStatusError`, as today.
- Neither the request body nor a rejection body appears in an error, a log line or `meta`. `bodySha256` is null for a
  rejection from a host with `captureBodyPreview: false`: a 406 body quotes the address.

```ts
KNOWN_HOSTS.postmark = 'api.postmarkapp.com'
// perSecond(5, 5), timeout 15 s, logQueryString: false, captureBodyPreview: false
```

Postmark documents no limit (R§2.2). Five a second sends 1,000 digests in under four minutes.

### 3.3 Sender

```ts
export type EmailAddress = Secret<'email address'>;
/** Trims, checks z.email(), at most 254 characters and 64 before the @. The case is kept as typed. */
export function parseEmailAddress(raw: string): Result<EmailAddress, 'empty' | 'too-long' | 'invalid'>;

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
  /** Transactional only. PostmarkSender throws MailMessageInvalidError for broadcast (§4.5). */
  readonly oneClickUnsubscribeUrl: URL | null;
}

export interface SendReceipt {
  readonly providerMessageId: string;
  readonly acceptedAt: Date;
}

export type SendFailure =
  /** 406: Postmark will not deliver to this address. */
  | { readonly kind: 'recipient-suppressed' }
  /** 300: this message or address is invalid. Do not try it again. */
  | { readonly kind: 'message-rejected'; readonly providerCode: number }
  /** Token, approval, plan, stream or an unknown code. Every message would fail: stop the run. */
  | { readonly kind: 'account-problem'; readonly providerCode: number | null }
  /** Certainly not accepted. Safe to send again. */
  | { readonly kind: 'not-accepted'; readonly reason: 'throttled' | 'maintenance' | 'unreachable' | 'paused' }
  /** The request may have been accepted. Never send again automatically. */
  | { readonly kind: 'ambiguous'; readonly reason: 'timeout' | 'connection-lost' | 'server-error' | 'unreadable-reply' };

export interface Sender {
  readonly send: (message: OutgoingMessage) => Promise<Result<SendReceipt, SendFailure>>;
}

export function createPostmarkSender(api: PostmarkApi): Sender;
```

No `SendFailure` carries Postmark's message text, because that text quotes the recipient.

`classifySendFailure`, pure and exhaustive:

| What happened | Kind |
|---|---|
| 200 with `ErrorCode` 0 | success |
| 200 whose body does not parse or match | `ambiguous`, `unreadable-reply` |
| 422 with code 406 | `recipient-suppressed` |
| 422 with code 300 | `message-rejected` |
| Any other 4xx except 408, 425 and 429 | `account-problem` |
| 429 | `not-accepted`, `throttled` |
| 503 | `not-accepted`, `maintenance` |
| `HttpHostPausedError` | `not-accepted`, `paused` |
| Network error `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `UND_ERR_CONNECT_TIMEOUT` | `not-accepted`, `unreachable` |
| Any other network error | `ambiguous`, `connection-lost` |
| Our timeout | `ambiguous`, `timeout` |
| 408, 425, 500, 502, 504 | `ambiguous`, `server-error` |

An unknown code is an account problem on purpose. Treating it as a recipient problem could mark every subscriber's
digest `failed` in one run.

### 3.4 The request Postmark receives

```ts
export const MAIL_FROM = 'just us <digest@just-us.fyi>' as const;

{
  From: MAIL_FROM, To, Subject, TextBody, HtmlBody, Tag,
  MessageStream: streamIds[message.stream],   // 'outbound' and POSTMARK_BROADCAST_STREAM
  TrackOpens: false,
  TrackLinks: 'None',
  Headers: oneClickUnsubscribeUrl === null ? [] : [
    { Name: 'List-Unsubscribe', Value: `<${oneClickUnsubscribeUrl.href}>` },
    { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
  ],
}
```

`TrackOpens` and `TrackLinks` are constants in `postmark-sender.ts`. There is no parameter that turns them on.

### 3.5 Postmark API

```ts
export interface PostmarkApi {
  readonly sendEmail: (request: PostmarkEmailRequest) => Promise<PostmarkSendOutcome>;
  readonly readServerTracking: () => Promise<{ readonly trackOpens: boolean; readonly trackLinks: string }>;
  readonly listSuppressions: (stream: MessageStream) => Promise<readonly PostmarkSuppression[]>;
  /** At most 50 a call; the wrapper chunks. Idempotent, so it may retry. */
  readonly deleteSuppressions: (stream: MessageStream, addresses: readonly EmailAddress[]) => Promise<void>;
  /** GET /messages/outbound?tag=… [memory]: the path, parameters and reply shape need checking (§11). */
  readonly findMessageByTag: (tag: string) => Promise<{ readonly providerMessageId: string } | null>;
}
```

### 3.6 Ledger

```ts
export interface DeliverSendInput {
  readonly sendId: string;
  readonly contentSha256: string;
  /** Called only after the row is claimed. */
  readonly buildMessage: (recipient: {
    readonly email: EmailAddress;
    readonly unsubscribeToken: Secret<'unsubscribe token'>;
  }) => Omit<OutgoingMessage, 'to' | 'tag'>;
}
export type DeliverSendOutcome =
  | { readonly kind: 'sent' }
  | { readonly kind: 'skipped'; readonly reason: 'not_active' }
  | { readonly kind: 'already-handled' }
  | { readonly kind: 'not-accepted' }      // back to 'queued'
  | { readonly kind: 'account-problem' }   // back to 'queued'; the caller stops the run
  | { readonly kind: 'failed' }
  | { readonly kind: 'unknown' };
export function deliverSend(
  deps: { readonly db: Database; readonly sender: Sender; readonly clock: Pick<Clock, 'now'> },
  input: DeliverSendInput,
): Promise<DeliverSendOutcome>;
```

### 3.7 Webhook events and the state machine

```ts
const postmarkInstant = z.iso.datetime({ offset: true });
export const postmarkWebhookSchema = z.discriminatedUnion('RecordType', [
  z.object({ RecordType: z.literal('Bounce'), Type: z.string().max(60), Email: z.string(),
             Inactive: z.boolean(), BouncedAt: postmarkInstant }),
  z.object({ RecordType: z.literal('SpamComplaint'), Email: z.string(), BouncedAt: postmarkInstant }),
  z.object({ RecordType: z.literal('SubscriptionChange'), Recipient: z.string(), ChangedAt: postmarkInstant,
             Origin: z.enum(['Recipient', 'Customer', 'Admin']), SuppressSending: z.boolean(),
             SuppressionReason: z.enum(['HardBounce', 'SpamComplaint', 'ManualSuppression']).nullable() }),
]);

export interface DeliveryEvent {
  readonly kind: 'bounced' | 'complained' | 'unsubscribed' | 'reactivated-by-recipient';
  readonly email: EmailAddress;
  readonly reason: string;
  readonly occurredAt: Date;
}
/** Null: nothing to do (a soft bounce, a reactivation we or an operator made). */
export function toDeliveryEvent(payload: PostmarkWebhookPayload): DeliveryEvent | null;

export type SubscriberEvent = 'confirmed' | 'unsubscribed-by-link' | DeliveryEvent['kind'];
export interface SubscriberState {
  readonly status: SubscriberStatus;
  readonly confirmedAt: Date | null;
  readonly suppressionReason: string | null;
}
/** Pure. The next status, or null for no change. The only place a status rule is written. */
export function nextSubscriberStatus(
  current: SubscriberState, event: SubscriberEvent, occurredAt: Date,
): SubscriberStatus | null;
```

| From \ event | confirmed | unsubscribed by link | unsubscribed at Postmark | bounced | complained | reactivated by recipient |
|---|---|---|---|---|---|---|
| `pending` | `active` | `unsubscribed` | `unsubscribed` | `bounced` | `complained` | none |
| `active` | `active` (new districts) | `unsubscribed` | `unsubscribed` | `bounced` | `complained` | none |
| `unsubscribed` | `active` | none | none | `bounced` | `complained` | `active`, conditions below |
| `bounced` | `active` | none | none | none | `complained` | none |
| `complained` | none | none | none | none | none | none |

- A `bounced`, `unsubscribed` or `reactivated` event **older than `confirmed_at` is ignored**. Webhooks retry for
  51 minutes and can arrive after the person confirmed again. A complaint is never ignored.
- `reactivated by recipient` needs `confirmedAt` set and `suppressionReason === 'ManualSuppression'`. Someone who used
  our own link has no suppression reason, so an event at Postmark cannot subscribe them again.
- Asking to subscribe is not an event. It never changes an existing row; only `confirmed` does (M4-01 §4.1).
- `confirmed` clears `unsubscribed_at`, `suppression_reason` and `suppressed_at`.

## 4. Data flow

### 4.1 Sending one digest (called by M4-03, in the jobs container)

1. **Claim, and write `unknown` first.** One statement, before anything leaves:

   ```sql
   UPDATE sends s SET status = 'unknown', provider = 'postmark', content_sha256 = $2, sent_at = NULL, error = NULL
   FROM subscribers b
   WHERE s.id = $1 AND s.status = 'queued' AND b.id = s.subscriber_id AND b.status = 'active'
   RETURNING b.email, b.unsubscribe_token;
   ```
2. No row: read why. A `queued` row with an inactive subscriber becomes `skipped`, `not_active`. Anything else is
   `already-handled`.
3. `sender.send` with `tag = sends.id`.
4. Record: accepted → `sent` with `provider_message_id` and `sent_at`. `not-accepted` and `account-problem` →
   `queued`. `recipient-suppressed` and `message-rejected` → `failed` with the kind in `error`. `ambiguous` → stays
   `unknown`.

A crash between 1 and 4 leaves `unknown`, which is the truth. Two runs at once cannot both claim a row. The
suppression check the card asks for is step 1's `b.status = 'active'`, made in the same statement as the claim.

### 4.2 Daily reconcile (`just-us-job sends-reconcile`; M4-03 also calls `reconcileSends` before each issue)

1. **Tracking.** `readServerTracking`. Anything but off and `None` is a finding, and M4-03 does not send.
2. **Suppressions**, for both streams, because suppressions are per stream (R§5.3) and our status is not:
   - no subscriber with that address: count and ignore;
   - the subscriber is `active` and confirmed after the suppression, and the reason is not `SpamComplaint`: the person
     came back, so delete the stale suppression at Postmark;
   - otherwise apply it as a `DeliveryEvent`. This recovers webhooks we lost.
3. **Unknown sends** older than one hour: `findMessageByTag`. Found → `sent`. Not found → `failed`,
   `error = 'not_found_at_provider'`, and a finding. **Never sent again.** The person misses one digest.
4. Output is counts only. Exit 0 clean, 3 findings, 1 error. Exit 3 fails the unit, so the existing alert line puts it
   in the M2-26 operator digest without a change there.

### 4.3 Webhook

1. Caddy: `POST /hooks/postmark` from Postmark's four addresses reaches Node. Everything else gets 404.
2. Basic auth, compared by `timingSafeEqual` over the SHA-256 of both sides, so lengths do not leak. Wrong → 401.
3. Read at most 16 KiB, parse JSON, then zod.
4. `toDeliveryEvent`. `Bounce` counts only with `Inactive: true`. `SpamComplaint` always. `SubscriptionChange` maps by
   `SuppressSending` and `SuppressionReason`; a reactivation counts only with `Origin: 'Recipient'`.
5. `applyDeliveryEvent`: in a transaction, `SELECT … FOR UPDATE` by `lower(email)`, `nextSubscriberStatus`, update.
   A repeated event finds nothing to change.
6. Answer, empty body:

| Outcome | Status | Postmark then |
|---|---|---|
| applied, unchanged, no such subscriber, event we do not use | 200 | done |
| bad credentials | 401 | **drops the event** |
| not JSON, or a known type with an unexpected shape | 422 | **drops the event** |
| body over 16 KiB | 413 | **drops the event** |
| database down | 503 | retries for about 51 minutes |
| mail not configured | 404 | **drops the event** |

**Operational meaning.** A dropped event is not lost for good: step 2 of the daily reconcile finds the suppression.
Until then Postmark itself refuses the address on that stream. After changing the webhook password on the box, update
both webhooks in Postmark at once, then run `sudo just-us-job sends-reconcile`.

The log line holds `recordType`, `outcome`, `httpStatus`, `durationMs`, and an error's name and code. Never the body,
address, subject or message id.

### 4.4 Caddy

```caddyfile
	# M4-02: Postmark's published webhook addresses. POSTMARK_WEBHOOK_IPS exists for the container test only.
	@postmarkWebhook {
		path /hooks/postmark
		method POST
		remote_ip {$POSTMARK_WEBHOOK_IPS:3.134.147.250 50.31.156.6 50.31.156.77 18.217.206.57}
	}
	handle @postmarkWebhook {
		reverse_proxy {$WEB_UPSTREAM:127.0.0.1:4321} { … as /lookup/results … }
	}
	handle /hooks/* {
		error 404
	}
```

- `remote_ip` is the TCP peer, and the site has no trusted proxies, so it cannot be forged with a header.
- No page-map row: `/hooks/postmark` is `other` with no path, by the existing default. A test pins it.
- Astro's `checkOrigin` ignores JSON requests (`origin-check.js`, read), so it does not block the route.

### 4.5 Unsubscribe on the broadcast stream

On a broadcast stream without special approval, **Postmark** writes the `List-Unsubscribe` headers and requires its own
link. We cannot edit those headers (R§3.1). So:

- `PostmarkSender` refuses a `oneClickUnsubscribeUrl` on `broadcast`. Two sets of headers would be undefined.
- One-click in a mail program goes to Postmark, which suppresses the address and tells us by webhook. The status
  becomes `unsubscribed`.
- The digest footer has our link, and Postmark's placeholder `{{{ pm:unsubscribe }}}` with words we choose. Without the
  placeholder Postmark appends its own footer. M4-03 writes both. Its form in a text body is **[unverified]**.
- The confirm mail is transactional, where our own headers pass through as sent.

If Postmark later grants custom handling, the change is one rule in `PostmarkSender` and one line in the footer.

## 5. Error taxonomy

Typed results: every `SendFailure`, every webhook outcome, `parseEmailAddress`.

```ts
export const MAIL_ERROR_CODES = {
  MAIL_MESSAGE_INVALID: 'MAIL_MESSAGE_INVALID',         // programmer error: our headers on broadcast, empty body
  MAIL_SUBSCRIBER_STORE: 'MAIL_SUBSCRIBER_STORE',       // a database failure, stripped of its parameters
  MAIL_PROVIDER_CONTRACT: 'MAIL_PROVIDER_CONTRACT',     // a read endpoint answered in a shape we do not know
} as const;
// packages/web: WEB_SUBSCRIBER_ROLE_INVALID, WEB_SUBSCRIBER_DATABASE_UNAVAILABLE
```

`DrizzleQueryError` puts bound parameters in its message, so a failed insert would log an address (M4-01 research
§5.1). Every store function runs inside `withSubscriberStoreErrors`, which throws `SubscriberStoreError` holding the
operation name and SQLSTATE. It has **no `cause`**, because the logger serialises causes.

## 6. Idempotency, rate limits, retries

- **Digest sends:** §4.1. The unique `(issue_id, subscriber_id)` and the claim make a rerun a no-op for handled rows.
- **No automatic retry of a send**, in the client or above it. A rerun picks up `queued` rows only.
- **Webhooks:** a repeated event changes nothing. Order does not matter, because old events lose to `confirmed_at`.
- **Reconcile:** reads, idempotent deletes and guarded updates. Safe to run at any time.
- **Rate:** one client per process, 5 a second. A 429 pauses the host for every caller, as for other hosts.
- **Pool:** two connections, opened on first use by a subscriber route or webhook.

## 7. Configuration

### 7.1 Variables

| Variable | File | Used for |
|---|---|---|
| `POSTMARK_SERVER_TOKEN` | `web.env`, `jobs.env` | the API |
| `POSTMARK_WEBHOOK_USERNAME`, `POSTMARK_WEBHOOK_PASSWORD` | `web.env` | the webhook |
| `SUBSCRIBE_DATABASE_URL` | `web.env`, `jobs.env` | the writer pool; `subscribe-role` |
| `SUBSCRIBE_FORM_SECRET` | `web.env` | M4-01's signed field, at least 32 bytes |
| `POSTMARK_BROADCAST_STREAM` | `jobs.env`, default `broadcast` | the docs spell the id two ways (R§3.1) |

The card says `host.env`; that file is world-readable, so the secrets go to the two 0600 files. The web variables are
**all or nothing**: none set means mail is off (webhook 404, no form), some set is an `EnvValidationError`.

`web.env.example` says "Never an API key or the owner URL". It becomes "Never the owner URL. The one API key here is
Postmark's, because the web process sends the confirm email."

### 7.2 The second pool

`getSubscriberDatabase()` mirrors `getServerDatabase()`: created on first use, memoised, forgotten on failure. Before
its first statement it runs `assertSubscriberWriterRole`, which throws unless the role:

- is not a superuser and owns nothing;
- can write exactly `subscribers`, `subscriber_districts`, `magic_link_tokens`;
- can DELETE or TRUNCATE nothing;
- can read no private table outside those three, and advance no sequence.

`just subscribe-role` runs the same assertion after creating the login, so a bad grant fails the deploy rather than the
first visitor. The lookup keeps its read-only pool and `assertReadOnlyRole` unchanged.

### 7.3 Host scripts

- `just-us-write-secrets --add-mail`: prompts for the Postmark token without echo, generates the other values with
  `openssl rand -hex`, and adds the lines to both files. Prints the webhook user name, and the password once, because
  it has to be typed into Postmark.
- `--rotate-keys` rewrites `jobs.env` from a fixed list today and **would drop the new lines**. It must carry them over.
- `just-us-deploy`: after `web-role`, run `subscribe-role` when `jobs.env` has a non-empty `SUBSCRIBE_DATABASE_URL`;
  enable the new timer. With mail unconfigured, `sends-reconcile` logs that and exits 0.
- `just-us-restore` step 4 creates `justus_subscriber_writer` as well. Without it the GRANT in the dump fails and so
  does the restore.
- `just-us-smoke`: `POST /hooks/postmark` from the box answers 404.

## 8. Test plan

### 8.1 Acceptance criteria

| Criterion | Tests |
|---|---|
| Fake and real adapters pass the same contract | `senderContractSuite(createHarness)` in `./testing`: accepted, suppressed, rejected, account problem, not accepted, ambiguous. Run by `fake-sender.test.ts` and `postmark-sender.test.ts` (unit) |
| … from recorded responses | success from the documentation example; 406 body from the documented batch element; 429, 500, 503, 401 are synthetic statuses with an empty body, named "synthetic" in the test title. §8.2 |
| A bounced or complained address never receives another message | `deliver-send.integration.test.ts`: for each non-active status the sender is not called and the row is `skipped`; status changed between queue and claim |
| The reason is kept, the address is not deleted | `apply-delivery-event.integration.test.ts`: reason, time and address after each event |
| No tracking | `postmark-sender.test.ts`: `TrackOpens === false`, `TrackLinks === 'None'` on both streams; `reconcile-sends.test.ts`: tracking on at the server is a finding |

### 8.2 Fixtures

- `fixtures/documentation/*.json`: `{ "kind": "documentation example", "source": url, "fetchedOn": "2026-12-28",
  "body": … }`, bodies verbatim from R§5.1 and R§8: send 200, batch with 406, Bounce, SpamComplaint,
  SubscriptionChange, suppression dump, create, delete.
- The card asks for recorded responses. None exist until there is an account. After rollout step 5 the real 200, 406
  and Bounce are recorded, with the token and addresses replaced, and take over from the examples.
- A 429 or 5xx cannot be produced on demand, so those tests stay synthetic. They test our client, not Postmark.

### 8.3 Other tests

| Test | Kind |
|---|---|
| `http-client.post-json.test.ts`: one attempt by default; body and content type sent; rejection parsed; no request or rejection body in any error, log line or meta | unit |
| `classify-send-failure.test.ts`: every row of §3.3's table | unit |
| `subscriber-transition.test.ts`: every cell of §3.7's table; older events; complaint always wins | unit |
| `delivery-event.test.ts`: soft bounce, `Inactive: false`, reactivation by each origin | unit |
| `deliver-send.integration.test.ts`: two claims at once send once; a crash after the claim leaves `unknown` and a rerun does not send; `account-problem` returns to `queued` | integration |
| `reconcile-sends.integration.test.ts`: found, not found, under an hour; lost webhook recovered; stale suppression lifted; complaint never lifted | integration |
| `subscriber-store-error.integration.test.ts`: a forced unique violation, logged through the real logger, contains no address | integration |
| `subscriber-writer-role.integration.test.ts`: the login role passes; it cannot DELETE, write `sends` or read `sends`; an extra grant, the owner and `justus_web` are refused | integration |
| `migration-0007*.test.ts`: enum, columns, check including null `district_ids`, grants equal `SUBSCRIBER_WRITER_TABLES` | unit, integration |
| `handle-postmark-webhook.test.ts`: every row of §4.3's table; same work for a wrong user and a wrong password | unit |
| `caddyfile.webhook.container.test.ts`: allowed IP reaches the upstream with `Authorization` intact; another IP, a GET, and a forged `X-Forwarded-For` get 404 and never reach it; access log says `other`, no path, no header | container |
| the same file, with the built web server as upstream: no credentials 401, wrong 401, right 200 | container |
| `deploy-scripts`, `systemd-units`, `compose-files`, `lookup-privacy-audit` tests | updated: new words, unit, `reveal()` sites, and the second file allowed to call a logger |

## 9. Alternatives considered

- **The `postmark` package.** §2.
- **Mail code in `packages/shared` or `packages/ingest`.** `shared` would need `db`; web cannot import `ingest`.
- **`/email/batch`.** One request answers for 500 people, so one timeout makes 500 rows unknown. Speed is not needed.
- **A `sending` status.** It needs a rule for when an old `sending` means unknown. Writing `unknown` first says it.
- **Retrying a timeout.** Postmark has no idempotency key, so it can send twice.
- **Caddy `basic_auth`.** It would need a password hash in `host.env` and still leave Node open on the box.
- **Answering 200 to bad payloads.** It hides a changed contract. A 422 is logged as an error, and reconcile recovers.
- **Row-level security for DELETE.** More machinery than removing the right.

## 10. Open questions for Dakota

1. **When do we start paying Postmark?** The free plan is 100 emails a month with no overage. That is about 18 weekly
   subscribers. The next plan is $15.00 a month for 10,000. Recommendation: upgrade on the day the form goes live.

## 11. Rollout

### 11.1 Setup only Dakota can do

| # | Step | When |
|---|---|---|
| 1 | Create the Postmark account and one **Live** server, "just us". Confirm the streams `outbound` and a broadcast one, and note the broadcast id | Dec 29–30 |
| 2 | On the server, turn open tracking off and link tracking to None | same |
| 3 | Add the domain `just-us.fyi` under Sender Signatures. Copy its two records into Namecheap: the DKIM **TXT** (`<selector>._domainkey`) and the Return-Path **CNAME** (`pm-bounces` → `pm.mtasv.net`). Use the names Postmark shows; its docs disagree on the CNAME's name. Leave the existing SPF and MX records alone | same; checks can take 48 hours |
| 4 | Add a TXT record at `_dmarc`: `v=DMARC1; p=none; rua=mailto:dmarc@just-us.fyi` | same |
| 5 | In Namecheap's e-mail forwarding add `digest@`, `dmarc@` and `mailtest@just-us.fyi`, all to your inbox. `digest@` receives replies. `mailtest@` is the test recipient: before approval Postmark delivers only to our own domain | same |
| 6 | Request approval with the text below | Mon Jan 4. Review takes under 24 hours on weekdays, longer around the holiday |

> just us (https://just-us.fyi) is a free civic website for Indiana residents. It shows what their own state and
> federal legislators did: bills and floor votes, from public records. It takes no side and has no ads.
>
> We send two kinds of email. (1) Transactional: one confirmation email when a person enters their address on our site.
> (2) Broadcast: a digest, weekly while the Indiana General Assembly meets and monthly otherwise, listing what that
> person's legislators did.
>
> Sign-up is double opt-in: nobody gets a digest without opening the confirmation link and pressing a button. We have
> no imported, bought or shared lists. Every email has an unsubscribe link that works at once without a login. We
> process bounce, spam complaint and subscription change webhooks and stop sending. We expect fewer than 1,000
> recipients in the first months. Open and link tracking are off.

### 11.2 Order of work

1. Merge and deploy with mail unconfigured. Nothing changes for visitors.
2. `sudo just-us-write-secrets --add-mail`, deploy again (creates the login, restarts web), check `sudo just-us-smoke`.
3. In Postmark, add a webhook **for each stream**: `https://just-us.fyi/hooks/postmark`, the user name and password,
   events Bounce, Spam Complaint and Subscription Change, "include content" off. Saving sends a test and needs a 200.
4. `just-us.fyi` is the staging box today. If the public site moves to another box, repeat steps 2 and 3 there.
5. Settle the unverified points with `mailtest@` and Postmark's bounce-testing address: the real 200 and 406, a real
   Bounce webhook, the message search by tag, whether suppressions are per stream, `pm:unsubscribe` in a text body,
   and that DKIM's `h=` covers `List-Unsubscribe` and `List-Unsubscribe-Post`. Record the fixtures (§8.2).
   Once `GET /messages/outbound` filtered by a real send's tag has returned exactly that message, and the same search
   with a tag that was never used has returned 200 with `TotalCount` 0, set `POSTMARK_SEARCH_VERIFIED=true` in
   `/etc/just-us/jobs.env`; until then `sends-reconcile` reports the sends it cannot find (exit 3) and marks none of
   them failed. The search must use the parameters in `MESSAGE_SEARCH` (`packages/mail/src/postmark/postmark-api.ts`);
   if the real path or reply differs, change the code before setting the flag.
6. Run `sudo just-us-job sends-reconcile` and expect exit 0.

Rollback: remove the mail lines from `web.env` and restart web. Migration 0007 only adds, so it stays.

### 11.3 For the orchestrator

CLAUDE.md: stack line "Email: Postmark"; repo map `packages/mail`; commands `just subscribe-role`; `web.env` keys.

## Amendments at review (2026-12-28)

- §3.1/§4.1/§4.2: `sends.claimed_at` set by `claimSend`; the settle window and the settling UPDATE both use it, so a row
  re-claimed during a reconcile is never settled by that run.
- §4.2 evidence rule: `failed` only when the search answered 200 with `TotalCount === 0` after the window;
  `TotalCount > 0` with an empty page is `MailProviderContractError`; 4xx/5xx/timeouts leave `unknown`. The search
  endpoint is unverified until rollout step 5: `isMessageSearchVerified` is a required parameter, the job passes
  `POSTMARK_SEARCH_VERIFIED` (default false), and while false unfound rows stay `unknown` and the job exits 3.
- §4.3: 422 logs at warn; no application rate limit on the webhook (allowlist + password); `MAIL_ENV_PARTIAL` names
  missing keys, never values; unknown `RecordType` is logged when it matches `^[A-Za-z]{1,32}$`, else `other`.
- §5: a recipient-initiated reactivation stores its time on the active row (`suppressed_at`, null reason); an older
  unsubscribe arriving later is ignored; older bounces and complaints still apply; `complained` stays terminal.
- §7.2: the writer-role check runs at deploy and first use (SELECT, INSERT, UPDATE separately; no DELETE/TRUNCATE).
- `magic_link_tokens.district_ids` is exactly 4 (both senators share a district).
- Purge of never-confirmed rows and `subscriber-delete` (stdin) ship here, not in M4-01.
- `just-us-write-secrets --add-mail` and `--rotate-keys` build candidates and rename; `jobs.env` is the "mail set up"
  marker.
- Fixtures: documentation examples and labelled synthetic cases; recorded ones after rollout step 5 (AC1 stays open).
- The operator digest's unit allowlist gains `just-us-subscribers.{service,timer}`; nine timers.
