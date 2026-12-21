---
id: M2-17
title: Backfill real Indiana term history and warn on open-first-term seating
milestone: M2
status: done
depends_on: [M2-14]
branch: card/M2-17-term-history
approvals:
  design:
    by: Dakota
    date: 2026-12-21
    note: "'consider everything approved' (2026-12-19) blanket approval. Q1 end-date guard accepted (published end only when not later than ours; 2026-12-16 filing dates stay derived); Q2 api.github.com listing accepted (two anonymous requests per run); Q3 both follow-ups filed as card M2-21. Dependency `yaml` ^2.9.1 accepted (already in the lockfile)."
  final:
    by: Dakota
    date: 2026-12-21
    note: "'consider everything approved' (2026-12-19) blanket approval; tester pass, reviewer approve, all minors fixed; just check green; backfill run on dev and the production stand-in."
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

## Implementation log
2026-12-21 eight commits on `card/M2-17-term-history`: migration 0005 (`term_date_source`, `terms.start_source`/`end_source`), host policies for api.github.com (60/h) and raw.githubusercontent.com, grouped chamber-correction log (also fixed an M2-14 test whose `dry-run` flag was silently dropped), openstates/people client + YAML DTOs + mapper + 11 trimmed fixtures under `indiana/client/fixtures/people-repo/`, planner/loader and `ingest indiana-term-history [--commit] [--dry-run] [--record-fixtures]`, QA check `indiana-open-first-term-seating` + superseded split. Dependency `yaml` ^2.9.1. Dry run on a dev copy: 148 starts re-dated, 37 confirmed, 1 no published start (greg-walker), 1 no role (michelle-davis HD-58), 0 conflicts, 36 ends kept derived (later than observed), 1 legislator without terms (andy-zay): matches the design simulation. `just check`: typecheck/lint/migrations/web/web-build pass; node 7,705 pass, 1 timeout in `linear-work.mutation.test.ts` under load (passes alone ×3; shared/logging untouched). Deviations: fixture subfolder; `INDIANA_JURISDICTION_ID` reused; extra report fields; no "district not seeded" guard needed.

## Review
2026-12-21 reviewer: approve, minors fixed in the final pass (cfee539): distinct vote/legislator totals for the QA check, superseded split scoped to `openstates:current_role`, one allowance term per position (published preferred), journal newline. `just check` exit 0 (node 7,801, web 2,449, web-build 71).

## Log
- 2026-12-19 filed from the M2-14 review.
- 2026-12-21 moved to research: Dakota (2026-12-21, launch questions file) chose to run the hardening cards now.
- 2026-12-21 research handed back; moved to design (designer agent). Orchestrator decisions: the GitHub `openstates/people` YAML is the source, fetched at a pinned commit through the shared HTTP client (new host policy, no API budget), the commit recorded on the run; add a `terms.start_source` (`derived` | `published`) column, do not overload `source_ref`; a changed `start_on` marks the old row `removed_at` and inserts the new one (soft-delete rule); the QA warning recomputes allowance-only seating from `terms` and `voted_on`; end dates come from YAML where present, else stay derived and flagged; the grouped correction log uses a run-level accumulator flushed once per run with a count and one example vote key.
- 2026-12-21 design handed back and approved under the blanket; worktree `.claude/worktrees/M2-17-term-history`, test db `justus_m2_17_test`. Implementer queued behind the three running implementers (concurrency ceiling).
- 2026-12-21 implementation handed back; trailers normalised; moved to testing (tester agent).
- 2026-12-21 tester: all three ACs pass (58e9bec, 70 cases: end guard, restore with original ids, removal scoping, inclusive overlaps, grouped log, QA set disjoint from M2-14 mismatch set, idempotent second run, run lock, lock-free dry run, migration on populated data, daily step never flips published starts). One minor defect: a YAML alias bomb throws a `ReferenceError` instead of a typed per-file issue; note: `peopleRepoRawUrl` does not validate `commit`. Fix pass sent.
- 2026-12-21 fix pass done (76843f5): `maxAliasCount` + any parse throw → typed `yaml-invalid` issue; commit SHA guard (7–40 lowercase hex) on both people-repo URL builders with `OPENSTATES_PEOPLE_REPO_COMMIT_INVALID`. `just check` exit 0 (node 7,797, web 2,448, web-build 71). Moved to review (reviewer agent).
- 2026-12-21 reviewer: APPROVE, minors (QA vote count sums per legislator; removals "superseded" rule not scoped to Indiana terms; same-day first terms double-counted; journal newline) → final pass sent. Finding 3 (lost run lock ignored mid-run, same as `runIndianaIngest`) → M1-16. Display note (Mike Young SD-35 roles split at 2022-07-27 so "in this seat since" reads 2022) → M2-21.
- 2026-12-21 merged into main (`--no-ff`); branch and worktree removed; `justus_m2_17_test` dropped; schema.md amended (5e056b1). Migration 0005 applied to dev and the production stand-in; `ingest indiana-term-history` run on both: 148 re-dated, 37 confirmed, 1 unpublished start (greg-walker), 1 without a published role (michelle-davis HD-58), 36 ends kept derived; second run on dev wrote nothing. QA on the stand-in: all PASS, the known Zay warn; `indiana-open-first-term-seating`: 0 positions, 150 published open starts, 0 derived. Operator step for staging: redeploy the new sha and run the command there.
