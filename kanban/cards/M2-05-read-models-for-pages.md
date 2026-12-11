---
id: M2-05
title: Read models for pages
milestone: M2
status: research
depends_on: [M2-04]
branch: null
approvals:
  design: null
  final: null
created: 2026-11-07
updated: 2026-12-11
---
## Goal
Pure query functions for the legislator, bill and vote pages and for the lists the static build enumerates, all filtering with `notRemoved`.

Process: Full pipeline.

## Acceptance criteria
- [ ] Legislator: identity, current term and district, sponsorships by role, recent votes with position. Bill: identity, sponsors, actions, versions with official links, roll calls, the current official summary when one exists. Vote: question, result, totals, positions by legislator with party and district.
- [ ] Integration tests against the seeded test database; every query has an index to use.
- [ ] The static build enumerates all 162 legislators, every tracked bill and every roll call from the production stand-in in under five minutes.

## Research

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-12-11 moved to research (researcher agent); design follows once the three page notes name their view models.
