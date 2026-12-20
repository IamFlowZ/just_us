---
id: M2-15
title: Legislators index page and sitemap
milestone: M2
status: done
depends_on: [M2-06, M2-07, M2-08]
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19), all six recommendations: every row listed with a final Former members group; no changefreq/priority; lastmod = data-freshness time for launch (per-page lastmod as a follow-up if crawl budget suffers); /bills and /votes indexes deferred; 'All legislators' in the primary nav; last-name order in every group."
  final:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer approve, minors fixed. Screen-reader pass on the index still owed by Dakota."
created: 2026-12-19
updated: 2026-12-19
---
## Goal
How readers and search engines reach the pages: a plain `/legislators` index grouped by chamber (federal delegation, Indiana Senate, Indiana House) linking every legislator page, and a `sitemap.xml` listing every built page (legislators, bills, votes, lookup) plus `robots.txt`. Static, no JavaScript, within the weight budget.

Process: Page card (lighter process).

## Acceptance criteria
- [x] `/legislators` lists every legislator (198 today) grouped by chamber with district and party, built from the M2-05 read.
- [x] `sitemap.xml` and `robots.txt` are emitted by the build and list every page the build produced; a test counts them against the built output.
- [x] Complete HTML with no JavaScript; WCAG 2.2 AA via the toolchain; weight under budget.

## Research
M2-06 design note Q5 (2026-12-11).

## Log
- 2026-12-19 filed from M2-06 Q5 under Dakota's blanket approval.
- 2026-12-20 all three page cards merged; moved to design (combined note, designer agent) under the blanket approval: readers and search engines need a way in besides the lookup form before launch.
- 2026-12-20 combined note handed back: `docs/design/M2-15-legislators-index-and-sitemap.md`. `legislatorIndex` page type (≈ 8 KiB), groups U.S. Senate/House, Indiana Senate/House, Former members; `Intl.Collator` family-name order (`LegislatorPageView` gains `familyName`, fixtures re-recorded); prerendered endpoints `sitemap.xml.ts` (index) + `sitemap-[group].xml.ts` + `robots.txt.ts` from the same `getSitePages()` snapshot and path functions; `check-sitemap.ts` web-check step (both-direction match with built pages, page-type → group table enforced by the compiler); "All legislators" nav link. Gate 1 approved with all recommendations; worktree `.claude/worktrees/M2-15-index-sitemap`, test db `justus_m2_15_test`; moved to implementation.
- 2026-12-20 implementation handed back (5 commits, 258aef6..e1e7d39): `familyName` on the view (column added to the query), `legislator-index/` model/copy/name order, `sitemap/` groups/paths/xml/robots/endpoints, `check-sitemap.ts` in web-check, "All legislators" in the header and home. Dev: 6,410 HTML pages, sitemap 6,409 URLs (3/198/3,928/2,280), index groups 2/9/50/100 + 37 former, index 10.9 of 60 KiB; web-check and a11y-browser pass. Fixture drift: tyler-johnson has votes again (M2-14), so the read-model no-votes case is allissa-impink. Check: only lock timeouts (M2-19 fixes) and shared timing. Moved to testing (tester agent).
- 2026-12-20 tester: PASS, no defects (31 tests, commit e41bcd1): groups 2/9/50/100 + 37 former with end dates, ordering (Deery < DeLaney < DeVon, compound surnames, suffixes, accents stable), incoming/former date boundaries, 6,409 sitemap URLs = built pages minus 404, robots exact, check-sitemap rejects 20 planted faults, zero scripts, html-validate and audit pass on 6,410 pages, "All legislators" on every page type, neutral copy. Check: only shared timing budgets failed. Moved to review (reviewer agent).
- 2026-12-20 reviewer: APPROVE (web-check + a11y-browser exit 0 incl. the index; check-sitemap 3.8 s / 214 MB; ICU 78.3 order total). Minors taken as a last fix pass: assembler test lost its "sponsorships but no votes" case; cap check-sitemap's failure output; comment on the robots Disallow choice; doc note on ICU-version determinism; and the follow-up the reviewer flagged, pulled in now because the sitemap raises the stakes: `release-site` refuses an unset `SITE_ORIGIN` for a real release (local stack may keep the fallback). Then merge.
- 2026-12-20 last fix pass (c670b76 output cap, notes, sponsorships-without-votes case; c62a87b `release-site` refuses the fallback `SITE_ORIGIN` without `--allow-fallback-origin`, local stack passes it). Merged to main (--no-ff). Open: manual screen-reader pass on the index (Dakota); M2-15 also added `familyName` to `LegislatorPageView`. Follow-ups → M2-18: per-page `lastmod`; `/bills` and `/votes` indexes.
