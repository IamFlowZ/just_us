# M2-18 research: ingest follow-ups from the read-model reviews

Card: `kanban/cards/M2-18-ingest-followups-from-read-models.md`. Date of every "verified live" item: 2026-12-20, against the DEV database `justus` (Docker `just_us_postgres`, queried with `docker exec ... psql`; no psql on host). No external source was called. `main` untouched.

## 1. Summary

- Dev holds 3,928 bills: 2,993 `congress_gov` (federal) and 935 `openstates` (state).
- Latest-action drift is real but has two different causes. Indiana: 62 of 935 bills have `latest_action_on` older than the newest live action by date; all 62 equal the action with the highest `sequence` (= upstream `order`). Federal: 0 date drift, but 2,439 of 2,993 bills differ in TEXT if "newest" means date desc then sequence desc.
- Indiana cause: `map-bill.ts:386` takes `actions.value.at(-1)` (last by upstream `order`), not the newest by date. 137 Indiana bills have actions whose `order` is not date-monotone; 62 of them end on an older-dated action.
- Federal cause: `bill-detail-mapper.ts:275-276` copies the API's `latestAction`; actions come from the separate `/actions` list with `sequence = index + 1` in API order (newest first). The stored value equals "date desc, sequence ASC" for all 2,993 bills (0 differ). A recompute rule "newest by date then highest sequence" is wrong for federal and right-ish for neither source.
- There are no removed actions on dev (0 rows with `removed_at`), so the card's original removed-action scenario (goal 2) has no live instance; only a test can show it. No bill lacks live actions.
- `detail_fetched_at` null federal bills: 0 on dev. All 2,993 were created 2026-10-01 23:21 to 2026-10-02 00:30 and first hydrated from 00:34 the same night. 7 succeeded `federal:bills:119` runs exist, all on 2026-10-01/02, none since.
- A QA check `federal-partial-bills` ALREADY exists (warn only; counts partial bills with a live Indiana sponsorship or vote). The new `federal-detail-pending` would be a second, age-based check over the same column.
- QA has no per-bill run history. "N successful runs" must be derived by counting succeeded `ingest_runs` of scope `federal:bills:<congress>` with `started_at` after `bills.created_at`.
- Stored URL schemes are clean: every value in `bills.source_url`, `legislators.website_url`/`source_url`/`image_url`, `votes.source_url`, `bill_versions.text_url` and `bill_versions.links[].url` is `https` (counts below). No `http`, no other scheme, no empty strings except 29 null/empty `image_url`.
- Ingest does not guarantee that: zod `z.url()` (zod 4.6.7) accepts `javascript:`, `data:`, `ftp:`, `mailto:`. Only `legislators.website_url` (Indiana) is filtered to http(s) (`map-person.ts:71-97`).
- Drizzle masking confirmed live: a connection killed mid-transaction surfaces as `DrizzleQueryError: Failed query: rollback`, not the original failure. The `pg` client also emitted an unhandled `error` event that crashed the process until a listener was attached.
- Web items: the three truncators are already ONE (`truncate-at-word.ts`); the two error-code wrappers still exist; Name column has no `min-width`; Chromium install is still lazy in the helper and the `a11y-browser` recipe, not in `test`.
- No dev CRS body is over the 80 KiB budget: the largest, H.R. 1, is 168,310 characters but 45.1 KiB gzip level 9 (body alone).

## 2. Findings

### Q1. `bills.latest_action_*` drift (verified live)

Columns: `bills.latest_action_on date`, `bills.latest_action_text text`. Actions: `bill_actions(bill_id, sequence int, acted_on date, acted_at timestamptz null, description, source_key, removed_at)`; unique `(bill_id, source_key)`; no index on `(bill_id, sequence)`.

Query: newest live action per bill by `acted_on desc, sequence desc`, compared with the bill row.

| source | bills | date differs | text only differs | any differs |
|---|---|---|---|---|
| openstates | 935 | 62 | 0 | 62 |
| congress_gov | 2,993 | 0 | 2,439 | 2,439 |

Alternate rule "last by `sequence` only": openstates 0 differ (the stored value is exactly max-sequence), congress_gov 2,993 differ. Rule "date desc, sequence ASC": congress_gov 0 differ. For federal, 2,443 bills have more than one live action on the newest date; in all 2,993 the stored text matches some action on the stored date.

Indiana samples (stored vs newest by date; `ms` = max live sequence):

```
HB 1001  stored 2026-02-27 "Signed by the President Pro Tempore"  newest 2026-03-04 "Signed by the Governor" (seq 24, max seq 25, 26 actions)
HB 1003  stored 2026-03-03 "Signed by the Speaker"                newest 2026-03-12 "Public Law 152"       (seq 42, max 44)
HB 1004  stored 2026-02-27 "Motion to concur filed"               newest 2026-03-04 "Public Law 74"        (seq 37, max 38)
```

Count of Indiana bills where some later `sequence` has an earlier `acted_on` than an earlier sequence: 137. The latest Indiana bills run (2026-12-20 02:45Z, scope `indiana:bills:2026`, succeeded) re-wrote these rows, so the drift is current behaviour, not stale data.

Federal sample: H.Con.Res. 107 has two actions on 2026-05-29: seq 1 "Referred to the House Committee on the Judiciary." (stored value), seq 2 "Submitted in House". Congress.gov lists newest first; `sequence` is the list index + 1, so the LOWEST sequence is the newest within a day.

Code locations (from code):
- Indiana write: `packages/ingest/src/indiana/map/map-bill.ts:385-386` (`firstAction = actions.value[0]`, `latestAction = actions.value.at(-1)`), assigned at `:404-406` (`introducedOn`, `latestActionOn`, `latestActionText`). `mapActions` (`:152-190`) sorts by upstream `order`, `sequence: action.order`, `sourceKey: order:${n}`. Note `introducedOn` uses the same first-by-order rule. Loader: `indiana/load/load-bill-bundle.ts:45-46` lists `latestActionOn`/`latestActionText` in `INDIANA_BILL_MANAGED_COLUMNS`; actions replaced as a set in the same transaction (`ACTION_MANAGED_COLUMNS`, `:56-63`).
- Federal write, hydration: `federal/mappers/bill-detail-mapper.ts:275-276` from `detail.latestAction?.actionDate` / `.text`; actions `mapActions` at `:145-166` (`sequence: index + 1`). Loader `federal/store/bill-loader.ts` `loadHydratedBill` (~`:115-190`) upserts the bill with `HYDRATED_BILL_MANAGED_COLUMNS` (includes the two columns via `PARTIAL_BILL_MANAGED_COLUMNS`, `federal-reader.ts:104-105`) then `replaceChildSet` for actions, in one transaction.
- Federal write, discovery (partial bills): `federal/mappers/member-legislation-mapper.ts:297-298` from the member list's `latestAction`.
- The two sources of truth for federal (detail `latestAction` and `/actions` list) are separate payloads fetched separately; they agree on date and on a same-day member of the set in all dev rows.
- Removal path: `replaceChildSet` (`packages/db/src/loaders/replace-child-set.ts`) marks missing children `removed_at`; neither loader recomputes the bill's denormalised columns afterwards, so a removed newest action stays on the bill row. Not observed on dev (no removed actions).

Recompute-rule facts for a designer: Indiana `sequence` is the upstream `order` and is not date-ordered in 137 bills; federal `sequence` is newest-first. `acted_at` (time) is null for all Indiana actions (`map-bill.ts` sets `actedAt: null`); federal has it only when the API gave `actionTime`. A tie within a day has no cross-source rule.

### Q2. Federal bills with `detail_fetched_at` null (verified live)

- Dev: 0 of 2,993 federal and 0 of 935 state bills have `detail_fetched_at` null.
- `bills.created_at` range (federal): 2026-10-01 23:21:26Z to 2026-10-02 00:30:15Z; `min(detail_fetched_at)` 2026-10-02 00:34:19Z. Succeeded `federal:bills:119` runs: 7 (1 on 10-01, 6 on 10-02); no later federal run on dev. So the dev data cannot show how long bills stay pending; the dev backlog was cleared in the backfill (see `docs/research/backfill-2026-10.md`).
- Budget code (`federal/steps/bills-step.ts`): phase C refreshes known-changed hydrated bills unbudgeted (`:273`); phase D hydrates "up to `--hydrate` bills" (`:306-360`): `hydrationCandidates({limit: budget + feedUpdatedPartials + alreadyRefreshed})`, then `mergeHydrationQueue` cuts at `budget` (`hydration-queue.ts:~50-70`, `merged.length >= input.budget` break; `Number.POSITIVE_INFINITY` = all). `DEFAULT_HYDRATION_BUDGET = 250` (`federal/federal-options.ts:46`); `--hydrate all` = `HYDRATE_ALL`; budget 0 skips phase D entirely (`:307`).
- Queue order (`orderHydrationCandidates`, `hydration-queue.ts:~130-150`): partial bills first (rank 0), then vote-linked, then with a tracked primary sponsor, then `latest_action_on` newest first (null last), then source id. A hydrated bill re-enters only for "text-missing" (no live version, introduced within `TEXT_MISSING_LOOKBACK_DAYS = 60`, fetched more than the re-check interval ago). So a cosponsored-only bill with an old last action sorts last and is the one a small budget starves.
- Existing QA read: `qa/sections/bills.ts` `readBillGroups` (`partial = detail_fetched_at is null`, `partial_linked` = partial with a live resolved sponsorship or live vote), type `QaBillGroup` in `qa/qa-report.ts:112-127`, check `federalPartialBills` (`qa/evaluate-qa-checks.ts:483-493`, warn when `partialLinked > 0`, expectation text already says "(run --hydrate)").
- Nothing in the report records a bill's age or how many runs it has survived. Run data available per scope: `QaScopeRuns` (latest run, `lastSucceededAt`, `watermark`, `lastFullPassAt`, etc.); `ingest_runs` has `scope`, `started_at`, `finished_at`, `status`, `counts jsonb`. Scope name: `federal:bills:<congress>` (119).
- Does a null-`detail_fetched_at` bill reach pages? Not checked here (web read models are out of this card's questions).

### Q3. URL schemes (verified live)

| column | rows by scheme |
|---|---|
| `bills.source_url` | congress_gov 2,993 https; openstates 935 https |
| `legislators.website_url` | congress_gov 11 https; openstates 187 https; 0 null |
| `legislators.source_url` | congress_gov 11 https; openstates 187 https |
| `legislators.image_url` | 169 https; 29 null/empty |
| `votes.source_url` | 2,280 https |
| `bill_versions.text_url` | 5,927 https; 1 null |
| `bill_versions.links[].url` (jsonb; keys `media_type`, `url` only) | congress_gov 12,896 https; openstates 1,774 https |

Zero `http://` and zero non-http(s) values in any of them.

Writers and guards (from code unless noted):
- `bill_versions.links` federal: `bill-detail-mapper.ts:183-186`, `url: format.url` from zod `url: z.url()` (`congress-gov/schemas/bills.ts:96`); `text_url` = `govInfoTextUrl(...)` (`:187`), built, not received.
- `bill_versions.links` Indiana: `map-bill.ts:245` `url: link.url` from DTO `links: z.array(z.object({ url: z.string(), media_type: z.string() }).loose())` (`indiana/client/dtos.ts:204`): plain string, no check. `text_url` = first PDF link (`map-bill.ts:247`), unvalidated.
- `bills.source_url`: federal `bill-detail-mapper.ts:277` (`detail.legislationUrl ?? billWebUrl(key)`; `legislationUrl: z.url().nullish()`, `schemas/bills.ts:47`) and discovery `member-legislation-mapper.ts:299,319` (`billWebUrl(key)`, built). Indiana `map-bill.ts:405`: `igaPage?.url ?? record.openstatesUrl ?? null`; `igaPage` requires an `IGA_BILL_PAGE_PREFIX` match (https IGA URL); `openstatesUrl` is `z.string()` (`dtos.ts:171`).
- `legislators`: federal `member-mapper.ts:155-158`: `imageUrl: detail.depiction?.imageUrl` (`z.url()`), `websiteUrl: detail.officialWebsiteUrl` (`z.url().nullish()`, `schemas/members.ts:60-62`), `sourceUrl` built from `MEMBER_SOURCE_URL_BASE`. Indiana `map-person.ts:164-168`: `imageUrl: emptyToNull(person.image)` (unvalidated string), `websiteUrl: chooseWebsiteUrl(links)` (IGA page else first valid http(s) via `isHttpUrl`, `:71-97`; the only existing scheme filter, also rejects glued `://`), `sourceUrl: emptyToNull(person.openstates_url)` (unvalidated).
- `votes.source_url`: federal House `house-vote-mapper.ts:121` (`sourceDataURL: z.url().nullish()`), Senate `map-roll-call-vote.ts`/`senate-votes-session.ts:537` built, Indiana `map-vote.ts:438` (`pdfUrl ?? vote.sources[0]?.url`).
- Verified live (node, repo zod 4.6.7): `z.url().safeParse` returns success for `javascript:alert(1)`, `ftp://x.y/z`, `data:text/html,hi`, `mailto:a@b.c`. So `z.url()` is not a scheme guard.
- Schema: no DB check constraint on any URL column (from `\d bills`; not checked for every table).

### Q4. Drizzle `transaction` masking (verified live + from code)

Code (`node_modules/drizzle-orm/node-postgres/session.js:179-195`):

```js
async transaction(transaction, config) {
  const isPool = ...;
  const session = isPool ? new NodePgSession(await this.client.connect(), ...) : this;
  const tx = new NodePgTransaction(this.dialect, session, this.schema);
  await tx.execute(sql`begin...`);
  try { const result = await transaction(tx); await tx.execute(sql`commit`); return result; }
  catch (error) { await tx.execute(sql`rollback`); throw error; }
  finally { if (isPool) session.client.release(); }
}
```

Two defects visible in the code: (a) `await tx.execute(rollback)` inside `catch` throws if the connection is dead, so the rollback error replaces `error`; (b) `release()` takes no argument, so a client that failed is not destroyed via `release(err)`.

Live probe (dev, pool of 2, a transaction that runs `select pg_terminate_backend(pg_backend_pid())`):

```
client error event: Connection terminated unexpectedly
caught: DrizzleQueryError undefined Failed query: rollback
params:  cause= Connection terminated unexpectedly
pool total/idle: 0 0
```

Observed: the caught error is the ROLLBACK's `DrizzleQueryError` (message `Failed query: rollback`, `code` undefined), not the statement error. Without a per-client `error` listener the same probe died with `Unhandled 'error' event ... Connection terminated unexpectedly`; `pool.on('error')` (see `client.ts` docstring) covers idle clients only, so a checked-out client that loses its connection is not covered. Pool counts after the failure were total 0, idle 0 (the broken client was not left in the pool in this run; whether a broken client can be reused when the `error` event has not yet fired was not tested).

`@just-us/db` facts: `packages/db/src/client.ts` `createDatabase` builds `pg.Pool` + `drizzle(pool, { schema })` and returns `{ db, pool, close }`; the `Database`/`DatabaseExecutor` types derive from Drizzle's `NodePgDatabase`/`PgDatabase`. Production `.transaction(` call sites (non-test): ingest 12 (`load-people` 2, `member-loader` 2, `bill-loader` 2, `load-sessions`, `load-bill-bundle`, `vote-loader`, `load-senate-vote`, `qa/collect-qa-report`), db 5 (`seed/index.ts`, three loaders in `loaders/`, `client.ts`), web 1 (`read-site-pages.ts`), plus `db/src/testing/lock-contention.ts`. Loaders pass `DatabaseExecutor` (possibly a transaction) and call `executor.transaction(...)` which Drizzle turns into a savepoint when already inside one, so a wrapper has to cover both the pool-level and the nested path. `isJustUsError` and `JustUsError` (stable `code`) live in `@just-us/shared` (`errors/just-us-error.ts`).

### Q5. Web items on main (verified from code, HEAD ff85e6d)

- Title truncators: ONE implementation remains, `packages/web/src/server/truncate-at-word.ts` (`truncateAtWord`, `TRUNCATION_MARK`), imported by `legislator-page-model.ts:46`, `vote-page/vote-heading.ts:17`, `bill-page/bill-page-model.ts:20`. Converged (commits 02bef86, 31a46b5). No other `trunc`/ellipsis helper in `packages/web/src` outside tests.
- Error-code wrappers: still TWO: `server/render-errors.ts` `withErrorCodeInRenderError` (sync; keeps `name`) and `server/static-paths-errors.ts` `withErrorCodeInMessage` (async; message `CODE: msg`, cause). 18 non-test references across both. Not converged.
- CRS body over-budget: no policy in code (`rg` for drop/limit in `server/bill-page` finds only Markdown-marker handling). Budget: `BILL_PAGE_DOCUMENT_BUDGET_KIBIBYTES = 80` (`server/page-types.ts:32`), measured as gzip level 9 of the HTML (`scripts/check-page-weight.ts`). Dev current CRS bodies (is_current, generator crs; 1,383 rows, 871 lsa): largest are H.R. 1 168,310 chars = 45.1 KiB gz (body only), H.R. 5371 129,958 chars = 35.9 KiB, two more H.R. 1 rows 29-30 KiB, rest under 8.1 KiB. 5 bodies exceed 80,000 characters; none exceeds the budget as gzip. Document total (body plus rest of page) was not measured here.
- Name column: `styles/global.css:206-208` has `.positions-table tbody th { overflow-wrap: anywhere; }` inside `@media (max-width: 30rem)`; no `min-width` anywhere on the table (`rg min-width` over `*.css/astro/vue` found none). State unchanged.
- Chromium: `justfile:261` `a11y-browser` runs `playwright install --only-shell chromium` (part of `check`); the `test` recipe (`justfile:56-85`) does no install; `testing/table-reflow-in-browser.ts` `launchChromiumInstallingIfMissing` installs lazily on first missing-browser launch (`BROWSER_INSTALL_ARGUMENTS`, timeout `INSTALL_TIMEOUT_MILLIS`). State unchanged.
- Test-database lock timeouts (card log, M2-06/M2-07): addressed by M2-19 (card exists, not read here).

### Q6. QA structure facts for the two new checks (from code)

- Check ids: `QA_CHECK_IDS` const tuple at `qa/qa-report.ts:17-40` (22 ids; report order: run health, Indiana, federal, then cross-cutting: `federal-delegation`, `federal-people-resolved`, `federal-delegation-positions`, `federal-partial-bills`, `clerk-sourced-votes`, `house-vote-tallies`, `identifier-conflicts`, `summaries-official-only`). `QaCheckId` derives from it; `QaCheckStatus` = `pass|warn|fail` (`fail` makes `just qa` exit 3).
- Evaluation: `evaluateQaChecks(report, thresholds = QA_THRESHOLDS)` (`evaluate-qa-checks.ts:553`) builds `Record<QaCheckId, () => QaCheck>` (exhaustive: a new id without an entry fails typecheck) and maps `QA_CHECK_IDS`. Helper `check(id, status, observed, expectation)`; `count()`, `listed()` (5 shown then "... and N more").
- Report shape: `QaReport` (`qa-report.ts:~355-376`) `schemaVersion: 1` (bump when the JSON shape changes incompatibly), sections `tables, sessions, roster, bills, digests, summaryProvenance, votes, unresolved, presidingOfficer, voterChamberMismatches, removals, identity, runs`. The pure evaluator reads `QaReportSections` = report minus `checks`.
- Collection: `collect-qa-report.ts` runs all `read*` functions in one `repeatable read, read only` transaction; each section is a file in `qa/sections/` returning typed rows via `selectRows(executor, sql, zodSchema)` (`sections/sql-rows.ts`).
- Rendering: `render-qa-report.ts` sections `CHECKS, TABLES, INGEST RUNS, SESSIONS, ROSTER, BILLS, DIGESTS, VOTES, ...`; `billsSection` (`:162`) prints the `QaBillGroup` columns including `partial` and `partial linked`.
- Thresholds: `qa/qa-thresholds.ts` `QA_THRESHOLDS` (`as const`; `QaThresholds` mirrors it, tests pass variations); no entry yet for run counts or drift.
- Tests that will touch a new id: `evaluate-qa-checks.test.ts`, `render-qa-report.test.ts`, `qa-checks.boundaries.acceptance.test.ts`, `qa-sections.acceptance.integration.test.ts`, `qa-differential...`, `index.process.acceptance.integration.test.ts` (lists `QA_CHECK_IDS` among exports), `commands/qa.integration.test.ts`.
- Existing partial data: `QaBillGroup.partial` and `.partialLinked` per (level, source, session, bill type); `federal-partial-bills` uses only `partialLinked`.

## 3. Gaps and risks

- No dev instance of pending federal bills or of removed actions; thresholds N and 2N cannot be calibrated from dev data. Run cadence on production is unknown (dev shows 7 federal bills runs in two days, then none).
- "N successful runs" is ambiguous: `federal:bills:<congress>` runs of any `--hydrate` budget (including budget 0 or `--since` narrow runs) all count as runs under a plain count.
- A bill's `created_at` is bumped never (rows upsert); it is the only age signal. `ingest_runs` `counts` JSON was not inspected for a "hydrated" figure.
- Federal and Indiana drift differ in kind; one recompute rule must reproduce today's federal values (2,993 bills) or change them. Changing them would alter stored text for 2,439 federal bills, and `latestAction` from the API is the official statement of the newest action. Whether to recompute federal at all is undecided.
- Indiana drift of 62 matches `HB 1001`; all 62 have `latest_action_text` that is an earlier "Signed by ..." step while `Public Law`/`Signed by the Governor` exist later by date.
- `bills_session_idx` is on `(session_id, latest_action_on desc)`; recompute changes ordering of listings that read it.
- Date-only `acted_on` (Indiana `acted_at` always null) makes same-day ties unresolvable by time.
- The Drizzle probe killed one dev backend; behaviour on a real network drop (TCP reset vs server-side terminate) was not reproduced; `pg` client `error` handling for checked-out clients is a separate hazard from the masking.
- URL validation: no stored bad values today, so a check or a mapper guard is preventive; Indiana `image_url`, `source_url`, `links[].url` and `text_url` have no guard.
- Dependency: none needed by any item found so far.

## 4. Open questions for the designer

1. Latest-action recompute: per-source rules (Indiana: max `acted_on`, tie by max `sequence`; federal: max `acted_on`, tie by min `sequence`, or keep the API's `latestAction`), or one rule plus a federal exception? Where does the recompute live: in `replaceChildSet` callers (both loaders) or one shared helper in `@just-us/db`?
2. Should the QA drift check use the same rule as the recompute, and what is its status (warn or fail) given federal differs in 2,439 text cases today?
3. Does `introducedOn` (Indiana, first-by-order) have the same order problem and belong in scope?
4. `federal-detail-pending`: N counted in successful `federal:bills:<congress>` runs since `created_at` (derived in SQL) or in days? What N? Does it replace or sit beside `federal-partial-bills`? Which bills (all partial, or only linked)?
5. URL scheme guard: at the zod boundary (new shared `httpUrl` schema replacing `z.url()`/`z.string()`), at the mappers, or a DB check constraint? Reject the item, or null the field (as `chooseWebsiteUrl` does)? Include `image_url`?
6. Transaction wrapper: wrap `createDatabase`'s `db.transaction` (including nested), or export a `runInTransaction` helper? Must it also add the per-client `error` listener and `release(err)`? Error type for a broken connection (new `JustUsError` code)?
7. Web leftovers: converge the two error-code wrappers; over-budget CRS policy (none breaches today; set a rule or leave as a build failure); Name `min-width`; move Chromium install into `test` setup or leave in `a11y-browser`.
