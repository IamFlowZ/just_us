---
id: M2-12
title: Session and Congress cutover (dated)
milestone: M2
status: backlog
depends_on: []
branch: null
approvals:
  design: null
  final: null
created: 2026-11-07
updated: 2026-11-07
---
## Goal
Launch-critical calendar work: seed the 2027 Indiana session before Organization Day (2026-11-17) with `end_on` at the constitutional deadline until sine die is known; re-run the Indiana roster after the 17th and verify departures and arrivals; before 2027-01-03 run the final 119th pass and prepare `--congress 120`; verify the Census layer names after the new year.

Process: Operational card run by the orchestrator with Dakota; results recorded as dates pass.

## Acceptance criteria
- [ ] 2027 session row seeded and migrated into the production stand-in before 2026-11-17.
- [ ] Roster re-run after 2026-11-17 shows outgoing members inactive with closed terms and new members with open terms (or the Open States lag is recorded with a retry date).
- [ ] Final 119th pass and the 120th preparation recorded with dates; geocoder layer names verified in January.

## Research

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
