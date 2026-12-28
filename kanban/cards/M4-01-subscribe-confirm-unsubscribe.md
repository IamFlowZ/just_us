---
id: M4-01
title: "Subscribe, confirm and unsubscribe by magic link, offered after an address match"
milestone: M4
status: design
depends_on: [M2-09, M4-02]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-28
updated: 2026-12-28
---
## Goal
After a successful lookup, the results page offers a plain form: one e-mail field, "Send me a digest about these five
legislators". Submit stores a `pending` subscriber with the resolved district ids (never the address), issues a
confirm magic link (`magic_link_tokens`, sha256 of the token stored, short expiry), and sends the confirm e-mail
through the provider interface (M4-02). Clicking confirms. Every digest and the confirm mail carry a one-click
unsubscribe (RFC 8058 `List-Unsubscribe` + `List-Unsubscribe-Post`) and a link; unsubscribe is immediate and needs no
login. Account deletion request = hard delete (permitted). Works without JavaScript; rate-limited like the lookup;
no accounts, no password, no watchlists. Copy under the same neutrality and plain-language checks.

## Acceptance criteria
- [ ] Pending → confirmed → unsubscribed transitions are idempotent and tested; tokens single-use and expiring.
- [ ] Districts only: no address, ZIP, coordinates or IP stored or logged; the page-view log classifies the routes by
      type only.
- [ ] One-click unsubscribe headers verified in a recorded provider payload; `sends` never targets an unsubscribed row.
- [ ] Privacy and methodology copy updated (we now store an e-mail for subscribers; what for; how to delete).

## Log
- 2026-12-28 filed from the M4 discussion (Dakota: periodic digests only, Postmark). Research started.
- 2026-12-28 research done (`docs/research/M4-01-subscribe-flow.md`): tables exist but `justus_web` cannot write them (read-only role, asserted at boot); DrizzleQueryError would log bound e-mails; results view carries no district ids; Astro checkOrigin admits RFC 8058 POSTs; confirm must be GET-shows/POST-confirms. Design waits for the M4-02 research (streams, key handling); enum is `active`, not confirmed. Moved to design (designer starts after M4-02 research).
