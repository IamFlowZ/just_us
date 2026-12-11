---
id: M2-11
title: Indiana digests ingestion
milestone: M2
status: done
depends_on: [M2-01]
branch: card/M2-11-indiana-digests
approvals:
  design:
    by: Dakota
    date: 2026-12-08
    note: "'m2-04 and m2-11 lgtm': all four recommendations. Q1 `lsa` generator; Q2 retire vanished digests; Q3 85% bar over hb/sb/hjr/sjr; Q4 latest-version digest only, IGA token requested in parallel."
  final:
    by: Dakota
    date: 2026-12-11
    note: "'approve all 3' (M2-11, M2-04, M1-13)."
created: 2026-11-07
updated: 2026-12-11
---
## Goal
Fetch the LSA digest per bill version per M2-01 and store it in `summaries` as official text (generator decision at design: extend `summary_generator` with `lsa` via migration, or reuse `human`), `input_sha256` as the dedupe key, auto-approved review status, idempotent and set-replaced like every other child.

Process: Full pipeline.

## Acceptance criteria
- [x] Every 2026 Indiana bill with a published digest has a current summary row.
- [x] QA gains a digest-coverage check.
- [x] No generated text anywhere in the pipeline.

## Research
`docs/research/indiana-lsa-digests.md` (M2-01): the digest is Open States `abstracts[]` (`note: "Digest"`), one per bill, 871 of 935 bills; already parsed by our ingest, never stored. Bulk CSV for backfill, API include for incremental. The `"None"` literal must be treated as absent.

## Design
`docs/design/M2-11-indiana-digests.md` (2026-11-15). One official digest per bill on the bill's latest version (highest
`sequence`, following the IGA print number); a changed digest or a new version writes a new row pointing at the old via
`supersedes_id`, nothing updated in place or deleted; `"None"`, blank and missing all count as no digest (the 62 `"None"`
bills are all titled `Vehicle Bill.`), retiring any current row, restored in place if the same text returns. Pure
`mapDigest` + `reconcileIndianaDigest` inside `loadBillBundle`'s transaction under the per-bill lock, on both the API path
and `--from-bulk` (an archive without `bill_abstracts.csv` leaves stored digests untouched); six digest counts in
`ingest_runs`. `input_sha256` = sha256(`lsa-digest/v1` + headline + cleaned text); headline is the bill's title. Schema:
migration 0003 adds `lsa` to `summary_generator` and a unique index `summaries_official_idx` on `(bill_version_id,
generator, input_sha256)` where `model` is null (schema.md text in §3.1 for the orchestrator). QA: `indiana-digest-coverage`
(fails on a missing current row where the source has a digest or on two current rows; warns below 85% of HB/SB/HJR/SJR)
and `summaries-official-only` (fails on any `llm`/`human` row or a row with a model). Backfill: `--from-bulk`, no API
quota; expected 871 inserted, 64 absent, coverage 697/759 (91.8%). Bulk zip case drift already handled. No new deps.
- **Open questions for Dakota** (recommendations in bold): Q1 generator `lsa` via migration vs reuse `human` → **`lsa`**.
  Q2 digest disappears upstream: retire the current row vs keep showing the last → **retire** (reversible). Q3 coverage
  check judges HB/SB/HJR/SJR, warns below 85%, simple/concurrent resolutions reported only → **yes**. Q4 accept one digest
  per bill labelled "digest of the latest version", defer per-version digests → **accept**; request an IGA API token in
  parallel.

## Implementation log
Implementer (2026-12-08): 14ca87d migration 0003 (`lsa` generator, `summaries_official_idx`); ed5448a shared
`escapeMarkdownText`; c78694e abstracts on the bill record + new live edge fixture
`v3-openstates-org-bills.e06a55659cc8.json` (one Open States request, votes trimmed, recorded with a temporary script so
no database was written); 0f1b052 `mapDigest`; 3d79ceb `reconcileIndianaDigest` in `loadBillBundle`; ac90678 six digest
counts in the run; e70d1b3 QA checks `indiana-digest-coverage`, `summaries-official-only`; d0662ea, d56b66a test updates
(migration-0002 acceptance hard-coded three journal entries; db-check-migrations test now derives the next number;
`summaries` generator is now a key column in the unique-key/conflict-update tests). No new dependencies. Deviations:
vanished digests set `is_current = false` and are restored in place (design §6; `summaries` has no `removed_at`, the
orchestrator's brief was wrong); `mapDigest` keeps the designed signature so `mapBillRecord` adds the bill identifier to
issue text; bulk-then-API digest test lives in `run-indiana-ingest.integration.test.ts`; 'identifiers' fixture matcher
narrowed to the HB 1065 page; observed 2026 coverage 91.831% (design said 91.833%, arithmetic slip); schema.md §3.1 edits
left to the orchestrator at merge. `just check` run 1: 19 failed (14 timeouts/lock waits under shared-Postgres load with
M2-04's implementer running, 5 real from adding 0003, all fixed); run 2: **3 failed | 6,622 passed | 3 skipped | 2 todo**,
the three being M1-11 timing budgets (redaction ×2, text-normalisation, 103–120 ms vs 100 ms). Implementer's attack list
for the tester: `ceded` path does not retire current lsa rows on other versions; `restored` with several current lsa rows;
QA SQL over `bills.raw.payload.abstracts` on real bulk rows; renumbering when M2-04's 0003 lands. Backfill (orchestrator,
after merge): `just db-migrate`; `just qa --json | jq -r '.sessions[] | select(.identifier=="2026") | .bulkCsvUrl'`;
`just ingest indiana --session 2026 --from-bulk <url>`; `just qa`. Expect digestsInserted 871, digestsAbsent 64; re-run
digestsUnchanged 871; coverage 697/759 (91.831%), 62 vehicle bills, resolutions 174/176; fallback `--full` (~47 requests).

Fix pass (2026-12-08): 7d9c513 ceded branch retires the bill's other current lsa rows (design §1.2 rule holds); f58bb3a mapper and
QA SQL share `DIGEST_WHITESPACE_CLASS` (JavaScript `\s` spelled out so both engines agree, includes U+00A0) with a unit
test over every code point; 2d072d1 85% boundary test (850/1000 passes, 849 warns). Both `it.fails` flipped. `just check`
run 1: 1 failed | 6,649 passed (redaction budget); run 2: 3 failed | 6,647 passed (create-logger, redaction ×2 budgets).

Last fix pass (2026-12-08): d33bcc6 `abstract-not-digest` logged at warn (bill ids only, never digest text) and counted as
`digestsUnattached` (no seventh count; a `retired` outcome still counts as retired, so a mass retirement shows in both);
digest tally moved to a pure module `command/digest-tally.ts` with unit tests on recorded HB 1065 (note changed to
`Synopsis`); 789b4f9 JSDoc nits and comment wrapping. Typecheck clean; lint only the two pre-existing main warnings;
ingest unit 2,131 passed; run-indiana-ingest integration 5 passed. No full `just check` after this pass (M2-04's tester
held the server); the orchestrator runs it before merging.

## Test report
Tester (2026-12-08, 99ca09d): 21 cases in two adversarial integration files (`reconcile-indiana-digest.adversarial`,
`indiana-digest-coverage.adversarial`); 19 pass, 2 `it.fails` pin minor defects. Verdict ready for review. Defects: (1)
`ceded` branch leaves current lsa rows on older versions current (cannot occur at launch, no llm/human rows yet); (2) QA
SQL collapses whitespace with `\s`, which misses U+00A0, so "None<NBSP>" is absent to the mapper but a digest to QA.
Gap: the 85% boundary not independently probed. Verified: restored with several current rows, None→vanish→reappear
idempotency, unique index with chains, digests stored verbatim, no SDK, no logger calls in the digest paths. `just check`:
4 failed | 6,640 passed | 2 expected fail, all four M1-11 timing budgets. Hook timeouts seen while M2-04's agent used Postgres.

## Review
Reviewer (2026-12-08): **approve**, no blocker or major. Checked: idempotency of all nine reconcile outcomes incl. None→vanish→
reappear and ceded re-runs; inserts cannot hit `summaries_official_idx` (lookup spans removed versions); bulk without
`bill_abstracts.csv` leaves digests alone; API `abstracts` is a required DTO field, so a missing include is a schema failure,
not a mass retirement; whitespace class verified over every BMP code point in both JS and Postgres, zero mismatches; six
counts cover every outcome; 85% bar strict `<`; neutrality (body is escaped normalised source, headline the official title).
118 targeted tests passed. Findings: (1) minor, `abstract-not-digest` produced but never counted or logged, so a `note`
rename upstream would retire all 871 digests with only a QA warn as signal → fix pass now; (2) minor, a `deferred` bill
(digest, no live version) is reported `sourceDigestNotCurrent` and fails QA until the next run → follow-up card; (3)–(5)
nits (JSDoc for `inserted`, `sql.raw` of a safe constant, missing JSDoc on `digestsUnchanged`, long comment lines). Merge
notes: **merge M2-11 before M2-04**; if M2-04 lands first, renaming is not enough: drizzle applies only migrations whose
journal `when` is later than the newest applied (M2-11's 1796753128587 < M2-04's 1796755008408), so bump `when`, re-point
the snapshot `prevId`, and update the tag in `migration-0003-summary-generator-lsa.test.ts`, the tag list in
`migration-0001-soft-deletes.acceptance.test.ts`, and the hard-coded `toHaveLength(4)` in `migrations.integration.test.ts:230`.
schema.md §3.1 edits are the orchestrator's (the conformance test would not flag their absence).

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-11-15 M2-01 done; moved to design (designer agent) with the corrected premise: one digest per bill from Open States, no PDF step.
- 2026-11-15 design handed back (after two sleep interruptions); moved to design-approval (gate 1).
- 2026-12-08 Dakota approved the design with every recommendation. Migration numbering: both designs generate 0003; whichever merges second is renumbered to 0004 at merge (expected: M2-04). Worktree `.claude/worktrees/M2-11-indiana-digests`, test db `justus_m2_11_test`; implementer (opus) started.
- 2026-12-08 implementation handed back (9 commits, check green bar the M1-11 flakes); moved to testing (tester agent).
- 2026-12-08 tester: ready for review, two minor defects; orchestrator sent a fix pass to the implementer (both defects + an 85% boundary unit test) before review.
- 2026-12-08 fix pass done (both defects, boundary test); moved to review (reviewer agent).
- 2026-12-08 reviewer approve; finding 1 + nits sent to the implementer as a last fix pass; finding 2 to a follow-up card at merge; then final-approval.
- 2026-12-08 last fix pass done; moved to final-approval (gate 2). At merge: full check, merge before M2-04, schema.md §3.1 edits, follow-up card for the `deferred` QA case, then backfill the dev database and the production stand-in.
- 2026-12-08 orchestrator full check on the final branch (M1-13 implementer and M2-04 reviewer sharing the machine): 3 failed | 6,653 passed | 3 skipped | 2 todo; all three redaction timing budgets (M1-11). Ready to merge on approval.
- 2026-12-11 Dakota approved; merged to main first (498c9e2, --no-ff); schema.md §3.1 edits applied (`lsa`, `summaries_official_idx`, Summaries sentence); follow-up card M2-13 filed for the `deferred` QA case. Backfill of dev and the production stand-in follows the M2-04 and M1-13 merges.
- 2026-12-11 backfill done on dev and the production stand-in. `--from-bulk` skipped all 935 bills (the archive, generated 2026-10-01, is older than the stored rows and Open States has not regenerated it), so both used `--full` (47 bill requests each): digestsInserted 871, digestsAbsent 64 on both; QA `indiana-digest-coverage` PASS 697/759 (91.831%), 62 vehicle bills, resolutions 174/176; `summaries-official-only` PASS (crs 1,386, lsa 871). Side effect of the two-month gap: 317 vote_positions re-keyed upstream and marked removed on both databases; `indiana-votes-have-positions` still passes with 0 mismatches. The idempotent re-run (digestsUnchanged 871) was not spent on live quota; it is covered by the integration tests. AC1 met.
