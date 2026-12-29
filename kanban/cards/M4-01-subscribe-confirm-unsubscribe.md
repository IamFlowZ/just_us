---
id: M4-01
title: "Subscribe, confirm and unsubscribe by magic link, offered after an address match"
milestone: M4
status: done
depends_on: [M2-09, M4-02]
branch: card/M4-01-subscribe-flow
approvals:
  design:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; Dakota's four M4-02 questions answered with orchestrator defaults (pay from the day the form goes live; no postal address pending lawyer; privacy sentences accepted; backups without subscribers accepted) and listed for confirmation."

  final:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer APPROVE, tester's major fixed and repro green, minors fixed; public wording (stop page, unsubscribe page, closed-state sentence) listed for Dakota; sign-up stays closed until DIGEST_SIGNUP_OPEN."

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
- [x] Pending → confirmed → unsubscribed transitions are idempotent and tested; tokens single-use and expiring.
- [x] Districts only: no address, ZIP, coordinates or IP stored or logged; the page-view log classifies the routes by
      type only.
- [x] One-click unsubscribe headers verified in a recorded provider payload; `sends` never targets an unsubscribed row.
- [x] Privacy and methodology copy updated (we now store an e-mail for subscribers; what for; how to delete).

## Log
- 2026-12-28 filed from the M4 discussion (Dakota: periodic digests only, Postmark). Research started.
- 2026-12-28 research done (`docs/research/M4-01-subscribe-flow.md`): tables exist but `justus_web` cannot write them (read-only role, asserted at boot); DrizzleQueryError would log bound e-mails; results view carries no district ids; Astro checkOrigin admits RFC 8058 POSTs; confirm must be GET-shows/POST-confirms. Design waits for the M4-02 research (streams, key handling); enum is `active`, not confirmed. Moved to design (designer starts after M4-02 research).
- 2026-12-28 design done (M4-02 `docs/design/M4-02-postmark-sender.md`, M4-01 `docs/design/M4-01-subscribe-flow.md`, one designer): new `packages/mail`; HttpClient.postJson; sends marked unknown before the request leaves; daily sends-reconcile; migration 0007 (send_status unknown, suppression columns, token district ids + cycle, group role justus_subscriber_writer); Node checks Basic auth, Caddy checks IPs; subscribe never alters an existing row before confirm; hidden field 24 h (WCAG 2.2.1). Gate 1 recorded. Implementation queued behind M4-02.
- 2026-12-28 follow-up from M4-02 review: the confirm mail bypasses deliverSend, so it needs its own bounced/complained check before sending.
- 2026-12-28 M4-02 merged; implementation started (worktree card/M4-01-subscribe-flow, db justus_m4_01_test).
- 2026-12-28 implemented (ac0096a..24f6460, 8 commits): mail subscribers + confirm message; web subscribe/confirm/unsubscribe routes, signed districts field, methodology + kit copy; page types; Caddyfile; dump excludes subscriber tables (monthly), restore hold; runbook §9 (10 steps), QUOTE_COUNT 198. just check green (9,447 / 3,465 / 106). Orchestrator-written copy needing Dakota's eye: `subscribe-copy.ts` error-page strings. Attack list: purge vs fresh token on a 7-day-old pending row; commit→send gap; one-click POST through Caddy. To testing + review.
- 2026-12-28 review APPROVE (minor: stop promise can be false; purge race real; copy nit); tester: 1 major (purge deletes a fresh link, repro `purge-race.acceptance`), minors (stop does not stop confirm mails; unsubscribe leaves confirm link live; older link wins districts; 300/day cap not atomic). Fix pass sent incl. orchestrator decisions: unsubscribed rows get ≤1 confirm mail / 7 days and are never purged; stop wording; `DIGEST_SIGNUP_OPEN` switch so main can deploy before Postmark approval without claiming the digest exists.
- 2026-12-28 fix pass (0dceddb mail items 1–5; 765d71c copy; f92d34c DIGEST_SIGNUP_OPEN; 55c1520 kit; fd8dde6 merge main). Amendments appended; CLAUDE.md privacy + deletion lines updated. Merged; main check then staging deploy with sign-up closed.
