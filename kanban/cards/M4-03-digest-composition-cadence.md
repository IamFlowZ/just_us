---
id: M4-03
title: "Digest composition and cadence: everything that happened, in date order, skipped when nothing happened"
milestone: M4
status: research
depends_on: [M4-01, M4-02]
branch: null
approvals:
  design: null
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
