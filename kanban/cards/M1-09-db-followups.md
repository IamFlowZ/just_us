---
id: M1-09
title: Database follow-ups from the M1-02 review
milestone: M1
status: backlog
depends_on: [M1-02, M1-03]
branch: null
approvals:
  design: null
  final: null
created: 2026-09-27
updated: 2026-09-27
---
## Goal
Small `packages/db` items the M1-02 reviewer judged out of scope for that card, plus two design
decisions for Dakota. Batch them into one pass once M1-03 has landed.

## Acceptance criteria
- [ ] `packages/db` scripts adopt `loadEnv()` and the shared error base from M1-03 (M1-03 open question 2).
- [ ] `db-reset` refuses to run against a non-local host unless `--i-know-this-is-remote` is passed.
- [ ] `just check` asserts `drizzle-kit generate` produces no diff (schema and committed migration agree).
- [ ] Migration advisory-lock waits do not silently eat the 30 s test `hookTimeout` (explicit lock timeout with a clear error).
- [ ] Decision recorded: when `replaceChildSet` drops a `bill_versions` row, its `summaries` cascade-delete today. Keep (versions are re-created with the same `source_key`, so summaries should be re-attached, not deleted) or change to a soft link?
- [ ] Decision recorded: seed vs. ingest ownership of `legislative_sessions` dates (seed writes provisional dates; Open States/Congress ingest overwrites them?).
- [ ] `terms`/`legislator_identifiers` write policy documented for ingest cards (all-or-nothing per legislator).

## Research
Reviewer findings on M1-02 (see that card's Review section).

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-09-27 created from the M1-02 review.
