---
id: M2-18
title: Ingest follow-ups from the read-model review
milestone: M2
status: done
depends_on: [M2-05]
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19), all recommendations: keep the SQL re-check; add bare --hydrate to the hourly federal service; N 12/24 keeping federal-partial-bills; drift check fails (repair runs right after deploy); introduced_on out of scope; URL guards in mappers incl. image_url; exported withTransaction helper (commit-time gap accepted); merged error-code wrapper, Name min-width 6em, Chromium in test setup, no CRS policy."
  final:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer request-changes findings fixed; lost-lock rows accepted as a follow-up."
created: 2026-12-19
updated: 2026-12-19
---
## Goal
Three ingest-side gaps the M2-05 review exposed: (1) federal bills discovered but left without a detail fetch for several runs (budget cuts) are invisible to QA; add a check that warns when a bill has `detail_fetched_at` null past N successful runs and fails past 2N. (2) `bills.latest_action_text` is denormalised at ingest and can still show an action later marked removed; recompute it from live actions when the action set is replaced. (3) Drizzle's `transaction` wrapper masks the original error and releases a broken client without an error on a mid-transaction connection failure; wrap it once in `@just-us/db` so every caller gets the real error.

Process: Full pipeline (small).

## Acceptance criteria
- [x] QA gains `federal-detail-pending` with the warn/fail thresholds and a remediation hint (`--hydrate`).
- [x] After an action is marked removed, the bill's `latest_action_text`/date reflect the newest live action; an integration test proves it.
- [x] A simulated connection error inside a transaction surfaces the original error code and message; test covers it.

## Design
`docs/design/M2-18-ingest-followups-from-read-models.md` (2026-12-20). Latest action per source: Indiana newest `acted_on` then highest `sequence`; federal newest `acted_on` then lowest `sequence`; ties lowest `source_key`; recomputed in the mapper and re-checked in SQL inside the transaction; `just ingest repair-latest-actions [--source] [--dry-run]` backfill under the run locks (dev: 62 Indiana, 0 federal); QA `latest-action-drift` (fail) and `federal-detail-pending` (warn 12 runs, fail 24); shared `httpUrlSchema`/`parseHttpUrl`, `rejectedUrls` count; `withTransaction` in `@just-us/db` with `DB_TRANSACTION_ROLLBACK_FAILED`, pool `connect` error listener, 17 call sites, convention test; web: `error-code-in-message.ts`, Name column min-width, Chromium in `test` setup. Counts keys `rejectedUrls`, `latestActionsCorrected` (schema.md at merge).

## Research
`docs/research/ingest-followups-from-read-models.md` (2026-12-20).

M2-05 review 2026-12-19 (findings 1, 3 and follow-ups).

## Log
- 2026-12-19 filed from the M2-05 review.
- 2026-12-20 added from the M2-07 review: (4) QA check for `bills.latest_action_*` drifting from the live actions table (62 Indiana bills on dev); (5) URL-scheme validation for `bill_versions.links` and `legislators.website_url`/`source_url` at ingest (only http/https stored); (6) web: converge the three title truncators and the two error-code wrappers; decide the policy for a CRS body over the 80 KiB bill budget. Also from M2-06/M2-07: web build suites hold the shared test-database lock long enough to time out siblings under load; consider a per-suite throwaway database for build tests.
- 2026-12-20 added from the M2-08 review: Name column breaks mid-word at 320 px (`overflow-wrap: anywhere`); give it a `min-width` or wrap the other columns first. Consider installing Chromium in the `test` recipe's setup rather than lazily in the reflow helper.
- 2026-12-20 moved to research (researcher agent) under the blanket approval: the data-quality items (latest-action drift, unfetched federal bills, URL schemes at ingest) affect what launch pages show.
- 2026-12-20 research handed back. Latest-action drift has two causes: Indiana `map-bill.ts:385-386` takes `actions.at(-1)` by upstream order (137 bills not date-ordered, 62 end on an older date); federal copies the API's `latestAction` and sequence is newest-first, so the recompute rule must be per source ("date desc, sequence asc" matches all 2,993 federal rows; "newest then highest sequence" would rewrite 2,439). 0 removed actions and 0 unfetched federal bills on dev (`federal-partial-bills` warn check already exists; hydration budget 250 in `hydration-queue.ts`). All stored URLs are https, but zod 4 `z.url()` accepts `javascript:`/`data:`; Indiana link fields are bare strings. Drizzle masking confirmed live (`Failed query: rollback`); 18 `.transaction(` sites, nested savepoints. Web: truncators already one; two error-code wrappers; no Name `min-width`; Chromium lazy; no CRS body breaches 80 KiB. Moved to design (designer agent).
- 2026-12-20 design handed back and approved with all recommendations; worktree `.claude/worktrees/M2-18-ingest-followups`, test db `justus_m2_18_test`; moved to implementation.
- 2026-12-20 implementation handed back (3c768a9 U4 `withTransaction` + pooled-client error listener, 17 call sites, killed-backend tests; 2ea6292 U1 per-source rule in mappers + SQL re-check in loaders, `ingest repair-latest-actions`, QA `latest-action-drift`, 13 recorded federal pairs match; 459b4e4 U3 `federal-detail-pending` 12/24 + bare `--hydrate` on the hourly service; 3f999f1 U2 `httpUrlSchema`/`parseHttpUrl` in six mappers with `rejectedUrls`; 9f0fe7b U5 one error-code module, Name column, Playwright install in the justfile). Check green: 7,429 + 2,442 + 71, web-check and a11y-browser pass. Dev dry run: 62 Indiana drifted, 0 federal. Deviations: narrower small-screen cell padding; nested isolation config now throws; one recorded legislator link (two URLs glued) will count as `rejectedUrls: 1`; empty Indiana `source_url` stored as null. Moved to testing (tester agent).
- 2026-12-20 tester: pass with one minor (14 test files). D1: TypeScript tie-break compares UTF-16 code units while SQL uses `collate "C"` byte order, so astral vs BMP `source_key` values disagree (unreachable with ASCII `order:N` keys; determinism guard) → compare by code points/UTF-8 bytes. L1 measured: a connection lost after the body returns surfaces Drizzle's rollback error with the connection error as cause; body result lost (accepted). Observations: reflow checker splits on `\S+` so a hyphen-wrapped name would be flagged (none today); `parseHttpUrl` rejects a URL with a second `://` in its query as glued; two pending congresses render "119 / 120". Check: 7,556 passed, only the 2 intended D1 tests. Fix pass sent; then review.
- 2026-12-20 fix pass done (335546b code-point tie-break matching `collate "C"`; 5bf52de glued-URL check before `?`/`#` only; 2b9433f reflow checker breaks at hyphens; 1ebe39a congress hint wording). Check green: 7,566 + 2,449 + 71, web-check and a11y-browser pass. Moved to review (reviewer agent).
- 2026-12-20 reviewer: request changes. Major: the new pooled-client error listener silences a lost run lock: if the dedicated `withTryAdvisoryLock` connection's backend dies mid-run, Postgres releases the session lock, the run continues unlocked, and the unlock failure is swallowed → `client.once('error')` in `withTryAdvisoryLock` records the loss and the run fails with `INGEST_RUN_LOCK_LOST`; test by killing the lock backend. Minor: refused URLs on referenced people in the bills step are logged but not counted; `://` anywhere in the path counts as glued (archive links refused; note in JSDoc); nits: userinfo URLs accepted, convention-test scan gaps. Budget: hourly `--hydrate` capped by `--rate 2000` + run lock; first runs after deploy ≈ 33 min draining the backlog. Fix pass sent; then merge, schema.md edits, dev repair, operator steps for production.
- 2026-12-20 last fix pass (7814969 lost run lock → `INGEST_RUN_LOCK_LOST` via AbortSignal, unlock failures logged with `INGEST_RUN_LOCK_RELEASE_FAILED`, migrations `DB_ADVISORY_LOCK_LOST`, backend-kill tests; da28be1 bills-step rejected URLs counted; 16af236 userinfo refused, glued rule documented; 111a4d1 convention scan). Check green: 7,578 + 2,449 + 71. Accepted: after a lost lock the process fails with the code but already-finished `ingest_runs` rows may read succeeded (steps do not watch the abort signal) → follow-up on M1-16. Merged to main (--no-ff); schema.md notes applied. Dev repair: 62 Indiana changed, re-run 0; QA `latest-action-drift` and `federal-detail-pending` PASS. Production stand-in repaired likewise (numbers in the next line).
