# M4-01 design: subscribe, confirm, unsubscribe

Date: 2026-12-28. Card: `kanban/cards/M4-01-subscribe-confirm-unsubscribe.md`. Research:
`docs/research/M4-01-subscribe-flow.md` (cited as R§n). Builds on `M4-02-postmark-sender.md` (cited as **M4-02 §n**),
which defines the package `@just-us/mail`, migration 0007, the role `justus_subscribe`, the second pool, the state
machine and the webhook. Form, handler and copy conventions are M2-09's.

## 1. Context and scope

Delivers:

- A plain form on the lookup results page: one email field.
- `POST /subscribe`: stores a pending subscriber with four district ids and sends a confirm link.
- `/subscribe/confirm/<token>` and `/unsubscribe/<token>`: GET shows one button, POST acts. The unsubscribe POST is
  also the RFC 8058 one-click target.
- `subscriber-purge` (daily) and `subscriber-delete` (on request), run in the jobs container.
- New privacy copy, and backups that keep the deletion promise.

**Non-goals**

- Composing or sending a digest (M4-03). Accounts, passwords, preferences, choosing legislators.
- The `manage` token purpose. It stays defined and unused.
- Any script on these pages.
- Detecting redistricting. Asking again for an active address already replaces its districts, which M4-03 can use.

### 1.1 Where this departs from the orchestrator's decisions

| Decision | Here | Why |
|---|---|---|
| 5: a new subscribe moves `unsubscribed` → `pending` | **Asking changes nothing on an existing row.** The new districts wait on the token; confirming applies them | Anyone can type anyone's address. Otherwise a stranger could pause a subscription or change its districts |
| 2: the hidden field lasts 1 hour | **24 hours** | WCAG 2.2.1 (level A) asks that a time limit can be turned off, adjusted or extended, unless it is over 20 hours. The signature only shows that our server made the value. The ids are public, so a longer life gives an attacker nothing |
| 2: five district ids | **Four.** Both senators share one district | R§3.1 |
| 3: the confirm mail is sent inline | Sent by the web process after the commit, but **the response does not wait for it** | Waiting would make a complained or capped address answer faster than the others |
| 3: the limiter from M2-09 | The same limiter code, a separate instance with a stricter rate | One lookup every minute is fine. One email to a stranger every minute is 1,440 a day |
| 5: `subscriber-delete <email>` | The address is read from **standard input** | An argument lands in sudo's journal line, the shell history and the process list |
| 4: our unsubscribe serves one-click | True for the confirm mail. For digests, one-click goes to Postmark, which tells us by webhook | M4-02 §4.5 |

## 2. Module layout

```
packages/mail/src/
  subscribers/link-token.ts               create, parse and hash the 32-byte tokens
  subscribers/request-subscription.ts     the write behind POST /subscribe
  subscribers/confirm-subscription.ts     the write behind the confirm button
  subscribers/unsubscribe.ts              the write behind both kinds of unsubscribe
  subscribers/purge-subscribers.ts        owner only
  subscribers/delete-subscriber.ts        owner only
  messages/confirm-message.ts             pure: the confirm mail, text and HTML
  cli.ts                                  adds subscriber-purge, subscriber-delete

packages/web/src/
  server/forms/read-form-request.ts       taken out of handle-lookup-request.ts: method, type, size, FormData
  server/subscribe/subscribe-paths.ts     paths and link builders
  server/subscribe/district-selection.ts  sign and verify the hidden field
  server/subscribe/subscribe-form-schema.ts
  server/subscribe/subscribe-settings.ts
  server/subscribe/subscribe-services.ts  memoised services, as lookup-services.ts
  server/subscribe/handle-subscribe-request.ts
  server/subscribe/handle-link-request.ts     confirm and unsubscribe
  server/subscribe/subscribe-response.ts      pure: outcome → status, headers, view
  server/subscribe/subscribe-copy.ts          every sentence
  server/subscribe/subscribe-log.ts           the one log line
  components/subscribe/subscribe-form.astro   used on the results page and the 422 page
  components/subscribe/subscribe-page.astro   message and one-button pages
  pages/subscribe.astro
  pages/subscribe/confirm/[token].astro
  pages/unsubscribe/[token].astro
```

Changed: `handle-lookup-request.ts`, `lookup-response.ts`, `lookup-view-model.ts` and `lookup-resolved.astro` (the
offer); `methodology-copy.ts`, `methodology-content.ts`; the marketing kit (§7.3); `Caddyfile`; `page-view-key.ts`;
`deploy/jobs/entrypoint.sh`; `just-us-subscribers.service`; `just-us-dump` and the `dump-production` recipe (§4.6);
`just-us-smoke`; the tests named in §8.

**Dependencies:** none. **Schema changes:** none beyond migration 0007 (M4-02 §3.1).

## 3. Public interfaces

### 3.1 The hidden field

```ts
/** Four districts.id values, one map cycle. */
export interface DistrictSelection {
  readonly districtIds: readonly [string, string, string, string];
  readonly districtCycle: string;
}
export const DISTRICT_SELECTION_LIFETIME_MS = 24 * 60 * 60 * 1_000;

/** 'v1.<expires, epoch seconds>.<cycle>.<id>,<id>,<id>,<id>.<base64url HMAC-SHA-256 of all before it>' */
export function signDistrictSelection(
  selection: DistrictSelection, secret: Secret<'SUBSCRIBE_FORM_SECRET'>, now: number,
): string;
export function verifyDistrictSelection(
  value: string, secret: Secret<'SUBSCRIBE_FORM_SECRET'>, now: number,
): Result<DistrictSelection, 'malformed' | 'bad-signature' | 'expired'>;
```

The signature is checked with `timingSafeEqual` before anything is parsed. The value holds district ids, a year and a
time: nothing about the address. It is not tied to a visitor.

### 3.2 Form and tokens

```ts
export const SUBSCRIBE_FIELDS = { email: 'email', selection: 'districts' } as const;
export type SubscribeFormParse =
  | { readonly kind: 'parsed'; readonly rawEmail: string; readonly rawSelection: string }
  | { readonly kind: 'malformed' };   // a file, a repeated field, over 1,000 characters

/** 32 random bytes, base64url: 43 characters. Only the SHA-256 of a confirm token is stored. */
export type LinkToken = Secret<'link token'>;
export function createLinkToken(): LinkToken;
export function parseLinkToken(raw: string | undefined): LinkToken | null;
export function hashLinkToken(token: LinkToken): string;
```

### 3.3 Store functions

```ts
export type SubscriptionRequestOutcome =
  | {
      readonly kind: 'send-confirmation';
      /** The stored address: for an existing row, not the one just typed. */
      readonly email: EmailAddress;
      readonly confirmToken: LinkToken;
      readonly unsubscribeToken: Secret<'unsubscribe token'>;
      /** The row is 'bounced': Postmark must be told to try the address again first. */
      readonly liftSuppression: boolean;
    }
  | { readonly kind: 'recipient-capped' }
  | { readonly kind: 'complained' }
  | { readonly kind: 'service-capped' };

export function requestSubscription(
  db: DatabaseExecutor,
  input: { readonly email: EmailAddress; readonly selection: DistrictSelection; readonly now: Date },
): Promise<SubscriptionRequestOutcome>;

export function confirmSubscription(
  db: DatabaseExecutor, input: { readonly token: LinkToken; readonly now: Date },
): Promise<'confirmed' | 'already-confirmed' | 'link-not-valid'>;

export function unsubscribe(
  db: DatabaseExecutor, input: { readonly token: LinkToken; readonly now: Date },
): Promise<'unsubscribed' | 'already-stopped' | 'not-found'>;

export function purgeSubscribers(db: Database, now: Date):
  Promise<{ readonly subscribersDeleted: number; readonly tokensDeleted: number }>;
export function deleteSubscriber(db: Database, email: EmailAddress): Promise<'deleted' | 'not-found'>;
```

All of them run inside `withSubscriberStoreErrors` (M4-02 §5), so a database error never carries an address or token.

### 3.4 Outcomes and responses

Every response is `no-store` and `noindex`, as in M2-09.

`POST /subscribe`:

| Outcome | Status | Page |
|---|---|---|
| `accepted` (new, pending, active, unsubscribed, bounced) | 200 | "Check your email" |
| `complained`, `recipient-capped` | 200 | **the same page, byte for byte** |
| `invalid-email` | 422 | the form again, with the error and the same hidden field |
| `invalid-selection` | 400 | "Look up your address again", with a link to `/lookup` |
| `malformed-form` | 422 | the same page as `invalid-selection` |
| `rate-limited` | 429, `Retry-After` | wait and try again |
| `service-capped`, `mail-off`, database down | 503 | try again later |
| wrong method: GET or HEAD | 303 to `/lookup` | |
| other method, type, size | 405, 415, 413 | as the lookup |
| `failed` | 500 | something went wrong |

`service-capped` does not depend on the address, so its different page reveals nothing.

Link pages:

| Request | Outcome | Status |
|---|---|---|
| GET confirm or unsubscribe, any token | the button. **No database read** | 200 |
| POST confirm | `confirmed`, `already-confirmed`: the same page | 200 |
| POST confirm | `link-not-valid` | 410 |
| POST unsubscribe | `unsubscribed`, `already-stopped`: the same page | 200 |
| POST unsubscribe | `not-found`: says so, with our contact address | 404 |

A GET changes nothing because mail scanners open links (R§4.3). It also does not say whether the token exists.

### 3.5 Log

```ts
export const SUBSCRIBE_LOG_KEYS = ['action', 'outcome', 'delivery', 'httpStatus', 'durationMs', 'errorName', 'errorCode'] as const;
```

`action` is `subscribe | confirm | unsubscribe | confirm-email`. The detached send writes its own line with
`action: 'confirm-email'` and `delivery` (`sent` or a `SendFailure` kind). Errors are logged by name and code, never as
an object. There are no district codes on this line: the lookup's line already has them, and together with the time
they could be matched to a subscriber (R§3.2).

## 4. Data flow

### 4.1 Subscribe

1. The lookup resolves. If mail is configured, `handleLookupRequest` signs the four ids and the cycle and adds
   `subscriptionOffer: { selectionValue }` to the view. If mail is off, the form is not shown. If signing fails, the
   lookup still answers, without the form, and one error line is written.
2. `lookup-resolved.astro` shows the form after the legislators.
3. `POST /subscribe`: method, type, size, form, **selection**, then **email**, then the rate limit. Invalid input costs
   no token, as in the lookup.
4. `requestSubscription`, one transaction:
   1. more than `maxConfirmEmailsPerDay` tokens in the last 24 hours → `service-capped`;
   2. `INSERT … ON CONFLICT (lower(email)) DO NOTHING` with status `pending` and a new unsubscribe token;
   3. `SELECT … FOR UPDATE` the row by `lower(email)`, which makes two requests for one address take turns. If the purge
      deleted the row in between, start the transaction again, once;
   4. `complained` → stop;
   5. three confirm tokens in the last 24 hours → `recipient-capped`;
   6. insert the token: hash, `expires_at = now + 24 h`, `district_ids`, `district_cycle`.
5. Answer. **After** the commit, and without waiting, `deliverConfirmation` runs: for a bounced row it removes the
   suppression on the transactional stream, then sends. It catches everything and writes its line.

If the process stops between 5 and the send, the mail is lost. The page says to try again if nothing arrives, and the
cap allows it. A job queue would close that gap for much more machinery.

### 4.2 Confirm

One transaction:

1. Find the token by hash. Not there → `link-not-valid`.
2. Lock the subscriber row first, then the token. Every writer uses this order.
3. Used, and the subscriber is `active` → `already-confirmed` (a double press or a reload).
4. Used, expired, or `nextSubscriberStatus(…, 'confirmed')` is null (`complained`) → `link-not-valid`.
5. Set `active`, `confirmed_at = now`, `district_cycle`, `districts_resolved_at = token.created_at`. Clear
   `unsubscribed_at` and the two suppression columns.
6. Replace the districts: `upsertByNaturalKey(subscriber_districts)` then `markRowsRemoved` scoped to the subscriber.
   Both are updates and inserts, so the role needs no DELETE. A returning district is restored.
7. Set `used_at` on this token and on every other unused confirm token of the subscriber.

A suppression left at Postmark from an earlier unsubscribe is lifted by the reconcile that runs before each issue
(M4-02 §4.2), so confirming needs no call to Postmark.

### 4.3 Unsubscribe

- The token is `subscribers.unsubscribe_token`. It does not expire and works repeatedly.
- Any POST counts: our button, or a mail program's `List-Unsubscribe=One-Click`, as multipart or urlencoded. The body
  is not parsed, so a provider's odd body cannot block it. It is not rate-limited.
- `active` or `pending` → `unsubscribed`, `unsubscribed_at = now`, and unused confirm tokens are marked used. Other
  states are left alone and get the same page.
- The answer is a 200 with no redirect and no cookie, as RFC 8058 asks. `checkOrigin` admits a POST with neither
  `Origin` nor `Sec-Fetch-Site` (R§3.4). Links use `SITE_ORIGIN` without a trailing slash, so no Caddy redirect
  applies.
- Postmark's own unsubscribe reaches the same status by webhook.

### 4.4 Purge (daily, before `sends-reconcile` in `just-us-subscribers.service`)

```sql
DELETE FROM subscribers s
WHERE s.confirmed_at IS NULL AND s.status IN ('pending', 'unsubscribed')
  AND s.created_at < now() - interval '7 days'
  AND NOT EXISTS (SELECT 1 FROM magic_link_tokens t WHERE t.subscriber_id = s.id AND t.expires_at > now());
DELETE FROM magic_link_tokens WHERE expires_at < now();
```

A never-confirmed `bounced` or `complained` row stays, because M4-02's card keeps the reason unless the person asks. A
token lives exactly as long as the 24-hour cap looks back, so purging tokens never resets the cap.

### 4.5 Deletion request

The person writes to the contact address. The operator runs `sudo just-us-job subscriber-delete` and types the address
at the prompt. It deletes the row; districts, tokens and `sends` go with it. It prints `deleted` or `no such
subscriber`, never the address. Postmark's suppressions stay, so an address that reported spam is still refused there.

### 4.6 Backups

A deleted address lives on in the dumps. Daily and predeploy dumps go after 35 days plus 30 as an old version, about
ten weeks. **Monthly dumps last 400 plus 30 days: 14 months.** The first of each month, `just-us-dump` uploads the
daily file twice. Instead it takes a second dump for `dumps/monthly/` with
`--exclude-table-data` for `subscribers`, `subscriber_districts`, `magic_link_tokens` and `sends`. The recipe gets a
variable for it. A restore from a monthly dump has no subscribers; a restore from a daily one does.

**After restoring any dump, deletions and unsubscribes made since that dump are undone.** The restore runbook gets a
step: before the next digest, run `sends-reconcile` and repeat the deletions received since the dump's date.
Unsubscribes made only through our own link cannot be recovered this way. The runbook says so.

## 5. Error taxonomy

- Typed outcomes: everything in §3.3 and §3.4.
- Thrown and turned into the 500 or 503 page inside the handler: `SubscriberStoreError`, the two
  `WEB_SUBSCRIBER_*` errors (M4-02 §5), `EnvValidationError`.
- The handlers never throw. The adapter would print the request URL, which here holds a token (M2-09 F4).
- Zod issues are never logged, because they can quote the input.

## 6. Idempotency, rate limits, abuse

| Limit | Value | Protects |
|---|---|---|
| Per network (IPv4 or /64) | 10 at once, then 10 an hour | strangers' inboxes; a library can still sign up a room |
| Per address | 3 confirm mails in 24 hours | one person's inbox |
| Whole service | 300 confirm mails in 24 hours | our standing at Postmark, which pauses an account at 10% bounces (M4-02 research §2.2) |

They are constants in `subscribe-settings.ts` and `mail-settings.ts`, reviewed like the lookup's.

Repeats: the same form twice makes two tokens and two mails, up to the cap. Confirm and unsubscribe twice show the same
page. The purge is a no-op the second time.

**What an outsider can still learn:** nothing from the page, status or headers. The database work differs by a few
milliseconds between a new and an existing address. That is accepted.

## 7. Configuration and copy

### 7.1 Configuration

Variables are in M4-02 §7.1. The links use `Astro.site` (the build's `SITE_ORIGIN`). If it is the `example.invalid`
placeholder, mail counts as off, so no email can carry a dead link.

Caddy: `/subscribe`, `/subscribe/confirm/*` and `/unsubscribe/*` join `/lookup/results` in one proxied `handle` with a
named matcher. Page map rows, before `default`, all with an empty path:

```caddyfile
		/subscribe subscribe ""
		~^/subscribe/confirm/ subscribe_confirm ""
		~^/unsubscribe/ unsubscribe ""
```

`PAGE_TYPES` in `page-view-key.ts` gets the same three words. `page_type` is text, so no migration. The 502–504 page
says "Address lookup is restarting"; it becomes "This page is restarting", because more pages use it now.

`Referrer-Policy` stays `same-origin`: `no-referrer` breaks form POSTs in older Safari (M2-30). The token page's
address can then appear in a `Referer` sent to our own site only, and Caddy keeps nothing but other sites' host names.

### 7.2 Pages (English, final unless Dakota edits)

Form, on the results page:

- Heading: "Get an email digest"
- "We can email you what these legislators did: their floor votes, and each action on bills they introduced or signed on
  to. We send it once a week while the Indiana General Assembly meets, and once a month otherwise. If they did nothing
  in that time, we send nothing."
- Label: "Email address". Hint: "Enter one email address. We will send it a link to confirm. We store your email
  address and your districts, not your street address." Then a link: "Read what happens to your email address"
  (`/methodology#email-digest`).
- Button: "Send me the link"

| Page | Title | Text |
|---|---|---|
| Accepted | Check your email | If that address can get our digest, we sent it a link. Open the link and press the button to confirm. The link works for 24 hours. If no email comes in a few minutes, check your spam folder. |
| Email problems | Error: Check your email address | "Enter your email address." / "Enter an email address in the form name@example.com." / "That email address is too long. Enter a shorter one." |
| Selection problem | Look up your address again | We could not read which districts you asked about. Look up your street address again, then enter your email address. |
| Confirm, GET | Confirm your email digest | Press the button to start your email digest. [Start the digest] |
| Confirmed | You will get the email digest | We will email you when your legislators have votes or bill actions to list. Every email has a link to stop. |
| Link not valid | This link does not work | The link may be more than 24 hours old, or it may have been used already. Look up your street address to ask for a new one. |
| Unsubscribe, GET | Stop the email digest | Press the button to stop all email from us. [Stop all email] |
| Stopped | You will get no more email from us | We stopped the email digest. An email that was already on its way may still arrive. |
| Not found | This link does not work | We could not find this subscription. If you still get email from us, write to {contact} and we will stop it. |

The confirm mail, plain text; the HTML part has the same words, two links and no images:

```
Subject: Confirm your email digest

Someone asked us to send this address an email digest about the legislators for four Indiana districts.

If that was you, open this link and press the button:
{origin}/subscribe/confirm/{token}

The link works once, for 24 hours.
If it was not you, you can ignore this email. Nothing changes unless you confirm.

To get no more email from us, open this link:
{origin}/unsubscribe/{unsubscribe token}

just us, {origin}
```

It is true for every state the address can be in, including an active subscriber whose districts would change.

### 7.3 Privacy copy

`methodology-copy.ts`, section `privacy`:

- `NO_ACCOUNTS_SENTENCE` becomes: "There are no accounts. We do not ask for your name. We ask for your email address
  only if you want our email digest."
- Heading: "What happens to a street address you enter". "We never store your address or write it in a log." becomes
  "We never store your street address or write it in a log." Without "street" it would now be read as false.
- "Our server sends your address to one place" becomes "Our server sends your street address to one place".

New section after it, id `email-digest`, heading "What happens to your email address":

1. "After you look up your lawmakers, you can ask for an email digest about them. We then store your email address and
   the four districts your lawmakers represent."
2. "We also store the dates you asked, confirmed, and stopped, and a record of each email we sent you. We do not store
   your name, your street address, or your ZIP code with them."
3. "First we send one email with a link to confirm. If you do not confirm, we delete your email address about a week
   later."
4. "A company called Postmark delivers our email. It receives your email address and a copy of each email, and it keeps
   them for 45 days. It keeps a longer list of addresses that bounced, reported spam, or stopped our email through its
   link. We do not sell your email address. We share it with no one but Postmark."
5. "We do not track whether you open an email or click a link in it."
6. "Every email has a link to stop. You do not need to log in. We stop at once, and we keep your address marked as
   stopped. If an email to you bounces or is reported as spam, we keep your address so that we do not write to it
   again."
7. "To have your email address deleted, write to {contact}. We aim to delete it within two weeks. Copies in our backups
   are gone about ten weeks after that."
8. "Our server writes a log line when you sign up, confirm, or stop. It records what happened, whether it worked, and
   when. It never records your email address."

The decision said "an email address and the districts, nothing else". The rows also hold dates, a status and a record
of each send, so the copy says that. All of §7.2 and §7.3 was run through `plain-language.ts` on 2026-12-28: no
sentence over 25 words, a mean near 10, no word from either judgement list.

Tests that pin this copy and change with it:

| Test | Change |
|---|---|
| `methodology-copy.test.ts` "no accounts and no sign-ups" | the new sentence; the only email sentence in `privacy` is the "only if you want" one |
| … "never says an address … is kept" | runs on `privacy` as now. `email-digest` gets its own test: "email address" is allowed, "street address" and "ZIP" only in a negated sentence |
| … "says the address is not saved" | "street address" |
| … new | every `SUBSCRIBE_LOG_KEYS` entry has a phrase in the section, as `LOOKUP_LOG_DISCLOSURE` does; 45 days, the purge age and the backup period come from constants or the stack template |
| `methodology-claims.adversarial.test.ts` | lifecycle days in `staging-stack.yaml` (35 + 30) match "about ten weeks"; the monthly dump excludes the four tables; the purge is on a timer |
| `METHODOLOGY_SECTION_IDS` and the page tests | the new id |
| Marketing kit: `marketing-sources.ts` `no-accounts` | quote "There are no accounts." |
| … `digest-plan` | becomes `digest`, evidence in the methodology copy |
| … `faq.md`, `social-posts.md` | "There are no accounts." and "Readers can ask for an email digest after they look up their legislators." |
| … `forbidden-claims.ts` rule 3 and item 3 of the fact base's §10 | drop "Digest is coming only"; allow that one digest sentence. "Newsletter" and "alerts" stay forbidden |
| `docs/runbooks/user-journey-acceptance.md` and its test | regenerate the quoted privacy text; add the sign-up journey |

### 7.4 Accessibility

- Complete HTML, no script, no island. It works the same with JavaScript off.
- The 422 page follows M2-09: `Error:` in the title, a focused summary linking to the field, inline text, `aria-invalid`.
  The address is not echoed. The hidden field is carried over, so nobody has to look up their street address again.
- `type="email"`, `autocomplete="email"`, `autocapitalize="none"`, `spellcheck="false"`, `required`.
- Buttons and the input are `min-h-11` (44 px). One `h1` a page; the form's heading is an `h2`.
- Time limits are 24 hours, over WCAG 2.2.1's 20-hour line. No puzzle or code to copy (3.3.8).
- The results page stays inside its 90 KiB budget; the form adds under 1 KiB and no asset.
- The reviewer records a VoiceOver pass of the form, the 422 page and the confirm page.

## 8. Test plan

| Criterion | Tests |
|---|---|
| Transitions idempotent; tokens single-use and expiring | `subscription-lifecycle.integration.test.ts`, as the real login role: new → confirm → confirm again → unsubscribe twice → ask again → confirm; expired, used and foreign tokens; asking for an `active` address leaves its status and districts alone until confirmed; two confirms at once; two requests at once for one new address |
| … every state | `subscriber-transition.test.ts` (M4-02 §8.3) |
| No address, ZIP, coordinates or IP stored or logged | `subscribe-route.integration.test.ts` on the built server with a fake sender: canary email, tokens and selection sent through every outcome, then the whole server output and every row scanned; the same with the database stopped and with a forced unique violation |
| … | `lookup-privacy-audit.test.ts`: the new `reveal()` sites, `subscribe-log.ts` as an allowed logger, no query read |
| Page-view log by type only | `caddyfile-page-map.test.ts`; `caddyfile.access-log.container.test.ts` with tokens in the paths: the line has the type, no path, no token |
| One-click headers in a recorded payload | `confirm-message.test.ts` and `postmark-sender.test.ts`: both headers in the request for the confirm mail. The digest's headers are Postmark's: checked in a delivered message at rollout (§11) and saved as a fixture |
| `sends` never targets an unsubscribed row | `deliver-send.integration.test.ts` (M4-02), run after a real `unsubscribe()` |
| Copy updated | §7.3's table |

Also:

| Test | Kind |
|---|---|
| `district-selection.test.ts`: round trip; any changed character; another secret; expired; no address-shaped content | unit |
| `subscribe-response.test.ts`: `accepted`, `complained` and `recipient-capped` render the same bytes; every status and header | unit |
| `handle-subscribe-request.test.ts`: a sender that never answers does not delay the response; a rejecting sender gives one log line and no unhandled rejection; order of checks; invalid input costs no token | unit |
| `subscribe-pages.a11y.test.ts`: axe on every view, in the two contexts of the form | unit |
| one-click on the built server: multipart and urlencoded, no `Origin`, no `Sec-Fetch-Site` → 200, no redirect, no cookie; `Origin: null` → 403 as documented | integration |
| `purge-subscribers.integration.test.ts`: each status at 6 and 8 days, with and without a live token; confirmed rows never go | integration |
| `delete-subscriber.integration.test.ts`: cascade; case-insensitive; output has no address; an address given as an argument is refused | integration |
| `caddyfile.container.test.ts`: the three routes reach Node, others do not; the restart page's words | container |
| `host-scripts.container.test.ts`: the monthly dump restores with four empty tables | container |
| `soft-delete` convention tests: `purge-subscribers.ts` and `delete-subscriber.ts` are the only allowed deletes of these tables | unit |
| `just-us-smoke`: GET `/subscribe` → 303; GET `/unsubscribe/<dummy>` → 200, `no-store`, `noindex`; the dummy token is in no log | smoke |

Fixtures: the existing recorded lookups feed the results page. No new recording except the delivered digest headers.

## 9. Alternatives considered

- **Applying a request at once to an existing row.** §1.1. It lets a stranger change someone's subscription.
- **District codes in the form without a signature.** They are public, but a script could then skip the lookup and its
  rate limit. The signature costs one HMAC.
- **A server-side store for the lookup result.** That is a session. The site has none and says so.
- **Confirming on GET.** Mail scanners would confirm for people who never agreed.
- **The confirm mail from a queue and a worker.** Survives a restart. Not worth a table and a daemon for a mail the
  person can ask for again.
- **A CAPTCHA.** Third-party script, and a barrier (WCAG 3.3.8).
- **Hashing `unsubscribe_token`.** Every digest has to print it, so it must be readable.
- **`mailto:` unsubscribe.** Needs inbound mail handling.

## 10. Open questions for Dakota

1. **Do you want a postal address in our emails?** US law (CAN-SPAM) requires one in commercial email, and Postmark's
   terms ask senders to follow that law. Our digest sells nothing, so it may not apply. This is not legal advice. Yes
   means a PO box or similar in every footer, not your home. The design works either way: one line of copy.
2. **May we promise these, on the public privacy page?** "We do not sell your email address. We share it with no one
   but Postmark." and "We aim to delete it within two weeks."
3. **Is it acceptable that monthly backups no longer contain subscribers?** Today they last 14 months, so a deleted
   address would stay in them that long. Recommendation: yes. The cost: if a problem goes unnoticed for more than about
   ten weeks, the subscriber list cannot be restored from a backup.

## 11. Rollout

1. M4-02's rollout is complete, including Postmark's approval. Until then Postmark refuses outside addresses, and a
   visitor would be told a link was sent when it was not.
2. Merge and deploy. Because mail is configured, the form and the new privacy copy appear in the same release.
3. On the live site, sign up with `mailtest@just-us.fyi`: confirm, unsubscribe by the button, sign up again. Check the
   received message's `List-Unsubscribe` headers and that DKIM covers them.
4. Send one test message on the broadcast stream and use the mail program's own unsubscribe button. The status becomes
   `unsubscribed` by webhook. Save the received headers as the fixture for criterion 3.
5. Run `sudo just-us-job subscriber-delete` for the test address, then `sudo just-us-smoke`.

**Turning it off:** remove the mail lines from `web.env` and restart web. The form disappears. Unsubscribe links stop
working too, so do this only when no digest has been sent; otherwise revert the form alone.

### 11.1 For the orchestrator

- CLAUDE.md, "Deletion", replace the list with: "Permitted hard deletes: expired magic-link tokens, subscribers who
  never confirmed (after 7 days), account-deletion requests, test databases."
- CLAUDE.md, "Privacy": "we store an email address, its districts, and dates for digest subscribers; never street
  addresses, coordinates, ZIPs, or IPs."
- `docs/design/schema.md` rule 6: the same list of permitted deletes.
- M4-03 inherits: call `reconcileSends` first; both unsubscribe links in the footer (M4-02 §4.5); `not_active` as a
  `skip_reason`; the cadence sentence in §7.2 must match what it builds.

## Amendments at review (2026-12-28)

- §4.3: any POST body on `/unsubscribe/<token>` unsubscribes (the token is the credential); originless POSTs pass on all
  three routes, harmless because `/subscribe` needs the signed field and the others a token.
- §4.4 purge: `SELECT … FOR UPDATE` the candidates, then DELETE in a second statement that repeats `NOT EXISTS (live
  token)`, so a fresh token can never vanish (two-connection test).
- §5 stop promise: an `unsubscribed` row gets at most one confirm link per 7 days (counting only links sent after the
  stop; expired tokens are kept 7 days so the purge cannot reset the cap) and is never purged. Unsubscribing invalidates
  live confirm tokens; confirming a link applies the districts of the request that issued it and invalidates the other.
- §6: the 300/day service cap is atomic (single UPDATE … RETURNING); eight concurrent requests at 299 admit one.
- §7.2/§7.3 wording: stop page "You will get no more digests from us" + "If someone enters this address in our form
  again, we will send one link to confirm, at most once a week. An email that was already on its way may still
  arrive."; unsubscribe page "Press the button to stop the email digest." / button "Stop the digest"; wrong-form page
  "To sign up, look up your address and use the form after your list of legislators."; `autocapitalize` dropped.
- NEW `DIGEST_SIGNUP_OPEN` (host.env, default closed, built into each release; change it then `sudo just-us-site-release
  --force`): closed → no form, `/subscribe` 404, confirm/unsubscribe keep working, methodology and FAQ keep "An email
  digest is planned but is not available yet."; the kit's `--publish` gate reads `reading.digestSignupOpen`. Open copy
  is the M4-01 text. If sign-up is ever opened and later closed, the methodology sentence "We do not ask for your …
  email address" needs a replacement first (open point).
- Follow-up: a bounced address is mailed again only after Postmark lifts the suppression; complained never.
