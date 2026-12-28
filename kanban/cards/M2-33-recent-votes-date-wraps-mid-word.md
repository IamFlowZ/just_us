---
id: M2-33
title: "Legislator page, Recent votes: the date column breaks mid-word on phones"
milestone: M2
status: done
depends_on: [M2-06]
branch: card/M2-33-recent-votes-date-wrap
approvals:
  design:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; defect reported by Dakota, inline design by the orchestrator, reproduced on staging."
  final:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer's major (open-ended 'Other: …' position label widening the page) fixed and re-verified over all 198 pages at 320/390/481 px."

created: 2026-12-28
updated: 2026-12-28
---
## Goal
Dakota (2026-12-28): "on mobile in the recent votes section, the contents of the date column are effectively
illegible". Reproduced on staging at 320 px and 390 px: the Date cell renders "Februa / ry 27, / 2026" because
`recent-votes-table.astro:41` puts `wrap-anywhere` on the date cell and the auto table layout gives the long roll-call
column most of the width. Same precedent as M2-18 on the positions table ("a name wraps between words, never inside
one").

Design (inline): the date and position cells wrap between words only (`overflow-wrap: normal`, no `wrap-anywhere`);
the date cell gets a floor so "September" never splits (`min-width` ≈ the widest month word at the table's font), and
the roll-call row header keeps `wrap-anywhere` only as a last resort via `overflow-wrap: break-word` (words split only
when a single word alone could not fit). Expected at 320 px: "February" / "27, 2026" on two lines, "Their vote" header
may wrap, no horizontal scroll, table ≤ viewport. Keep the full month name (site-wide convention, `formatCalendarDate`);
do not switch to a numeric date. Add the recent-votes table to the 320 px browser reflow test
(`packages/web/src/testing/table-reflow-*.browser.test.ts`) with the longest month and a long roll-call label, asserting
no `<time>` text run is split inside a word (compare each rendered line's text against the label's words) and the table
is no wider than the viewport. Check the Details `<dd>` dates and sponsorship `<li>` dates for the same utility and
apply the same rule where a `<time>` sits inside `wrap-anywhere`.

## Acceptance criteria
- [ ] At 320 px and 390 px, every date in the Recent votes table wraps only between words; no horizontal scroll.
- [ ] Browser reflow test covers the recent-votes table with the longest month and a long label.
- [ ] Positions/other tables unchanged; `just web-check` and the a11y suites green.

## Log
- 2026-12-28 reported by Dakota; reproduced with Playwright on staging (screenshots in the session scratchpad). Implementation started.
- 2026-12-28 implemented (1236c92, 3169760): `.recent-votes-table` class, dates wrap between words only, 14 px table text under 30rem, roll-call header anywhere-wrap with 10.5em floor; browser test over all 198 pages at 320/390/481: no split words, none wider than viewport (before: "February" split 3,000 times). just check green. To review.
- 2026-12-28 review: REQUEST CHANGES (position cell regression: `Other: <name>` labels widened the page; floor comment overstated). Fix pass (128afde vite devDependency, 05efec7): position cell `overflow-wrap: anywhere; min-width: 3.75em`, floors 10.6em/5.75em, browser cases for long/unbroken labels, acceptance td assertion restored. Sweep: no widening, no split dates. Known limit: a surname longer than the ~53 px vote column still splits inside the vote column at 320 px. Merged; main check then staging deploy.
- 2026-12-28 deployed to staging (release 20261228T202534Z-54066b3, 38 smoke PASS). Verified live at 320 and 390 px: dates render on two lines ("February" / "27, 2026"), page width equals the viewport.
