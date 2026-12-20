---
id: M2-15
title: Legislators index page and sitemap
milestone: M2
status: design
depends_on: [M2-06, M2-07, M2-08]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-19
updated: 2026-12-19
---
## Goal
How readers and search engines reach the pages: a plain `/legislators` index grouped by chamber (federal delegation, Indiana Senate, Indiana House) linking every legislator page, and a `sitemap.xml` listing every built page (legislators, bills, votes, lookup) plus `robots.txt`. Static, no JavaScript, within the weight budget.

Process: Page card (lighter process).

## Acceptance criteria
- [ ] `/legislators` lists all 162 legislators grouped by chamber with district and party, built from the M2-05 read.
- [ ] `sitemap.xml` and `robots.txt` are emitted by the build and list every page the build produced; a test counts them against the built output.
- [ ] Complete HTML with no JavaScript; WCAG 2.2 AA via the toolchain; weight under budget.

## Research
M2-06 design note Q5 (2026-12-11).

## Log
- 2026-12-19 filed from M2-06 Q5 under Dakota's blanket approval.
- 2026-12-20 all three page cards merged; moved to design (combined note, designer agent) under the blanket approval: readers and search engines need a way in besides the lookup form before launch.
