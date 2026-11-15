---
id: M2-04
title: "Web scaffold: Astro static, Vue islands, shadcn-vue, Tailwind, accessibility toolchain"
milestone: M2
status: design
depends_on: []
branch: null
approvals:
  design: null
  final: null
created: 2026-11-07
updated: 2026-11-15
---
## Goal
Create `packages/web`: Astro with static output and the Node adapter for two on-demand routes, `@astrojs/vue`, Tailwind, shadcn-vue initialised with a token set meeting AA contrast in light and dark, a base layout (landmarks, skip link, heading order, `lang`, self-hosted fonts, print styles, reduced motion), and the accessibility toolchain wired into `just check`.

Process: Full pipeline.

## Acceptance criteria
- [ ] `just check` runs axe against every template with representative data and crawls the built site with an accessibility linter; a weight budget per page type is enforced.
- [ ] An empty page passes all checks; the site reads from `@just-us/db` through a read-only role.
- [ ] Every added dependency is listed with its reason.

## Research
`docs/research/web-scaffold.md` (2026-11-15; registry versions from `npm view`, nothing installed). Stack: astro 7.4.12
(Vite 8, Rust compiler, Node ≥ 22.23.4; the plan said 5.x — the current major is 7, days old), @astrojs/vue 7.1.6,
@astrojs/node 11.1.13, vue 3.5.45, tailwindcss + @tailwindcss/vite 4.3.5, shadcn-vue 2.9.0, reka-ui 2.11.0, biome
2.6.8, typescript 7.0.2. Toolchain candidates: @axe-core/playwright 4.14.0, pa11y-ci 5.0.0, @lhci/cli 0.16.1,
html-validate 11.21.1, size-limit 14.3.0, vitest-axe 0.1.0 (stale, 2025-01). Decision-relevant: (1) `astro check`
cannot run under TypeScript 7 (@astrojs/check peers ^5||^6); `tsc -b` ignores `.astro`; (2) Vite resolves the
`development` export condition only when NODE_ENV ≠ production, so `astro build` needs a conditions override for
workspace imports; (3) colour contrast cannot be checked in jsdom — needs a browser or a token-pair script computing
WCAG ratios from the oklch variables; (4) browser-less: html-validate, vitest-axe (contrast off), size-limit, a dist
script, a token-contrast script; browser-needing: axe/Playwright (Chromium ~281 MB, `--only-shell`), pa11y-ci,
Lighthouse CI; (5) Biome treats `.astro`/`.vue` as experimental (`html.experimentalFullSupportEnabled`), Tailwind 4
directives need `css.parser.tailwindDirectives`; `ALTER DEFAULT PRIVILEGES` covers future tables only for the role that
ran it. Risks: TS 7 vs Astro/Vue checking; Astro 7's age; default shadcn tokens have no AA guarantee; a SELECT-only build
role cannot serve the future subscribe write route; Node adapter POST/log behaviour unverified.

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-11-15 Dakota: start Milestone 2 in parallel; moved to research (researcher agent).
- 2026-11-15 research complete; moved to design (designer agent).
