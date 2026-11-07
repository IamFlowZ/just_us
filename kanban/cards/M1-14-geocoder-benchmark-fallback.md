---
id: M1-14
title: Geocoder benchmark fallback for addresses missing from TIGER Current
milestone: M1
status: done
depends_on: [M1-07]
branch: card/M1-14-geocoder-benchmark-fallback
approvals:
  design:
    by: Dakota
    date: 2026-10-03
    note: "'approve 14'. Open question resolved per the recommendation: the no-match message keeps the intersection suggestion, listed after a same-side neighbour's number, with the one-line caution."
  final:
    by: Dakota
    date: 2026-10-07
    note: "'approve 14 and 09, 12, 13 with recommendations'. Merged to main with --no-ff by the orchestrator (16f8802)."
created: 2026-10-02
updated: 2026-10-07
---
## Goal
A real Indiana residential address (recent subdivision) returned `no-match` from `just lookup`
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
without state and with "Lane"; Census2020 onelineaddress 1 match (tigerLine side L); ACS2025 vintage 0 matches (correction from the designer: `Public_AR_ACS2025` is not a benchmark and returns HTTP 400; the probe searched Current's address list under the ACS2025 vintage, so it tells us nothing new);
`geographies/coordinates` at the 2020 match with `Current_Current` → 120th CD 2 (GEOID 1802), 2026 SLDU 11
(18011), 2026 SLDL 5 (18005), St. Joseph County. docs/research/census-geocoder-and-indiana-context.md lists the
available benchmarks and vintages.

## Design
`docs/design/M1-14-geocoder-benchmark-fallback.md` (designer hand-back, 2026-10-02):
- Current first, unchanged: any Current match (incl. ambiguous or district misses) finishes the lookup, tagged
  `benchmark: 'current'`.
- Only on a Current no-match: `locations/onelineaddress` with `Public_AR_Census2020` (address + point, no districts,
  so no pre-2021 map can leak in; asking the 2020 benchmark for Current maps in one request is HTTP 400, checked live).
- Exactly one 2020 match → `geographies/coordinates` for the Current districts at that point, then M1-07's checks
  unchanged; zero 2020 matches → `no-match` listing both address lists tried; several → `ambiguous`.
- Pure plan (`districts/benchmark-cascade.ts`) + straight-line executor (`lookup/resolve-districts-for-address.ts`),
  at most three requests; the point is held as two `Secret`s inside the executor; the Census host policy already keeps
  x/y out of logs and errors.
- `DistrictResolution.benchmark`; misses carry `benchmark`/`benchmarksTried`; confirmation line
  `Census matched (2020 Census address list): …`; `--json` and the log line gain `benchmark`.
- ACS benchmarks excluded (no evidence; a third request breaks the two-request budget). No schema changes, no deps.
- Fixture: no public building was found missing from Current (IU's Musical Arts Center under its old street name
  still matches), so the fallback tests replay real Statehouse recordings from the 2020 list and the coordinates
  call with the first answer replaced by the recorded no-match body; three new recordings.
- M1-07 addendum text applied by the orchestrator.

**Open question for Dakota** (orchestrator's recommendation in brackets):
1. The no-match message lists a same-side neighbour's house number first (same census block ⇒ same districts) and
   a nearby intersection second with a one-line caution (an intersection sits on two centrelines; if either street
   is a district boundary the result can be the other side's). Keep the intersection suggestion with the caution, or
   drop it? [Keep it with the caution. It is the suggestion most likely to produce a match, and the caution is honest.]

## Implementation log
Implementer (2026-10-03; resumed after the weekly-limit interruption), 6 commits on `card/M1-14-geocoder-benchmark-fallback`,
`packages/geo` only, no new deps. census: constants, response schemas (`locations` and point-geographies), client with
the two new URL builders, 3 new fixtures (`bb05f2b5e1c3`, `df80b49ce4f0`, `77e87712af84`, the design's predicted names;
the five existing fixtures re-recorded byte-identical). districts: `benchmark-cascade.ts` (pure plan), `resolve-districts.ts`.
lookup: `resolve-districts-for-address.ts` (executor, ≤ 3 requests, point held as two `Secret`s), `lookup-legislators.ts`.
command: report rendering and run. testing: `spyOnFetch`, `currentGapFetch`, fixture addresses, recorder, harness.
Texts: `Census matched (current address list): …`; `Census matched (2020 Census address list): …` + "The current Census
address list has no match for this address. Its location comes from the 2020 list; its districts come from the current
maps."; no-match text per design §3.8; misses after a 2020 match add "Matched only in the 2020 Census address list…".
Live use: 12 requests (8 recorder, 4 canary), public buildings and the invented address only. Tests 4,821 → 4,953 (+3
canary skips). Deviations: the design's no-match text quotes the Statehouse address and corner as examples while also
saying "no miss text contains any fixture input" — text kept, leak scans exempt exactly `NO_MATCH_GUIDANCE_EXAMPLES`
and every no-match test asserts stderr equals the rendered message; `BenchmarksTried` is a non-empty tuple type;
constants `PRIMARY_GEOCODER_BENCHMARK`, `CENSUS_DISTRICT_LAYERS`, `CENSUS_RESPONSE_FORMAT`; recorder replays the file
it just recorded to check layer keys; canary gains "a Current hit makes exactly one request".

**Fix pass** (implementer, 2026-10-03; test files and `testing/` only, no source behaviour change): `9f5d408` the harness
log sink replaces each line's `time` with the frozen clock's time, regression test in
`testing/lookup-command-harness.test.ts` (37 → 0 failures with the wall clock frozen at the coordinate-shaped instant;
`9339f45` takes the digits out of the test name); `22223b5` new `withoutNoMatchGuidance` removes only the whole no-match
paragraph as the CLI prints it (built from `CASCADE_BENCHMARKS`) in the three run-lookup-command files and
`lookup-fallback-reporting.acceptance.test.ts`, `withoutGuidanceExamples` kept for rendered-text scans only, exact-equality
asserts unchanged, injected-echo test with no-match and ambiguous rows (two mutants caught); `4ac70a0` loopback test gets
the file comment and skips with a reason only on EACCES/EPERM (5-row table pins which errors skip; verified under a
seatbelt profile that denies binding); `c7bb3f2` `instanceof` narrowing replaces the cast, `replaceDistrictGeographies`
builds a new object. Tests 5,369 → 5,381 passed, 3 skipped, 2 todo. Orchestrator verification: clean tree, 13 commits,
`packages/geo` only, no residential-address strings in the diff, merge preview against `main` clean, `just check`
5,381 green, geo suite 1,101 green on a second run.

## Test report
Tester (2026-10-03), commits `8372737`, `62436bf`; test files and fixtures only. **All acceptance criteria pass.** 416
new tests + 2 `it.todo` in ten `*.acceptance.test.ts` files (resolve-districts-for-address 139, lookup-fallback-reporting
88, geocoder-fallback-client 59, fixtures 45, benchmark-cascade 23, location-data-audit 20, lookup-input-limits 18,
lookup-fallback integration 12, resolve-districts-benchmark 11, transport-error-shape 1) plus
`testing/cascade-acceptance-support.ts`. About 80 source mutants all killed. `just check` (orchestrator re-run):
5,369 passed, 3 skipped, 2 todo. One live canary run: Current hit 247–331 ms; locations + coordinates 278 ms combined.
- AC1 exact R1/R2/R3 URLs; the 2020 list is only ever asked via `locations/`; 2020-vintage geographies returned with R2
  are ignored. AC2 `benchmark` on every outcome and miss, `benchmarksTried` on no-match, confirmation line, `--json`,
  one log line. AC5 at most two extra requests, only after a Current no-match. AC7 exact approved text. Exit codes
  unchanged.
- **Privacy:** no point or address reached stdout, stderr, logs, errors or JSON in 100+ leak-scanned runs including
  hostile bodies; the stderr exemption is exactly the two Statehouse strings and its blind spot (an echo of the
  Statehouse itself) is closed by exact-equality asserts; fixtures are public buildings only, the existing five
  untouched; a static audit pins the `.reveal()` sites and that only the canary can reach the live Census.
- **Defects (no blocker or major):** (1) minor, flaky: 37 existing tests in the four run-lookup-command files scan
  `rawLog()`, whose wall-clock `time` can contain a coordinate-shaped digit run (repro: freeze Date at
  `…T07:09:39.765Z`; a few percent of `just check` runs); fix by neutralising `time` in the harness sink. (2) minor
  residual: `meta.bodySha256` of a non-JSON R2/R3 body reaches the failure log (M1-12 AC6 covers it; `it.todo`).
  (3) minor hardening: a transport whose error message embeds the URL would put the point on stderr and in the log;
  real Node 24 undici names host:port only (pinned by a loopback test); `it.todo`.
- **Gaps:** no real Current-gap building exists in fixtures (the R1→R3 pairing is synthesised); the recorder was not
  run (static audit only).
- Verdict: ready for review; fix defect 1 first. Orchestrator: defect 1 goes to the post-review fix pass; the tester
  also noted the card Goal named the diagnosis city and ZIP — scrubbed 2026-10-03.

## Review
Reviewer (2026-10-03), read-only on 8 commits. **Verdict: approve with the listed fixes** (finding 1 before merge,
finding 2 in the same pass). Privacy verdict: no path by which the point or an address reaches stdout, stderr, logs,
errors or JSON; the two residuals are theoretical. Checked and correct: exact R1/R2/R3 URLs; fallback only on a Current
no-match; at most two extra requests; `benchmark`/`benchmarksTried` on every outcome; texts identical to design §3.8;
exit codes unchanged; `.reveal()` only where §5.1 item 5 allows; layering intact; schemas drop the echoes; errors carry
paths and bounds only; redirect queries stripped; merge with `main` clean. All five implementer deviations acceptable
once the exemption is narrowed (finding 2).
1. **minor, must fix** `testing/lookup-command-harness.ts:41`: `createLogger` stamps `time` from the wall clock, not the
   harness's frozen clock, so a line written at `:39.760`–`:39.769` trips the `39.76` forbidden-string scan (1 ms in
   6,000; the flake pre-dates this branch, which adds ~10 scan sites). Fix in the sink: replace the `"time":"…"` field
   with the frozen clock's ISO time; add a regression test with `Date` frozen at `2026-10-03T07:09:39.765Z`.
2. **minor, should fix** `command/run-lookup-command.{test,acceptance.test,integration.test}.ts`:
   `withoutGuidanceExamples` runs on every stderr scan, not only no-match runs, and the Statehouse test input equals
   `NO_MATCH_EXAMPLE_ADDRESS`, so miss/failure tests without exact stderr asserts would erase an exact echo of the input
   before scanning (detection gap, not a leak). Fix: command-level scans remove the whole rendered no-match paragraph.
3. **minor** `census/transport-error-shape.acceptance.test.ts:44` opens real loopback sockets in the unit tier
   (CLAUDE.md: no I/O). Orchestrator decision: keep it as a documented exception that skips with a clear reason when
   binding is denied; it pins the host:port-only error shape the privacy argument relies on.
4. **nit** test-only `as` casts (`transport-error-shape:68`); `replaceDistrictGeographies`
   (`testing/geocoder-fixtures.ts:190`) mutates its clone.
Follow-ups: tester defect 2 (`bodySha256`) is covered by M1-12 AC6, turn the `it.todo` into a test when M1-12 lands;
tester defect 3 (query string inside a transport error message) is not in M1-12 → new backlog card M1-15; one unrelated
`just check` flake in `packages/db` `upsert-by-source-key.round2.integration.test.ts:374` (Postgres `now()` went back
88 ms) → added to M1-09.

## Log
- 2026-10-02 created from a lookup miss during Dakota's M1-08 verification.
- 2026-10-02 Dakota: start M1-14. Research complete (live diagnosis on the card); moved to design (designer agent).
- 2026-10-02 design delivered; M1-07 addendum applied; research note corrected (ACS2025 is a vintage, not a benchmark); moved to design-approval (gate 1).
- 2026-10-03 Dakota approved the design; moved to implementation on branch card/M1-14-geocoder-benchmark-fallback (test db justus_m1_14_test).
- 2026-10-03 implementation complete (4,953 green); moved to testing (tester agent).
- 2026-10-03 testing complete (416 new tests, 3 minor defects); Goal scrubbed of city/ZIP; moved to review (reviewer agent).
- 2026-10-03 review: approve with fixes (findings 1–4); fix pass handed to the implementer; M1-15 opened for tester defect 3.
- 2026-10-03 fix pass verified (5,381 green); moved to final-approval (gate 2).
- 2026-10-07 Dakota approved; merged into main with --no-ff (16f8802), main green (5,381); branch, worktree and test database removed; CLAUDE.md Census row gains the fallback.
