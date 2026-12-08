---
id: M2-04
title: "Web scaffold: Astro static, Vue islands, shadcn-vue, Tailwind, accessibility toolchain"
milestone: M2
status: implementation
depends_on: []
branch: card/M2-04-web-scaffold
approvals:
  design:
    by: Dakota
    date: 2026-12-08
    note: "'m2-04 and m2-11 lgtm': all six recommendations. Q1 browser checks join `check` from M2-06; Q2 no toggle; Q3 Atkinson Hyperlegible Next; Q4 digest_issues private; Q5 build against dev db; Q6 second TypeScript accepted."
  final: null
created: 2026-11-07
updated: 2026-12-08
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
`docs/design/M2-04-web-scaffold.md` (2026-11-15). **TypeScript checking:** the package is split — plain Node `.ts` (env,
database, queries, tokens, scripts) stays in the root `tsc -b` on TypeScript 7; templates (`.astro`/`.vue`) are checked
by `astro check` and `vue-tsc` on TypeScript 6.0.3 pinned in `packages/web` only (spike gate 1: if that install fails,
templates go unchecked and stay thin). **Lint/format:** Biome only, moved to exactly 2.6.8 with experimental
`.astro`/`.vue` support and Tailwind directives on, `noUndeclaredVariables` off for templates (spike gate 2 for
unused-variable false positives). **Toolchain in `just check`, no browser:** axe in jsdom over every template (a test fails
if a template has no axe test); a token-contrast unit test (text 4.5:1, borders and focus 3:1, light and dark);
html-validate over every built page; an audit script for zero JS, links, skip link, reduced motion; a weight script
(60 KiB gzip static pages, 90 KiB lookup, 40 KiB fonts). `just a11y-browser` (Playwright + full axe, 320 px reflow,
reduced motion) optional. **Build and database:** workspace sources resolved in production through an SSR-only
`development` condition; reads through `justus_web` owned by `justus_web_reader` (migration 0003, role and grants only;
subscriber tables revoked); every table classified public/private with an enforcing test; the build fails if its role can
write; home page shows "Data last updated" from a real read; dark mode follows the OS with no JavaScript. Deltas:
`TABLE_ACCESS`, two pool options on `createDatabase`, a generic `loadEnvironment` in `@just-us/shared`. **Dependencies:**
runtime astro, @astrojs/node, @astrojs/vue, vue, tailwindcss + @tailwindcss/vite, reka-ui, class-variance-authority,
clsx, tailwind-merge, Atkinson Hyperlegible Next (fontsource), @vueuse/core only if needed; dev (web only) typescript
6.0.3, @astrojs/check, vue-tsc, axe-core, jsdom, html-validate, culori, playwright, @axe-core/playwright.
- **Open questions for Dakota** (recommendations in bold): Q1 browser checks in `just check`? CLAUDE.md asks for target
  size and reflow, which need a browser → **add from M2-06, or amend CLAUDE.md**. Q2 theme toggle → **none at launch,
  follow the system**. Q3 typeface → **Atkinson Hyperlegible Next, upright only (34 KB)**. Q4 is `digest_issues` private →
  **yes for now**. Q5 which database does `check` build against → **dev; M2-05 can add sampling**. Q6 accept a second
  TypeScript (6.0.3) in the lockfile for `packages/web` → **yes**.
- Note: migration numbering — M2-11's design also proposes a migration 0003; whichever card merges second renumbers.

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-11-15 Dakota: start Milestone 2 in parallel; moved to research (researcher agent).
- 2026-11-15 research complete; moved to design (designer agent).
- 2026-11-15 design handed back; moved to design-approval (gate 1).
- 2026-12-08 Dakota approved the design with every recommendation. Migration numbering: both designs generate 0003; whichever merges second is renumbered to 0004 by the orchestrator at merge (expected: this card). Worktree `.claude/worktrees/M2-04-web-scaffold`, test db `justus_m2_04_test`; implementer (opus) started.
