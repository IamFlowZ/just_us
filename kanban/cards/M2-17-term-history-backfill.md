---
id: M2-17
title: Backfill real Indiana term history and warn on open-first-term seating
milestone: M2
status: implementation
depends_on: [M2-14]
branch: card/M2-17-term-history
approvals:
  design:
    by: Dakota
    date: 2026-12-21
    note: "'consider everything approved' (2026-12-19) blanket approval. Q1 end-date guard accepted (published end only when not later than ours; 2026-12-16 filing dates stay derived); Q2 api.github.com listing accepted (two anonymous requests per run); Q3 both follow-ups filed as card M2-21. Dependency `yaml` ^2.9.1 accepted (already in the lockfile)."
  final: null
created: 2026-12-19
updated: 2026-12-21
---
## Goal
Indiana term dates are derived from when the database first synced (initial lower bound), so a fresh post-election sync cannot tell a wrong-chamber voter id from a mover in their old chamber (M2-14 review finding 1). Backfill real role start and end dates from Open States people data (`roles[]` history in the bulk people CSV or `/people` payloads, as available) so `terms.start_on` reflects reality, and add a QA warning listing positions whose seat test succeeded only through M2-14's open-first-term allowance. Also group M2-14's per-correction warn lines into one line per (printed name, from slug, to slug) with a count (review finding 4).

Process: Full pipeline (small).

## Acceptance criteria
- [ ] Terms for current Indiana legislators carry the real role start date where Open States publishes one; derived dates remain only where it does not, and are flagged.
- [ ] `just qa` warns with a count of positions seated only through the open-first-term allowance.
- [ ] M2-14's correction log is one line per (name, from, to) group with a count.

## Research
M2-14 review 2026-12-19 (finding 1 and 4); `docs/design/M2-14-indiana-voter-chamber-mismatch.md` §3.2a; M1-06 people step and term derivation.

2026-12-21 `docs/research/M2-17-term-history-backfill.md`: the Open States API and bulk files carry no role dates; the only published history is the GitHub repo `openstates/people` (`data/in/legislature`, `data/in/retired`, `roles[].start_date/end_date`); all 150 current people match dev `source_id`s; dev open terms: 113 derived (2025-11-18), 37 real (2026-11-04); `terms` has no derived-vs-published column and `start_on` is in the unique key; nothing marks allowance-only seating (recompute from `terms` as the existing QA SQL does); correction warn lines are per position in `bills-step.ts`. Contradiction: the card's named sources do not hold the history; a second source is required.

## Design
`docs/design/M2-17-term-history-backfill.md` (2026-12-21): `ingest indiana-term-history [--commit <sha>] [--dry-run] [--record-fixtures]` under the Indiana run lock, `indiana:term-history` run row with `sourceCommit`; zod YAML DTOs, pure role mapper and planner; one transaction per legislator, changed start → old row removed + published row upserted; migration `0005_term_date_sources.sql` (enum `term_date_source`, `terms.start_source`/`end_source`, check `terms_open_end_derived`); QA check `indiana-open-first-term-seating`; run-level grouped correction log. Dev simulation: 148 starts re-dated, 37 confirmed, 2 stay derived.

## Log
- 2026-12-19 filed from the M2-14 review.
- 2026-12-21 moved to research: Dakota (2026-12-21, launch questions file) chose to run the hardening cards now.
- 2026-12-21 research handed back; moved to design (designer agent). Orchestrator decisions: the GitHub `openstates/people` YAML is the source, fetched at a pinned commit through the shared HTTP client (new host policy, no API budget), the commit recorded on the run; add a `terms.start_source` (`derived` | `published`) column, do not overload `source_ref`; a changed `start_on` marks the old row `removed_at` and inserts the new one (soft-delete rule); the QA warning recomputes allowance-only seating from `terms` and `voted_on`; end dates come from YAML where present, else stay derived and flagged; the grouped correction log uses a run-level accumulator flushed once per run with a count and one example vote key.
- 2026-12-21 design handed back and approved under the blanket; worktree `.claude/worktrees/M2-17-term-history`, test db `justus_m2_17_test`. Implementer queued behind the three running implementers (concurrency ceiling).
