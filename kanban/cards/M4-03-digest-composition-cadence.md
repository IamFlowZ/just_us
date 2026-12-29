---
id: M4-03
title: "Digest composition and cadence: everything that happened, in date order, skipped when nothing happened"
milestone: M4
status: implementation
depends_on: [M4-01, M4-02]
branch: card/M4-03-digest-composition
approvals:
  design:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; shape/summaries chosen by Dakota 2026-12-28; public statements (§7.2/§7.3) and the reconvening date listed for Dakota; truncation order accepted for launch."

  final: null
created: 2026-12-28
updated: 2026-12-28
---
## Goal
Per `digest_issues` period (weekly while the General Assembly is in session, monthly otherwise, with the session
calendar as data), compose for each confirmed subscriber a plain-text-first e-mail (HTML alternative, same copy)
listing, for each of their five legislators, every action on bills they authored or cosponsored and every floor vote
they cast in the period, in date order, with the official summary excerpt where one exists and links to the site's
pages. **No ranking, no significance, no selection by topic (Dakota, 2026-12-28).** A subscriber whose five legislators
had nothing in the period gets no e-mail and a `sends` row with `skip_reason = 'nothing_happened'`. Composition is a
pure function over read models, exhaustively tested; sending is M4-02; the run is a `just-us-job` on a timer with an
`ingest_runs`-style ledger so a rerun never duplicates. Copy passes the neutrality and plain-language checks; the
methodology page explains exactly what the digest contains and when it is skipped.

## Acceptance criteria
- [ ] Pure composer with fixtures for: nothing happened; one legislator only; long weeks (size cap and "and N more on
      the site" rule, applied by count only, never by importance); redistricting mismatch (ask to re-resolve).
- [ ] Cadence derived from the session calendar; period boundaries tested across the session start and end.
- [ ] Idempotent run; skip reasons recorded; unsubscribe link in every message.

## Log
- 2026-12-28 filed from the M4 discussion. Research started.
- 2026-12-28 research done (`docs/research/M4-03-digest-composition.md`): no created_at on actions/sponsorships/positions (late data rule needed); Feb 2026 volume per legislator-week median 74 items, p90 211, max 553 → five legislators median ≈221, max 908 (10–13 KB median, 91 KB max; Gmail clips ~102 KB); legislator read model lacks action lines; seeded 2027 session 2026-11-17..04-29; a digest `ingest_runs` row would move "Data last updated"; "summary excerpt" contradicts the methodology promise never to shorten summaries. Questions for Dakota batched (shape at volume, summaries, cadence). Design waits on answers.
- 2026-12-28 Dakota decided: shape = "bills touched, votes in full" (every floor vote listed; sponsored bills with activity grouped per bill with an action count and the latest action, linking to the bill page; nothing dropped, nothing ranked); summaries link-only; orchestrator: "in session" = January reconvening to adjournment for the weekly cadence, monthly otherwise incl. federal; late data by ingestion watermark per issue (migration adds `ingested_at` where missing) with a "since last issue" catch-up; digest runs recorded in digest tables, not ingest_runs. Designer started.
- 2026-12-28 design done (`docs/design/M4-03-digest-composition.md`): Monday rule with one issue chain (weekly/monthly), watermark = oldest open transaction start, pure composer in packages/mail tagging template/fact/official text, 90 KB per part (2026 heaviest week ≈ 86 KB), `preview-digest`, migration 0008 (ingested_at backfilled 1970, session_calendar, issue watermark, sends.message_kind/truncated_sections). Gate 1 recorded; implementation waits for M4-02 and M4-01. Orchestrator: M4-01 form sentence replaced per §7.3 (to apply at M4-01 implementation); reconvening date = earlier chamber once confirmed, monthly until set.
- 2026-12-28 follow-up from M4-02 review: a dump restore can resurrect `queued` rows already mailed (double send) and undo unsubscribes; the design needs a restore procedure (reconcile against Postmark by Tag before any send after a restore).
- 2026-12-28 implementation started in parallel with M4-01 (worktree card/M4-03-digest-composition, db justus_m4_03_test); public copy and runbook steps are written last, after M4-01 merges, to avoid pin conflicts.
- 2026-12-28 interim: code done (3d0ba22 migration 0008; 8914377 shared date/truncation helpers; 75e13d1 mail/src/digest + resident-digest/preview-digest/session-calendar commands; ba796e9 units, --after-restore hold). mail 523 tests, web 3,319 green. Largest part heaviest 2026 week 70.6 KB; one two-week issue 92.8 KB → one list shortened. Copy, runbook and QUOTE_COUNT wait for M4-01 merge. Note: a restoring deploy leaves the digest timer off until the next ordinary deploy.
