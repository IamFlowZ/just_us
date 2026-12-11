---
id: M2-02
title: "Research: EC2 deployment shape and cost"
milestone: M2
status: done
depends_on: []
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-08
    note: "'okay start with ec2 then': one EC2 as researched; ECS/Fargate deferred (see Log)."
  final: null
created: 2026-11-07
updated: 2026-12-08
---
## Goal
Decide how one small EC2 instance runs the product: Node + Postgres in Docker, disk and S3 backups via the dump routine, TLS and reverse proxy, systemd timers for ingest/qa/dumps/rebuild, secrets, deploy flow from a tagged `main`.

Process: Research card: researcher writes the research note; no design gate; closes on Dakota's reading.

## Acceptance criteria
- [x] `docs/research/deployment-ec2.md` with a priced recommendation (instance family, size, disk, S3) and a runbook outline.
- [x] What breaks first under a traffic spike is stated; the SES path for later is noted.
- [x] No infrastructure is created by this card.

## Research
`docs/research/deployment-ec2.md` (2026-11-15; prices from the AWS Price List files, us-east-2). **Recommendation:** one
t4g.medium (2 vCPU Graviton, 4 GiB), 30 GiB gp3, one public IPv4, one S3 bucket: ≈ $30.6/month on-demand, ≈ $21.5/month
on a 1-year no-upfront reservation (t4g.small ≈ $18.3 / $13.8 is tight but workable for staging; x86 t3.medium ≈ $36.4).
Postgres 17-alpine, Node 24 and `just` ship arm64 builds. Caddy for automatic TLS. Runbook outline: instance + IAM role;
root-only EnvironmentFile for secrets (just's `.env` does not override it); compose + restore the latest dump;
Caddyfile (static + reverse proxy); oneshot units and timers for ingest indiana/federal, qa, dump to S3, rebuild via
OnSuccess; pino → journald; deploy = ssh, checkout tag, `npm ci`, migrate, build, swap symlink, restart; restore drill.
Facts: disk is OS and images, not data (12.8 MB gzipped); what breaks first is the SSR lookup route, then burstable CPU
credits; CloudFront's free plan (1M requests, 100 GB) is the cheap mitigation; SES sandbox 200/day until production
access (≈ 96 h), $0.10 per 1,000, dedicated IP not recommended at our volume; CloudWatch ingest $0.50/GB. Gaps: no web
package yet so build step and 2 vs 4 GiB are unmeasured; hourly federal ingest could mean 24 rebuilds/day unless the CLI
signals "changed"; compose publishes 5433 past host firewalls with a hard-coded password (fix on M2-10); some secondary
figures marked from memory. **Decisions for Dakota:** instance size; on-demand vs reservation (on-demand for staging);
Amazon Linux 2023 vs Ubuntu 24.04; Caddy vs nginx; SSM vs env file; CloudWatch vs journald; cadences and S3 retention;
domain and DNS provider; CloudFront now or later.

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-11-15 Dakota: start Milestone 2 in parallel; moved to research (researcher agent).
- 2026-11-15 research complete; decisions listed for Dakota (gate 1 stands in for the AC's recommendation).
- 2026-12-08 Dakota decided: start on one EC2 instance as researched (t4g.medium, 30 GiB gp3, one S3 bucket, Caddy, systemd
  timers, Docker). ECS/Fargate weighed and deferred: public pages are static, lookup is bound by the Census Geocoder,
  ingest by source rate limits, so horizontal scale buys little; the cost floor is ~$40–55/month vs ~$31. Decisions
  carried into M2-10: containerize from day one (one image per process, run under systemd/compose) so a later move to
  ECS + RDS is images and task definitions, not a rewrite; CloudFront in front of the static paths at first traction;
  on-demand until launch, 1-year reservation after. The smaller choices (AL2023 vs Ubuntu, SSM vs env file, CloudWatch
  vs journald, cadences, S3 retention) take the research's defaults in M2-10's design unless Dakota objects there.
  Domain and DNS provider still open. Card closed.
