---
id: M2-21
title: Use published term starts in vote resolution, QA and the legislator page
milestone: M2
status: done
depends_on: [M2-17]
branch: card/M2-21-published-term-starts
approvals:
  design:
    by: Dakota
    date: 2026-12-22
    note: "'consider everything approved' (2026-12-19) blanket approval; option (i) chosen by the orchestrator; the §3.5 methodology wording is public copy and is listed for Dakota's confirmation."
  final:
    by: Dakota
    date: 2026-12-22
    note: "'consider everything approved' (2026-12-19) blanket approval; tester no defects; reviewer approve with fixes, fixes applied (5b5896c, 7932fd2)."
created: 2026-12-21
updated: 2026-12-22
---
## Goal
Once M2-17 records `terms.start_source`, an earliest term whose start is `published` is a real seating date, not a
sync lower bound. (a) The resolver's open-first-term allowance (M2-14 §3.2a) and the voter-chamber-mismatch QA SQL
should stop applying to such terms, closing M2-14 review finding 1 fully. (b) The legislator page's "In this seat
since … may have served longer" note should be dropped when the start is published.

Process: Full pipeline (small).

## Acceptance criteria
- [ ] `heldSeatOnWithOpenFirstTerm` and the mismatch QA SQL apply the allowance only when the earliest term's `start_source` is `derived`.
- [ ] The legislator page keeps the "may have served longer" note for every serving member (a published start is the start of Open States' current role record, not proven first seating); the methodology item says where the date comes from (design §3.5). Amended 2026-12-22 from "omit the note when published" (option (i); storing historical roles is a post-launch card).
- [ ] Tests cover both a published and a derived earliest term.

## Research
M2-17 design open question 3 (2026-12-21).

## Log
- 2026-12-21 filed from the M2-17 design.
- 2026-12-21 from the M2-17 review: the backfill matches only the open role, so back-to-back roles in the same seat (Mike Young, SD-35, split 2022-07-27, recorded since 1986) make "In this seat since" read the latest start; consider merging contiguous same-seat roles on display under (b).
- 2026-12-22 Dakota (2026-12-22): start after the name is settled (just-us.fyi registered). Moved to research (researcher agent).
- 2026-12-22 research done (`docs/research/M2-21-published-term-starts.md`): allowance hand-mirrored in 3 places, none reads start_source; 149/150 active legislators have a published open earliest term; 0 of 53,732 positions change under any variant; dev has no contiguous same-seat pairs (Mike Young's earlier SD-35 roles were never stored, page says since 2022-07-28). Moved to design.
- 2026-12-22 design (`docs/design/M2-21-published-term-starts.md`) approved under the blanket; criterion (b) amended to option (i); worktree `.claude/worktrees/M2-21-published-term-starts`, test db `justus_m2_21_test`. At merge: amend M2-14 §3.2a, M2-03 V17 and the accuracy-list line.
- 2026-12-22 implementation done (517f8ce..eaa3449); check green except the pre-existing board test (empty backlog), fixed on main. Deviations: bills-step dry-run literal, insertTestTerm startSource option, twin-terms acceptance expects the derived twin. Moved to testing.
- 2026-12-22 testing done (bacee24): no defects; model-vs-Postgres check over 130 adversarial positions, truth table rows 10–16, end-to-end published-start-before-vote fixture run (position kept via name agreement, flagged not-seated in QA, idempotent), seat-date note pinned on derived/federal pages, §3.5 copy pinned verbatim. check exit 0 (8,202 / 2,631 / 72). Moved to review.
- 2026-12-22 review: approve with fixes. Major: the page shows the current term's start, not the earliest we hold (federal per-Congress terms will show 2027-01-03 after the 120th ingest) → first methodology sentence reworded to "the start of the current term we hold for that seat"; the structural fix (chain contiguous same-seat terms, revise SEAT_DATE_NOTE) is card M2-23, due before 2027-01-03. Two nits. Fix pass sent.
- 2026-12-22 fix pass done; design docs amended (M2-21 §3.5, M2-14 §3.2a, M2-03 V17/accuracy list); merged --no-ff as 90c4567; worktree and branch removed (test db drop pending: the tester's trailing check still holds it). Main check to follow when the machine is idle.
- 2026-12-22 main check after merge: lint/typecheck/migrations pass; node 8,196 pass + 1 fail (`linear-work.mutation` 73 s timeout, overlapped with the M1-16 worktree check; 41 s alone → M1-17), web 2,633, web-build 72.
