---
id: M1-07
title: Census geocoder, district resolution, and lookup CLI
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
`packages/geo`: geocoder client (`geographies/onelineaddress`, `layers=54,56,58`, timeout, retry),
district resolution that parses layer names by pattern and asserts `CDSESSN`, legislator lookup via
current `terms`, and the `lookup` CLI printing the five legislators with recent sponsorships and votes.

## Acceptance criteria
- [ ] The four research addresses resolve as recorded: Statehouse → CD 7 / SD 46 / HD 97; 101 W Ohio → 7/46/97; 2405 N Wells, Fort Wayne → 3/16/82; 100 N Main, Nashville → 9/44/62.
- [ ] Layer keys matching `/^(\d+)(st|nd|rd|th) Congressional Districts$/` and `/^(\d{4}) State Legislative Districts - (Upper|Lower)$/` are accepted regardless of number/year; a missing layer or `ZZZ` placeholder yields a typed `DistrictResolutionError`, never a partial result.
- [ ] No match (`addressMatches: []`) and multiple matches are typed results; the matched address is returned to the caller for confirmation and is never logged or persisted.
- [ ] Resolution returns exactly four `districts` rows (CD, US Senate statewide, SD, HD) and lookup returns their current legislators via `terms`.
- [ ] Unit tests use recorded geocoder fixtures; one opt-in live test guarded by an env flag.
- [ ] `just check` green.

## Research
`docs/research/census-geocoder-and-indiana-context.md`.

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-09-26 created; research done; moved to design.
