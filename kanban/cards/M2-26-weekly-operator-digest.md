---
id: M2-26
title: "Weekly operator digest e-mail: lookups by outcome, page views, ingest health, QA"
milestone: M2
status: design
depends_on: [M2-25]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-28
updated: 2026-12-28
---
## Goal
A weekly e-mail to the operator (Dakota) that tells the site's story: lookups attempted / matched / no match / failed
(from the Node lookup log), top pages and referrer hosts (from `page_views_daily`, M2-25), ingest runs and failures,
QA report status, releases built, dump sizes, and the box's disk and memory headroom. Plain text first, no tracking.
Sent from the box by a timer. The resident digest (M4) is a different product; this card must not pre-empt its provider
decision: it designs behind a one-method sender interface and uses the cheapest thing already on the box for the
operator mail (Amazon SES from the instance role to one verified address is the leading option; the research states
the alternatives and the sandbox limits). The recipient address lives in host.env on the box, never in the repo.

## Acceptance criteria
- [ ] A timer sends one digest a week with the sections above; a failed send fires the existing unit-failed alert.
- [ ] The digest never contains an address, IP, or API key (redaction test on the rendered text with the fixtures).
- [ ] The sender interface has a fake for tests; the real sender is chosen at gate 1 with the tradeoffs recorded.

## Log
- 2026-12-28 filed from Dakota's decision (filtered Caddy log + weekly digest). Research started.
- 2026-12-28 research done (`docs/research/M2-26-weekly-operator-digest.md`): only root host processes can use the instance role (IMDS guard), the jobs container cannot read the journal, host has no Node; role has S3+SSM only; SES us-east-2 in sandbox, no identities; Gmail From cannot pass DMARC via SES, just-us.fyi can (3 DKIM CNAMEs); `just-us-alert` is journal-only. Orchestrator direction: SES from the just-us.fyi domain identity (operator recipient verified in the sandbox), host collects inputs + container renders, SNS as the designed fallback. Moved to design.
