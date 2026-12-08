---
id: M2-11
title: Indiana digests ingestion
milestone: M2
status: implementation
depends_on: [M2-01]
branch: card/M2-11-indiana-digests
approvals:
  design:
    by: Dakota
    date: 2026-12-08
    note: "'m2-04 and m2-11 lgtm': all four recommendations. Q1 `lsa` generator; Q2 retire vanished digests; Q3 85% bar over hb/sb/hjr/sjr; Q4 latest-version digest only, IGA token requested in parallel."
  final: null
created: 2026-11-07
updated: 2026-12-08
---
## Goal
Fetch the LSA digest per bill version per M2-01 and store it in `summaries` as official text (generator decision at design: extend `summary_generator` with `lsa` via migration, or reuse `human`), `input_sha256` as the dedupe key, auto-approved review status, idempotent and set-replaced like every other child.

Process: Full pipeline.

## Acceptance criteria
- [ ] Every 2026 Indiana bill with a published digest has a current summary row.
- [ ] QA gains a digest-coverage check.
- [ ] No generated text anywhere in the pipeline.

## Research
`docs/research/indiana-lsa-digests.md` (M2-01): the digest is Open States `abstracts[]` (`note: "Digest"`), one per bill, 871 of 935 bills; already parsed by our ingest, never stored. Bulk CSV for backfill, API include for incremental. The `"None"` literal must be treated as absent.

## Design
`docs/design/M2-11-indiana-digests.md` (2026-11-15). One official digest per bill on the bill's latest version (highest
`sequence`, following the IGA print number); a changed digest or a new version writes a new row pointing at the old via
`supersedes_id`, nothing updated in place or deleted; `"None"`, blank and missing all count as no digest (the 62 `"None"`
bills are all titled `Vehicle Bill.`), retiring any current row, restored in place if the same text returns. Pure
`mapDigest` + `reconcileIndianaDigest` inside `loadBillBundle`'s transaction under the per-bill lock, on both the API path
and `--from-bulk` (an archive without `bill_abstracts.csv` leaves stored digests untouched); six digest counts in
`ingest_runs`. `input_sha256` = sha256(`lsa-digest/v1` + headline + cleaned text); headline is the bill's title. Schema:
migration 0003 adds `lsa` to `summary_generator` and a unique index `summaries_official_idx` on `(bill_version_id,
generator, input_sha256)` where `model` is null (schema.md text in §3.1 for the orchestrator). QA: `indiana-digest-coverage`
(fails on a missing current row where the source has a digest or on two current rows; warns below 85% of HB/SB/HJR/SJR)
and `summaries-official-only` (fails on any `llm`/`human` row or a row with a model). Backfill: `--from-bulk`, no API
quota; expected 871 inserted, 64 absent, coverage 697/759 (91.8%). Bulk zip case drift already handled. No new deps.
- **Open questions for Dakota** (recommendations in bold): Q1 generator `lsa` via migration vs reuse `human` → **`lsa`**.
  Q2 digest disappears upstream: retire the current row vs keep showing the last → **retire** (reversible). Q3 coverage
  check judges HB/SB/HJR/SJR, warns below 85%, simple/concurrent resolutions reported only → **yes**. Q4 accept one digest
  per bill labelled "digest of the latest version", defer per-version digests → **accept**; request an IGA API token in
  parallel.

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-11-15 M2-01 done; moved to design (designer agent) with the corrected premise: one digest per bill from Open States, no PDF step.
- 2026-11-15 design handed back (after two sleep interruptions); moved to design-approval (gate 1).
- 2026-12-08 Dakota approved the design with every recommendation. Migration numbering: both designs generate 0003; whichever merges second is renumbered to 0004 at merge (expected: M2-04). Worktree `.claude/worktrees/M2-11-indiana-digests`, test db `justus_m2_11_test`; implementer (opus) started.
