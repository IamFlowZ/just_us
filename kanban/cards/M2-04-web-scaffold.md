---
id: M2-04
title: "Web scaffold: Astro static, Vue islands, shadcn-vue, Tailwind, accessibility toolchain"
milestone: M2
status: done
depends_on: []
branch: card/M2-04-web-scaffold
approvals:
  design:
    by: Dakota
    date: 2026-12-08
    note: "'m2-04 and m2-11 lgtm': all six recommendations. Q1 browser checks join `check` from M2-06; Q2 no toggle; Q3 Atkinson Hyperlegible Next; Q4 digest_issues private; Q5 build against dev db; Q6 second TypeScript accepted."
  final:
    by: Dakota
    date: 2026-12-11
    note: "'approve all 3' (M2-11, M2-04, M1-13)."
created: 2026-11-07
updated: 2026-12-11
---
## Goal
Create `packages/web`: Astro with static output and the Node adapter for two on-demand routes, `@astrojs/vue`, Tailwind, shadcn-vue initialised with a token set meeting AA contrast in light and dark, a base layout (landmarks, skip link, heading order, `lang`, self-hosted fonts, print styles, reduced motion), and the accessibility toolchain wired into `just check`.

Process: Full pipeline.

## Acceptance criteria
- [x] `just check` runs axe against every template with representative data and crawls the built site with an accessibility linter; a weight budget per page type is enforced.
- [x] An empty page passes all checks; the site reads from `@just-us/db` through a read-only role.
- [x] Every added dependency is listed with its reason.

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
Implementer (2026-12-08): 12 commits, last 1f203dd: 58ae0a1 scaffold; c9efe1e shared; be20fed db + migration 0003
(`0003_web_reader_role`); 42ab4de/1f203dd migration-test fixes; 6a4993d tokens; dab49be server; f24c4f8 shadcn; 00af39b
templates and checks; e3918c5 recipes and integration tests (on-demand route checked by hand, recorded in the commit);
d3bc015 `a11y-browser`. Deviations: Vite `development` condition set per environment by a small plugin (Astro 7's
`prerender` environment is out of `vite.ssr.resolve`'s reach); vue-tsc hoisted to root and handed TypeScript 6 by
`scripts/run-vue-tsc.cjs` with its own `tsconfig.vue.json`; Biome 2.6.8 Markdown formatting off, `useVueMultiWordComponentNames`
off for `components/ui` only (~90 `useLiteralKeys` infos, non-failing); shadcn copies declare prop types in-file, tested
colour pairs, solid focus ring, 44 px targets; the CLI's `cn`, `@vueuse/core`, `@lucide/vue` additions reverted;
`session: false`, Astro telemetry off, new `WEB_DATABASE_UNAVAILABLE` error; page test at `src/pages.a11y.test.ts` (any
`.ts` under `src/pages` becomes a route); integration builds in git-ignored `packages/web/.integration-builds/`; fonts via
the Fontsource package (OFL-1.1) as the design says; four db/tools tests now read migration counts from the journal (same
files M2-11 touched: expect a merge conflict). `data-freshness-loaded.json` fixture NOT recorded (the implementer was
correctly denied `justus_production`; orchestrator records it from the dev database). The implementer created the
`justus_web` login role on the shared local server. Dependencies (exact pins, all inside the design's ranges, no audit
advisories): astro 7.4.14, @astrojs/node 11.1.15, @astrojs/vue 7.1.6, vue 3.5.47, tailwindcss + @tailwindcss/vite 4.3.5,
reka-ui 2.12.0, class-variance-authority 0.7.1, clsx 2.1.1, tailwind-merge 3.7.3,
@fontsource-variable/atkinson-hyperlegible-next 5.3.1; dev: typescript 6.0.3, @astrojs/check 0.9.12, vue-tsc 3.3.14,
axe-core 4.14.1, jsdom 31.0.1, @types/jsdom 30.0.0, html-validate 11.27.0, culori 4.0.2, @types/culori 4.0.1, playwright
1.65.2, @axe-core/playwright 4.14.1; root @biomejs/biome 2.6.8. Timings: build ~2.5 s, `web-check` 13–23 s, build
integration test ~15 s, `a11y-browser` ~6 s (home and 404 pass, light and dark). `just check` run 1 lost ~22 files to
load (average ~71, M2-11 running) and showed two real migration-count failures, fixed; run 2 (9 m 32 s): **4 failed |
6,830 passed | 3 skipped | 2 todo**, the four being the M1-11 timing budgets (pass alone, 543/543); `just web-check`
passes on its own. At merge: renumber 0003→0004 if second (file, snapshot, journal, and the "4" in
`migrations.integration.test.ts` and `migration-and-scripts.acceptance.integration.test.ts`); `just db-migrate` then
`just web-role` on the dev database only after merge (the implementer deliberately did not migrate `justus`);
`.env.example` gains `WEB_DATABASE_URL`; schema.md "Roles" paragraph is the orchestrator's. Attack list for the tester:
`findReadOnlyViolations` and the build against an owner URL; plant a `<script>` to see the zero-JS audit and weight checks
fail; plant an unclassified page; tokens.css drift; the role script's password handling.

Fix pass (2026-12-08): c6b8459 `web-login-role.ts` refuses the reader group role, SUPERUSER/CREATEROLE/CREATEDB/REPLICATION/
BYPASSRLS and object-owning roles (`pg_shdepend`, pure `findExistingRoleRefusal`), lookup + CREATE-or-ALTER + GRANT in one
transaction with a savepoint for the concurrent-create path, rows parsed with zod, 7 new integration cases; 0570f48
`read-only-role.ts` scans every non-system schema, `has_any_column_privilege`, new `writableSequences`, grant-planting
tests; 85f5ea2 dark block `@media screen and …` in both the renderer and global.css, print block also targets
`:root[data-theme]`, `print-colours.test.ts`; 46bad48 coverage matches resolved import paths (`testing/imported-templates.ts`,
handles `./`, `../`, `@/`, dynamic imports). Web unit 191 passed; integration 36 passed incl. the tester's web-attacks;
`web-check` exit 0; tsc clean. Three of the four commits carry an Opus co-author trailer (model notice changed
mid-pass); left as is. Full `just check` deferred to the orchestrator before merge (M1-13 implementer on the server).

## Test report
Tester (2026-12-08): verdict ready for review, no blocker or major. `just check` **green: 6,863 passed, 3 skipped, 2 todo, 0
failed** (427 files; no M1-11 flake this time); web-check tail `astro check` 0 errors, html-validate clean, audit-dist 2
pages pass; weights home/404 5.3/60 KiB document, 33.2/40 KiB fonts (90 KiB lookup budget has no page yet); `a11y-browser`
passes light and dark. Added 29 tests in two commits: `packages/web/scripts/web-attacks.acceptance.integration.test.ts`
(20; real commands as child processes against `justus_m2_04_test` with throwaway roles: build fails on owner URL / closed
port / silent TCP server (~7 s timeout, not a hang) / missing or malformed WEB_DATABASE_URL, never prints a password; role
denied 42501 on digest_issues, subscribers, subscriber_districts, magic_link_tokens, writes, truncate, DDL; `create-web-role`
fails closed, refuses owner user, empty password, hostile names, handles quote/dollar/semicolon/percent passwords twice;
planted inline/module/handler scripts, missing skip link/lang/stylesheet fail the audit; 150 KiB module and 45 KiB font
fail budgets; unclassified page refused) and `packages/web/src/acceptance/tokens-css-contrast.acceptance.test.ts` (9;
independent WCAG ratios via culori over all three token blocks, 4.5:1 text, 3:1 border/ring/fill, tokens.css equals
design-tokens.ts). Manual drills: `--ring` edit, untested template, duplicate id all caught. Defects, none above minor: build
log prints error class names not `WEB_DATABASE_*` codes (info); `check-page-weight` ignores inline scripts (audit-dist
covers them, info); the Vue runtime `dist/client/_astro/client.*.js` is emitted unreferenced (minor); failed build leaves a
partial `client/` dir (info). Gaps: freshness fixture (orchestrator), on-demand route (no page yet), screen reader and 400%
zoom manual pass (reviewer, page cards).

## Review
Reviewer (2026-12-08): **approve with fixes**, no blocker or major. Findings: (1) minor, `web-login-role.ts:110-137` ALTERs
any existing role named in WEB_DATABASE_URL (would demote an admin on EC2, or give the reader group role LOGIN then fail
the GRANT half-way; no transaction) → fix now; (2) minor, `read-only-role.ts:48-61` `has_table_privilege` misses
column-level grants, sequences, non-public schemas → fix now; (3) minor, password is a literal in the CREATE/ALTER
statement so a failure writes it to the Postgres server log → follow-up on M2-10 (client-side SCRAM verifier); (4) minor,
dark block `:root:not([data-theme='light'])` outranks the print block, dark-mode printing gives grey on white → fix now
(`@media screen and …`); (5) minor, `templates-covered.test.ts:48` matches by file name only → fix now; (6) minor,
`check-page-weight.ts:113` and the link audit miss Astro islands (`<astro-island component-url>` + inline script), so
the 90 KiB lookup budget would not count the Vue runtime → follow-up on M2-09; the unreferenced `client.*.js` accepted as
is; (7) `drizzle-orm` and `@types/pg` added to packages/web but missing from the card's list (both already in the
lockfile) → noted here; (8) nit, Vue's compiler finds TypeScript 7 at build so prop types are in-file, rule lives in a
comment; `tsconfig.vue.json` covers only `components/**/*.vue` → follow-up (`registerTS` → TypeScript 6). Checked fine:
migration grants exactly the designed tables and revokes the five private ones; the condition plugin reaches ssr,
prerender, astro and not client; vue-tsc really runs TypeScript 6.0.3; no address/key logging; Biome changes justified.
Lockfile also bumps vite 8.3.1→8.4.2, rolldown, zod 4.6.7 repo-wide. What the browser-less toolchain cannot catch: axe in
jsdom returns contrast, target size, focus visibility and reflow as "incomplete" (unreported); the token test cannot see
Tailwind palette colours or opacity modifiers in templates; the zero-JS audit misses `javascript:` URLs; the motion check
only confirms a rule exists. Screen-reader pass, 400% zoom and print checks outstanding → page cards. Merge: renumber to
0004 (file, journal idx 4, snapshot rebuilt from M2-11's 0003 with `prevId`, counts 4→5 in `migrations.integration.test.ts`
and `migration-and-scripts.acceptance.integration.test.ts`); reset/re-migrate any database that already applied M2-04's
0003 (`justus_m2_04_test`; verify `justus`, `justus_test`) since drizzle skips earlier `when` stamps; schema.md "Roles"
paragraph; dev db `just db-migrate` then `just web-role` before `just check` on main (check now builds through
WEB_DATABASE_URL); record `data-freshness-loaded.json`.

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-11-15 Dakota: start Milestone 2 in parallel; moved to research (researcher agent).
- 2026-11-15 research complete; moved to design (designer agent).
- 2026-11-15 design handed back; moved to design-approval (gate 1).
- 2026-12-08 Dakota approved the design with every recommendation. Migration numbering: both designs generate 0003; whichever merges second is renumbered to 0004 by the orchestrator at merge (expected: this card). Worktree `.claude/worktrees/M2-04-web-scaffold`, test db `justus_m2_04_test`; implementer (opus) started.
- 2026-12-08 implementation handed back (12 commits); moved to testing (tester agent).
- 2026-12-08 tester: ready for review, check green; moved to review (reviewer agent).
- 2026-12-08 reviewer approve with fixes; findings 1, 2, 4, 5 sent to the implementer as a fix pass; 3 → M2-10, 6 → M2-09, 8 → follow-up; then final-approval.
- 2026-12-08 fix pass done; moved to final-approval (gate 2). Merge after M2-11: renumber to 0004, re-migrate databases that applied this branch's 0003, schema.md Roles paragraph, dev db migrate + web-role, freshness fixture, full check.
- 2026-12-11 Dakota approved; main merged into the branch (f082601: migration renumbered 0003→0004, journal idx 4, snapshot chained to M2-11's, counts 4→5, the auto-merged journal test corrected), then merged to main second (f282cfd, --no-ff). Orchestrator: `justus_m2_04_test` recreated; dev db migrated (0003+0004) and `just web-role` run; root `.env` gained `WEB_DATABASE_URL`; `data-freshness-loaded.json` recorded from the dev database with two fixture tests; schema.md Roles paragraph; CLAUDE.md web commands. Manual screen-reader, 400% zoom and print passes stay with the page cards (M2-06..M2-09).
