---
id: M2-04
title: "Web scaffold: Astro static, Vue islands, shadcn-vue, Tailwind, accessibility toolchain"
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
Create `packages/web`: Astro with static output and the Node adapter for two on-demand routes, `@astrojs/vue`, Tailwind, shadcn-vue initialised with a token set meeting AA contrast in light and dark, a base layout (landmarks, skip link, heading order, `lang`, self-hosted fonts, print styles, reduced motion), and the accessibility toolchain wired into `just check`.

Process: Full pipeline.

## Acceptance criteria
- [ ] `just check` runs axe against every template with representative data and crawls the built site with an accessibility linter; a weight budget per page type is enforced.
- [ ] An empty page passes all checks; the site reads from `@just-us/db` through a read-only role.
- [ ] Every added dependency is listed with its reason.

## Research

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
