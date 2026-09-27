---
id: M1-04
title: Congress.gov client and federal ingest
milestone: M1
status: design
depends_on: [M1-02, M1-03]
branch: null
approvals:
  design: null
  final: null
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

## Implementation log

## Test report

## Review

## Log
- 2026-09-26 created; research done; moved to design.
