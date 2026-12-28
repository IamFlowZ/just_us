---
id: M2-31
title: "just check runs the a11y-browser suite against a lookup result page"
milestone: M2
status: backlog
depends_on: [M2-27]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-28
updated: 2026-12-28
---
## Goal
M2-27 research found that `just check` browser-checks no lookup result page: `a11y-browser` needs `--lookup-origin`
and nothing supplies it. Boot the Astro server in the web-build project with a fake geocoder (the existing lookup
acceptance fixtures), post the no-match and match fixtures, and run the axe/keyboard/zoom checks over both result pages
plus the 429 and 503 pages.

## Acceptance criteria
- [ ] `just check` fails when a lookup result page regresses on any browser a11y check.
- [ ] No live Census request during the check.

## Log
- 2026-12-28 filed from M2-27 research/design.
