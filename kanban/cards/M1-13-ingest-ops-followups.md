---
id: M1-13
title: Ingest operations follow-ups from the backfill
milestone: M1
status: done
depends_on: [M1-08, M1-12]
branch: card/M1-13-ingest-ops
approvals:
  design:
    by: Dakota
    date: 2026-10-07
    note: "'approve 14 and 09, 12, 13 with recommendations'. Q1 four-wide hydration; M1-09 R1/R2 adopted (design §11); sequenced after M1-12."
  final:
    by: Dakota
    date: 2026-12-11
    note: "'approve all 3' (M2-11, M2-04, M1-13)."
created: 2026-10-02
updated: 2026-12-11
---
## Goal
Operational rough edges observed during the first real backfill (M1-08), none blocking the data.

## Acceptance criteria
- [x] Open States' per-minute 429 (10/min) is distinguished from the daily-quota stop: the client waits for the minute window instead of exiting 75 with "wait for 00:00 UTC" when Indiana commands run back to back.
- [x] Congress.gov pacing is configurable per key: the backfill key allows 20,000/h (`x-ratelimit-limit`) while the client paces 5,000/h; read the limit header or accept a `--rate` override so a full hydration takes under an hour.
- [x] Closed Senate sessions can receive a full pass on demand (`ingest federal --refresh` or `--full-pass <congress>-<session>`), complementing M1-12's QA record of expired holds.
- [x] A `just dump-production` recipe (or documented command) writes `pg_dump -Fc` of `justus_production` to `.claude/dumps/` and reminds the operator to copy it off the laptop.

- [x] QA's remediation hint for an expired Senate hold suggests a recent `--since` date (an old date also re-fetches House votes from Congress.gov) until the per-session `--refresh` exists; fix the `plan-vote-fetches.ts` JSDoc (names a non-existent `assertMenuKeepsStoredVotes`); retitle the START+20d policies test and add a seam test asserting `ifModifiedSince: null` under `--since`; round ratios up when a check fails so 0.5004% never prints as "0.500%" (M1-08 review round 2).

## Research
docs/research/backfill-2026-10.md §7.2; M1-08 review round 1.

## Design
`docs/design/M1-13-ingest-ops-followups.md` (v0.1, 2026-10-03). No schema, dependency, `packages/shared`, or exit-code
changes. Four units plus the text fixes:
- **U1 Open States minute window vs daily stop.** When the shared retries end on a 429, wait 61 s (the next server
  minute) and send once more; a second 429 is the `server-daily-quota` stop (exit 75). Timing only: no 429 body is
  on record, so the rule does not read the body (§1.4 evidence, §3.1, §4.1–4.2).
- **U2 Congress.gov pacing.** `ingest federal --rate <n/hour>` via the HttpClient hosts override; the first response's
  `x-ratelimit-limit` is checked and a `--rate` above it fails fast. Hydration runs four bills at a time (≈ 52 min at
  `--rate 15000`; sequential would be ≈ 1.8 h at any rate) — open question 1 (§3.3–3.4, §4.3–4.4).
- **U3 `ingest federal --refresh`** passes the Senate code's existing `refresh` option to every session (§3.5, §4.5).
- **U4 `just dump-production`** (§3.7): `pg_dump -Fc` through the container into `.claude/dumps/` under a UTC-timestamped
  name, written to a `.partial` first and verified with `pg_restore --list`, never overwrites, prints the restore command
  and the copy-off-laptop reminder.
- **AC5 fixes** (§3.6, §3.8): the expired-hold remedy becomes `--only votes --refresh` or `--since <yesterday>` (new
  `qa/expired-hold-remedy.ts`); the `plan-vote-fetches.ts` JSDoc names `findMenuLoss`; the START+20d policies test is
  retitled and moved, plus a seam test asserting no If-Modified-Since under `--since`; failing ratios round up.
- **Requests to M1-12** (§2.3, forwarded to the M1-12 designer 2026-10-03): R1 Open States burst 2 → 1; R2 keep Open
  States' shared 429 floor at seconds, since M1-13 waits for the minute above the shared retries (M1-12's draft §1.3/§4.3
  instead proposed a 60 s `throttleRetryFloorMs` for this host — to be reconciled before the gate); R3 M1-13 owns
  `--refresh` (M1-12 agrees); both cards edit `expiredWatermarkHolds`, whichever merges second rebases one function.
- **Requests from M1-09** (M1-09 design §1.3, received after this design was handed back): **R1** a run-level
  advisory lock `0x4a55_0106` around all of `runIndianaIngest` via `withTryAdvisoryLock` (fail fast,
  `IngestAlreadyRunningError`, exit 1, like federal; per-bill lock kept); **R2** `abandonStaleRuns(source, match)` with
  `{ scope }` exact or `{ scopePrefix: \`${string}:\` }` family matching, callers migrated, Indiana sweeping `indiana:`
  under R1. If Dakota approves M1-09 Q3, the orchestrator adds both as an addendum to this design before
  implementation; they add one exit-1 path (lock held) to `ingest indiana`.
- **Open question for Dakota:** approve hydrating four bills at a time (≈ 52 min), or drop concurrency and accept
  ≈ 1.8 h with `--rate` alone?

- **Gate 1 (Dakota, 2026-10-07): approved with recommendations.** Q1 hydrate four bills at a time (≈ 52 min at
  `--rate 15000`). M1-09's R1 (Indiana run-level advisory lock) and R2 (exact-scope stale-run abandonment) are approved
  through M1-09 Q3 and added to this design as an addendum (§11), which also amends "no exit-code change": the lock-held
  path exits 1 like `ingest federal`. Sequenced after M1-12 merges (shared Senate, QA and Indiana files; the Open States
  burst change lands in shared first): `depends_on` gains M1-12; implementation starts from the merged `main`.

## Implementation log
Implementer (2026-12-08), 24 commits on `card/M1-13-ingest-ops` from main be6a200: AC5 6e159e2, 28b2e9c, 933670c, 103a034;
U3 `--refresh` d1fadbf, f8fe06d, be9a9a0; U1 Open States minute wait then daily-quota stop exit 75 699ec38, 934ecad,
29068af; U2 `--rate`, x-ratelimit-limit check, four-wide hydration b02b493, fc2c39b, 7dee372, afd09e8, bcaaa2a, 23ea7f4;
U4 `just dump-production` 1858a87, 44df508 (tested against a throwaway `justus_dump_check_<hex>` db, removed after); §11 R2
`abandonStaleRuns` `{scope}` | `{scopePrefix}` 22d5305, 832faf2; §11 R1 Indiana run lock 0x4a55_0106,
`IngestAlreadyRunningError`, exit 1 8a4eab2, 7f61f2d. No dependencies, no lockfile or packages/shared change. Adaptations:
expired-hold remedy uses M1-12's `oldestAt`; Senate remedy text follows M1-12 §12 (`--since` clears via retriedKeys), not
the interim §1.3 wording; lock key lives in `run-indiana-ingest.ts` like the federal one; the single-process back-to-back
minute test dropped (burst 1 cannot fill a server minute); the dump recipe claims the final file with `ln` under noclobber
(never overwrites); invalid stale-run match throws `RangeError`; `assertUniqueKeys` exported for tests; pacing and
concurrency tests in new files. `just check` run 1: 2 failed | 6,645 passed (one real, `federal.test.ts` old flag list,
fixed in 23ea7f4; one redaction budget); run 2: **1 failed | 6,646 passed | 3 skipped | 2 todo**, the redaction budget
(M1-11). Lint: the two pre-existing main warnings. Trailers mixed (Fable/Opus) after a mid-pass model notice; left as is.
Merge to-dos: schema.md `ingest indiana` lock sentence (replaces the M1-09 §1.2 placeholder); CLAUDE.md `just
dump-production`; runbook: exit 75 only after the 61 s wait, backfills `--hydrate all --rate 15000`, `--refresh` is the
Senate-hold remedy, dumps via the recipe; M1-09 A2/A21/A22 met. Attack list: `forEachConcurrently` breaker/retry/rejection
ordering; the minute-window model and the second 429 → `OpenStatesRateLimitPersistedError`; dump recipe under two
concurrent runs, a crash leaving `.partial`, credentials never in output; two `ingest indiana` at once; the abandon sweep
must not reach `indiana:bills:2018ss1` for scope `indiana:bills:2018`.

Fix pass (2026-12-08): be9cab0 `dump-production` partial is `"$target.$$.partial"`, claimed exclusively under noclobber (`: >`)
before the EXIT trap is registered, `pg_dump` writes with `>|` into the claimed file; final-name refusal, `pg_restore --list`
check, `ln` claim and no-credentials output unchanged. Recipe tests 12/12 (concurrent case passed 4 times); typecheck
clean; lint the two pre-existing warnings; no throwaway `justus_dump%` databases left.

Last fix pass (2026-12-08): 5373382 `forEachConcurrently` takes a required `reportDroppedRejection(error, item)`; bills-step
logs each later rejection at error level (`{phase, key, err}`, `DROPPED_CONCURRENT_REJECTION_LOG_MESSAGE`) before the first
is rethrown unchanged; unit test with two concurrent failures; 3403508 run-lock test counts granted holds of 0x4a55_0106 in
`pg_locks` (current database only) and proves the query sees its own hold; 3c8ea0c `dump-production` checks the `ln` result
and prints its own "already exists; not overwriting" message, new collision test via a docker shim; 0483b55 nits.
Targeted: pool/bills-step 44/44, run-lock 4/4, dump recipe 13/13, nit files 75/75; typecheck clean; lint the two
pre-existing warnings. Full `just check` by the orchestrator next.

## Test report
Tester (2026-12-08, 3fdcce9, 8 files, ~60 cases): verdict back to implementation for one minor defect. Defect 1 (AC4): two
`dump-production` runs in the same UTC second share the `.partial` name; the loser's EXIT trap deletes the winner's
partial and the winner dies at `pg_restore --list`; no overwrite, no corruption, no credentials, operator reruns. Observation
(not filed, pinned): `forEachConcurrently` rethrows only the first rejection, per design. Attack list all pass: four-wide
pool (exactly-once under reversed completion, slot-2 fatal lets 1/3/4 settle, breaker trips on five transport failures);
minute window with fake timers (≥61 s wait, second 429 → `OpenStatesRateLimitPersistedError` → `server-daily-quota`, no
third round, 5xx/404 never wait, abort during wait sends nothing, key never in error or logs); dump recipe otherwise
(garbage/empty/truncated output leaves no final file, SIGKILL leaves only `.partial`, sentinel credentials never in output);
run lock (second concurrent `runIndianaCommand` exits 1 `INGEST_ALREADY_RUNNING`, no request, no `ingest_runs` row, lock
free after failure); `abandonStaleRuns` exact and prefix matching, `%`/`_` literal, malformed matches `RangeError` before
any write; `--rate` above the key limit sends exactly one request, exits 1, no watermark; ten malformed `--rate` values exit
2; `--refresh` + `--since` → since null, no retriedKeys, unconditional menu; plain `--since` and 304 runs keep the hold,
`--refresh` clears it, a failed `--refresh` deletes nothing; `--refresh` rejected with `--only members|bills`; AC5d
rounding boundaries pinned. `just check`: 3 failed | 6,706 passed | 3 skipped | 2 todo; the dump defect plus two redaction
budgets (M1-11, pass on rerun). Gaps: no live `--rate 15000` timing; concurrent Indiana runs in-process, not OS processes.
Incident: the tester ran `biome --write --unsafe` repo-wide by accident and reverted with `git checkout`; the orchestrator
verified the worktree is clean and 3fdcce9 touches only the eight new test files.

## Review
Reviewer (2026-12-08): **approve**, no blocker or major; typecheck clean, 285 targeted tests passed (35 files). Verified U1
(status-only rule, one wait, second 429 → exit 75, abort → `HttpAbortedError`, no stray HTTP paths), U2 (override scoped to
api.congress.gov, refusal check before every send, exactly-once, fatal/breaker → `stepError` so no watermark), U3
(`full-pass`, `retriedKeys` omitted, works with M1-12 §12), U4 (exclusive claim before trap, `ln` never replaces, mode 0600,
`pg_restore` inside the container, no credentials), §11 R1 (dry run takes no lock, sweep under the lock, lock-held path
exits 1 with no row), §11 R2 (`eq`/parameterised `starts_with`, `RangeError` before any statement). Findings: (1) minor,
`for-each-concurrently.ts:42` drops rejections after the first unlogged → fix now (never swallow an error); (2) minor,
`run-lock.integration.test.ts:88` release assertion cannot fail (re-entrant session locks, pooled connection) → fix now;
(3) minor, `justfile` `ln` collision prints bare "File exists" → fix now; (4) nits (duplicate shared import, long JSDoc
lines) → fix now. At merge: schema.md `ingest indiana` lock sentence (0x4a55_0106 single bigint key, dry runs take no lock,
`indiana:` family swept under it) replacing the M1-09 §1.2 placeholder; CLAUDE.md `just dump-production` (+ optional 61 s
note in the Open States row); runbook lines; M1-09 A2/A21/A22 met; operator dump-and-restore check (§8.5.1) after merge.
Follow-ups: live `--hydrate all --rate 15000` timing vs ≈52 min; two `ingest indiana` runs as separate OS processes.

## Log
- 2026-10-02 created from the M1-08 backfill and review.
- 2026-10-03 Dakota: run backlog cards in parallel with M1-14; research done (review findings); moved to design (designer agent).
- 2026-10-03 design v0.1 handed back; moved to design-approval (gate 1).
- 2026-10-03 M1-09 design requests R1 (Indiana run lock) and R2 (exact-scope stale-run abandonment) recorded for gate 1.
- 2026-10-07 gate 1 approved with recommendations; M1-09 R1/R2 added as design addendum; waits for M1-12 to merge before implementation.
- 2026-11-07 from the M1-12 review, for the rebase: `--refresh` must produce `mode.kind === 'full-pass'` with no refusal (row has `since` null, no `retriedKeys`) or it will not clear expired holds; the remedy text says holds clear by a full pass or a retry of the item, not `--since` alone; expect conflicts in `qa/evaluate-qa-checks.ts`, `senate-votes-session.ts`, `indiana/command/bills-step.ts`, `common/failure-kinds.ts`.
- 2026-12-08 M1-12 and M1-09 merged; unblocked. Queued behind M2-11 under the one-database-suite-at-a-time rule; implementer starts when M2-11's suite is done. Rebase notes on the card still apply (`--refresh` → full-pass; conflicts expected in qa/evaluate-qa-checks.ts, senate-votes-session.ts, bills-step.ts, failure-kinds.ts).
- 2026-12-08 server free (M2-04 tester done); worktree `.claude/worktrees/M1-13-ingest-ops`, test db `justus_m1_13_test`; implementer (opus) started on main 489ac46+ (M1-09, M1-12, M2-12 merged).
- 2026-12-08 implementation handed back (24 commits); moved to testing (tester agent).
- 2026-12-08 tester: one minor defect (dump recipe concurrency); fix pass sent to the implementer; then review.
- 2026-12-08 fix pass done; moved to review (reviewer agent).
- 2026-12-08 reviewer approve; findings 1–3 and nits sent to the implementer as a last fix pass; then full check and final-approval.
- 2026-12-08 last fix pass done (30 commits); orchestrator running the full check before final-approval.
- 2026-12-08 full check: first run corrupted by laptop Maintenance Sleep at 17:47 (25 files, hook timeouts, 57P01; verified in `pmset -g log`); rerun under `caffeinate -dims`: **6,712 passed, 3 skipped, 2 todo, 0 failed**. Moved to final-approval (gate 2). At merge: schema.md lock sentence, CLAUDE.md `dump-production`, runbook lines, M1-09 A2/A21/A22 closed, follow-up card for the live rate timing and OS-process lock test.
- 2026-12-11 Dakota approved; main merged into the branch (8a7cb07, no conflicts; 1,050 ingest/QA tests passed), then merged to main third (c3a5f1c, --no-ff). Orchestrator: schema.md lock sentence, CLAUDE.md `dump-production` + Open States 61 s note, backfill research addendum (exit 75, `--rate 15000`, `--refresh`, dumps, lock), M1-09 A2/A21/A22 closed, follow-up card M1-16 (live `--rate 15000` timing; two Indiana runs as separate OS processes). Operator dump-and-restore check (§8.5.1) recorded below once run.
- 2026-12-11 operator check §8.5.1 done: `just dump-production` wrote `justus_production-2026-12-11T223649Z.dump` (12.9 MB, mode 0600); restored into `justus_restore_check`; totals identical to production (bills 3,928; summaries 2,257; votes 2,280; vote_positions 61,963; legislators 162; ingest_runs 53; migrations 5); scratch database dropped. Off-laptop copy is Dakota's.
