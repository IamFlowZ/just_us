---
id: M1-07
title: Census geocoder, district resolution, and lookup CLI
milestone: M1
status: done
depends_on: [M1-02, M1-03]
branch: card/M1-07-geocoder-lookup
approvals:
  design:
    by: Dakota
    date: 2026-09-27
    note: "Answers inline: end_on convention accepted; courthouse fixtures."
  final:
    by: Dakota
    date: 2026-09-30
    note: "'ive reviewed the open branches. all look good. merge them and proceed' Squash-merged to main by the orchestrator."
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
Implementer (opus, 2026-09-27), 6 commits on `card/M1-07-geocoder-lookup`, packages/geo only, no new deps.
Client (`address-input`, `census/geocoder-{constants,response-schema,client}`, 5 fixtures); pure resolution
(`districts/*`, `errors`, `format-ordinal`); lookup (SELECT-only, `notRemoved` on terms/sponsorships/vote_positions
and on votes in the join); command (`--json`, `--limit 0-50`; exit codes 0/1/2, 3 no-match, 4 ambiguous,
5 outside-indiana, 6 placeholder, 7 layer-missing, 8 contract, 9 reference data, 130 Ctrl-C; one stderr log line
with outcome/district codes/congressNumber/counts). Fixtures recorded once: Statehouse and 101 W Ohio 7/46/97;
Allen County Courthouse (715 S Calhoun St) 3/16/82; Brown County Courthouse (20 E Main St) 9/44/62 — courthouse
districts observed live; plus an invented no-match. Tests: 288 unit + 37 integration green; live canary passed
once. Deviations: courthouses replace the design's addresses (Nashville no longer shows a dropped directional);
`INDIANA_STATE_FIPS` local (request to db); the design's no-leak regex flags its own `legislatorCount`/`violation`
keys (allowlisted); no-write test stronger than designed; dev-only recorder prints public-building addresses on
drift. Full-suite `just check` failed only on advisory-lock hook timeouts under cross-worktree contention
(root `hookTimeout` raised to 120 s on main; M1-09).

## Test report
Tester round 1 (sonnet, 2026-09-27, commit c00686a): 11 files / 215 tests (325 → 541). All acceptance criteria PASS
independently (fixtures 7/46/97, 7/46/97, 3/16/82, 9/44/62; layer regexes any number/year; missing layer and
ZZZ/18ZZ typed; no-match/ambiguous typed; four districts incl. IN-US-SEN; five current legislators incl. `end_on`
boundaries and removed/restored terms; live canary once, no Census drift). **Privacy verdict: no leak** across
trace logs, stdout, stderr, error messages and context on every path. **Defects (all in the root justfile, none in
TS):** the `lookup` recipe spliced `{{ARGS}}` unquoted into the shell — command injection via `;` (blocker) and
backticks (blocker), `$VAR` expansion (major), silent truncation at ` #` (major), apostrophe crashing the recipe
(major). Repro file: `command/lookup-cli-quoting.acceptance.test.ts`. Orchestrator fix on main (89c828d,
cherry-picked here as a35bac3): `set positional-arguments := true` and `"$@"` in every variadic recipe. After the
fix the five injection tests pass; one "harness sanity" test still fails because it encoded the old splicing (a
whitespace-only argument used to vanish; it now reaches the CLI verbatim and yields the empty-address usage
message, still exit 2) — tester round 2 updates it.

Tester round 2 (sonnet, commit bcc05e6): whitespace-only argument now asserts exit 2 with the empty-address message
(verified live), sibling zero-argument case added; 541 green, 1 skipped; typecheck and lint clean.

## Review
Reviewer (opus, 2026-09-28): **APPROVE.** 541 green / 1 skipped; typecheck clean; lockfile matches main; `git status`
clean. **Privacy clean:** the address is revealed only in `buildGeocoderUrl`; the Census host policy has
`logQueryString: false` and `captureBodyPreview: false`; zod strips echo/coordinates/components; endpoints,
`attempts` and `cause` never carry the query string; the stdout confirmation line and `--json` `matchedAddress` are
the only documented reveals; the recorder is never imported; Ctrl-C → 130 with an address-free stderr. Correctness
verified: §4.2 check order, CDSESSN digits = key ordinal, 111th–113th accepted, 4-digit years, 18ZZ/18ZZZ caught,
zero-padded codes from the seed, IN-US-SEN always included, cycle-filtered district reads, inclusive `end_on`,
`notRemoved` on terms/sponsorships/vote_positions and the votes join, vacancies/overlaps reported, `--limit` 0–50,
exit codes 2–9/130, `"$@"` consistent across recipes. Minors → M1-11/M1-12/M1-08: no-leak harness reads logs after
redaction (proves the safety net, not the controls; build the harness logger without the hook); first Ctrl-C after
the Census answered exits 1 after the pg timeout instead of 130; the quoting test spawns `just` at unit tier (move
to integration, stub fetch); address-path tests all at 15:00Z (add a 2026-11-04T04:30Z handover case); "0–50"
hard-coded; recorder writes fixtures before checking them. Follow-ups: M1-12 drop `meta.bodySha256` from miss
context when `captureBodyPreview` is false; M1-09 export `INDIANA_STATE_FIPS`; M1-08 re-check `ingest`/`qa` through
`just` after the positional-arguments change.

## Log
- 2026-09-26 created; research done; moved to design.
- 2026-09-27 design delivered; AC fixture addresses amended; moved to design-approval (gate 1).
- 2026-09-27 Dakota answered the open questions inline (lines starting 'a.'); design approved (gate 1).
- 2026-09-27 M1-02/M1-03/M1-10 merged; moved to implementation on branch card/M1-07-geocoder-lookup (test db justus_m1_07_test).
- 2026-09-27 implementation complete (325 geo tests green); moved to testing (sonnet).
- 2026-09-27 tester round 1: TS solid, privacy clean; justfile argument splicing defects fixed by the orchestrator on main and cherry-picked; round-2 mini-pass to update the one test encoding the old behaviour.
- 2026-09-27 tester round 2 done (541 green); moved to review (opus).
- 2026-09-28 reviewer: APPROVE; moved to final-approval (gate 2).
- 2026-09-30 Dakota approved at gate 2; squash-merged to main; worktree removed; done.
