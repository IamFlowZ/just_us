---
id: M2-02
title: "Research: EC2 deployment shape and cost"
milestone: M2
status: research
depends_on: []
branch: null
approvals:
  design: null
  final: null
created: 2026-11-07
updated: 2026-11-15
---
## Goal
Decide how one small EC2 instance runs the product: Node + Postgres in Docker, disk and S3 backups via the dump routine, TLS and reverse proxy, systemd timers for ingest/qa/dumps/rebuild, secrets, deploy flow from a tagged `main`.

Process: Research card: researcher writes the research note; no design gate; closes on Dakota's reading.

## Acceptance criteria
- [ ] `docs/research/deployment-ec2.md` with a priced recommendation (instance family, size, disk, S3) and a runbook outline.
- [ ] What breaks first under a traffic spike is stated; the SES path for later is noted.
- [ ] No infrastructure is created by this card.

## Research

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-11-15 Dakota: start Milestone 2 in parallel; moved to research (researcher agent).
