# M1-07 design — Census geocoder, district resolution, legislator lookup, `lookup` CLI (v0.1 — 2026-09-27)

Status: **proposal, awaiting design approval (Gate 1).** Card: `kanban/cards/M1-07-geocoder-lookup.md`.
Package: `packages/geo`. Designed against `docs/design/M1-03-http-client.md` (provisional, pending
approval) and the M1-02 implementation on `card/M1-02-schema`.

## 1. Context and scope

M1-07 is the product's front door: a resident's address in, their five legislators out. It delivers, in
`packages/geo`:

1. **Geocoder client.** One GET to `geographies/onelineaddress` with fixed `benchmark`, `vintage`,
   `layers=54,56,58` and `format=json`, through the shared `HttpClient` (Census host policy: 2 req/s, 10 s
   per attempt, one retry, query string never logged). A zod schema keeps only what resolution needs: the
   list of matches, each match's layers, and the matched address wrapped in a `Secret`. The input echo,
   coordinates, address components and TIGER line id are dropped at the boundary.
2. **District resolution.** Pure functions over the parsed response. Layer keys are recognized by
   pattern, `CDSESSN` is asserted against the Congress number in the key, `ZZ`/`ZZZ` placeholders are
   detected, and GEOIDs map to the district codes M1-02 seeds. Output:
   `Result<DistrictResolution, ResolutionMiss>`, never a partial result.
3. **Legislator lookup.** Read-only queries return the four `districts` rows for the codes (current
   cycle, GEOID cross-check) and the legislators whose `terms` cover today. There are two entry points:
   `lookupLegislatorsForAddress` and `lookupLegislatorsForDistricts` (for M2's stored districts).
4. **Recent activity.** The last N sponsorships and last N vote positions per legislator.
5. **`lookup` CLI.** `just lookup <address>` with `--json` and `--limit`, one exit code per miss type,
   and no address, or anything derived from one, in any log line.

**Non-goals.**
- Writing anything. `packages/geo` only runs SELECTs. No subscriber, cache, file or log line holds an
  address. M2 owns subscriber storage.
- Caching geocoder results, a fallback geocoder, local point-in-polygon (PostGIS + TIGER), and an Open
  States cross-check (all in §9).
- Reverse lookup (`geographies/coordinates`), batch geocoding, and the structured-address endpoint.
- Choosing a Census vintage by date (research's "`ACS2025_Current` until 2027-01-03"). The vintage is
  fixed at `Current_Current` per CLAUDE.md. Who currently holds a seat comes from `terms`, not from the
  Census layer (§9).
- Loading legislators or terms (M1-04, M1-06), seeding districts (M1-02), a web endpoint (M2), and
  states other than Indiana.
- Detecting "non-exact" matches. `docs/plan/milestone-1.md` asks for typed errors on non-exact matches,
  but the single-address JSON has no match type (research §A2; only the batch CSV has one). The card's
  AC replaces that with "return the matched address for confirmation", which this design does.

**Facts relied on.** Everything here was verified live on 2026-09-26 (research doc) or read from
`card/M1-02-schema`.
- Request: `GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=…&benchmark=Public_AR_Current&vintage=Current_Current&layers=54,56,58&format=json`
  returns 3 layer keys in about 2 KB. Median latency is about 0.3 s, with a tail near 1.2 s. The service
  needs no key, documents no rate limit, and does not support CORS.
- Keys today are `"120th Congressional Districts"` (`GEOID "1807"`, `BASENAME "7"`, `STATE "18"`,
  `CDSESSN "120"`, `CD120 "07"`), `"2026 State Legislative Districts - Upper"` (`GEOID "18046"`,
  `BASENAME "46"`, `SLDU`, `LSY`) and `"… - Lower"` (`SLDL`). `CDnnn` field names are not stable
  (`ACS2025_Current` has no `CD119`), so only `GEOID`, `BASENAME`, `STATE` and `CDSESSN` are read.
- No match is HTTP 200 with `addressMatches: []`: a fake address, a street with no house number, or a
  PO Box. Ambiguous input returns up to 50 matches, each with its own `geographies`. Wrong ZIPs and
  typos are silently corrected, and there is no match-type field.
- A point outside every district of a layer gets a placeholder feature (`GEOID "17ZZ"` / `"17ZZZ"`,
  `BASENAME "… not defined"`). A layer with no feature at all is absent. Unknown `layers=` values are
  ignored silently, and the default 11-layer set comes back instead.
- The response echoes the request: `result.input.address.address` is the resident's input. Validation
  failures are HTTP 400 JSON (`"Address cannot be empty and cannot exceed 100 characters"`).
- M1-02 seeds 160 districts on cycle `'2022'` with codes `IN-CD-07`, `IN-US-SEN`, `IN-SD-46`,
  `IN-HD-97` and GEOIDs `1807`, (none), `18046`, `18097`. `@just-us/db` exports
  `buildIndianaDistrictSeedRows`, `INDIANA_DISTRICT_CYCLE`, `INDIANA_US_SENATE_DISTRICT_CODE`, `seedAll`,
  the tables, `DatabaseExecutor`, and `@just-us/db/testing` (`useTestDatabase`). It does **not** export
  `INDIANA_STATE_FIPS`. Drizzle `date` columns are `'YYYY-MM-DD'` strings. GEOIDs repeat across layers
  (SLDU `18007` is not SLDL `18007`).
- Verified on 2026-09-26 with `just 1.58` and Node 24:
  - The `lookup` recipe line has no `@` prefix, so `just` prints the full command line, address
    included, to stderr before running it.
  - `{{ARGS}}` re-splits a quoted address into words (`1|Example|Rd,|Testville|`).
  - `URLSearchParams` encodes `layers=54,56,58` as `layers=54%2C56%2C58`. Research only tested literal
    commas, so the live test confirms the service still honours it (§8).

### Schema changes

None. Every query in this card is a SELECT against tables in `docs/design/schema.md` as implemented on
`card/M1-02-schema`.

### Requests to M1-03 (the shared HTTP client design is provisional; these are what geo needs from it)

- **R1. No body previews for the Census host.** `HttpStatusError.bodyPreview` and the
  `unexpected-content` miss's `bodyPreview` should be empty when the host policy says the traffic is
  sensitive. Proposal: `logQueryString: false` also means "no body preview", or add a separate
  `captureBodyPreview: false`. The geocoder echoes the input address in its JSON, and an HTML error or
  bot-defence page (the host sets an F5 cookie) could echo it too. Address scrubbing is only a safety
  net, not a control.
- **R2. Logger on stderr.** Add `CreateLoggerOptions.stream: 'stdout' | 'stderr'` (default
  `'stdout'`), honoured in both pretty mode (`pinoPretty({ destination: 2 })`) and JSON mode
  (`pino.destination({ dest: 2 })`). `lookup --json` prints data on stdout, so its logs must go
  elsewhere. Fallback if declined: `createLogger({ destination: process.stderr })`, which loses pretty
  mode.
- **R3. `Secret` covers resident input too.** This is a doc-only change. Geo wraps the input address
  (`'address-input'`) and the matched address (`'matched-address'`) in `createSecret`, so the doc
  comment should say "any sensitive string", not "API key, connection string".
- **R4. Optional API keys (M1-03 open question 4, as the orchestrator recommended).** `just lookup`
  needs only `DATABASE_URL` and `LOG_LEVEL`. If both keys stay required, `lookup` refuses to start
  without two keys it never uses.

Relied on unchanged from M1-03:
- The Census host policy (`perSecond(2, 2)`, `timeoutMs: 10_000`, `maxAttempts: 2`,
  `logQueryString: false`).
- `getJson`, `requireHttpSuccess`, `hasErrorCode`, `JustUsError`, `Result` / `ok` / `err`,
  `createSecret` / `Secret`, `Clock` / `systemClock`, and `replayFetch` / `recordingFetch` /
  `fixtureFileName`.

### Requests to other cards and changes outside `packages/geo`

- **M1-02:** export `INDIANA_STATE_FIPS` from `seed/index.ts` and `src/index.ts`. The constant already
  exists in `seed/indiana-districts.ts`. The change is additive, so M1-07's branch adds it if M1-02
  merges without it.
- **`justfile`** (outside `packages/`, so the orchestrator must OK the implementer touching it): change
  `lookup *ARGS:` so the line reads `@{{node_ts}} packages/geo/src/cli.ts {{ARGS}}`. Without the `@`,
  every lookup prints the resident's address to stderr, and anything capturing stderr logs it.
- **`packages/geo/package.json`:** add `zod ^4.6.5` and `drizzle-orm ^0.45.3` to `dependencies`. Geo
  imports both directly. Both are already in the lockfile through `shared` and `db`, so no new package
  is installed. `commander` is already declared.
- **Convention for M1-04 and M1-06 (terms):** the lookup treats `terms.end_on` as the **last day in
  office, inclusive** (`start_on ≤ today ≤ coalesce(end_on, ∞)`), as the orchestrator specified. Ingest
  should therefore write `end_on = successor.start_on − 1 day`, or the handover day shows both members
  (open question 1).

## 2. Module layout

All paths are under `packages/geo/src/`. The layering is client (`census/`), then mapper
(`districts/`), then read-side loader (`lookup/`), then command (`command/`). Only the client and
loader layers do I/O. Tests are colocated.

```
index.ts                                  public surface for M2: parseAddressInput, lookup functions, types, errors (§3.9)
cli.ts                                    entry run by `just lookup`: parse argv, loadEnv, logger, HttpClient, database; runLookupCommand; exit code
errors.ts                                 GEO_ERROR_CODES, CensusGeographyContractError, DistrictReferenceError
address-input.ts                          AddressInput (branded Secret), parseAddressInput, InvalidAddressInput

census/geocoder-constants.ts              endpoint, fixed query parameters (ordered), CENSUS_ONELINE_ADDRESS_MAX_LENGTH
census/geocoder-response-schema.ts        zod boundary schema → GeocoderResponse (privacy-minimal DTO), MatchedAddress
census/geocoder-client.ts                 buildGeocoderUrl (pure), geocodeAddress (one GET via HttpClient)
census/fixtures/*.json                    five recorded exchanges, M1-03 fixture format v1 (§8.2)

districts/district-seats.ts               DISTRICT_SEATS, CENSUS_DISTRICT_SEATS, SEATS_PER_DISTRICT, EXPECTED_DISTRICT_KIND, DistrictCodeSet
districts/district-layers.ts              the two layer-key patterns, recognizeDistrictLayerKey, locateDistrictLayers
districts/indiana-district-index.ts       (seat, GEOID) → seeded code + number, built once from buildIndianaDistrictSeedRows()
districts/resolve-districts.ts            resolveDistricts: GeocoderResponse → Result<DistrictResolution, ResolutionMiss>

lookup/indiana-calendar-date.ts           indianaCalendarDate(epochMs) → 'YYYY-MM-DD' in America/Indiana/Indianapolis
lookup/find-districts.ts                  findDistrictsByCodes (SELECT), assertCensusGeoidsMatch (pure)
lookup/find-current-legislators.ts        findCurrentLegislators (SELECT terms ⋈ legislators)
lookup/assemble-legislator-lookup.ts      pure: rows → LegislatorLookup; listRepresentations, isRosterComplete
lookup/lookup-legislators.ts              lookupLegislatorsForDistricts, lookupLegislatorsForAddress (composition)
lookup/recent-activity.ts                 listRecentSponsorships, listRecentVotePositions (SELECT)

command/lookup-arguments.ts               commander program (exitOverride, silenced output) + zod → LookupArguments
command/lookup-exit-codes.ts              LOOKUP_EXIT_CODES, exitCodeForMiss, exitCodeForError
command/render-lookup-report.ts           pure text / JSON renderers; the only reveal() of the matched address
command/run-lookup-command.ts             runLookupCommand(dependencies, args, signal) → exit code

testing/geocoder-fixture-addresses.ts     the five fixture inputs and their expected outcomes (tests + recorder share it)
testing/geocoder-fixtures.ts              loadRecordedGeocoderBody(address) + pure JSON transforms for derived variants (§8.3)
testing/record-geocoder-fixtures.ts       dev-only script: re-records census/fixtures from the constant list; takes no argv
testing/lookup-test-data.ts               integration builders: synthetic legislators, terms, bills, sponsorships, votes
```

Tests:

```
address-input.test.ts                                  unit
census/geocoder-response-schema.test.ts                unit (recorded bodies)
census/geocoder-client.test.ts                         unit (replayFetch; fake fetch for retry counts)
census/geocoder-client.live.test.ts                    live, skipped unless LIVE_GEOCODER_TESTS=1
districts/district-layers.test.ts                      unit
districts/indiana-district-index.test.ts               unit
districts/resolve-districts.test.ts                    unit (recorded + derived variants)
lookup/indiana-calendar-date.test.ts                   unit
lookup/assemble-legislator-lookup.test.ts              unit
lookup/lookup-legislators.integration.test.ts          Postgres (seedAll + synthetic legislators/terms) + replayFetch
lookup/recent-activity.integration.test.ts             Postgres
command/lookup-arguments.test.ts                       unit
command/render-lookup-report.test.ts                   unit
command/run-lookup-command.test.ts                     unit: miss paths, database stub that throws if touched
command/run-lookup-command.integration.test.ts         Postgres + replayFetch: end-to-end, no-leak, no-write
```

`*.live.test.ts` is a third test class next to CLAUDE.md's two. It hits the network, is opt-in through
an env flag, and reports as skipped otherwise, so `just check` never touches the network. Everything
under `testing/` is test support compiled with the package, in the same style as `@just-us/db/testing`.
Only the recorder script is ever run with `node`.

## 3. Public interfaces

The code below is real TypeScript, written against the M1-02 code and the M1-03 design. It follows
the project rules: `.js` relative imports, `readonly` by default, explicit return types on exports,
`as const` vocabularies, and no `enum` or parameter properties. Function bodies are omitted where
§4 describes the algorithm.

### 3.1 Address input (`address-input.ts`)

```ts
import { createSecret, err, ok, type Result, type Secret } from '@just-us/shared';
import { CENSUS_ONELINE_ADDRESS_MAX_LENGTH } from './census/geocoder-constants.js';

export const ADDRESS_INPUT_SECRET_LABEL = 'address-input' as const;

declare const addressInputBrand: unique symbol;
/**
 * A resident's one-line address: trimmed, internal whitespace collapsed to single spaces, 1–100
 * characters. Opaque: JSON, template literals, String() and util.inspect print
 * "[redacted address-input]". Only parseAddressInput produces one (brand), so neither an unvalidated
 * string nor a hand-made Secret can reach the geocoder.
 */
export type AddressInput = Secret<typeof ADDRESS_INPUT_SECRET_LABEL> & { readonly [addressInputBrand]: true };

export const INVALID_ADDRESS_REASONS = ['empty', 'too-long'] as const;
export type InvalidAddressReason = (typeof INVALID_ADDRESS_REASONS)[number];

/** Log-safe: says what is wrong, never echoes the input. */
export interface InvalidAddressInput {
  readonly kind: 'invalid-address';
  readonly reason: InvalidAddressReason;
  readonly maxLength: typeof CENSUS_ONELINE_ADDRESS_MAX_LENGTH;
}

/**
 * Validates before anything leaves the process, so the Census's HTTP 400 for empty or over-long
 * input can never occur.
 */
export function parseAddressInput(raw: string): Result<AddressInput, InvalidAddressInput>;
```

### 3.2 Census constants and boundary schema (`census/`)

```ts
// census/geocoder-constants.ts
export const CENSUS_GEOCODER_ENDPOINT =
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress' as const;

/**
 * The fixed query parameters, set after `address` in exactly this order. The order is part of the
 * URL and therefore of the fixture file hash (§8.2).
 */
export const CENSUS_GEOCODER_FIXED_QUERY = [
  ['benchmark', 'Public_AR_Current'], // id 4, the default benchmark
  ['vintage', 'Current_Current'],     // id 4; TIGERweb "Census Current (2026)", January 1, 2026 vintage
  ['layers', '54,56,58'],             // congressional, state senate (upper), state house (lower) in tigerWMS_Current
  ['format', 'json'],                 // mandatory: without it the service answers text/html
] as const satisfies ReadonlyArray<readonly [string, string]>;

/** The service answers HTTP 400 for empty or longer input; parseAddressInput rejects both first. */
export const CENSUS_ONELINE_ADDRESS_MAX_LENGTH = 100;
```

```ts
// census/geocoder-response-schema.ts
import { createSecret, type Secret } from '@just-us/shared';
import { z } from 'zod';

export const MATCHED_ADDRESS_SECRET_LABEL = 'matched-address' as const;
/** The Census's normalized form of what it matched, e.g. "200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204". */
export type MatchedAddress = Secret<typeof MATCHED_ADDRESS_SECRET_LABEL>;

/** A TIGERweb feature, opaque at the boundary; resolve-districts parses only the three district layers. */
export type GeographyFeature = Readonly<Record<string, unknown>>;

export interface GeocoderAddressMatch {
  readonly matchedAddress: MatchedAddress;
  /** Layer name → features. Any layer names and any feature fields are accepted (the Census renames layers). */
  readonly geographies: Readonly<Record<string, ReadonlyArray<GeographyFeature>>>;
}

/**
 * The privacy-minimal DTO. Not declared, so zod strips them before the parse returns:
 *   result.input               — echoes the request, including the resident's address
 *   addressMatches[].coordinates, .addressComponents (street, ZIP), .tigerLine
 */
export interface GeocoderResponse {
  readonly addressMatches: ReadonlyArray<GeocoderAddressMatch>;
}

export const geocoderResponseSchema: z.ZodType<GeocoderResponse> = z
  .object({
    result: z.object({
      addressMatches: z.array(
        z.object({
          matchedAddress: z
            .string()
            .transform((value): MatchedAddress => createSecret(MATCHED_ADDRESS_SECRET_LABEL, value)),
          geographies: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
        }),
      ),
    }),
  })
  .transform((body): GeocoderResponse => ({ addressMatches: body.result.addressMatches }));
```

The boundary tolerates any feature shape on purpose. If the Census ever ignores `layers=`, it returns
its default layers (Combined Statistical Areas, Urban Areas, …), and some of those carry no `STATE`.
A strict per-feature schema would reject a response that still contains every district we need.
Strictness is applied in §3.5, to the three layers resolution actually reads.

### 3.3 Geocoder client (`census/geocoder-client.ts`)

```ts
import { type HttpClient, requireHttpSuccess } from '@just-us/shared';

/**
 * Pure. `address` first, then CENSUS_GEOCODER_FIXED_QUERY in order, via URLSearchParams
 * (spaces → '+', commas → '%2C'). One of the two places in the package that call reveal() (§5.2).
 */
export function buildGeocoderUrl(address: AddressInput): URL;

export interface GeocodeOptions {
  readonly signal?: AbortSignal; // Ctrl-C in the CLI; aborts the request and any backoff sleep
}

/**
 * One GET through the shared client: Census host policy 2 req/s, 10 s per attempt, 2 attempts,
 * query string never logged. Returns the parsed, privacy-minimal response. "No match" is data
 * (addressMatches: []), not an error. Throws M1-03's errors unchanged (HttpRetryExhaustedError,
 * HttpStatusError, HttpSchemaMismatchError, HttpAbortedError), plus HttpMissError from
 * requireHttpSuccess for a 3xx, 404 or HTML body, none of which a healthy geocoder sends.
 */
export async function geocodeAddress(
  http: HttpClient,
  address: AddressInput,
  options?: GeocodeOptions,
): Promise<GeocoderResponse>;
```

### 3.4 Seats, layers, and the Indiana district index (`districts/`)

```ts
// districts/district-seats.ts
import type { Chamber, GovernmentLevel } from '@just-us/db';

/** The four representation slots every Indiana resident has, in display order. */
export const DISTRICT_SEATS = ['congressional', 'usSenate', 'stateSenate', 'stateHouse'] as const;
export type DistrictSeat = (typeof DISTRICT_SEATS)[number];

/** The seats the Census resolves. The US Senate "district" is always the statewide row. */
export const CENSUS_DISTRICT_SEATS = ['congressional', 'stateSenate', 'stateHouse'] as const satisfies ReadonlyArray<DistrictSeat>;
export type CensusDistrictSeat = (typeof CENSUS_DISTRICT_SEATS)[number];

/** Two senators share the statewide row; every Indiana district is single-member. */
export const SEATS_PER_DISTRICT = {
  congressional: 1, usSenate: 2, stateSenate: 1, stateHouse: 1,
} as const satisfies Readonly<Record<DistrictSeat, number>>;

/** The (level, chamber) of the `districts` row each seat must point at. */
export const EXPECTED_DISTRICT_KIND = {
  congressional: { level: 'federal', chamber: 'house' },
  usSenate: { level: 'federal', chamber: 'senate' },
  stateSenate: { level: 'state', chamber: 'senate' },
  stateHouse: { level: 'state', chamber: 'house' },
} as const satisfies Readonly<Record<DistrictSeat, { readonly level: GovernmentLevel; readonly chamber: Chamber }>>;

/**
 * A resident's representation as district codes ('IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97'):
 * what resolution produces and what M2 passes back for stored subscribers.
 */
export type DistrictCodeSet = { readonly [Seat in DistrictSeat]: string };
```

```ts
// districts/district-layers.ts
/** "120th Congressional Districts": group 1 = the Congress number. The suffix is not checked against the number. */
export const CONGRESSIONAL_LAYER_KEY_PATTERN = /^(\d+)(st|nd|rd|th) Congressional Districts$/;
/** "2026 State Legislative Districts - Upper": group 1 = map year, group 2 = chamber. */
export const STATE_LEGISLATIVE_LAYER_KEY_PATTERN = /^(\d{4}) State Legislative Districts - (Upper|Lower)$/;

export interface DistrictLayerKey {
  readonly seat: CensusDistrictSeat;
  readonly key: string;         // the exact key, e.g. '120th Congressional Districts' (log-safe)
  readonly labelNumber: number; // the Congress number (120) or the map year (2026)
}

/** Pure. Any other key ('Census Tracts', a future layer) → null, and is ignored. */
export function recognizeDistrictLayerKey(key: string): DistrictLayerKey | null;

/**
 * Pure. Finds each seat's layer among the geographies keys. At most one key per seat: two
 * ('119th …' and '120th …') throw CensusGeographyContractError('duplicate-layer'). None → absent.
 */
export function locateDistrictLayers(
  keys: Iterable<string>,
): Readonly<Partial<Record<CensusDistrictSeat, DistrictLayerKey>>>;
```

```ts
// districts/indiana-district-index.ts
import { buildIndianaDistrictSeedRows } from '@just-us/db';

export interface IndianaDistrictReference {
  readonly code: string;        // 'IN-SD-46'
  readonly censusGeoid: string; // '18046'
  readonly number: number;      // 46
}

/**
 * Pure lookup into a frozen index built once at module load from buildIndianaDistrictSeedRows()
 * (159 entries; the US Senate row has no GEOID), keyed by the seat's EXPECTED_DISTRICT_KIND plus
 * GEOID. The seat is part of the key because GEOIDs repeat across layers (SLDU 18007 is not
 * SLDL 18007). Using the seed means geo never re-implements the code format.
 */
export function findIndianaDistrictByGeoid(
  seat: CensusDistrictSeat,
  censusGeoid: string,
): IndianaDistrictReference | undefined;
```

### 3.5 Resolution (`districts/resolve-districts.ts`)

```ts
import { INDIANA_STATE_FIPS, INDIANA_US_SENATE_DISTRICT_CODE } from '@just-us/db'; // INDIANA_STATE_FIPS: request to M1-02
import { type Result } from '@just-us/shared';

export interface CensusMapVintage {
  readonly congressNumber: number;     // 120 today: from the layer key, asserted equal to CDSESSN
  readonly stateSenateMapYear: number; // 2026: from "2026 State Legislative Districts - Upper" (informational)
  readonly stateHouseMapYear: number;  // 2026
}

export interface ResolvedDistrictCodes extends DistrictCodeSet {
  /** As the Census returned them; cross-checked against districts.census_geoid by the lookup. */
  readonly censusGeoids: { readonly [Seat in CensusDistrictSeat]: string }; // '1807', '18046', '18097'
  readonly mapVintage: CensusMapVintage;
}

export interface DistrictResolution {
  readonly districts: ResolvedDistrictCodes; // all four codes, always: there is no partial variant
  /**
   * For the resident's confirmation only: the Census silently corrects wrong ZIPs and typos.
   * Never logged, persisted, or copied into an error (§5.2).
   */
  readonly matchedAddress: MatchedAddress;
}

/** The input did not identify exactly one place in Indiana. The resident can act: check the address. */
export type AddressMatchMiss =
  | { readonly kind: 'no-match' }
  | { readonly kind: 'ambiguous'; readonly matchCount: number }      // 2..50; candidates are never returned
  | { readonly kind: 'outside-indiana'; readonly stateFips: string }; // GEOID prefix, e.g. '39'

/**
 * One Indiana place matched, but its geographies do not name all three districts: the card's
 * "typed DistrictResolutionError". Plain data that is returned, never thrown (nothing failed in our
 * code, so there is no stack to keep). No partial codes ever come with it.
 */
export type DistrictResolutionError =
  | { readonly kind: 'layer-missing'; readonly seat: CensusDistrictSeat; readonly presentLayerKeys: ReadonlyArray<string> }
  | { readonly kind: 'placeholder-district'; readonly seat: CensusDistrictSeat; readonly censusGeoid: string }; // '18ZZZ'

export type ResolutionMiss = AddressMatchMiss | DistrictResolutionError;
export type ResolutionMissKind = ResolutionMiss['kind'];
export const RESOLUTION_MISS_KINDS = [
  'no-match', 'ambiguous', 'outside-indiana', 'layer-missing', 'placeholder-district',
] as const satisfies ReadonlyArray<ResolutionMissKind>;

/** The Census's "not defined" feature: '18ZZ' (congressional), '18ZZZ' (state legislative). */
export const PLACEHOLDER_GEOID_PATTERN = /^\d{2}Z+$/;

/**
 * Pure: the checks run in a fixed order (§4.2). Returns a full resolution or a miss.
 * Throws CensusGeographyContractError when the Census data contradicts itself (§5.1).
 */
export function resolveDistricts(response: GeocoderResponse): Result<DistrictResolution, ResolutionMiss>;
```

### 3.6 Legislator lookup (`lookup/`)

```ts
// lookup/indiana-calendar-date.ts
/**
 * Indiana's civil date. Twelve counties keep Central time. Their calendar date differs from
 * Indianapolis's only between 23:00 and 24:00 Central, which does not matter at date granularity.
 */
export const INDIANA_CIVIL_TIME_ZONE = 'America/Indiana/Indianapolis' as const;
/** 'YYYY-MM-DD' for the instant in INDIANA_CIVIL_TIME_ZONE, via Intl.DateTimeFormat#formatToParts. */
export function indianaCalendarDate(epochMs: number): string;
```

```ts
// lookup/assemble-legislator-lookup.ts (types) — rows come from find-districts.ts / find-current-legislators.ts
import type { Chamber, GovernmentLevel } from '@just-us/db';

export interface DistrictSummary {
  readonly id: string;               // districts.id: what M2 writes to subscriber_districts
  readonly code: string;
  readonly name: string;             // "Indiana's 7th congressional district"
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;
  readonly number: number | null;    // null for IN-US-SEN
  readonly censusGeoid: string | null;
  readonly cycle: string;
}
export type DistrictsBySeat = { readonly [Seat in DistrictSeat]: DistrictSummary };

export interface CurrentLegislator {
  readonly legislatorId: string;
  readonly slug: string;
  readonly displayName: string;
  readonly party: string | null;     // terms.party ?? legislators.party
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;         // terms.chamber
  readonly termStartOn: string;      // 'YYYY-MM-DD'
  readonly termEndOn: string | null; // inclusive last day; null = open-ended
}

export interface DistrictRepresentation {
  readonly seat: DistrictSeat;
  readonly district: DistrictSummary;
  readonly seatCount: 1 | 2;                            // SEATS_PER_DISTRICT[seat]
  /**
   * Terms covering asOfDate, most recent start first, then by name. The list is never
   * deduplicated or trimmed: an empty list means a vacancy or data not yet ingested, and more than
   * seatCount means overlapping terms. Both show up as !isRosterComplete, never as a hidden fix.
   */
  readonly legislators: ReadonlyArray<CurrentLegislator>;
}

/** Exactly four districts by construction; five legislators when the roster is complete. */
export interface LegislatorLookup {
  readonly asOfDate: string;
  readonly cycle: string;
  readonly representations: { readonly [Seat in DistrictSeat]: DistrictRepresentation };
}

/** Pure. Groups current legislators by district id into the four seats. */
export function assembleLegislatorLookup(input: {
  readonly districts: DistrictsBySeat;
  readonly legislatorsByDistrictId: ReadonlyMap<string, ReadonlyArray<CurrentLegislator>>;
  readonly asOfDate: string;
  readonly cycle: string;
}): LegislatorLookup;
/** In DISTRICT_SEATS order. */
export function listRepresentations(lookup: LegislatorLookup): ReadonlyArray<DistrictRepresentation>;
/** Every district has exactly seatCount current legislators (1 + 2 + 1 + 1 = 5). */
export function isRosterComplete(lookup: LegislatorLookup): boolean;
```

```ts
// lookup/find-districts.ts
/** One SELECT (§4.1 step 4.5). Throws DistrictReferenceError 'not-found' (listing every missing code) or 'wrong-kind'. */
export async function findDistrictsByCodes(
  db: DatabaseExecutor,
  codes: DistrictCodeSet,
  cycle: string,
): Promise<DistrictsBySeat>;
/** Pure. Throws DistrictReferenceError 'geoid-mismatch' when a Census GEOID differs from districts.census_geoid. */
export function assertCensusGeoidsMatch(
  districts: DistrictsBySeat,
  censusGeoids: ResolvedDistrictCodes['censusGeoids'],
): void;

// lookup/find-current-legislators.ts
/** One SELECT over terms ⋈ legislators; start_on ≤ asOfDate ≤ coalesce(end_on, ∞). Keyed by district id. */
export async function findCurrentLegislators(
  db: DatabaseExecutor,
  districtIds: ReadonlyArray<string>,
  asOfDate: string,
): Promise<ReadonlyMap<string, ReadonlyArray<CurrentLegislator>>>;
```

```ts
// lookup/lookup-legislators.ts
import { type DatabaseExecutor, INDIANA_DISTRICT_CYCLE } from '@just-us/db';
import { type Clock, type HttpClient, type Result } from '@just-us/shared';

export interface DistrictLookupOptions {
  readonly asOfDate: string; // Indiana calendar date, 'YYYY-MM-DD'
  readonly cycle?: string;   // default INDIANA_DISTRICT_CYCLE ('2022'); M2 passes subscribers.district_cycle
}

/**
 * For M2's stored districts (it keeps subscriber_districts.district_id; the codes are one join
 * away). No Census call and no GEOID cross-check, because there is no Census data on this path.
 * Throws DistrictReferenceError.
 */
export async function lookupLegislatorsForDistricts(
  db: DatabaseExecutor,
  codes: DistrictCodeSet,
  options: DistrictLookupOptions,
): Promise<LegislatorLookup>;

export interface AddressLookupDependencies {
  readonly http: HttpClient;               // one per process (M1-03 §4 rule 1)
  readonly db: DatabaseExecutor;
  readonly clock: Pick<Clock, 'now'>;      // asOfDate = indianaCalendarDate(clock.now())
}

export interface AddressLookupOptions {
  readonly signal?: AbortSignal;
  readonly cycle?: string;
}

export interface AddressLookup {
  readonly resolution: DistrictResolution; // codes, GEOIDs, map vintage, matched address (Secret)
  readonly legislators: LegislatorLookup;
}

/**
 * geocode → resolve → districts (with the GEOID cross-check) → current legislators. A miss is
 * returned before any database access. Throws the errors in §5.1.
 */
export async function lookupLegislatorsForAddress(
  dependencies: AddressLookupDependencies,
  address: AddressInput,
  options?: AddressLookupOptions,
): Promise<Result<AddressLookup, ResolutionMiss>>;
```

### 3.7 Recent activity (`lookup/recent-activity.ts`)

```ts
import type { Chamber, DatabaseExecutor, VoteOption } from '@just-us/db';

export const MAX_RECENT_ACTIVITY_LIMIT = 50;

export interface RecentSponsorship {
  readonly billIdentifier: string;   // 'H.R. 1234' | 'HB 1001'
  readonly billTitle: string;
  readonly billSlug: string;         // disambiguates the session: 'hr-1234-119' | 'hb-1001-2026'
  readonly role: string;             // as stored: sponsor | cosponsor | author | coauthor
  readonly isPrimary: boolean;
  /** sponsorships.sponsored_on, else bills.introduced_on (Indiana rarely dates sponsorships); null if neither. */
  readonly activityOn: string | null;
}

export interface RecentVotePosition {
  readonly votedOn: string;
  readonly chamber: Chamber;
  readonly question: string;             // source wording, e.g. 'On Passage', 'HB 1065 - Niemeyer - 3rd Reading'
  readonly result: string;               // source wording
  readonly option: VoteOption;           // yes | no | present | not_voting | excused | other
  readonly billIdentifier: string | null; // null: nominations, cloture, procedural votes
  readonly billTitle: string | null;
}

/** Newest first, withdrawn sponsorships excluded (§4.1 step 5). limit ∈ 1..50, else RangeError (programmer error). */
export async function listRecentSponsorships(
  db: DatabaseExecutor,
  legislatorId: string,
  limit: number,
): Promise<ReadonlyArray<RecentSponsorship>>;

/** Newest first; positions with legislator_id null never match (§4.1 step 5). limit ∈ 1..50. */
export async function listRecentVotePositions(
  db: DatabaseExecutor,
  legislatorId: string,
  limit: number,
): Promise<ReadonlyArray<RecentVotePosition>>;
```

### 3.8 Errors (`errors.ts`)

```ts
import { JustUsError } from '@just-us/shared';

export const GEO_ERROR_CODES = {
  GEO_CENSUS_CONTRACT_VIOLATION: 'GEO_CENSUS_CONTRACT_VIOLATION',
  GEO_DISTRICT_REFERENCE: 'GEO_DISTRICT_REFERENCE',
} as const;
export type GeoErrorCode = (typeof GEO_ERROR_CODES)[keyof typeof GEO_ERROR_CODES];

export const CENSUS_CONTRACT_VIOLATIONS = [
  'duplicate-layer',           // two keys match one seat's layer ('119th …' and '120th …')
  'multiple-features',         // a district layer holds more than one feature for one point
  'malformed-feature',         // GEOID or BASENAME missing or not a string
  'congress-session-mismatch', // CDSESSN missing or ≠ the Congress number in the layer key
  'inconsistent-feature',      // STATE ≠ GEOID prefix, or BASENAME ≠ the seeded number for that GEOID
  'unknown-district',          // an Indiana GEOID with no seeded district ('1810', '18051')
] as const;
export type CensusContractViolation = (typeof CENSUS_CONTRACT_VIOLATIONS)[number];

/** Log-safe by construction: layer keys, field names, GEOIDs, BASENAMEs, zod issue paths and codes. */
export type CensusContractDetail = Readonly<Record<string, string | number | ReadonlyArray<string>>>;

/**
 * The Census response contradicts the contract resolution relies on. That means an upstream
 * change, so an operator must act. Message example:
 * 'Census geocoder broke the district-layer contract (congress-session-mismatch, congressional):
 *  layer "121st Congressional Districts" has CDSESSN "120". See docs/research/census-geocoder-and-indiana-context.md §A5.'
 * context: { violation, seat, ...detail }. The matched address is never an input to this class.
 */
export class CensusGeographyContractError extends JustUsError<typeof GEO_ERROR_CODES.GEO_CENSUS_CONTRACT_VIOLATION> {
  readonly violation: CensusContractViolation;
  readonly seat: CensusDistrictSeat;
  readonly detail: CensusContractDetail;
  constructor(input: {
    readonly violation: CensusContractViolation;
    readonly seat: CensusDistrictSeat;
    readonly detail: CensusContractDetail;
  });
}

export const DISTRICT_REFERENCE_PROBLEMS = ['not-found', 'wrong-kind', 'geoid-mismatch'] as const;
export type DistrictReferenceProblem = (typeof DISTRICT_REFERENCE_PROBLEMS)[number];

/**
 * Our reference data disagrees with the request. Messages:
 *   not-found:      'No districts rows for IN-SD-46, IN-HD-97 (cycle 2022). Seed reference data: npm run -w @just-us/db seed.'
 *   wrong-kind:     'IN-SD-46 was passed as the congressional district but is a state senate district.'
 *   geoid-mismatch: 'districts.census_geoid for IN-CD-07 (cycle 2022) is 1808 but the Census returned 1807.'
 * context: { problem, codes, cycle, ...geoids }.
 */
export class DistrictReferenceError extends JustUsError<typeof GEO_ERROR_CODES.GEO_DISTRICT_REFERENCE> {
  readonly problem: DistrictReferenceProblem;
  readonly codes: ReadonlyArray<string>;
  readonly cycle: string;
  constructor(input: {
    readonly problem: DistrictReferenceProblem;
    readonly codes: ReadonlyArray<string>;
    readonly cycle: string;
    readonly detail?: Readonly<Record<string, string>>;
  });
}
```

### 3.9 CLI and package surface (`command/`, `cli.ts`, `index.ts`)

```ts
// command/lookup-arguments.ts
export const DEFAULT_RECENT_ACTIVITY_LIMIT = 5;
export const LOOKUP_USAGE =
  'Usage: just lookup [--json] [--limit <0-50>] <address...>\n' +
  '  e.g. just lookup 200 W Washington St, Indianapolis, IN 46204';

export interface LookupArguments {
  readonly address: AddressInput;
  readonly json: boolean;
  readonly limit: number; // 0..50; 0 skips recent activity
}

export type LookupArgumentsProblem =
  | { readonly kind: 'help' } // -h/--help: LOOKUP_USAGE on stdout, exit 0
  | { readonly kind: 'usage'; readonly reason: 'missing-address' | 'unknown-option' | 'invalid-limit' }
  | InvalidAddressInput;

/**
 * commander with exitOverride() and configureOutput({ writeOut/writeErr: discard }). Commander's
 * own messages can quote argv (e.g. "unknown option '-Apt'"), so they are replaced by
 * LOOKUP_USAGE plus our reason text. CommanderError codes map as:
 *   commander.helpDisplayed → help;
 *   commander.missingArgument → missing-address;
 *   commander.unknownOption → unknown-option;
 *   commander.optionMissingArgument / commander.invalidArgument → invalid-limit;
 *   any other code → rethrow (programmer error).
 * Variadic <address...> is joined with single spaces, because `just` re-splits a quoted address;
 * `--` ends option parsing for addresses with a leading-dash word.
 * --limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().max(MAX_RECENT_ACTIVITY_LIMIT)).
 * Not z.coerce.number(), which turns '' into 0.
 */
export function parseLookupArguments(argv: ReadonlyArray<string>): Result<LookupArguments, LookupArgumentsProblem>;
```

```ts
// command/lookup-exit-codes.ts
export const LOOKUP_EXIT_CODES = {
  resolved: 0,
  failure: 1,                 // any other thrown error: Census unreachable after retry, database down, env invalid, a bug
  usage: 2,                   // bad flags, missing address, invalid-address (empty / over 100 characters)
  noMatch: 3,
  ambiguousMatch: 4,
  outsideIndiana: 5,
  placeholderDistrict: 6,
  layerMissing: 7,
  censusContractViolation: 8, // CensusGeographyContractError, or HTTP_SCHEMA_MISMATCH from the geocoder call
  districtReferenceData: 9,   // DistrictReferenceError
  interrupted: 130,           // HTTP_ABORTED after Ctrl-C (128 + SIGINT)
} as const;
export type LookupExitCode = (typeof LOOKUP_EXIT_CODES)[keyof typeof LOOKUP_EXIT_CODES];

export function exitCodeForMiss(miss: ResolutionMiss): LookupExitCode;  // exhaustive switch + assertNever
export function exitCodeForError(error: unknown): LookupExitCode;       // via instanceof / hasErrorCode
```

```ts
// command/render-lookup-report.ts
export interface LegislatorActivity {
  readonly sponsorships: ReadonlyArray<RecentSponsorship>;
  readonly votePositions: ReadonlyArray<RecentVotePosition>;
}
export interface LookupReport {
  readonly lookup: AddressLookup;
  readonly activityByLegislatorId: ReadonlyMap<string, LegislatorActivity>; // empty with --limit 0
}

/** Human text for stdout. Reveals the matched address once, in the confirmation line (§4.1 step 6). */
export function renderLookupReportText(report: LookupReport): string;
/** One JSON document for stdout (§4.1 step 6). The only other reveal() of the matched address. */
export function renderLookupReportJson(report: LookupReport): string;
/** One stderr paragraph per miss kind; never mentions the address. */
export function renderMissText(miss: ResolutionMiss | InvalidAddressInput): string;
/** `{"outcome":"<kind>", ...miss fields}` for stdout under --json. */
export function renderMissJson(miss: ResolutionMiss | InvalidAddressInput): string;
/** One stderr line per district whose count ≠ seatCount, e.g. "IN-HD-97: expected 1 current legislator, found 0; has `just ingest indiana` run?" */
export function renderRosterWarnings(lookup: LegislatorLookup): ReadonlyArray<string>;
```

```ts
// command/run-lookup-command.ts
import type { Clock, HttpClient, Logger } from '@just-us/shared';

export interface LookupCommandDependencies {
  readonly http: HttpClient;
  readonly db: DatabaseExecutor;
  readonly clock: Pick<Clock, 'now'>;
  readonly logger: Logger;
  readonly writeStdout: (text: string) => void; // process.stdout.write in cli.ts (console.log is a lint error)
  readonly writeStderr: (text: string) => void;
}

/**
 * Catches everything. A miss becomes its exit code. A thrown error is logged once as `err`
 * (address-free by construction, §5.2), gets one short stderr line, and maps through
 * exitCodeForError.
 */
export async function runLookupCommand(
  dependencies: LookupCommandDependencies,
  args: LookupArguments,
  signal?: AbortSignal,
): Promise<LookupExitCode>;
```

`cli.ts` is untested wiring (§4.1 steps 1–3, 7). `index.ts` exports what M2 needs, and nothing
speculative:
- `parseAddressInput`, `AddressInput`, `InvalidAddressInput`
- `lookupLegislatorsForAddress`, `lookupLegislatorsForDistricts`, `listRepresentations`,
  `isRosterComplete`, `indianaCalendarDate`
- the types in §3.4–3.6
- `RESOLUTION_MISS_KINDS`, `DISTRICT_SEATS`
- `listRecentSponsorships`, `listRecentVotePositions` and their row types
- `CensusGeographyContractError`, `DistrictReferenceError`, `GEO_ERROR_CODES`

`geocodeAddress` and `resolveDistricts` stay module-level exports for tests. Nothing outside the
package needs them yet.

## 4. Data flow

### 4.1 Main path: `just lookup "200 W Washington St, Indianapolis, IN 46204" --limit 3`

1. **`just`** runs `@node --conditions=development --import tsx packages/geo/src/cli.ts 200 W Washington St, Indianapolis, IN 46204 --limit 3`.
   After the `@` change, nothing is echoed. The address arrives as seven words.
2. **Arguments (`cli.ts` → `parseLookupArguments`).**
   - commander collects `--json`, `--limit`, and the variadic `<address...>`.
   - The words are joined with `' '`, then `parseAddressInput` trims, collapses whitespace, checks
     1–100 characters, and wraps the result in `AddressInput`. The raw string is not kept anywhere
     else.
   - Problems exit **2** with `LOOKUP_USAGE` and our reason on stderr; `--help` exits 0. Nothing has
     been loaded, so `--help` works without a `.env`.
3. **Wiring (`cli.ts`).**
   - `env = loadEnv()`: `DATABASE_URL` and `LOG_LEVEL`, see R4.
   - `logger = createLogger({ level: env.LOG_LEVEL, stream: 'stderr', bindings: { component: 'lookup' } })` (R2).
   - `http = createHttpClient({ logger })`.
   - `database = createDatabase({ connectionString: env.DATABASE_URL.reveal() })`. The pool connects
     lazily, so a miss never opens a connection.
   - An `AbortController` is aborted by `process.once('SIGINT', …)`. A second Ctrl-C gets Node's
     default exit.
4. **`runLookupCommand` → `lookupLegislatorsForAddress`:**
   1. `asOfDate = indianaCalendarDate(clock.now())`, e.g. `'2026-09-27'`.
   2. `url = buildGeocoderUrl(address)`: `address.reveal()` goes straight into `url.searchParams.set('address', …)`,
      then `benchmark`, `vintage`, `layers`, `format` in that order.
   3. `http.getJson(url, geocoderResponseSchema, { signal })`. M1-03 handles:
      - the token bucket (2/s);
      - one attempt with a 10 s timeout, retried once on 408/425/429/500/502/503/504, network failure
        or timeout;
      - `meta.endpoint` = `GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress`,
        with no query;
      - a JSON check, then zod.

      The schema wraps `matchedAddress` in a `Secret` and strips `result.input`, `coordinates`,
      `addressComponents` and `tigerLine`. `requireHttpSuccess` turns any `HttpMiss` into a throw.
   4. `resolveDistricts(response)` (§4.2). A miss returns `err(miss)` at this point, with no database
      access.
   5. `findDistrictsByCodes(db, codes, cycle = INDIANA_DISTRICT_CYCLE)`:
      ```sql
      select id, code, name, level, chamber, number, census_geoid, cycle
      from districts
      where cycle = $1 and code = any($2)          -- the four codes; unique (code, cycle)
      ```
      Rows are keyed by seat. A missing code throws `DistrictReferenceError('not-found')` listing every
      missing code. A row whose `(level, chamber)` differs from `EXPECTED_DISTRICT_KIND[seat]` throws
      `'wrong-kind'`.
   6. `assertCensusGeoidsMatch(districts, resolution.districts.censusGeoids)`. For the three Census
      seats `districts.census_geoid` must equal the Census GEOID, else `'geoid-mismatch'`.
   7. `findCurrentLegislators(db, fourDistrictIds, asOfDate)`:
      ```sql
      select t.district_id, t.chamber, coalesce(t.party, l.party) as party, t.start_on, t.end_on,
             l.id, l.slug, l.display_name, l.level
      from terms t
      join legislators l on l.id = t.legislator_id
      where t.district_id = any($1)
        and t.start_on <= $2
        and (t.end_on is null or t.end_on >= $2)   -- end_on is the inclusive last day in office
      order by t.district_id, t.start_on desc, l.display_name
      ```
      `legislators.is_active` is deliberately **not** filtered. The AC says "current via `terms`", and a
      disagreement between the two should show up in the output, not be hidden.
   8. `assembleLegislatorLookup(...)` returns `ok({ resolution, legislators })`.
5. **Recent activity** (only when `limit > 0`). For each current legislator, normally five, with
   `Promise.all` inside the pool's 10 connections:
   ```sql
   -- listRecentSponsorships($legislatorId, $limit)
   select b.identifier, b.title, b.slug, s.role, s.is_primary,
          coalesce(s.sponsored_on, b.introduced_on) as activity_on
   from sponsorships s
   join bills b on b.id = s.bill_id
   where s.legislator_id = $1 and s.withdrawn_on is null
   order by activity_on desc nulls last, b.latest_action_on desc nulls last, b.identifier
   limit $2;

   -- listRecentVotePositions($legislatorId, $limit)
   select v.voted_on, v.chamber, v.question, v.result, vp.option, b.identifier, b.title
   from vote_positions vp
   join votes v on v.id = vp.vote_id
   left join bills b on b.id = v.bill_id           -- votes without bills are legitimate
   where vp.legislator_id = $1
   order by v.voted_on desc, v.voted_at desc nulls last, v.roll_call_number desc nulls last, v.source_id
   limit $2;
   ```
   Both queries are served by the existing `sponsorships_legislator_idx` and
   `vote_positions_legislator_idx`. Each legislator has at most a few hundred rows.
6. **Output.**
   - A miss writes `renderMissText` to stderr, or `renderMissJson` to stdout under `--json`, and
     returns `exitCodeForMiss`.
   - Otherwise stdout gets the report, and stderr gets one `renderRosterWarnings` line per incomplete
     district. The exit code is **0** even with warnings: a vacancy is a legitimate state, and M1-08's
     QA report owns data completeness.

   Text, with illustrative names:
   ```
   Census matched: 200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204
     Not your address? Re-run with the street, city, and ZIP code.

   Districts (map cycle 2022; Census layers: 120th Congress, 2026 state legislative)
     IN-CD-07   Indiana's 7th congressional district
     IN-US-SEN  Indiana (statewide, U.S. Senate)
     IN-SD-46   Indiana Senate District 46
     IN-HD-97   Indiana House District 97

   Legislators on 2026-09-27
     <name> (Democratic) · U.S. House · IN-CD-07
       Sponsored  2026-07-14  H.R. 1234  <title>  (sponsor)
       Voted      2026-09-24  Yes  On Passage · H.R. 5678 <title> · Passed
     <name> (Republican) · U.S. Senate · IN-US-SEN
       …
     <name> (Republican) · U.S. Senate · IN-US-SEN
       …
     <name> (Democratic) · Indiana Senate · IN-SD-46
       …
     <name> (Democratic) · Indiana House · IN-HD-97
       Sponsored  none on record
       Voted      none on record
   ```

   JSON (`--json`), one document:
   ```json
   {"outcome":"resolved","matchedAddress":"200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204","asOfDate":"2026-09-27",
    "cycle":"2022","mapVintage":{"congressNumber":120,"stateSenateMapYear":2026,"stateHouseMapYear":2026},
    "rosterComplete":true,
    "districts":[{"seat":"congressional","code":"IN-CD-07","name":"Indiana's 7th congressional district",
      "censusGeoid":"1807","seatCount":1,
      "legislators":[{"slug":"…","name":"…","party":"Democratic","level":"federal","chamber":"house",
        "termStartOn":"2025-01-03","termEndOn":null,
        "recentSponsorships":[{"billIdentifier":"H.R. 1234","billTitle":"…","billSlug":"hr-1234-119",
          "role":"sponsor","isPrimary":true,"activityOn":"2026-07-14"}],
        "recentVotes":[{"votedOn":"2026-09-24","chamber":"house","question":"On Passage","result":"Passed",
          "option":"yes","billIdentifier":"H.R. 5678","billTitle":"…"}]}]}, …three more…]}
   ```
   A miss under `--json` looks like `{"outcome":"ambiguous","matchCount":3}`.
7. **Log.** Exactly one `info` line per run on stderr: `{"component":"lookup","outcome":"resolved",
   "districtCodes":["IN-CD-07","IN-US-SEN","IN-SD-46","IN-HD-97"],"congressNumber":120,
   "legislatorCount":5,"rosterComplete":true,"durationMs":412,"msg":"address lookup finished"}`.
   - A miss logs `{"outcome":"ambiguous","matchCount":3,…}`.
   - An error logs `{"outcome":"failed","err":{…}}` at `error`.
   - At `debug`, M1-03 adds `{ endpoint, status, attempts, durationMs, bodyBytes }` with the query-less
     endpoint.
   - `finally`: `database.close()`, then `process.exitCode = code`. There is no `process.exit()`, so
     sync pino streams drain.

### 4.2 Resolution: order of checks (`resolveDistricts`, pure)

```
1. n = addressMatches.length
     n = 0 → err { kind: 'no-match' }
     n > 1 → err { kind: 'ambiguous', matchCount: n }
2. match = addressMatches[0]
   located = locateDistrictLayers(Object.keys(match.geographies))       ─ throws duplicate-layer
3. for seat in CENSUS_DISTRICT_SEATS with a located key:
     features = match.geographies[key]
       length 0 → the layer counts as absent (the observed form is a missing key; empty is treated alike)
       length > 1 → throw multiple-features { layerKey, featureCount }
     parse features[0] with districtFeatureSchema =
       z.object({ GEOID: z.string().regex(/^\d{2}[0-9A-Z]+$/), BASENAME: z.string(),
                  STATE: z.string().optional(), CDSESSN: z.string().optional() })
       failure → throw malformed-feature { layerKey, issues: ['GEOID: invalid_type', …] }   (paths and codes only)
4. any parsed GEOID prefix (2 chars) ≠ INDIANA_STATE_FIPS  → err { kind: 'outside-indiana', stateFips }
     (first, because for an Ohio address "outside Indiana" is the true explanation whatever else is wrong)
5. any seat without a layer → err { kind: 'layer-missing', seat: first in CENSUS_DISTRICT_SEATS order,
                                    presentLayerKeys: sorted keys of match.geographies }
6. any GEOID matching PLACEHOLDER_GEOID_PATTERN → err { kind: 'placeholder-district', seat: first in order, censusGeoid }
7. for each of the three real features (each failure throws CensusGeographyContractError):
     congressional: CDSESSN present and Number(CDSESSN) === located.congressional.labelNumber
                                                             else congress-session-mismatch { layerKey, cdsessn }
     STATE present ⇒ STATE === GEOID prefix                  else inconsistent-feature { layerKey, state, geoid }
     reference = findIndianaDistrictByGeoid(seat, GEOID)     undefined ⇒ unknown-district { layerKey, geoid }
     /^\d+$/.test(BASENAME) && Number(BASENAME) === reference.number
                                                             else inconsistent-feature { layerKey, basename, geoid }
8. ok({ districts: { congressional, usSenate: INDIANA_US_SENATE_DISTRICT_CODE, stateSenate, stateHouse,
                     censusGeoids, mapVintage: { congressNumber: CD labelNumber,
                                                 stateSenateMapYear, stateHouseMapYear } },
        matchedAddress: match.matchedAddress })
```

The function has one success exit (step 8), which needs all three references. So a partial result is
impossible by construction, not only by test. Steps 4–6 each scan all three seats before moving to the
next check, so the reported miss does not depend on key order in the JSON.

### 4.3 M2's path (context only, not built here)

- **Signup:**
  1. The form input goes through `parseAddressInput`, then `lookupLegislatorsForAddress`.
  2. The page shows `matchedAddress.reveal()` and the five legislators.
  3. On confirmation M2 writes the four `representations[seat].district.id` to `subscriber_districts`
     and `legislators.cycle` to `subscribers.district_cycle`.
  4. The address and the matched address die with the request.
- **Later (manage page):** the stored districts are joined back to their codes, then
  `lookupLegislatorsForDistricts(db, codes, { asOfDate, cycle: subscriber.district_cycle })`.
- **Resolution misses** map to form messages from the same `renderMissText` wording.

### 4.4 Fixture recording (dev only)

`node --conditions=development --import tsx packages/geo/src/testing/record-geocoder-fixtures.ts`

1. Build `createHttpClient({ fetch: recordingFetch({ directory: 'packages/geo/src/census/fixtures' }) })`.
2. For each entry in `GEOCODER_FIXTURE_ADDRESSES` (the constant list in
   `testing/geocoder-fixture-addresses.ts`), call `geocodeAddress`, then `resolveDistricts`.
3. Check that the outcome equals the entry's `expected`, and that the response had exactly the three
   district layer keys.
4. On any difference, print the difference, exit 1, and tell the developer not to commit.

The script takes **no arguments**, so it cannot write a resident's address to disk. It is never run by
tests or by the CLI.

There is no `--since` or incremental path: a lookup is a stateless read (§6).

## 5. Error taxonomy

The rule comes from CLAUDE.md and M1-03 §6. A result is **returned** when the caller has a sensible
branch for it: the resident can fix the input, or the UI can say "we could not place this address". A
`JustUsError` is **thrown** when the only sane response is to stop and alert an operator, because an
upstream contract changed or our reference data is wrong. Every outcome, returned or thrown, produces
one log line and a distinct exit code. None is swallowed.

### 5.1 Table

| Situation | Modelled as | Kind / code | Exit |
|---|---|---|---|
| Address empty or whitespace-only; longer than 100 characters | `Err<InvalidAddressInput>` from `parseAddressInput`, before any network call | `invalid-address` (`empty` / `too-long`) | 2 |
| Missing address, unknown option, `--limit` not an integer in 0–50 | `Err<LookupArgumentsProblem>` | `usage` (`missing-address` / `unknown-option` / `invalid-limit`) | 2 |
| `addressMatches: []` | `Err<ResolutionMiss>` | `no-match` | 3 |
| 2–50 matches | `Err<ResolutionMiss>` | `ambiguous` (`matchCount`) | 4 |
| The match's district GEOIDs belong to another state | `Err<ResolutionMiss>` | `outside-indiana` (`stateFips`) | 5 |
| `ZZ`/`ZZZ` placeholder in any district layer | `Err<DistrictResolutionError>` | `placeholder-district` (`seat`, `censusGeoid`) | 6 |
| A district layer absent (or present but empty) | `Err<DistrictResolutionError>` | `layer-missing` (`seat`, `presentLayerKeys`) | 7 |
| Two keys for one seat; more than one feature; malformed feature; `CDSESSN` absent or ≠ the Congress number in the key; `STATE`/`BASENAME` inconsistent with `GEOID`; an Indiana GEOID with no seeded district | throw | `GEO_CENSUS_CONTRACT_VIOLATION` (`violation`, `seat`, `detail`) | 8 |
| Envelope fails `geocoderResponseSchema` (no `result`, `addressMatches` not an array, a match without `geographies`) | throw (M1-03) | `HTTP_SCHEMA_MISMATCH` | 8 |
| A resolved code has no `districts` row for the cycle; a row of the wrong kind; `census_geoid` ≠ the Census GEOID | throw | `GEO_DISTRICT_REFERENCE` (`problem`, `codes`, `cycle`) | 9 |
| A district with fewer or more current terms than seats | data: `isRosterComplete(lookup) === false`, one stderr warning per district | — | 0 |
| 408/425/429/500/502/503/504, network failure or timeout, still failing after the one retry | throw (M1-03) | `HTTP_RETRY_EXHAUSTED` (attempt history, query-less endpoint) | 1 |
| Any other 4xx or 5xx, e.g. 501 (a 400 cannot happen, because input is validated first) | throw (M1-03) | `HTTP_STATUS` | 1 |
| 3xx, 404, or an HTML/non-JSON 200 (outage or bot-defence page) | M1-03 miss, then `requireHttpSuccess` throws | `HTTP_UNEXPECTED_MISS` | 1 |
| Ctrl-C during the request or a backoff sleep | throw (M1-03) | `HTTP_ABORTED` | 130 |
| `DATABASE_URL` missing or invalid | throw at startup | `ENV_INVALID` | 1 |
| Database unreachable, or a query fails | `pg` error, propagated unchanged | — | 1 |
| `listRecent*` called with a limit outside 1–50; a seat value outside the vocabulary | `RangeError` / `assertNever` | programmer error | 1 |

**Why `layer-missing` is returned but a `CDSESSN` mismatch is thrown.**
- The AC asks for a missing layer to come back as a typed result, and there is a real branch for it.
  The resident sees "we could not determine your state house district", and the operator sees exit 7
  with the layer keys that did arrive, pointing straight at a Census layer-id change.
- A `CDSESSN` mismatch, a duplicate layer or an impossible GEOID means the response contradicts itself.
  No reading of it is safe, and no UI branch helps the resident.
- Both still end in "no districts". The difference is who can act.

### 5.2 How the address stays out of logs, storage, and errors

The AC's "never logged or persisted" rests on eight mechanisms, listed here from the strongest. The
first six are controls. M1-03's redaction (item 8) is only a safety net.

1. **Opaque types.** The input is an `AddressInput` and the match is a `MatchedAddress`, both M1-03
   `Secret`s. `JSON.stringify`, template literals, `String()`, `util.inspect` and pino's serializer
   print `[redacted address-input]` / `[redacted matched-address]`. Two things follow:
   - `logger.info({ resolution })` or `{ args }` cannot leak by accident.
   - Outside tests, `.reveal()` on an address is called in exactly two modules: `buildGeocoderUrl`
     (into a `URL` only the HttpClient sees) and `render-lookup-report.ts` (the stdout confirmation line
     and the `--json` field). The reviewer checks this with
     `rg -n '\.reveal\(\)' packages/geo/src --glob '!**/*.test.ts'`, which should show those two plus
     `env.DATABASE_URL.reveal()` in `cli.ts`.
2. **Boundary stripping.** `geocoderResponseSchema` never declares `result.input` (the input echo),
   `coordinates`, `addressComponents` (street name, ZIP) or `tigerLine`, so zod drops them. The plain
   matched-address string exists only inside the zod transform that wraps it.
3. **Shapes with no slot for it.** `ResolutionMiss`, `InvalidAddressInput`, `LookupArgumentsProblem`,
   `CensusGeographyContractError` and `DistrictReferenceError` have no field that could hold an
   address. `ambiguous` carries a count, never the candidates. The error classes are only constructed
   from layer keys, GEOIDs, BASENAMEs and codes, and `resolveDistricts` never reads `matchedAddress`
   except to pass it through on success.
4. **Transport.** The Census host policy has `logQueryString: false`, so `meta.endpoint`, every
   M1-03 log line and every M1-03 error carry the query-less endpoint. R1 closes the one remaining
   M1-03 path: body previews.
5. **No writes.** `packages/geo` issues SELECTs only. An integration test (§8.5) snapshots `count(*)`
   of every table (`listSchemaTableNames()`) before and after both lookup entry points and asserts they
   are equal. The reviewer confirms there is no `insert(`/`update(`/`delete(` outside `src/testing/`.
6. **Terminal and argv.**
   - The `@` justfile change stops `just` echoing the command line.
   - Commander's error text, which can quote argv, is replaced by fixed usage text.
   - Shell history is outside our control, since the operator typed the command.
7. **What the CLI logs instead.** It logs the outcome kind, district codes (the granularity we would
   store for a subscriber anyway), `congressNumber`, counts and durations. There is **no hash of the
   address**: Indiana's roughly 3 million address points can be enumerated, so a hash is reversible,
   and it would be a stable identifier linking lookups. There is no request id either, because a
   one-shot CLI does not need correlation.
8. **Safety net.** M1-03's `hooks.streamWrite` redaction drops `address*`/`zip`/`lat`/`lng` keys and
   scrubs street-address patterns. We never rely on it. One residual path remains: an undici network
   error's `cause` message. undici messages name the host, not the query, and this net covers the rest.

**Tests that prove it** (§8): the no-leak test, the schema-stripping test, the no-write snapshot, and a
`Secret` serialization test for both labels.

## 6. Idempotency, rate limits, and retries

- **Statelessness replaces idempotency.** `packages/geo` holds nothing between calls:
  - no writes, only SELECTs;
  - no cache;
  - no files (only the dev recorder writes, and only fixtures for its constant public addresses);
  - no mutable module state (the district index is frozen and built from pure seed data).

  Running the same lookup twice gives the same output unless the Census or the database changed in
  between. The ingest sense of "re-run is a no-op" does not apply.
- **Rate limit.** M1-03's per-host token bucket allows 2 req/s with a burst of 2 on
  `geocoding.geo.census.gov`, the "polite" rate for an undocumented service. The CLI makes exactly one
  geocoder request per run. M2 must keep one `HttpClient` per process (M1-03 §4 rule 1), so concurrent
  signups queue at 2/s. The queueing latency under load is M2's concern.
- **Timeout.** 10 s per attempt (host policy). The worst case before exit 1 is about 10 s + ≤ 1 s
  jittered backoff + 10 s ≈ 21 s. Ctrl-C aborts sooner (exit 130).
- **Retries.** `maxAttempts: 2`, so exactly one retry, on M1-03's retryable set: 408, 425, 429, 500,
  502, 503, 504, network failure, timeout.
  - This is a superset of the card's "5xx/network". The three extra statuses are transient by
    definition, and a `Retry-After` over 120 s fails fast.
  - **Never retried:** 400 (and it cannot occur, because input is validated first), any other 4xx, a
    schema mismatch, unexpected content, an abort, and **a 200 with `addressMatches: []`**. A no-match
    is an HTTP success whose meaning is decided afterwards by the pure resolver, which the HTTP layer
    cannot see. Retrying it would return the same no-match (the service is deterministic for a given
    input) and hand the resident's address to the Census a second time for nothing.
- **Database.** The address path makes two reads, and `--limit > 0` adds up to ten indexed reads, run
  concurrently in a pool of 10 (M1-02 defaults, 5 s connection timeout).

## 7. Configuration

**Environment** (parsed once by M1-03's `loadEnv()`; nothing in geo reads `process.env` except the live
test's flag):

| Variable | Needed by `lookup` | Notes |
|---|---|---|
| `DATABASE_URL` | yes | `Secret`, revealed only at `createDatabase` in `cli.ts` |
| `LOG_LEVEL` | no (default `info`) | `debug` adds M1-03's per-request line, with the query-less endpoint |
| `CONGRESS_API_KEY`, `OPENSTATES_API_KEY` | no | unused by geo; optional once R4 lands |
| `TEST_DATABASE_URL` | integration tests only | M1-02's `useTestDatabase()` |
| `LIVE_GEOCODER_TESTS` | no | `1` enables the single live test (§8.6). A test switch, not app config, so it is read with `process.env` in the test file and not added to `envSchema`. Keep it out of `.env`, or every `just test` touches the network |

The geocoder needs no key. There is no env override for the geocoder URL, benchmark, vintage or layers:
tests inject `fetch` rather than a URL, and changing any of those values can move residents between
districts, so each change should be a reviewed code change.

**CLI** (`just lookup [--json] [--limit <n>] <address...>`):

| Flag | Default | Notes |
|---|---|---|
| `<address...>` | required | Words joined with single spaces, then 1–100 characters after trimming. Put `--` before the address if a word starts with `-` |
| `--json` | `false` | One JSON document on stdout, for success or a miss (§4.1 step 6); logs go to stderr |
| `--limit <n>` | `5` | Integer 0–50: recent sponsorships and recent votes per legislator (each). `0` skips both queries |
| `-h`, `--help` | — | `LOOKUP_USAGE` on stdout, exit 0, without loading `.env` |

**Constants, not configuration:**
- `CENSUS_GEOCODER_ENDPOINT`, `CENSUS_GEOCODER_FIXED_QUERY`, `CENSUS_ONELINE_ADDRESS_MAX_LENGTH` (100);
- `INDIANA_CIVIL_TIME_ZONE`, `DEFAULT_RECENT_ACTIVITY_LIMIT` (5), `MAX_RECENT_ACTIVITY_LIMIT` (50);
- the default cycle `INDIANA_DISTRICT_CYCLE` (`'2022'`, from `@just-us/db`);
- the Census host policy (M1-03 `DEFAULT_HOST_POLICIES`).

## 8. Test plan

Unit tests (`*.test.ts`) do no I/O. The HTTP client is M1-03's real `createHttpClient` over `replayFetch`
or a fake `FetchFunction`, with an instant clock (`{ now: () => FIXED_NOW, sleep: () => Promise.resolve() }`)
and a fixed `FIXED_NOW = Date.parse('2026-09-27T15:00:00Z')`. Integration tests
(`*.integration.test.ts`) use M1-02's `useTestDatabase()` and `seedAll(db)`, plus synthetic
legislators such as "Test Representative CD-07" from `testing/lookup-test-data.ts`. They need no real
people, so they cannot go stale when rosters turn over. The live test (§8.6) is the only network test.

### 8.1 Acceptance criteria → tests

| # | Acceptance criterion (card) | Tests |
|---|---|---|
| 1 | The four research addresses resolve as recorded: Statehouse → 7/46/97; 101 W Ohio → 7/46/97; 2405 N Wells, Fort Wayne → 3/16/82; 100 N Main, Nashville → 9/44/62 | See row 1 details below |
| 2 | Layer keys matching the two patterns are accepted regardless of number/year; a missing layer or `ZZZ` placeholder yields a typed `DistrictResolutionError`, never a partial result | See row 2 details below |
| 3 | No match and multiple matches are typed results; the matched address is returned to the caller for confirmation and is never logged or persisted | See row 3 details below |
| 4 | Resolution returns exactly four `districts` rows (CD, US Senate statewide, SD, HD) and lookup returns their current legislators via `terms` | See row 4 details below |
| 5 | Unit tests use recorded geocoder fixtures; one opt-in live test guarded by an env flag | Fixtures §8.2, recorded with M1-03 `recordingFetch`. Variants §8.3, derived in code from recorded bytes, so no fabricated file is committed. Live test §8.6: `census/geocoder-client.live.test.ts`, skipped unless `LIVE_GEOCODER_TESTS=1` |
| 6 | `just check` green | Not a test. The implementer runs `just check` and the tester re-runs it. Both also run the live test once (`LIVE_GEOCODER_TESTS=1 just test packages/geo/src/census/geocoder-client.live.test.ts`) and report the result in their hand-back; the orchestrator records it on the card |

**Row 1 (the four addresses).**
- `districts/resolve-districts.test.ts` › *resolves each recorded address*: for every expected entry in
  `GEOCODER_FIXTURE_ADDRESSES`, `loadRecordedGeocoderBody(address)` → `geocoderResponseSchema.parse` →
  `resolveDistricts` → `ok` with the codes, GEOIDs (`1807/18046/18097`, `1803/18016/18082`,
  `1809/18044/18062`), `usSenate: 'IN-US-SEN'` and `mapVintage {120, 2026, 2026}`.
- In the same test, Nashville's `matchedAddress.reveal()` is `'100 MAIN ST, NASHVILLE, IN, 47448'`.
  The directional was dropped, which is why the echo matters.
- `census/geocoder-client.test.ts` › *geocodes each fixture address through replayFetch*:
  `geocodeAddress(http, unwrapOrThrow(parseAddressInput(address)))` must hit the recorded file, which proves the URL
  construction (parameter order and encoding). It then resolves to the same codes.
- `lookup/lookup-legislators.integration.test.ts` › Statehouse end-to-end (row 4).

**Row 2 (layer patterns, missing layers, placeholders).**
- `districts/district-layers.test.ts`, table-driven:
  - Accepted, with the right seat and `labelNumber`: `119th`, `120th`, `121st`, `122nd`, `123rd`,
    `101st`, `111th Congressional Districts`, and `2024`/`2026`/`2028 State Legislative Districts -
    Upper|Lower`.
  - Rejected (`null`): `Congressional Districts`, `120th Congressional District`,
    `120TH Congressional Districts`, `120th Congressional Districts ` (trailing space),
    `26 State Legislative Districts - Upper`, `2026 State Legislative Districts - Upper (2024)`,
    `Census Tracts`, `Unified School Districts`.
  - `locateDistrictLayers` with both `119th …` and `120th …` throws `duplicate-layer`.
- `districts/resolve-districts.test.ts` over the §8.3 variants:
  - `119th`/`121st` keys with a matching `CDSESSN`, and `2024`/`2028` legislative keys → the same codes;
    `mapVintage` carries the new numbers.
  - Each seat's layer removed → `err layer-missing` naming that seat and the remaining keys. An empty
    array → `layer-missing`.
  - `18ZZ` in the congressional layer, `18ZZZ` in upper and in lower → `err placeholder-district` with
    seat and GEOID.
  - **Never partial**, one table-driven assertion over *every* variant: the result is either `ok` with
    four non-empty codes and three GEOIDs, or `err` with no `value` property.
  - Contract throws:
    - `121st` with `CDSESSN "120"`, or no `CDSESSN` → `congress-session-mismatch`;
    - two features → `multiple-features`;
    - numeric `GEOID` → `malformed-feature`;
    - `BASENAME "8"` with `GEOID "1807"`, or `STATE "17"` with `GEOID "1807"` → `inconsistent-feature`;
    - `GEOID "1810"` → `unknown-district`.
  - An extra layer (`Unified School Districts`) and extra fields (`CD121`, `NEWFIELD`) are ignored and
    give the same result.

**Row 3 (misses, and the matched address).**
- **Typed results.** `resolve-districts.test.ts`:
  - The recorded no-match body → `err { kind: 'no-match' }`.
  - The derived 2-match and 50-match bodies → `err { kind: 'ambiguous', matchCount }`, and
    `JSON.stringify(miss)` contains no fragment of any candidate.
  - The derived Ohio body → `outside-indiana '39'`.
- **Returned for confirmation.** For the Statehouse, `resolution.matchedAddress.reveal()` equals the
  Census string, while `JSON.stringify`, a template literal and `util.inspect` of the resolution show
  `[redacted matched-address]` and never `WASHINGTON`.
- **Never logged:** the no-leak test (§8.5).
- **Stripped at the boundary.** `census/geocoder-response-schema.test.ts`: the parsed Statehouse DTO
  has no `input`, `coordinates`, `addressComponents` or `tigerLine` at any depth, and its JSON contains
  none of `46204`, `-86.161793420796`, `39.767220924862`.
- **Never persisted:** the row-count snapshot (§8.5).

**Row 4 (four districts, current legislators).** `lookup/lookup-legislators.integration.test.ts`:
- The Statehouse via `replayFetch` gives four districts, `IN-CD-07`, `IN-US-SEN`, `IN-SD-46`,
  `IN-HD-97`, with `census_geoid` `1807`, `null`, `18046`, `18097` and cycle `'2022'`. It gives five
  legislators (1/2/1/1) and `isRosterComplete` is true.
- Term boundaries with `asOfDate` `2026-09-27`:
  - a term that ended 2026-09-26 is excluded, and one starting 2026-09-28 is excluded;
  - a term ending 2026-09-27 is included (inclusive), as are one starting 2026-09-27 and an
    open-ended one;
  - another district's term is ignored, and so is a same-code row in cycle `'2032'`.
- A vacancy gives an empty `stateHouse.legislators` and `isRosterComplete` false. An overlap (two open
  HD terms) returns both, newest start first, and `isRosterComplete` is false.
- `lookupLegislatorsForDistricts` with the four codes returns the same `LegislatorLookup` as the
  address path.
- Errors:
  - an unseeded database → `DistrictReferenceError('not-found')` listing all four codes;
  - `IN-SD-46` in the congressional slot → `'wrong-kind'`;
  - the `census_geoid` of `IN-CD-07` updated to `1808` → the address path throws `'geoid-mismatch'`.
- `lookup/assemble-legislator-lookup.test.ts` (pure) covers grouping, ordering, the
  `listRepresentations` order, and an `isRosterComplete` table.

### 8.2 Recorded fixtures

The directory is `packages/geo/src/census/fixtures/`, which Biome already ignores. The format is M1-03's
`RecordedExchange` v1. Names come from M1-03's `fixtureFileName('GET', buildGeocoderUrl(address))`.
Tests never hard-code them: `replayFetch` and `loadRecordedGeocoderBody` compute them. The hashes below
were computed today from the §3.3 URL construction. The Statehouse URL is
`…/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json`.

| File (`geocoding-geo-census-gov-geocoder-geographies-onelineaddress.<hash>.json`) | Input (`GEOCODER_FIXTURE_ADDRESSES`) | Expected |
|---|---|---|
| `….258ea3f17d4a.json` | `200 W Washington St, Indianapolis, IN 46204` (Indiana Statehouse) | IN-CD-07 · IN-SD-46 · IN-HD-97 |
| `….963af62d479d.json` | `101 W Ohio St, Indianapolis, IN 46204` | IN-CD-07 · IN-SD-46 · IN-HD-97 |
| `….62b1db1e70ff.json` | `2405 N Wells St, Fort Wayne, IN 46808` | IN-CD-03 · IN-SD-16 · IN-HD-82 |
| `….440baef9a2e8.json` | `100 N Main St, Nashville, IN 47448` (matched as `100 MAIN ST, …`) | IN-CD-09 · IN-SD-44 · IN-HD-62 |
| `….aa7dd597100f.json` | `1 Nonexistent Fixture Way, Indianapolis, IN 46204` (invented; no such street) | `no-match` |

Rules:
- **Only these five inputs ever enter fixtures.** The first four are the addresses the AC names, and
  must be public or commercial buildings (open question 2). The fifth is invented. The recorder takes
  no argv, and the CLI has no `--record-fixtures` flag, so no private address can reach this directory.
- **Bodies are kept untrimmed** (about 2 KB each). They include the buildings' coordinates and address
  components, so the stripping test runs against the real fields.
- **The live ambiguous response is not committed.** Research §A4 recorded `200 W Washington St, IN`
  returning 50 matches, but those 50 matched addresses are not all public buildings. Ambiguity is
  derived instead (§8.3).
- **A changed `buildGeocoderUrl` breaks replay on purpose.** `replayFetch` throws
  `HttpFixtureMissingError`, which is the intended alarm: re-run the recorder.

### 8.3 Derived variants (the card's "synthetic fixtures")

`testing/geocoder-fixtures.ts` holds pure functions over the parsed JSON **body** of a recorded fixture,
applied before zod so both the schema and the resolver are exercised. Each returns a new object
(`structuredClone`, then one edit) and documents its origin. Nothing fabricated is written to
`fixtures/`, which honours CLAUDE.md's "recorded, never fabricated". The one invented shape, the
placeholder feature, copies the Illinois feature verified live in research §A4.

| Helper | Base | Produces |
|---|---|---|
| `withCongressionalOrdinal(body, 119 \| 121, cdsessn)` | Statehouse | `119th`/`121st Congressional Districts`; `CDSESSN` matching, mismatched (`'120'`), or deleted |
| `withLegislativeYear(body, 'Upper' \| 'Lower', 2024 \| 2028)` | Statehouse | renamed legislative keys |
| `withoutLayer(body, seat)`, `withEmptyLayer(body, seat)` | Statehouse | absent key / `[]` |
| `withPlaceholderFeature(body, seat)` | Statehouse | research §A4's placeholder (`GEOID` `18ZZ`/`18ZZZ`, `CD120 'ZZ'` or `SLDU`/`SLDL 'ZZZ'`, `BASENAME`/`NAME` `'… not defined'`, `LSADC '00'`, `FUNCSTAT 'F'`), re-keyed from Illinois (17) to Indiana (18) |
| `withMatches(...bodies)` | Statehouse + 101 W Ohio; Statehouse × 50 | ambiguous responses (2, 50) |
| `withStateFips(body, '39')` | Statehouse | every district feature's `STATE` and GEOID prefix set to Ohio |
| `withExtraLayer(body, key, features)`, `withExtraField(body, seat, field, value)` | Statehouse | tolerance cases |
| `withDuplicateCongressionalLayer(body)`, `withFeatures(body, seat, n)`, `withFeatureField(body, seat, field, value)` | Statehouse | contract-violation cases |

### 8.4 Other unit tests

- **`address-input.test.ts`:**
  - trim and collapse: `'  200  W   Washington St '` → `'200 W Washington St'`;
  - `''` and `'   '` → `empty`; exactly 100 characters is accepted, 101 → `too-long`;
  - the brand: `// @ts-expect-error` on a plain `createSecret('address-input', …)` passed as
    `AddressInput`;
  - JSON, template-literal and `util.inspect` output is the placeholder.
- **`census/geocoder-client.test.ts`:**
  - `buildGeocoderUrl(...).href` equals the §8.2 URL exactly.
  - Retry semantics, with a call-counting fake fetch:
    - the recorded no-match body → **exactly one** call;
    - 503 then the Statehouse body → two calls, `ok`;
    - 503 × 2 → `HttpRetryExhaustedError` with two attempts and an `endpoint` with no `?`;
    - HTTP 400 with the Census validation body → `HttpStatusError` after one call;
    - an HTML 200 → `HttpMissError`.
- **`census/geocoder-response-schema.test.ts`:** stripping (row 3) and tolerance. Envelope failures
  (`{}`, `addressMatches: {}`, a match without `geographies`, a feature that is an array) fail
  `safeParse` at those paths.
- **`districts/indiana-district-index.test.ts`:**
  - 159 entries;
  - `('congressional','1807')` → `IN-CD-07`/7; `('stateSenate','18007')` → `IN-SD-07`;
    `('stateHouse','18007')` → `IN-HD-07`; `('stateHouse','18100')` → `IN-HD-100`;
  - `('congressional','1810')` and `('congressional','18046')` → `undefined`.
- **`lookup/indiana-calendar-date.test.ts`:**
  - `2026-11-04T04:30Z` → `'2026-11-03'` (EST);
  - `2026-11-04T05:00Z` → `'2026-11-04'`;
  - `2026-07-01T03:59Z` → `'2026-06-30'` (EDT);
  - `2027-01-03T17:00Z` → `'2027-01-03'`.
- **`command/lookup-arguments.test.ts`:**
  - the seven split words and the single quoted string give equal `reveal()`;
  - flags work before and after the address;
  - `--limit`: default 5; `0` and `50` accepted; `51`, `-1`, `abc`, `2.5` → `invalid-limit`;
  - no address → `missing-address`;
  - `--bogus` → `unknown-option`, and the rendered text contains no argv fragment;
  - `-- -Apt 4 Main St` → the address `-Apt 4 Main St`;
  - `--help` → `help`.
- **`command/render-lookup-report.test.ts`:**
  - text and JSON for a complete lookup, a vacancy (`none on record` plus a roster warning), and
    `--limit 0` (no activity sections or keys);
  - the JSON parses to §4.1's shape;
  - `renderMissText`/`renderMissJson` cover every miss kind, and their output never contains a
    fragment of any fixture address.
- **`command/run-lookup-command.test.ts`**, miss paths with `db` stubbed so every method throws (proving
  there is no database access on a miss):
  - the recorded no-match body and the derived variants → exit 3–7, the stderr text (or stdout JSON
    with `--json`), and exactly one `info` log line carrying `outcome`;
  - a contract variant → exit 8, with one `error` line whose `err.code` is
    `'GEO_CENSUS_CONTRACT_VIOLATION'`;
  - 503 × 2 → exit 1; an aborted signal → 130;
  - an exhaustive table for `exitCodeForMiss` over `RESOLUTION_MISS_KINDS`, and one for
    `exitCodeForError`.

### 8.5 Integration tests (Postgres)

- **`lookup/lookup-legislators.integration.test.ts`** covers row 4, plus the **no-write snapshot**:
  `count(*)` for every `listSchemaTableNames()` table before and after `lookupLegislatorsForAddress`
  (Statehouse) and `lookupLegislatorsForDistricts` must be equal.
- **`lookup/recent-activity.integration.test.ts`**, for one legislator with rows across two sessions:
  - sponsorships are ordered by `coalesce(sponsored_on, introduced_on)` descending, nulls last;
  - a withdrawn cosponsorship is excluded; `limit 2` returns two rows;
  - another legislator's rows are excluded;
  - votes are newest first, with ties broken by `voted_at`, then `roll_call_number`;
  - a nomination vote (no bill) gives `billIdentifier: null`;
  - a position with `legislator_id null` (an unresolved voter) is never returned;
  - `limit 0` or `51` → `RangeError`.
- **`command/run-lookup-command.integration.test.ts`, the end-to-end and no-leak test.** It uses the
  real `createHttpClient` over `replayFetch`, `createLogger({ level: 'trace', destination: <in-memory> })`
  and the seeded database. It runs the command for the Statehouse, in text and `--json` modes, and for
  the no-match fixture. Assertions:
  - (a) exit codes are 0 and 3;
  - (b) the resolved run's stdout contains `200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204` exactly
    once, as the confirmation line, and five legislator lines;
  - (c) every log line **and** everything written to stderr, compared case-insensitively, contains none
    of: the input string, `washington`, `46204`, `-86.16`, `39.76`, `address=`, `onelineaddress?`
    (and the same for the no-match input);
  - (d) the `info` line has `districtCodes`, and no key anywhere matches
    `/address|street|zip|lat|lng|coord/i`.

### 8.6 Live test (`census/geocoder-client.live.test.ts`)

The test is wrapped in `describe.runIf(process.env['LIVE_GEOCODER_TESTS'] === '1')` and makes one real
request with M1-03 defaults (`createHttpClient()`), for the Statehouse, a public building. It asserts:
1. the address resolves to `IN-CD-07 · IN-US-SEN · IN-SD-46 · IN-HD-97` with GEOIDs
   `1807/18046/18097`;
2. `Object.keys(addressMatches[0].geographies)` has **exactly three** keys, all recognized by
   `recognizeDistrictLayerKey`. This is the drift canary: it fails when the Census renames or renumbers
   a layer, and it proves `layers=54%2C56%2C58` is honoured, since an ignored `layers` returns the
   default 11 keys. If it fails only on the count, keep the commas literal in `buildGeocoderUrl` and
   re-record;
3. `mapVintage.congressNumber >= 120`, and both map years are `>= 2026`.

`just check` reports it as skipped.

## 9. Alternatives considered

- **Local point-in-polygon: PostGIS + TIGER/Line CD/SLDU/SLDL shapes, as a later fallback.**
  - Why it is tempting: no resident address would leave our infrastructure, and there would be no
    dependency on Census uptime or layer names.
  - Why it does not remove the geocoder: an address still has to become a point, which means either
    the Census `locations` endpoint (the same exposure) or a self-hosted geocoder (PostGIS
    `postgis_tiger_geocoder`, Pelias, Nominatim).
  - What it would cost M1: a PostGIS image instead of `postgres:17`, gigabytes of TIGER data to load
    and refresh every year, match quality below the Census's MAF/TIGER geocoder, and its own
    no-match and ambiguity handling.
  - No AC needs it. Revisit if Census availability or privacy becomes a problem (research gaps 2
    and 6). `ResolvedDistrictCodes` does not depend on the geocoder, so a fallback would slot in
    beside `resolveDistricts` without changing any type.
- **Open States `people.geo` / `divisions.geo` cross-check.** It needs coordinates, which we strip on
  purpose. It shows a location to a second third party, spends the 250/day key budget ingest needs, and
  is redundant while Indiana's maps are stable. Rejected for M1. A later QA cross-check could use
  district centroids, which involve no resident data.
- **Pinning `vintage=ACS2025_Current` until 2027-01-03 (research's practical rule).** Indiana's 119th
  and 120th maps are identical, so the choice only changes key names, which the patterns absorb. Who
  currently sits is decided by `terms`. A date-switched vintage adds a moving part and a cutover to
  test. The `CDSESSN` assertion and the live canary make any real change loud. Revisit only if Indiana
  redistricts mid-decade, which would also need a new `districts.cycle` and a rule for choosing it.
- **The structured `geographies/address` endpoint.** It needs a form with split fields. The one-line
  form matches what residents type and what the AC names. M2 may revisit.
- **Geocodio or Cicero; Google Civic.** Keys, cost, and another processor of resident addresses.
  Google's representatives methods shut down on 2025-04-30.
- **Throwing on no-match or ambiguity, or a partial result with nulls.** Ruled out by CLAUDE.md
  (expected outcomes are results) and by the AC ("never a partial result"). **Taking the first of
  several matches** was also rejected, because it silently assigns the wrong districts.
- **Selecting districts by GEOID in SQL instead of by code.** Codes are the natural key the AC names
  and M2 stores. Keeping the GEOID as a cross-check catches a seed/Census disagreement instead of
  silently trusting either side.
- **Hard-coding the code format in geo** (`` `IN-CD-${pad(n)}` ``). That would be a second source of
  truth. The seed-derived index guarantees geo produces exactly the seeded codes, and it doubles as a
  range check (`unknown-district`).
- **A strict per-feature schema at the HTTP boundary.** If `layers=` were ignored, default layers
  without `STATE` would fail the parse even though the district layers are present (§3.2).
- **A branded `string` for addresses.** It still prints itself. M1-03 rejected the same idea for API
  keys, and `Secret` is the runtime guarantee.
- **Logging a hash or prefix of the address for correlation.** Reversible by enumeration, and a
  linking identifier (§5.2 item 7).
- **`--record-fixtures <dir>` on the lookup CLI** (M1-03 §4 rule 5 suggests this pattern). For geo, a
  flag that writes any address it is given to disk is a privacy footgun. A script with a constant list
  of public addresses does the same job safely.
- **Committing the live 50-match response for the ambiguous case.** Its matched addresses are not
  known to be public buildings. The derived variant exercises the same code path.
- **`[positional-arguments]` + `"$@"` in the justfile** so the address arrives as one argv entry. The
  variadic join already handles both quoted and split input, so the `@` prefix is the minimum change.
- **One windowed query for all five legislators' recent activity.** Ten indexed queries per CLI run are
  cheap and simpler to test, and M2's pages will need their own query shapes.
- **A non-zero exit for an incomplete roster.** A vacancy is a legitimate state, and data completeness
  belongs to M1-08's QA report. The warning goes to stderr, not into the exit code.
- **`lookupLegislatorsForDistricts(districtIds)`.** M2 stores district ids, but codes are the key the
  address path produces, and M2 can join ids to codes in its own query. An ids variant now would be
  speculative.
- **Caching geocoder results** (research gap 2). The CLI has no hot path, and a cache key derived from
  the address is itself address-derived data. Deferred to M2 if signup volume needs it.

## 10. Open questions for Dakota

1. **`terms.end_on` semantics (affects M1-04/M1-06).** The lookup counts a term as current when
   `start_on ≤ today ≤ end_on`, i.e. the inclusive last day in office, as briefed. Ingest must
   therefore write the last full day, e.g. `end_on 2027-01-02` for a successor starting 2027-01-03.
   Otherwise the handover day shows two members, which is flagged, not hidden. Confirm this convention
   for all term writers?
2. **Fixture addresses.** The four AC addresses get committed with their Census coordinates. Can you
   confirm 2405 N Wells St (Fort Wayne) and 100 N Main St (Nashville) are not residences? If either
   is, I'd swap in the Allen/Brown County courthouses and amend AC 1's expected districts.

---

## Addendum (orchestrator, 2026-09-27): soft deletes (M1-10)

Project convention: nothing ingested or user-supplied is hard-deleted while keeping it is an option.
Implement this card against the M1-10 loader contract (docs/design/schema.md, "Loader contract"):
- `replaceChildSet` returns `{ rows, removedCount, restoredCount }` (no `deletedCount`); stale rows are
  marked `removed_at`, reappearing rows are restored in place with outcome `restored`.
- Outcomes are `inserted | updated | unchanged | restored`; `LOAD_OUTCOMES` adds `removed`; `IngestRunCounts`
  has `restored` and `removed` fields to fill from `countUpsertOutcomes` plus the loader results.
- `removed_at` is loader-owned: never list it in `managedColumns`, never write it directly.
- Every read over a removable table (`bill_actions`, `bill_versions`, `sponsorships`, `vote_positions`,
  `votes`, `terms`, `subscriber_districts`) applies `notRemoved(table)`, including joins through a removable
  parent (a position under a removed vote is hidden). This applies to the lookup CLI's recent-activity
  queries, the QA report, and any "current terms" resolution.
- Vanished Indiana vote events (M1-06 Q4) are therefore marked, not deleted; corrected federal terms (M1-04)
  are marked and re-created rows are restored.
See the M1-10 design for details: §4.5 (scoped set replacement outside `replaceChildSet`), §4.7 (readers
that must adopt `notRemoved`), §4.9 (these addenda).

---

## Addendum (M1-14, 2026-10-02): benchmark fallback

This supersedes the listed parts of §1, §3.5, §4.1, §5.2 and §6. Details: `docs/design/M1-14-geocoder-benchmark-fallback.md`.
- **§1 non-goals.** "A fallback geocoder" still holds, since no third party is added. `geographies/coordinates`
  is now used, but not as reverse lookup of a user's coordinates. It looks up the Current districts at the
  point the `Public_AR_Census2020` benchmark matched, and only after Current returned no match.
- **§3.5.** `DistrictResolution` gains `benchmark: 'current' | 'census2020'`. The `no-match` miss gains
  `benchmarksTried`, and the other four misses gain `benchmark`.
- **§4.1.** `lookupLegislatorsForAddress` resolves through `resolveDistrictsForAddress`, which makes up to
  three Census requests. The confirmation line reads `Census matched (<address list>): …`. `--json` and the
  info log line gain `benchmark`.
- **§5.2 items 1–2.** `.reveal()` is called in `census/geocoder-client.ts` (three URL builders) and in
  `command/render-lookup-report.ts`. The Census2020 match point is held as two `Secret`s
  (`matched-point-x`, `matched-point-y`), revealed only into the coordinates URL.
  `pointGeographiesResponseSchema` strips the point echo in `result.input`.
- **§6.** A lookup makes one Census request when Current matches. When Current has no match it makes two
  (no match anywhere, about +0.25 s) or three (a Census2020 match, about +0.5 s). The worst case with
  retries is about 63 s.
