---
id: M2-18
title: Ingest follow-ups from the read-model review
milestone: M2
status: backlog
depends_on: [M2-05]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-19
updated: 2026-12-19
---
## Goal
Three ingest-side gaps the M2-05 review exposed: (1) federal bills discovered but left without a detail fetch for several runs (budget cuts) are invisible to QA; add a check that warns when a bill has `detail_fetched_at` null past N successful runs and fails past 2N. (2) `bills.latest_action_text` is denormalised at ingest and can still show an action later marked removed; recompute it from live actions when the action set is replaced. (3) Drizzle's `transaction` wrapper masks the original error and releases a broken client without an error on a mid-transaction connection failure; wrap it once in `@just-us/db` so every caller gets the real error.

Process: Full pipeline (small).

## Acceptance criteria
- [ ] QA gains `federal-detail-pending` with the warn/fail thresholds and a remediation hint (`--hydrate`).
- [ ] After an action is marked removed, the bill's `latest_action_text`/date reflect the newest live action; an integration test proves it.
- [ ] A simulated connection error inside a transaction surfaces the original error code and message; test covers it.

## Research
M2-05 review 2026-12-19 (findings 1, 3 and follow-ups).

## Log
- 2026-12-19 filed from the M2-05 review.
