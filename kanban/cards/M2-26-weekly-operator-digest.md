---
id: M2-26
title: "Weekly operator digest e-mail: lookups by outcome, page views, ingest health, QA"
milestone: M2
status: done
depends_on: [M2-25]
branch: card/M2-26-weekly-operator-digest
approvals:
  design:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; recipient address (alias vs personal) is typed on the box at setup, so it does not block."

  final:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer APPROVE, tester's six repros green after the fix pass; ZIP redaction trade-off recorded as a design amendment."

created: 2026-12-28
updated: 2026-12-28
---
## Goal
A weekly e-mail to the operator (Dakota) that tells the site's story: lookups attempted / matched / no match / failed
(from the Node lookup log), top pages and referrer hosts (from `page_views_daily`, M2-25), ingest runs and failures,
QA report status, releases built, dump sizes, and the box's disk and memory headroom. Plain text first, no tracking.
Written to S3 by a timer and pulled with `just digest` (Dakota, 2026-12-28; replaces e-mail). The resident digest (M4) is a different product; this card must not pre-empt its provider
decision: it designs behind a one-method sender interface and uses the cheapest thing already on the box for the
operator mail (Amazon SES from the instance role to one verified address is the leading option; the research states
the alternatives and the sandbox limits). The recipient address lives in host.env on the box, never in the repo.

## Acceptance criteria
- [ ] A timer writes one digest a week to `s3://<dumps bucket>/digests/<ISO week>.txt`; `just digest [week]` prints it; a failed render or put fires the existing unit-failed alert.
- [ ] The digest never contains an address, IP, or API key (redaction test on the rendered text with the fixtures).
- [ ] No e-mail sender, IAM action, DKIM or recipient address is added; the bucket lifecycle keeps digests 400 days.

## Log
- 2026-12-28 filed from Dakota's decision (filtered Caddy log + weekly digest). Research started.
- 2026-12-28 research done (`docs/research/M2-26-weekly-operator-digest.md`): only root host processes can use the instance role (IMDS guard), the jobs container cannot read the journal, host has no Node; role has S3+SSM only; SES us-east-2 in sandbox, no identities; Gmail From cannot pass DMARC via SES, just-us.fyi can (3 DKIM CNAMEs); `just-us-alert` is journal-only. Orchestrator direction: SES from the just-us.fyi domain identity (operator recipient verified in the sandbox), host collects inputs + container renders, SNS as the designed fallback. Moved to design.
- 2026-12-28 design done (`docs/design/M2-26-weekly-operator-digest.md`): host captures journal/S3/df/free into a directory, jobs container renders, host `just-us-operator-mail` sends (SES on the domain identity; SNS fallback is a script swap); week Mon–Sun sent Monday 07:00 Indianapolis; sent weeks not resent without --force; smoke/probe traffic subtracted via a journal marker; IAM test becomes a closed four-action list; no schema change. Gate 1 recorded. Implementation waits for the M2-25 design (table shape) so the two do not diverge.
- 2026-12-28 Dakota: "go on the s3 digest" → design amended (S3 put + `just digest` pull; SES/SNS/IAM/DKIM/recipient dropped). Implementation started.
- 2026-12-28 implemented (f6fb46e, 9d6876b, b45e76f, 6ecfb9d): `packages/ingest/src/operator-digest/`, `just-us-digest` + timer, `just digest [week]`, IAM write/list `digests/*`; deviations: command named `digest`, whole digest UTC Mon–Sun, state file only for the alert cursor, foreign unit names `[removed]`. just check green on run 3 (runs 1–2 failed only in web tests under parallel load). To testing + review.
- 2026-12-28 review APPROVE with fixes (alert cursor on exit 4; runbook §6; AWS-key redaction; --mount path restriction). Tester: 6 failed repros (lost alerts on exit 4 = major; future cursor blocks runs; forged dotted referrer printed; ingest error text printed; confusable letters defeat redaction; runbook step missing) + nits (Token values, %3A passwords, unit allowlist by pattern, five-digit counts redacted). Fix pass sent to the implementer.
- 2026-12-28 fix pass (66cd066, de4bce2): cursor kept on exit 4, future cursor heals, hosts by SQL only, QA detail without messages, NFKD + confusable folding, key/secret/coordinate patterns, --mount restricted; runbook §3/§6 + rollout order; design amendments appended. Merged; main check then stack update, deploy, timer enable.
- 2026-12-28 deployed to staging (aa9e334 then 2dfb8ec); stack updated first (Bucket + InstanceRole, no replacement); `just-us-digest.timer` enabled by hand (next Mon 2027-01-04 12:00 UTC). Dry runs found two box-only defects, fixed on main: `systemctl --failed` without the `list-units` verb (also in just-us-status), and `aws … > file` writing nothing because the aws snap's confinement revokes inherited file descriptors (capture now pipes through cat). First dry run also surfaced 25 failed ingest runs in W52 (senate.gov 403s, congress.gov timeouts; all recovered) → M2-35 filed.
- 2026-12-28 pipe fix deployed (b492961); third dry run renders every section, exit 0: 21 alerts, 25 failed runs, QA 3 warn, dumps 6 of 7 nights (Dec 21 predates the dump timer). First real upload: Mon 2027-01-04 12:00 UTC; read with `just digest`.
