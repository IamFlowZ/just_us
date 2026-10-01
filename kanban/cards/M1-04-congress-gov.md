---
id: M1-04
title: Congress.gov client and federal ingest
milestone: M1
status: done
depends_on: [M1-02, M1-03]
branch: card/M1-04-congress-gov
approvals:
  design:
    by: Dakota
    date: 2026-09-27
    note: "Answers inline: fetch cosponsors at discovery; Indiana-only sponsorships and positions."
  final:
    by: Dakota
    date: 2026-09-30
    note: "'ive reviewed the open branches. all look good. merge them and proceed' Squash-merged to main by the orchestrator."
created: 2026-09-26
updated: 2026-09-26
---
## Goal
Federal ingestion: Indiana's delegation for a congress; each member's sponsored and cosponsored
legislation; bill hydration (detail, actions, text versions, CRS summaries) with GovInfo text URLs;
House roll calls via `house-vote` with per-member positions; the `ingest federal` command with
`--congress`, `--since`, `--only members|bills|votes`, `--hydrate`, `--dry-run`.

## Acceptance criteria
- [ ] `ingest federal --congress 119 --only members` upserts 11 legislators with terms, districts, party, image, website; re-run changes nothing.
- [ ] `--only bills` creates bill rows for every sponsored/cosponsored item (partial rows allowed, `detail_fetched_at` null) and sponsorship rows with role and dates; `--hydrate` fills detail, actions, versions (with GovInfo `text_url`), and CRS summaries as `generator = 'crs'`.
- [ ] `--since` uses `/bill/{congress}?fromDateTime…` intersected with tracked bills plus a member re-list; default `since` = last watermark minus one day.
- [ ] `--only votes` loads House roll calls (117th+) with positions keyed by `bioguideID`; pages newest-first and stops at known, unchanged votes; falls back to Clerk XML when `house-vote` errors.
- [ ] All responses parsed with zod schemas derived from recorded fixtures; `format=json` always; pagination URLs built locally.
- [ ] Every run writes an `ingest_runs` row with counts and watermark; failures of one bill never abort the run and are counted.
- [ ] `just check` green; mappers unit-tested against fixtures; loaders integration-tested.

## Research
`docs/research/congress-gov-api.md`.

## Design
`docs/design/M1-04-congress-gov.md` (designer hand-back, 2026-09-27):
- Client: URL builders always append `format=json`; the key travels as an `X-Api-Key` header (a query key would be logged and hashed into fixture names); local limit/offset paging; zod DTOs; vote counts summed from `/members`; Clerk XML fallback.
- Pure mappers; Indiana-only people rows; GovInfo `text_url` derived with zero GovInfo calls; one `terms` row per congress (start Jan 3 of startYear, inclusive `end_on`, chained on re-election).
- Bills: re-list the 22 member lists; updated-bills feed ∩ tracked → full refresh of the bill (not `/cosponsors?fromDateTime`, which misses withdrawals); budgeted `--hydrate` queue with a text-missing tier (the feed ignores text-only updates).
- Watermark held back by failed items; votes stop at known-unchanged; advisory lock per scope; circuit breaker; exit codes.
- Schema deltas: none. Requests: M1-02 exports `upsertReferenceRows` as `upsertByNaturalKey` (R1, sent to the M1-02 fix-up implementer). New dependencies: none.
- Orchestrator note: the design worked around the upsert-overwrites-omitted-columns flaw that the M1-02 review is fixing (`managedColumns` contract); the design's loader section must be re-aligned to the new signatures before implementation.

**Open questions for Dakota** (orchestrator's recommendation in brackets):
1. Cosponsor dates on partial rows: member lists carry no cosponsorship date, so `--only bills` without `--hydrate` leaves `sponsored_on`/`is_original_cosponsor` null until hydration. Alternative: fetch `/cosponsors` for each newly discovered cosponsored bill (+~2,500 requests once for the 119th, then 10–30/day). [Fetch at discovery. The weekly digest needs the date a cosponsorship happened; the cost is ~30 minutes of quota once.]
a. yes
2. Store sponsorships and vote positions for Indiana members only, or for everyone? Indiana-only keeps tables ~20× / ~48× smaller and makes every null `legislator_id` a real resolution failure; bill/vote pages then cannot list non-Indiana names from our DB. [Indiana-only for MVP; chamber outcome lives in the vote counts. Same policy for M1-05.]
a. yes
3. Where the `upsertByNaturalKey` export lands. [Folded into the M1-02 fix-up pass.]
a. appears solved

## Coordination items from M1-05 (fold into the design re-alignment)
DST rule for the 02:30 re-check; Guilty/Not Guilty vote options; `lastSuccessfulFullPass`; a `'not-published'`
skip reason; senate.gov `SourceDataError` values; extract `ensurePartialBill` for shared use.

## Implementation log
Implementer (opus, 2026-09-27), 12 commits on `card/M1-04-congress-gov`, clean, no new deps. `common/` (errors,
watermark, item results/counts incl. restored/removed, `ingest_runs` recorder with `lastSuccessfulFullPass`,
dry-run variant and stale-run abandonment, advisory lock, session lookup, legislator lookup by identifier,
`insertBillIfAbsent` with `managedColumns: []`); `federal/` (calendar, Eastern time with the DST rule, bill types,
GovInfo text URLs, options, Congress.gov + House Clerk clients with zod schemas, pure mappers, store with
`ensurePartialBill` and dry-run writer, steps, `run-federal-ingest.ts`, fixture recorder, test helpers);
`commands/federal.ts`. Senate seam `federal/senate-step.ts`: `SenateVotesStep = (FederalVotesContext) =>
Promise<StepOutcome>` with context `{ database, http, dependencies, options }` and outcome `{ reports }`; default
stub logs "not wired (M1-08)". CLI `just ingest federal [--congress n] [--since date] [--only members|bills|votes]
[--hydrate [n|all]] [--dry-run]`; exit 0 / 1 (step failed or lock held) / 2 (usage, missing key) / 3 (some items
failed). Live requests: 117 for recording (109 Congress.gov, 8 Clerk), 131+6 exploring, 24 for a live members
run into a scratch database (matched fixtures); key never in fixtures. Tests 319 unit + 66 integration; `just
check` 2,259 green. Deviations: live house-vote list is unordered → read in full (≤ 3 requests) then walked
newest-first with the stop rule; in cosponsored lists `introducedDate` is the cosponsorship date so such partial
bills leave `introduced_on` null until hydration; cosponsor dates fetched only for new cosponsorships; nothing
exported from `index.ts` (ownership); integration tests use a throwaway database per file instead of
`useTestDatabase()` (lock timeouts); text columns reset only when `text_url` changes; identical CRS texts stored
once; hydration-queue ordering in TypeScript; `fromDateTime` `%3A`-encoded; empty delegation fails the members
step. Requests: M1-08 wires the Senate step, exports the public surface, repoints M1-05 to `common/*`; db/root:
lock timeout (M1-09); optional `just record-federal-fixtures`.

## Test report
Tester (sonnet, 2026-09-28): every acceptance criterion PASS with independently derived tests; 19 new files / 182 tests;
suite 385 → 567 (56 files); typecheck/lint clean; zero live requests. Covered: members incl. re-election chaining and
soft-delete round trip; partial bills, Indiana sponsorships, cosponsor dates at discovery, hydration incl. hjres/
sconres GovInfo URLs and CRS current-slot vs LLM; `--since` feed ∩ tracked incl. short-circuit; votes with the
unordered-list walk (mid-list new votes, changed old votes, shrinking lists), stop rule at the exact boundary, Clerk
fallback and in-place upgrade, double-transport failure; `format=json`, local pagination, key only in the header;
`ingest_runs` counts; one failing bill does not abort; Senate seam stub and throwing-step behaviour; idempotency.
Minors (pinned, no source change): `crsHtmlToMarkdown` leaves a stray space after a closing `**`/`*` and after an
empty inline tag; for unordered house-vote sessions `counts.fetched` reports the whole buffered list even when the
walk stops early. Observation: the Clerk probe treats a 30x redirect like an end-of-list 404 (silent truncation of
a backfill) — confirm intent in review.

## Review
Reviewer round 1 (opus, 2026-09-28): **REQUEST CHANGES.** 567 green, tsc/Biome clean, no key in fixtures, no new
deps, worktree clean.
1. **major** `federal/steps/bills-step.ts:195,216`: a failed refresh holds the watermark at
   `updateDateIncludingText` while the feed filters on `updateDate`; a text update that fails is never retried
   (H.R. 5103 fixture shows a 36-day gap between the two dates). Fix: hold at `utcMidnight(item.updateDate)` + test.
2. **minor** `federal/steps/house-votes-step.ts:280-286`: the unordered branch buffers the whole list but still
   stops at the stop rule, so corrections to older votes and Clerk-fallback upgrades below the stop point are never
   fetched. Fix: walk every item, count only walked ones (also fixes the tester's `fetched` minor).
3. **minor** `house-votes-step.ts:323`: the Clerk probe ends on any not-found incl. redirects (persistent redirect
   stalls every probe silently) and `unexpected-content` misses neither end the probe nor trip the breaker. Fix: end
   only on a 404 status; count redirect/unexpected-content as failed items, warn, stop.
4. **minor** `federal/store/dry-run-writer.ts:32-34`: sentinel `dry-run:congress:N` reaches uuid filters (22P02), so
   `--dry-run` fails for a congress without a session row. Fix: nil UUID as M1-05 does.
5. nit `federal/mappers/sponsorship-keys.ts:21-24`: a withdrawn-then-rejoined cosponsor gets a new key/id; key as
   `cosponsor:{bioguide}:{date}` now that discovery fetches dates.
Sound: every `managedColumns` list; discovery never overwrites hydrated bills; restored/removed reach `ingest_runs`;
failed `/cosponsors` retried next run; Clerk→house-vote upgrade keeps ids; Indiana-only; key header-only; dry run
writes nothing; abandonment only when the lock connection dies. Follow-ups: M1-08 Senate adapter details (build
deps from the seam context; call M1-05 per session newest-first; pad counts to `FederalRunCounts`; fix the stale
example in `senate-step.ts:5-10`; run under the federal lock; repoint `support/*` to `common/*`; export the index);
M1-08 QA: withdrawn items in cosponsored lists force-refresh bills every run (`federal-reader.ts:220`); new policy
item: cap how old a watermark hold can get; M1-09: clean up per-file test databases left by killed runs.

Fix pass (2026-09-28, opus; 5838a4a, 33eaa9b, 590246b, bd3c671, 9c6a9ee): failed refresh holds the watermark at
`utcMidnight(item.updateDate)` (H.R. 5103 test: 06-24 vs 07-30, re-fetched next run); unordered vote lists walked
to the end with `fetched` = items walked (ordered lists still stop early); only a 404 ends the Clerk probe, a redirect
or non-XML body is a failed roll that warns and stops; `DRY_RUN_SESSION_ID` is the nil UUID (118th dry run writes
nothing); cosponsor keys `cosponsor:{bioguide}:{date}` (`:undated` until known), sponsor keys unchanged. Three tester
tests updated for the corrected contracts. 567 → 577 green. QA notes: one failed refresh can pull the bills window
back weeks (more feed pages); Clerk-sourced or changed votes are re-fetched every run; a persistently failing old
vote pins the votes watermark; cosponsor rows loaded under old keys are replaced once with new ids. Design §4.3,
§4.5–4.7 and the key spec are superseded (addendum by the orchestrator).

Reviewer round 2 (opus, 2026-09-28): **APPROVE.** 577/577 (58 files), tsc/Biome clean (one pre-existing warning
from main), tree clean, lockfile/fixtures unchanged. All five round-1 findings fixed: hold at
`utcMidnight(item.updateDate)` (the text date only raises the base, capped by request time with the one-day overlap);
stop rule confined to the ordered branch (cost for a 1,100-vote session: 5 list pages + 0 per unchanged vote, 1 per
new/changed/Clerk-sourced vote, 2 on a `/members` miss); probe ends only on a 404 status, soft-404 HTML is a failed
roll; nil UUID cannot collide with `gen_random_uuid()` ids; cosponsor rejoin keeps the first key, `:undated` becomes
dated exactly once. No regressions in managedColumns, the partial-never-overwrites-hydrated guard, Indiana-only,
header-only key, abandonment. Nit: no test for the `:undated` → dated transition (suggested 3-run test). Follow-ups
→ M1-08 QA: `ingest_runs.removed` includes one-time re-keys; count Clerk-sourced votes (`source_updated_at is
null`) and add a backoff if non-trivial; `DRY_RUN_SESSION_ID` defined in both M1-04 and M1-05 (move to `common/`);
thrown item-class Clerk failures still continue the probe up to 1,000 times. Digest (M4): count cosponsorship events
by (bill, legislator, sponsored_on) over live rows.

## Log
- 2026-09-26 created; research done; moved to design.
- 2026-09-27 design delivered; moved to design-approval (gate 1).
- 2026-09-27 loader-contract addendum appended to the design (managedColumns; see docs/design/schema.md).
- 2026-09-27 Dakota answered the open questions inline (lines starting 'a.'); design approved (gate 1).
- 2026-09-27 M1-02/M1-03/M1-10 merged; moved to implementation on branch card/M1-04-congress-gov (test db justus_m1_04_test).
- 2026-09-27 implementation complete (385 tests green); moved to testing (sonnet).
- 2026-09-28 tester: no blocking defects (567 green); moved to review (opus).
- 2026-09-28 reviewer round 1: REQUEST CHANGES (watermark hold on the wrong date field); looped back; re-review follows.
- 2026-09-28 fix pass landed (577 green); moved to review round 2 (opus).
- 2026-09-28 reviewer round 2: APPROVE; moved to final-approval (gate 2).
- 2026-09-30 Dakota approved at gate 2; squash-merged to main; worktree removed; done.
