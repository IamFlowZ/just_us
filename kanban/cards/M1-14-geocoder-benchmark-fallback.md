---
id: M1-14
title: Geocoder benchmark fallback for addresses missing from TIGER Current
milestone: M1
status: design
depends_on: [M1-07]
branch: null
approvals:
  design: null
  final: null
created: 2026-10-02
updated: 2026-10-02
---
## Goal
A real Granger, IN (St. Joseph County, ZIP 46530) residential address returned `no-match` from `just lookup`
although it is a valid, established address. Diagnosis (2026-10-02): the street has no address range at all in
the Census `Public_AR_Current` benchmark (even the bare street name misses, as do neighbouring house numbers),
while `Public_AR_Census2020` matches the house exactly. The 2020 benchmark's own district layers predate
Indiana's 2021 redistricting, so they cannot be used directly, but feeding its matched coordinates to the
`geographies/coordinates` endpoint with the Current vintage yields the correct current districts
(CD 2 / SD 11 / HD 5 for that case). Add this cascade to `packages/geo` so TIGER address-range gaps do not
turn residents away. No address, coordinates, or ZIP from the diagnosis may appear in code, fixtures, or docs;
the case is described only at this level of generality.

## Acceptance criteria
- [ ] Resolution order: `Public_AR_Current` onelineaddress → on `no-match`, `Public_AR_Census2020` (and, if the design justifies it, the ACS benchmarks) for the address match ONLY → `geographies/coordinates` with `Current_Current` and `layers=54,56,58` at the matched point. Geographies from any non-Current vintage are never used for districts.
- [ ] `DistrictResolution` carries a `benchmark` field (`current` | `census2020` | …) and the CLI/JSON report it; the stdout confirmation line says which benchmark matched so a resident can judge the match.
- [ ] Privacy guarantees of M1-07 hold on the new path: coordinates stay inside the resolver, never logged or persisted, never in error context; the logger emits only `outcome` and `benchmark`.
- [ ] Unit tests on recorded fixtures: a Current miss that the 2020 benchmark resolves (use a PUBLIC building whose Current range is missing if one can be found; otherwise synthesise the fixture pair from the public-building fixtures); a miss on every benchmark; a 2020 match whose coordinates fall outside Indiana; a 2020 match with a `ZZZ` placeholder in the Current vintage.
- [ ] Rate and latency budget: the fallback adds at most two requests (~0.6 s) and only on a miss.
- [ ] Production signal: count `benchmark = census2020` outcomes (no address) so M2 can size how often TIGER Current is the problem; QA shows the count if lookups are ever persisted (they are not in M1).
- [ ] The no-match message suggests the two things that actually help: re-entering with the state and ZIP, and trying a nearby intersection or a neighbour's number; it stops suggesting "very new addresses" as the likely cause when the 2020 benchmark also misses.

## Research
Verified live 2026-10-02 against the Census geocoder: Current onelineaddress 0 matches for the street with and
without state and with "Lane"; Census2020 onelineaddress 1 match (tigerLine side L); ACS2025 0 matches;
`geographies/coordinates` at the 2020 match with `Current_Current` → 120th CD 2 (GEOID 1802), 2026 SLDU 11
(18011), 2026 SLDL 5 (18005), St. Joseph County. docs/research/census-geocoder-and-indiana-context.md lists the
available benchmarks and vintages.

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-10-02 created from a lookup miss during Dakota's M1-08 verification.
- 2026-10-02 Dakota: start M1-14. Research complete (live diagnosis on the card); moved to design (designer agent).
