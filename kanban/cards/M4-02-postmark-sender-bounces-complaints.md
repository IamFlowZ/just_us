---
id: M4-02
title: "Postmark sender adapter with bounce and complaint handling"
milestone: M4
status: done
depends_on: []
branch: card/M4-02-postmark-sender
approvals:
  design:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; Dakota's four M4-02 questions answered with orchestrator defaults (pay from the day the form goes live; no postal address pending lawyer; privacy sentences accepted; backups without subscribers accepted) and listed for confirmation."

  final:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; first review's three majors fixed, second review APPROVE, its four minors fixed; AC1 'recorded' fixtures stay open until rollout step 5 (needs the Postmark account)."

created: 2026-12-28
updated: 2026-12-28
---
## Goal
A one-method sender interface (`send(message) → Result`) with a Postmark implementation and an in-memory fake; open and
click tracking disabled at the account and per message; message streams (transactional for confirm, broadcast for
digests) per Postmark's rules; inbound webhooks for bounces and spam complaints that mark the subscriber (no further
sends) with the reason; webhook authentication; a suppression check before every send; idempotent `sends` rows keyed
on (issue, subscriber) so a retried run never double-sends; API key in host.env only; sending domain just-us.fyi with
the DKIM and return-path records listed for Dakota. Prices and limits refreshed by the research.

## Acceptance criteria
- [ ] Fake and real adapters pass the same contract tests from recorded Postmark responses (success, 422 inactive
      recipient, 429, 5xx) and recorded webhook payloads.
- [x] A bounced or complained address never receives another message; the reason is kept, the address is not deleted
      unless requested.
- [x] No tracking: recorded message payload asserts `TrackOpens=false`, `TrackLinks=None`.

## Log
- 2026-12-28 filed; Postmark chosen by Dakota 2026-12-28. Research started.
- 2026-12-28 research done (`docs/research/M4-02-postmark.md`, documentation only): no idempotency key (sends ledger + `Tag` reconciliation); broadcast stream requires unsubscribe handling (Postmark-owned unless support approves ours); webhooks unsigned (Basic auth + 4 IPs); free 100/month then $15 per 10k; pre-approval sends only to our own domain, review < 24 h weekdays; HttpClient is GET-only today; tracking is per server; secrets belong in web.env/jobs.env not host.env; web db login is read-only. Moved to design (one designer for M4-02 + M4-01 so the write path and webhook handling agree).
- 2026-12-28 design done (M4-02 `docs/design/M4-02-postmark-sender.md`, M4-01 `docs/design/M4-01-subscribe-flow.md`, one designer): new `packages/mail`; HttpClient.postJson; sends marked unknown before the request leaves; daily sends-reconcile; migration 0007 (send_status unknown, suppression columns, token district ids + cycle, group role justus_subscriber_writer); Node checks Basic auth, Caddy checks IPs; subscribe never alters an existing row before confirm; hidden field 24 h (WCAG 2.2.1). Gate 1 recorded. Implementation started (M4-01 follows once the sender and migration land).
- 2026-12-28 implemented (7 commits): packages/mail, HttpClient.postJson, migration 0007 + justus_subscriber_writer, /hooks/postmark (Node Basic auth, Caddy IP allowlist), reconcile/purge/delete jobs, `just-us-subscribers` timer, deploy `--add-mail`, runbook step 8.9. Deviations: purge/delete shipped here; synthetic suppression/complaint fixtures; suppressedAt on state; findMessageByTag endpoint from memory (attack first). just check green. To testing + review.
- 2026-12-28 review REQUEST CHANGES (3 majors: settle window from queued_at not claim; weak evidence flips unknown→failed, TotalCount unparsed, search endpoint unverified; branch conflicts with main after M2-26 and OUR_UNIT_NAMES lacks the new units) + minors (writer check per privilege; write-secrets atomicity; schema.md). Tester: same major with failing repros, TotalCount, half-set env diagnosis, stale unsubscribe after reactivation. Fix pass sent. Follow-ups filed on M4-01 (confirm mail needs its own suppression check) and M4-03 (restore procedure vs double sends).
- 2026-12-28 fix passes (c9c1a73 claimed_at; 283384b evidence rule + POSTMARK_SEARCH_VERIFIED; 5946ffc/2b74292 reactivation ordering; 82414b0 privilege checks; 374c590 MAIL_ENV_PARTIAL; 6131768 schema.md; d81f88a/ccb35a4 atomic env writes; 44d03a8 required flag + claimed_at in the UPDATE); second review APPROVE. Design amendments appended; CLAUDE.md updated. Merged; main check then deploy with mail unconfigured (rollout step 1). Steps 2–6 wait for Dakota's Postmark account.
- 2026-12-28 deployed to staging with mail unconfigured (c21aed9, release 20261228T225710Z): migration 0007 applied (sends.claimed_at, send_status unknown), /hooks/postmark answers 404 while mail is unconfigured, subscribers timer not enabled until `--add-mail`. Rollout steps 2–6 wait for Dakota's Postmark account (design §11.1).
