---
id: M1-10
title: Soft deletes for set-replaced rows
milestone: M1
status: design
depends_on: [M1-02]
branch: null
approvals:
  design: null
  final: null
created: 2026-09-27
updated: 2026-09-27
---
## Goal
Apply Dakota's convention: never hard-delete ingested or user data where keeping it is an option.
`replaceChildSet` currently deletes children missing from the incoming set. Replace that with a
`removed_at` mark that readers filter on and that ingest clears when a row reappears. Must land
before M1-04, M1-05, M1-06, M1-07 are implemented, since they build on the loader contract.

## Acceptance criteria
- [ ] Migration `0001` adds `removed_at timestamptz` (nullable, indexed where read paths need it) to every set-replaced or vanish-prone table: `bill_actions`, `bill_versions`, `sponsorships`, `vote_positions`, `votes`, `legislator_identifiers`, `subscriber_districts`. The design states, per table, why it is or is not included.
- [ ] `replaceChildSet` marks stale rows `removed_at = now()` (only when null), restores reappearing rows (`removed_at = null`, outcome `restored`), and reports `removedCount`/`restoredCount` instead of `deletedCount`. No `DELETE` statement remains in the loaders.
- [ ] A shared read helper (e.g. `notRemoved(table)`) exists and the design lists which future queries must use it; the `lookup` and `qa` designs are cross-referenced.
- [ ] The convention is documented in CLAUDE.md and docs/design/schema.md, including the short list of permitted hard deletes (expired magic-link tokens, account-deletion requests, test databases).
- [ ] Idempotency tests updated: replace twice = no-op; remove then reappear = same row id restored; removed rows excluded by the helper; `just check` green; drizzle-kit zero-diff.
- [ ] M1-04/05/06/07 design addenda updated to the new outcomes (orchestrator).

## Research
Dakota, 2026-09-27: "personally i prefer soft deletes where possible, and only removing data from the
database where it is not an option to keep it." Current loader contract: docs/design/schema.md
("Loader contract"); implementation: packages/db/src/loaders/replace-child-set.ts.

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-09-27 created from Dakota's soft-delete preference (M1-06 Q4).
