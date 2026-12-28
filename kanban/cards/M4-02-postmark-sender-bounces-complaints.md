---
id: M4-02
title: "Postmark sender adapter with bounce and complaint handling"
milestone: M4
status: design
depends_on: []
branch: null
approvals:
  design: null
  final: null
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
- [ ] A bounced or complained address never receives another message; the reason is kept, the address is not deleted
      unless requested.
- [ ] No tracking: recorded message payload asserts `TrackOpens=false`, `TrackLinks=None`.

## Log
- 2026-12-28 filed; Postmark chosen by Dakota 2026-12-28. Research started.
- 2026-12-28 research done (`docs/research/M4-02-postmark.md`, documentation only): no idempotency key (sends ledger + `Tag` reconciliation); broadcast stream requires unsubscribe handling (Postmark-owned unless support approves ours); webhooks unsigned (Basic auth + 4 IPs); free 100/month then $15 per 10k; pre-approval sends only to our own domain, review < 24 h weekdays; HttpClient is GET-only today; tracking is per server; secrets belong in web.env/jobs.env not host.env; web db login is read-only. Moved to design (one designer for M4-02 + M4-01 so the write path and webhook handling agree).
