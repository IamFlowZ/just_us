---
id: M2-06
title: Legislator page
milestone: M2
status: done
depends_on: [M2-05]
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-19
    note: "'consider everything approved' (2026-12-19), all seven recommendations: Q1 'In this seat since' earliest-record wording; Q2 no photos; Q3 no e-mail; Q4 10 bills per role, 20 roll calls; Q5 `/legislators` index + sitemap → follow-up card M2-15; Q6 methodology copy out of scope; Q7 copy as written. Absorb M2-05 §12."
  final:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer request-changes findings all fixed. VoiceOver pass still owed by Dakota."
created: 2026-11-07
updated: 2026-12-19
---
## Goal
The first slice page: identity, chamber, district, party, term dates, official contact page link, sponsorships grouped by role, recent roll calls with the legislator's position, links to bills and votes.

Process: Page card (lighter process, agreed 2026-11-07): one combined research-and-design note → Dakota approves → implementation → testing → review → Dakota approves.

## Acceptance criteria
- [x] All 162 legislator pages build from the production stand-in.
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
- 2026-12-11 combined note handed back: `docs/design/M2-06-legislator-page.md`. `LegislatorPageView` from a batched `readAllLegislatorPages` (M2-05), route `/legislators/<slug>`, status from terms not `is_active`, 10 bills per role + 20 roll calls, bill/vote links plain text until M2-07/M2-08 register their page types, `legislator` row in `PAGE_TYPES` (60/40 KiB), no schema change, no deps, error `WEB_PAGE_DATA_INCONSISTENT`. Seven open questions (Q1 earliest-known seat date wording; Q2 no photos; Q3 no e-mail; Q4 list lengths; Q5 `/legislators` index + sitemap as a follow-up card; Q6 methodology copy out of scope; Q7 copy as written). Flags research `andy-zay` positions 0 → actually 6. Waiting on the other notes before gate 1.
- 2026-12-11 moved to design-approval (gate 1); open questions consolidated for Dakota by the orchestrator.
- 2026-12-19 gate 1 approved with all recommendations under Dakota's blanket approval. Designer amending the note for M2-05 §12 before implementation starts.
- 2026-12-19 note amended to v0.2 for M2-05 §12 (`getSitePages().legislators`, limits/roles/types from read-models, structured route keys, injectable `LinkTargets`, no own error codes, decisions recorded; D18: Tyler Johnson's 301 Senate positions were marked removed on 2026-12-11 and Blake Johnson holds them live until M2-14). Orchestrator settled the date formatter: `calendar-dates.ts` (`formatCalendarDate`, `formatDisplayTime`) implemented by M2-05; note edited accordingly. Implementation waits for M2-05 to merge.
- 2026-12-19 M2-05 merged; worktree `.claude/worktrees/M2-06-legislator-page`, branch `card/M2-06-legislator-page`, test db `justus_m2_06_test`; moved to implementation.
- 2026-12-20 implementation handed back (6 commits, 02bef86..e1920fc): route `legislators/[slug].astro` with `props: { model }` (design §3.7; stored-data errors stop the build before any page), page model + copy, `legislator` page-type row, templates, `browser-check-pages.ts` first-and-largest picker and `a11y-browser` joins `check`, `document-title.ts` title-fitting (drops the seat phrase, then cuts at a word; max exactly 70), `withErrorCodeInMessage` so Astro's getStaticPaths error output keeps our codes (M2-07/M2-08 need the same wrapper). Timings on dev (198 legislators): `web-build` 11.8 s quiet / 27.7 s loaded (AC met), `web-check` 1:48 incl. build, heaviest page 9.2 of 60 KiB, no heap problems. Fixture substitutions: Tyler Johnson (votes restored by M2-14) → `allissa-impink` (new senator, no votes/bills); `greg-walker` as the real former legislator; incoming case by in-memory mutation. Check: unusable under load twice (Postgres timeouts, load 32); quiet re-runs of the 24 web integration files, unit project, typecheck, lint, web-check, a11y-browser all pass; attack-5 flaked on a role name shared with M2-10's concurrent run. Moved to testing (tester agent).
- 2026-12-20 tester: not yet (111 + 4 + 5 tests, commits 4b6729e, f926f2b). D1 major: `fitsDocumentTitle` counts the decoded title while html-validate `long-title` counts the escaped source (`'` → `&#39;`), so 96 titles with apostrophes/ampersands fail in a real build (M2-08 already counts escaped; M2-06 must too). D2 minor: `truncateAtWord` can split a surrogate pair. Everything else passes: zero scripts, axe clean, `a11y-browser` passes, heaviest page 9.2 of 60 KiB, lists and totals, build errors keep their codes and no HTML is written, Playwright reflow probe at 320/256 px with 400-char strings shows no horizontal scroll. Check: 7,756 passed; only the 3 intended fails + shared timing budgets after re-run. Fix pass sent; then review.
- 2026-12-20 fix pass done (31a46b5 escaped-length titles via Astro's `escapeHTML`, grapheme-boundary truncation; 5bca3f0 merge main with M2-09/M2-16, picker and `countPagesByType` moved onto `listBuiltPagePaths`; ab463e9 lookup-route test seeds a roster now that legislator links are live, weight test adapts to heaviest-per-type). Dev: `web-build` 21.9 s, `web-check` 42.4 s clean on 201 pages, `a11y-browser` passes (home, 404, lookup, first and largest legislator), heaviest 9.4 of 60 KiB. Check unusable under load (lock waits behind a 197 s senate-votes file; shared timing budgets); every web file passes alone. Note: `justus_web_tester_m2_04*` roles are server-global and concurrent attack tests from different worktrees break each other (tracked in M2-18). Moved to review (reviewer agent).
- 2026-12-20 reviewer: request changes. Major: the votes intro names the chamber of the CURRENT seat, so a chamber mover (e.g. michelle-davis, Senate since 2026-11-04, 20 House votes listed) reads as having voted in the Senate before holding the seat; a false statement about a real person → intro built from the distinct chambers of the listed votes, chamber shown per row when it differs from the seat; copy change under the blanket approval. Minor: `document-title.ts` imports Astro's internal `runtime/server/escape.js` → local five-entry escape table + test pinned to Astro's output; converge with M2-08's table. Nits: "yet" for former members; quadratic picker spread. `a11y-browser` passes on five pages light/dark/320 px/reduced motion; VoiceOver pass remains Dakota's. Follow-ups: M2-07 redoes its `a11y-browser` change on the shared picker; consolidate truncation helpers at M2-08 merge; the no-`/bills`/`/votes` assertion flips when those types register; deploys rebuild after roster ingests (M2-10 does). Fix pass sent; then merge.
- 2026-12-20 last fix pass (c5e8ffb `escape-html-text.ts` with a test pinned to Astro's output; 15ab565 votes intro names the chambers the listed votes were cast in, rows cast outside the current seat's chamber say so, `michelle-davis` recorded as a real mover fixture, "yet" dropped for former members; 559ce57 linear picker). Dev: 198 pages, `web-check` 1:21 green, heaviest 9.4 of 60 KiB, `a11y-browser` passes. Check: only shared timing budgets + one lock timeout, all pass alone. Merged to main (--no-ff; the AC's "162" predates the roster growth: the production stand-in builds one page per legislator row). Open: AC5 manual VoiceOver pass (Dakota). M2-07/M2-08 merge main next and converge on `escape-html-text.ts`, `truncate-at-word.ts`, the shared picker.
