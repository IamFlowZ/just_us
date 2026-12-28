# M4-01 research: subscribe, confirm, unsubscribe by magic link (2026-12-28)

Tags: **[code]** read in the repo on 2026-12-28; **[run]** executed locally on 2026-12-28; **[db]** SELECT on the dev
database `justus` (localhost:5433); **[docs]** fetched documentation, URL given; **[memory]** not verified.
No provider or Census API was called.

## 1. Summary

1. All five subscriber tables exist in migration `0000` (plus `subscriber_districts.removed_at` in `0001`). No code
   writes or reads them; dev row counts are 0.
2. The web server cannot write them today: its role `justus_web` is read-only, is revoked from all five, and
   `assertReadOnlyRole` throws if the role can write or read a private table.
3. The status enum says `active`, not `confirmed`: `pending | active | unsubscribed | bounced | complained`.
4. The results page view carries no district ids or codes; the handler's `outcome.lookup` has them. Nothing is stored
   between requests.
5. `DrizzleQueryError` puts bound parameters in its message, so a failed insert logs the e-mail address in clear. The
   redaction hook leaves e-mail addresses alone.
6. Astro 7.4.14's `checkOrigin` lets a POST with neither `Origin` nor `Sec-Fetch-Site` through (an RFC 8058 receiver
   POST), and rejects `Origin: null` or a foreign origin.
7. Caddy proxies only `/lookup/results` to Node. A new on-demand route needs a Caddyfile handler and page-map rows.
8. Postmark broadcast streams add their own unsubscribe link, headers and suppression by default; custom ones need
   support approval.
9. RFC 8058 needs an HTTPS URI, `List-Unsubscribe-Post`, DKIM coverage of both, no redirect, no cookies.
10. Gmail excludes transactional mail (a confirmation) from one-click; its bulk threshold is over 5,000/day.
11. The methodology page says "We do not ask for your name or your email address", pinned by a test.
12. Nothing reads `district_cycle`; neither M2-14 nor M2-23 designs subscriber mismatch handling.

## 2. Schema

### 2.1 Tables [code: `packages/db/src/schema/subscribers.ts`, `drizzle/0000_initial_schema.sql`; db]

| Table | Columns |
|---|---|
| `subscribers` | `id`, `email` (text, not null), `status` (default `pending`), `confirmed_at`, `unsubscribed_at`, `unsubscribe_token` (text, **not null**, unique, **stored in clear**), `districts_resolved_at`, `district_cycle`, `geocode_match_type`, `created_at`, `updated_at` |
| `subscriber_districts` | `subscriber_id` (cascade), `district_id`, `removed_at`; PK (`subscriber_id`,`district_id`) |
| `magic_link_tokens` | `id`, `subscriber_id` (cascade), `token_hash` (unique), `purpose`, `expires_at` (not null), `used_at`, `created_at` |
| `digest_issues` | `id`, `cadence`, `period_start`, `period_end`, `status` (default `draft`), timestamps; unique (`cadence`,`period_start`) |
| `sends` | `id`, `issue_id` (no cascade), `subscriber_id` (cascade), `status` (default `queued`), `skip_reason`, `provider`, `provider_message_id`, `content_sha256`, `queued_at`, `sent_at`, `delivered_at`, `error`; unique (`issue_id`,`subscriber_id`) |

- Index `subscribers_email_idx`: unique on `lower(email)`.
- Enums [code: `enums.ts`]: `subscriber_status` = `pending, active, unsubscribed, bounced, complained`;
  `token_purpose` = `confirm, manage` (no `unsubscribe` purpose); `digest_cadence` = `weekly, monthly`;
  `issue_status` = `draft, sending, sent, skipped`; `send_status` = `queued, sent, delivered, bounced, complained,
  failed, skipped`.
- Design doc vs migrations [code: `docs/design/schema.md` §Subscribers]: the DDL matches. `skip_reason` is free text;
  the schema comments give `'nothing_significant' | 'unconfirmed'`, while card M4-03 says `'nothing_happened'`.
- There is no database constraint on status transitions, no column for a bounce/complaint reason (M4-02 asks to keep
  one), and no suppression table.

### 2.2 Access, soft delete, hard delete [code]

- `TABLE_ACCESS` (`table-access.ts`): all five are `private`; `0004_web_reader_role.sql` revokes them from
  `justus_web_reader`. [db] that role has SELECT on `legislators` and no grant on the five.
- `0004` sets default privileges granting SELECT on new tables to the reader, so a new private table needs its own
  `REVOKE` (as `0006` does); `table-access.test.ts` enforces classification and the revoke list.
- Soft delete: only `subscriber_districts` has `removed_at`. M1-10 design: `subscribers` uses `status` as the soft
  state; `sends` is append-only; expired tokens may be hard-deleted.
- Permitted hard deletes: expired magic-link tokens, account-deletion requests, test databases. No code implements
  either subscriber-related one. Deleting a `subscribers` row cascades to districts, tokens and `sends`, and with it
  any record that the address bounced or complained. No permitted hard delete covers never-confirmed `pending` rows
  as such.

### 2.3 Web database role [code: `server/read-only-role.ts`, `server-database.ts`, `scripts/web-login-role.ts`, `deploy/env/web.env.example`]

The on-demand server connects with `WEB_DATABASE_URL` and asserts the role cannot INSERT/UPDATE/DELETE anything,
advance sequences, or SELECT a private table. `web.env.example`: "Never an API key or the owner URL."

## 3. Lookup results route

### 3.1 How legislators and districts reach the page [code]

`results.astro` → `handleLookupRequest` → `lookupLegislatorsForAddress` → `planLookupResponse` → `toLookupPageView`.

```ts
// outcome.lookup (packages/geo)
{ resolution: { districts /* four codes + censusGeoids */, matchedAddress /* Secret */, benchmark },
  legislators: { asOfDate, cycle, representations: {
    congressional | usSenate | stateSenate | stateHouse:
      { seat, district: { id, code, name, level, chamber, number, censusGeoid, cycle }, seatCount, legislators[] } } } }
```

- `DistrictSummary.id` is documented as "what M2 writes to subscriber_districts". `ResolvedView` passes only
  `districtName` and holders; ids and codes stop at the view model.
- Four districts, five legislators (two senators share `IN-US-SEN`, cycle `2022` [db]). `seatCount`/`holders` may show
  a vacancy, so "five" is not always true on screen.
- The page is a POST response with `no-store`; there is no session, cookie or server-side result. Whatever a second
  form submits has to travel from the client, so it is client-editable (district rows are public data).
- `subscribers.geocode_match_type` (`'exact' | 'non_exact'`) has no source: `AddressLookup` exposes no match type.
- `lookup-resolved.astro` has no island; the page ships no client script.

### 3.2 Logging [code: `lookup-log.ts`]

One line per request, closed vocabulary: `outcome, benchmark, benchmarksTried, seat, matchCount, districtCodes,
legislatorCount, rosterComplete, httpStatus, durationMs, err`. `lookup-log.ts` is the only file in `web/src` that
calls a logger. The resolved line holds `districtCodes` and a timestamp; a subscriber row holds `created_at` and the
same districts, so the two can be matched by time.

### 3.3 Rate limiter [code]

`perMinute(1, 10)` per IPv4 or IPv6 /64, keyed by HMAC under a per-process key, in memory, max 10,000 clients, plus a
gate of 8 concurrent lookups; body limit 16 KiB (adapter-wide). Invalid input costs no token. It limits by network
only: nothing limits mail per recipient address. A restart clears it.

### 3.4 CSRF / origin [code + run]

- `security.checkOrigin: true`, `allowedDomains` from `SITE_ORIGIN`, `csp: true`; no CSRF token anywhere.
- [run] `isForbiddenCrossOriginRequest` (astro 7.4.14) with a POST:

| Headers | Forbidden |
|---|---|
| urlencoded or multipart, no `Origin`, no `Sec-Fetch-Site` | no |
| `Origin: null`, no `Sec-Fetch-Site` | yes |
| `Sec-Fetch-Site: cross-site` | yes |
| foreign `Origin` | yes |

  M2-09 F3 (amended by M2-30) describes the `Origin: null` case; it does not mention that an absent `Origin` passes in
  this version. Non-browser clients can therefore POST to any on-demand route.
- Caddy sends `Referrer-Policy: same-origin` (M2-30: `no-referrer` broke form POSTs in older Safari) and CSP
  `form-action 'self'`. OWASP recommends `no-referrer` on token pages
  (https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html) [docs].

### 3.5 No-JS form conventions [code; `docs/design/M2-09-address-lookup.md` §4.1]

- Plain `<form method="post">`, visible `<label>`, hint tied by `aria-describedby`, `required`; the server validates
  again. The Vue island only enhances (`novalidate` once hydrated, never `fetch`).
- Error: HTTP 422, document title prefixed `Error:`, error summary (`tabindex="-1"`, `autofocus`, link to the field),
  inline `Error:` text, `aria-invalid="true"`. Input is never echoed back into the field.
- Pending: `aria-disabled` button, `role="status"` polite region, `pageshow` reset.
- Body parsed by zod; repeated field, file or over-long value is `malformed`; zod issues are never logged.
- GET/HEAD/query string on the POST route → 303 to the form. Every response `no-store` + `noindex`.
- The adapter prints the request URL for anything thrown outside the handler, hence "never throws". A token in a path
  or query string would be in that URL.

### 3.6 Adding a route behind Caddy [code]

- `output: 'static'`; an on-demand page is `export const prerender = false`. Node adapter in `middleware` mode behind
  `scripts/serve-web.ts` (GET/HEAD/POST/PUT/PATCH/DELETE/OPTIONS pass; others 405).
- `src/fetch.ts` strips query and fragment from any redirect `Location`; the trailing-slash guard is specific to
  `/lookup/results`.
- `deploy/caddy/Caddyfile`: only `handle /lookup/results` reverse-proxies. Everything else is `file_server` from the
  release, so a new path would not reach Node (status for a POST there: 405 [memory]). The `@resultsWithQuery` 303 is
  per-path. The 502/503 body says "Address lookup is restarting".
- Page views (M2-25): `map {http.request.orig_uri.path} {page_type} {page_path}`; unknown paths are `other`. The list
  must equal `PAGE_TYPES` in `packages/ingest/src/page-views/page-view-key.ts`
  (`tools/deploy/caddyfile-page-map.test.ts`). `lookup_results` with a non-POST method counts as `other`.
  `page_views_daily.page_type` is text (no migration needed for a new word); `page_path` is written only for built
  pages and constrained to `^(/[a-z0-9/-]*)?$`. The access log deletes the whole `request` object; the default log
  deletes `request>uri`, so URL tokens are not written by Caddy.
- `packages/web/src/server/page-types.ts` `PAGE_TYPES` covers built (prerendered) pages only.

## 4. Magic-link practice

### 4.1 Tokens

- [docs: OWASP Forgot Password, above] CSPRNG, long enough to resist guessing, tied to one user, stored securely,
  "Single use and expire after an appropriate period", rate-limited, URL not built from the Host header.
- Entropy figures [docs]: RFC 6749 §10.10 guessing probability MUST be ≤ 2^-128, SHOULD be ≤ 2^-160 (OAuth
  credentials; https://www.rfc-editor.org/rfc/rfc6749.txt); OWASP Session Management: at least 64 bits for session
  ids (https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html). No fetched source states a
  figure for e-mail links. 32 random bytes is 256 bits (arithmetic).
- Schema already fixes: `token_hash` = sha256 of the token, `expires_at`, `used_at`. No fetched source names an expiry
  duration for subscription confirmation. A fast unsalted hash is usual for high-entropy random tokens [memory].

### 4.2 Enumeration

[docs: OWASP Forgot Password; Email Validation and Verification
https://cheatsheetseries.owasp.org/cheatsheets/Email_Validation_and_Verification_Cheat_Sheet.html] Same message and
similar timing whether or not the account exists. Here the differing paths would be: new address, existing `pending`,
`active`, `unsubscribed`, `bounced`/`complained`; a synchronous provider call on only some of them shows in timing.

### 4.3 GET vs POST

- RFC 8058 [docs: https://www.rfc-editor.org/rfc/rfc8058.txt]: "anti-spam software often fetches all resources in mail
  header fields automatically, without any action by the user"; hence the unsubscribe is a POST.
- Microsoft Safe Links [docs: https://learn.microsoft.com/en-us/defender-office-365/safe-links-about]: "URLs are
  scanned prior to message delivery"; unknown-reputation URLs "are detonated asynchronously". The page does not say
  whether detonation submits forms.
- Third-party (vendor) guidance: act only on an explicit POST from the landing page
  (https://www.suped.com/learn/email-deliverability/why-are-email-security-filters-auto-clicking-links-in-opt-in-emails-with-javascript-and-how-can-,
  seen as a search summary only). The OWASP e-mail page does not address it. No M3AAWG statement on GET vs POST found.
- The task's suggested shape (GET shows a button, POST confirms) is consistent with these. It differs from the card's
  wording "Clicking confirms" by one button press.

### 4.4 One-click unsubscribe (RFC 8058) [docs]

- Headers: `List-Unsubscribe: <https://…/opaque>` (one HTTPS URI required; `mailto:` optional) and
  `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.
- §3.1: URI identifies recipient and list, with a hard-to-forge component; no HTTPS redirect in response.
- §3.2: receiver POSTs `List-Unsubscribe=One-Click` as `multipart/form-data` (SHOULD) or urlencoded; not without user
  consent. §6: no cookies or other context.
- DKIM must cover both headers. Whether Postmark's signature lists them in `h=` was not verified.
- Repo interaction: an absent `Origin` passes `checkOrigin` (§3.4); any Caddy redirect (www → apex 308,
  trailing-slash 308) would be a forbidden redirect for a URI that hits one.
- Gmail [docs: https://support.google.com/a/answer/81126, https://support.google.com/a/answer/14229414]: all senders
  SPF or DKIM, spam rate below 0.3%; bulk (more than 5,000/day) need SPF+DKIM+DMARC with alignment and one-click on
  marketing and subscribed mail plus a visible body link; FAQ: honour within 48 hours; transactional mail (e.g.
  confirmations) excluded; a link to a landing page does not satisfy one-click.
- Yahoo [docs: https://senders.yahooinc.com/best-practices/]: bulk senders: one-click list-unsubscribe (POST "highly
  recommended", `mailto:` acceptable), honour within 2 days, SPF and DKIM.
- Postmark [docs: https://postmarkapp.com/support/article/1299-how-to-include-a-list-unsubscribe-header]: broadcast
  streams by default append an unsubscribe link and the RFC 8058 headers and suppress the recipient; "There is not a
  way to edit" them. Own headers need support approval ("Manage unsubscribes on your own"). Transactional streams
  pass custom headers through.

### 4.5 Unsubscribe without login

`unsubscribe_token` is per subscriber, unique, not null, no expiry and no `used_at`, stored in clear (it must be
reproduced in every digest). RFC 8058's flow carries all identification in the URI, so no login is involved. A body
link opened by GET is exposed to the same scanners as §4.3.

## 5. E-mail addresses

- RFC 5321 [docs: https://www.rfc-editor.org/rfc/rfc5321.txt]: local part "MUST BE treated as case sensitive"; domains
  are not. Limits: local part 64 octets, domain 255, path 256 including punctuation (so 254 characters of address).
- OWASP (link in §4.2): lowercase the domain, keep the local part as entered, no provider-specific rules.
- Repo: `lower(email)` unique index folds the local part too, so two addresses differing only in local-part case
  cannot both exist. The column can hold the address as typed.
- [run] zod 4.6.7 `z.email()`: accepts `Jane@EXAMPLE.com`, `a+b@example.co`, **a 65-character local part, and a
  325-character address**; rejects surrounding space, dotless domain, non-ASCII local part or domain, CR/LF header
  injection, quoted local parts. No length limit comes with it, and nothing in the repo parses e-mail today.

### 5.1 Logs [run]

Redaction (`packages/shared/src/logging/redaction.ts`) leaves e-mail addresses, tokens and `?token=` URLs unchanged:

```json
{"level":30,"email":"Jane.Doe+news@Example.COM","unsubscribeToken":"AbCdEf0123456789","url":"/confirm?token=AbCdEf0123456789","msg":"probe jane@example.com"}
```

A `DrizzleQueryError` (drizzle-orm 0.45.3) logged under `err`, as `lookup-log.ts` does for failures (invented data):

```json
{"level":50,"err":{"type":"Error","message":"Failed query: insert into \"subscribers\" (\"email\") values ($1)\nparams: Jane@example.com","cause":{"message":"duplicate key value violates unique constraint \"subscribers_email_idx\"","code":"23505"}}}
```

The same applies to token hashes and `unsubscribe_token` passed as parameters. pg's `detail` field
(`Key (lower(email))=(…)`) was not emitted by the serializer in this run. `toDatabasePoolErrorRecord` already logs
name and code only.

### 5.2 Privacy copy that becomes false or incomplete [code]

- `methodology-copy.ts`: `NO_ACCOUNTS_SENTENCE` = "There are no accounts and no sign-ups. We do not ask for your name
  or your email address." Its comment says the M4 card must rewrite it.
- `methodology-copy.test.ts` pins it and requires it to be the only privacy sentence mentioning e-mail.
  `methodology-claims.adversarial.test.ts` checks claims against the repository.
- Section heading "What happens to an address you enter" uses "address" for the street address; e-mail adds a second
  meaning. "Our server sends your address to one place" concerns the street address; e-mail would go to the mail
  provider.
- Also in that section: what is stored (nothing about districts per person today), logging, IP handling, "no cookies"
  (stays true if no cookie is set), and the no-outside-scripts claim.
- `LOOKUP_COPY.formPage.intro` "We do not save it" stays true of the street address.

## 6. Redistricting signal

- [code] `INDIANA_DISTRICT_CYCLE = '2022'`; `districts.cycle`; `subscribers.district_cycle` nullable text. One column
  covers all four districts. `lookup.legislators.cycle` is the value available at subscribe time.
  `lookupLegislatorsForDistricts` accepts `cycle` ("M2 passes subscribers.district_cycle") and needs `asOfDate`.
- `docs/design/schema.md`: "`districts.cycle` + `subscribers.district_cycle` let us detect staleness and email a
  re-confirmation request. Indiana's next scheduled redistricting is 2031". M4-03 AC lists "redistricting mismatch
  (ask to re-resolve)".
- **M2-14** concerns voter-chamber mismatch in Indiana votes and says nothing about subscribers. **M2-23** §9 alt B
  records that terms chain on chamber + district code without cycle (a future redraw reusing a code would chain).
  Neither defines subscriber mismatch handling.
- On re-resolve, `subscriber_districts` rows are soft-removed and restored (M1-10).

## 7. Accessibility

- Toolchain conventions: inputs and default buttons `min-h-11` (44 px; `sm` is 36 px); solid focus ring; axe in jsdom
  per view state; browser checks (contrast, target size, 320 px reflow, reduced motion); weight budget 90 KiB for
  `lookup` (resolved page measured 6.0 KiB at M2-09). `html-validate` `valid-autocomplete` is off site-wide, so
  `autocomplete` values are checked by hand. A VoiceOver pass is recorded at review (M2-09's is still open).
- WCAG 2.2 [docs: https://www.w3.org/TR/WCAG22/]: 2.5.8 targets at least 24×24 px (AA); 3.3.1 errors identified in
  text; 3.3.2 labels or instructions; 3.3.3 error suggestions; 3.3.7 no redundant re-entry in one process; 3.3.8 no
  cognitive test for authentication; 3.3.4 applies to pages that modify or delete user data (reversible, checked or
  confirmed). 1.3.5: the HTML autocomplete token for this field is `email` [memory for the token list].
- M2-09 specifics that do not carry over unchanged: the ids in `ADDRESS_FORM_IDS` are address-specific; autofocus
  assumes one form per page; a 422 on a second form on the results page has no stored results to re-render (§3.1), and
  the address cannot be re-asked silently (3.3.7); island imports may not include workspace packages.

## 8. Gaps, risks, contradictions

- **Write path:** no role, grant or connection lets the web process insert subscribers (§2.3).
- **PII in errors:** §5.1.
- **Card vs schema:** "confirmed" vs `active`; `geocode_match_type` has no source.
- **Card vs Postmark:** our own `List-Unsubscribe` on a broadcast stream needs Postmark approval; otherwise the
  unsubscribe lives in Postmark's suppression list, not in `subscribers`.
- **Card vs standards:** "Every digest and the confirm mail carry a one-click unsubscribe": not required for
  transactional mail by Gmail; Postmark permits it. Before confirmation there is no subscription to leave.
- **Card dependencies:** M4-01 needs M4-02's sender interface; `depends_on` lists only M2-09.
- **M4-02 card vs deploy:** it says "API key in host.env only", but `host.env` is described as 0644 non-secret config
  and `web.env` as "Never an API key". A confirm mail sent from the web process needs the key there or another path.
- **Abuse:** the form lets anyone trigger mail to any address; only per-network limits exist.
- **Deletion vs suppression:** hard delete removes bounce/complaint history (§2.2).
- **Not verified:** Postmark DKIM `h=` coverage; approval time or criteria for own unsubscribes; Postmark account
  state; scanner behaviour toward forms; Caddy's status for POST to a static path.
