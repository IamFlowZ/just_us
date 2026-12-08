---
id: M1-13
title: Ingest operations follow-ups from the backfill
milestone: M1
status: implementation
depends_on: [M1-08, M1-12]
branch: card/M1-13-ingest-ops
approvals:
  design:
    by: Dakota
    date: 2026-10-07
    note: "'approve 14 and 09, 12, 13 with recommendations'. Q1 four-wide hydration; M1-09 R1/R2 adopted (design §11); sequenced after M1-12."
  final: null
created: 2026-10-02
updated: 2026-12-08
---
## Goal
Operational rough edges observed during the first real backfill (M1-08), none blocking the data.

## Acceptance criteria
- [ ] Open States' per-minute 429 (10/min) is distinguished from the daily-quota stop: the client waits for the minute window instead of exiting 75 with "wait for 00:00 UTC" when Indiana commands run back to back.
- [ ] Congress.gov pacing is configurable per key: the backfill key allows 20,000/h (`x-ratelimit-limit`) while the client paces 5,000/h; read the limit header or accept a `--rate` override so a full hydration takes under an hour.
- [ ] Closed Senate sessions can receive a full pass on demand (`ingest federal --refresh` or `--full-pass <congress>-<session>`), complementing M1-12's QA record of expired holds.
- [ ] A `just dump-production` recipe (or documented command) writes `pg_dump -Fc` of `justus_production` to `.claude/dumps/` and reminds the operator to copy it off the laptop.

- [ ] QA's remediation hint for an expired Senate hold suggests a recent `--since` date (an old date also re-fetches House votes from Congress.gov) until the per-session `--refresh` exists; fix the `plan-vote-fetches.ts` JSDoc (names a non-existent `assertMenuKeepsStoredVotes`); retitle the START+20d policies test and add a seam test asserting `ifModifiedSince: null` under `--since`; round ratios up when a check fails so 0.5004% never prints as "0.500%" (M1-08 review round 2).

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

## Test report

## Review

## Log
- 2026-10-02 created from the M1-08 backfill and review.
- 2026-10-03 Dakota: run backlog cards in parallel with M1-14; research done (review findings); moved to design (designer agent).
- 2026-10-03 design v0.1 handed back; moved to design-approval (gate 1).
- 2026-10-03 M1-09 design requests R1 (Indiana run lock) and R2 (exact-scope stale-run abandonment) recorded for gate 1.
- 2026-10-07 gate 1 approved with recommendations; M1-09 R1/R2 added as design addendum; waits for M1-12 to merge before implementation.
- 2026-11-07 from the M1-12 review, for the rebase: `--refresh` must produce `mode.kind === 'full-pass'` with no refusal (row has `since` null, no `retriedKeys`) or it will not clear expired holds; the remedy text says holds clear by a full pass or a retry of the item, not `--since` alone; expect conflicts in `qa/evaluate-qa-checks.ts`, `senate-votes-session.ts`, `indiana/command/bills-step.ts`, `common/failure-kinds.ts`.
- 2026-12-08 M1-12 and M1-09 merged; unblocked. Queued behind M2-11 under the one-database-suite-at-a-time rule; implementer starts when M2-11's suite is done. Rebase notes on the card still apply (`--refresh` → full-pass; conflicts expected in qa/evaluate-qa-checks.ts, senate-votes-session.ts, bills-step.ts, failure-kinds.ts).
- 2026-12-08 server free (M2-04 tester done); worktree `.claude/worktrees/M1-13-ingest-ops`, test db `justus_m1_13_test`; implementer (opus) started on main 489ac46+ (M1-09, M1-12, M2-12 merged).
