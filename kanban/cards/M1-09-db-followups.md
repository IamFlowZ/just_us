---
id: M1-09
title: Database follow-ups from the M1-02 review
milestone: M1
status: done
depends_on: [M1-02, M1-03]
branch: card/M1-09-db-followups
approvals:
  design:
    by: Dakota
    date: 2026-10-07
    note: "'approve 14 and 09, 12, 13 with recommendations'. Q1–Q5 resolved per the recommendations (design §11)."
  final:
    by: Dakota
    date: 2026-12-08
    note: "'m1-12 and m1-09 lgtm'."
created: 2026-09-27
updated: 2026-12-11
---
## Goal
Small `packages/db` items the M1-02 reviewer judged out of scope for that card, plus two design
decisions for Dakota. Batch them into one pass once M1-03 has landed.

## Acceptance criteria
- [ ] (Was "before M1-04/05/06 merge"; they merged without it, so now an ordinary follow-up.) Insert-only mode (`managedColumns: []`) uses `updated_at` (or another column outside every unique constraint) as the ON CONFLICT placeholder so conflicting rows take FOR NO KEY UPDATE, not FOR UPDATE (`loaders/conflict-update.ts:37-41`). Document that managing `slug` has the same effect.
- [x] Indiana ingest (M1-06) takes a per-scope advisory lock or retries the enclosing transaction on SQLSTATE 40P01/40001, matching the loader JSDoc's promise.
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

- [ ] (Orchestrator addendum at gate 1, test-only, no design impact.) `loaders/upsert-by-source-key.round2.integration.test.ts:374` failed once in the M1-14 review run because Postgres `now()` went back 88 ms (VM clock); assert on the row's `xmin` change rather than on `updated_at` ordering (M1-14 reviewer, 2026-10-03).

## Research
Reviewer findings on M1-02 (see that card's Review section).

## Design
`docs/design/M1-09-db-followups.md` (2026-10-03). No schema change, migration, or dependency. The 22 items (A1–A22)
map to the acceptance criteria above; highlights:
- **A1/A9** insert-only placeholder = `updated_at` (else the first non-key column) so conflicting rows take FOR NO KEY
  UPDATE; JSDoc states that managing `slug` takes FOR UPDATE (§3.1). **A4** READ COMMITTED note; **A6** dated
  `TODO(PG18)` for `RETURNING old/new` (§3.3, §3.6).
- **A7** `markRowsRemoved` validates `keepKeys` (non-empty strings) and requires a foreign-key column in `scope`;
  `withDeletesForbidden` gets one guard function per call (nesting keeps the outer guard); a test walks
  `getTableConfig().foreignKeys` and pins the three removable-parent edges; the convention grep allows `Map`/`Set`
  `.delete(` (§3.2, §3.5).
- **A14** advisory-lock waits get `lock_timeout` (test lock 100 s, migration 10 s) and raise
  `AdvisoryLockTimeoutError`; schema-conformance takes one information_schema snapshot (§3.4). **A3** lock-contention
  helper releases earlier holders on any failure (§3.11).
- **A5** database-name decoding mirrors node-postgres, parity-tested against `pg.Client` (§3.8). **A11** `DbError`
  extends `JustUsError`; scripts use `loadEnv()` (§3.7, §3.12). **A12** `db-reset` refuses non-local hosts and
  `*_production` names without `--i-know-this-is-remote` (§3.9, Q4). **A13** `just check` gains `db-check-migrations`
  (copy `drizzle/`, `drizzle-kit generate` into the copy, `diff -r`) (§3.14). **A18** the env-mutation test injects the
  connection string and a scan forbids `process.env` writes. **A19** `INDIANA_STATE_FIPS` exported; geo swaps its copy
  after M1-14 merges. **A20** `just db-clean-test [--dry-run]` drops idle throwaway test databases, never FORCE (§3.10).
  **A17** write policy for `legislators`/`legislator_identifiers`/`terms`, all-or-nothing per legislator (§4.9).
- **A2/A21/A22 are the ingest half** and are requested of M1-13 (§1.3): **R1** `withTryAdvisoryLock(0x4a55_0106)`
  around all of `runIndianaIngest` (fail fast with `IngestAlreadyRunningError`, exit 1, like federal), keeping the
  per-bill lock; **R2** `abandonStaleRuns(source, { scope } | { scopePrefix: \`${string}:\` })` with exact-or-family
  matching, Indiana sweeping `indiana:` under R1. Orchestrator: those three items stay on this card until M1-13 merges
  with R1/R2.
- **Documentation changes the orchestrator applies on `main` at merge** (§1.2): schema.md loader-contract concurrency
  paragraph, new "Row locks" paragraph, `markRowsRemoved` line, legislators/identifiers/terms write-policy subsection,
  `legislative_sessions` date-ownership comment (if Q2 accepted), `ingest_runs.scope` comment, PG 18 note; CLAUDE.md
  Commands block gains `just db-clean-test` and the `db-check-migrations` note.
- **Coordination** (§1.4): A19 touches two import lines of `resolve-districts.ts` that M1-14 also edits (geo step
  last, rebase); justfile merges with M1-13's `dump-production` are trivial; no overlap with M1-12.
- **Open questions for Dakota** (§10, recommendations in bold):
  - **Q1 (A15)** versions are never deleted since M1-10, so the summaries cascade cannot fire: confirm "summaries stay
    attached" and close A15 without a schema change? **Yes**; consider `on delete restrict` on its own card in M3.
  - **Q2 (A16)** who owns `legislative_sessions` dates? **Seeded, human-verified dates win**; Indiana ingest fills only
    nulls and keeps Open States' dates in `raw`; federal ingest re-asserts the computed dates (today's behaviour).
    Follow-up to file: seed the 2027 session before Organization Day (2026-11-17) with `end_on` 2027-04-29.
  - **Q3 (A2, A21)** Indiana run-level lock, or document that the per-bill lock suffices? **Add the run-level lock (R1)**
    and keep the per-bill lock.
  - **Q4 (A12)** must `db-reset` refuse non-local hosts? **Yes** unless `--i-know-this-is-remote`; also refuse
    `*_production` names without the override, because the production stand-in is local.
  - **Q5 (minor)** may the two db scripts parse their single flag without zod? **Yes, as a documented exception**;
    otherwise declare `zod` in `@just-us/db`.

- **Gate 1 (Dakota, 2026-10-07): approved with recommendations.** Q1 yes: close A15 without a schema change
  (`on delete restrict` considered on its own card in M3). Q2 seeded, human-verified dates win; Indiana ingest fills
  only nulls and keeps Open States' dates in `raw`; federal re-asserts the computed dates. Q3 add the Indiana run-level
  lock (R1) and keep the per-bill lock → M1-13 addendum. Q4 yes: `db-reset` refuses non-local hosts and `*_production`
  names without `--i-know-this-is-remote`. Q5 yes: the two db scripts parse their single flag without zod, as a
  documented exception. Addendum in the design (§11).

## Implementation log
Implementer (started 2026-10-07, stalled with the API stream that evening, resumed 2026-11-07), 18 commits on
`card/M1-09-db-followups`, rebased onto `main` 3a781ea; clean tree; no new dependency; no schema change. Tests 5,381 →
5,701 passed, 3 skipped, 2 todo (implementer's run; the orchestrator did not re-run the full suite, the tester does).
- `eaa366f` `DbError` extends `JustUsError`; `AdvisoryLockTimeoutError`, `DatabaseResetRefusedError`, `ScriptUsageError`
  (A11). `f2060ec` insert-only conflicts take FOR NO KEY UPDATE, with a lock test that failed before (A1, A9).
  `f58cd42` `markRowsRemoved` validates `keepKeys` and requires a foreign-key column in `scope` (A7a, A7d). `e743cb7`
  JSDoc corrections and the PG 18 note (A4, A6, A21). `15c284e` foreign-key walk test (A7c). `fbba52c` narrower DELETE
  guard (A7e). `eeebc0d` lock waits time out with an error naming the lock: 100 s test lock, 10 s / 60 s migration lock
  (A14). `2070b6b` delete guards nest, plus `dropLeftoverDeleteGuards` (A7b). `eea5242` lock-contention helper releases
  earlier holders on failure (A3). `a210c70` (+ `4284ad1` lint) conformance suite reads the catalog once, 74 cases
  under a second (A14). `600f306` database names decoded as `pg` does, plus `host`/`isLocalServer` (A5). `cc2be21`
  `db-clean-test`: idle databases matching the two throwaway name patterns only, never FORCE; tests prove
  `justus_m1_12_test` is never selected and an in-use database is skipped (A20). `0d163b4` `db-reset` guard and the
  scripts on `loadEnv()`; the acceptance test injects the connection string instead of writing `process.env`
  (A11, A12, A18). `6b723cb` `check` runs `db-check-migrations`; `db-clean-test` and `db-reset` recipes take arguments;
  the check passed on the unchanged schema, failed on a deliberately added column (naming the would-be `0003_*.sql`),
  passed after the revert (A13). `a3d8000` geo imports `INDIANA_STATE_FIPS` from `@just-us/db` (A19). `b2c4127` seeded
  session dates win, with a test (A16). `9d8b6d1` the round2 test asserts `xmin`, no sleep.
- Files outside `packages/db`: `justfile`, `.gitignore`, `vitest.config.ts`, `tools/justfile-db-recipes.acceptance.integration.test.ts`
  (new), geo `districts/indiana-district-index.ts` (+ test), `districts/resolve-districts.ts`, `testing/lookup-test-data.ts`.
- Deviations: geo's `removeTestTerm`/`removeTestVote` helpers scoped by primary key and failed the new parent-column
  rule, fixed by looking up the row's legislator or session first (design §8.3 "fix any other site", but a geo edit the
  design did not list). The `*_production` refusal ignores case and cannot be overridden by `--i-know-this-is-remote`
  (the §10 recommendation's "with no override"; the §11 wording was looser — orchestrator accepts the stricter reading).
  A17's write-policy text is the orchestrator's schema.md edit at merge.
- Still open: A2, A21 (lock half) and A22 wait on M1-13. Other db tests still order `updated_at` after short sleeps
  (`replace-child-set.soft-delete`, `upsert-by-source-key.integration`) and can flake the same way — for the tester and
  reviewer to weigh. `db-clean-test` matches throwaway names server-wide by design: run it only when no worktree's suite
  is running (M1-12's idle `*_ingest_*_test` databases were present); the suite itself only runs it with `--dry-run`.
- At merge: apply design §1.2 (schema.md and CLAUDE.md), including that production-named databases are refused with
  no override.

**Fix pass** (implementer, 2026-11-07): `2712259` A17 write-policy JSDoc on `legislatorIdentifiers` and `terms`;
`67912c4` `db-check-migrations` fails unless drizzle-kit prints a completion line; `98c8319` the recipe test gives a
concurrent run's scratch folder time to disappear; `d4b5b10` the eight strict `updated_at` orderings now assert `xmin`;
`0b12a42` throwaway names cannot contain whitespace; `3eec515` a timed-out or aborted test-lock waiter has its backend
terminated and its client destroyed, setup gives up at 110 s, `afterAll` cancels any pending wait, operational rule in
the JSDoc; the new test fails when the server's dropped-connection check is off. **Root cause of the 15:00 incident** (the
implementer's evidence): `advisory-lock.ts` was correct and `lock_timeout` works (real-clock test, 2 s → 55P03); when a
file's `beforeAll` ran past the 120 s hook limit, `afterAll` had no release function yet and `pool.end()` waited forever
on the client still queued for the lock; Postgres later granted that request to a session nothing would release; the
holder rotated once per hook timeout. Files that waited the normal 100 s failed cleanly; others ran 887–1,674 s before
failing (why some waiters exceeded 100 s is unproven; snapshots requested during the rerun). Last full run before
`3eec515`: 6,126 passed, 3 skipped, 2 todo, with 3 `packages/shared` speed-limit failures under load average 64 that
pass alone; lock and harness suites 195/195 after. Leftover throwaway databases dropped by exact name. Proposed
follow-up: a database per test file, as ingest's `isolated-test-database.ts` does. Final `just check` (alone): **6,135 passed, 3 skipped, 2 todo, 0 failed** in 347 s;
worktree clean; no `.drizzle-check-*` scratch folder; six `pg_stat_activity` polls 30 s apart showed 1–5 waiters on the
test lock at 2–28 s each, every wait inside its own begin/`lock_timeout` transaction, none near 100 s. Branch: 18
implementation commits, the tester's `f222de5`, and the fix pass `2712259`, `67912c4`, `98c8319`, `d4b5b10`, `0b12a42`,
`3eec515`.

**Fix pass 3** (implementer, 2026-11-07): `48c475a` the db-clean-test dry-run test compares only the databases it
created; `d7d8a87` the A3 case tags the lock-contention helper's connections with `application_name` and counts only
those (+ a case proving the tag is seen); `ddd541a` a host-less URL follows `PGHOST`/`PGPORT` as `pg` does and is local
only when `PGHOST` is unset, empty, loopback or a socket directory (injected in tests; `db-reset` refuses a host-less
URL when `PGHOST` points elsewhere); `174c59c` the `pg_locks` probe is filtered to the current database; `9aac4d5` the
last two `updated_at >=` checks assert `xmin`; `7464e0b` the lock client is destroyed exactly once on every failure path
(flag) and an early-aborted wait says "Gave up waiting … before its limit". Not done (follow-up):
`client_connection_check_interval` is rejected on servers without socket-close detection (Windows), where every
`applyMigrations` would fail. `just check` alone: **6,144 passed, 3 skipped, 2 todo, 0 failed** (timing budgets passed).

## Test report
Tester (2026-11-07), commit `f222de5`, about 413 new tests in 11 files (db 10, incl. `reset-guard.acceptance.test.ts`
188 and `clean-test-databases.acceptance.test.ts` 80; ingest `session-date-ownership` 11; `tools/db-check-migrations`
11). `just check`: typecheck, lint and `db-check-migrations` pass; tests 6,123 passed, **2 failed** (the defects), 3
skipped, 2 todo (baseline 5,701). geo suite 1,100 green.
- PASS: A1/A9 (two real connections), A3, A4, A5 (200-string fuzz against `pg.Client`, 0 disagreements), A6, A7a–e,
  A11, A12 (guard and script), A13 (7 schema mutations fail, clean schema passes, no temp files, `drizzle/` unmodified),
  A14, A15, A16, A18, A19, A20. Not testable here: A2/A21/A22 (M1-13), A8/A10 (decisions).
- **Defect 1, minor (A17):** `schema/people.ts` has no write-policy JSDoc on `legislatorIdentifiers` or `terms`; design
  §2/§4.9 promise it there. Repro `m1-09-conventions.acceptance.test.ts` "A17: the write policy…". Orchestrator's error:
  the implementer was told to skip A17, conflating the code JSDoc with the schema.md subsection applied at merge.
- **Defect 2, minor/major (A13):** `drizzle-kit generate` exits 0 when it crashes (unreadable journal, schema module
  that throws on import); the recipe then diffs an unchanged copy and passes, so `just check` can pass falsely. Repro
  `tools/db-check-migrations.acceptance.integration.test.ts` "a migrations folder drizzle-kit cannot read fails…".
- Nit: `isThrowawayDatabaseName` accepts a leading-space stem (matches the design's `^.+`).
- Local-vs-remote decisions pinned: local = `localhost` (any case), `127.0.0.1`, `::1`/`[::1]`, socket paths, `?host=`
  wins over the URL host; refused fail-closed = `localhost.`, `127.0.0.2`, `127.1`, `0.0.0.0`, `[::ffff:127.0.0.1]`,
  `host.docker.internal`, host lists.
- **Flake audit** (none rewritten): strict `>` after a 5 ms sleep (fails on a clock step back > 5 ms; 88 ms observed) —
  `upsert-by-source-key.integration.test.ts` :100, :323; `replace-child-set.soft-delete.integration.test.ts` :378,
  :400, :402; `upsert-by-source-key.soft-delete.integration.test.ts` :200. Strict `>` with no sleep (also fails on
  same-millisecond equality; highest risk) — `soft-delete-replace-child-set.acceptance.integration.test.ts` :183;
  `soft-delete-upsert-by-source-key.acceptance.integration.test.ts` :88. `>=` (fails only on a backwards step) —
  `upsert-by-natural-key.integration.test.ts` :82; `seed.integration.test.ts` :108. The round2 `xmin` test has no
  ordering.
- Database safety: only `justus_m1_09_test_fresh_*`, `justus_m1_09_ingest_*_test` and look-alikes created and dropped;
  `justus`, `justus_test`, `justus_production`, `justus_m1_12_test` intact; the real `db-clean-test` ran only with
  `--dry-run` on the shared server, its dropping path verified by hand against a throwaway `postgres:17-alpine`
  container (not committed, server-wide script); `db-reset` exercised only via child processes on port 1 / `.invalid`.
- Gaps: no committed test for `db-clean-test`'s dropping run; A7e's grep not independently tested (scanner not
  exported); the Postgres clock cannot be stepped back, so the `xmin` test is checked statically.
- Verdict: ready for review once defects 1 and 2 are fixed. Orchestrator: fix pass to the implementer (defects 1–2,
  the nit, and the eight strict-ordering sites converted to the `xmin` pattern), then review.

## Review
Reviewer (2026-11-07), read-only on 25 commits (suite deferred to the implementer's run). **Verdict: approve once the
two flaky tests are fixed.** Production code matches the design for A1–A22 (ingest half of A2/A21/A22 → M1-13); no
correctness defect in the loaders, the reset guard, `db-clean-test` or `db-check-migrations`; in the lock machinery no
path lets an abandoned waiter become a holder that is never released (every failure path destroys the client; a
destroyed socket's backend leaves the queue within 250 ms or exits when granted). Merge with M1-12 is clean (it adds one
error code and uses none of the changed db APIs). `tsc -b` clean; biome shows main's one existing warning.
1. **major (flaky)** `clean-test-databases.acceptance.integration.test.ts:175`: `existingDatabaseNames()` lists every
   database on the server and expects it unchanged across a child process while sibling files create and drop
   throwaway databases. Fix: compare only owned names.
2. **major (flaky)** `testing/helpers.acceptance.integration.test.ts:412`: `connectionCount()` counts every session on
   the test database; neighbours' pools drift the count. Fix: `application_name` or own backend pids.
3. **minor** `advisory-lock.integration.test.ts:55`: the `pg_locks` probe lacks a `database =` filter.
4. **minor (guard gap)** `database-admin.ts:96`: a URL with no host is classified local, but `pg` falls back to
   `PGHOST` (confirmed: `PGHOST=db.example.com` + `postgres:///justus` connects remotely with `isLocalServer` true).
   Fix: fail closed for host-less URLs unless the resolved `PGHOST` is local.
5. **minor** `seed.integration.test.ts:108`, `upsert-by-natural-key.integration.test.ts:82` still assert `updated_at >=`.
- Nits: `advisory-lock.ts:186` rethrows `AggregateError` without releasing the client; the abandoned-wait message says
  "Timed out" when aborted early; `pool.end()` usually precedes `pg_terminate_backend` in `afterAll` (destroying the
  socket still covers it; pinned). Follow-up: `client_connection_check_interval` is rejected on servers without
  socket-close detection (Windows), where every `applyMigrations` would fail.
- Reviewer incident: with `fd` absent, a unit-test command ran the whole suite without `TEST_DATABASE_URL`; 115 of 118
  integration files failed fast on the missing variable; no database was contacted; worktree clean.
- Orchestrator: items 1–5 and the two cheap nits → fix pass 3, then `just check` alone and final approval.

**Re-review** (2026-11-07, read-only on the six fix-pass-3 commits): **approve.** Every finding closed as intended;
the host-less URL resolution is fail-closed in every case tried (local: `PGHOST` empty, unset, a `localhost` variant,
`::1`, a socket path; refused: whitespace-only, a host list, another machine; ignored as pg does: `PGHOST` when the URL
or `?host=` names a host, and `PGHOSTADDR`). Nit, no fix needed: `database-admin.ts:105` percent-decodes `PGHOST`, which
pg does not, so `PGHOST=%2Ftmp` counts as local here while pg could not resolve it. `tsc -b` clean; 7 touched unit files
pass (454 tests).

## Log
- 2026-09-27 created from the M1-02 review.
- 2026-09-27 added round-2 review follow-ups.
- 2026-09-27 added M1-10 review follow-ups.
- 2026-10-03 Dakota: run backlog cards in parallel with M1-14; research done (review findings); moved to design (designer agent).
- 2026-10-03 design handed back; moved to design-approval (gate 1). A2/A21/A22's ingest half requested of M1-13 (R1/R2).
- 2026-10-03 added the `now()`-went-backwards test flake from the M1-14 review as a test-only item.
- 2026-10-07 gate 1 approved with recommendations (Q1–Q5); worktree and branch created; moved to implementation (implementer agent).
- 2026-11-07 implementation complete after the resume (5,701 green per implementer); moved to testing (tester agent).
- 2026-11-07 testing: A17 JSDoc missing (orchestrator's skip instruction), db-check-migrations passes on a drizzle-kit crash; back to implementation for the fix pass.
- 2026-11-07 15:00 incident: the fix pass's `just check` and M1-12's review run, concurrent on the shared server, both crawled with every DB file failing at hookTimeout while a rotating idle session held the per-database test lock (key 726020002); timed-out waiters left queued `pg_advisory_lock` requests that later acquired the lock with no release. `lock_timeout` is honoured for advisory waits (verified by hand: 2 s). Root cause and the bounded/abandon-safe wait added to the fix pass; rule: one full suite per server at a time until this merges.
- 2026-11-07 fix pass committed incl. the abandon-safe test lock (3eec515); root cause recorded; final `just check` authorised alone.
- 2026-11-07 full check green alone (6,135); moved to review (reviewer agent; database suites serialised after M1-12's run).
- 2026-11-07 review: approve once two flaky tests are fixed, plus the host-less URL guard gap; fix pass 3 to the implementer.
- 2026-11-07 fix pass 3 complete, 6,144 green; short read-only re-review requested before gate 2.
- 2026-11-07 re-review approve; moved to final-approval (gate 2).
- 2026-12-08 Dakota approved. Branch merged main (M2-12 + M1-12) first: four seed-file conflicts (seed-owned dates vs cutover demotion) resolved keeping both, A16 re-seed test now expects three seeded sessions (ec99f54). Merged to main (489ac46, --no-ff); design §1.2 docs applied on main; branch and worktree deleted; `justus_m1_09_test` dropped. A2/A21/A22 ingest half stays with M1-13.
- 2026-12-11 M1-13 merged (c3a5f1c): A2/A21 (Indiana run-level lock 0x4a55_0106, R1) and A22 (`abandonStaleRuns` exact-or-family scope, R2) met. M1-09 fully closed.
