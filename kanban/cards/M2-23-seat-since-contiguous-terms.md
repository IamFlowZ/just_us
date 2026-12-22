---
id: M2-23
title: "\"In this seat since\" spans contiguous same-seat terms (federal per-Congress terms, Indiana role splits)"
milestone: M2
status: done
depends_on: [M2-21]
branch: card/M2-23-seat-since-chain
approvals:
  design:
    by: Dakota
    date: 2026-12-22
    note: "'consider everything approved' (2026-12-19) blanket approval; the two public copy strings (SEAT_DATE_NOTE, methodology first sentence) are listed for Dakota's confirmation."
  final:
    by: Dakota
    date: 2026-12-22
    note: "'consider everything approved' (2026-12-19) blanket approval; tester no defects; reviewer approve (two minors applied at merge). Public copy strings listed for Dakota's confirmation."
created: 2026-12-22
updated: 2026-12-22
---
## Goal
The legislator page shows the start of the term in effect today (`legislator-page-model.ts` ~207–210, 327). Federal terms
are stored one per Congress (`member-mapper.ts:126` sets the start, `member-loader.ts:236` closes the previous one), so
once `ingest federal --congress 120` runs on 2027-01-03 every re-elected member's page will read "In this seat since
January 3, 2027" although we hold their 2025 term too. Indiana role splits (Mike Young SD-35, roles split 2022-07-27 if
ever stored) have the same shape. Found in M2-21 review.

Make the read model take the earliest start of the chain of contiguous live terms in the same chamber and district
(end_on + 1 day = next start_on, or an open end followed by the next start), falling back to the current term's start;
revise `SEAT_DATE_NOTE` (M2-06 copy) and the M2-03 methodology item (as reworded by M2-21) so both say what the page shows;
pin with a scenario holding 2025 and 2027 federal terms. **Must ship before 2027-01-03** (the 120th Congress ingest).

## Acceptance criteria
- [x] A member with contiguous 119th and 120th terms shows the 119th start; a member who changed seats shows the new seat's start.
- [x] A gap (lost a term, returned later) is not bridged.
- [x] `SEAT_DATE_NOTE` and the methodology item match the page's rule; parity/plain-language tests pass.
- [x] Build test on the scenario; no change to page weight budgets.

## Log
- 2026-12-22 filed from M2-21 review (major finding on copy accuracy).
- 2026-12-22 M2-21 merged; moved to research.
- 2026-12-22 research done (`docs/research/M2-23-seat-since-contiguous-terms.md`): both loaders close a term at `next start − 1 day` (contiguity = end_on + 1 day = next start_on; the "open end" case never arises); federal close ignores chamber/district; dev has no same-seat pairs (only michelle-davis, a chamber change); copy and tests pinning the note listed. Moved to design.
- 2026-12-22 design approved under the blanket (`docs/design/M2-23-seat-since-contiguous-terms.md`): pure `heldSeatSince` helper keyed on chamber + district code, shared by page and index; copy: note → "This is the earliest date our records show them holding this seat without a break. They may have served longer."; methodology first sentence → "\"In this seat since\" is the earliest date our records show a lawmaker in that seat without a break." Worktree `.claude/worktrees/M2-23-seat-since-chain`, test db `justus_m2_23_test`.
- 2026-12-22 implemented (b9e8f85..e090445): `heldSeatSince` + 19 unit tests, page prints the chain start, copy changed, scenario CD-04 (2019–21, 2023, 2025, 2027) build test shows 2023-01-03; deviation: read-site-pages count now derived from the scenario. check exit 0 (8,310 / 2,649 / 72); +27 bytes per page. Moved to testing.
- 2026-12-22 testing: no defects; 18 adversarial tests (gaps in four input orders, overlaps, open earlier term, duplicates, other chamber, leap/year boundaries, future terms, inverted data, frozen input); faked as-of dates through 2027-06-01 hold 2023-01-03; copy verbatim, old strings gone; check green (8,310 / 2,675 / 72). Moved to review.
- 2026-12-22 review: approve, two minors (comment on date validation; latent redistricting note) applied at merge; M2-06 §3.6/Q1 and M2-03 V17/accuracy item amended; merged --no-ff; worktree/branch/test db removed. Main check to follow. Follow-up noted: QA count of overlapping same-seat live terms (backlog when needed).
