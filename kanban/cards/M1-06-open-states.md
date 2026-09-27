---
id: M1-06
title: Open States client and Indiana ingest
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

## Implementation log

## Test report

## Review

## Log
- 2026-09-26 created; research done; moved to design.
