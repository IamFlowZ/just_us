---
id: M2-05
title: Read models for pages
milestone: M2
status: done
depends_on: [M2-04]
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-19
    note: "'consider everything approved' (2026-12-19). Q1 hierarchical routes; Q2 five-minute AC = `just web-build` wall time on the production stand-in, `web-check` recorded not budgeted. Page notes absorb design §12."
  final:
    by: Dakota
    date: 2026-12-19
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer request-changes findings all fixed."
created: 2026-11-07
updated: 2026-12-19
---
## Goal
Pure query functions for the legislator, bill and vote pages and for the lists the static build enumerates, all filtering with `notRemoved`.

Process: Full pipeline.

## Acceptance criteria
- [x] Legislator: identity, current term and district, sponsorships by role, recent votes with position. Bill: identity, sponsors, actions, versions with official links, roll calls, the current official summary when one exists. Vote: question, result, totals, positions by legislator with party and district.
- [x] Integration tests against the seeded test database; every query has an index to use.
- [x] The static build enumerates all 162 legislators, every tracked bill and every roll call from the production stand-in in under five minutes.

## Research
`docs/research/read-models-for-pages.md` (2026-12-11): dev-db evidence, EXPLAIN as `justus_web`, Astro 7.4.14 build facts.


## Design
`docs/design/M2-05-read-models-for-pages.md` (2026-12-11).


## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-12-11 moved to research (researcher agent); design follows once the three page notes name their view models.
- 2026-12-11 research handed back: `docs/research/read-models-for-pages.md`. Key facts: federal vote positions cover only Indiana's delegation (9 House / 2 Senate rows vs chamber-wide totals) and Indiana `vote_positions.party` is null everywhere (party from terms); `votes` has no slug (`source_id` like `119-2-312`, `in:2026:house:rc:323`); `bills`/`legislators`/`summaries` have no `removed_at` (summaries hidden through versions); 74 federal bills have 2–4 current CRS rows (per version), one body 168 KB vs the 60 KiB gzip budget; every query has an index (0.04–12 ms), `votes.session_id` unindexed; page set 6,370 (162 + 3,928 + 2,280), build concurrency 1, ≈12 s query time but render/check time unmeasured. Design waits for the M2-06/07/08 notes' view models.
- 2026-12-11 all three page notes in; moved to design (designer agent) with the research and the M2-06/M2-07/M2-08 view-model sections as input.
- 2026-12-11 design handed back: `docs/design/M2-05-read-models-for-pages.md`. `packages/web/src/server/read-models/` (no new package); one read per page type (`readLegislatorPages`, `readBillPages`, `readVotePages`) in a single read-only snapshot via `readSitePages`/`getSitePages()` (12 queries per build, batch ≈ 2.5 s on dev); M2-05 owns `site-routes.ts` + `route-patterns.ts`; errors `WEB_ROUTE_KEY_INVALID`, `WEB_STORED_DATA_INVALID`; index test with `enable_seqscan = off`; test builders move to `@just-us/db/testing`; no schema change (`votes.session_id` needs no index), no deps. Build estimate 45 s–2.5 min; implementer's first task is a throwaway full build timing. §12 lists the changes M2-06/07/08/09 must absorb (applied after gate 1). Two open questions (Q1 hierarchical routes; Q2 the five-minute AC is `just web-build` wall time on the production stand-in).
- 2026-12-11 moved to design-approval (gate 1); open questions consolidated for Dakota by the orchestrator.
- 2026-12-19 gate 1 approved with all recommendations under Dakota's blanket approval. Worktree `.claude/worktrees/M2-05-read-models`, branch `card/M2-05-read-models`, test db `justus_m2_05_test`; moved to implementation (implementer agent).
- 2026-12-19 implementation handed back (12 commits, 3246f05..784a9c5). Spike timings on dev: `web-build` for all 6,370 pages 16.0 s wall (getSitePages 3.05 s), so `build.concurrency` stays 1; `web-enumeration` 162/3,928/2,280 matching the tables. But `web-check` at that page count: astro check 9 s, html-validate 82 s, and `audit-dist` + `check-page-weight` run OUT OF HEAP at the default size (with 12 GiB heap: 531 s and 237 s; machine under heavy load) → follow-up card M2-16 filed and started before any page card can merge. html-validate `long-title` (>70 chars) will fail long vote questions (M2-08 must shorten). H.R. 1 at 52.8 of 60 KiB with one summary. Shared `calendar-dates.ts` added (`formatCalendarDate`, `formatDisplayTime`; `formatDisplayDate` delegates). Deviations: `seat_found` flag on positions; stricter `votePath`; tie-break with empty by_whom throws; bare `is_current` for the partial index; recorded-statement snapshot check. Check: 7,378 passed, 5 M1-11 timing fails at load ≈ 30, green on re-run. Moved to testing (tester agent).
- 2026-12-19 tester: PASS, no blocker/major (interrupted by the network outage, resumed). Contract type-identical to M2-06 §4.2 / M2-07 §3.1 / M2-08 §4.1; soft deletes/restores, summary filter matrix, seats, nine bad-data cases, snapshot isolation all pass; planted-query test proves the plan walker can fail; dev enumeration 162/3,928/2,280 with 0 dangling links. Minor: a federal bill with null `raw.sponsors[0]` throws `WEB_STORED_DATA_INVALID` and stops the build (design silent; dev unaffected) → reviewer to judge; `lsa` on a federal bill / `crs` on Indiana pass the read model and rely on M2-07's guard (by design). Check: 7,455 passed, 2 shared timing fails, 5 web files lock-timed-out in parallel and passed on re-run. Gap: the five-minute `web-build` timing needs the page cards. Moved to review (reviewer agent).
- 2026-12-19 reviewer: request changes. Major (1): a federal bill discovered but not yet detail-fetched (`raw` = listing, `detail_fetched_at` null; normal between budgeted runs) throws `WEB_STORED_DATA_INVALID` and aborts the whole build, and reads a missing `cosponsors` as 0 → fix: select `detail_fetched_at`, return `federalSponsor: null`, `federalCosponsorCount: null` and a `detailPending` flag; keep fail-fast for fetched bills with broken raw; add the case to the scenario; M2-07 note gains the null-sponsor state. Minor (2) plan test accepts an Index Cond on a non-leading column → pin expected index names; (3) drizzle `transaction` masks the original error on a broken connection → wrap in `readSitePages`; (4) failed read cached for the process under web-dev → note. Nits: `EnumerationMismatchError` code, test-file export, outer-transaction detection. Follow-ups filed: M2-18 (QA check for federal bills unfetched for N runs; `latest_action_text` denormalisation vs removed actions). Fix pass sent to the implementer; then final check, merge.
- 2026-12-19 fix pass (4279aed detailPending typed state + listing-raw fixture from ingest's recorded /bill/119; d56263a plan walk pins leading columns and design §5 index names, B4 accepts any of the three summaries indexes; 83b10f9 `WEB_SITE_READ_FAILED` with cause/rollbackError; 71a2c16 cache comment, `WEB_ENUMERATION_MISMATCH`). Check: 7,440 passed; db/web files lock-timed-out in parallel and passed on re-run; 2 shared timing budgets at load 25. web-check green. Merged to main (--no-ff). AC3 (five-minute web-build) is measured when the page cards land; dev enumeration now 198 legislators (Open States published the post-election roster: 37 inactive with closed terms).
- 2026-12-19 main check after merge: 9 files failed on database timeouts under load (Colima starved by seven agents); re-run cleared 7, the two query-plan tests failed for real (planner chose the partial `summaries_current_bv_idx` without an Index Cond). Fix merged (81ca684 on `card/M2-05-plan-test-fix`): planning filler ≈ 3,700 rows + ANALYZE before EXPLAIN, implied-partial-index rule (fails closed on unknown predicate shapes), 5 consecutive passes. Lesson for the board: ≥ 5 concurrent database suites starve the 2-CPU Colima VM; cap at 3.
- 2026-12-20 AC3 measured with all page types on the dev build (same row counts as the production stand-in): 6,409 pages, `just web-build` 20 s wall on an idle machine, `web-check` 85 s. Met.
