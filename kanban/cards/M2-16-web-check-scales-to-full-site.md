---
id: M2-16
title: Make web-check scale to the full site (streaming audit and weight checks)
milestone: M2
status: done
depends_on: [M2-04]
branch: card/M2-16-web-check-scale
approvals:
  design:
    by: Dakota
    date: 2026-12-19
    note: "'consider everything approved' (2026-12-19); design is the inline spec below, written by the orchestrator from M2-05's spike measurements."
  final:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer approve, minors fixed."
created: 2026-12-19
updated: 2026-12-19
---
## Goal
M2-05's spike built all 6,370 pages in 16 s, but `just web-check` cannot process them: `audit-dist` and `check-page-weight` read every page at once (`Promise.all` in `built-site.ts`) and build a JSDOM per page, exhausting the default heap; with a 12 GiB heap they take 531 s and 237 s, and html-validate takes 82 s. `just check` must stay runnable on a laptop once real pages exist, so the scripts must stream.

Design (inline): walk `dist/client` once, process pages one at a time (or a bounded pool of 4) with flat memory; the link audit collects the set of built paths first (cheap), then streams pages extracting `href`/`src`/`<astro-island>` attributes with a lightweight tokenizer or a single reused parser instead of one JSDOM per page; the weight check gzips each file as a stream and keeps only per-type maxima; html-validate runs with its CLI over the directory (or is batched) and its `long-title` rule stays on; axe-in-jsdom keeps its sampled representative pages (unchanged). Targets measured on the dev database build of 6,372 pages: audit under 60 s, weight check under 30 s, peak RSS under 1 GiB, no `--max-old-space-size`. Keep the M2-09 extension (island component/renderer/before-hydration files counted transitively, third-party script URL failure) working: M2-09 is in flight on its own branch and will touch `check-page-weight.ts` and the audit too, so keep the public function names and test names stable and put the streaming inside, to minimise the merge.

Process: implementation → testing → review (design inline).

## Acceptance criteria
- [ ] `just web-check` over a 6,372-page dev build completes with default Node heap; audit under 60 s and weight check under 30 s on the laptop when idle; peak RSS recorded in the card.
- [x] Results are identical to the current scripts on the two-page build (same failures on planted defects: a `<script>` in a page, a dead internal link, an over-budget page).
- [x] Unit tests cover the tokenizer/extractor and the streaming gzip measure; an integration test builds a synthetic 2,000-page dist and runs both scripts under a memory assertion.

## Research
M2-05 hand-back 2026-12-19 (spike timings); `packages/web/scripts/*`, `packages/web/src/testing/built-site.ts`.

## Log
- 2026-12-19 filed from the M2-05 spike; worktree `.claude/worktrees/M2-16-web-check-scale`, test db `justus_m2_16_test`; moved straight to implementation under the blanket approval.
- 2026-12-19 implementer started (a slot freed when the M2-14 tester finished).
- 2026-12-19 implementation handed back (4 commits, 5cd56f8..ebd63cc): `readBuiltSite` lists once and reads lazily (pages never cached), new `page-facts.ts` (`extractPageFacts`, one parse5 walk per page replacing JSDOM), audit and weight stream one page at a time, `validate-html.ts` runs the html-validate CLI in 4 parallel batches of 400 with `long-title` on; synthetic-dist generator + harness; `web-checks-at-scale.integration.test.ts` (2,000 pages, planted defects, RSS < 512 MiB). Measured (default heap): audit 2,000 pages OOM@99 s → 2.2 s/138 MB; weight OOM@60 s → 2.0 s/196 MB; 6,372 pages: audit 5.7 s/161 MB, weight 11.2 s/166 MB (load 6), html-validate 270 s serial → 141 s batched at load 13–28 (idle estimate ≈ 30 s). Output byte-identical to main on 10 planted-defect comparisons. New dev dependency `parse5` 8.1.1 (already jsdom's exact version; parity by construction) accepted under the blanket approval. Island modules counted one import level (M2-09's transitive closure replaces it). AC1 idle timings still to be taken. Merge order: M2-16 before M2-09; M2-09 then moves its script-src/inline-text checks onto `PageFacts`. Moved to testing (tester agent).
- 2026-12-19 tester: AC2/AC3 pass, AC1 partly (audit 6.6 s/152 MB, weight 8.6 s/178 MB at load 3.5; both finish under a 256 MB heap; html-validate 150 s at load 7–15, idle not measured). Parity byte-identical vs main except the documented island row; main on 400 pages 84 s/763 MB vs branch 7 s/122 MB. Defects: MAJOR parse5 default scripting mode treats `<noscript>` content as text, hiding planted scripts/links/stylesheets inside it (fix `scriptingEnabled: false`); MINOR no per-batch timeout in `validate-html.ts`; MINOR a failed/killed batch is not named; MINOR an empty dist passes with 0 pages (old CLI exited 1). Check unusable under load (Postgres connection timeouts). Fix pass sent; then review.
- 2026-12-19 fix pass done (9affa87 `scriptingEnabled: false`, 68/68 jsdom-oracle cases; e84c0c3 per-batch timeout 20 s + 1 s/page, failed batches named with first/last page, empty dist exits 1). Parity: 12 comparisons on the two-page build byte-identical incl. `<noscript>` variants. Moved to review (reviewer agent).
- 2026-12-19 reviewer: APPROVE (124 script tests pass; parity probe of 10 odd-markup cases matched jsdom). Minors sent as a last fix pass: html-validate CLI globs each path, so `[`/`*`/`?` in a built path silently skips it → escape or fail loudly; cap per-batch report output. Accepted deviation recorded: island modules counted one level deep (differs from main until M2-09's transitive closure). Nits deferred. Follow-up at M2-09 merge: `a11y-browser.ts` → `listBuiltPagePaths`.
- M2-09 merge notes (from the reviewer): justfile keeps the `valid-autocomplete` comment above the `validate-html.ts` line (drop `npx html-validate`); `audit-dist.ts` rebases its jsdom queries onto `PageFacts`, which needs new facts (every `script[src]`, inline script text, `<style>` text + `[style]` values, every `link[href]` with rel tokens and `as`) each added to the jsdom oracle test; island-on-no-JS check becomes `page.islands.length > 0`; `island-assets.ts` drops `listPageModuleUrls(document)` for `page.moduleUrls`, imports `ISLAND_MODULE_ATTRIBUTES` from page-facts, filters `''` URLs; `check-page-weight.ts` replaces `staticImports`/`moduleImports` with `collectModuleClosure(site, partitionPageModuleUrls(page.moduleUrls).sitePaths).files`, memoised per entry set; `WeightReport.weights` holds only the heaviest page per type.
- 2026-12-20 last fix pass (6f0164b: `escapeGlobPath` + `findUnmatchedGlobPaths` safety net, 200-line report cap, JSDoc). Merged to main (--no-ff). AC1 partly measured (audit 6.6 s/152 MB, weight 8.6 s/178 MB at load 3.5 on 6,372 synthetic pages, both under a 256 MB heap); idle html-validate timing and the real dev-build run are recorded once a page card builds the full site.
