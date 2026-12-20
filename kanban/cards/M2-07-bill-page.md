---
id: M2-07
title: Bill page
milestone: M2
status: done
depends_on: [M2-05]
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-19
    note: "'consider everything approved' (2026-12-19), all nine recommendations: hierarchical route; bill budget 60→80 KiB; latest of several current CRS rows + count; collapse duplicate federal actions on the page; newest first; latest action as status; shared `site-routes.ts`; federal sponsor from `bills.raw`; no federal short titles (follow-up noted on card). Absorb M2-05 §12."
  final:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer request-changes findings all fixed. VoiceOver pass still owed by Dakota."
created: 2026-11-07
updated: 2026-12-19
---
## Goal
Identifier, titles, status and latest action, sponsors, action history, versions with links to the official text, roll calls, and the official summary block: CRS summary for federal bills, LSA digest for Indiana once M2-11 lands, otherwise an honest 'no official summary yet'.

Process: Page card (lighter process, agreed 2026-11-07): one combined research-and-design note → Dakota approves → implementation → testing → review → Dakota approves.

## Acceptance criteria
- [x] The summary block renders its three states correctly and never shows generated text.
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
- 2026-12-11 combined note handed back: `docs/design/M2-07-bill-page.md`. `BillPageView` via `listBillRouteKeys()` + `readBillPage(db, key)` (M2-05); route `/bills/us/119/hr/1`, `/bills/in/2026/hb/1001` (3,928 pages: 2,993 federal, 935 Indiana); two-layer summary guard (query filter + per-level re-check that fails the build; sentinel test that `llm`/`human` text never reaches HTML); tiny parser for the exact CRS/LSA markdown, escaped text only, no `set:html` (test-enforced), no deps; text links from `bill_versions.links` (federal `text_url` is the GovInfo API, 401 without a key); federal/Indiana ordering differences documented; federal primary sponsor + cosponsor count read from `bills.raw` (only Indiana members are stored as sponsorships). Adopts M2-06's `site-routes.ts`/`isPageTypeBuilt`. Nine open questions (Q1 route shape; Q2 raise bill budget 60→80 KiB, H.R. 1 ≈ 58–62 KiB; Q3 latest of several current CRS rows + count; Q4 collapse 3,483 duplicate federal actions on the page only; Q5 newest first; Q6 latest action as status, derived status later; Q7 one shared link mechanism; Q8 sponsor from raw; Q9 no federal short titles at launch, follow-up card). Conflict to settle: M2-06 assumed `/bills/<slug>`.
- 2026-12-11 moved to design-approval (gate 1); open questions consolidated for Dakota by the orchestrator.
- 2026-12-19 gate 1 approved with all recommendations under Dakota's blanket approval. Designer amending the note for M2-05 §12 before implementation starts.
- 2026-12-19 note amended to v0.2 for M2-05 §12 (batched `getSitePages().bills`, `BillSponsorshipView`, shared routes/patterns, 80 KiB budget, errors `WEB_UNOFFICIAL_SUMMARY`/`WEB_SUMMARY_INVARIANT`/`WEB_UNKNOWN_BILL_TYPE`, decisions table, no open questions). Orchestrator to-do at merge: schema.md rule 1 gains "bill pages use the natural key path (level, session, type, number)". Shared date module `calendar-dates.ts` assigned to M2-05. Implementation waits for M2-05 to merge.
- 2026-12-19 M2-05 merged; worktree `.claude/worktrees/M2-07-bill-page`, branch `card/M2-07-bill-page`, test db `justus_m2_07_test`; moved to implementation.
- 2026-12-20 implementation handed back (6 commits, 1665110..b18b3b8; main with M2-16 merged cleanly): `bill-page/` (summary markdown parser, official-summary guard, model, vocabulary, copy, link builders, 11 fixtures), route `bills/[jurisdiction]/[session]/[type]/[number].astro` (M2-05 names the param `jurisdiction`), 9 components + shared `scrollable-table.astro`, `bill` page type at 80 KiB, three error codes, `withErrorCodeInMessage` byte-identical to M2-06, `DisplayDate` wrapper in calendar-dates, `a11y-browser` visits H.R. 1 and HB 1001, `just web-record-bill-fixtures`. Dev: 3,928 bill pages; `web-check` 121 s passing (build ≈ 38 s); H.R. 1 heaviest at 55.8 of 80 KiB. Pre-M2-16 scripts OOMed at 2 GB. Deviations: `selectOfficialSummary(level, candidates, billPath)`; `SponsorsModel` gains `federalPending`; digest caption names the version; scroll region is a labelled `<section tabindex=0>`; delegate titles; H.R. 1 now has 59 live actions (design measured 114). Check: no assertion failures in M2-07 tests; lock timeouts and shared timing budgets only; `build.integration.test.ts` now runs three builds (holds the lock longer). Moved to testing (tester agent).
- 2026-12-20 tester: pass with defects (195 tests, commit 27bc90e). Neutrality guard held under the whole attack matrix (`llm`/`human` rows any position, wrong-level official rows, `prompt_version` set, non-current, out-of-enum → `WEB_UNOFFICIAL_SUMMARY`; two current `lsa` → `WEB_SUMMARY_INVARIANT`; sentinel text never in built HTML; `no-raw-html` catches a planted `set:html`). Defects: summary-guard errors thrown in frontmatter are not wrapped by `withErrorCodeInMessage`, so the build log lacks the stable code; markdown parser superlinear on 40k stray markers (7–8 s); `javascript:` scheme in a stored version link would render; unknown sponsorship role silently dropped in the page model (M2-05 throws upstream). Fix pass sent; then review.
- 2026-12-20 fix pass done (e2fe8f3 linear markdown parser; 945ede1 non-http links refused at the M2-05 read boundary and never rendered as href, unknown roles throw; 2379c96 `withErrorCodeInRenderError` keeps class + code in frontmatter failures; 2f3fb5f tests; b67a2fe merge main (page-types order home, notFound, lookup, bill); 3c313ec `a11y-browser` on `listBuiltPagePaths`). Dev `web-check` 169 s green on 3,931 pages; H.R. 1 55.9 of 80 KiB. Check: 8,580 passed; only shared timing budgets and lock timeouts (web build suites now hold the test-db lock long: note for M2-18). Moved to review (reviewer agent).
- 2026-12-20 reviewer: request changes. Major: "Where it stands" reads `bills.latest_action_*`, which disagrees with the actions table on 62 Indiana bills (HB 1001 shows "Signed by the President Pro Tempore" while history's top row is "Signed by the Governor / Public Law 73") → status from the first ordered, collapsed action, fallback to the column only with no actions; tests on HB 1001 and SB 179. Major: the timing-ratio test is flaky in parallel runs → absolute bound/median. Minor: `source_url` dropped silently while version links throw → check at the read boundary too (keep the throw; URL-scheme validation at ingest → M2-18); ordered lists restart at 1 → carry `<li value>`. Clean: guard fails closed, sentinel meaningful, `no-raw-html` covers Fragment/innerHTML/v-html, parser linear and escaped, `a11y-browser` passes on five pages, H.R. 1 56.0 of 80 KiB (only a ≈ 250k-char CRS body would break it). Merge notes: use M2-06's `selectBrowserCheckPages`, M2-08's `published-link-builders.ts` (delete the `bill-page/` copy), keep both print rules; combine `withErrorCodeInMessage`/`withErrorCodeInRenderError` later. Fix pass sent; then merge. Follow-ups → M2-18: `latest_action_*` drift QA check; title truncator consolidation; over-budget CRS body policy.
- 2026-12-20 last fix pass (cafc016 status from the first ordered action with tests on HB 1001/SB 179/H.R. 1/S. 2398, absolute-bound parser timing; d150a0c merge main w/ M2-06, shared picker, `truncateAtWord`/`escapedLength`; ad3eb34 `reader-url.ts` validates `source_url` at the read boundary, `<li value>` for ordered lists; acd4c02 sibling suites updated for built bill pages, per-process login role). Dev `web-check` 103 s on 4,129 pages; H.R. 1 56.5 of 80 KiB; `a11y-browser` passes incl. HB 1001 and H.R. 1. Check: 9,223 passed, 1 shared timing; 3 lock timeouts pass in sequence. Merged to main (--no-ff). Open: AC5 VoiceOver (Dakota). Orchestrator: schema.md rule 1 natural-key-path sentence applied.
