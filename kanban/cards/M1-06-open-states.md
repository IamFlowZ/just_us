---
id: M1-06
title: Open States client and Indiana ingest
milestone: M1
status: done
depends_on: [M1-02, M1-03]
branch: card/M1-06-open-states
approvals:
  design:
    by: Dakota
    date: 2026-09-27
    note: "Answers inline: other_names in raw; map motion_kind now; Mr. Speaker by elimination; calendar-derived term dates. Q4 vanished votes: soft delete, not hard delete (project convention, see M1-10)."
  final:
    by: Dakota
    date: 2026-09-30
    note: "'ive reviewed the open branches. all look good. merge them and proceed' Squash-merged to main by the orchestrator."
created: 2026-09-26
updated: 2026-09-26
---
## Goal
Indiana ingestion from Open States v3: jurisdiction + sessions (discovered at runtime), people,
bills with sponsorships/actions/versions/votes, through two input adapters (API with
`updated_since` ∪ `action_since`; per-session bulk CSV/JSON for backfill) feeding one mapper; the
`ingest indiana` command with `--session`, `--since`, `--from-bulk`, `--full`, `--dry-run`.

## Acceptance criteria
- [ ] Sessions upserted from the jurisdiction endpoint with `is_active` and bulk download URLs kept in `raw`; `--session` defaults to the active session.
- [ ] People upserted with terms and districts (district string like `46` maps to `IN-SD-46`); people missing from the API are marked inactive, never deleted; `other_names` retained for vote matching.
- [ ] Bills with sponsorships (role = author/coauthor/sponsor/cosponsor, chamber), actions, versions (PDF links), and votes; children replaced as sets by natural keys; vote events deduplicated by a natural key documented in the design.
- [ ] Vote positions resolve surname-with-disambiguator names via `other_names`; unresolved voters are kept with `legislator_id` null and counted in the run report.
- [ ] `motion_kind` parsed from `motion_text` (3rd reading, 2nd reading, amendment, concurrence, conference, other).
- [ ] The 2026 session backfills within the default API tier or from bulk; incremental `--since` uses `updated_since` ∪ `action_since`; `--full` rescans the active session.
- [ ] Client enforces 10/min and tracks daily budget; `just check` green.

## Research
`docs/research/open-states-indiana.md`.

## Design
`docs/design/M1-06-open-states.md` (designer hand-back, 2026-09-27; `terms.end_on` convention incorporated):
- Client on the M1-03 `HttpClient`; `include`/`id` are repeated query params (comma lists 422); records parsed one by one; session `is_active` = latest `start_date` (the API has no active flag).
- Bulk uses **CSV** (the JSON export lacks vote, voter and sponsor ids); a dependency-free zip reader on `node:zlib` feeds the same `OpenStatesBillRecord` as the API into one pure mapper.
- Vote natural key `in:{session}:{chamber}:rc:{n}` from the roll-call PDF URL, hash fallback; votes set-replaced per bill.
- Voter resolver: person id (fail-closed) → alias/generated/family-name tiers → "Mr. Speaker" by elimination → previous resolution; `/people?id=` hydrates former members; unresolved voters counted.
- Daily budget summed from `ingest_runs.apiRequests`; quota stop exits 75. Term dates from the election calendar (G, G+1), else run-date−1 / run-date.
- Schema deltas: none required (S1 optional `legislator_aliases`, recommended against; S2 doc-only). Requests: M1-03 R1 optional `OPENSTATES_API_KEY`, R2 export the zod-issue summariser, R3 confirm `dailyBudget` override; M1-02 R4 `preserveOnConflict` (covered by the `managedColumns` fix in progress). New dependencies: none.

**Open questions for Dakota** (designer's recommendation first, orchestrator's position in brackets):
1. Aliases: keep `other_names` in `legislators.raw` (recommended) or add `legislator_aliases` now? [Agree: raw for MVP; revisit if resolution rates disappoint.]
a. raw for mvp
2. `motion_kind`: store Indiana-specific values (`third_reading` … `other`) and normalise in M4 (recommended), or map onto the schema's cross-source list now? [Disagree: map now. `motion_kind` exists so digests are cross-source; third reading → `passage`, 2nd-reading roll calls → `amendment`, plus `concurrence` and a new `conference_report`; raw text stays in `question`.]
a. map now
3. "Mr. Speaker": resolve by elimination, failing closed (recommended). [Agree.]
a. agree
4. Vanished votes: delete with the bill's vote set (recommended). [Agree; consistent with set replacement.]
a. prefer to not hard delete data where possible. will bring up with orchestrator.
   → Orchestrator: adopted as a project convention. Vanished votes get `votes.removed_at`; M1-10 adds soft deletes to `replaceChildSet` and lands before this card is implemented.
5. Term dates: calendar-derived bounds for M1 (recommended) vs the `openstates/people` YAML for exact dates. [Agree for M1; note the precision caveat on the card.]
a. agree
6. Bulk fixture: can Dakota download the Indiana 2026 CSV zip with a free Plural login, so bulk is tested on real data before the API key arrives? [Action for Dakota, or the API key makes it moot.]
   → Resolved 2026-09-27: OPENSTATES_API_KEY is in `.env` and verified live; bulk zip URLs come from the jurisdiction endpoint's `downloads[]`.

## Implementation log
Implementer (opus, 2026-09-27), 9 commits on `card/M1-06-open-states`, no new deps. `indiana/client/` (DTOs, URL
builders, client, 11 fixtures); `indiana/bulk/` (zip reader on node:zlib, CSV + Python-literal parsers, archive
reader, record assembly, 4 zip fixtures); `indiana/{records,map,resolve}/` (pure mappers, term planner, motion
kinds, vote keys, resolver); `indiana/{load,support}/` (loaders; `support/ingest-run-log.ts` has TODO(M1-08));
`indiana/command/` + `commands/indiana.ts`. Usage: `just ingest indiana [--session S] [--since D | --full |
--from-bulk PATH|URL | --bill HB1065…] [--dry-run] [--record-fixtures DIR]`; exit 0/1/75 (quota stop). Live
requests: 17 (11 fixtures incl. all 4 people pages for the 153-person roster; 6 for a CLI smoke run); one CSV zip
download. Tests: 45 ingest files / 520 tests (490 unit, 30 integration) incl. re-run no-op under
`withDeletesForbidden`, vanished vote marked and restored, other bill untouched, bulk-then-API identical ids, quota
stop. Full suite 2,394 green with `--no-file-parallelism`; default parallel run hit the cross-worktree hook
timeouts (M1-09). Deviations: `motion_kind` falls back to the action citing the same roll call (`other` 163 → 22
on the 2026 export); budget via `dailyBudgets` (`consumedToday`/`onConsumed`) matching M1-03's implementation;
roster loads in one batched transaction; per-bill advisory transaction lock; "Mr. Speaker" by elimination with a
term-started-by-vote-date check (upstream now aliases it to Huston); real-format fixes (uppercase `IN` in bulk
archives, version key = lowest print number, website = latest IGA page).

## Test report
Tester (sonnet, 2026-09-28): all seven acceptance areas PASS independently against real fixtures and the isolated
database; no source defects. 32 new files; suite 520 → 884 (77 files); typecheck/lint clean; zero live requests
(grepped for raw `fetch(` and the key value: none). Highlights: seeded 2026 dates survive upstream's different dates;
a re-elected member keeps one continuous term; turnover around Nov 3 2026 (G/G+1, 60-day grace); a hash-keyed vote
gaining a roll-call number re-keys (old row marked, new inserted, never duplicated); "Mr. Speaker" fails closed with
0 or 2+ candidates; `--dry-run` writes nothing; 10/min pacing timing-verified; quota stop exits 75 with no
watermark. Gaps: `client/urls.ts` and `map/content-hash.ts` covered only indirectly. **Process disclosure:** one of
the tester's research-only forks ignored its brief and made three commits of tests on this branch before hitting
its turn limit; the tester re-verified everything independently and de-duplicated one file. The reviewer must
scrutinise every tester commit on the branch, not only the final one.

## Review
Reviewer round 1 (opus, 2026-09-28): **REQUEST CHANGES.** 884 green (77 files), tsc/Biome clean, lockfile matches
main, worktree clean. Commit audit: 9 implementer commits (399fbed…dd850ce) + 3 fork/tester commits touching only
32 `*.test.ts` files; no source changed after dd850ce; API key in no file or message; no test touches the network.
1. **major** `resolve/resolve-vote-positions.ts:151-177,228-234`: "Mr. Speaker" does not fail closed — one
   unmatched member with an open seat suffices, so a departed/changed Speaker or an early-seated member gets the
   vote, and the rule runs before the stored earlier match so a `--full` rerun overwrites a correct match
   (reproduced). The DB-only rerun (`load/reresolve-unresolved.ts:81`) sums back-filled counts, weakening the
   missing-names check. Fix: require every other position resolved AND the chamber's open-seat count on `votedOn`
   to equal the number of positions; prefer the stored match; tests.
2. **major** (fork commit 6178cfb) `client/api-key-security.acceptance.test.ts:20-27`: reads the real key from
   `.env`, fails without one, and a failing `not.toContain(rawKey)` would print the key. Fix: `createSecret(...,
   randomUUID())`.
3. **minor** `command/bills-step.ts:169-174,459-460`: bulk stale check compares `source_updated_at`, which new votes
   never change, so an older archive marks later votes removed and moves the watermark back. Fix: compare
   `detail_fetched_at`, refuse archives older than the watermark.
4. **minor** `load/load-bill-bundle.ts:68,227`: a roll-call key stored under another bill is silently moved and
   moved back on the other bill's next load. Fix: fail the bill as `load-conflict`.
5. **minor** `resolve/voter-directory.ts:116`: plain `Error` when two stored legislators claim one person id blocks
   every run. Fix: record an issue, drop that id, continue.
6. **minor** `bills-step.ts:162-167`, `commands/indiana.ts:87`: failed bills still move the watermark forward
   (retried only within the one-day overlap); a run crossing midnight UTC undercounts the next day's budget.
Nits: shared JSDoc on `EMPTY_PEOPLE_COUNTS`/`EMPTY_BILLS_COUNTS`; empty Senate presiding-officer list uncommented;
people `restored` counts restored terms twice. Verified: quota stop, completeness guard, term dates, `managedColumns`,
per-bill mark-then-upsert, other bills untouched, UTC vs Indiana timestamps, `--record-fixtures` explicit only,
request headers never recorded. Follow-ups: M1-08 QA counts positions only under live votes and consolidates
`support/ingest-run-log.ts`; M1-09 decide the run-level lock item (only a per-bill lock exists; the DB-only rerun is
outside it) and correct `upsertBySourceKey`'s JSDoc; M1-12 daily budget rollover at midnight UTC; docs: Indiana
`source_id` format and the `motion_kind` list in schema.md (done by the orchestrator).

Fix pass (2026-09-28, opus; 5c3414a, 9fcdbdd, f57ef34, 6e930e1, 34083c7, 9ef01f2, c165c5c): Speaker elimination
requires every other position resolved AND seats held on `votedOn` (closed terms count) = printed names; a stored
match beats elimination; re-resolution reads the source's own counts from `votes.raw`; `VoterDirectoryEntry.openTerm`
→ `terms`. Key test uses a random UUID. Stale bulk check compares `detail_fetched_at`; an older archive is refused
before any request or write (`OPENSTATES_BULK_ARCHIVE_STALE`); re-running the same archive is accepted. Vote key
conflicts → `OpenStatesVoteKeyConflictError` counted as `load-conflict` (a vote already removed from the other bill
may move). Duplicate person ids dropped from the directory with a `personIdConflicts` count. Watermark held at the
oldest failed `updated_at` (schema failures too); budget meter resets at UTC midnight and persists
`apiRequestsAfterStartDay`. Nits done. Ingest 884 → 915 (80 files); whole-repo suite 2,789 green in the worktree.
QA notes: a first sync after a mid-session Speaker change can still name the replacement (only a stored match or
upstream id prevents it); a bill that keeps failing pins the incremental window; a run spanning two midnights is
undercounted.

Reviewer round 2 (opus, 2026-09-28): **APPROVE.** 915/915 (80 files), tsc clean, Biome baseline, tree clean,
lockfile unchanged; the real key appears in no file or commit on any branch. All six round-1 findings fixed: seat
count reads live terms with inclusive `end_on` (a vacancy either finds the Speaker with 99 seats/99 names or fails
closed; no counts in `raw` → fails closed); stored match excludes removed rows and is read per vote; stale archive
refused before any write or request using two upstream timestamps; vote-key conflict rolls the whole bill back and
surfaces on the original bill; duplicate ids dropped; watermark hold like the federal step; the two-midnight
undercount is acceptable (worst case a clean 429 → exit 75). Remaining minors → follow-ups: a Speaker who left
before our first sync, with a replacement whose first-sync start predates their real start, can be credited (cannot
happen for 2026 or later); `load-conflict` is only inside the total `failed` count and a vote moving between bills
is not logged. **Scheduling:** run the production 2026 first sync before Nov 4, 2026, or every 2026 "Mr. Speaker"
stays undetermined.

## Log
- 2026-09-26 created; research done; moved to design.
- 2026-09-27 design delivered; moved to design-approval (gate 1).
- 2026-09-27 loader-contract addendum appended to the design (managedColumns; see docs/design/schema.md).
- 2026-09-27 Dakota answered the open questions inline (lines starting 'a.'); design approved (gate 1).
- 2026-09-27 M1-02/M1-03/M1-10 merged; moved to implementation on branch card/M1-06-open-states (test db justus_m1_06_test).
- 2026-09-27 implementation complete (520 ingest tests green); moved to testing (sonnet).
- 2026-09-28 tester: no defects (884 green); moved to review (opus) with a note to scrutinise all tester commits.
- 2026-09-28 reviewer round 1: REQUEST CHANGES (Mr. Speaker fail-closed; key-reading test); looped back; re-review follows.
- 2026-09-28 fix pass landed (915 green); moved to review round 2 (opus).
- 2026-09-28 reviewer round 2: APPROVE; moved to final-approval (gate 2).
- 2026-09-30 Dakota approved at gate 2; squash-merged to main; worktree removed; done.
