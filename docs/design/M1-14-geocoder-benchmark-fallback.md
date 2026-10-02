# M1-14 design — Geocoder benchmark fallback for addresses missing from TIGER Current (v0.1 — 2026-10-02)

Status: **proposal, awaiting design approval (Gate 1).** Card: `kanban/cards/M1-14-geocoder-benchmark-fallback.md`.
Package: `packages/geo`. Extends `docs/design/M1-07-geocoder-lookup.md` as merged on `main`.

**Privacy note.** This card exists because a resident's address missed. That address, its ZIP and its
coordinates appear nowhere in this design, and nothing it asks for will contain them. Every example and
fixture is a public building (the Indiana Statehouse, the Allen County Courthouse, Indiana University's
Musical Arts Center) or a public intersection, plus the invented no-match address M1-07 already uses.

## 1. Context and scope

M1-07 resolves an address with one Census request: `geographies/onelineaddress` against the
`Public_AR_Current` benchmark (the address ranges) and the `Current_Current` vintage (the district maps).
When a street has no address range in Current, the answer is `addressMatches: []` and the resident is
turned away, even if the address is decades old. The card's diagnosis found such a street that the frozen
`Public_AR_Census2020` address ranges still contain. Feeding that match's point to `geographies/coordinates`
with the Current vintage gave the correct current districts.

This card delivers, in `packages/geo`:

1. **The cascade.** Current is tried first, exactly as today. Only when Current returns no match at all,
   up to two more requests follow:
   - `locations/onelineaddress` with `benchmark=Public_AR_Census2020`. This endpoint only geocodes: it
     returns a matched address and a point, and no geographies at all.
   - If there is exactly one match, `geographies/coordinates` at that point with `benchmark=Public_AR_Current`,
     `vintage=Current_Current` and `layers=54,56,58`.

   The answer then goes through the unchanged M1-07 resolution checks: layer patterns, `CDSESSN`,
   placeholders, state, and the seed. District geography only ever comes from the Current vintage.
2. **Which benchmark matched.** `DistrictResolution.benchmark` (`'current' | 'census2020'`) records it, and
   every miss carries it too. The stdout confirmation line, the `--json` document and the log line all
   report it.
3. **A no-match message that helps.** It suggests re-entering the address with city, state and ZIP, or
   trying a neighbor's number on the same side of the block or the nearest intersection. It no longer
   offers "very new addresses" as the likely cause.
4. **Tests and fixtures.** The card adds:
   - three new recorded exchanges (a public building and the invented address);
   - fallback scenarios assembled from real recordings;
   - the no-leak test, extended to the new path;
   - the live canary, extended to the two new endpoints.

**Non-goals.**
- A third-party geocoder (Geocodio, Google, Mapbox, Nominatim), PostGIS, TIGER/Line downloads, or local
  point-in-polygon. The Census stays the only recipient of an address (CLAUDE.md).
- ACS or LUCA benchmarks in the cascade (§3.7).
- Falling back on anything other than a Current no-match: not on ambiguous input, a district miss
  (outside Indiana, a placeholder, a missing layer), a contract violation, or an HTTP failure.
- Persisting lookups, counters or the benchmark. M1 stores nothing from a lookup, so the QA report does not
  change (AC 6, §8.1).
- A `--benchmark` flag or any other new configuration (§7).
- Changes to `packages/shared`, `packages/db`, the justfile, exit codes, error classes, or the set of
  `ResolutionMiss` kinds.

### Facts relied on

The designer verified these live on 2026-10-02 with `curl`. Sixteen requests went out, at most one per
second, to discovery endpoints, public buildings and one public intersection only. The card's own Research
facts and M1-07's research are relied on as well.

| # | Fact | Evidence |
|---|---|---|
| F1 | The Census offers four benchmarks: `Public_AR_Current` (id 4), `Public_AR_ACS2026` (8), `Public_AR_LUCA` (11) and `Public_AR_Census2020` (2020). `Public_AR_Census2020` has only two vintages, `Census2020_Census2020` and `Census2010_Census2020` | `GET /geocoder/benchmarks?format=json`; `GET /geocoder/vintages?benchmark=Public_AR_Census2020&format=json` |
| F2 | One request cannot both match in 2020 and read Current districts | `geographies/onelineaddress?…&benchmark=Public_AR_Census2020&vintage=Current_Current` → HTTP 400 `{"errors":["Invalid vintage in request"],"status":"400"}` |
| F3 | There is no ACS2025 benchmark. The card's "ACS2025: 0 matches" therefore used the `ACS2025_Current` *vintage* under the Current benchmark, which searches Current's address ranges again. It says nothing about any ACS benchmark | `locations/onelineaddress?…&benchmark=Public_AR_ACS2025` → HTTP 400 `Invalid benchmark in request` |
| F4 | The Census2020 locations response has no `geographies` key anywhere. For the Statehouse it returns 200, 0.25 s, 682 B, `application/json`, with `result.input` (address echo, benchmark) and `result.addressMatches[]`. Each match holds `tigerLine`, `coordinates {x: -86.161791915136, y: 39.767217599485}`, `addressComponents` and `matchedAddress: "200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204"`. The Allen County Courthouse returned one match in 0.24 s | `locations/onelineaddress?address=200 W Washington St, Indianapolis, IN 46204&benchmark=Public_AR_Census2020&format=json` |
| F5 | The coordinates response matches the onelineaddress layers field for field. For the Statehouse's 2020 point it returns 200, 0.27 s, 1,583 B. `result.geographies` holds exactly the three district keys, with the same fields as the Statehouse onelineaddress fixture (`GEOID`, `STATE`, `BASENAME`, `CDSESSN "120"`). `result.input` echoes `location {x, y}`, `vintage` and `benchmark`. The Allen County Courthouse's 2020 point gives `1803 / 18016 / 18082`, its recorded 3/16/82 | `geographies/coordinates?x=-86.161791915136&y=39.767217599485&benchmark=Public_AR_Current&vintage=Current_Current&layers=54,56,58&format=json` |
| F6 | Matched points land on the matched side of the street. In 4 of 4 samples, looking up the point's 2020 census block (`layers=12`) gave the block of the address match. The samples were the Statehouse (side R) at its Current point and at its 2020 point, 101 W Ohio St (side L), and the Allen County Courthouse (side L) at its 2020 point. Current and 2020 points are under 0.5 m apart at these addresses | Each address match's block (from `geographies/onelineaddress` with `layers=12`; for the Statehouse, M1-07 research's batch row, block `180973910022038`) compared with `geographies/coordinates` at its point (`layers=12`) |
| F7 | The one-line geocoder matches intersections. `W Washington St & N Capitol Ave, Indianapolis, IN 46204` and the same with `and` each return one match, `W WASHINGTON ST & N CAPITOL AVE, INDIANAPOLIS, IN, 46204` | `geographies/onelineaddress`, Current |
| F8 | No public building with a Current gap was found. The one candidate, IU's Musical Arts Center under its pre-rename street name (`101 N Jordan Ave, Bloomington, IN 47405`), still matches in Current. More guessing looked low-yield, so the fixtures are assembled from real public-building recordings instead (§8.2) | `geographies/onelineaddress`, Current |
| F9 | The Census host policy covers every path on `geocoding.geo.census.gov`, because it is resolved per hostname (`getHostState(url.hostname)`). With `logQueryString: false`, `describeEndpoint` drops `url.search` from every log line, every error and `meta.endpoint`, and redirect `location` headers lose their query. With `captureBodyPreview: false`, body previews are withheld | `packages/shared/src/http/http-client.ts`, `host-policy.ts` |
| F10 | `HttpSchemaMismatchError` carries issue paths, codes and messages (address-scrubbed), never input values. zod's number messages name the bound ("expected number to be >=-180"), not the value | `packages/shared/src/errors/schema-issues.ts`; zod 4 |

From the card, verified live on 2026-10-02: the case's street has no address range in Current (with or
without the state, and with the alternate suffix), and Census2020 has exactly one match. At that match,
`geographies/coordinates` with `Current_Current` returns the correct 120th CD and 2026 SLDU/SLDL.

### Schema changes

None. The fallback is a read path and stores nothing new.

*Note for M2 (not a change in this card):* for `just qa` to count fallback signups, M2 needs somewhere to
keep `resolution.benchmark` per subscriber, for example a `subscribers.geocode_benchmark text` column. The
existing `geocode_match_type` (`'exact' | 'non_exact'`) can never be filled from the single-address JSON
(M1-07 research A2), so the new column could replace it.

### Changes outside `packages/geo`

None: no change to `packages/shared` (F9), none to the justfile, and no new dependency.

### Proposed addendum to the M1-07 design (the orchestrator owns that file)

> **Addendum (M1-14, 2026-10-02): benchmark fallback.** This supersedes the listed parts of §1, §3.5, §4.1,
> §5.2 and §6. Details: `docs/design/M1-14-geocoder-benchmark-fallback.md`.
> - **§1 non-goals.** "A fallback geocoder" still holds, since no third party is added. `geographies/coordinates`
>   is now used, but not as reverse lookup of a user's coordinates. It looks up the Current districts at the
>   point the `Public_AR_Census2020` benchmark matched, and only after Current returned no match.
> - **§3.5.** `DistrictResolution` gains `benchmark: 'current' | 'census2020'`. The `no-match` miss gains
>   `benchmarksTried`, and the other four misses gain `benchmark`.
> - **§4.1.** `lookupLegislatorsForAddress` resolves through `resolveDistrictsForAddress`, which makes up to
>   three Census requests. The confirmation line reads `Census matched (<address list>): …`. `--json` and the
>   info log line gain `benchmark`.
> - **§5.2 items 1–2.** `.reveal()` is called in `census/geocoder-client.ts` (three URL builders) and in
>   `command/render-lookup-report.ts`. The Census2020 match point is held as two `Secret`s
>   (`matched-point-x`, `matched-point-y`), revealed only into the coordinates URL.
>   `pointGeographiesResponseSchema` strips the point echo in `result.input`.
> - **§6.** A lookup makes one Census request when Current matches. When Current has no match it makes two
>   (no match anywhere, about +0.25 s) or three (a Census2020 match, about +0.5 s). The worst case with
>   retries is about 63 s.

## 2. Module layout

All paths are under `packages/geo/src/`. `+` marks a new file or export and `~` a changed file. The
layering does not change: client (`census/`), then the pure mapper (`districts/`), then composition and
read-side loaders (`lookup/`), then the command. `census/` never imports `districts/`.

```
census/geocoder-constants.ts            ~ + GEOCODER_BENCHMARKS, CENSUS_BENCHMARK_NAMES, CENSUS_DISTRICT_VINTAGE, two endpoints;
                                            CENSUS_GEOCODER_FIXED_QUERY rebuilt from them (same values, same order)
census/geocoder-response-schema.ts      ~ + MatchedPoint, LocatedAddressMatch, LocationsResponse, PointGeographiesResponse,
                                            locationsResponseSchema, pointGeographiesResponseSchema
census/geocoder-client.ts               ~ + buildLocationsUrl, locateAddress, buildPointGeographiesUrl, lookUpDistrictGeographiesAtPoint
census/fixtures/*.json                  + three recorded exchanges (§8.2)
districts/resolve-districts.ts          ~ benchmark on DistrictResolution and on every miss; one core for both paths;
                                            + resolveDistrictsAtPoint
districts/benchmark-cascade.ts          + the pure plan: FALLBACK_BENCHMARK, CASCADE_BENCHMARKS, planAfterCurrentGeocode,
                                            planAfterFallbackLocation
lookup/resolve-districts-for-address.ts + the executor: resolveDistrictsForAddress (straight-line, at most three requests)
lookup/lookup-legislators.ts            ~ lookupLegislatorsForAddress calls the executor instead of geocode + resolve
command/render-lookup-report.ts         ~ benchmark labels, confirmation line, JSON `benchmark`, no-match text, fallback note on misses
command/run-lookup-command.ts           ~ the resolved log line gains `benchmark`; miss lines already spread the miss's fields
index.ts                                ~ + GEOCODER_BENCHMARKS, GeocoderBenchmark
testing/geocoder-fixture-addresses.ts   ~ expectations gain benchmark fields; + FALLBACK_PATH_FIXTURES
testing/geocoder-fixtures.ts            ~ generic recorded-body loader; locations and coordinates body schemas;
                                            geographies transforms accept either body; currentGapFetch
testing/record-geocoder-fixtures.ts     ~ records through the executor, plus the fallback path for FALLBACK_PATH_FIXTURES
testing/fake-fetch.ts                   ~ + spyOnFetch: call count and URLs of delegated (replayed) requests
```

Tests:

```
districts/benchmark-cascade.test.ts                  + unit: the plan's decision tables, no I/O
lookup/resolve-districts-for-address.test.ts         + unit: replayFetch / currentGapFetch / scriptedFetch; request counts, URLs, errors
census/geocoder-response-schema.test.ts              ~ locations and coordinates schemas, stripping, MatchedPoint printing
census/geocoder-client.test.ts                       ~ two URL builders, one call each, retry, abort, address- and point-free errors
districts/resolve-districts.test.ts                  ~ benchmark tags; resolveDistrictsAtPoint over recorded and derived bodies
command/render-lookup-report.test.ts                 ~ confirmation lines, JSON benchmark, no-match text, fallback note
command/run-lookup-command.test.ts                   ~ fallback misses (exit 3/5/6), log lines, untouchable database
command/run-lookup-command.integration.test.ts       ~ fallback end to end with the no-leak assertions, text and --json
lookup/lookup-legislators.integration.test.ts        ~ fallback → four districts, five legislators, no-write snapshot
lookup/lookup-legislators.test.ts                    ~ a no-match now takes two requests
census/geocoder-client.live.test.ts                  ~ canary for Census2020 locations + coordinates
```

These files do not change: `errors.ts`, `command/lookup-exit-codes.ts`, `command/lookup-arguments.ts`,
`cli.ts`, `address-input.ts`, `districts/district-layers.ts`, `districts/district-seats.ts`,
`districts/indiana-district-index.ts`, and the other `lookup/` modules.

**Why two new files instead of growing existing ones.**
- The plan decides which request comes next. Resolution turns geographies into codes. These are separate
  concepts. The plan is pure, so it lives in `districts/`, beside the resolver it calls.
- The executor does I/O through the client, so it cannot live in the pure layer. `census/` cannot hold it
  without importing `districts/`, which would invert the layering. `lookup/` is where M1-07 already
  combines the client and the mapper.

## 3. Public interfaces

The code below is real TypeScript against `main`. It follows the project rules: `.js` relative imports,
`readonly` by default, explicit return types on exports, `as const` vocabularies, and no `enum` or
parameter properties. Bodies are shown only where they are the specification.

### 3.1 Benchmark vocabulary and endpoints (`census/geocoder-constants.ts`)

```ts
/**
 * The Census address-range snapshots ("benchmarks") an address may be matched against, in cascade
 * order. These are our names, not the Census's: they appear in DistrictResolution, misses, --json and
 * log lines.
 */
export const GEOCODER_BENCHMARKS = ['current', 'census2020'] as const;

/** One of {@link GEOCODER_BENCHMARKS}. */
export type GeocoderBenchmark = (typeof GEOCODER_BENCHMARKS)[number];

/** The `benchmark=` value for each (GET /geocoder/benchmarks, verified 2026-10-02). */
export const CENSUS_BENCHMARK_NAMES = {
  // id 4, the default; the Census refreshes it. The only benchmark districts are read under.
  current: 'Public_AR_Current',
  // id 2020: the frozen 2020 Census address ranges. Its own vintages hold pre-2021 maps
  // (116th Congress, 2018 legislative), so it is used for the address match only.
  census2020: 'Public_AR_Census2020',
} as const satisfies Readonly<Record<GeocoderBenchmark, string>>;

/** The only vintage district geography is ever read from (TIGERweb "Census Current", January 1, 2026 today). */
export const CENSUS_DISTRICT_VINTAGE = 'Current_Current' as const;

/** Unchanged: `geographies` for a one-line address (the Current request). */
export const CENSUS_GEOCODER_ENDPOINT =
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress' as const;

/** `locations` (geocode only: matched address and point, no geographies) for a one-line address. */
export const CENSUS_LOCATIONS_ENDPOINT =
  'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress' as const;

/** `geographies` at a point: the Current districts at the fallback's matched point. */
export const CENSUS_POINT_GEOGRAPHIES_ENDPOINT =
  'https://geocoding.geo.census.gov/geocoder/geographies/coordinates' as const;

/**
 * Existing constant, now shared by both geographies requests and built from the constants above. It is
 * set after `address` (onelineaddress) or after `x`, `y` (coordinates). Values and order are unchanged,
 * so every recorded onelineaddress fixture keeps its file name.
 */
export const CENSUS_GEOCODER_FIXED_QUERY = [
  ['benchmark', CENSUS_BENCHMARK_NAMES.current],
  ['vintage', CENSUS_DISTRICT_VINTAGE],
  ['layers', '54,56,58'],
  ['format', 'json'],
] as const satisfies ReadonlyArray<readonly [string, string]>;
```

### 3.2 Boundary schemas (`census/geocoder-response-schema.ts`)

The existing `geocoderResponseSchema`, `MatchedAddress` and `GeographyFeature` are unchanged. The inline
`matchedAddress` transform and the geographies record become two module-private constants,
`matchedAddressSchema` and `geographiesSchema`, shared by all three schemas.

```ts
/** Layer name → features, as both geographies responses carry them. */
export type Geographies = Readonly<Record<string, ReadonlyArray<GeographyFeature>>>;

export const MATCHED_POINT_X_SECRET_LABEL = 'matched-point-x' as const;
export const MATCHED_POINT_Y_SECRET_LABEL = 'matched-point-y' as const;

/**
 * Where a benchmark placed the matched address: NAD83 decimal degrees, x = longitude, y = latitude.
 * Each value is kept in its String() form, the shortest round-trip representation and also what the
 * URL carries. A point is as identifying as the address, so each half is a Secret: JSON, template
 * literals, String() and util.inspect print "[redacted matched-point-x]". It exists only between
 * locationsResponseSchema and buildPointGeographiesUrl. No output type, miss or error has a slot for it.
 */
export interface MatchedPoint {
  readonly x: Secret<typeof MATCHED_POINT_X_SECRET_LABEL>;
  readonly y: Secret<typeof MATCHED_POINT_Y_SECRET_LABEL>;
}

/** One place a benchmark's address ranges matched. */
export interface LocatedAddressMatch {
  readonly matchedAddress: MatchedAddress;
  readonly point: MatchedPoint;
}

/**
 * The privacy-minimal DTO for locations/onelineaddress. zod strips everything not declared:
 * result.input (echoes the address), tigerLine, addressComponents (street, ZIP). The endpoint returns
 * no geographies (F4), and this type has no slot for any. So no 2020-vintage district can enter the
 * program, by construction.
 */
export interface LocationsResponse {
  readonly addressMatches: ReadonlyArray<LocatedAddressMatch>;
}

/**
 * The Current-vintage layers at one point. Stripped: result.input, which echoes the point (F5). An empty
 * record is valid data (no layer at that point) and resolves to `layer-missing`.
 */
export interface PointGeographiesResponse {
  readonly geographies: Geographies;
}

const LONGITUDE_LIMIT_DEGREES = 180;
const LATITUDE_LIMIT_DEGREES = 90;

/**
 * Range-checked first. A failure is an HttpSchemaMismatchError naming the path and zod's bound-only
 * message, never the value (F10). Then each half is wrapped in a Secret.
 */
const matchedPointSchema = z
  .object({
    x: z.number().min(-LONGITUDE_LIMIT_DEGREES).max(LONGITUDE_LIMIT_DEGREES),
    y: z.number().min(-LATITUDE_LIMIT_DEGREES).max(LATITUDE_LIMIT_DEGREES),
  })
  .transform(
    (coordinates): MatchedPoint =>
      Object.freeze({
        x: createSecret(MATCHED_POINT_X_SECRET_LABEL, String(coordinates.x)),
        y: createSecret(MATCHED_POINT_Y_SECRET_LABEL, String(coordinates.y)),
      }),
  );

export const locationsResponseSchema: z.ZodType<LocationsResponse> = z
  .object({
    result: z.object({
      addressMatches: z.array(
        z.object({ matchedAddress: matchedAddressSchema, coordinates: matchedPointSchema }),
      ),
    }),
  })
  .transform(
    (body): LocationsResponse => ({
      addressMatches: body.result.addressMatches.map(({ matchedAddress, coordinates }) =>
        Object.freeze({ matchedAddress, point: coordinates }),
      ),
    }),
  );

export const pointGeographiesResponseSchema: z.ZodType<PointGeographiesResponse> = z
  .object({ result: z.object({ geographies: geographiesSchema }) })
  .transform((body): PointGeographiesResponse => ({ geographies: body.result.geographies }));
```

No custom refinement or message may interpolate a coordinate. The schema test checks this (§8.1, AC 3).

### 3.3 Client (`census/geocoder-client.ts`)

```ts
/**
 * Pure. `address`, then `benchmark=<CENSUS_BENCHMARK_NAMES[benchmark]>`, then `format=json`. There is no
 * vintage or layers, because locations returns no geographies. Reveals the address only into a URL
 * the HttpClient sees.
 *   …/locations/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Census2020&format=json
 */
export function buildLocationsUrl(address: AddressInput, benchmark: GeocoderBenchmark): URL;

/**
 * One GET through the shared client, under the same Census host policy as geocodeAddress. "No match"
 * is data and is never retried. Throws M1-03's errors unchanged, plus HttpMissError from
 * requireHttpSuccess.
 */
export async function locateAddress(
  http: HttpClient,
  address: AddressInput,
  benchmark: GeocoderBenchmark,
  options?: GeocodeOptions,
): Promise<LocationsResponse>;

/**
 * Pure. `x`, then `y`, then CENSUS_GEOCODER_FIXED_QUERY: Public_AR_Current, Current_Current,
 * 54,56,58, json. This is the only place a MatchedPoint is revealed.
 *   …/geographies/coordinates?x=-86.161791915136&y=39.767217599485&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json
 */
export function buildPointGeographiesUrl(point: MatchedPoint): URL;

/**
 * One GET. The Census host policy keeps x and y out of every log line, error and meta.endpoint, and
 * withholds body previews (F9).
 */
export async function lookUpDistrictGeographiesAtPoint(
  http: HttpClient,
  point: MatchedPoint,
  options?: GeocodeOptions,
): Promise<PointGeographiesResponse>;
```

`buildGeocoderUrl`, `geocodeAddress` and `GeocodeOptions` are unchanged.

### 3.4 Resolution (`districts/resolve-districts.ts`)

```ts
export interface DistrictResolution {
  readonly districts: ResolvedDistrictCodes; // unchanged
  readonly matchedAddress: MatchedAddress;   // unchanged; on the fallback path, the 2020 benchmark's normalization
  /**
   * Whose address ranges matched: 'current', or 'census2020' when Current had no match. District
   * geography comes from the Current vintage either way. Log-safe; the CLI and --json report it.
   */
  readonly benchmark: GeocoderBenchmark;
}

/** The input did not identify exactly one place in Indiana. */
export type AddressMatchMiss =
  /** No benchmark matched. In the order tried and never empty; the cascade's is ['current', 'census2020']. */
  | { readonly kind: 'no-match'; readonly benchmarksTried: ReadonlyArray<GeocoderBenchmark> }
  | { readonly kind: 'ambiguous'; readonly matchCount: number; readonly benchmark: GeocoderBenchmark }
  | { readonly kind: 'outside-indiana'; readonly stateFips: string; readonly benchmark: GeocoderBenchmark };

export type DistrictResolutionError =
  | {
      readonly kind: 'layer-missing';
      readonly seat: CensusDistrictSeat;
      readonly presentLayerKeys: ReadonlyArray<string>;
      readonly benchmark: GeocoderBenchmark;
    }
  | {
      readonly kind: 'placeholder-district';
      readonly seat: CensusDistrictSeat;
      readonly censusGeoid: string;
      readonly benchmark: GeocoderBenchmark;
    };

// ResolutionMiss, ResolutionMissKind, RESOLUTION_MISS_KINDS, PLACEHOLDER_GEOID_PATTERN: unchanged.

/**
 * Unchanged checks and order (M1-07 §4.2). Every outcome is tagged with the Current benchmark: 0 matches
 * → no-match { benchmarksTried: ['current'] }. The cascade never surfaces that miss, because it falls
 * back first. Recorder and tests may call this function directly.
 */
export function resolveDistricts(response: GeocoderResponse): Result<DistrictResolution, ResolutionMiss>;

/** What the resolver needs about a fallback match: everything except its point. */
export interface FallbackMatch {
  readonly matchedAddress: MatchedAddress;
  readonly benchmark: GeocoderBenchmark;
}

/**
 * Pure. Runs M1-07 §4.2 steps 2–8 over the Current-vintage geographies at the fallback's point. The
 * results are ok (four codes), outside-indiana, layer-missing or placeholder-district, each tagged
 * with match.benchmark, or a thrown CensusGeographyContractError. The point is not a parameter: the
 * resolver never sees it.
 */
export function resolveDistrictsAtPoint(
  response: PointGeographiesResponse,
  match: FallbackMatch,
): Result<DistrictResolution, ResolutionMiss>;
```

**Refactor.** Steps 2–8 of today's `resolveDistricts` move unchanged into one module-private function:

```ts
/** One matched place → four codes, or a place-level miss. Shared by both paths. */
function resolveMatchedPlace(place: {
  readonly geographies: Geographies;
  readonly matchedAddress: MatchedAddress;
  readonly benchmark: GeocoderBenchmark;
}): Result<DistrictResolution, Extract<ResolutionMiss, { readonly benchmark: GeocoderBenchmark }>>;
```

- `resolveDistricts` keeps step 1 (the match count) and then calls `resolveMatchedPlace({ ...match, benchmark: 'current' })`.
- `resolveDistrictsAtPoint` calls `resolveMatchedPlace({ geographies: response.geographies, ...match })`.

The single success exit, the scan-all-seats order and the frozen outputs all carry over. The `ambiguous`
arm of the `Extract` cannot occur, because `resolveMatchedPlace` sees one place. TypeScript does not need
it narrowed further.

### 3.5 The plan (`districts/benchmark-cascade.ts`)

```ts
/**
 * The benchmark cascade as pure decisions: after each Census answer, which request comes next, or the
 * outcome. lookup/resolve-districts-for-address.ts executes it. Current's answer decides almost
 * everything. Only a Current no-match leads to the fallback benchmark, and only for the address match:
 * districts always come from the Current vintage.
 */
import { type Err, err, type Result } from '@just-us/shared';
import type { GeocoderBenchmark } from '../census/geocoder-constants.js';
import type {
  GeocoderResponse,
  LocatedAddressMatch,
  LocationsResponse,
} from '../census/geocoder-response-schema.js';
import { type DistrictResolution, type ResolutionMiss, resolveDistricts } from './resolve-districts.js';

/** The one benchmark tried after Current: the frozen 2020 Census ranges (§3.7 explains why only this one). */
export const FALLBACK_BENCHMARK = 'census2020' as const satisfies GeocoderBenchmark;

/** What a final no-match has searched, in order. Frozen, because misses hand it out as is. */
export const CASCADE_BENCHMARKS: readonly ['current', typeof FALLBACK_BENCHMARK] = Object.freeze([
  'current',
  FALLBACK_BENCHMARK,
] as const);

/** After the Current geographies request. */
export type AfterCurrentGeocode =
  | { readonly next: 'finish'; readonly outcome: Result<DistrictResolution, ResolutionMiss> }
  | { readonly next: 'locate-address'; readonly benchmark: typeof FALLBACK_BENCHMARK };

/**
 * Pure. With no match at all, the next step locates the address in the fallback benchmark. Anything
 * else finishes with M1-07's resolution tagged 'current':
 * - one match: resolved, or outside-indiana / layer-missing / placeholder-district;
 * - 2..50 matches: ambiguous. The resident has to fix ambiguity, and another address list would only
 *   add candidates.
 */
export function planAfterCurrentGeocode(response: GeocoderResponse): AfterCurrentGeocode {
  return response.addressMatches.length === 0
    ? { next: 'locate-address', benchmark: FALLBACK_BENCHMARK }
    : { next: 'finish', outcome: resolveDistricts(response) };
}

/** After the fallback benchmark's locations request. */
export type AfterFallbackLocation =
  | { readonly next: 'finish'; readonly outcome: Err<ResolutionMiss> }
  | {
      readonly next: 'look-up-districts-at-point';
      /** Holds the point. It goes from here to the executor's URL builder and nowhere else. */
      readonly location: LocatedAddressMatch;
      readonly benchmark: typeof FALLBACK_BENCHMARK;
    };

/**
 * Pure.
 * - None: no-match { benchmarksTried: CASCADE_BENCHMARKS }.
 * - 2..50: ambiguous { matchCount, benchmark: 'census2020' }. The candidates and their points are
 *   dropped, and no coordinates request follows.
 * - One: look up the Current districts at its point.
 */
export function planAfterFallbackLocation(response: LocationsResponse): AfterFallbackLocation;
```

The plan is two functions, not a generic state machine. There is exactly one fallback benchmark, and a
straight-line executor (§3.6) makes the request budget visible in code (§9).

### 3.6 The executor (`lookup/resolve-districts-for-address.ts`) and the lookup

```ts
import type { HttpClient, Result } from '@just-us/shared';
import type { AddressInput } from '../address-input.js';
import {
  type GeocodeOptions,
  geocodeAddress,
  locateAddress,
  lookUpDistrictGeographiesAtPoint,
} from '../census/geocoder-client.js';
import { planAfterCurrentGeocode, planAfterFallbackLocation } from '../districts/benchmark-cascade.js';
import {
  type DistrictResolution,
  type ResolutionMiss,
  resolveDistrictsAtPoint,
} from '../districts/resolve-districts.js';

/**
 * Address → districts through the benchmark cascade, using the Census only (no database). There are
 * at most three requests, visible as the three awaits below: Current geographies; then, only on a
 * Current no-match, the fallback location; then, only on exactly one fallback match, the Current
 * geographies at its point. The point lives in a local of this function and nowhere else. Any thrown
 * error propagates unchanged: a failed fallback request is never turned into a no-match.
 */
export async function resolveDistrictsForAddress(
  http: HttpClient,
  address: AddressInput,
  options: GeocodeOptions = {},
): Promise<Result<DistrictResolution, ResolutionMiss>> {
  const afterCurrent = planAfterCurrentGeocode(await geocodeAddress(http, address, options));
  if (afterCurrent.next === 'finish') {
    return afterCurrent.outcome;
  }
  const afterFallback = planAfterFallbackLocation(
    await locateAddress(http, address, afterCurrent.benchmark, options),
  );
  if (afterFallback.next === 'finish') {
    return afterFallback.outcome;
  }
  const { location, benchmark } = afterFallback;
  return resolveDistrictsAtPoint(
    await lookUpDistrictGeographiesAtPoint(http, location.point, options),
    { matchedAddress: location.matchedAddress, benchmark },
  );
}
```

`lookupLegislatorsForAddress` (`lookup/lookup-legislators.ts`) replaces two lines and keeps its signature:

```ts
// before: const response = await geocodeAddress(dependencies.http, address, { signal: options.signal });
//         const resolution = resolveDistricts(response);
const resolution = await resolveDistrictsForAddress(dependencies.http, address, { signal: options.signal });
```

Everything after it is unchanged: the miss return before any database access, `findDistrictsByCodes`,
the GEOID cross-check and the terms. Its doc comment gains "up to three Census requests (M1-14)".

### 3.7 Why the ACS benchmarks stay out of the cascade

AC 1 lets the ACS benchmarks join "if the design justifies it". They do not join.

- **Evidence.** There is none in their favour. The card's "ACS2025: 0 matches" could not have used an ACS
  benchmark, because none named ACS2025 exists (F3). It used Current's address ranges again. The only ACS
  benchmark today is `Public_AR_ACS2026`, and nothing is known about it for this case. The one real case
  was rescued by Census2020.
- **Budget.** AC 5 caps the fallback at two requests. Census2020 needs both: locations, then coordinates.
  Adding ACS2026 means a third request on every final no-match, and with it the budget is broken.
- **Privacy.** Each extra benchmark sends the resident's address to the Census once more. Data
  minimization favours the fewest requests that solve the observed problem.
- **Benefit.** ACS2026 could only rescue an address whose range is in a 2026-era ACS snapshot but in
  neither the 2020 ranges nor Current: built after 2020, then dropped before the latest Current refresh.
  That is plausible but unobserved.
- **Reversibility.** `GEOCODER_BENCHMARKS` and `CENSUS_BENCHMARK_NAMES` are `as const` data. Adding
  `acs2026` would be a constant, one plan branch and its tests. The trigger would be M2's counts: a high
  final no-match rate among residents who confirm their address exists. `Public_AR_LUCA` is undocumented
  and is ruled out on the same grounds.

### 3.8 CLI output and logs (`command/`)

`command/render-lookup-report.ts` gains a label per benchmark. The labels are text only, not part of the JSON
or log contract:

```ts
/** How text output names each benchmark. Residents read "address list"; "benchmark" is Census jargon. */
const BENCHMARK_LABELS = {
  current: 'current address list',
  census2020: '2020 Census address list',
} as const satisfies Readonly<Record<GeocoderBenchmark, string>>;
```

**Confirmation line (text).** The first line names the benchmark. A fallback match adds one explanatory line:

```
Census matched (current address list): 200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204
  Not your address? Re-run with the street, city, and ZIP code.
```

```
Census matched (2020 Census address list): 200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204
  The current Census address list has no match for this address. Its location comes from the
  2020 list; its districts come from the current maps.
  Not your address? Re-run with the street, city, and ZIP code.
```

The rest of the report (districts, legislators, activity) is unchanged.

**`--json`.** The resolved document gains `"benchmark": "<benchmark>"`, placed after `matchedAddress`. Misses
are rendered by spreading their fields, as today, so they carry the new fields automatically:
`{"outcome":"no-match","benchmarksTried":["current","census2020"]}`,
`{"outcome":"placeholder-district","seat":"stateHouse","censusGeoid":"18ZZZ","benchmark":"census2020"}`.

**No-match text (AC 7).** The list of searched address lists comes from `benchmarksTried`, joined with "or":

```
The Census Geocoder found no match for that address in its current or 2020 Census address lists.
Two things usually help:
  1. Re-enter it with the city, state, and ZIP code, e.g. 200 W Washington St, Indianapolis, IN 46204.
  2. Use a neighbor's house number on your side of the same block, or the nearest intersection,
     e.g. W Washington St & N Capitol Ave, Indianapolis, IN 46204. Check the districts it shows:
     a street can be a district boundary, so an intersection can land on the other side.
PO boxes do not match; use the street address.
```

- "Very new addresses" is gone. The fallback answers the case that phrase used to misdiagnose (an
  established street missing from Current). Offering it as the likely cause would discourage the two
  actions that work.
- A neighbor's number on the same side of the same block is almost always in the same 2020 census block.
  Indiana's district maps are built from whole blocks, so that number nearly always has the same districts.
  That is why it is listed before the intersection.
- Intersections do match (F7). However, the point lies on two street centrelines, so the caution line stays
  (open question 1).
- The example intersection is the Statehouse corner, verified on 2026-10-02.
- The text uses US spelling ("neighbor") for residents.

**Other misses after a fallback match.** When a miss's `benchmark` is `census2020`, `renderMissText` appends one
line to its existing paragraph. This covers `ambiguous`, `outside-indiana`, `layer-missing` and
`placeholder-district`:

```
Matched only in the 2020 Census address list; the current list has no match for it.
```

**Log line (production signal, AC 6).** `runLookupCommand` still writes exactly one `info` line per run.

- **Resolved.** `resolvedLogFields` adds `benchmark`, placed after `outcome`:
  `{"component":"lookup","outcome":"resolved","benchmark":"census2020","districtCodes":[…],"congressNumber":120,"legislatorCount":5,"rosterComplete":true,"durationMs":…}`.
- **Misses.** These already spread their fields (`missLogFields`). A miss after a match carries
  `benchmark`, and a no-match carries `benchmarksTried`. Both hold only `GEOCODER_BENCHMARKS` values.
- **AC 3** says "the logger emits only `outcome` and `benchmark`". This design reads it as: the new path adds
  no location field to any log line. `benchmarksTried` is the no-match form of `benchmark`: no benchmark
  matched, so it lists the ones searched.
- **HTTP lines.** At `debug`, M1-03's per-request line shows the query-less endpoints
  `GET https://geocoding.geo.census.gov/geocoder/locations/onelineaddress` and
  `GET https://geocoding.geo.census.gov/geocoder/geographies/coordinates`.

### 3.9 Package surface (`index.ts`)

The changes are additive:
- `GEOCODER_BENCHMARKS` and `type GeocoderBenchmark`, so M2 can count and label without re-declaring the
  vocabulary.
- The changed `DistrictResolution`, `AddressMatchMiss` and `DistrictResolutionError` types, which are
  already exported.

`MatchedPoint`, `LocatedAddressMatch` and the executor stay module-level. Nothing outside the package may
hold a point, and M2 calls `lookupLegislatorsForAddress`.

### 3.10 Test support (`testing/`)

```ts
// testing/geocoder-fixture-addresses.ts
export type GeocoderFixtureExpectation =
  | {
      readonly outcome: 'resolved';
      readonly benchmark: GeocoderBenchmark;              // 'current' for the four buildings
      readonly codes: DistrictCodeSet;
      readonly censusGeoids: { readonly [Seat in CensusDistrictSeat]: string };
      readonly matchedAddress: string;
    }
  | { readonly outcome: 'no-match'; readonly benchmarksTried: ReadonlyArray<GeocoderBenchmark> };

/**
 * A public building recorded along the fallback path, Census2020 location then Current districts at its
 * point, although Current matches it. This is how the fallback is exercised with real recordings when
 * no public building with a Current gap is known (F8).
 */
export interface FallbackPathFixture {
  readonly label: string;
  readonly input: string;
  readonly expected: {
    readonly matchedAddress: string; // the Census2020 normalization
    readonly codes: DistrictCodeSet;
    readonly censusGeoids: { readonly [Seat in CensusDistrictSeat]: string };
  };
}
export const STATEHOUSE_FALLBACK_PATH_FIXTURE = {
  label: 'Indiana Statehouse via the 2020 Census address list',
  input: STATEHOUSE_FIXTURE.input,
  expected: {
    matchedAddress: '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204',
    codes: STATEHOUSE_FIXTURE.expected.codes,
    censusGeoids: STATEHOUSE_FIXTURE.expected.censusGeoids,
  },
} as const satisfies FallbackPathFixture;
export const FALLBACK_PATH_FIXTURES = [STATEHOUSE_FALLBACK_PATH_FIXTURE] as const;
```

```ts
// testing/geocoder-fixtures.ts (additions)
/** A recorded coordinates body, every field kept. */
export const rawPointGeographiesBodySchema = z.looseObject({
  result: z.looseObject({ geographies: rawGeographiesSchema }),
});
export type RawPointGeographiesBody = z.output<typeof rawPointGeographiesBodySchema>;

/** A recorded locations body, every field kept. */
export const rawLocationsBodySchema = z.looseObject({
  result: z.looseObject({
    addressMatches: z.array(
      z.looseObject({ matchedAddress: z.string(), coordinates: z.object({ x: z.number(), y: z.number() }) }),
    ),
  }),
});
export type RawLocationsBody = z.output<typeof rawLocationsBodySchema>;

/** Either recorded body that carries district geographies. */
export type RawGeographiesBody = RawGeocoderBody | RawPointGeographiesBody;

/** The recorded body for any URL. loadRecordedGeocoderBody becomes a thin wrapper over it. */
export async function loadRecordedBody(url: URL): Promise<unknown>;
export async function loadRecordedLocationsBody(input: string, benchmark: GeocoderBenchmark): Promise<RawLocationsBody>;
/** The coordinates body recorded at the point of the recorded `benchmark` location for `input`. */
export async function loadRecordedPointGeographiesBody(input: string, benchmark: GeocoderBenchmark): Promise<RawPointGeographiesBody>;

/**
 * Generalized: withStateFips, withPlaceholderFeature, withoutLayer, withEmptyLayer, withFeatureField,
 * withoutFeatureField and withFeatures take either body and return the same kind
 * (<Body extends RawGeographiesBody>(body: Body, …) => Body). The private mapFirstMatchGeographies
 * becomes mapDistrictGeographies. It edits result.geographies on a coordinates body and
 * addressMatches[0].geographies otherwise.
 */

/** A locations body with `count` copies of its first match: an ambiguous fallback. */
export function withLocationMatchCount(body: RawLocationsBody, count: number): RawLocationsBody;

/**
 * Simulates a TIGER Current gap for a public-building fixture. The Current geographies request for
 * `gapInput` (its exact buildGeocoderUrl href) is answered with `noMatchBody`, the recorded no-match
 * body of NO_MATCH_FIXTURE. Every other request goes to `fetch` (replayFetch over the fixtures
 * directory), so the Census2020 locations and the coordinates exchanges are replayed by exact URL and
 * a wrong URL fails the test. `transformPointGeographies` derives a variant of the replayed coordinates
 * body before it is served, such as outside Indiana or a placeholder.
 */
export function currentGapFetch(input: {
  readonly fetch: FetchFunction;
  readonly gapInput: string;
  readonly noMatchBody: RawGeocoderBody;
  readonly transformPointGeographies?: ((body: RawPointGeographiesBody) => RawPointGeographiesBody) | undefined;
}): FetchFunction;
```

```ts
// testing/fake-fetch.ts (addition)
/** Delegates every call to `fetch` and records it, so tests can count and read replayed requests. */
export function spyOnFetch(fetch: FetchFunction): ScriptedFetch; // { fetch, callCount, requestedUrls }
```

The recorder (`testing/record-geocoder-fixtures.ts`), still with no argv, makes two changes:
1. It records `GEOCODER_FIXTURE_ADDRESSES` through `resolveDistrictsForAddress`. The four buildings stop
   at Current, so their files do not change. The invented address records its Current and Census2020
   exchanges.
2. It records `FALLBACK_PATH_FIXTURES` with `locateAddress(http, address, 'census2020')`, then
   `lookUpDistrictGeographiesAtPoint`. It checks the result through `planAfterFallbackLocation` and
   `resolveDistrictsAtPoint` against the expectation.

`layerProblems` now checks both kinds of geographies response for exactly three recognized keys.

## 4. Data flow

Every path starts as in M1-07 §4.1 steps 1–3: argv → `AddressInput`, then env, logger, HttpClient and a
lazily connecting database. Then `runLookupCommand`, `lookupLegislatorsForAddress` and
`resolveDistrictsForAddress` run. Below, **R1**, **R2** and **R3** name the three possible requests:

- **R1:** `GET …/geographies/onelineaddress?address=…&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json` (unchanged)
- **R2:** `GET …/locations/onelineaddress?address=…&benchmark=Public_AR_Census2020&format=json`
- **R3:** `GET …/geographies/coordinates?x=…&y=…&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json`

All three use the Census host bucket (2 req/s, burst 2), with 10 s per attempt, one retry, query strings never
logged and body previews withheld.

### 4.1 Hit on Current (the common case)

1. R1 returns one match. `planAfterCurrentGeocode` → `finish` with `resolveDistricts(response)`. This is
   M1-07 §4.2 unchanged, tagged `benchmark: 'current'`.
2. The database steps (districts, GEOID cross-check, terms) and recent activity are unchanged.
3. stdout: `Census matched (current address list): 200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204`, then the
   report as before. `--json` adds `"benchmark":"current"`.
4. Log: `{"outcome":"resolved","benchmark":"current",…}`. Exit 0. **One request**, as in M1-07.

Current ambiguity (2–50 matches) and Current district misses (outside Indiana, placeholder, missing layer)
also finish at step 1: one request, the miss tagged `benchmark: 'current'`, exit 4/5/6/7 as before. A
contract violation in R1 throws as before (exit 8).

### 4.2 Current miss, Census2020 hit

1. R1 returns `addressMatches: []`. `planAfterCurrentGeocode` → `{ next: 'locate-address', benchmark: 'census2020' }`.
2. R2 returns one match. `locationsResponseSchema` keeps the matched address (a `Secret`) and the point (two
   `Secret`s). It strips the input echo, `tigerLine` and `addressComponents`.
   `planAfterFallbackLocation` → `look-up-districts-at-point` with the location.
3. R3 at the point. `pointGeographiesResponseSchema` keeps `result.geographies` and strips the point echo.
   `resolveDistrictsAtPoint(response, { matchedAddress, benchmark: 'census2020' })` runs the M1-07 checks.
   - With three Indiana districts, the result is `ok` with four codes, the GEOIDs, the map vintage (120 /
     2026 / 2026), the 2020 matched address and `benchmark: 'census2020'`.
   - The point goes out of scope with the executor's local. The resolution has no slot for it.
4. The database steps are unchanged. The GEOID cross-check still applies, since the GEOIDs come from the
   Current vintage.
5. stdout: `Census matched (2020 Census address list): …` plus the explanatory line. The resident judges the
   match there. The 2020 list silently corrects input like Current does, so a lookup could land on a
   similar address. Showing which list matched is the guard AC 2 asks for. `--json` has
   `"benchmark":"census2020"`.
6. Log: `{"outcome":"resolved","benchmark":"census2020",…}`. Exit 0. **Three requests**, about +0.5 s over
   M1-07 (§6).

### 4.3 Miss everywhere

1. R1 returns `[]`, so the plan continues to R2.
2. R2 returns `[]`. `planAfterFallbackLocation` → `finish` with
   `err({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] })`. There is no R3.
3. No database access. stderr gets the AC 7 text (§3.8), or stdout gets
   `{"outcome":"no-match","benchmarksTried":["current","census2020"]}` under `--json`.
4. Log: `{"outcome":"no-match","benchmarksTried":["current","census2020"],"durationMs":…}`. Exit 3.
   **Two requests.**

If R2 returns 2–50 matches instead, the result is `finish` with
`err({ kind: 'ambiguous', matchCount, benchmark: 'census2020' })`. There is no R3, the candidates are
dropped, and the run exits 4 with the ambiguous text plus the fallback note. **Two requests.**

### 4.4 Census2020 hit outside Indiana

1. R1 returns `[]`. R2 returns one match, which may be a corrected or ambiguous street name that the 2020
   list placed across a state line. R3 runs at its point.
2. R3's district features carry a foreign GEOID prefix (e.g. `39…`). `resolveDistrictsAtPoint` reaches step 4
   and returns `err({ kind: 'outside-indiana', stateFips: '39', benchmark: 'census2020' })`.
3. No database access. stderr gets M1-07's outside-Indiana paragraph plus the fallback note. Log:
   `{"outcome":"outside-indiana","stateFips":"39","benchmark":"census2020",…}`. Exit 5. **Three requests.**

### 4.5 Census2020 hit with a `ZZZ` placeholder in the Current vintage

1. R1 returns `[]`. R2 returns one match. R3 at its point returns a placeholder feature in at least one layer
   (`GEOID 18ZZZ`, `BASENAME "State House Districts not defined"`), as for a point on water or at a map edge.
2. `resolveDistrictsAtPoint` reaches step 6 and returns
   `err({ kind: 'placeholder-district', seat, censusGeoid: '18ZZZ', benchmark: 'census2020' })`. The first
   placeholder in seat order is reported. No partial codes are returned.
3. No database access. stderr gets M1-07's placeholder paragraph plus the fallback note. Exit 6. **Three
   requests.**

If R3's geographies hold no district layer at all (e.g. `{}`), the result is `layer-missing` with
`benchmark: 'census2020'`, exit 7.

### 4.6 Failures mid-cascade

| Where | What happens |
|---|---|
| R1 fails (retry exhausted, status, miss, schema) | Throws exactly as in M1-07. R2 and R3 are never sent |
| R2 or R3 fails after R1 said no-match | Throws (exit 1, 8 or 130 per M1-07's table). It is **not** downgraded to `no-match`: the 2020 answer is unknown, and CLAUDE.md forbids swallowing an error |
| Ctrl-C at any point | `HttpAbortedError` from whichever request or backoff is in flight. Exit 130 |

There is no `--since` or incremental path. A lookup is a stateless read.

## 5. Error taxonomy

Nothing new is added: no error class, no error code, no exit code, and no `ResolutionMiss` kind. The misses
gain the fields shown in §3.4. The new failure points map onto M1-03's errors exactly as M1-07's request
does. M1-07's rule still holds: a **result** when the resident or UI has a sensible branch, a **throw**
when only an operator can act.

| Situation (new path) | Modelled as | Kind / code | Exit |
|---|---|---|---|
| R1 returns `addressMatches: []` | Not an outcome yet: the plan continues to R2 | — | — |
| R2 returns `addressMatches: []` | `Err<ResolutionMiss>` | `no-match` (`benchmarksTried: ['current', 'census2020']`) | 3 |
| R2 returns 2–50 matches | `Err` | `ambiguous` (`matchCount`, `benchmark: 'census2020'`) | 4 |
| R3's districts belong to another state | `Err` | `outside-indiana` (`stateFips`, `benchmark`) | 5 |
| R3 has a `ZZ`/`ZZZ` placeholder | `Err` | `placeholder-district` (`seat`, `censusGeoid`, `benchmark`) | 6 |
| R3 has a district layer absent or empty, including `geographies: {}` | `Err` | `layer-missing` (`seat`, `presentLayerKeys`, `benchmark`) | 7 |
| R3 contradicts itself (see the list below the table) | throw | `GEO_CENSUS_CONTRACT_VIOLATION` (`violation`, `seat`, `detail`) | 8 |
| R2's envelope fails `locationsResponseSchema`: no `result`, `addressMatches` not an array, a match without a string `matchedAddress` or without `coordinates`, or `x`/`y` non-numeric or out of range | throw (M1-03) | `HTTP_SCHEMA_MISMATCH` (issue paths and codes, never values) | 8 |
| R3's envelope fails `pointGeographiesResponseSchema`: no `result.geographies`, or a layer that is not an array of objects | throw (M1-03) | `HTTP_SCHEMA_MISMATCH` | 8 |
| R2 or R3 gets 408/425/429/5xx, a network failure or a timeout, still failing after the one retry | throw (M1-03) | `HTTP_RETRY_EXHAUSTED` | 1 |
| R2 or R3 gets any other status (see the note below the table) | throw (M1-03) | `HTTP_STATUS` | 1 |
| R2 or R3 gets a 3xx, a 404, or an HTML 200 | `requireHttpSuccess` throws | `HTTP_UNEXPECTED_MISS` | 1 |
| Ctrl-C during R2, R3 or their backoff | throw (M1-03) | `HTTP_ABORTED` | 130 |

**Contract violations in R3** are the same as on R1: a duplicate layer; several features for one point; a
malformed feature; `CDSESSN` ≠ the layer key; inconsistent `STATE` or `BASENAME`; an unknown Indiana GEOID.
Several features for one point is conceivable only for a point exactly on a boundary vertex. F6 suggests
matched points sit inside a block, and it was not observed.

**A retired benchmark** would show up as an `HTTP_STATUS` failure. If the Census ever retired
`Public_AR_Census2020`, R2 would get HTTP 400 `Invalid benchmark in request`. The body preview is withheld
for this host, so the operator sees `HTTP 400` on `GET …/locations/onelineaddress`, and the live canary
(§8.5) names the cause.

**Why a failed R2 or R3 throws instead of returning `no-match`.**
- Current said "no match", but the 2020 answer is unknown.
- Reporting `no-match` would tell the resident their address does not exist when the truth is "try again".
- CLAUDE.md forbids swallowing an error.
- Exit 1 with `lookup failed (HTTP_RETRY_EXHAUSTED): …` is accurate, and M2 can say "try again later".

**Why `outside-indiana` and `placeholder-district` after a 2020 match stay typed misses.** The data is
self-consistent. The 2020 list placed the input somewhere that has no Indiana district. The resident can
act by checking the address, and the fallback note on the message tells them which list placed it. This
matches M1-07's rule for the same kinds.

### 5.1 How the point and the address stay in

M1-07 §5.2's eight mechanisms carry over unchanged. On the new path:

1. **Opaque types.**
   - `MatchedPoint` is two `Secret`s, labelled `matched-point-x` and `matched-point-y`.
   - The 2020 match's `matchedAddress` is a `MatchedAddress` `Secret`, like Current's.
   - `AddressInput` is unchanged.
2. **Boundary stripping.**
   - `locationsResponseSchema` never declares `result.input` (the address echo), `tigerLine` or
     `addressComponents`.
   - `pointGeographiesResponseSchema` never declares `result.input`, which echoes `location {x, y}` (F5).
3. **Shapes with no slot for a point.** These types have no field that could hold one:
   - `DistrictResolution`, `AddressLookup`, every `ResolutionMiss`;
   - `CensusGeographyContractError`, which is built from layer keys and GEOIDs;
   - `DistrictReferenceError`.

   Only two places ever hold a point: the plan's `look-up-districts-at-point` step and a local in the
   executor.
4. **Transport.** The Census host policy applies per hostname (F9). Every log line, error and
   `meta.endpoint` for R2 and R3 is query-less, redirect locations lose their query, and body previews are
   withheld. R2 is as sensitive as R1, and R3's query string is the point.
5. **Reveal sites.** Outside tests, `.reveal()` on location data is called only in:
   - `census/geocoder-client.ts`: the address in `buildGeocoderUrl` and in `buildLocationsUrl`, and `x` and
     `y` in `buildPointGeographiesUrl`;
   - `command/render-lookup-report.ts`: the matched address on the confirmation line and in `--json`.

   `cli.ts` reveals `DATABASE_URL` and nothing else.
6. **No writes.** `packages/geo` still issues SELECTs only. The no-write snapshot covers the fallback path
   (§8.1, AC 3).
7. **What is logged.** Only `benchmark` or `benchmarksTried`, whose values come from a two-word vocabulary.
   There is no point, no hash, and no TIGER line id.
8. **Residuals.** These are tracked elsewhere and unchanged here:
   - **M1-12:** `meta.bodySha256` in a miss's context, for a non-JSON Census body, hashes a body that may
     echo the address or the point.
   - **undici:** a network error's `cause` names the host, not the query.

**Recipients.** On a Current miss the address goes to the Census twice (R1, R2), and the derived point
once (R3). There is no new recipient: the Census Geocoder remains the only one (CLAUDE.md). The extra copy
is the price of the fallback AC 1 asks for, and it is paid only on a miss.

## 6. Idempotency, rate limits, and retries

- **Statelessness, unchanged.** There are no writes, no cache, no files and no mutable module state.
  Running the same lookup twice gives the same answer unless the Census or the database changed in between.
- **Requests per lookup.** By construction the cascade makes at most three requests (§3.6, three awaits).
  R2 runs only after `addressMatches: []`, and R3 only after exactly one R2 match:

  | Outcome | Requests |
  |---|---|
  | Current: one match (resolved, or any district miss), 2–50 matches, or a contract violation | 1 |
  | Current fails (retry exhausted, status, miss, schema) | 1 (two attempts at most), never followed by R2 |
  | No match in either list; or Census2020 ambiguous | 2 |
  | One Census2020 match (resolved, any district miss, or a contract violation) | 3 |

- **Latency, measured 2026-10-02 (F4, F5).**
  - R2 took 0.24–0.25 s and R3 0.27 s.
  - A final no-match therefore costs about +0.25 s, and a fallback hit about +0.52 s, inside AC 5's
    "~0.6 s".
  - A Current hit costs nothing extra.
- **Rate limit.** All three requests share the Census bucket `perSecond(2, 2)`.
  - R1 and R2 take the two burst tokens.
  - At the measured latencies, R3 starts about 0.5 s after R1, when about one token has refilled, so a
    single lookup waits little or not at all.
  - The worst case is a 0.5 s wait before R3, if R1 and R2 answer instantly.
  - Under M2 concurrency a fallback costs three tokens instead of one. M2's capacity planning should count
    lookups × (1 + 2 × fallback rate) against 2 req/s.
- **Retries.** The same host policy applies to all three: two attempts, 10 s per attempt, and M1-03's
  retryable set.
  - A 200 with zero matches (R1 or R2) is never retried. The service is deterministic for an input, and a
    retry would send the address again for nothing.
  - M1-03 already never retries a 400 or a schema mismatch.
- **Worst case.** Three requests × (10 s + ≤ 1 s backoff + 10 s) ≈ 63 s before exit 1.
  - The CLI has Ctrl-C (exit 130).
  - *Note for M2:* wrap `lookupLegislatorsForAddress` in a deadline (`AbortSignal.timeout(…)` passed as
    `signal`) so a signup request cannot hang that long.
- **The host policy covers the new paths.** F9 settles this, and the no-leak test proves it: the debug HTTP
  lines' endpoints for R2 and R3 have no `?` (§8.1, AC 3). `x` and `y` are location data, and they never
  appear in a log line, an error, `meta`, or a body preview.

## 7. Configuration

- **Environment.** Nothing new. `lookup` still needs only `DATABASE_URL` and `LOG_LEVEL`. `LIVE_GEOCODER_TESTS=1`
  still gates the live canary, which grows by one test (§8.5).
- **CLI flags.** Nothing new. A `--benchmark` flag is not free:
  - it needs a commander option, zod parsing, plumbing through `runLookupCommand` →
    `lookupLegislatorsForAddress` → the plan, and tests;
  - its only use, forcing or adding a benchmark, means deliberately sending a resident's address to the
    Census more times, which is a privacy surface with no AC behind it;
  - the text line and `--json` already say which list matched.
- **Constants, not configuration.** Changing any of these can move residents between districts, so each
  change is a reviewed code change (M1-07 §7's rule):
  - `GEOCODER_BENCHMARKS`, `CENSUS_BENCHMARK_NAMES`, `CENSUS_DISTRICT_VINTAGE`;
  - `CENSUS_GEOCODER_ENDPOINT`, `CENSUS_LOCATIONS_ENDPOINT`, `CENSUS_POINT_GEOGRAPHIES_ENDPOINT`,
    `CENSUS_GEOCODER_FIXED_QUERY`;
  - `FALLBACK_BENCHMARK`, `CASCADE_BENCHMARKS`;
  - the coordinate range limits (±180, ±90);
  - the text-only `BENCHMARK_LABELS`.

## 8. Test plan

Conventions are as in M1-07 §8:
- **Unit** tests do no I/O. They use the real `createHttpClient` over `replayFetch`, `currentGapFetch` or
  `scriptedFetch`, with `instantClock(FIXED_NOW)`.
- **Integration** tests run against Postgres through `useTestDatabase()`, `seedAll` and
  `insertStatehouseRoster`.
- **Live** tests are opt-in.

A new test helper is needed: `spyOnFetch` (§3.10), so tests can count and read the URLs of replayed
requests.

### 8.1 Acceptance criteria → tests

| # | Acceptance criterion (card) | Tests |
|---|---|---|
| 1 | Resolution order: Current → on `no-match` Census2020 for the address match only (ACS only if justified) → `geographies/coordinates` with `Current_Current`, `layers=54,56,58` at the matched point; non-Current geographies never used | **Plan (pure), `districts/benchmark-cascade.test.ts`:** `planAfterCurrentGeocode` maps the recorded no-match body to `{ next: 'locate-address', benchmark: 'census2020' }`. Each recorded building maps to `finish`, equal to `resolveDistricts(body)` with `benchmark: 'current'`. The derived 2-match, Ohio, `18ZZZ` and missing-layer bodies map to `finish` with their miss, with no fallback. `planAfterFallbackLocation` maps the recorded Census2020 no-match to `finish` `no-match` with `benchmarksTried` `['current','census2020']` (frozen). The recorded Statehouse 2020 body maps to `look-up-districts-at-point`, carrying the 2020 matched address and the F4 point strings. `withLocationMatchCount(…, 2)` and `(…, 50)` map to `finish` `ambiguous` with `benchmark: 'census2020'`. **Executor, `lookup/resolve-districts-for-address.test.ts`:** *orders R1 → R2 → R3* uses `spyOnFetch(currentGapFetch(Statehouse))`, and the requested hrefs equal exactly the three §8.2 URLs, written out as literals. *never asks for non-Current geographies* checks every scenario in the file: each URL whose path contains `/geographies/` has `benchmark=Public_AR_Current&vintage=Current_Current`, `Public_AR_Census2020` appears only on `/locations/`, and no URL contains `Census2020_`, `Census2010_` or `ACS`. **Schema, `census/geocoder-response-schema.test.ts`:** the parsed 2020 DTO has no `geographies` key at any depth. **Client, `census/geocoder-client.test.ts`:** `buildLocationsUrl` and `buildPointGeographiesUrl` produce exact hrefs. The existing `buildGeocoderUrl` href test still passes, which proves `CENSUS_GEOCODER_FIXED_QUERY` kept its values and order. A constants test pins `GEOCODER_BENCHMARKS` to `['current','census2020']`: ACS stays out deliberately (§3.7) |
| 2 | `DistrictResolution.benchmark`; CLI/JSON report it; the stdout confirmation line names the matching benchmark | **`districts/resolve-districts.test.ts`:** every recorded building resolves with `benchmark: 'current'`. `resolveDistrictsAtPoint(recorded Statehouse coordinates body, { matchedAddress, benchmark: 'census2020' })` gives `ok` IN-CD-07 · IN-US-SEN · IN-SD-46 · IN-HD-97, GEOIDs `1807/18046/18097`, `mapVintage {120, 2026, 2026}` and `benchmark: 'census2020'`. **`command/render-lookup-report.test.ts`:** the first line exactly, for each benchmark, and the census2020 explanatory lines (§3.8). JSON `benchmark` for both. The fallback note on each post-match miss when `benchmark` is `census2020`, and its absence for `current`. **`command/run-lookup-command.integration.test.ts`:** *fallback end to end (text)* uses Postgres, `currentGapFetch(Statehouse)` and `insertStatehouseRoster`. It expects exit 0, stdout starting `Census matched (2020 Census address list): 200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204\n`, and five legislator lines. *(--json)* expects `benchmark: 'census2020'` and `matchedAddress` exactly once. The existing Statehouse test asserts `Census matched (current address list): …` |
| 3 | M1-07 privacy holds on the new path: coordinates stay inside the resolver, are never logged or persisted, never in error context; the logger emits only `outcome` and `benchmark` | **`command/run-lookup-command.integration.test.ts`, *fallback no-leak*** (text and `--json`, trace logger capturing raw lines): (a) no log line and no stderr output contains, case-insensitively, the input, `washington`, `46204`, `-86.1617`, `39.7672`, `-86.16`, `39.76`, `address=`, `?x=`, `&y=`, `onelineaddress?` or `coordinates?`. (b) stdout contains the matched address exactly once and none of the coordinate fragments, `?x=` or `&y=`. (c) The parsed `--json` document has no key, at any depth, matching `/coord\|point\|latitude\|longitude\|^(x\|y\|lat\|lng\|lon)$/i`. A bare `lat` would flag M1-07's own `legislators` key. (d) The command's info line has exactly M1-07's keys plus `benchmark` (`toEqual` on the record), and `findLocationLogKeys` is empty. (e) The debug HTTP lines' `endpoint` values are exactly the three query-less endpoints, in order. **`lookup/resolve-districts-for-address.test.ts`, *errors carry no point*:** these failures produce errors whose message and JSON `context` contain none of the coordinate fragments, `?x=` or `&y=`: R3 503 × 2 → `HttpRetryExhaustedError`; an R3 body `{"result":{}}` → `HttpSchemaMismatchError`; an R2 body with `coordinates.x` `"abc"`, and another with `200`, → `HttpSchemaMismatchError` whose issue path is `result.addressMatches[0].coordinates.x`; an R3 `withFeatures(…, 2)` → `CensusGeographyContractError`. **`census/geocoder-response-schema.test.ts`:** JSON, template literal, `String()` and `util.inspect` of the parsed 2020 DTO print `[redacted matched-point-x]` / `-y]` and no digit run of F4's point. Neither DTO has `input`, `location`, `tigerLine` or `addressComponents` at any depth. **`districts/resolve-districts.test.ts`:** a fallback resolution's keys are exactly `districts`, `matchedAddress`, `benchmark`, and its JSON holds no digits of the point. **`lookup/lookup-legislators.integration.test.ts`:** the no-write snapshot also runs the fallback path. **Reviewer audit:** the `.reveal()` sites match §5.1 item 5 (`rg -n '\.reveal\(\)' packages/geo/src --glob '!**/*.test.ts' --glob '!**/testing/**'`) |
| 4 | Unit tests on recorded fixtures: a Current miss the 2020 benchmark resolves (public building, or synthesized); a miss on every benchmark; a 2020 match outside Indiana; a 2020 match with a `ZZZ` placeholder | See the scenario table below |
| 5 | The fallback adds at most two requests (~0.6 s), only on a miss | **`lookup/resolve-districts-for-address.test.ts`, *request counts***, table-driven over `spyOnFetch(…).callCount()`: Current hit 1; Current ambiguous 1; Current outside-Indiana, placeholder or missing layer 1; Current 503 × 2 throws after 2 attempts with no R2; miss everywhere 2; Census2020 ambiguous 2; Census2020 hit 3; Census2020 hit with `ZZZ` or outside Indiana 3; R2 503 × 2 throws with no R3. A recorded zero-match R2 is fetched exactly once (never retried). Latency is not asserted, because it is non-deterministic: F4/F5 measured +0.25 s and +0.52 s, and the tester reports one live run's wall time. AC 3 (e) shows the Census host policy governs R2 and R3 |
| 6 | Production signal: `benchmark = census2020` countable (no address); QA count only if lookups were persisted (not in M1) | **`command/run-lookup-command.integration.test.ts`:** the fallback run's finished line is `{…, outcome: 'resolved', benchmark: 'census2020', …}`. **`command/run-lookup-command.test.ts`:** misses after a 2020 match log `benchmark: 'census2020'` (exit 5, 6), and the miss everywhere logs `benchmarksTried`. Nothing is persisted: AC 3's no-write snapshot. QA has nothing to count in M1 and does not change. The M2 note is in §1, Schema changes |
| 7 | The no-match message suggests re-entering with state and ZIP, and a nearby intersection or a neighbor's number; it drops "very new addresses" when 2020 also missed | **`command/render-lookup-report.test.ts`:** `renderMissText({ kind: 'no-match', benchmarksTried: ['current','census2020'] })` equals the §3.8 text exactly. It contains `state, and ZIP`, `neighbor's house number` and `intersection`, and does not contain `very new`. With `['current']` the first line says `in its current address list`. The existing test still holds: no miss text contains any fixture input. **`command/run-lookup-command.test.ts`:** the invented address exits 3 with exactly that text on stderr |
| — | `just check` green | The implementer runs it and the tester re-runs it. Both run the live canary once (`LIVE_GEOCODER_TESTS=1 just test packages/geo/src/census/geocoder-client.live.test.ts`) and report the result |

**AC 4 scenarios.**

| Scenario | Fixture source | Tests |
|---|---|---|
| Current miss resolved by 2020 | **Synthesized** (F8: no real Current-gap public building was found). `currentGapFetch` over `replayFetch` for the Statehouse. R2 and R3 are the Statehouse's real recordings (§8.2), replayed by exact URL. Only R1's answer is replaced, by the recorded no-match body | `resolve-districts-for-address.test.ts`: `ok`, `benchmark: 'census2020'`, 7/46/97, the 2020 matched address, three requests. `lookup-legislators.integration.test.ts`: four districts, five legislators, GEOID cross-check passes. `run-lookup-command.integration.test.ts`: AC 2, 3 and 6 rows |
| Miss on every benchmark | **Real.** The invented address's R1 and R2 recordings, served by plain `replayFetch` | `resolve-districts-for-address.test.ts`: `no-match` with `benchmarksTried` both, two requests, no coordinates request. `run-lookup-command.test.ts`: exit 3, the AC 7 text, one log line, untouchable database. `lookup-legislators.test.ts`: no database access |
| 2020 match outside Indiana | `currentGapFetch` with `transformPointGeographies: (body) => withStateFips(body, '39')` | `resolve-districts-for-address.test.ts`: `outside-indiana`, `stateFips '39'`, `benchmark: 'census2020'`, three requests. `run-lookup-command.test.ts`: exit 5, fallback note, log line, untouchable database |
| 2020 match with `ZZZ` | `currentGapFetch` with `withPlaceholderFeature(body, seat)`, for each seat | `resolve-districts-for-address.test.ts`: `placeholder-district`, the seat, `18ZZ` / `18ZZZ`, `benchmark: 'census2020'`. `run-lookup-command.test.ts`: exit 6 |
| (branch) Census2020 ambiguous | `scriptedFetch([no-match body, withLocationMatchCount(Statehouse 2020 body, 2)])` | `resolve-districts-for-address.test.ts`: `ambiguous`, `matchCount 2`, `benchmark: 'census2020'`, two requests. `run-lookup-command.test.ts`: exit 4 |
| (branch) no layer at the 2020 point | `currentGapFetch` with every district layer removed (`geographies: {}`) | `resolve-districts-for-address.test.ts`: `layer-missing`, `presentLayerKeys []`, `benchmark: 'census2020'` |

### 8.2 Fixtures to record

All files go under `packages/geo/src/census/fixtures/` and are written only by the recorder
(`testing/record-geocoder-fixtures.ts`, which takes no argv). Names come from `fixtureFileName('GET', url)`.
The designer computed them on 2026-10-02 from §3.3's URL construction, and the same computation reproduces
the existing `…258ea3f17d4a` (Statehouse) and `…aa7dd597100f` (no-match) names. Tests never hard-code a
name: the loaders compute it.

| File | Request | Input (public building or invented) | Expected |
|---|---|---|---|
| `geocoding-geo-census-gov-geocoder-locations-onelineaddress.bb05f2b5e1c3.json` | R2 `…/locations/onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Census2020&format=json` | Indiana Statehouse | one match, `200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204`, point `(-86.161791915136, 39.767217599485)` |
| `geocoding-geo-census-gov-geocoder-geographies-coordinates.df80b49ce4f0.json` | R3 `…/geographies/coordinates?x=-86.161791915136&y=39.767217599485&benchmark=Public_AR_Current&vintage=Current_Current&layers=54%2C56%2C58&format=json` | the Statehouse's 2020 point | three layers, `1807 / 18046 / 18097` → IN-CD-07 · IN-SD-46 · IN-HD-97 |
| `geocoding-geo-census-gov-geocoder-locations-onelineaddress.77e87712af84.json` | R2 `…/locations/onelineaddress?address=1+Nonexistent+Fixture+Way%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Census2020&format=json` | invented, `1 Nonexistent Fixture Way, Indianapolis, IN 46204` | `addressMatches: []` |

Rules:
- Only public buildings and the invented address ever enter fixtures, as in M1-07.
- The coordinates file's name hashes the point the Census returns at recording time. The value above is
  today's. The Census2020 benchmark is frozen, so the name should be stable.
- Bodies are kept untrimmed: 682 B and 1,583 B today. The stripping tests then run against the real
  `input`, `tigerLine`, `addressComponents` and `location` fields.
- The five existing files are untouched. The recorder re-records them through the executor with identical
  URLs.
- The Allen County Courthouse's fallback-path result (F5) is a design fact only. One fallback building is
  enough, and fewer recordings mean fewer files that hold building coordinates.

### 8.3 Synthesized and derived scenarios

- **Real bodies, one substitution.** `currentGapFetch` makes the card's "synthesised fixture pair". The
  Statehouse's R2 and R3 are real, recorded under their real URLs. R1's answer is the real no-match body of
  the invented address.
  - Every body the code parses is a recording.
  - Only the pairing is synthetic: a Current gap that does not exist for the Statehouse.
  - Replay by exact URL proves the executor builds R2 and R3 correctly.
- **Derived bodies.** These are pure transforms over recorded bodies, as M1-07 §8.3 does, applied before zod
  so that schema and resolver both run:
  - `withStateFips`, `withPlaceholderFeature` and `withoutLayer` on the recorded coordinates body;
  - `withLocationMatchCount` on the recorded locations body.

  Nothing derived is written to `fixtures/`.
- **A real Current-gap fixture would be better.** It would also make the live canary exercise the whole
  cascade. If one is ever identified *from a public building*, the change is one entry in
  `GEOCODER_FIXTURE_ADDRESSES` with `expected.benchmark: 'census2020'`, and the recorder captures its three
  exchanges. Residences are never candidates.

### 8.4 Existing tests whose expectations change

The implementer updates these so `just check` stays green:
- **Miss literals.** Every miss literal gains its new field:
  - `{ kind: 'no-match' }` becomes `{ kind: 'no-match', benchmarksTried: […] }`;
  - `ambiguous`, `outside-indiana`, `layer-missing` and `placeholder-district` gain `benchmark: 'current'`.

  The affected files are:
  - `districts/resolve-districts(.acceptance).test.ts`;
  - `census/geocoder-client(.acceptance).test.ts`;
  - `lookup/lookup-legislators.test.ts`;
  - `command/render-lookup-report(.acceptance).test.ts`;
  - `command/run-lookup-command(.acceptance)(.integration).test.ts`.
- **Two requests for the invented address.** Tests that drive it through `lookupLegislatorsForAddress` or
  `runLookupCommand` now make two requests. `replayFetch` serves both once its R2 file is recorded.
  `scriptedFetch`-based tests need a second step: the recorded Census2020 no-match body.
- **Confirmation line.** `Census matched: ` assertions change to the new first line.
- **Recorded expectations.** `GEOCODER_FIXTURE_ADDRESSES` expectations gain `benchmark` or
  `benchmarksTried`. The recorder's comparison follows.
- **Unchanged.** The `geocodeAddress`-level "exactly one request for a no-match" tests still hold: that
  function still makes one request.

### 8.5 Live canary (`census/geocoder-client.live.test.ts`, opt-in)

- **Existing Statehouse test.** It is unchanged, apart from also asserting `benchmark: 'current'`.
- **New Statehouse test, two live requests.**
  1. `locateAddress(http, statehouse, 'census2020')` returns exactly one match, with the expected matched
     address.
  2. `lookUpDistrictGeographiesAtPoint(http, match.point)` returns exactly three keys, all recognized by
     `recognizeDistrictLayerKey`.
  3. `resolveDistrictsAtPoint` returns IN-CD-07 · IN-SD-46 · IN-HD-97 with `benchmark: 'census2020'`.
- **What the new test catches.** It fails if the Census does any of these:
  - retires `Public_AR_Census2020` (HTTP 400);
  - changes either endpoint's envelope;
  - stops honouring `layers=` on the coordinates endpoint;
  - drifts its layer names.

## 9. Alternatives considered

- **ZIP centroid, or a ZIP → districts table.**
  - **Against:** ZIPs cross district lines at every level (CD, SD, HD). A centroid silently assigns everyone
    in a split ZIP to one side.
  - **Also against:** a ZIP is much less precise than the 2020 address match the AC asks for, and it would
    mean parsing ZIPs out of free-text input.
- **Third-party geocoders** (Geocodio, Google, Mapbox, Nominatim's public API).
  - They add a second processor of resident addresses, against CLAUDE.md's "the Census Geocoder is the only
    place an address is sent". They also bring keys and cost.
  - Geocodio's district fields would duplicate our seed. M1-07 §9 rejected them for the same reasons.
- **PostGIS plus TIGER** (a local geocoder or local point-in-polygon).
  - This is a card non-goal, and heavy (M1-07 §9).
  - The gap is in TIGER's Current address ranges themselves, so a local Current-TIGER geocoder would
    inherit it unless the 2020 ranges were loaded too.
- **A single request with `benchmark=Public_AR_Census2020&vintage=Current_Current`.** Impossible: HTTP 400
  `Invalid vintage in request` (F2).
- **The Census2020 benchmark's own geographies (`Census2020_Census2020`).** These are the 116th Congress and
  2018 legislative maps, from before Indiana's 2021 redistricting. Research A5 shows that the 2020-vintage
  maps (`Census2020_Current`) put the Statehouse in Senate District 36, not 46. The AC forbids them.
- **Looking up districts at the 2020 *census block's* internal point.** The approach: Census2020 plus its
  own vintage gives the block of the address match, side-aware, then Current districts are read at the
  block's `INTPTLAT`/`INTPTLON`.
  - **For:** it is safe at street boundaries by construction, and R3 would carry a block-level point
    rather than the house's.
  - **Against:**
    - the AC prescribes "at the matched point";
    - F6 found matched points on the correct side in 4 of 4 samples;
    - it needs the 2020 service's block layer id (layer ids differ in `tigerWMS_Census2020`) and a larger R2.
  - Revisit if M2 ever sees a resident's districts flip across a boundary street.
- **ACS2026 or LUCA in the cascade.** See §3.7: no evidence, it breaks AC 5's budget, and it costs privacy.
- **Falling back on ambiguous Current results, or on district misses.** Ambiguity is the resident's to
  resolve, and an older address list adds candidates. A district miss comes from a real match.
- **Downgrading a failed R2/R3 to `no-match`.** That swallows an error (§5).
- **A generic step machine over a benchmark list.** There is one fallback benchmark. A straight-line
  executor keeps "at most three requests" visible in the code and in review (AC 5). The `as const`
  vocabulary keeps a second fallback cheap if M2's counts ever justify one.
- **The executor in `census/geocoder-client.ts`.** The client would import the mapper, inverting the
  layering.
- **One `Secret` holding `"x,y"`, or a generic `Secret<Label, Value>` in `packages/shared`.**
  - The first parses strings in the URL builder.
  - The second changes a shared primitive for one use.
  - Two string `Secret`s reuse the reviewed primitive unchanged.
- **Asserting the echoed vintage (`result.input.vintage.vintageName`) or a minimum map (`CDSESSN ≥ 118`,
  `LSY ≥ 2022`).**
  - The request constants pin the vintage, the 2020 response has no geographies to misuse, and the URL
    tests prove both.
  - It would add contract vocabulary for a failure with no path to it.
- **A `--benchmark` flag.** See §7.
- **Logging or persisting a lookup counter in M1.** M1 stores nothing from a lookup. The per-run log field
  is the signal AC 6 asks for, and M2 owns persistence.
- **The same confirmation line for both benchmarks.** AC 2 forbids it. The 2020 list also corrects input
  silently, so the resident needs to know which list matched.
- **Keeping "very new addresses" in the no-match text.** AC 7 rules it out, and it discourages the two
  actions that work.

## 10. Open questions for Dakota

1. **Keep the intersection suggestion in the no-match message?** AC 7 asks for "a nearby intersection or a
   neighbor's number". Intersections do match (F7). However, an intersection lies on two street centrelines,
   so when either street is a district boundary, its districts can be the other side's. The design lists a
   neighbor's number on the same side of the block first: it is in the same census block, so it has the same
   districts. The intersection comes second, with a one-line caution. Keep it that way, or drop the
   intersection?
