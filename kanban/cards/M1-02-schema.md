---
id: M1-02
title: Schema, migrations, and loader primitives
milestone: M1
status: review
depends_on: [M1-01]
branch: card/M1-02-schema
approvals:
  design:
    by: Dakota
    date: 2026-09-26
    note: "Provisional. Dakota: 'i gave everything a cursory read, but i'll need to see action before making a decision'. Proceed on docs/design/schema.md; revisit table set (bill_actions, ingest_runs, summaries-per-version) at M1-08 QA."
  final: null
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

## Test report
Tester (sonnet, 2026-09-27): all 7 acceptance criteria PASS; no design-vs-implementation mismatches;
no defects. Added 7 files / 110 tests: schema conformance against the design via information_schema
(74: every column type/nullability/default, enum value sets, 20 FKs' on-delete rules, every
unique/partial index by column set and predicate), constraint behaviour (9), loader idempotency and
atomic rollback (11), seed builders and no-op rerun (10), migration/scripts against disposable
databases incl. reset's same-database refusal (6). Suite: 186 tests green. Gaps: `just` dotenv wiring
not exercised end to end; `drizzle-kit generate` zero-diff not asserted.

## Review

## Log
- 2026-09-26 created; design provisionally approved by Dakota; moved to implementation.
- 2026-09-26 implementer started in worktree .claude/worktrees/M1-02-schema (branch card/M1-02-schema).
- 2026-09-26 implementer (inherited Fable model) killed by the 5-hour usage limit after 5 commits: schema + migration, client/migrator/scripts, loaders, seeds, tests. No hand-back received. Orchestrator running `just check` in the worktree to decide testing vs. a fix-up pass.
- 2026-09-26 `just check` green in worktree; moved to testing (tester on sonnet).
- 2026-09-27 tester: ready for review; moved to review (reviewer on opus).
