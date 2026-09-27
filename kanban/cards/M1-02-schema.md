---
id: M1-02
title: Schema, migrations, and loader primitives
milestone: M1
status: done
depends_on: [M1-01]
branch: card/M1-02-schema
approvals:
  design:
    by: Dakota
    date: 2026-09-26
    note: "Provisional. Dakota: 'i gave everything a cursory read, but i'll need to see action before making a decision'. Proceed on docs/design/schema.md; revisit table set (bill_actions, ingest_runs, summaries-per-version) at M1-08 QA."
  final:
    by: Dakota
    date: 2026-09-27
    note: "'shook down the m1-02 worktree and tinkered with the seed data. everything looks good.' Squash-merged to main by the orchestrator."
created: 2026-09-26
updated: 2026-09-26
---
## Goal
`packages/db`: Drizzle schema implementing `docs/design/schema.md`, the first migration, a client
factory, idempotent loader primitives, seeds for Indiana's district rows and legislative sessions,
and test helpers.

## Acceptance criteria
- [ ] `just db-migrate` applies the generated migration to a fresh database; the migration is committed.
- [ ] Every table, enum, index, and constraint in `docs/design/schema.md` exists (or a documented, justified deviation is listed in the hand-back).
- [ ] `upsertBySourceKey` and `replaceChildSet` loader primitives exist with integration tests proving idempotency: running the same load twice yields identical row counts and identical ids.
- [ ] Seed inserts 160 Indiana district rows (9 CD, 1 US Senate statewide, 50 SD, 100 HD) with `census_geoid` and `code`, plus sessions `federal:119` and `state:2026`; seeding twice is a no-op.
- [ ] `just db-reset` drops and recreates dev + test databases and migrates both.
- [ ] Integration tests fail fast with a clear message when `TEST_DATABASE_URL` is unreachable.
- [ ] `just check` green.

## Research
`docs/research/*.md` (identifier schemes, vote shapes, session identifiers).

## Design
`docs/design/schema.md` (annotated DDL) — provisionally approved, see frontmatter.

## Implementation log
Branch `card/M1-02-schema`, 5 commits (schema + migration `0000_initial_schema.sql`: 18 tables, 12 enums;
client factory + advisory-locked migrator + migrate/reset/seed scripts; loader primitives
`upsertBySourceKey` / `replaceChildSet` with batching and duplicate-key guards; seeds for 160 districts
and 2 sessions; testing helpers `useTestDatabase`, fresh-database, postgres-error matchers).
Orchestrator verified `just check` in the worktree: 13 files, 76 tests green, Biome clean, no lockfile
changes. No implementer hand-back (agent killed by usage limit), so the deviation list is owed by the
tester and reviewer.

## Fix-up pass (2026-09-27, opus)
All five review findings fixed in 12 commits (bd50fd0 … 39d096b): required `managedColumns` on every
loader ("omitted = untouched"); duplicate-key messages storable; unchanged rows skipped with per-row
`outcome`; missing-row check inside the transaction as `UpsertRowMissingError`; descending indexes
`NULLS FIRST` with the migration regenerated in place (drizzle-kit zero-diff confirmed, planner uses
`votes_date_idx`). `upsertByNaturalKey` exported (M1-04 R1). Five nits taken; vitest declaration
skipped (lockfile). Suite 186 → 249 tests, `just check` green. Design rule 5 wording corrected in
docs/design/schema.md; loader contract addendum appended to the M1-04/05/06 designs.

## Test report
Tester round 1 (sonnet, 2026-09-27): all 7 acceptance criteria PASS; no design-vs-implementation mismatches;
no defects. Added 7 files / 110 tests: schema conformance against the design via information_schema
(74: every column type/nullability/default, enum value sets, 20 FKs' on-delete rules, every
unique/partial index by column set and predicate), constraint behaviour (9), loader idempotency and
atomic rollback (11), seed builders and no-op rerun (10), migration/scripts against disposable
databases incl. reset's same-database refusal (6). Suite: 186 tests green. Gaps: `just` dotenv wiring
not exercised end to end; `drizzle-kit generate` zero-diff not asserted.

Tester round 2 (sonnet, 2026-09-27, commit 46dc5ed): 43 new tests in 7 files; all fixed-contract areas
PASS (managedColumns semantics incl. jsonb key-order and text[] element-order comparisons; per-row
outcomes on both loaders; insert-only mode; xmax detection inside caller transactions; storable error
messages; natural-key upsert on legislator_identifiers; index directions). **One defect (major):** two
concurrent `upsertBySourceKey` calls for the same keys in reversed row order on separate connections
can deadlock (SQLSTATE 40P01); intermittent (3/20 runs); Postgres aborts one side cleanly, so no
corruption, but a spurious ingest failure. Repro: `upsert-by-source-key.round2.integration.test.ts >
concurrent upserts from separate connections`. Suite 292, 291 deterministic-pass.

Deadlock fix (2026-09-27, opus, b15e1eb + e517545): pure `sortByConflictKey` applied in all three loaders
(results still returned in caller order); `replaceChildSet` takes `pg_advisory_xact_lock(table, parent)`
because the DELETE cross-locks regardless of row order; JSDoc Concurrency bullets; staged lock-contention
test helper (`runWritersBehindLocks`) reproduces the old deadlock 100% and passes 20/20 after. Suite 315
tests in 40 files, `just check` green.

## Review
Reviewer round 1 (opus, 2026-09-27): **REQUEST CHANGES.** Suite green (186), drizzle-kit zero-diff, worktree clean.
1. **major** `loaders/conflict-update-assignments.ts:28` (via `upsert-by-source-key.ts:83`, `replace-child-set.ts:93`): every non-key column is set from `excluded.*`; Drizzle writes DEFAULT for omitted/undefined fields, so partial loads erase data (legislator re-upsert without email/party → nulls; list-payload bill re-upsert nulls `detail_fetched_at`/`significance`; version re-sync wipes `text_content`). Fix: callers name the columns they own; omitted = untouched; tests.
2. **minor** `upsert-by-source-key.ts:80` → `errors.ts:55`: duplicate-key message contains `\u0000`, cannot be stored in `ingest_runs.error`.
3. **minor** `upsert-by-source-key.ts:85,102`: results don't separate updated from unchanged; `updated_at` bumps on no-op rows, so `counts.updated/unchanged` can't be computed.
4. **minor** `upsert-by-source-key.ts:109-117`: missing-row check runs after commit and throws plain `Error`; move inside the transaction, throw `DbError`.
5. **minor** `votes.ts:84`, `legislation.ts:100,191`, `operations.ts:26`: indexes generated `DESC NULLS LAST`; `order by voted_on desc` can't use `votes_date_idx`. Use `.desc().nullsFirst()` or document.
Nits: `database-admin.ts:49` db-name decoding differs from pg; `reset.ts:30` localhost vs 127.0.0.1 and `?host=`; `migrations.ts:30` unlock failure hides migrate error; `run-script.ts:14` raw AggregateError; `replace-child-set.ts:104` NOT IN list unchunked, `:28` accepts key column without unique constraint; schema exports lack JSDoc; `./testing` doesn't declare vitest.
Checked OK: composed child-set + parent upsert share one transaction (savepoints); chunks ≤ 34k params; no string-built DML; lock released on failure; encoded passwords/sslmode survive; truncation list derived from schema; no test touches `justus`; deps/lockfile unchanged.
Deviations: explicit constraint names, `db-seed` script, `@just-us/db/testing` export (all acceptable); `DESC NULLS LAST` (fix or document).
Follow-ups parked on M1-09.

Reviewer round 2 (opus, 2026-09-27): **APPROVE.** `just check` green (315 tests / 40 files), drizzle-kit
zero-diff, worktree clean; concurrency tests 10/10; Postgres probes confirmed the skipped-row lock holds
through the follow-up SELECT and that jsonb key order / `1.0` vs `1` / text[] NULLs compare as not
distinct. All five round-1 findings fixed. Remaining, parked on M1-09: **minor** insert-only mode's
placeholder assigns a conflict-key column, so conflicting rows take FOR UPDATE instead of FOR NO KEY
UPDATE (partial-bill insert-if-absent would block concurrent child inserts; fix before M1-04/05/06 merge:
use `updated_at` as the placeholder); nits: lock-contention helper leaks holders on a mid-stage throw;
"never a union" only under READ COMMITTED; db-name decoding vs pg re-encoding on malformed `%` elsewhere
in the URL; child key uniqueness unchecked (Postgres fails loudly); `./testing` vitest declaration.

## Log
- 2026-09-26 created; design provisionally approved by Dakota; moved to implementation.
- 2026-09-26 implementer started in worktree .claude/worktrees/M1-02-schema (branch card/M1-02-schema).
- 2026-09-26 implementer (inherited Fable model) killed by the 5-hour usage limit after 5 commits: schema + migration, client/migrator/scripts, loaders, seeds, tests. No hand-back received. Orchestrator running `just check` in the worktree to decide testing vs. a fix-up pass.
- 2026-09-26 `just check` green in worktree; moved to testing (tester on sonnet).
- 2026-09-27 tester: ready for review; moved to review (reviewer on opus).
- 2026-09-27 reviewer: REQUEST CHANGES (1 major, 4 minor); looped back to implementation for a fix-up pass.
- 2026-09-27 fix-up complete (249 green); moved to testing round 2 (sonnet, delta-focused).
- 2026-09-27 tester round 2: one major (concurrent-upsert deadlock); looped back to implementation for a deterministic-ordering fix.
- 2026-09-27 deadlock fix complete (315 green); moved to review round 2.
- 2026-09-27 reviewer round 2: APPROVE; moved to final-approval (gate 2).
- 2026-09-27 Dakota approved at gate 2; squash-merged to main; worktree removed; done.
