---
id: M2-18
title: Ingest follow-ups from the read-model review
milestone: M2
status: design
depends_on: [M2-05]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-19
updated: 2026-12-19
---
## Goal
Three ingest-side gaps the M2-05 review exposed: (1) federal bills discovered but left without a detail fetch for several runs (budget cuts) are invisible to QA; add a check that warns when a bill has `detail_fetched_at` null past N successful runs and fails past 2N. (2) `bills.latest_action_text` is denormalised at ingest and can still show an action later marked removed; recompute it from live actions when the action set is replaced. (3) Drizzle's `transaction` wrapper masks the original error and releases a broken client without an error on a mid-transaction connection failure; wrap it once in `@just-us/db` so every caller gets the real error.

Process: Full pipeline (small).

## Acceptance criteria
- [ ] QA gains `federal-detail-pending` with the warn/fail thresholds and a remediation hint (`--hydrate`).
- [ ] After an action is marked removed, the bill's `latest_action_text`/date reflect the newest live action; an integration test proves it.
- [ ] A simulated connection error inside a transaction surfaces the original error code and message; test covers it.

## Research
`docs/research/ingest-followups-from-read-models.md` (2026-12-20).

M2-05 review 2026-12-19 (findings 1, 3 and follow-ups).

## Log
- 2026-12-19 filed from the M2-05 review.
- 2026-12-20 added from the M2-07 review: (4) QA check for `bills.latest_action_*` drifting from the live actions table (62 Indiana bills on dev); (5) URL-scheme validation for `bill_versions.links` and `legislators.website_url`/`source_url` at ingest (only http/https stored); (6) web: converge the three title truncators and the two error-code wrappers; decide the policy for a CRS body over the 80 KiB bill budget. Also from M2-06/M2-07: web build suites hold the shared test-database lock long enough to time out siblings under load; consider a per-suite throwaway database for build tests.
- 2026-12-20 added from the M2-08 review: Name column breaks mid-word at 320 px (`overflow-wrap: anywhere`); give it a `min-width` or wrap the other columns first. Consider installing Chromium in the `test` recipe's setup rather than lazily in the reflow helper.
- 2026-12-20 moved to research (researcher agent) under the blanket approval: the data-quality items (latest-action drift, unfetched federal bills, URL schemes at ingest) affect what launch pages show.
- 2026-12-20 research handed back. Latest-action drift has two causes: Indiana `map-bill.ts:385-386` takes `actions.at(-1)` by upstream order (137 bills not date-ordered, 62 end on an older date); federal copies the API's `latestAction` and sequence is newest-first, so the recompute rule must be per source ("date desc, sequence asc" matches all 2,993 federal rows; "newest then highest sequence" would rewrite 2,439). 0 removed actions and 0 unfetched federal bills on dev (`federal-partial-bills` warn check already exists; hydration budget 250 in `hydration-queue.ts`). All stored URLs are https, but zod 4 `z.url()` accepts `javascript:`/`data:`; Indiana link fields are bare strings. Drizzle masking confirmed live (`Failed query: rollback`); 18 `.transaction(` sites, nested savepoints. Web: truncators already one; two error-code wrappers; no Name `min-width`; Chromium lazy; no CRS body breaches 80 KiB. Moved to design (designer agent).
