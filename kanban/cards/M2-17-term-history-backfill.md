---
id: M2-17
title: Backfill real Indiana term history and warn on open-first-term seating
milestone: M2
status: backlog
depends_on: [M2-14]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-19
updated: 2026-12-19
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

## Log
- 2026-12-19 filed from the M2-14 review.
