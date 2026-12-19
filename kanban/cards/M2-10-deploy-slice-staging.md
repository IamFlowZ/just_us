---
id: M2-10
title: Deploy the slice to EC2 staging
milestone: M2
status: research
depends_on: [M2-02, M2-06, M2-07, M2-08, M2-09]
branch: null
approvals:
  design: null
  final: null
created: 2026-11-07
updated: 2026-12-08
---
## Goal
From M2-02's runbook: provision the instance, Postgres in Docker restored from the latest production dump, the site built and served, the two routes behind the proxy with TLS, systemd timers for incremental ingests, `qa`, the dump to S3 and the static rebuild, and the M1-12 operational-event lines going somewhere a human reads.

Process: Full pipeline.

## Acceptance criteria
- [ ] A staging URL serves the four page types from live data.
- [ ] A timer-driven ingest runs and rebuilds the site; a dump lands in S3.
- [ ] A runbook in `docs/research/` says how to redo it from nothing.

## Research

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-12-08 M2-02 closed with decisions for this card: containerize first (one image per process, systemd/compose on the box), CloudFront for static paths at first traction, on-demand then reserve; smaller choices default to the research doc; domain/DNS still Dakota's.
- 2026-12-08 From M2-04 review: `web-login-role.ts` puts the password as a literal in CREATE/ALTER ROLE, so a failure writes it to the Postgres server log (`log_min_error_statement`). On EC2 send a client-computed SCRAM-SHA-256 verifier instead. Also `registerTS` in astro.config.ts should point Vue's compiler at TypeScript 6 so prop types can be imported.
- 2026-12-19 research started early under Dakota's launch push (researcher agent → `docs/research/ec2-deploy-runbook-facts.md`); design can proceed while the page cards are implemented; provisioning waits on Dakota's AWS account, domain and keys.
