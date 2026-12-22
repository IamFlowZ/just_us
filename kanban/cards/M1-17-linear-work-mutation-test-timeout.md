---
id: M1-17
title: "linear-work mutation test times out under full-suite load"
milestone: M1
status: review
depends_on: []
branch: card/M1-17-linear-work-mutation-timeout
approvals:
  design:
    by: Dakota
    date: 2026-12-22
    note: "'consider everything approved' (2026-12-19) blanket approval; inline design in the Goal (operation counting or same-process ratio)."
  final: null
created: 2026-12-22
updated: 2026-12-22
---
## Goal
`packages/shared/src/logging/testing/linear-work.mutation.test.ts` ("fail a log hook that keeps taken keys in an
array") hit its 60 s timeout twice on 2026-12-22 in full `just check` runs while other agents' suites shared the machine
(M1-16 implementer and tester). It passes 3/3 alone. The test proves the redaction hook's work is linear in input size
by timing a quadratic mutant; wall-clock timing under load is the wrong instrument. Make the check load-independent:
count operations (an instrumented counter on the hook's inner loop or on a fake key store) instead of elapsed time, or
compare the mutant's ratio against the real hook in the same process rather than against a fixed budget.

## Acceptance criteria
- [ ] The mutation test fails the quadratic mutant and passes the real hook with no wall-clock budget, or with a ratio
      measured in the same process.
- [ ] Runs under a 6-process CPU load pass 5/5.

## Log
- 2026-12-22 filed from M1-16 testing (seen twice today; not caused by that card).
- 2026-12-22 third occurrence (main check, 73 s while another worktree check ran; 41 s alone). Started: worktree `.claude/worktrees/M1-17-linear-work-mutation-timeout`.
- 2026-12-22 implemented (0e1eaeb, 860b67e): same-process growth-rate check (`timeLinearScaling`, ratio of CPU per code unit at full vs 1/8 size; linear ≈1, quadratic ≈5–6, limit 2; samples repeated until ≥25 ms CPU) replaces the millisecond allowance for line redaction; mutation test 73 s → ~1 s, 5/5 under 6× load; check exit 0 (8,207). Counting was not viable (the mutant's extra work is inside `Array.prototype.includes`). Normalisation/scrub allowances left (≈1.5 s, far from timeout). Straight to review (test-infrastructure card; the reviewer runs the flakiness loop).
- 2026-12-22 review: approve with fixes. Blocker: the new `linear-scaling.test.ts` repetition-cap test is itself flaky (~23%; assumes a no-op costs < 25 µs of CPU) → injectable clock. Minors: warm up both sizes, two rounds above 4 before the early fail, JSDoc noise claim. Mutation/linear-work/create-logger tests 30/30 quiet+load; sensitivity floor ≈ quadratic on 1/4 of keys. Fix pass sent.
