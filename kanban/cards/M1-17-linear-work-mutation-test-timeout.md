---
id: M1-17
title: "linear-work mutation test times out under full-suite load"
milestone: M1
status: backlog
depends_on: []
branch: null
approvals:
  design: null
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
