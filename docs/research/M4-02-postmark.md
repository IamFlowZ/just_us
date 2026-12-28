# M4-02 research: Postmark sender, bounces, complaints

Date of all fetches: 2026-12-28. Method: unauthenticated documentation fetches (curl) from postmarkapp.com, one
metadata read from registry.npmjs.org, and reading this repo. No account, no API call, nothing run against
Postmark. **Every Postmark fact below is "from docs"; none is verified live.** "Repo" means read from the code on
`main`; "inferred" means my reasoning, not a documented statement.

URL shorthand: `D/` = `https://postmarkapp.com/developer/`, `S/` = `https://postmarkapp.com/support/article/`.

## 1. Summary

- Postmark has **no idempotency key** (S/what-is-an-idempotency-key). Only our `sends` ledger can prevent a double send. It cannot close the window "Postmark accepted, we never saw the reply" (inferred).
- No rate limit number, `Retry-After` or retry policy is documented; 429 only says to slow down (D/api/overview).
- `/email/batch`: up to 500 messages, 50 MB; answers 200 even when individual messages fail; check each `ErrorCode`.
- Broadcast streams require unsubscribe handling. Using our own link and `List-Unsubscribe` headers needs **Postmark support approval**, separate from account approval.
- Postmark's pages disagree on whether a weekly digest is transactional or broadcast (section 3.2).
- Tracking is a server and message setting, not an account setting. An enabled server-level open tracking **overrides** `TrackOpens=false`.
- Unapproved accounts send only to the From domain (error 412). Review takes under 24 h on weekdays, longer on weekends.
- Free: 100 emails/month, no overage. Next: Basic $15.00/month for 10,000, $1.80 per extra 1,000. Nothing between.
- Webhooks are unsigned. Protection is HTTP Basic auth (or custom headers) and an IP allowlist of 4 addresses.
- Webhook retries stop after 6 attempts (about 51 minutes); 401/403/404 and other 4xx are **not retried**.
- `postmark` npm 5.1.1 has no runtime dependencies; our `HttpClient` is **GET-only** and hides non-2xx bodies, so it cannot send or read `ErrorCode` today (repo).
- `host.env` is documented as non-secret, mode 0644 (repo), which contradicts the card's "API key in host.env only".
- The web container has a read-only database login that cannot read subscriber tables (repo); a webhook handler there cannot mark a subscriber as things stand.

## 2. Email API (question 1)

Source: D/api/email-api unless noted.

- Base URL `https://api.postmarkapp.com` (D/api/overview). Headers: `Accept: application/json`, `Content-Type: application/json`, `X-Postmark-Server-Token`.
- `POST /email` fields: `From` (required, confirmed sender signature or verified domain, max 255), `To` (required; `To`+`Cc`+`Bcc` max 50 recipients, 254 chars each), `Cc`, `Bcc`, `Subject` (max 2000), `Tag` (max 1000), `HtmlBody`/`TextBody` (at least one), `ReplyTo`, `Headers` (array of `{"Name","Value"}`), `TrackOpens` (boolean), `TrackLinks` (`None`, `HtmlAndText`, `HtmlOnly`, `TextOnly`), `Metadata` (object), `Attachments`, `MessageStream` (default `outbound`, the transactional stream).
- Response: `To`, `SubmittedAt`, `MessageID`, `ErrorCode` (0 = OK), `Message`.
- `POST /email/batch`: JSON array of the same objects; results in request order. "up to 500 messages per API call, and up to 50 MB payload size". Failed elements may have only `ErrorCode` and `Message` (no `To`/`MessageID`), as in the docs example, so results match input by position only.
- Sizes: `TextBody` and `HtmlBody` 5 MB each, message 10 MB, batch 50 MB (S/1056-what-are-the-attachment-and-email-size-limits).
- A separate `/email/bulk` API exists for broadcast, "subject to approval" (D/api/bulk-email).
- `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` go in `Headers` (S/1299-how-to-include-a-list-unsubscribe-header). On transactional streams custom ones are included as sent. On broadcast streams with Postmark-managed unsubscribes they are added by Postmark and **cannot be edited**.
- Test token `POSTMARK_API_TEST` in `X-Postmark-Server-Token` validates without delivering (D/api/overview). Using it is an API call, so it was not tried.

### 2.1 Errors (D/api/overview)

The body carries `ErrorCode` and `Message`; the code is also in the `X-PM-ApiErrorCode` header.

| ErrorCode | HTTP | Meaning (docs wording, shortened) |
|---|---|---|
| 10 | 401 | missing or wrong token |
| 100 | 503 | API offline for maintenance |
| 101 | 500 | unexpected error, includes an Error ID |
| 300 | 422 | send validation: zero recipients, **invalid address**, missing body, limits |
| 402 / 403 | 422 | invalid JSON / invalid fields |
| 406 | 422 | inactive recipient (hard bounce, spam complaint or manual suppression) |
| 410 | 422 | more than 500 messages in a batch |
| 412 | 422 | pending approval: recipients must share the From domain |
| 413 | 422 | account not approved to send |
| 1235 / 1236 | 422 | stream does not exist / does not support sending |
| 1480 | 422 | sending IP not authorised (the IP allowlisting page says 403) |

HTTP list also has 404, 413 (payload too large), 415, 429, 500 ("the message is usually lost"), 503.

The 406 `Message` text **contains the recipient address** ("Found inactive addresses: ..."). Our redaction hook targets street addresses, not e-mail addresses (repo, `packages/shared/src/logging/`).

### 2.2 Retry and idempotency

- No documented retry policy, backoff, `Retry-After` or numeric limit for the Email API. The batch guide says nothing on retries. SMTP guidance only: at most 10 concurrent connections per IP (S/do-we-have-rate-limits-for-smtp).
- No daily send limit; accounts are paused (messages queued) if spam complaints reach 0.1% or bounces 10% (S/does-postmark-have-a-daily-send-limit).
- No idempotency key. The support page suggests using response codes and webhooks.
- Inferred: a timeout or dropped connection on a send is ambiguous (maybe accepted). The repo client retries network errors, timeouts and 408/425/429/500/502/503/504 (`retry.ts`), which for a POST can resend. `Metadata` is echoed in webhooks and searchable message data could show whether a message was accepted, but no documented lookup-before-retry recipe exists.
- `sends` has `unique (issue_id, subscriber_id)` and `provider_message_id` (repo, `docs/design/schema.md`). The confirm mail has no issue, so that table does not cover it (inferred).

## 3. Streams and tracking (question 2)

### 3.1 Streams

- Stream types: `Transactional`, `Broadcasts`, `Inbound`; default ids `outbound`, `broadcast`/`broadcasts`, `inbound`. The id is spelled `broadcast` in send examples and `broadcasts` in the Message Streams API example (D/api/message-streams-api): read the real id from the account. Max 10 streams per server.
- `SubscriptionManagementConfiguration.UnsubscribeHandlingType`: `none`, `Postmark`, `Custom`. "Unsubscribe management is required for broadcast message streams, approved accounts can use Custom." (same page)
- "Every message sent through a Broadcast Message Stream is required to have an unsubscribe link." With Postmark handling, `{{{ pm:unsubscribe }}}` places it (`<a href="{{{ pm:unsubscribe }}}">...</a>` in HTML); without a placeholder a footer link is appended; Postmark also adds the RFC 8058 headers and suppresses the address itself (S/1208-how-to-add-an-unsubscribe-link, S/1299).
- **Own link and headers are possible but gated**: contact support, describe the workflow, get the "Manage unsubscribes on your own" option. Then every message needs a visible link and both headers, and we own the list (S/managing-your-own-unsubscribe-process).
- With Postmark handling, an unsubscribe happens on Postmark's side and reaches us only by the Subscription Change webhook or the Suppressions API.
- Transactional streams do not require an unsubscribe link (S/1208).
- Transactional and broadcast use different IP ranges (S/can-i-send-bulk-emails). The broadcast guide advises a separate subdomain per stream, each verified separately (https://postmarkapp.com/guides/best-practices-for-broadcast-sending).

### 3.2 Which stream is a periodic digest (docs disagree)

- S/1082-what-types-of-messages-are-a-good-fit-for-postmark lists "**Weekly digest emails**" under transactional ("triggered by some kind of user action"). Broadcast: "sent to many recipients at once", newsletters, announcements.
- S/transactional-vs-broadcast lists "activity digests" under Broadcast for: content differs each send, sent to a stored list, recipients can opt out, more than one recipient, low opens. It lists them under Transactional for "sent automatically with no human intervention".
- The same page puts account creation confirmations and e-mail verifications under Transactional (the confirm mail is unambiguous).
- Misclassified traffic is one of the conditions for pausing an account (S/does-postmark-have-a-daily-send-limit). Only Postmark can settle the digest's classification.

### 3.3 Tracking

- Server settings `TrackOpens` (boolean) and `TrackLinks` (`None`...) (D/api/server-api); per message `TrackOpens`, `TrackLinks`. **No account-wide switch appears in the documentation.** A Postmark "server" is the unit.
- Opens: "There is no way to disable open tracking on a per-email basis when the server's Open tracking setting is enabled." (S/803-how-do-i-enable-open-tracking). So the server setting must be off; `TrackOpens=false` alone is not sufficient.
- Links: a message's `TrackLinks` can override the server setting in either direction; omitted or null uses the server default (S/1058-how-do-i-enable-link-tracking).
- The server example response shows `"TrackOpens": false, "TrackLinks": "None"`. `GET /server` returns both fields, so the setting is readable.
- Postmark retains message activity and content for 45 days; changing retention is a paid add-on on Pro and above (https://postmarkapp.com/pricing). Inferred: recipient address and digest content (which names the resident's legislators) sit at Postmark for that time.
- A Data Removal API (`POST /data-removals`) exists, "available by request only" (D/api/data-removals-api).
- A server can be `Live` or `Sandbox` (`DeliveryType`), fixed at creation; sandbox sends count against the monthly volume (D/user-guide/sandbox-mode/server-sandbox-mode).

## 4. Domain authentication (question 3)

Sources: S/how-do-i-verify-a-domain, S/1091-how-do-i-set-up-dkim-for-postmark, S/setting-up-dkim-for-your-domain, S/910-how-do-i-add-a-custom-return-path.

- A **sender signature** confirms one From address; **domain verification** (DKIM) allows any address at the domain without signatures.
- Records shown per domain on the account's DNS Settings page (they cannot be known before an account exists):

| Purpose | Type | Host | Value |
|---|---|---|---|
| DKIM | TXT | like `2023060112345pm._domainkey` (selector is account-specific) | `v=DKIM1; k=rsa; p=...` |
| Return-Path | CNAME | `pm-bounces` (see drift below) | `pm.mtasv.net` |

- Drift: S/how-do-i-verify-a-domain says the default hostname is `pm_bounces`; S/910 says `pm-bounces`. Use what the DNS Settings page shows.
- DKIM keys are 1024-bit (S/1091). Verification takes up to 48 h.
- The custom Return-Path gives SPF alignment for DMARC; no SPF record edit is asked for on our domain (inferred from the steps).
- DMARC: TXT at `_dmarc`; start with `p=none` (docs). Starting example: `v=DMARC1; p=none; sp=none; pct=100; rua=mailto:<reports mailbox>;` (https://postmarkapp.com/guides/dmarc). Gmail/Yahoo require DMARC above 5,000 messages a day.
- Existing DNS, from `docs/research/M2-26-weekly-operator-digest.md` (verified live then, not re-checked): `just-us.fyi` is on Namecheap DNS with forwarding MX and `v=spf1 include:spf.efwd.registrar-servers.com ~all`; no `_dmarc` record. The DKIM and Return-Path names do not collide with those (inferred). That card's SES DKIM CNAMEs use other selectors.

## 5. Webhooks and suppressions (question 4)

### 5.1 Payloads (samples copied from the docs; see section 8 about e-mail strings)

Bounce (D/webhooks/bounce-webhook):

```json
{"RecordType":"Bounce","MessageStream":"outbound","ID":692560173,"Type":"HardBounce","TypeCode":1,
 "Name":"Hard bounce","Tag":"Test","MessageID":"883953f4-6105-42a2-a16a-77a8eac79483",
 "Metadata":{"PropA":"some value","PropB":"some value"},"ServerID":23,
 "Description":"The server was unable to deliver your message (ex: unknown user, mailbox not found).",
 "Details":"Test bounce details","Email":"margareth@nasa.com","From":"alanturing@computers.com",
 "BouncedAt":"2026-11-05T16:33:54.9070259Z","DumpAvailable":true,"Inactive":true,"CanActivate":true,
 "Subject":"Saying Hello!","Content":"<Full dump of bounce>"}
```

Spam complaint (D/webhooks/spam-complaint-webhook) has the same keys with `"RecordType":"SpamComplaint"`, `"Type":"SpamComplaint"`, `"TypeCode":100001`, `"ID":692560174`, `"Inactive":true`, `"CanActivate":false`.

Subscription change (D/webhooks/subscription-change-webhook). Note `Recipient`, not `Email`, and no `TypeCode`:

```json
{"RecordType":"SubscriptionChange","MessageID":"883953f4-6105-42a2-a16a-77a8eac79483","ServerID":23,
 "MessageStream":"outbound","ChangedAt":"2026-11-05T16:33:54.9070259Z","Recipient":"margareth@nasa.com",
 "Origin":"Recipient","SuppressSending":true,"SuppressionReason":"HardBounce","Tag":"welcome-email",
 "Metadata":{"PropA":"some value","PropB":"some value"}}
```

- `SuppressionReason`: `HardBounce`, `SpamComplaint`, `ManualSuppression` (unsubscribes arrive as this). On reactivation `SuppressSending=false`, `SuppressionReason` and `Tag` are null, `Metadata` is `{}`. `MessageID` is null for reactivations and manual suppressions by `Customer`/`Admin`.
- Bounce types (D/api/bounce-api): `HardBounce` 1, `Transient` 2, `Unsubscribe` 16, `Subscribe` 32, `AutoResponder` 64, `AddressChange` 128, `DnsError` 256, `SpamNotification` 512, `OpenRelayTest` 1024, `Unknown` 2048, `SoftBounce` 4096, `VirusNotification` 8192, `ChallengeVerification` 16384, `BadEmailAddress` 100000, `SpamComplaint` 100001, `ManuallyDeactivated` 100002, `Unconfirmed` 100003, `Blocked` 100006, `SMTPApiError` 100007, `InboundError` 100008, `DMARCPolicy` 100009, `TemplateRenderingFailed` 100010.
- A bounce event does not imply deactivation: soft bounces and others arrive too; `Inactive` says whether Postmark deactivated the address. Spam complaints, subscription changes and manual deactivations do not trigger the Bounce webhook.
- `Content` is off unless `IncludeContent` is enabled. Bounce `ID` values may exceed 32 bits (update page slug `auto-incrementing-bounce-ids-will-exceed-32-bit-integers-soon-action-may-be-required`, listed in the sitemap; page not read).

### 5.2 Configuration, authentication, delivery

Sources: D/webhooks/webhooks-overview, D/api/webhooks-api, S/800-ips-for-firewalls.

- One webhook is **per message stream** (`MessageStream`, default `outbound`). Two streams need two webhooks (inferred).
- `POST /webhooks` fields: `Url`, `MessageStream`, `HttpAuth` `{Username,Password}`, `HttpHeaders` `[{Name,Value}]`, `Triggers` (`Bounce`, `SpamComplaint`, `SubscriptionChange`, `Open`, `Click`, `Delivery`, each `Enabled`; `IncludeContent` on the first two), `Verify` (default true).
- **No signatures** ("Postmark does not currently support HMAC webhook signature verification"). Basic auth may be in the URL (`https://<username>:<password>@...`) or in `HttpAuth`; use HTTPS.
- Webhook source IPs: `3.134.147.250`, `50.31.156.6`, `50.31.156.77`, `18.217.206.57`. "The origin IP address can change for each attempt."
- Verification: create/edit sends a test per enabled event and requires 200, else 422 with error 1364 and nothing saved. So the endpoint must be live before the webhook can be saved verified.
- Retried: 5xx, 408, 429, network failure. **Not retried**: other 4xx (a wrong password's 401 drops the event). Delays after each attempt: 1, 5, 10, 10, 10, 15 minutes. Header `X-PM-Retries-Remaining`.
- Duplicates happen. `X-PM-Webhook-Trace-Id` is "stable across retries of the same event".
- If an event type fails every attempt for 48 h after a warning e-mail, it is disabled; events during that time are **never sent later**.
- Slow endpoints count as failures; the docs advise answering 200 then processing. No timeout value is documented.

### 5.3 Suppression API (D/api/suppressions-api) and reactivation

- `GET /message-streams/{stream_id}/suppressions/dump`, filters `SuppressionReason`, `Origin` (`Recipient`, `Customer`, `Admin`), `fromdate`, `todate`, `EmailAddress`. Response `{"Suppressions":[{"EmailAddress","SuppressionReason","Origin","CreatedAt"}]}`. No pagination is documented.
- `POST /message-streams/{stream_id}/suppressions` with `{"Suppressions":[{"EmailAddress"}]}`, max 50; per item `Status` `Suppressed`/`Failed`, `Message`. HTTP 200 even with failures.
- `POST .../suppressions/delete`, max 50; `Status` `Deleted`/`Failed`. "SpamComplaint suppressions cannot be deleted."
- Deleting a `HardBounce` suppression equals reactivating; also `PUT /bounces/{bounceid}/activate`. A spam complaint is reactivated only by contacting support (S/903-an-address-has-been-marked-as-inactive-how-can-i-reactivate-it). Reactivation resends nothing.
- Suppressions are per stream (the endpoints are stream-scoped). Inferred: a bounce on `outbound` may not suppress on `broadcast`; the docs I read do not say.

## 6. Pricing and approval (question 5)

Source: https://postmarkapp.com/pricing.

| Plan | Price | Included | Extra per 1,000 | Sending domains |
|---|---|---|---|---|
| Free (developer) | $0 | 100/month, never expires | not allowed | see note |
| Basic | $15.00/month | 10,000 | $1.80 | 5 |
| Pro | $16.50/month | 10,000 | $1.30 | 10 |
| Platform | $18.00/month | 10,000 | $1.20 | unlimited |

- Note: the Free column of the comparison table reads "Up to 10 domains", more than Basic; treat that table's per-plan limits with caution.
- "We do not offer a tier between 100 emails/month ... and 10,000". Unused volume does not roll over. A $75 credit is offered to bootstrapped companies that charge for their product (we do not; inferred not applicable).
- Volume arithmetic (inferred): a weekly subscriber is about 4.3 digests a month plus one confirm, so 100/month covers roughly 18 subscribers; 10,000 covers roughly 2,300. Test sends to the sink, sandbox sends and fake bounces count.
- The "100-message limit" is the free plan's monthly volume, not a separate pre-approval allowance. Pre-approval restriction: recipients only on domains you have added and verified (S/1084-how-does-the-account-approval-process-work; error 412).
- Approval: manual, requested by the Account Owner in the app, "less than 24 hours on weekdays and a little longer on the weekends". Meanwhile: API, webhooks, `test@blackhole.postmarkapp.com`. Link tracking is only available after approval.
- **The documentation does not list what the request asks**, and has no civic or political rule that I found. What it checks: permission-based lists only, no bought or rented lists, CAN-SPAM compliance (https://postmarkapp.com/terms-of-service), traffic separated by stream, spam under 0.1%, bounces under 10% (S/1082). The broadcast guide recommends double opt-in and CAPTCHA.

## 7. Library versus our HTTP client (question 6)

- `postmark` latest **5.1.1**, published 2026-11-10, MIT, `engines.node >=18`, **no `dependencies` and no `peerDependencies`**, about 390 kB unpacked (https://registry.npmjs.org/postmark/5.1.1). Docs: D/integration/official-libraries.
- Repo `HttpClient` facts (`packages/shared/src/http/`): GET only (`method: HTTP_METHOD_GET` in `http-client.ts`; methods are `getJson`, `getXml`, `getText`, `getBytes`). Non-2xx raises `HttpStatusError` with only `status`, allow-listed headers (not `X-PM-ApiErrorCode`) and a body preview of at most 200 chars that is withheld unless the host policy has `captureBodyPreview`; turning it on would put the 406 address in an error message. A 422 therefore yields no typed `ErrorCode` today. Unknown-host defaults: 1 request/s, `logQueryString: false`.
- Recommendation (requested by the task): use our client with zod schemas derived from recorded responses, extended with a POST, typed access to a non-2xx JSON body, and per-call control of retries for non-idempotent sends. That is a change to `packages/shared`, not only an adapter. The library adds no dependencies, so its cost is mainly bypassing our rate limit, redaction, fixtures and zod boundary.

## 8. Fixtures (question 6, continued)

Nothing can be recorded now. Each fixture would carry: a `"documentation example"` label, source URL, fetch date 2026-12-28, request method and path, HTTP status, allow-listed headers only where the docs show them, and the body verbatim. No token, no real address.

Available verbatim:
1. `POST /email` 200: `{"To":"receiver@example.com","SubmittedAt":"2014-02-17T07:25:01.4178645-05:00","MessageID":"0a129aee-e1cd-480d-b08d-4f48548ff48d","ErrorCode":0,"Message":"OK"}`
2. `POST /email/batch` 200, mixed (D/api/email-api):

```json
[{"ErrorCode":0,"Message":"OK","MessageID":"b7bc2f4a-e38e-4336-af7d-e6c392c2f817",
  "SubmittedAt":"2010-11-26T12:01:05.1794748-05:00","To":"receiver1@example.com"},
 {"ErrorCode":406,"Message":"You tried to send to a recipient that has been marked as inactive. Found inactive addresses: example@example.com. Inactive recipients are ones that have generated a hard bounce, a spam complaint, or a manual suppression. "}]
```

3. The three webhook payloads in 5.1.
4. Suppression dump, create and delete responses (D/api/suppressions-api).

About e-mail strings: the pages obfuscate addresses (Cloudflare), showing `[email protected]`. The strings above are decoded from the page HTML. All are documentation placeholders. Item 2's address positions were checked against the page HTML.

**Not available** (no example body in the docs): 422 single-send for 406 or 300, 429, 500, 503, 401, and webhook HTTP headers. Card AC 1 asks for "recorded Postmark responses (success, 422 inactive recipient, 429, 5xx)". Only success and the batch 406 element exist as documentation; anything else would be hand-authored, which the repo's "never fabricated" fixture rule excludes. Real recordings need an account: a send to `HardBounce@bounce-testing.postmarkapp.com` then a second send should produce a genuine 406 (inferred from S/1239-how-to-test-bounces; that page says fake spam complaints are not supported and default to hard bounce, and `X-PM-Bounce-Type` selects other types). A real 429 or 5xx cannot be produced on demand.

## 9. How webhooks would reach the box (question 7)

Repo facts (`deploy/caddy/Caddyfile`, `packages/web`, `deploy/compose.yml`):

- Only `handle /lookup/results` is proxied to Node; everything else is `file_server`. A webhook path needs its own `handle` with `reverse_proxy`. The same is true of M4-01's subscribe, confirm and unsubscribe routes.
- **Page map (M2-25)**: an unlisted path is classified `other` with no `page_path` (only built pages are written), so nothing identifying is logged. A dedicated type needs a row in the Caddyfile `map` and an entry in `PAGE_TYPES` (`packages/ingest/src/page-views/page-view-key.ts`); `tools/deploy/caddyfile-page-map.test.ts` requires them to match.
- **Logging**: the access log deletes the whole `request` object and records no body, `Authorization` header or IP. The `default` logger excludes `http.log.access` and deletes URI, headers and IPs. Webhook bodies contain subscriber addresses, so app logging must also omit them; there is no e-mail redaction.
- **Basic auth**: Caddy passes `Authorization` through; either Caddy or Node could check it. Credentials embedded in the URL arrive as that header (inferred, standard HTTP).
- **IP allowlist**: the site has no `trusted_proxies`, so Caddy sees the real TCP peer and could match the four IPs.
- **Rate limit**: M2-09's limiter is application code keyed by client network, used by the lookup handler only; Caddy here has none. A webhook burst after a digest send would come from four IPs, and a 429 is retried by Postmark.
- **Origin check**: Astro 7.4.14 `checkOrigin` skips non-form content types, so a JSON webhook passes (read in `node_modules/astro/dist/core/app/origin-check.js`). A form-encoded request with no `Origin` and no `Sec-Fetch-Site` also passes, which covers an RFC 8058 one-click POST from a mail provider (M4-01) (inferred, not run).
- **Body limit**: the Node adapter's `bodySizeLimit` is 16 KiB for every route (`LOOKUP_REQUEST_BODY_LIMIT_BYTES`). Documented payloads are about 1 kB; with `IncludeContent` on they could exceed it.
- **Database**: `web.env` holds only `WEB_DATABASE_URL`, the `justus_web` read-only login, and subscriber tables are private to it. Writing subscriber status from the web process needs a new grant or login.
- **Secrets**: `host.env` is "non-secret box configuration (0644)" and is read by Caddy and every host script; secrets are in `web.env` and `jobs.env` (0600, written by `just-us-write-secrets`). The send token is needed by `web` (confirm mail) and `jobs` (digest).
- **502 page**: `handle_errors 502 503 504` answers 503 while Node restarts; Postmark retries 5xx, so a deploy does not lose events.
- **Staging**: `just-us.fyi` currently runs as `staging` (`docs/research/M2-28-marketing-fact-base.md`); a webhook URL would point there unless that changes.

## 10. Gaps and risks

1. Nothing verified live; all shapes are documentation examples, and 422/429/5xx bodies are not documented.
2. Digest stream classification is contradictory in Postmark's own pages.
3. Custom unsubscribe (card M4-01: our own one-click) depends on a second Postmark approval if the digest is on a broadcast stream; no timing is documented.
4. Card says tracking off "at the account"; the documented control is per server.
5. Card says "API key in host.env only"; that file is world-readable and documented non-secret.
6. Double-send window on ambiguous failures cannot be closed by the provider.
7. Lost webhooks (4xx, exhausted retries, disabled type) are not replayed; the suppression dump is the only documented way to reconcile.
8. Not documented: API rate limits, webhook timeout, approval questions, cross-stream bounce suppression, suppression dump size limits.
9. Holidays (Dec 31, Jan 1) may stretch approval; the docs promise only weekday and weekend timing.
