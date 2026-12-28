---
id: M2-32
title: "Replace the source::text casts in the three access_log readers with enum literals"
milestone: M2
status: backlog
depends_on: [M2-25]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-28
updated: 2026-12-28
---
## Goal
M2-25's freshness, rebuild and QA readers skip `source = 'access_log'` through a `source::text` cast because the shared
dev database lacked migration 0006 at implementation time. Now that main carries 0006, use `ne(ingestRuns.source,
'access_log')` with the enum literal so the type system and the database agree, and add the S15 "no answer" curl-stub
case the reviewer noted missing in `tools/deploy/smoke-access-log.test.ts`.

## Acceptance criteria
- [ ] No `::text` cast on `ingest_runs.source` remains; typecheck proves the literal is a member of the enum.
- [ ] Smoke test covers the unanswered port-80 branch.

## Log
- 2026-12-28 filed from the M2-25 review.
