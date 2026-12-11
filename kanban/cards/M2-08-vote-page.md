---
id: M2-08
title: Vote page
milestone: M2
status: design
depends_on: [M2-05]
branch: null
approvals:
  design: null
  final: null
created: 2026-11-07
updated: 2026-12-11
---
## Goal
Question, date, result, totals, and the positions table: one row per legislator with party and district, header scope, ordered by the server (static).

Process: Page card (lighter process, agreed 2026-11-07): one combined research-and-design note → Dakota approves → implementation → testing → review → Dakota approves.

## Acceptance criteria
- [ ] The positions table passes a screen-reader audit (header scope, caption, row/column navigation).
- [ ] Complete HTML with no JavaScript; where a form exists, it works without scripts.
- [ ] WCAG 2.2 AA: contrast, focus visibility, target size, reflow at 400 percent zoom and reduced motion pass the toolchain; data tables carry header scope; plain language in copy we write.
- [ ] Self-hosted fonts, no third-party scripts; weight under the page-type budget measured on the built output.
- [ ] Manual screen-reader pass (VoiceOver) recorded on the card at review.

## Research

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-12-11 Dakota: "get started" (2026-12-11). Moved to design: combined research-and-design note (designer agent), in parallel with M2-05 research; the note must state the view model it needs from M2-05.
