---
id: M2-08
title: Vote page
milestone: M2
status: done
depends_on: [M2-05]
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-19
    note: "'consider everything approved' (2026-12-19), all five recommendations: grouped-by-position rows alphabetical within; keep the wrong-Johnson guard + ingest card M2-14; tie-breaks from `raw` behind zod; hierarchical routes; Indiana-only federal rows at launch with scope note. Absorb M2-05 §12."
  final:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer request-changes findings all fixed. VoiceOver pass still owed by Dakota."
created: 2026-11-07
updated: 2026-12-19
---
## Goal
Question, date, result, totals, and the positions table: one row per legislator with party and district, header scope, ordered by the server (static).

Process: Page card (lighter process, agreed 2026-11-07): one combined research-and-design note → Dakota approves → implementation → testing → review → Dakota approves.

## Acceptance criteria
- [x] The positions table passes a screen-reader audit (header scope, caption, row/column navigation).
- [x] Complete HTML with no JavaScript; where a form exists, it works without scripts.
- [x] WCAG 2.2 AA: contrast, focus visibility, target size, reflow at 400 percent zoom and reduced motion pass the toolchain; data tables carry header scope; plain language in copy we write.
- [x] Self-hosted fonts, no third-party scripts; weight under the page-type budget measured on the built output.
- [ ] Manual screen-reader pass (VoiceOver) recorded on the card at review.

## Research

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-12-11 Dakota: "get started" (2026-12-11). Moved to design: combined research-and-design note (designer agent), in parallel with M2-05 research; the note must state the view model it needs from M2-05.
- 2026-12-11 combined note handed back: `docs/design/M2-08-vote-page.md`. `VotePageData`/`VotePositionData` from `listVotePages(executor)` (M2-05), pure `toVotePageView`; route `/votes/us/119/2/senate/244`, `/votes/in/2026/senate/231` (2,280 pages: 676 House, 915 Senate, 689 Indiana); federal tables are 9 or 2 rows (Indiana delegation only), Indiana 100 or 49–50; heaviest page ≈ 13 KiB of 60; `votePath` into M2-06's `site-routes.ts`; reuses `WEB_PAGE_DATA_INCONSISTENT`; no schema change, no deps. Data findings: Open States attaches Rep. Blake Johnson's id to "Johnson" on all 301 Indiana Senate votes (Sen. Tyler Johnson has none) — page prints the name unlinked; 8 VP tie-breaks live only in `raw`; House motion kind always empty. Five open questions (Q1 grouped-by-position rows, alphabetical within; Q2 keep guard + file an ingest card for chamber-mismatched voter ids and a QA check; Q3 tie-breaks from `raw` behind zod; Q4 hierarchical routes, decide with M2-07 Q1; Q5 Indiana-only federal rows at launch).
- 2026-12-11 moved to design-approval (gate 1); open questions consolidated for Dakota by the orchestrator.
- 2026-12-19 gate 1 approved with all recommendations under Dakota's blanket approval. Designer amending the note for M2-05 §12 before implementation starts.
- 2026-12-19 note amended to v0.2 for M2-05 §12 (`VotePageView`/`VotePositionView` from M2-05, `VotePageModel` here, `routeKey`, ISO `votedAt`, `getSitePages().votes`, routes/errors/date helpers/browser-check picker shared; decisions recorded, no open questions). Implementation waits for M2-05 to merge.
- 2026-12-19 M2-05 merged; worktree `.claude/worktrees/M2-08-vote-page`, branch `card/M2-08-vote-page`, test db `justus_m2_08_test`; moved to implementation.
- 2026-12-20 implementation handed back (8 commits, 017c3b5..0e469c0, main with M2-16 merged in, no conflicts): route `votes/[...vote].astro`, `vote-page/` model modules, six components, `vote` page type (60/40), 12 recorded fixtures + `just web-record-vote-fixtures`, `votes-build.integration.test.ts`, `withErrorCodeInMessage` copied byte-for-byte from M2-06. Dev: 2,280 vote pages (1,591 federal, 689 Indiana); `web-build` 55–69 s; `web-check` 197 s all passing; heaviest page 9.8 of 60 KiB (107-nomination en bloc vote). Before M2-16 the audit/weight scripts ran out of heap at 2 GB (confirms M2-16 was needed). Titles counted as escaped HTML (`&#39;` in O'Brien). Deviations: new copy fields (`noCountText`, totals sentence, `totalsScopeNote` nullable); Speaker-election caption follows the row-order rule; wrong-Johnson guard tested by inline edit (no stored case after M2-14); link builders in `published-link-builders.ts` (M2-07 planned the same file: reconcile at merge); own truncation helper (M2-06 has `truncateAtWord`: reconcile). Check: 7,862 passed, only shared timing budgets fail after re-run. Moved to testing (tester agent).
- 2026-12-20 tester: pass with minors (55 tests, commit 8ec68c5). All 2,280 built pages checked: table semantics, group order, no empty cells; 0 scripts; axe light/dark at 320 px; all 8 VP tie-breaks; titles never over 70 escaped chars; build aborts with no HTML on corrupt data. D1: the four-column positions table is 308–372 px wide inside a 288 px box at 320 px, so the labelled scroll region scrolls sideways (allowed by 1.4.10's data-table exception, but the design said it fits) → fix padding/column widths to fit. D2: `a11y-browser` largest-page picker arrives with M2-06. D3 (harness, fixed by the tester): `votes-build.integration.test.ts` seeded in `beforeAll` without truncating. Fix pass sent for D1; then review.
- 2026-12-20 fix pass done (a31a7d5: narrow-width table styles under 30rem, "Dist." short header with the full word visually hidden, `overflow-wrap: anywhere`; browser reflow check in `votes-build.integration.test.ts` via `table-reflow-in-browser.ts`, proven to catch the regression; 4783198 merge main, page-types home/notFound/lookup/vote). Headless Chromium sweep: all 2,280 pages fit at 320 px. Check: 8,380 passed, 0 failed; 5 files lock-timed-out in setup and pass alone. Dev `web-check` 126 s green on 2,283 pages; heaviest 10.0 of 60 KiB. Moved to review (reviewer agent).
- 2026-12-20 reviewer: request changes (from the merge, not the logic). Major: two tests assert names are plain text against live `PAGE_TYPES`; with M2-06 on main the legislator type exists so names link → explicit gated/published link builders in tests. Minor: models built during render, not in `getStaticPaths` (errors lack code and vote identity) → wrap in `withErrorCodeInMessage`; `overflow-wrap: anywhere` splits Charbonneau/Shackleford/Zimmerman mid-word at 320 px (WCAG-fine, follow-up); fresh checkout's `just check` fails until Chromium is installed (test runs before `a11y-browser`'s install) → install step; adversarial build test repeats a full build; fixture loader casts instead of parsing. Correct: caption/scope, ordering, particles, unlinked names, Speaker election, tie-breaks, UTC-midnight dates, escaped titles, zero scripts; "Dist." hidden-label pattern is right. Merge notes: keep this card's `published-link-builders.ts` (covers all three types) and alias main's `LinkTargets`; converge on main's `truncateAtWord`/`escapedLength`/`document-title.ts`; dedupe the print `thead` rule. Fix pass sent; then merge.
- 2026-12-20 fix pass + two merges of main (39b2794 M2-06; 2e84d6f M2-07): one link mechanism (`server/published-link-builders.ts`, M2-07's copy deleted, `LinkTargets` aliased), titles on main's helpers, models built in `getStaticPaths` with coded errors, zod-parsed fixtures, Chromium auto-install for the reflow check, release-site tests cover six page types. Idle-machine numbers: `web-build` 6,409 pages in 20 s (AC met), `web-check` 85 s, `a11y-browser` 51 s on first+largest of all types, `just check` 9,545 passed in 619 s. Heaviest: bill 57.0/80, vote 10.8/60, legislator 10.4/60, lookup 53.1/90 KiB. Merged to main (--no-ff). Open: AC5 VoiceOver (Dakota); follow-up: Name column mid-word breaks at 320 px (M2-18).
