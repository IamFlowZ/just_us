---
id: M2-11
title: Indiana digests ingestion
milestone: M2
status: backlog
depends_on: [M2-01]
branch: null
approvals:
  design: null
  final: null
created: 2026-11-07
updated: 2026-11-07
---
## Goal
Fetch the LSA digest per bill version per M2-01 and store it in `summaries` as official text (generator decision at design: extend `summary_generator` with `lsa` via migration, or reuse `human`), `input_sha256` as the dedupe key, auto-approved review status, idempotent and set-replaced like every other child.

Process: Full pipeline.

## Acceptance criteria
- [ ] Every 2026 Indiana bill with a published digest has a current summary row.
- [ ] QA gains a digest-coverage check.
- [ ] No generated text anywhere in the pipeline.

## Research

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
