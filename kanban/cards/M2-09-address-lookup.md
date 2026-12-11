---
id: M2-09
title: Address lookup form and result page
milestone: M2
status: design
depends_on: [M2-04, M1-14]
branch: null
approvals:
  design: null
  final: null
created: 2026-11-07
updated: 2026-12-08
---
## Goal
A form that POSTs to an on-demand route; the server calls the Census (with the 2020 fallback) and renders a full HTML result naming the matched address list and the five legislators; a Vue island improves the form when scripts run. Subscription is not on this card.

Process: Page card (lighter process, agreed 2026-11-07): one combined research-and-design note → Dakota approves → implementation → testing → review → Dakota approves.

## Acceptance criteria
- [ ] The address never appears in a URL, a log line, a cache key or an error; the `packages/geo` privacy scans pass against the server's logs.
- [ ] Rate limited per client to protect the Census; a no-match shows the approved guidance text.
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
- 2026-12-08 From M2-04 review: `check-page-weight.ts` and the link audit count only `<script type=module src>`; Astro islands load via `<astro-island component-url/renderer-url>` plus an inline script, so the lookup island's Vue runtime (~74 KB raw) would escape the 90 KiB budget. Extend both before the lookup page ships.
- 2026-12-11 Dakota: "get started" (2026-12-11). Moved to design: combined research-and-design note (designer agent). Independent of M2-05 (uses packages/geo).
