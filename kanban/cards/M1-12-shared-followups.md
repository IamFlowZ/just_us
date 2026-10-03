---
id: M1-12
title: Shared HTTP client follow-ups from the M1-03 review
milestone: M1
status: design
depends_on: [M1-03]
branch: null
approvals:
  design: null
  final: null
created: 2026-09-27
updated: 2026-09-27
---
## Goal
Small `packages/shared` refinements the M1-03 reviewer judged out of scope for that card.

## Acceptance criteria
- [ ] A `Retry-After` above the 120 s cap pauses the host until that time (or a configured maximum) instead of giving up silently, so the next request does not burn an attempt and Open States budget.
- [ ] A 429 without `Retry-After` never retries below a configured floor (e.g. 1 s).
- [ ] Budget `consume()` honours the caller's AbortSignal so a hung `onConsumed` cannot outlive an abort; decide and document whether an aborted-while-queued attempt refunds its budget slot (M1-06 relies on the answer).
- [ ] `packages/shared` JSDoc states the budget-before-limiter ordering.
- [ ] Return an aborted waiter's reserved token to the bucket (10 aborted Open States waiters currently add ~60 s for the next caller); decide whether a host pause should empty the bucket or let up to `burst` callers leave together when it ends.
- [ ] Drop `meta.bodySha256` from miss context when the host policy has `captureBodyPreview: false` (a Census redirect/HTML body can contain the address, so the hash is address-derived) — M1-07 review.
- [ ] Daily budget rollover: a run that crosses midnight UTC must reset its consumed count for the new day (M1-06 review).

- [ ] Operational alerting hook for `SourceDataError` invariants (`menu-lost-votes`, `menu-unavailable`) so a refused Senate pass is noticed (M1-05 review round 2).

- [ ] Indiana: a run spanning two UTC midnights undercounts the budget; a bill that keeps failing holds the incremental window open until fixed or `--full` (M1-06 review round 2).
- [ ] Senate: QA should keep a record (or alert) when a watermark hold expires rather than forgetting after one run; expose a Senate `--refresh` on `ingest federal` so a closed session can get a full pass (M1-08 review).

## Research
M1-03 review round 1 findings 4 and 5 (see that card).

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-09-27 created from the M1-03 review.
- 2026-10-03 Dakota: run backlog cards in parallel with M1-14; research done (review findings); moved to design (designer agent).
