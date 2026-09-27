---
id: M1-07
title: Census geocoder, district resolution, and lookup CLI
milestone: M1
status: implementation
depends_on: [M1-02, M1-03]
branch: card/M1-07-geocoder-lookup
approvals:
  design:
    by: Dakota
    date: 2026-09-27
    note: "Answers inline: end_on convention accepted; courthouse fixtures."
  final: null
created: 2026-09-26
updated: 2026-09-26
---
## Goal
`packages/geo`: geocoder client (`geographies/onelineaddress`, `layers=54,56,58`, timeout, retry),
district resolution that parses layer names by pattern and asserts `CDSESSN`, legislator lookup via
current `terms`, and the `lookup` CLI printing the five legislators with recent sponsorships and votes.

## Acceptance criteria
- [ ] Four public-building addresses resolve as recorded in committed fixtures: Statehouse (200 W Washington St, Indianapolis) → CD 7 / SD 46 / HD 97; 101 W Ohio St, Indianapolis → 7/46/97; the Allen County Courthouse (Fort Wayne) and the Brown County Courthouse (Nashville) with districts verified live at recording time. Fixtures never contain a residence.
- [ ] Layer keys matching `/^(\d+)(st|nd|rd|th) Congressional Districts$/` and `/^(\d{4}) State Legislative Districts - (Upper|Lower)$/` are accepted regardless of number/year; a missing layer or `ZZZ` placeholder yields a typed `DistrictResolutionError`, never a partial result.
- [ ] No match (`addressMatches: []`) and multiple matches are typed results; the matched address is returned to the caller for confirmation and is never logged or persisted.
- [ ] Resolution returns exactly four `districts` rows (CD, US Senate statewide, SD, HD) and lookup returns their current legislators via `terms`.
- [ ] Unit tests use recorded geocoder fixtures; one opt-in live test guarded by an env flag.
- [ ] `just check` green.

## Research
`docs/research/census-geocoder-and-indiana-context.md`.

## Design
`docs/design/M1-07-geocoder-lookup.md` (designer hand-back, 2026-09-27):
- Client: `geocodeAddress(http, AddressInput)` makes one GET via M1-03 `getJson`; the zod schema wraps `matchedAddress` in a `Secret`, strips the input echo, coordinates and components, tolerates unknown layers/fields.
- Resolution (pure): `resolveDistricts` → `Result<DistrictResolution, ResolutionMiss>`; misses `no-match`, `ambiguous(count)`, `outside-indiana`, `layer-missing`, `placeholder-district`; CDSESSN mismatch or impossible GEOID throws `CensusGeographyContractError`. Codes come from M1-02 seed rows.
- Lookup: `lookupLegislatorsForAddress` / `lookupLegislatorsForDistricts(codes)` → four district rows (code + cycle, GEOID cross-check) and current terms; vacancies/overlaps reported, never hidden.
- CLI: `--json`, `--limit`; exit codes 3–7 per miss, 8 contract, 9 reference data, 2 usage; logs carry outcome, district codes and counts, never the address or a hash of it.
- Tests: recorded fixtures for public-building addresses, synthetic layer-drift cases, a no-leak test, a no-write snapshot, one `LIVE_GEOCODER_TESTS=1` canary.
- Requests to M1-03: R1 no body previews for the Census host; R2 `createLogger({ stream: 'stderr' })`; R3 `Secret` docs cover resident input; R4 optional API keys. Requests elsewhere: M1-02 exports `INDIANA_STATE_FIPS`; justfile `lookup` recipe prefixed with `@` (done by orchestrator 2026-09-27).

**Open questions for Dakota** (orchestrator's position in brackets):
1. `terms.end_on` = inclusive last day in office; ingest writes e.g. 2027-01-02 for a successor starting 2027-01-03. [Adopted as the project convention and written into docs/design/schema.md; M1-04/M1-06 designers notified. Object if you disagree.]
a. no objection
2. Fixture addresses: swap the Fort Wayne and Nashville street addresses for the county courthouses so no residence is ever committed. [Adopted; AC amended above.]

## Implementation log

## Test report

## Review

## Log
- 2026-09-26 created; research done; moved to design.
- 2026-09-27 design delivered; AC fixture addresses amended; moved to design-approval (gate 1).
- 2026-09-27 Dakota answered the open questions inline (lines starting 'a.'); design approved (gate 1).
- 2026-09-27 M1-02/M1-03/M1-10 merged; moved to implementation on branch card/M1-07-geocoder-lookup (test db justus_m1_07_test).
