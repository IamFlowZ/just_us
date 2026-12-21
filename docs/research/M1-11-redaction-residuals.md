# M1-11 research: redaction residuals, false positives, location keys, geo harness, fuzz options

Researched 2026-12-21 on `main` (HEAD 7273cc2). All scripts were run with
`node --conditions=development --import tsx` against the real exports of
`packages/shared/src/logging/redaction.ts` from a throwaway file (deleted afterwards; nothing under
`packages/` was changed). Test inputs are invented or public-building addresses. No network calls.

## 1. Summary

- Of the seven residual forms on the card, **all seven are confirmed uncaught** as stated, except that the
  escaped-line-break case is only partly uncaught (the street goes, the tail stays) and "cities over three
  words" leaks only the words past the third, not the whole tail (section 2.1).
- Percent-encoding is decoded for **two** rounds (`MAX_NORMALISATION_ROUNDS = 2`,
  `text-normalisation.ts:45`); triple encoding passes untouched.
- A lowercase untyped street is caught only when the state is capitalised **and** a ZIP follows
  (`1600 pennsylvania, Washington, DC 20500` is caught; with `dc` lowercase it is not).
- False positives on the dev DB (`justus`, 3,928 bills): the bare `title` column alters **6** (all genuinely
  address-bearing, post-office or route text); the display form `"<identifier> <title>"` alters **18**, of
  which **12 are real false positives** (0.31%): "Main Street ..." bill names (7) and "Dr." honorifics (5).
  `official_title` (76 rows) and `latest_action_text` alter 0.
- Location-key rule: none of `zip5`, `zip4`, `zipPlus4`, `residentZip`, `postal`, `userLat`, `homeLng` is
  matched today; `zipCode`, `postalCode`, `userLatitude`, `homeLongitude`, `lat_lng` are.
- geo's no-leak harness (`packages/geo/src/testing/lookup-command-harness.ts:51-59`) builds its logger with
  `createLogger({ destination })`, so lines are read **after** the redaction hook; `createLogger` has no
  option to omit the hook.
- Of the geo sub-items: the 04:30Z handover case **already exists**; the other four are **not done**
  (Ctrl-C after Census answered, quoting test tier, `MAX_RECENT_ACTIVITY_LIMIT` in messages, fixtures to a
  temp dir).
- `fast-check` and any other property-testing or seeded-RNG library are **absent** from `package-lock.json`.
  A deterministic LCG generator already exists in `text-normalisation.test.ts:56`.

## 2. Findings

### 2.1 Which residual forms are caught today (verified live: script run 2026-12-21)

`scrubStreetAddresses(text)` output; "UNCHANGED" means the whole input passed through.

| Residual on card | Input (invented) | Output | Caught? |
|---|---|---|---|
| lowercase typeless | `lives at 1600 pennsylvania, washington, dc 20500 ok` | unchanged | no |
| lowercase typeless | `address was 1600 pennsylvania washington dc` | unchanged | no |
| lowercase typeless | `failed for 350 fifth, new york, ny 10118` | unchanged | no |
| typeless, lowercase street, capitalised state + ZIP | `1600 pennsylvania, Washington, DC 20500` | `[redacted-address]` | yes |
| typeless, lowercase street, ZIP only | `1600 pennsylvania 20500` | unchanged | no |
| typeless, capitalised street, no ZIP | `1600 Pennsylvania, Washington, DC` | unchanged | no (by design: needs state+ZIP) |
| lowercase Run, no state/ZIP | `at 1234 deer run` | unchanged | no |
| lowercase Run + city | `at 1234 deer run, carmel` | unchanged | no |
| lowercase Run + Capitalised city | `1234 deer run, Carmel` | unchanged | no |
| lowercase Way, bare | `moved to 55 sunset way today` | unchanged | no |
| Capitalised Way | `moved to 55 Sunset Way today` | `moved to [redacted-address] today` | yes |
| lowercase Way/Run with state + ZIP | `55 sunset way, carmel, in 46032` | `[redacted-address]` | yes |
| spelled-out house number | `One Hundred Main Street` | unchanged | no |
| spelled-out | `sixteen hundred pennsylvania avenue` | unchanged | no |
| spelled-out | `Twelve Oak St, Carmel, IN 46032` | unchanged | no |
| spelled-out | `one two three main st` | unchanged | no |
| percent x1 | `q=200%20W%20Washington%20St` | `q=[redacted-address]` | yes |
| percent x2 | `q=200%2520W%2520Washington%2520St` | `q=[redacted-address]` | yes |
| percent x3 | `q=200%252520W%252520Washington%252520St` | unchanged | no |
| percent x3, with city/state/ZIP | `...%25252C%25252520Indianapolis%25252C...IN%25252046204` | unchanged | no |
| military | `PSC 1234 Box 56, APO AE 09012` | unchanged | no |
| military | `PSC 1234, Box 56 APO, AE 09012` | unchanged | no |
| military | `Unit 1234 Box 5, APO AP 96202` | unchanged | no |
| military | `CMR 420 Box 99 APO AE 09100` | unchanged | no |
| military (ship) | `USS Fakeship, FPO AA 34090` | unchanged | no |
| city of 4 words | `200 W Washington St, Fort Wayne North Ridge Heights, IN 46808` | `[redacted-address] Ridge Heights, IN 46808` | partial leak: words after the third, plus state and ZIP |
| city of 4 words | `100 Main St, Port Saint Lucie West Park, FL 34952` | `[redacted-address] West Park, FL 34952` | partial leak |
| city of 4 words, no state | `100 Main St, Old Fort Wayne Heights` | `[redacted-address] Heights` | partial leak |
| city of 3 words | `100 Main St, Port Saint Lucie, FL 34952` | `[redacted-address]` | yes |
| real line break between street and city | `200 W Washington St\nIndianapolis, IN 46204` (real LF) | `[redacted-address]` | yes |
| escaped line break (backslash-n text) | `200 W Washington St\nIndianapolis, IN 46204` | `[redacted-address]\nIndianapolis, IN 46204` | street only; tail kept |
| escaped, double-escaped | `...St\\nIndianapolis, IN 46204` | `[redacted-address]\\nIndianapolis, IN 46204` | street only; tail kept |
| escaped, city only | `...St\nIndianapolis` | `[redacted-address]\nIndianapolis` | street only |

Record-level behaviour through `redactSerializedLogLine` (verified live):

- `{"msg":"200 W Washington St<real LF>Indianapolis, IN 46204"}` (what a single `JSON.stringify` of a string with
  a real newline produces) becomes `{"msg":"[redacted-address]"}`: whole address gone.
- The same address inside a string that is itself JSON text (`msg: JSON.stringify({a: "...\n..."})`) becomes
  `{"msg":"{\"a\":\"[redacted-address]\\nIndianapolis, IN 46204\"}"}`: tail kept. Same with a second layer.
  This matches the existing "documents" test in `redaction.round2.acceptance.test.ts` section 1.

Why (from code, `redaction.ts`):
- The escaped-whitespace stand-in (`ESCAPED_WHITESPACE_STAND_IN`, `\u001F`) is accepted inside the street via
  `STREET_GAP_CHARACTER` (line ~124) but deliberately not in `WHITESPACE`/`PART_BREAK` (comment lines ~126-130:
  a JSON-escaped break "usually begins another field"). So the locality never starts after an escaped break.
- `CITY` is one to three words (`{0,2}` after the first), line ~255; `CAPITALISED_CITY` likewise.
- Typeless streets need `CAPITALISED_STATE_AND_ZIP_AHEAD` (`UNTYPED_STREET`, ~line 372); everyday-word types
  (`Run`, `Way`, ...) need a capitalised street or state+ZIP (`NAMED_STREET`, ~line 365).
- No spelled-number, `PSC`/`APO`/`FPO`/`CMR` or `Unit NNNN Box` alternative exists in `STREET_ADDRESS_PATTERN`
  (the pattern is `STREET_ADDRESS | PO_BOX_ADDRESS | RURAL_ROUTE_ADDRESS`, line 436). `Box` alone is matched only
  after PO Box / RR / HC forms.

### 2.2 Title-case false positives (verified live: read-only SELECT on dev DB `justus`, 2026-12-21)

Method: `pg` client, `set default_transaction_read_only = on`, `select ... from bills join legislative_sessions`;
each text run through `scrubStreetAddresses`, compared with the input. Universe: **3,928 bills** (2,993
`congress_gov` / "119th Congress", 935 `openstates` / "2026 Regular Session"). Only dev DB touched.

| Field tested | Altered / tested |
|---|---|
| `title` alone | **6 / 3,928** (0.15%) |
| `identifier + ' ' + title` (display form, e.g. `HR 4 Commemorating ...`) | **18 / 3,928** (0.46%) |
| `official_title` (non-null only) | 0 / 76 |
| `latest_action_text` | 0 / 3,928 |

The 6 title-alone hits are all text that really contains a street address or numbered route (not false
positives in the sense of the card, but they show what the net alters in a title):
- `H.R. 6006` "...located at 401 North Elm Street in Tuskegee, Alabama..." -> `...located at [redacted-address] in Tuskegee, Alabama...`
- `S. 3382` "...located at 520 South Walnut Street in Bloomington, Indiana, as the..." -> `...located at [redacted-address], as the "Curt Cignetti Post Office".`
- `H.R. 10526` "...501 West Memorial Drive in Muncie, Indiana..." -> redacted
- `H.R. 4635` "...890 East 152nd Street in Cleveland, Ohio..." -> redacted
- `HCR 10` "...rename that portion of State Highway 558 between U.S. Highway 231 and the Northwest Gate..." -> `...State Highway [redacted-address] and the Northwest Gate of Naval S...`
- `HCR 4` "...stretch of State Road 45 that is between College Avenue and Fee Lane in Bloomington..." -> `...State Road [redacted-address] and Fee Lane in Bloomington the "Bob ...`

The 12 additional hits in display form (identifier + title) are the "title right after a legislative prefix" false
positives. Ten examples (identifier | input start => output):
1. `HR 4` | `HR 4 Commemorating Dr. Martin Luther King Jr. Day.` => `HR [redacted-address] Jr. Day.`
2. `SR 61` | `SR 61 Memorializing Dr. Gerardo Gomez.` => `SR [redacted-address]`
3. `SR 6` | `SR 6 Honoring Dr. Erica Graham.` => `SR [redacted-address]`
4. `H.Res. 1004` | `H.Res. 1004 Honoring Reverend Dr. Martin Luther King, Jr., by celebrating diversity...` => `H.Res. [redacted-address], Jr., by celebrating diversity, ...`
5. `H.Res. 48` | same wording => `H.Res. [redacted-address], Jr., by celebrating diversity...`
6. `H.R. 703` | `H.R. 703 Main Street Tax Certainty Act` => `H.R. [redacted-address]`
7. `S. 213` | `S. 213 Main Street Tax Certainty Act` => `S. [redacted-address]`
8. `S. 2223` | `S. 2223 Investing in Main Street Act of 2025` => `S. [redacted-address] of 2025`
9. `S. 4198` | `S. 4198 Main Street Depositor Protection Act` => `S. [redacted-address]`
10. `H.R. 5764` | `H.R. 5764 AI for Main Street Act` => `H.R. [redacted-address]`
(also `H.R. 6955` and `H.R. 5763`, both "Main Street ... Act".)

Mechanism (from code): the legislative-prefix guard (`HOUSE_NUMBER_START`, `LEGISLATIVE_NUMBER_PREFIX`) yields to a
`STRONG_STREET`, and `Dr` is in `ABBREVIATED_STREET_SUFFIXES` and `Street` is a spelled-out type that counts when
capitalised (`STRONG_SUFFIX`). Grouping: 7 "Main Street" titles and 5 "Dr." honorifics (HR 4, SR 61, SR 6, H.Res. 1004, H.Res. 48).

Caveat: whether production code ever logs `identifier + title` as one string is not established here; the
display-form run is the card's "title-case strings right after a legislative prefix" scenario.

### 2.3 Location-key rule (verified live: `isLocationKey(...)`, 2026-12-21)

Lives at `packages/shared/src/logging/redaction.ts:26-27`, exported as `LOCATION_KEY_PATTERN`; used by
`isLocationKey` (line 442) and by `redactAtDepth` (key filter, ~line 575). Current pattern:

```
/address|street|coordinates|geometry|latitude|longitude|lat[_-]?(?:lng|lon)|zip[_-]?code|post(?:al)?[_-]?code|^(?:lat|lng|lon|coords|zip)$/i
```

Results: matched (true) `zipCode`, `postalCode`, `zip`, `lat`, `lng`, `Zip`, `userLatitude`, `homeLongitude`,
`lat_lng`, `postalAddress`. **Not matched (false)**: `zip5`, `zip4`, `zipPlus4`, `zip_plus_4`, `zip_5`,
`residentZip`, `userZip`, `postal`, `userLat`, `homeLng`. Also false, and correctly so as innocents:
`latency`, `zipper`, `plat`, `ziplock`. End-to-end: `redactSerializedLogLine` of
`{"zip5":"46204","userLat":39.7,"homeLng":-86.1,"postal":"46204"}` returned the record unchanged.

Existing consumer with a different pattern: geo's harness uses its own `LOCATION_LOG_KEY_PATTERN =
/address|street|zip|lat|lng|coord/i` (`lookup-command-harness.ts:87`) with an allow-list
`legislatorCount`, `violation` (lines 95-98): broader than the production rule, so it would flag `zip5`, `userLat`, `homeLng`
but not `postal`.

### 2.4 geo no-leak harness (verified by reading files, 2026-12-21)

- Harness logger: `packages/geo/src/testing/lookup-command-harness.ts:51-59`:
  `createLogger({ level: 'trace', destination: { write: (line) => logLines.push(line.replace(LOG_TIME_FIELD_PATTERN, ...)) }, bindings: { component: 'lookup' } })`.
  `createLogger` (`packages/shared/src/logging/create-logger.ts:109-125`) always installs
  `hooks: { streamWrite: (line) => redactSerializedLogLine(line) }` (line 121), and pino applies `streamWrite`
  before the destination's `write`, so the harness reads post-redaction lines. `CreateLoggerOptions`
  (lines 21-32) has no field to disable the hook. Harness consumers: `rawLog()` / `logRecords()`
  (lines 71-81), used by `run-lookup-command*.test.ts`, `lookup-fallback*.test.ts`,
  `render-lookup-report*.test.ts`, `cascade-acceptance-support.ts`.
- Another plain logger: `packages/geo/src/testing/lookup-command-harness.test.ts:45-47`
  (`createLogger({ destination })`, also hook-on; used only to prove a wall-clock time stamp).
- Production logger for the CLI: `packages/geo/src/cli.ts:51-55`.
- Sub-items:
  - **First Ctrl-C after the Census answered exits 130: not done.** `cli.ts:60-62` aborts an `AbortController`
    on `SIGINT` (`process.once`). `runLookupCommand` takes `signal` (`run-lookup-command.ts:120`) but passes it
    only to `lookupLegislatorsForAddress` (line 129 -> `lookup-legislators.ts:110`, HTTP only);
    `loadRecentActivity` (line ~137) takes no signal. Exit 130 is mapped only from `HttpAbortedError`
    (`run-lookup-command.test.ts:377`). Existing 130 tests abort during the HTTP phase
    (`run-lookup-command.acceptance.test.ts:289-302`, `run-lookup-command.test.ts:304-318`). By reading, an abort after the
    answer arrives is not observed and the run exits 0 (not executed).
  - **Quoting test to integration tier: not done.** `packages/geo/src/command/lookup-cli-quoting.acceptance.test.ts`
    spawns the real `just lookup` via `execFile('just', ['lookup', ...])` (line 53) and is named `*.acceptance.test.ts`, so the
    `node` project (`vitest.config.ts` include `packages/*/src/**/*.test.ts`) runs it with unit tests; the
    CLAUDE.md convention reserves `*.integration.test.ts` for tests needing external resources.
  - **2026-11-04T04:30Z handover-date case: already done.**
    `packages/geo/src/lookup/indiana-calendar-date.test.ts:6`:
    `['2026-11-04T04:30:00Z', '2026-11-03', 'EST: 23:30 on election night is still Nov 3']` (and line 7 for 05:00Z).
  - **`MAX_RECENT_ACTIVITY_LIMIT` in messages: not done.** The constant is 50
    (`packages/geo/src/lookup/recent-activity.ts:18`) and drives the schema (`lookup-arguments.ts:50`), but messages
    hard-code the number: `lookup-arguments.ts:21` (`Usage: ... [--limit <0-50>] ...`),
    `render-lookup-report.ts:332` (`'--limit takes a whole number from 0 to 50.'`); comments at `lookup-arguments.ts:28`,
    `recent-activity.ts:60,103` too. Tests assert the literal 50 (`recent-activity.acceptance.test.ts:34-35`).
  - **Fixtures to a temp dir before checking: not done.** `packages/geo/src/testing/record-geocoder-fixtures.ts:163-168`
    builds `recordingFetch({ directory: GEOCODER_FIXTURE_DIRECTORY })`, i.e. records straight into
    `src/census/fixtures/`, then replays from the same directory.

### 2.5 Property/fuzz test options (verified live: lockfile search, `npm view`, 2026-12-21)

- `rg 'fast-check|fastcheck|jsverify|testcheck' package-lock.json package.json packages/*/package.json`: no hits.
  Also absent from the lockfile: `pure-rand`, `seedrandom`, `@faker-js/faker`, `chance`, `random-js`, `prando`.
- Repo precedent without a dependency: `packages/shared/src/logging/text-normalisation.test.ts:56-57`
  `generateStrings(count, alphabet)` "Deterministic pseudo-random strings (a linear congruential generator; no
  Math.random in tests)", used at lines 153 and 315 (3,000 strings). No grammar-based address generator exists.
  Other `seed` uses in the repo (db, ingest, geo tests) are database/session seeding, not RNGs.
- Vitest 5.0.2 is installed; its `sequence.seed` only orders tests (not a data RNG). Node 24 has no seedable
  `Math.random`. A seeded generator therefore means a hand-written PRNG (LCG/mulberry32, a few lines).
- Cost of adding `fast-check`: `npm view` 2026-12-21 shows version 5.0.1, MIT, `engines.node >=22.12.0`
  (compatible with Node 24), one runtime dependency (`pure-rand ^8.0.0`), unpacked size 475,503 bytes. It supports a fixed
  `seed` and `numRuns`, and shrinks failures (shrinking not verified live; from package knowledge, not docs
  fetched). Per CLAUDE.md, adding a dependency is a decision to name in the hand-back; the lockfile is shared across worktrees.
- Existing performance guard to reuse: `packages/shared/src/logging/testing/linear-work.ts` (`assertLinearScrub`, M2-20) and
  `work-meter.ts`, so a fuzz test can also assert linear work on generated input without timing.

## 3. Trimmed samples

Real strings from the dev DB (bills.identifier / title, truncated):
```
HR 4          | HR 4 Commemorating Dr. Martin Luther King Jr. Day.   => HR [redacted-address] Jr. Day.
S. 4198       | S. 4198 Main Street Depositor Protection Act         => S. [redacted-address]
```
Probe output lines (see 2.1 table for the full set).

## 4. Gaps and risks

- The false-positive measurement covers 3,928 bills now in dev (119th Congress tracked bills and Indiana 2026
  session); the card's "after M1-04/M1-06 land" condition appears satisfied but the dev set is a tracked subset,
  not every 119th Congress bill (no count of the full universe verified).
- Whether application code logs `identifier + title` (the form that produces the 12 false positives) was not
  traced; the title alone yields none of those.
- Ctrl-C finding is from code reading, not an executed run.
- The 4-word-city leak leaves state and ZIP visible (`Ridge Heights, IN 46808`) in the examples tested.
- Escaped-line-break residual only appears with double serialisation; a single `JSON.stringify` of a string with a
  real newline is fully caught.
- Redaction is not idempotent (documented at `redaction.ts` ~line 595): a "line unchanged by
  `redactSerializedLogLine`" assertion on an already-redacted line is true only when no key was dropped or
  scrubbed (a kept `[redacted-address]` placeholder in a value is stable; a scrubbed key is not).
- The geo harness's own key pattern (`LOCATION_LOG_KEY_PATTERN`) diverges from the production
  `LOCATION_KEY_PATTERN`; changing one does not change the other.
- Wall-clock budget item: excluded (moved to M2-20).
