---
id: M2-14
title: Re-resolve Indiana voters whose upstream id is not seated in the vote's chamber
milestone: M2
status: done
depends_on: [M1-06]
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-19
    note: "'consider everything approved' (2026-12-19): Q1 counts + warn log, no migration; Q2 keep M2-08's guard; Q3 Zay warn accepted as explained."
  final:
    by: Dakota
    date: 2026-12-19
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer approve with fixes, all applied."
created: 2026-12-19
updated: 2026-12-19
---
## Goal
Open States attaches Rep. Blake Johnson's person id to the voter printed "Johnson" on all 301 Indiana Senate roll calls of 2026, so Sen. Tyler Johnson (SD 14) has no recorded votes and a House member is credited with Senate positions. When an upstream voter id belongs to a legislator who holds no live term in the vote's chamber on the vote date, re-resolve by printed name within that chamber (the existing name resolver), record the override in the position's raw/notes, and add a `just qa` check that fails on chamber mismatches. Re-run on dev and the production stand-in; M2-08's unlinked-name guard then has nothing to guard.

Process: Full pipeline (small).

## Acceptance criteria
- [x] A vote position whose upstream voter has no live term in the vote's chamber on that date is re-resolved by name within the chamber, or left unresolved with the printed name, never attributed to the other chamber's member.
- [x] `just qa` gains `indiana-voter-chamber-mismatch` (fail on any live position attributed across chambers).
- [x] After a re-run on dev, Sen. Tyler Johnson has his 2026 Senate positions and Rep. Blake Johnson has no Senate positions; recorded in the card.

## Research
`docs/research/indiana-voter-chamber-mismatch.md` (2026-12-19).

M2-08 design note `docs/design/M2-08-vote-page.md` finding F6 (2026-12-11); Indiana voter resolution in `docs/design/M1-06-open-states.md`.

## Design
`docs/design/M2-14-indiana-voter-chamber-mismatch.md` (2026-12-19). Rule: an upstream id stands when its legislator held a seat in the vote's chamber on the vote date or the printed name resolves to the same person; otherwise chamber-constrained `resolveName` decides (unique seated match → `chamber-name`; else unresolved `not-seated-in-chamber`; no-terms legislators keep the id). `voter_key` unchanged; counts `positionsChamberCorrected`/`positionsChamberUnattributed`; QA `indiana-voter-chamber-mismatch`; fixture `in:2026:senate:rc:2`; no migration, no deps.

## Log
- 2026-12-19 filed from M2-08 Q2 under Dakota's blanket approval; moved to research (researcher agent).
- 2026-12-19 research handed back: upstream Open States sends Blake Johnson's person id (`current_role.org_classification = lower`) on all 301 Senate "Johnson" rows since the 2026-12-11 refresh (the Sept fixtures had Tyler's id on the Senate rows and, wrongly, on 16 House rows; both flipped); our resolver trusts any person id with no chamber check; a chamber-constrained `resolveName` agrees with stored attribution everywhere except those 301 rows and returns Tyler uniquely; `reresolvePositions` only touches `legislator_id IS NULL`, and corrected attributions change `voter_key` (removed + inserted, no counter); `vote_positions` has no raw/notes column; Zay (former member, no terms) needs a no-terms policy. Moved to design (designer agent).
- 2026-12-19 design handed back and gate 1 approved with recommendations under the blanket approval. Worktree `.claude/worktrees/M2-14-voter-chamber`, branch `card/M2-14-voter-chamber`, test db `justus_m2_14_test`; moved to implementation (implementer agent).
- 2026-12-19 implementation handed back (5 commits, last 8c3be35): `resolvePersonIdInChamber` rules a–e in `resolve-vote-positions.ts`, `slug` on directory entries, `chamber-name`/`not-seated-in-chamber`, `voter_key` rule + `chamberCorrections` in `map-vote.ts`, counts + one warn line per correction in `bills-step.ts`, QA section `voter-chamber-mismatch` (22 checks), fixture `stored-in-2026-senate-rc-2.json` recorded from dev, `chamber-correction.integration.test.ts` (fresh full: corrected 1; re-run moves Blake→Tyler with removed 1/restored 1; third run no-op; QA fail→warn). Check: 7,193 passed; two web integration files hit the 100 s lock timeout under the concurrent M2-09 suite and passed on re-run. Tester attack list: term start dates gate the rule (a database first synced after 2026-11-04 would leave Senate Johnson unresolved and fail QA broadly); chamber movers; duplicate collisions; rejected-id rows left null by re-resolution. Moved to testing (tester agent).
- 2026-12-19 tester: DEFECTS. D1 (major): the seat test uses derived term start dates, so a database first synced after the 2026 election (every term starts 2026-11-04) leaves Senate "Johnson" unresolved and fails QA on 49 of 50 positions of the fixture roll call — a production-rebuild risk. Attacks 2–7 (movers, collisions, re-resolution with no hard deletes, 3-run idempotency, slug-only log line, QA rendering, 22 checks) all pass. Check green: 7,211 passed, 2 expected-fail repros. Orchestrator chose fix (i): a legislator's earliest live term per chamber is open-ended backwards in both `heldSeatOn` and the QA SQL. Fix pass sent to the implementer; then review.
- 2026-12-19 fix pass done (c2ddf0f): `heldSeatOnWithOpenFirstTerm` ignores `start_on` of a legislator's earliest live term overall (not per chamber, so a mover's House id on a pre-move Senate vote is still rejected); QA SQL applies the same rule; `heldSeatOn` unchanged for the presiding-officer elimination; D1 repros pass; blast radius now 0 not-seated, Zay-only warn. Check green: 7,219 passed, 0 failed. Moved to review (reviewer agent).
- 2026-12-19 reviewer: approve with fixes. Major (1): on a post-election fresh sync, rule (c) can credit a mover's pre-move vote to a freshman namesake and QA cannot catch it → documented as a limitation in design §3.2a with the operator rule "never rebuild production from a fresh post-election sync; restore from a dump", follow-up card M2-17 (real term history + QA warning + grouped warn lines, finding 4). Minor (3): `voter_key` must be `name:` whenever the person-id rule rejected the id, including `duplicate-legislator` collisions → fix pass. Nit (5) plain `Error` accepted as programmer error. Design and research docs committed to main. Fix pass sent; then final check and merge.
- 2026-12-19 last fix pass (89d42da: `isPersonIdRejectedInChamber`, `name:` key whenever the id was rejected). Check: 7,204 passed; 5 web/db files lock-timed-out in parallel and passed on re-run; 2 shared timing budgets failed under load ≈ 20 (files untouched). Merged to main (--no-ff); schema.md `voter_key` and counts notes; backfill research addendum. AC3 (dev re-run) recorded below after the `--full` runs.
- 2026-12-19 dev `--full` after merge (first attempt died on an Open States connect timeout at request 1; retry ok): 935 fetched, 935 unchanged, restored 301, removed 301, positionsChamberCorrected 301, 48 bill requests; 301 warn lines (blake-johnson → tyler-johnson). QA: `indiana-voter-chamber-mismatch` WARN only (Zay, 6 positions), everything else PASS, exit 0. AC3 met. Production stand-in run started.
- 2026-12-19 production stand-in `--full`: three attempts failed on the first bills page (4 × 60 s timeouts each). Direct probe: the light query answers in 1.6 s, the include-heavy page returns 200 but streams its 3.2 MB body at ≈ 20 KB/s (1.96 MB in 90 s), so the laptop's network throughput is the cause, not Open States. Retry gated on a throughput check; ≈ 15 quota requests spent on the failures. Production still shows the pre-fix QA state (fail on 301 Johnson positions).
- 2026-12-20 production stand-in `--full` succeeded once the network recovered (05:19Z, 5.3 MB/s): 935 fetched, restored 301, removed 301, positionsChamberCorrected 301, 47 bill requests; QA: `indiana-voter-chamber-mismatch` WARN (Zay only), everything else PASS, exit 0. Both databases corrected; card complete.
