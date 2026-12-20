---
id: M2-12
title: Session and Congress cutover (dated)
milestone: M2
status: implementation
depends_on: []
branch: null
approvals:
  design: null
  final:
    by: Dakota
    date: 2026-12-08
    note: "'approve M2-12, merge it'. Unit 1 (2027 session seed) only; later units get their own gate."
created: 2026-11-07
updated: 2026-12-19
---
## Goal
Launch-critical calendar work: seed the 2027 Indiana session before Organization Day (2026-11-17) with `end_on` at the constitutional deadline until sine die is known; re-run the Indiana roster after the 17th and verify departures and arrivals; before 2027-01-03 run the final 119th pass and prepare `--congress 120`; verify the Census layer names after the new year.

Process: Operational card run by the orchestrator with Dakota; results recorded as dates pass.

## Acceptance criteria
- [ ] 2027 session row seeded and migrated into the production stand-in before 2026-11-17.
- [x] Roster re-run after 2026-11-17 shows outgoing members inactive with closed terms and new members with open terms (or the Open States lag is recorded with a retry date).
- [ ] Final 119th pass and the 120th preparation recorded with dates; geocoder layer names verified in January.

## Research

## Design

## Implementation log
Unit 1 (implementer, 2026-11-15): `ae74002` `seedAll` demotes a level's other sessions when it inserts a seeded active
one (fires only on the run that inserts the new row, so `is_active` stays ingest's afterwards); `31e839c` seeds 2027
(2026-11-17 → 2027-04-29 as a deadline placeholder, active) and sets 2026 `isActive: false`. Tests: seed data and the
activation rule (unit); re-seed of a database holding 2026 active ends with 2027 active, 2026 inactive, 2026 bills
untouched (integration); existing seed and `load-sessions` tests updated. Orchestrator's first `just check` was corrupted by the laptop sleeping (four tests ran ~950 s, no summary printed); the rerun on a quiet machine: **5,395 passed, 3 skipped, 2 todo, 0 failed** (main baseline 5,381). Apply to the production stand-in with
`DATABASE_URL=<production url> just db-seed` (expect "1 inserted … activated state:2027, 1 other session(s)
deactivated"). Caveats: Open States lists sessions 2009–2026 only (one live request), so any Indiana ingest run makes
2026 active again and `--session 2027` fails with `OpenStatesSessionNotFoundError` until Open States adds it; roster
runs from the 17th date new terms from 2026-11-17.

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-11-15 Dakota: start Milestone 2; worktree `card/M2-12-session-congress-cutover` created; 2027 session seed to the implementer (Organization Day is 2026-11-17).
- 2026-11-15 unit 1 (2027 seed) green; moved to final-approval (gate 2) for the merge and the production seed command.
- 2026-11-15 full check rerun green (5,395); awaiting Dakota's merge approval and the production seed command.
- 2026-12-08 Dakota approved unit 1; merged to main (05b6303, --no-ff), branch deleted. Production seed command handed to Dakota. Remaining units: roster re-run (Organization Day passed 2026-11-17), final 119th pass and `--congress 120` prep before 2027-01-03, Census layer names in January.
- 2026-12-08 main check after the three merges: 6,549 passed, 1 failed (text-normalisation timing budget, known M1-11 flake under load, two implementers running). Open States now lists Indiana session 2027 (2026-11-17..2027-04-29, one live request today), so `--session 2027` works and the roster re-run is unblocked.
- 2026-12-19 roster check after the `--full` Indiana runs of 2026-12-11 (dev and production stand-in): Open States `/people` still returns the same 150 members (people watermark 2026-10-22; 150 unchanged, 4 skipped non-legislative roles), all 150 live terms open, 0 closed, QA `indiana-roster` 100/100 + 50/50. Open States has not yet published the post-election roster (new members took office 2026-11-04), so the AC's lag clause applies: retry `just ingest indiana --session 2027` weekly, next 2026-12-26, and before the session opens in January. Final 119th pass scheduled for 2027-01-03/04 after sine die; `--congress 120` members pass right after; Census layer-name check in the first January lookup run.
- 2026-12-19 roster re-run (dev `--full`, M2-14 post-merge): Open States now publishes the post-election roster: 187 Open States legislators on dev, 150 active with open terms, 37 inactive with closed terms; QA `indiana-roster` 100/100 + 50/50. AC met on dev; the production stand-in follows when its run succeeds (Open States timeouts today).
- 2026-12-20 production stand-in roster updated by the same run (post-election people step applied); `indiana-roster` PASS.
