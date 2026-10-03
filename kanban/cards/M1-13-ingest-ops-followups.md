---
id: M1-13
title: Ingest operations follow-ups from the backfill
milestone: M1
status: design
depends_on: [M1-08]
branch: null
approvals:
  design: null
  final: null
created: 2026-10-02
updated: 2026-10-02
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

## Implementation log

## Test report

## Review

## Log
- 2026-10-02 created from the M1-08 backfill and review.
- 2026-10-03 Dakota: run backlog cards in parallel with M1-14; research done (review findings); moved to design (designer agent).
