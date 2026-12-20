---
id: M2-08
title: Vote page
milestone: M2
status: implementation
depends_on: [M2-05]
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-19
    note: "'consider everything approved' (2026-12-19), all five recommendations: grouped-by-position rows alphabetical within; keep the wrong-Johnson guard + ingest card M2-14; tie-breaks from `raw` behind zod; hierarchical routes; Indiana-only federal rows at launch with scope note. Absorb M2-05 §12."
  final: null
created: 2026-11-07
updated: 2026-12-19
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
- 2026-12-11 combined note handed back: `docs/design/M2-08-vote-page.md`. `VotePageData`/`VotePositionData` from `listVotePages(executor)` (M2-05), pure `toVotePageView`; route `/votes/us/119/2/senate/244`, `/votes/in/2026/senate/231` (2,280 pages: 676 House, 915 Senate, 689 Indiana); federal tables are 9 or 2 rows (Indiana delegation only), Indiana 100 or 49–50; heaviest page ≈ 13 KiB of 60; `votePath` into M2-06's `site-routes.ts`; reuses `WEB_PAGE_DATA_INCONSISTENT`; no schema change, no deps. Data findings: Open States attaches Rep. Blake Johnson's id to "Johnson" on all 301 Indiana Senate votes (Sen. Tyler Johnson has none) — page prints the name unlinked; 8 VP tie-breaks live only in `raw`; House motion kind always empty. Five open questions (Q1 grouped-by-position rows, alphabetical within; Q2 keep guard + file an ingest card for chamber-mismatched voter ids and a QA check; Q3 tie-breaks from `raw` behind zod; Q4 hierarchical routes, decide with M2-07 Q1; Q5 Indiana-only federal rows at launch).
- 2026-12-11 moved to design-approval (gate 1); open questions consolidated for Dakota by the orchestrator.
- 2026-12-19 gate 1 approved with all recommendations under Dakota's blanket approval. Designer amending the note for M2-05 §12 before implementation starts.
- 2026-12-19 note amended to v0.2 for M2-05 §12 (`VotePageView`/`VotePositionView` from M2-05, `VotePageModel` here, `routeKey`, ISO `votedAt`, `getSitePages().votes`, routes/errors/date helpers/browser-check picker shared; decisions recorded, no open questions). Implementation waits for M2-05 to merge.
- 2026-12-19 M2-05 merged; worktree `.claude/worktrees/M2-08-vote-page`, branch `card/M2-08-vote-page`, test db `justus_m2_08_test`; moved to implementation.
