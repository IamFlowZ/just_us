# M1-11 design: address-redaction hardening (M1-03 fuzzing residuals)

Designer, 2026-12-21. Card: `kanban/cards/M1-11-redaction-hardening.md`. Research:
`docs/research/M1-11-redaction-residuals.md` (cited below as R§n). Depends on M1-03 (done). The wall-clock budget item
went to M2-20 (done) and is out of scope here.

Orchestrator decisions taken as given: no new dependency; the fuzz test uses a grammar and the repo's seeded LCG,
lifted into a shared testing helper, and runs in `just check` with a fixed case count; the geo harness's "unchanged
by `redactSerializedLogLine`" assertion is scoped to lines where no key was dropped or scrubbed; trace whether
`identifier + ' ' + title` is ever logged before tuning the prefix guard; every residual gets an explicit decision;
performance is held by the M2-20 linear-work measurements, not wall clock.

## 1. Context and scope

The logger's street-address scrubber (`packages/shared/src/logging/redaction.ts`) is a safety net. The real
controls sit in front of it: Census query strings and bodies are never logged, the lookup CLI never logs the
address, and the matched address is a `Secret`. This card does four things:

1. **Residual forms.** Decides each of the seven residual forms (R§2.1): four are caught, three are accepted, and
   each decision is pinned by a test (section 3.1).
2. **Title false positives.** Measures the 12/3,928 false positives (R§2.2), checks whether that form is ever
   logged, and accepts it without changing the guard (section 3.2). A fixture of real bill titles then stops the
   new alternatives from adding false positives.
3. **Tests.** Adds a grammar-based fuzz test with a fixed seed. Adds the compound location keys to the key rule.
   Points geo's no-leak harness at the controls rather than the net: an unredacted logger, plus a check that every
   line passes through the net unchanged.
4. **Geo leftovers.** Exit 130 on a Ctrl-C after the Census answered; the `just`-spawning quoting test moved to
   the integration tier; `MAX_RECENT_ACTIVITY_LIMIT` used in messages; fixtures recorded to a temp directory before
   they are checked.

**Non-goals.** No change to the structural controls. No log-line size cap (section 6). No third normalisation
round. No changes to the web package's own harnesses, beyond picking up the aligned key rule through
`findLocationLogKeys`. No schema change. The 04:30Z handover case already exists
(`indiana-calendar-date.test.ts:6`), so nothing to do there.

## 2. Module layout

`packages/shared`
- `src/logging/redaction.ts`: **modify.** Key rule; spelled-number and military alternatives; a lowercase typeless
  street when a lowercase state and ZIP follow after a city set off by commas; cities of up to five words, and an
  escaped line break before them, when a capitalised state and ZIP follow; doc note on the accepted title guard.
- `src/logging/create-logger.ts`: **modify.** Extract the pino construction into the internal
  `createPinoLogger(options, streamWrite)`. `createLogger` passes `redactSerializedLogLine`. Its public behaviour
  does not change.
- `src/testing/seeded-random.ts`: **new.** The deterministic LCG lifted from `text-normalisation.test.ts`, with
  its arithmetic made exact (section 3.4).
- `src/testing/create-unredacted-logger.ts`: **new.** A testing-only logger without the redaction hook. It needs
  an explicit in-memory destination.
- `src/testing/index.ts`: **modify.** Export the two helpers above.
- `src/testing/unredacted-logger-usage.test.ts`: **new.** Convention scan: only test files and `src/testing/`
  directories may name `createUnredactedLogger`.
- `src/logging/testing/address-grammar.ts`: **new.** The address grammar and the innocent-line grammar for the
  fuzz test.
- `src/logging/redaction.fuzz.test.ts`: **new.** The property test.
- `src/logging/redaction.residuals.test.ts`: **new.** One test per residual decision, caught or accepted.
- `src/logging/redaction.bill-titles.test.ts`: **new.** False-positive regression against real titles.
- `src/logging/fixtures/bill-title-samples.json`: **new.** Recorded, trimmed real titles (section 8).
- `src/logging/redaction.test.ts`: **modify.** Key-rule cases; new adversarial shapes in the two linear-work
  tests.
- `src/logging/redaction.round2.acceptance.test.ts`: **modify.** The §1 "documents" test (escaped break at the
  city boundary) now expects the whole address gone.
- `src/logging/text-normalisation.test.ts`: **modify.** `generateStrings` uses `createSeededRandom`.

`packages/geo`
- `src/errors.ts`: **modify.** `GEO_LOOKUP_INTERRUPTED` and `LookupInterruptedError`.
- `src/command/run-lookup-command.ts`: **modify.** Checks for interruption after the Census/legislator phase and
  after recent activity, before any output.
- `src/command/lookup-exit-codes.ts`: **modify.** `GEO_LOOKUP_INTERRUPTED` maps to 130.
- `src/cli.ts`: **modify.** Comment only (what the first Ctrl-C does now).
- `src/command/lookup-arguments.ts`, `src/command/render-lookup-report.ts`, `src/lookup/recent-activity.ts`:
  **modify.** Messages and comments use `MAX_RECENT_ACTIVITY_LIMIT`.
- `src/command/lookup-cli-quoting.acceptance.test.ts`: **rename** to
  `lookup-cli-quoting.acceptance.integration.test.ts`. Content unchanged except the header line on its tier.
- `src/testing/lookup-command-harness.ts`: **modify.** Uses `createUnredactedLogger`; `findLocationLogKeys` uses
  `isLocationKey`; `LOCATION_LOG_KEY_PATTERN` and `LOG_KEYS_ALLOWED_DESPITE_PATTERN` removed; new `logLines()` and
  `findSafetyNetChanges`.
- `src/testing/index.ts`: **modify.** Exports follow the harness.
- `src/testing/record-geocoder-fixtures.ts`: **modify.** Records and checks in a temp directory, and copies into
  `census/fixtures/` only when the check passes.
- `src/testing/fixture-commit-plan.ts`: **new.** The pure copy-or-keep decision, in its own module because
  importing the recorder runs it against the live Census.
- The no-leak sites, which gain `expect(findSafetyNetChanges(harness.output.logLines())).toEqual([])` next to each
  existing `findLocationLogKeys` assertion: `run-lookup-command.test.ts`, `run-lookup-command.acceptance.test.ts`,
  `run-lookup-command.integration.test.ts`, `run-lookup-command.acceptance.integration.test.ts`,
  `lookup-fallback-reporting.acceptance.test.ts`, `lookup-fallback.acceptance.integration.test.ts`.

## 3. Public interfaces and decisions

### 3.1 Residual decisions

"Caught" means the whole address goes, tail included, through every view the scrubber already reads (plain,
percent-encoded ×1/×2, form, HTML references, JSON-escaped whitespace).

| # | Residual (R§2.1) | Decision | Rule / reason |
|---|---|---|---|
| 1 | All-lowercase typeless street (`1600 pennsylvania, washington, dc 20500`) | **Catch when set off by commas and confirmed**: city of 1–3 words between commas, then a lowercase state and a 5-digit ZIP. **Accept** the rest: no commas (`1600 pennsylvania washington dc`), ZIP only (`1600 pennsylvania 20500`), no ZIP. | `UNTYPED_STREET`'s lookahead becomes `STATE_AND_ZIP_AHEAD`, which the everyday-suffix rule already uses (`, carmel, in 46032`). Without commas and a ZIP, a typeless lowercase street reads the same as prose ("processed 1600 records 20500 ms"). Known cost, accepted: `3 times, then gave up, in 30000 ms` also matches, so a few words of a rare log line are lost. |
| 2 | Lowercase Run/Way street, no state+ZIP (`at 1234 deer run`, `1234 deer run, carmel`) | **Accept** | Everyday-word types in lowercase cannot be told apart from log prose ("57 votes needed to run", "20 bills this way"). The capitalised form and the lowercase form with state+ZIP are already caught. The lookup path never logs the address. |
| 3 | Spelled-out house number (`One Hundred Main Street`, `Twelve Oak St, Carmel, IN 46032`, `sixteen hundred pennsylvania avenue`) | **Catch with a distinctive street type** (abbreviated in any case, or spelled-out `Street/Avenue/Boulevard/Parkway/Highway/Terrace` in any case). **Accept** spelled numbers with an everyday-word type or no type (`One Microsoft Way`). | New `SPELLED_HOUSE_NUMBER_ADDRESS`: 1–4 number words (one…nineteen, twenty…ninety, hundred, thousand; any case; hyphen or space between), then the same named street with a distinctive type, post-direction, units and locality as a numeric address. A distinctive type keeps titles like "One Big Beautiful Bill" untouched. The bill-title fixture test guards against regressions. |
| 4 | Triple percent-encoding | **Accept** | A third round adds a pattern pass over another view to every string that has an escape (+33% scan work), and raises the M2-20 per-code-unit bounds. Reaching it takes three separate encode steps on a path that already never logs the Census query. The existing round-2 "documents" test (`redaction.round2.acceptance.test.ts` ~l.285) stays as the record. |
| 5 | Military PSC/CMR/Unit…APO/FPO/DPO | **Catch** | New `MILITARY_ADDRESS`, anchored on `APO\|FPO\|DPO` + `AA\|AE\|AP` + ZIP (any case). Optional lead: `PSC\|CMR\|Unit <n>` with an optional `Box <n>`, or `USS <1–3 capitalised words>`. Without the anchor, `Unit 1234 Box 5` is still not an address, because `Unit 5` is ordinary log text. Indiana's overseas voters make this realistic, and the anchor is unambiguous. |
| 6 | City of more than three words (tail `Ridge Heights, IN 46808` leaks) | **Catch when a capitalised state and a ZIP follow**: the city may then be up to five words. **Accept** the unconfirmed form (`…St, Old Fort Wayne Heights`: the words past the third stay). | New first alternative of `CITY_PART`: `CITY_UP_TO_FIVE_WORDS` with lookahead `PART_BREAK CAPITALISED_STATE ZIP_BREAK ZIP_CODE`. `CAPITALISED_STATE_AND_ZIP_AHEAD` uses the same five-word city. The leak includes a ZIP, which CLAUDE.md treats as location data. Without state and ZIP, a longer city run would swallow the capitalised prose that follows. |
| 7 | Escaped line break between street and city (double serialisation; tail kept) | **Catch when a capitalised state and a ZIP follow the city** (the same alternative as #6, whose leading break also accepts the escaped-whitespace stand-in). **Accept** `…St\nIndianapolis` with no state/ZIP. | The stand-in stays out of `PART_BREAK`, because an escaped break usually starts another field (`redaction.ts` ~l.126). Only the strongly confirmed tail crosses it. A bare city on its own is not an address, and the existing rule that keeps `Indianapolis, IN 46204` byte-identical when it stands alone does not change. |

The `&amp;`-separated tail (round-2 test ~l.109) is not on the card and stays accepted.

### 3.2 Title-case guard after a legislative prefix: accepted, not tuned

Trace (run on `main` 7273cc2, 2026-12-21):
- `rg` for logger calls mentioning `title`/`identifier`: none log a bill title. The only hits are
  `legislator-crosswalk.ts:139,149`, which log counts and errors.
- `rg` for templates joining an identifier and a title found three places, none of which reach the logger:
  `render-lookup-report.ts:131,138` (CLI stdout, written directly, not through the logger) and
  `web/src/server/legislator-page-model.ts:453` (page HTML).
- No error `context` or message is built from a title (`rg '(context|logger|Error\().{0,80}[tT]itle'`, outside
  tests: none). zod issue messages go through `scrubStreetAddresses` in `schema-issues.ts` and do not carry values.

The 12 false positives therefore never reach a log line, and the guard stays as it is. `redaction.ts` gets one
comment on `LEGISLATIVE_NUMBER_PREFIXES` recording the decision: the display form `"<identifier> <title>"` loses
"Main Street … Act" and "Dr." honorific titles (0.31% of 3,928, measured 2026-12-21), which is accepted because no
code logs that form. The bill-title fixture test (section 8) pins both counts: 6 for the title alone (real
post-office or route text) and 18 for the display form. A new alternative that alters more titles fails that test.

### 3.3 Location-key rule

`LOCATION_KEY_PATTERN` stays one exported `RegExp`, but it is now compiled **case-sensitively**, with the
case-insensitive parts spelled through the file's existing `anyCase()`. That lets it express camelCase suffixes:
`userLat` is a location key and `plat` is not.

```ts
/** Anywhere in the key, any case. */
const LOCATION_KEY_WORDS_ANYWHERE = anyCase(
  oneOf([
    'addr', // address, ipAddr, homeAddr (IP addresses are also never stored)
    'street',
    'coordinate', // coordinates, matchedCoordinate; not "coordinator"
    'geometry',
    'latitude',
    'longitude',
    'lat[_-]?(?:lng|lon)',
    'zip[_-]?code',
    String.raw`zip[_-]?(?:plus|\d)`, // zip5, zip4, zip_5, zipPlus4, zip_plus_4
    'postal', // postal, postalCode, userPostal
    'post[_-]?code',
  ]),
);
/** The whole key, any case. */
const LOCATION_KEY_WHOLE_WORDS = `^${anyCase(oneOf(['lat', 'lng', 'lon', 'coords', 'zip']))}$`;
/**
 * The last word of a compound key: camelCase after a lowercase letter or digit (`userLat`,
 * `homeLng`, `residentZip`, `homeZIP`), or after `_`/`-` in any case (`user_lat`, `home-zip`).
 * Never a lowercase run inside a word: `plat`, `unzip`, `gzip`, `salon` stay.
 */
const LOCATION_KEY_FINAL_WORD = oneOf([
  `(?<=[a-z0-9])${oneOf(['Lat', 'LAT', 'Lng', 'LNG', 'Lon', 'LON', 'Zip', 'ZIP', 'Coords'])}`,
  `[_-]${anyCase(oneOf(['lat', 'lng', 'lon', 'zip', 'coords']))}`,
]) + '$';

/** Not global, so `test()` is stateless. Compiled case-sensitively; see the parts above. */
export const LOCATION_KEY_PATTERN: RegExp = new RegExp(
  oneOf([LOCATION_KEY_WORDS_ANYWHERE, LOCATION_KEY_WHOLE_WORDS, LOCATION_KEY_FINAL_WORD]),
);

/** Unchanged signature. */
export function isLocationKey(key: string): boolean;
```

`Long` is left out of the final-word list on purpose (`isLong`, `tooLong`). Every key in the existing keep-list
(`latency`, `zipper`, `zipFile`, `postCount`, `longRunning`, `coordinator`, `location`, …) stays `false`.

**Harness alignment (geo).** `findLocationLogKeys` becomes `isLocationKey` applied at every depth.
`LOCATION_LOG_KEY_PATTERN` and its allow-list are deleted, since `legislatorCount` and `violation` no longer match
anything. Compared with the old harness pattern, the aligned rule no longer flags `zip`/`lat`/`lng` inside
unrelated lowercase words (`unzip`, `gzip`, `plate`, `related`). It newly flags `postal`, `addr` and `ipAddr`. The
harness now enforces exactly what production drops; the line-unchanged check below covers values.

### 3.4 Seeded random (lifted LCG)

The current `generateStrings` multiplies two numbers whose product reaches about 2^61, so the double loses the low
bits. Every state is then a multiple of 512, and `state % 24` only ever yields 7 distinct lengths (verified with
node on 2026-12-21: lengths {0, 1, 8, 9, 16, 17, 20}; 28 residues mod 512 in 5,000 draws). The lifted helper keeps
the LCG but makes it exact 32-bit arithmetic, and draws from the high bits.

```ts
// packages/shared/src/testing/seeded-random.ts
/** Numerical Recipes' 32-bit LCG: exact in `Math.imul`, full period 2^32. */
export const LCG_MULTIPLIER = 1_664_525;
export const LCG_INCREMENT = 1_013_904_223;
const UINT32_RANGE = 2 ** 32;

/** Pure: the state after `state`. */
export function nextLcgState(state: number): number {
  return (Math.imul(state, LCG_MULTIPLIER) + LCG_INCREMENT) >>> 0;
}

/**
 * A deterministic source of choices for tests (never `Math.random`). Draws use the high bits
 * (`state / 2^32 × bound`), which an LCG randomises well; its low bits cycle with short periods.
 * The state is a closure variable that never escapes, the same contained mutability as
 * `withDistinctKeys` in redaction.ts.
 */
export interface SeededRandom {
  /** A whole number in [0, exclusiveBound). Throws RangeError unless exclusiveBound is a positive integer. */
  readonly integerBelow: (exclusiveBound: number) => number;
  /** One element of a non-empty list. Throws RangeError on an empty list. */
  readonly pick: <Choice>(choices: readonly Choice[]) => Choice;
  /** True with probability `numerator / denominator`. */
  readonly chance: (numerator: number, denominator: number) => boolean;
}

export function createSeededRandom(seed: number): SeededRandom;
```

`text-normalisation.test.ts` keeps its seed (20 260 927) and its thresholds (`> 1_000` / `> 1_500` decoded views).
The implementer confirms they still hold with the corrected generator, which gives more varied input.

### 3.5 Unredacted test logger

```ts
// packages/shared/src/logging/create-logger.ts (internal; not exported from the package index)
/** pino as createLogger configures it, with `streamWrite` as the hook (undefined: none). */
export function createPinoLogger(
  options: CreateLoggerOptions,
  streamWrite: ((line: string) => string) | undefined,
): Logger;

// packages/shared/src/testing/create-unredacted-logger.ts
import type { DestinationStream, Logger } from 'pino';

/** createLogger's options, minus everything that could choose a real stream. */
export interface UnredactedLoggerOptions {
  readonly destination: DestinationStream;
  readonly level?: LogLevel | undefined;
  readonly bindings?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * Testing only: createLogger's configuration without `hooks.streamWrite`, so a test reads what the
 * code wrote before the safety net, and can assert the controls rather than the net. Requires an
 * in-memory destination: it can never write to stdout or stderr.
 */
export function createUnredactedLogger(options: UnredactedLoggerOptions): Logger;
```

### 3.6 Geo harness: safety-net check

```ts
/** Why a captured log line would not pass the safety net unchanged. Never carries a value. */
export type SafetyNetChange =
  | { readonly lineIndex: number; readonly kind: 'location-key'; readonly keyPath: string }
  | { readonly lineIndex: number; readonly kind: 'address-shaped-key'; readonly keyPath: string }
  | { readonly lineIndex: number; readonly kind: 'value-scrubbed' };

/** CapturedCommandOutput gains: */
readonly logLines: () => ReadonlyArray<string>; // raw lines as written (time frozen)

/**
 * For each line: every key at any depth that isLocationKey() (`location-key`) or that
 * scrubStreetAddresses() changes (`address-shaped-key`) is reported, and that line skips the value
 * comparison, because redaction is not idempotent on keys. Every other line must satisfy
 * deepEqual(JSON.parse(redactSerializedLogLine(line)), JSON.parse(line)), else `value-scrubbed`.
 * Lines are compared as parsed values, not bytes: re-serialisation can reorder integer-like keys
 * and collapse pino's duplicate keys without any redaction.
 */
export function findSafetyNetChanges(lines: ReadonlyArray<string>): ReadonlyArray<SafetyNetChange>;
```

No line is skipped silently. A key-level problem is itself a reported change, so `toEqual([])` fails on it. Values
the HTTP client has already scrubbed (`http-client.ts:350`) contain the placeholder, which scrubs to itself, so
those lines pass. The harness test (`lookup-command-harness.test.ts`) keeps its own `createLogger` logger, because
it proves the wall-clock time stamp.

### 3.7 Interruption after the Census answered

```ts
// packages/geo/src/errors.ts
export const GEO_ERROR_CODES = {
  GEO_CENSUS_CONTRACT_VIOLATION: 'GEO_CENSUS_CONTRACT_VIOLATION',
  GEO_DISTRICT_REFERENCE: 'GEO_DISTRICT_REFERENCE',
  GEO_LOOKUP_INTERRUPTED: 'GEO_LOOKUP_INTERRUPTED',
} as const;

/** Where the run stood when the abort was observed. */
export const LOOKUP_INTERRUPTION_PHASES = ['after-legislator-lookup', 'after-recent-activity'] as const;
export type LookupInterruptionPhase = (typeof LOOKUP_INTERRUPTION_PHASES)[number];

/** The caller aborted after the Census answered. Message: 'Lookup interrupted after-recent-activity.'; context: { phase }. */
export class LookupInterruptedError extends JustUsError<typeof GEO_ERROR_CODES.GEO_LOOKUP_INTERRUPTED> {
  readonly phase: LookupInterruptionPhase;
  constructor(phase: LookupInterruptionPhase);
}

// packages/geo/src/command/run-lookup-command.ts (module-private)
/** Throws LookupInterruptedError when `signal` is aborted; otherwise returns. */
function throwIfInterrupted(signal: AbortSignal | undefined, phase: LookupInterruptionPhase): void;
```

`exitCodeForError` maps `GEO_LOOKUP_INTERRUPTED` to `LOOKUP_EXIT_CODES.interrupted` (130). The
`LOOKUP_EXIT_CODES.interrupted` doc becomes "HTTP_ABORTED or GEO_LOOKUP_INTERRUPTED after Ctrl-C".

### 3.8 Messages from `MAX_RECENT_ACTIVITY_LIMIT`

`LOOKUP_USAGE` builds `--limit <0-${MAX_RECENT_ACTIVITY_LIMIT}>`, and the `invalid-limit` reason in
`render-lookup-report.ts` builds `from 0 to ${MAX_RECENT_ACTIVITY_LIMIT}`. The comments at
`lookup-arguments.ts:28` and `recent-activity.ts:60,103` name the constant instead of 50.

## 4. Data flow

**Scrub (unchanged shape).** `scrubStreetAddresses` runs `STREET_ADDRESS_PATTERN` over the original and over each
normalised view (at most two), maps the spans back, merges them and replaces them. The pattern becomes
`STREET_ADDRESS | SPELLED_HOUSE_NUMBER_ADDRESS | PO_BOX_ADDRESS | RURAL_ROUTE_ADDRESS | MILITARY_ADDRESS`. The
number of passes per string does not change, so the M2-20 bounds (`LINEAR_WORK_PER_INPUT_CODE_UNIT`,
`MAX_PATTERN_PASSES_PER_STRING`) stay as they are.

**Lookup CLI with interruption.**
1. `cli.ts` aborts the controller on the first SIGINT (unchanged).
2. `lookupLegislatorsForAddress(…, { signal })`: an abort during the Census call surfaces as `HttpAbortedError`
   and exits 130 (unchanged). After the Census answers, the database reads run to completion. A pg query is not
   cancelled; the longest wait is one query.
3. `throwIfInterrupted(signal, 'after-legislator-lookup')`. This covers both the miss path and the resolved path,
   so a no-match followed by Ctrl-C prints no guidance and exits 130.
4. `loadRecentActivity(…)`, then `throwIfInterrupted(signal, 'after-recent-activity')`.
5. Render and write. Nothing reaches stdout once an interruption has been observed. The existing `catch` logs
   `address lookup failed` (outcome `failed`, `err.code` `GEO_LOOKUP_INTERRUPTED`), writes the one stderr line,
   and returns 130.

**Fixture recording.**
1. `mkdtemp(join(tmpdir(), 'just-us-geocoder-fixtures-'))`.
2. Record into the temp directory and replay from it. The same checks as today run.
3. If there are problems, print them and the temp path, leave `census/fixtures/` untouched, and exit 1.
4. If the check passes, copy the recorded files over `census/fixtures/` (`fs.promises.cp`, recursive; same file
   names as today, so existing semantics hold) and exit 0.
5. The temp directory is removed in `finally` only on success, so a failure can be inspected.

There is no `--since` or incremental path on this card.

## 5. Error taxonomy

- **New:** `LookupInterruptedError` (`GEO_LOOKUP_INTERRUPTED`, exit 130). It is thrown inside `runLookupCommand`'s
  own `try` and handled there, exactly like `HTTP_ABORTED`. Its context holds `phase` only, so it cannot carry an
  address.
- **Programmer errors:** `createSeededRandom` throws `RangeError` for a non-positive or non-integer bound, or an
  empty `pick` list.
- **No other change.** The scrubber, the key rule and the harness helpers are total and return data. The fixture
  recorder keeps its exit-code contract (0 ok, 1 differences or error, 2 argv given).

## 6. Idempotency, rate limits, retries, performance

- **Scrubbing.** `scrubStreetAddresses(scrubStreetAddresses(x)) === scrubStreetAddresses(x)` stays true: the new
  alternatives cannot match the placeholder. The fuzz test asserts it on every generated case. `redactLogRecord`
  is still not idempotent on keys, which is why the harness check is scoped as in 3.6.
- **Performance (card AC 3).** Accepted as bounded by M2-20, with no log-line size cap and no millisecond target.
  The bare-number flood (`'64 KiB of digits'`, the adversarial `'1 '` shape) and the bill-number flood
  (`'HB 1 '`, `'Bill 5 Main '`) are already held to counted linear work and calibrated relative CPU time in
  `redaction.test.ts` and `redaction.round2.acceptance.test.ts`. Their milliseconds stay visible in
  `just bench-logging`. A cap would truncate the very error lines operators need, and linear cost on our largest
  lines (256 KiB tested) is acceptable inside the synchronous hook.
  - **New shapes.** Each new alternative adds its own near-miss shapes to the two adversarial linear-work tests:
    `'one '`, `'One Hundred '`, `'twenty-one Main '`, `'PSC 1 '`, `'Unit 1 Box 1 '`, `'APO AE '`, `'USS A B '`,
    `'1 a, b, in 4620 '`, `'1 Main St, A B C D E F '`, `'1 Main St\\nA B C D E '`.
  - **Benchmark.** Two rows are added to `just bench-logging`'s adversarial case lists so the milliseconds of the
    new shapes are observable.
- **Fixture recording.** Re-runnable. It still makes 8 Census requests under the existing host policy (2 req/s),
  and a failed run no longer dirties the working tree.
- No ingestion and no rate-limited sources are touched.

## 7. Configuration

None. There are no new environment variables or CLI flags. The fuzz seed and case counts are constants in the
test file (section 8).

## 8. Test plan

### 8.1 Fuzz grammar, bounds, seed (`redaction.fuzz.test.ts`, unit)

Constants: `REDACTION_FUZZ_SEED = 20_261_221`, `ADDRESS_CASE_COUNT = 2_000`, `INNOCENT_CASE_COUNT = 1_000`. Every
generated string is under 300 code units. The cost is a fixed number of scrubs (about 3,000 plus one idempotence
re-scrub each), with no wall-clock assertion. On failure, the message names the seed, the case index, the encoding
and the generated (synthetic) string.

The address grammar (`address-grammar.ts`) generates only forms section 3.1 catches. Each case records its
sensitive tokens.

```
case        := context-prefix address context-suffix          (then one encoding)
address     := numeric | spelled | po-box | rural | military
numeric     := house SP street [unit] [locality]
house       := 2–5 digits [letter]                             e.g. 1234, 715B
spelled     := numword{1,3} SP named-distinctive [unit] [locality]
street      := [dir SP] name{1,3} SP distinctive-type          (any letter case)
             | [dir SP] Name{1,2} SP Everyday-type             (capitalised)
             | [dir SP] name{1,2} SP everyday-type   + REQUIRED locality-confirmed
             | name{1,2} (typeless)                  + REQUIRED locality-confirmed
             | "State Road" n | "US-" n | dir SP n SP dir     (routes, grid)
unit        := ", Apt " n | " Suite " n | " #" n
locality    := break city{1,3} [", " STATE [" " ZIP]]
             | break City{4,5} ", " STATE " " ZIP              (#6; STATE capitalised)
locality-confirmed := ", " City{1,5} ", " STATE " " ZIP | ", " city{1,3} ", " state " " zip  (lowercase only with commas)
break       := ", " | "\n" (real) | escaped "\n"               (escaped only before City + STATE + ZIP)
military    := ["PSC " n [", Box " n] | "CMR " n " Box " n | "Unit " n " Box " n | "USS " Name{1,2}] ", " ("APO"|"FPO"|"DPO") " " ("AA"|"AE"|"AP") " " zip
letter case := as-written | UPPER | lower                      (lower only when every evidence rule above allows it)
encoding    := none | percent×1 | percent×2 | form (+) | &nbsp; | double-serialised (via redactSerializedLogLine)
```

- **Word lists.** Street names come from a fixed list of public Indiana street names (Washington, Meridian,
  Calhoun, Deer, Sunset, Oak, …). Cities come from a list of real Indiana place names, plus invented four- and
  five-word names for #6. Context prefixes and suffixes come from a list of benign log fragments that contain none
  of those words.
- **Properties per address case:**
  1. No sensitive token survives (case-insensitive): the street-name words, the house number as a whole token,
     and, when the locality carries state + ZIP, the ZIP and every city word.
  2. The output contains `[redacted-address]` (for the double-serialised encoding, inside the parsed `msg`).
  3. The context prefix survives byte for byte, so the scrubber did not eat leftwards.
  4. Re-scrubbing the output changes nothing.
  5. `assertLinearWork(measureWork(…), input.length)` holds. This is counted work only, with no timing per case.
- **Innocent grammar** (must come out byte-identical, plain and percent×1):
  - bill identifiers (`HB n`, `SB n`, `H.R. n`, `S. n`, `SR n`, `H.Res. n`), alone or followed by a title from the
    fixture titles that the research found unaltered when standing alone;
  - `roll call n`, `119-2-00244`, `IN-CD-07`, `GEOID 18097`, ISO timestamps, `attempt n of m`, `took n ms`;
  - `n votes needed to pass`, `n bills this run`, `HB n Do Pass`, `SB n State highway matters`,
    `4 attempts, in 30000 ms`, `Unit n`.

### 8.2 Acceptance criteria → tests

| Card AC | Test(s) | Tier | Fixtures |
|---|---|---|---|
| 1. Decide each residual | `redaction.residuals.test.ts`: one `describe` per row of 3.1. **Caught** rows assert the R§2.1 inputs come out fully redacted: #1 comma form, #3 the three distinctive-type inputs, #5 all five military inputs, #6 both four-word inputs, #7 plain and double-serialised through `redactSerializedLogLine`. **Accepted** rows are `documents (accepted: <reason>)` tests asserting the current output: #1 no-comma and ZIP-only, #2 all four, #3 `One Microsoft Way`, #4 triple encoding (existing round-2 test referenced, not duplicated), #6 unconfirmed tail, #7 city-only. Also: `redaction.round2.acceptance.test.ts` §1 updated to expect the whole address gone. | unit | none (invented and public-building inputs) |
| 2. Title-case false positives measured; guard tuned or decided | `redaction.bill-titles.test.ts`: over `fixtures/bill-title-samples.json`, the set of identifiers whose `title` is altered equals the 6 known (R§2.2), and whose `identifier + ' ' + title` is altered equals the 18 known. It also asserts the 12 display-form false positives keep their `title` alone unchanged. The trace in 3.2 is quoted in the test header. | unit | **Record** `packages/shared/src/logging/fixtures/bill-title-samples.json`: a read-only `SELECT identifier, title` on dev `justus` (`bills` joined to `legislative_sessions`; 119th Congress and Indiana 2026 Regular Session). Trimmed to rows whose title or display form contains a digit run, a street-type word from either suffix list, a spelled number word, `Box`, `Unit`, `PSC`, `APO`, `FPO` or `USS`, and always including the 18 known hits. The query and the date go in the test header. |
| 3. Worst-case performance bounded or documented | Existing M2-20 linear-work tests (`redaction.test.ts` adversarial ×2, quarter-mebibyte encoded lines; round-2 §5), extended with the new near-miss shapes in section 6. A `redaction.residuals.test.ts` "performance decision" note points at them. | unit | none |
| 4. Property/fuzz test, deterministic seed, in `just check` | `redaction.fuzz.test.ts` (8.1). `seeded-random.test.ts`: same seed gives the same sequence; `integerBelow` stays in range and covers every value of a small bound within 1,000 draws (the old generator would fail this); `pick` and `chance` bounds; `RangeError` cases. | unit | none |
| 5. Compound location keys | `redaction.test.ts` `isLocationKey`. Drops: `zip5`, `zip4`, `zip_5`, `zipPlus4`, `zip_plus_4`, `ZIP5`, `residentZip`, `userZip`, `homeZIP`, `user_zip`, `postal`, `userPostal`, `userLat`, `homeLng`, `user_lat`, `home-lng`, `centroidLon`, `matchedCoords`, `matchedCoordinate`, `addr`, `ipAddr`. Keeps: the existing list plus `plat`, `unzip`, `gzip`, `salon`, `isLong`, `tooLong`, `related`, `legislatorCount`, `violation`. End to end: `redactSerializedLogLine('{"zip5":"46204","userLat":39.7,"homeLng":-86.1,"postal":"46204"}')` drops all four keys. | unit | none |
| 6a. Harness reads before the hook; lines unchanged by the net | `create-unredacted-logger.test.ts`: an address in `msg` reaches the destination unredacted, and no stream option exists. `unredacted-logger-usage.test.ts`: the convention scan. `lookup-command-harness.test.ts`: `findSafetyNetChanges` reports `location-key` for `{"zip5":…}`, `address-shaped-key` for an address key, `value-scrubbed` for an address in `msg`, and `[]` for a clean line and for a line carrying the placeholder. The six geo no-leak sites assert `findSafetyNetChanges(output.logLines())` is `[]`. | unit + integration (the sites' existing tiers) | existing geocoder fixtures |
| 6b. Harness key pattern aligned | `lookup-command-harness.test.ts`: `findLocationLogKeys` agrees with `isLocationKey` on the 5 lists above (the import is the proof; this pins it). | unit | none |
| 6c. First Ctrl-C after the Census answered exits 130 | `run-lookup-command.test.ts`: the Census answers no-match (recorded fixture) and the fake fetch aborts the controller after returning the response. Expect 130, empty stdout, no guidance on stderr, one `address lookup failed` line with `err.code` `GEO_LOOKUP_INTERRUPTED`. `run-lookup-command.integration.test.ts`: Statehouse resolves, and a `DatabaseExecutor` wrapper aborts on its first query (and, in a second case, on the first recent-activity query). Expect 130, empty stdout. `lookup-exit-codes` unit: mapping. | unit + integration | existing `census/fixtures/` |
| 6d. Quoting test to the integration tier | Rename only. `rg -l "execFile\('just'" packages/*/src --glob '!*.integration.test.ts'` returns nothing (checked by the reviewer, not a test). | integration | none |
| 6e. 04:30Z handover case | Already present (`indiana-calendar-date.test.ts:6`). Nothing to add. | — | — |
| 6f. `MAX_RECENT_ACTIVITY_LIMIT` in messages | `lookup-arguments.test.ts`: `LOOKUP_USAGE` contains `<0-${MAX_RECENT_ACTIVITY_LIMIT}>`. `render-lookup-report.test.ts`: the invalid-limit text contains `to ${MAX_RECENT_ACTIVITY_LIMIT}`. | unit | none |
| 6g. Fixtures recorded to a temp dir first | Dev-only script, never run by tests (live Census). Extract the pure decision `planFixtureCommit(problems, temporaryDirectory): { action: 'copy' } \| { action: 'keep-temp'; message }` into `src/testing/fixture-commit-plan.ts` (its own module: importing the recorder runs it against the live Census), tested in `fixture-commit-plan.test.ts`. The file I/O is reviewed by reading. | unit | none |

## 9. Alternatives considered

- **fast-check.** Shrinking would help, but it is a new dependency (orchestrator: no). The grammar plus seeded LCG
  is deterministic and small.
- **Tuning the prefix guard** (for example, no `Dr`/spelled `Street` after a prefix unless a city or ZIP follows).
  This would fix 12 display-form strings that are never logged, but it reopens the cases the guard exists for
  (`Bill 200 W Washington St`). Rejected after the trace in 3.2.
- **A `redact: false` option on `createLogger`.** It would put a production-reachable switch on the one hook that
  cannot be bypassed. A testing-only factory that requires an in-memory destination is safer.
- **Comparing harness lines byte for byte.** Fragile: pino can emit duplicate keys, and `JSON.stringify` reorders
  integer-like keys, without any redaction. Parsed-value comparison is used instead.
- **A third normalisation round, or decoding to a fixed point.** Rejected in 3.1 #4.
- **A log-line size cap** for AC 3. It truncates diagnostics, and linear work is already proven.
- **Catching lowercase everyday-type streets and spelled numbers with any type.** False positives on ordinary log
  prose and titles (3.1 #2, #3).
- **Racing the abort signal against in-flight pg queries.** It needs a query-cancel path for one CLI and saves at
  most one query's latency.
- **Keeping the harness's broader key pattern.** The orchestrator asked for alignment. The broader pattern's only
  extra catches were lowercase-embedded `zip`/`lat`, which needed an allow-list.

## 10. Open questions for Dakota

None blocking. For awareness, these are accepted in this design rather than asked:
- The four accepted residuals in 3.1 (#2 lowercase everyday-type streets, #3 spelled numbers without a distinctive
  type, #4 triple encoding, and the unconfirmed tails of #1/#6/#7).
- The 12 display-form title false positives.
- No log-line size cap.

Schema changes: none. New dependencies: none.

## Amendment at fix pass (2026-12-21)

For the lowercase comma rule (§3.1 row #1), a five-digit number followed by a measurement unit (ms, s, sec, seconds, min, minutes, rows, bytes, KiB, MiB, %) is not a ZIP. A typeless street confirmed only by that rule may not start with a log count noun (`LOG_COUNT_NOUNS`). `3 times, then gave up, in 30000 ms` is now kept. The remaining accepted cost is a count noun off the stoplist followed by a bare five-digit number (`took 7 tries, ok, in 20500`).

### Final pass (2026-12-21)

- **Count nouns:** `LOG_COUNT_NOUNS` adds tries, legislators, sponsorships, actions, districts, positions, summaries, versions, digests, roles, terms and people. It applies to the first noun after the number, even with one adjective between ("7 new pages").
- **Units:** `MEASUREMENT_UNITS` adds milliseconds, KB, MB, GB and GiB.
- **Spelled numbers:** a lowercase spelled house number needs a capitalised street name or a state and ZIP. "found one district in St. Joseph County" is kept, and so is the unconfirmed "sixteen hundred pennsylvania avenue" (now accepted). The capitalised forms are unchanged.
- **Accepted costs:** "took 7 hops, ok, in 20500" and "One Hundred St. Louis fans".
- **Performance (AC 3):** the ZIP and country breaks (`\s*,?\s*` → `\s*(?:,\s*)?`) no longer backtrack quadratically over a whitespace run after an address: 886 ms → 1.5 ms for 16 Ki spaces.
