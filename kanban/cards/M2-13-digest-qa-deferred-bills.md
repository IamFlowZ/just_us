---
id: M2-13
title: Digest QA reports a deferred bill's digest as not current
milestone: M2
status: design
depends_on: [M2-11]
branch: null
approvals:
  design: null
  final: null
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
- [ ] A bill with a digest and no live version does not fail `indiana-digest-coverage`; it is counted and named separately.
- [ ] Coverage percentages are unchanged for bills that do have a live version.
- [ ] A unit test and an integration test cover the deferred case.

## Research
M2-11 review finding 2 (2026-12-08): `packages/ingest/src/qa/sections/digests.ts:86`; design `docs/design/M2-11-indiana-digests.md` §outcome table (`deferred`).

## Log
- 2026-12-11 filed at M2-11 merge from the reviewer's finding 2.
- 2026-12-20 moved to design (designer agent, verified facts inline) under the blanket approval: a standing QA fail on deferred bills would make the box's daily `qa` unit report a critical event every day (M2-10 follow-up).
