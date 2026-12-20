---
id: M2-13
title: Digest QA reports a deferred bill's digest as not current
milestone: M2
status: done
depends_on: [M2-11]
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19): option (a) QA warns and counts deferred bills; no long-deferral failure for now; deferral window measured by the daily qa warn line."
  final:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer approve."
created: 2026-12-11
updated: 2026-12-11
---
## Goal
A bill whose digest arrived before any live version (`deferred` outcome in `reconcileIndianaDigest`) has a source digest
but no current `summaries` row, so `indiana-digest-coverage` reports it `sourceDigestNotCurrent` and fails QA until the
next run attaches the digest. Decide whether QA should treat deferred bills as a separate, non-failing count or whether the
loader should attach the digest in the same run once versions land; implement one.

Process: Design + implementation (research is in the M2-11 design and review).

## Acceptance criteria
- [x] A bill with a digest and no live version does not fail `indiana-digest-coverage`; it is counted and named separately.
- [x] Coverage percentages are unchanged for bills that do have a live version.
- [x] A unit test and an integration test cover the deferred case.

## Design
`docs/design/M2-13-digest-qa-deferred-bills.md` (2026-12-20): option (a). The loader already attaches a digest in the same transaction once a version exists (`load-bill-bundle.ts:261-276`), so `deferred` only means upstream has not listed a version yet; QA narrows the failing count to bills with a live version, adds `sourceDigestDeferred` (+ up to 25 identifiers) as a warn with a remedy line, text report gains a column; dev today: 0 deferred, coverage unchanged. Tests: unit + `indiana-digest-deferred.integration.test.ts` via the ingest harness (SB 2 without versions, then with).

## Research
M2-11 review finding 2 (2026-12-08): `packages/ingest/src/qa/sections/digests.ts:86`; design `docs/design/M2-11-indiana-digests.md` §outcome table (`deferred`).

## Log
- 2026-12-11 filed at M2-11 merge from the reviewer's finding 2.
- 2026-12-20 moved to design (designer agent, verified facts inline) under the blanket approval: a standing QA fail on deferred bills would make the box's daily `qa` unit report a critical event every day (M2-10 follow-up).
- 2026-12-20 design handed back and approved with recommendations; worktree `.claude/worktrees/M2-13-digest-deferred`, test db `justus_m2_13_test`; moved to implementation.
- 2026-12-20 implementation handed back (2f965bb, e2d0205): `sourceDigestDeferred` + examples, failing count narrowed to bills with a live version, warn remedy, render column; 6 + 1 unit cases, `indiana-digest-deferred.integration.test.ts` (SB 2 three passes), one adversarial coverage case; no new fixtures. Check: ingest green; two unrelated flakes (shared timing; `legislator-build.acceptance` could not connect to its throwaway database once) passed on re-run. Moved to testing (tester agent).
- 2026-12-20 tester: PASS, no defects (17 tests, 048b243 + typing fix): multi-session fail precedence, all-removed versions → deferred then restored, ambiguous digests, cap at 25 sorted numerically, JSON shape, remedy once; dev `just qa` PASS 697/759 with 0 deferred. Check: one unrelated connection timeout under M2-20's load, green on rerun. Moved to review (reviewer agent).
- 2026-12-20 reviewer: APPROVE (264 qa tests pass; SQL no double counting, coverage math byte-identical; `schemaVersion` 1 kept for an additive change). Note for operators: "deferred" also covers a bill whose versions were all removed upstream while its digest is current (was a fail, now a warn, matching the reconciler). Nit comment fixed by the orchestrator; merged to main (--no-ff). Post-merge `just qa` on dev and production expected PASS 697/759, deferred 0.
