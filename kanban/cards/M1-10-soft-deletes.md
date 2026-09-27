---
id: M1-10
title: Soft deletes for set-replaced rows
milestone: M1
status: done
depends_on: [M1-02]
branch: card/M1-10-soft-deletes
approvals:
  design:
    by: Dakota
    date: 2026-09-27
    note: "'10 lgtm' — table list amendment (terms in, legislator_identifiers out) accepted."
  final:
    by: Dakota
    date: 2026-09-27
    note: "'3 and 10 look good. merge them in and proceed with 4-7' Squash-merged to main by the orchestrator."
created: 2026-09-27
updated: 2026-09-27
---
## Goal
Apply Dakota's convention: never hard-delete ingested or user data where keeping it is an option.
`replaceChildSet` currently deletes children missing from the incoming set. Replace that with a
`removed_at` mark that readers filter on and that ingest clears when a row reappears. Must land
before M1-04, M1-05, M1-06, M1-07 are implemented, since they build on the loader contract.

## Acceptance criteria
- [ ] Migration `0001` adds `removed_at timestamptz` (nullable) to every set-replaced or vanish-prone table: `bill_actions`, `bill_versions`, `sponsorships`, `vote_positions`, `votes`, `terms`, `subscriber_districts`. The design states, per table, why it is or is not included. (Amended 2026-09-27 on the designer's recommendation: `terms` added because M1-04 deletes corrected terms; `legislator_identifiers` dropped because no writer removes identifiers and its global `unique (scheme, value)` would block reassignment if removed rows lingered. No new indexes: read paths use existing ones.)
- [ ] `replaceChildSet` marks stale rows `removed_at = now()` (only when null), restores reappearing rows (`removed_at = null`, outcome `restored`), and reports `removedCount`/`restoredCount` instead of `deletedCount`. No `DELETE` statement remains in the loaders.
- [ ] A shared read helper (e.g. `notRemoved(table)`) exists and the design lists which future queries must use it; the `lookup` and `qa` designs are cross-referenced.
- [x] The convention is documented in CLAUDE.md and docs/design/schema.md, including the short list of permitted hard deletes (expired magic-link tokens, account-deletion requests, test databases).
- [ ] Idempotency tests updated: replace twice = no-op; remove then reappear = same row id restored; removed rows excluded by the helper; `just check` green; drizzle-kit zero-diff.
- [x] M1-04/05/06/07 design addenda updated to the new outcomes (orchestrator, 2026-09-27).

## Research
Dakota, 2026-09-27: "personally i prefer soft deletes where possible, and only removing data from the
database where it is not an option to keep it." Current loader contract: docs/design/schema.md
("Loader contract"); implementation: packages/db/src/loaders/replace-child-set.ts.

## Design
`docs/design/M1-10-soft-deletes.md` (designer hand-back, 2026-09-27):
- Migration `0001_soft_deletes`: seven additive `ADD COLUMN "removed_at" timestamptz`; unique constraints unchanged so restore-in-place works.
- `replaceChildSet` returns `{ rows, removedCount, restoredCount }`; new `markRowsRemoved(executor, { table, scope, keyColumn, keepKeys })` sets `now()` only while null. Restore happens inside the sorted ON CONFLICT (`removed_at = null`, insert-only mode too); a pre-read under the existing advisory lock labels rows `restored`. `upsertBySourceKey` (votes) and `upsertByNaturalKey` (terms, subscriber_districts) restore too. `removedAt` is loader-owned; callers never list it. No DELETE remains in the loaders.
- Outcomes `inserted | updated | unchanged | restored`; `LOAD_OUTCOMES` adds `removed`.
- `notRemoved(table)` applies to the table and every removable ancestor; readers in M1-07/M1-08/ingest listed in §4.7 with addenda text in §4.9; `withDeletesForbidden` test helper. About 40 existing tests change contract.
- No new dependencies.

**Open question for Dakota** (orchestrator's position in brackets):
1. Table list: add `terms`, drop `legislator_identifiers` (see the amended AC above). [Accept; AC already amended. Say no to revert.]

## Implementation log
Implementer (opus, 2026-09-27), 6 commits on `card/M1-10-soft-deletes`: `removedAtColumn()` on the seven
tables; migration `0001_soft_deletes.sql` (seven additive ADD COLUMNs; 0000 untouched; zero-diff confirmed);
`removable-table.ts` (`notRemoved`, `isRemovableTable`, `listRemovableTables`); `mark-rows-removed.ts`;
`replaceChildSet` → `{ rows, removedCount, restoredCount }`; `upsertByNaturalKey` → `{ inserted, updated,
unchanged, restored }`; outcomes `inserted|updated|unchanged|restored` (+`removed` in `LOAD_OUTCOMES`);
`IngestRunCounts` gains `restored`/`removed`; `withDeletesForbidden` in `/testing`. No `delete(` in loaders.
Tests 316 → 418 (48 files), ~40 moved to the new contract, none removed; concurrency 10/10; `just check`
green against the isolated database `justus_m1_10_test`. Deviations (acceptable): `listRemovableTables`
sorts by name; natural-key restore detection compares Postgres-rendered key tuples; unchanged-row lookup
on removable tables applies `notRemoved` and throws `UpsertRowMissingError` on a broken invariant;
`withDeletesForbidden` rejects an empty list. Schema-doc §1.3 wording updated by the orchestrator.

## Test report
Tester (sonnet, 2026-09-27, commit 969214d): 11 files / 228 cases, all green; suite 646/646; no source defects.
AC1 PASS (exactly seven `ADD COLUMN`s via information_schema and the SQL/journal files; 0000 untouched);
AC2 PASS (restore-in-place same id incl. insert-only and unchanged-columns cases; chunk-boundary counts;
stale `removed_at`/`xmin` never move on repeat; uniqueness across remove/restore cycles; `withDeletesForbidden`
over every loader with zero DELETEs); AC3 PASS (positions under a removed vote hidden, reappear on restore);
AC5 PASS (zero-diff; concurrency files 10/10). AC4 flagged as FAIL against the worktree's stale copy of
docs/design/schema.md; the doc on `main` was already updated (a121697) and the orchestrator verified no
`deletedCount`/pending markers remain. AC6 done by the orchestrator: soft-delete addenda appended to the
M1-04/05/06/07 designs.

## Review
Reviewer (opus, 2026-09-27): **APPROVE.** `just check` green (646 tests), drizzle-kit zero-diff, lockfile
unchanged, all changes inside packages/db. Verified: restore is atomic (`removed_at = null` in the same ON
CONFLICT SET; write condition `IS DISTINCT FROM … OR removed_at IS NOT NULL`); `UpsertRowMissingError` is
unreachable in a legitimate race (the conflicting row is locked even when the WHERE is false); `keepKeys`
travels as one array parameter; `notRemoved` composes in `where`, joins and aliases with no N+1; 0001 is
seven additive ADD COLUMNs; `withDeletesForbidden` is a statement-level BEFORE DELETE trigger (misses
TRUNCATE by design). Minors, parked on M1-09: `keepKeys` elements unvalidated (a null disables marking
silently); nested `withDeletesForbidden` drops the outer triggers (DROP FUNCTION CASCADE); `notRemoved` has no
ancestor mapping (add a foreign-key walking test); `scope` of `[source]` alone would mark other bills' votes
(require an FK column); nit: the convention grep also bans `Map`/`Set` `.delete(`. Doc edits from design §1.3
applied on `main` by the orchestrator (schema.md rules 2/5/6, DDL `removed_at`, loader contract; CLAUDE.md).

## Log
- 2026-09-27 created from Dakota's soft-delete preference (M1-06 Q4).
- 2026-09-27 design delivered; AC table list amended; moved to design-approval (gate 1).
- 2026-09-27 Dakota approved the design; moved to implementation on branch card/M1-10-soft-deletes.
- 2026-09-27 implementation complete (418 green on justus_m1_10_test); moved to testing (sonnet).
- 2026-09-27 tester: no code defects (646 green); addenda written; moved to review (opus).
- 2026-09-27 reviewer: APPROVE; design §1.3 doc edits applied on main; moved to final-approval (gate 2).
- 2026-09-27 Dakota approved at gate 2; squash-merged to main; worktree removed; done.
