---
id: M1-09
title: Database follow-ups from the M1-02 review
milestone: M1
status: design
depends_on: [M1-02, M1-03]
branch: null
approvals:
  design: null
  final: null
created: 2026-09-27
updated: 2026-09-27
---
## Goal
Small `packages/db` items the M1-02 reviewer judged out of scope for that card, plus two design
decisions for Dakota. Batch them into one pass once M1-03 has landed.

## Acceptance criteria
- [ ] (Was "before M1-04/05/06 merge"; they merged without it, so now an ordinary follow-up.) Insert-only mode (`managedColumns: []`) uses `updated_at` (or another column outside every unique constraint) as the ON CONFLICT placeholder so conflicting rows take FOR NO KEY UPDATE, not FOR UPDATE (`loaders/conflict-update.ts:37-41`). Document that managing `slug` has the same effect.
- [ ] Indiana ingest (M1-06) takes a per-scope advisory lock or retries the enclosing transaction on SQLSTATE 40P01/40001, matching the loader JSDoc's promise.
- [ ] `testing/lock-contention.ts` releases earlier holders when a later stage throws (no 20 s hang, real error surfaced).
- [ ] `replaceChildSet` JSDoc states its guarantees hold under READ COMMITTED only.
- [ ] `database-admin.ts` database-name decoding matches pg when a malformed `%` or space appears elsewhere in the URL.
- [ ] Note for PG 18: switch inserted/updated detection to `RETURNING old/new` (also removes the three soft-delete pre-reads).
- [ ] M1-10 review minors: validate `keepKeys` elements in `markRowsRemoved` (a null silently disables marking); give each `withDeletesForbidden` call its own trigger function (nested calls currently drop the outer guard); add a test walking `getTableConfig().foreignKeys` that pins the removable-parent edges `notRemoved` relies on; require a foreign-key column in `markRowsRemoved`'s `scope`; narrow the convention grep so `Map`/`Set` `.delete(` is allowed.
- [x] Decision recorded (M1-10 review): `summaries` stay attached to their `bill_versions`; nothing cascades because versions are never deleted.
- [ ] The insert-only placeholder item above now applies only to non-removable tables (`conflict-update.ts:50-55`).
- [ ] M1-06 tests must prove another bill's votes are untouched by a scoped replace.
- [ ] `packages/db` scripts adopt `loadEnv()` and the shared error base from M1-03 (M1-03 open question 2).
- [ ] `db-reset` refuses to run against a non-local host unless `--i-know-this-is-remote` is passed.
- [ ] `just check` asserts `drizzle-kit generate` produces no diff (schema and committed migration agree).
- [ ] Migration advisory-lock waits do not silently eat the test `hookTimeout` (explicit lock timeout with a clear error). Observed 2026-09-27: with four worktrees' suites running at once, `schema-conformance` held the per-database lock ~24 s and sibling files timed out at 30 s; root `hookTimeout` raised to 120 s as a stopgap. Also make the schema-conformance suite cheaper (one information_schema snapshot per run).
- [ ] Decision recorded: when `replaceChildSet` drops a `bill_versions` row, its `summaries` cascade-delete today. Keep (versions are re-created with the same `source_key`, so summaries should be re-attached, not deleted) or change to a soft link?
- [ ] Decision recorded: seed vs. ingest ownership of `legislative_sessions` dates (seed writes provisional dates; Open States/Congress ingest overwrites them?).
  Evidence 2026-09-27 (live API): Open States gives 2026 as 2026-01-09 → 2026-04-29 (the long-session constitutional deadline; actual sine die was 2026-02-27) and 2025 as 2025-01-09 → 2025-04-29; `active` is null; only a CSV bulk export is listed. Recommendation: seed/human-verified dates win; ingest fills only null dates and records the source's dates in `raw`.
- [ ] `terms`/`legislator_identifiers` write policy documented for ingest cards (all-or-nothing per legislator).

- [ ] `migration-and-scripts.acceptance.integration.test.ts` must not mutate `process.env` (inject the connection string into `connectTestDatabase` instead); the mutation window intermittently made 23 sibling suites fail with `TEST_DATABASE_URL is not set` on main after the M1-03/M1-10 merges.
- [ ] Export `INDIANA_STATE_FIPS` from `@just-us/db` and remove geo's local copy (M1-07 review).

- [ ] Clean up per-file throwaway test databases left behind by killed test runs (M1-04 review).
- [ ] Decide the Indiana run-level lock question: only a per-bill advisory lock exists and the DB-only re-resolve runs outside it; either add a per-scope lock or document why the per-bill lock suffices, and correct `upsertBySourceKey`'s JSDoc claim (M1-06 review).
- [ ] Indiana stale-run abandonment must match scopes exactly (`indiana:bills:2018` is a prefix of `indiana:bills:2018ss1`); fix the `ingest-run-store` JSDoc claim (M1-08 review).

## Research
Reviewer findings on M1-02 (see that card's Review section).

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-09-27 created from the M1-02 review.
- 2026-09-27 added round-2 review follow-ups.
- 2026-09-27 added M1-10 review follow-ups.
- 2026-10-03 Dakota: run backlog cards in parallel with M1-14; research done (review findings); moved to design (designer agent).
