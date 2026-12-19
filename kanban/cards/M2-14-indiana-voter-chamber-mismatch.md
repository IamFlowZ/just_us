---
id: M2-14
title: Re-resolve Indiana voters whose upstream id is not seated in the vote's chamber
milestone: M2
status: design
depends_on: [M1-06]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-19
updated: 2026-12-19
---
## Goal
Open States attaches Rep. Blake Johnson's person id to the voter printed "Johnson" on all 301 Indiana Senate roll calls of 2026, so Sen. Tyler Johnson (SD 14) has no recorded votes and a House member is credited with Senate positions. When an upstream voter id belongs to a legislator who holds no live term in the vote's chamber on the vote date, re-resolve by printed name within that chamber (the existing name resolver), record the override in the position's raw/notes, and add a `just qa` check that fails on chamber mismatches. Re-run on dev and the production stand-in; M2-08's unlinked-name guard then has nothing to guard.

Process: Full pipeline (small).

## Acceptance criteria
- [ ] A vote position whose upstream voter has no live term in the vote's chamber on that date is re-resolved by name within the chamber, or left unresolved with the printed name, never attributed to the other chamber's member.
- [ ] `just qa` gains `indiana-voter-chamber-mismatch` (fail on any live position attributed across chambers).
- [ ] After a re-run on dev, Sen. Tyler Johnson has his 2026 Senate positions and Rep. Blake Johnson has no Senate positions; recorded in the card.

## Research
`docs/research/indiana-voter-chamber-mismatch.md` (2026-12-19).

M2-08 design note `docs/design/M2-08-vote-page.md` finding F6 (2026-12-11); Indiana voter resolution in `docs/design/M1-06-open-states.md`.

## Log
- 2026-12-19 filed from M2-08 Q2 under Dakota's blanket approval; moved to research (researcher agent).
- 2026-12-19 research handed back: upstream Open States sends Blake Johnson's person id (`current_role.org_classification = lower`) on all 301 Senate "Johnson" rows since the 2026-12-11 refresh (the Sept fixtures had Tyler's id on the Senate rows and, wrongly, on 16 House rows; both flipped); our resolver trusts any person id with no chamber check; a chamber-constrained `resolveName` agrees with stored attribution everywhere except those 301 rows and returns Tyler uniquely; `reresolvePositions` only touches `legislator_id IS NULL`, and corrected attributions change `voter_key` (removed + inserted, no counter); `vote_positions` has no raw/notes column; Zay (former member, no terms) needs a no-terms policy. Moved to design (designer agent).
