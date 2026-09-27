# Census Geocoder as address → legislative-district resolver, plus Indiana legislative context

Research date: **2026-09-26** (all live tests run this day with `curl` from macOS; times are wall-clock `%{time_total}`).
Labels used below: **[verified live]** = observed in a live HTTP call today; **[from docs]** = taken from Census documentation only; **[news/secondary]** = from news or reference sites; **[inference]** = my reasoning, not a sourced fact.

---

## Summary

- The Census Geocoder (`https://geocoding.geo.census.gov/geocoder/`) works, is free, needs no API key, and returns congressional + state legislative districts for a one-line US address in a single call. Median latency today was ~0.30 s (min 0.24 s, tail to ~1.2 s on pinned vintages). **[verified live]**
- **The layer names have already drifted.** With `benchmark=Public_AR_Current&vintage=Current_Current` the `geographies` keys are now `"120th Congressional Districts"`, `"2026 State Legislative Districts - Upper"` and `"2026 State Legislative Districts - Lower"` (fields `CD120`, `CDSESSN:"120"`, `SLDU`/`SLDL`, `LSY:"2026"`), **not** the `119th` / `2024` names the task assumed. TIGERweb's Current service now describes itself as "Census Current (2026) WMS; January 1, 2026 vintage". A third-party project (civ.iq PR #120, 2026-09-24) reports the flip happened in September 2026. **[verified live]**
- To get the *sitting* 119th Congress layers, pin `vintage=ACS2025_Current` → `"119th Congressional Districts"` + `"2024 State Legislative Districts - Upper/Lower"`. Caveat: that layer has `CDSESSN` but **no `CD119` field**; `ACS2024_Current` does have `CD119`. Use `GEOID`/`BASENAME`, never the `CDnnn` field name. **[verified live]**
- Layer ids for `layers=` in the Current (and ACS2024/2025/2026) TIGERweb services: **54** = congressional, **56** = SLD Upper, **58** = SLD Lower. `layers=54,56,58` cuts the payload from ~5.2 KB to ~2.0 KB. Unknown layer names/ids are **silently ignored and the full default set is returned**. **[verified live]**
- Test results (all four addresses matched, one match each): Statehouse and 101 W Ohio St → CD 7 / Senate 46 / House 97; 2405 N Wells St, Fort Wayne → CD 3 / Senate 16 / House 82; 100 N Main St, Nashville → CD 9 / Senate 44 / House 62. **[verified live]**
- Failure modes: no-match is HTTP 200 with `"addressMatches": []` (fake address, street-only, PO Box all behave this way); validation errors are HTTP 400 JSON; ambiguous input (no city/ZIP) can return **up to 50 matches**; wrong ZIP and typos are silently corrected; `Exact`/`Non_Exact` exists **only in the batch CSV**, not in the single-address JSON. **[verified live]**
- Indiana: 2026 short session ran Dec 1–12, 2025 (early reconvening for redistricting) and Jan 5 – Feb 27, 2026 (sine die; deadline was Mar 14). 742 bills introduced (452 House, 290 Senate); 163 became law. Redistricting bill HB 1032 passed the House 57-41 on Dec 5, 2025 and **failed in the Senate 31-19 on Dec 11, 2025** — the 2021 congressional map is unchanged for 2026. Organization Day for the 125th General Assembly is **Tue Nov 17, 2026**; the 2027 budget session must reconvene by Jan 25, 2027 and adjourn by Apr 29, 2027. **[news/secondary + statute]**
- Federal delegation (119th Congress, live from clerk.house.gov / senate.gov XML today): Sens. Todd Young (R) and Jim Banks (R); Reps. Mrvan (D-1), Yakym (R-2), Stutzman (R-3), Baird (R-4), Spartz (R-5), Shreve (R-6), Carson (D-7), Messmer (R-8), Houchin (R-9). No vacancies; all nine were renominated on May 5, 2026; no announced departures found. **[verified live + news]**

---

## Part A — Census Geocoder

### A1. API surface

Documentation: `https://geocoding.geo.census.gov/geocoder/Geocoding_Services_API.html` (and the PDF next to it) — header says **"Last updated 02/2026"**. The FAQ PDF (`Census_Geocoder_FAQ.pdf`) is dated 05/15/2024; the User Guide PDF is 32 pages, undated in its text. **[from docs, fetched live]**

URL pattern **[from docs]**: `https://geocoding.geo.census.gov/geocoder/{returntype}/{searchtype}`

- `returntype`: `locations` (geocode only) or `geographies` (geocode + geoLookup).
- `searchtype`: `onelineaddress`, `address` (parsed), `addressPR`, `coordinates` (geographies only), plus `addressbatch` and (per the landing-page links) `coordinatesbatch`.

Parameters **[from docs; behaviour verified live]**:

| Param | Required? | Notes |
|---|---|---|
| `address` | for `onelineaddress` | One line. **Max 100 characters** — longer or empty returns HTTP 400 `{"errors":["Address cannot be empty and cannot exceed 100 characters"],"status":"400"}`. |
| `street`, `city`, `state`, `zip` | for `address` | Docs: needs `street`+`zip` OR `street`+`city`+`state`. |
| `benchmark` | yes | Name or numeric id (`Public_AR_Current` = `4`). Omitting → 400 `"Benchmark must be specified"`. |
| `vintage` | yes for `geographies` | Name or id (`Current_Current` = `4`). Omitting → 400 `"Vintage must be specified"`; bad value → 400 `"Invalid vintage in request"`. |
| `format` | optional | `json` or `jsonp`. **Omitting it returns an HTML page (`text/html`), not JSON.** |
| `callback` | optional | JSONP function name (with `format=jsonp`). |
| `layers` | optional | Comma-delimited TIGERweb layer **ids or names**; `layers=all` for everything; "Only layers without the word 'Labels' are considered." |

Docs' default layer set: "State, County, Tract, Block, Congressional Districts, State Legislative Districts, Census Designated Places, County Subdivisions, Incorporated Places, Combined Statistical Areas, Urban Areas, Urbanized Areas, and Urban Clusters". Observed today (Current_Current) the default returned 10–11 keys (see A2). Both `GET` and form-encoded `POST` work on `geographies/onelineaddress`. **[verified live]**

Discovery endpoints **[verified live]**:

- `GET /geocoder/benchmarks?format=json` →
  `Public_AR_Current` (id 4, default), `Public_AR_ACS2026` (id 8), `Public_AR_LUCA` (id 11), `Public_AR_Census2020` (id 2020).
- `GET /geocoder/vintages?benchmark=Public_AR_Current&format=json` → 12 vintages:
  `Current_Current` (4, default), `Census2010_Current` (410), `ACS2017_Current` (417), `ACS2018_Current` (418), `ACS2019_Current` (419), `Census2020_Current` (420), `ACS2021_Current` (421), `ACS2022_Current` (422), `ACS2023_Current` (423), `ACS2024_Current` (424), `ACS2025_Current` (425), `ACS2026_Current` (426).
  (For `Public_AR_ACS2026`: `Current_ACS2026` … `ACS2026_ACS2026`; for `Public_AR_Census2020`: `Census2020_Census2020`, `Census2010_Census2020`.)
- **The vintages endpoint does not list layers.** Layer ids/names come from the TIGERweb MapServer for the vintage — for `Current_Current`: `https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/tigerWMS_Current/MapServer?f=pjson` (80 layers); for ACS vintages `tigerWMS_ACS20xx`; for Census vintages `tigerWMS_Census2020`. **[from docs; listing verified live]**

Batch endpoint **[from docs + verified live]**:

- `POST https://geocoding.geo.census.gov/geocoder/{locations|geographies}/addressbatch` as multipart form: `addressFile=@file.csv`, `benchmark=…`, `vintage=…` (vintage required for geographies).
- Input: CSV/TXT/DAT/XLS/XLSX, no header, columns `Unique ID, Street address, City, State, ZIP` (Puerto Rico: `…, Municipio, State, ZIP, Urbanization`). "Unique ID and Street address are required fields." **Upper limit 10,000 records per file** (FAQ: split larger sets; cap exists "to reduce processing time").
- Output: `text/plain`, `Content-Disposition: attachment; filename=GeocodeResults.csv`, **no header row**. Columns observed: `ID, input address, match indicator (Match | No_Match | Tie), match type (Exact | Non_Exact), matched address, "lon,lat", tigerLineId, side` and, for `geographies`, `state, county, tract, block`. Docs: "Batch geoLookup only includes state, county, tract, and block code. Currently there is no way to request additional geographies" — i.e. **batch cannot return congressional/state legislative districts**.
- Our 7-row test batch returned in 0.33 s (rows 1–3 `Match,Exact`; the Nashville row and a typo row `Match,Non_Exact`; fake address and PO Box `No_Match`).

Rate limits / timeouts / terms **[from docs + verified live]**: none documented anywhere (API doc, FAQ, User Guide). No API key. No rate-limit headers in responses; a 10-request parallel burst returned all 200s (0.28–0.55 s each). Response headers: `Cache-Control: private, no-store`, `Vary: Origin`, a `Set-Cookie: TS0193e6a1=…` (F5 bot-defense cookie), **no `Access-Control-Allow-Origin`** even when an `Origin` header is sent; docs state "At this time the geocoder does not support CORS requests" → call it **server-side**. FAQ notes a known issue: batch match counts can vary run-to-run under processing load (does not affect accuracy of returned geocodes). Only US, PR and Island Areas are geocoded.

Privacy language **[from docs]**: the FAQ mentions Title 13 only as a reason a match may be *withheld* ("By geocoding the address, the Census Bureau would disclose or publish information that identifies an individual or business which is a violation of U.S. Code Title 13. This is rare…"). There is **no statement about whether submitted addresses are logged or retained**; the general census.gov privacy policy is what applies.

### A2. Live tests — Indiana addresses (`benchmark=Public_AR_Current`, `vintage=Current_Current`, `format=json`, default layers) **[verified live]**

| # | Input | `matchedAddress` | `coordinates` (x = lon, y = lat) | `tigerLine` | Congress | State Senate | State House | Time / size | Batch match type |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 200 W Washington St, Indianapolis, IN 46204 (Statehouse) | `200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204` | -86.161793420796, 39.767220924862 | side R, id 107991471 | **CD 7** (GEOID `1807`, `CD120:"07"`) | **46** (GEOID `18046`, `SLDU:"046"`) | **97** (GEOID `18097`, `SLDL:"097"`) | 0.334 s / 5,205 B | Exact |
| 2 | 101 W Ohio St, Indianapolis, IN 46204 | `101 W OHIO ST, INDIANAPOLIS, IN, 46204` | -86.159878109838, 39.769906358322 | side L, id 107991383 | **CD 7** | **46** | **97** | 0.306 s / 5,187 B | Exact |
| 3 | 2405 N Wells St, Fort Wayne, IN 46808 | `2405 N WELLS ST, FORT WAYNE, IN, 46808` | -85.146758209025, 41.097212128089 | side L, id 6377259 | **CD 3** (GEOID `1803`) | **16** (GEOID `18016`) | **82** (GEOID `18082`) | 0.300 s / 5,141 B | Exact |
| 4 | 100 N Main St, Nashville, IN 47448 (rural, Brown Co.) | `100 MAIN ST, NASHVILLE, IN, 47448` (directional dropped) | -86.240772207645, 39.205181031981 | side R, id 43524881 | **CD 9** (GEOID `1809`) | **44** (GEOID `18044`) | **62** (GEOID `18062`) | 0.281 s / 4,815 B | Non_Exact |

Cross-check: CD 7 is André Carson's district, CD 3 Marlin Stutzman's, CD 9 Erin Houchin's — consistent with the delegation in B8.

Match type: the single-address JSON has **no match-type field**. `addressMatches[0]` keys are exactly `addressComponents, coordinates, geographies, matchedAddress, tigerLine`. `Exact`/`Non_Exact` appears only in the batch CSV (column 4); the User Guide defines "TIGER MATCH TYPE: Indicates if the MAF/TIGER matched address was: Exact or Non-Exact."

**Exact `geographies` keys observed** (addresses 1–3; Nashville had the same set minus `"Urban Areas"`):

```
"120th Congressional Districts"
"2020 Census Blocks"
"2026 State Legislative Districts - Lower"
"2026 State Legislative Districts - Upper"
"Census Tracts"
"Combined Statistical Areas"
"Counties"
"County Subdivisions"
"Incorporated Places"
"States"
"Urban Areas"
```

**Fields inside the three legislative entries** (each key holds a one-element array):

- `120th Congressional Districts`: `STGEOMETRY_Area, CD120, GEOID, CENTLAT, CDSESSN, AREAWATER, STATE, BASENAME, OID, LSADC ("C2"), FUNCSTAT ("N"), INTPTLAT, NAME ("Congressional District 7"), OBJECTID, CENTLON, STGEOMETRY_Length, AREALAND, INTPTLON, MTFCC ("G5200")`
- `2026 State Legislative Districts - Upper`: `GEOID, CENTLAT, AREAWATER, STATE, BASENAME ("46"), OID, SLDU ("046"), LSADC ("LU"), FUNCSTAT ("N"), INTPTLAT, NAME ("State Senate District 46"), OBJECTID, CENTLON, LSY ("2026"), AREALAND, INTPTLON, MTFCC ("G5210"), LDTYP ("O")`
- `2026 State Legislative Districts - Lower`: same shape with `SLDL ("097")`, `LSADC ("LL")`, `NAME ("State House District 97")`, `MTFCC ("G5220")`

`GEOID` = 2-digit state FIPS (`18`) + district code (`07` for CDs, `046`/`097` for SLDs). `BASENAME` is the bare district number as a string.

Latency samples today **[verified live]** (sequential unless noted):

| Call | min | median | max | bytes |
|---|---|---|---|---|
| `geographies/onelineaddress`, default layers (8 calls) | 0.296 s | 0.304 s | 0.612 s | 5,205 |
| same with `layers=54,56,58` (8 calls) | 0.289 s | 0.782 s | 0.973 s | 2,021 |
| `locations/onelineaddress` (no geographies, 5 calls) | 0.244 s | 0.246 s | 0.253 s | 640 |
| 10 parallel `geographies` calls, `layers=54,56,58` | 0.285 s | ~0.30 s | 0.548 s | — |
| pinned vintages `ACS2024/2025/2026_Current`, `Census2020_Current` (1 call each) | 0.47 s | — | 1.20 s | ~4.6–5.4 KB |
| `layers=all` (19 keys) | — | 0.837 s | — | 8,289 |

TCP connect ≈ 0.05 s; server time dominates. Restricting layers reduces bytes but did **not** reliably reduce time in this sample (server-side variance).

### A3. Layer ids/names and the `layers=` test **[verified live]**

`tigerWMS_Current` (`serviceDescription`: "Census Current (2026) WMS Legal and Statistical Entities Web Map Service; January 1, 2026 vintage", 80 layers):

| id | name |
|---|---|
| **54** | **120th Congressional Districts** (layer description: "120th Congressional Districts; January 1, 2026 vintage"; fields include `CDSESSN`, `CD120`) |
| **56** | **2026 State Legislative Districts - Upper** |
| **58** | **2026 State Legislative Districts - Lower** |
| 80 / 82 | States / Counties |
| 8 / 10 / 12 | Census Tracts / Census Block Groups / 2020 Census Blocks |
| 22 / 28 | County Subdivisions / Incorporated Places |
| 14 | Unified School Districts |

Same ids (54/56/58) in `tigerWMS_ACS2024` and `tigerWMS_ACS2025` (names "119th Congressional Districts", "2024 State Legislative Districts - Upper/Lower") and `tigerWMS_ACS2026` (120th / 2026). **Different in `tigerWMS_Census2020`**: 52 = "116th Congressional Districts", 54 = "2018 SLD - Upper", 56 = "2018 SLD - Lower" — so ids are stable across recent ACS/Current services but not across all vintages.

Test with restriction (Statehouse):

- `layers=54,56,58` → HTTP 200, 0.293 s, 2,035 B, keys exactly `["120th Congressional Districts","2026 State Legislative Districts - Lower","2026 State Legislative Districts - Upper"]`.
- `layers=120th Congressional Districts,2026 State Legislative Districts - Upper,2026 State Legislative Districts - Lower` (URL-encoded names) → identical result.
- Numeric ids for everything (`benchmark=4&vintage=4&layers=54,56,58`) → works.
- Structured endpoint `geographies/address?street=200 W Washington St&city=Indianapolis&state=IN&zip=46204&…&layers=54,56,58` → same three districts, 0.267 s.
- **Stale names** (`layers=119th Congressional Districts,2024 State Legislative Districts - Upper,…`) or a **bogus id** (`layers=999`) → HTTP 200 with the **full default 11-key set** (5,205 B) and no error field. A mix (`layers=54,2024 State Legislative Districts - Upper`) → only the valid layer (`120th Congressional Districts`). Unknown layers are silently dropped.

### A4. Failure modes **[verified live]**

No match — HTTP 200, `addressMatches` empty; identical shape for a fake address, a street with no house number, and a PO Box:

```json
{"result":{"input":{"address":{"address":"PO Box 7083, Indianapolis, IN 46207"},
  "vintage":{"isDefault":true,"id":"4","vintageName":"Current_Current","vintageDescription":"Current Vintage - Current Benchmark"},
  "benchmark":{"isDefault":true,"benchmarkDescription":"Public Address Ranges - Current Benchmark","id":"4","benchmarkName":"Public_AR_Current"}},
  "addressMatches":[]}}
```

Validation errors — HTTP 400 with `{"errors":[…],"status":"400"}` (empty/over-100-char address, missing/invalid `benchmark`/`vintage`).

Multiple matches — yes. `addressMatches` is an array and can be long: `200 W Washington St, IN` (no city/ZIP) → **50** matches (Alexandria, Attica, …, Indianapolis, …, Upland); `100 Main St, IN` → 50; `1000 Main St, Indiana` → several (Anderson, Auburn, Beech Grove, …). 50 appears to be a cap. With the `geographies` endpoint each match carries its own `geographies`. `100 Main St, Indianapolis, IN` (no ZIP) → 1 match but in ZIP 46216 (Lawrence area), i.e. possibly not the place the user meant.

Silent corrections — `200 W Washington St, Indianapolis, IN 46201` (wrong ZIP) → matched to 46204 with no warning; `200 W Washingtn Street…` (typo) → matched (batch: Non_Exact); `100 N Main St` → `100 MAIN ST` (directional dropped; Non_Exact); `Ste 200`, `, Apt 3`, ZIP+4 and a spelled-out state name are all tolerated and stripped.

Layer omitted vs "not defined" — if the point falls in no feature of a layer, the **key is absent** (Nashville had no `"Urban Areas"` key). For the legislative layers within a state, a point outside any district gets a **placeholder feature** instead: `geographies/coordinates?x=-87.2&y=42.2` (Lake Michigan, IL side) returned `"120th Congressional Districts": [{"GEOID":"17ZZ","CD120":"ZZ","BASENAME":"Congressional Districts not defined",…}]` and `"…Upper": [{"GEOID":"17ZZZ","SLDU":"ZZZ","NAME":"State Senate Districts not defined",…}]`. Treat `ZZ`/`ZZZ` as "no district".

Reverse lookup — `geographies/coordinates?x=<lon>&y=<lat>&benchmark=…&vintage=…&layers=54,56,58` returns `result.geographies` directly (no `addressMatches`), 0.27–0.59 s — usable if coordinates come from another geocoder or browser geolocation.

Reasons for no match per FAQ **[from docs]**: address/range not in MAF/TIGER (non-residential/commercial, new construction, renamed by local addressing authority, missing ranges, demolished), or Title 13 suppression in sparsely populated areas. PO Boxes have no street range, hence never match.

### A5. Layer-name / vintage drift **[verified live + inference]**

- Yes, the names embed the Congress number and the legislative year, and the field name embeds the Congress number (`CD120`). Vintage comparison for the Statehouse:

| `vintage` | Congressional key (CD field) | SLD keys (`LSY`) | notes |
|---|---|---|---|
| `Current_Current` | `120th Congressional Districts` (`CD120`, `CDSESSN:"120"`) | `2026 State Legislative Districts - Upper/Lower` (`2026`) | also includes `2020 Census Blocks` |
| `ACS2026_Current` | `120th …` (`CD120`) | `2026 …` | no blocks layer |
| `ACS2025_Current` | `119th Congressional Districts` (**no `CD119` field**; `CDSESSN:"119"`) | `2024 State Legislative Districts - Upper/Lower` (`2024`) | |
| `ACS2024_Current` | `119th …` (`CD119` present) | `2024 …` | |
| `Census2020_Current` | `116th Congressional Districts` (`CD116`) | `2018 …` → Senate District **36** (pre-2021 map) | do not use |

- For Indiana the 119th and 120th boundaries are identical (no mid-decade redistricting — see B7), so the district *numbers* are the same in every vintage from ACS2024 onward; only key/field names differ. For states that did redraw (TX, CA, MO, NC, OH, UT…), `Current_Current` now describes the districts for the Congress elected in Nov 2026, not the sitting one.
- **What to expect in January 2027 [inference]:** the flip does not track the Congress calendar. TIGERweb "Current" is a "January 1, YYYY vintage" that the Bureau republishes on its own schedule (it moved to the 2026 vintage some time before late Sept 2026). The 2027 vintage will most likely still be labelled "120th Congressional Districts" / `CD120`, and the "121st" label should appear with the January 1, 2028 vintage (published during 2028), with state legislative layers renamed "2028 …" at the same time. `ACS2025_Current` should keep returning 119th/2024 indefinitely (ACS vintages are frozen snapshots).
- Practical rule: choose the vintage by date (`ACS2025_Current` until 2027-01-03, then `Current_Current`), match keys with regexes (`/^(\d+)(st|nd|rd|th) Congressional Districts$/`, `/^(\d{4}) State Legislative Districts - (Upper|Lower)$/`), read the district from `BASENAME` or the tail of `GEOID`, check `CDSESSN` equals the expected Congress, and alert when a new key appears. This mirrors the fix in civ.iq PR #120 (2026-09-24), which reports the Sept 2026 flip broke both its "current representative" lookups (ballot-year districts shown as sitting ones in redistricted states) and its state-legislator lookups (null SLDs from unparsed renamed layers).

### A6. Alternatives (brief)

Google's Civic Information API **turned down `representativeInfoByAddress` and `representativeInfoByDivision` on April 30, 2025** (notice "Notice of Turndown of the Representatives API", google-civicinfo-api group, posted April 19, 2024: "Both representativeInfoByAddress and representativeInfoByDivision methods will be turned down next year in April 2025… There is no impact on Elections or Divisions APIs"); a `divisionsByAddress` method now returns OCD-IDs (e.g. `ocd-division/country:us/state:in/cd:7`, `sldu:46`, `sldl:97`) that you must join to your own roster **[news/docs, not tested — needs a key]**. Open States API v3 `GET https://v3.openstates.org/people.geo?lat=&lng=` — "Get list of people currently representing a given location. Note: Currently limited to state legislators and US Congress. Governors & mayors are not included." — requires a key (live probe without one: HTTP 403 `"Must provide API Key as ?apikey or X-API-KEY"`), takes coordinates not addresses, so it pairs with the Census `locations` endpoint; free-tier rate limits are not stated in the OpenAPI spec **[verified live for the 403; limits unknown]**. Geocodio appends `cd` (defaults to the 119th until the 120th is sworn in Jan 2027), `cd119`, `cd120` (added 2025-11-21), `stateleg` and `stateleg-next`, returning legislator names/contacts; pricing: first 2,500 credits/day free, then $1 per 1,000, and "Each category you add counts as one additional lookup for each record" (address + cd + stateleg = 3 credits) **[from geocod.io pages fetched today; geocodio.com itself was unreachable from here]**. Cicero: "Sign up for the Cicero free trial and get 1,000 credits good for 90 days"; then 5,000 credits $298 … 1M credits $8,848; "One credit equals one address matched to districts and officials" **[from pricing page fetched today]**. Indiana-specific: the free MyIGA Hypermedia API (`https://api.iga.in.gov`, docs at `https://docs.api.iga.in.gov/introduction.html`; token by emailing `apitoken.request@iga.in.gov`) exposes sessions, bills and legislators — not an address resolver, but the natural source for the district-number → legislator roster **[from docs/search]**. Commercial USgeocoder also exists.

---

## Part B — Indiana context

### B7. Sessions **[news/secondary + statute]**

Statutory frame (Indiana Code, fetched from FindLaw today):
- IC 2-2.1-1-2 (first/odd-year regular session): "shall convene on the third Tuesday after the first Monday of November of each even-numbered year" to "(1) Organize itself. (2) Elect its officers. (3) Receive the oath of office" (Organization Day); "shall reconvene in session no later than the fourth Monday in January of the following year"; "shall adjourn sine die not later than April 29 in any odd-numbered year". If a special session is called before that date, organization happens on the special session's first day.
- IC 2-2.1-1-3 (second/even-year regular session): convenes "on the third Tuesday after the first Monday of November of each odd-numbered year", reconvenes "no later than the fourth Monday in January", and "shall adjourn sine die not later than March 14 in any even-numbered year".

2026 session (second regular session, 124th General Assembly):
- Organization Day **Nov 18, 2025**.
- Redistricting episode: Gov. Mike Braun announced on **Oct 27, 2025** a special session to begin **Mon Nov 3, 2025** (congressional redistricting + conforming state tax code to federal changes); Senate President Pro Tem Rodric Bray's office said "the votes still aren't there". **The special session never convened.** Instead, leaders announced in late November (Nov 25–26) that the House would gavel in **Dec 1, 2025, "reconvening the 2026 regular session"** early (Speaker Huston: to "avoid any added session-related costs"). The House passed **HB 1032** (a 9R–0D map splitting Indianapolis) on **Dec 5, 2025, 57-41** (12 Republicans and 29 Democrats against). The Senate convened Dec 8 and **defeated HB 1032 on Dec 11, 2025, 31-19** (21 Republicans incl. Bray and six other leaders + all 10 Democrats against). Lawmakers recessed Dec 12. **Indiana's 2021-enacted congressional map is unchanged for the Nov 3, 2026 elections.** No renewed attempt or lawsuit changing the map was found for 2026.
- Regular business reconvened **Jan 5, 2026**; **adjourned sine die Fri Feb 27, 2026** (~7 pm), ahead of the Mar 14 deadline.
- Bills: **742 introduced — 452 House, 290 Senate; 163 became law (83 House-origin, 80 Senate-origin), ≈22%** (Indiana Capital Chronicle, "Democracy Day: A guide to how Indiana makes its laws", Casey Smith, Sept 15, 2026, via IPM). Short-session filing caps: senators ~10 bills, representatives 5. Conflicting figures seen elsewhere: Stateside Associates' wrap-up says "more than 800 bills introduced" (probably counting resolutions); one search snippet said "106 bills sent to the governor (58 House, 48 Senate)" — I could not verify that source, treat with low confidence.

2027 session (first regular session, 125th General Assembly — long/budget session):
- **Organization Day: Tuesday Nov 17, 2026** (statute: first Monday of Nov 2026 is Nov 2; third Tuesday after = Nov 17; corroborated by public event listings for that date).
- Must reconvene **no later than Mon Jan 25, 2027**; leaders and press say "early January" / "first full week of January 2027" (exact day is set by leadership — 2026's was Jan 5) **[WBAA 2026-09-01; FOX59 preview]**.
- Must **adjourn sine die by Thu Apr 29, 2027**; the FY2028-29 biennial budget is the centrepiece.

### B8. Federal delegation, 119th Congress **[verified live 2026-09-26 from `clerk.house.gov/xml/lists/MemberData.xml` (congress-num 119, session 2) and `senate.gov/general/contact_information/senators_cfm.xml` (last_updated 2026-09-23)]**

- Senators: **Todd Young (R, Class III, term ends Jan 3, 2029)**; **Jim Banks (R, Class I, term ends Jan 3, 2031)**.
- House (all sworn Jan 3, 2025; no `vacant` flags):

| District | Member | Party |
|---|---|---|
| IN-1 | Frank J. Mrvan | D |
| IN-2 | Rudy Yakym III | R |
| IN-3 | Marlin A. Stutzman | R |
| IN-4 | James R. (Jim) Baird | R |
| IN-5 | Victoria Spartz | R |
| IN-6 | Jefferson Shreve | R |
| IN-7 | André Carson | D |
| IN-8 | Mark B. Messmer | R |
| IN-9 | Erin Houchin | R |

- Turnover watch for the 120th Congress (begins **Jan 3, 2027**): all nine incumbents ran and **won renomination on May 5, 2026** (Yakym, Messmer, Houchin unopposed; Spartz ~59.9% vs Scott King; Baird beat state Rep. Craig Haggard; Stutzman beat Jon Kenworthy; Shreve beat Sarah Janisse Brown; Mrvan beat LaVetta Sparks-Wade; Carson renominated) **[WFYI, Indiana Capital Chronicle, May 5, 2026]**. General-election opponents: IN-1 Barb Regnitz (R); IN-2 Jamee Decio (D); IN-3 Kelly Thompson (D); IN-4 Drew Cox (D); IN-5 J.D. Ford (D, sitting state senator); IN-6 Cinde Wirth (D); IN-7 Patrick McAuley (R); IN-8 Mary Allen (D); IN-9 Brad Meyer (D). No resignations or retirement announcements were found as of today; the delegation for 2027 therefore depends on the Nov 3, 2026 results (IN-1 is the seat most likely to be competitive). Neither Senate seat is on the 2026 ballot. (A Wikipedia summary fetched for this question was garbled and was discarded.)

### B9. General Assembly composition and the 2026 election **[Ballotpedia, fetched today; statute]**

- **House: 100 seats**, all up every two years. **Senate: 50 seats**, four-year staggered terms, 25 up every two years. Composition as of Sept 2026: **House 70 R – 30 D**, **Senate 40 R – 10 D**, no vacancies. Governor Mike Braun (R); Speaker Todd Huston (R); Senate President Pro Tem Rodric Bray (R); Lt. Gov. Micah Beckwith presides over the Senate.
- 2026 ballot (primary May 5, general **Nov 3, 2026**): all 100 House seats and these **25 Senate districts: 1, 4, 6, 11, 14, 15, 17, 19, 21, 22, 23, 25, 26, 27, 29, 31, 38, 39, 41, 43, 45, 46, 47, 48, 49**.
- Guaranteed Senate turnover: **seven incumbents (all R) lost primaries** — Dan Dernulc (SD 1), Rick Niemeyer (6), Linda Rogers (11), Nick McKinley (17), Travis Holdman (19), James Buck (21), Greg Walker (41) — most of them redistricting "no" votes defeated by Trump-backed challengers (~$9M spent); Greg Goode and Spencer Deery (three-vote margin, possibly contested) survived. **Four retiring**: J.D. Ford (D-29, running for IN-5), Kyle Walker (R-31), Eric Bassler (R-39), **Andrea Hunley (D-46 — the district containing the Statehouse test address)**. So at least 11 of the 25 seats get new senators. Bray's pro tem post is expected to be contested at the November caucus/Organization Day.
- Timing: Ballotpedia: "Indiana legislators assume office the day after their general election" (**Nov 4, 2026**); the oath and organization (officers, leadership) happen on **Organization Day, Nov 17, 2026**. District geometry does not change (next state legislative redistricting follows the 2030 census), so only the district → legislator roster needs refreshing after Nov 3 and again after Nov 17 (leadership/committees), and after Jan 3, 2027 for Congress.

---

## Trimmed JSON snippets

Statehouse, `layers=54,56,58`, `Current_Current` (2,035 bytes total):

```json
{
  "result": {
    "input": {
      "address": {"address": "200 W Washington St, Indianapolis, IN 46204"},
      "vintage": {"isDefault": true, "id": "4", "vintageName": "Current_Current", "vintageDescription": "Current Vintage - Current Benchmark"},
      "benchmark": {"isDefault": true, "benchmarkDescription": "Public Address Ranges - Current Benchmark", "id": "4", "benchmarkName": "Public_AR_Current"}
    },
    "addressMatches": [
      {
        "tigerLine": {"side": "R", "tigerLineId": "107991471"},
        "geographies": {
          "2026 State Legislative Districts - Upper": [
            {"GEOID": "18046", "STATE": "18", "BASENAME": "46", "SLDU": "046", "LSADC": "LU", "FUNCSTAT": "N",
             "NAME": "State Senate District 46", "LSY": "2026", "LDTYP": "O", "MTFCC": "G5210",
             "OID": "2129042393386263", "OBJECTID": 567, "CENTLAT": "+39.7614047", "CENTLON": "-086.1279598",
             "INTPTLAT": "+39.7614373", "INTPTLON": "-086.1280147", "AREALAND": 94689519, "AREAWATER": 1497032}
          ],
          "120th Congressional Districts": [
            {"GEOID": "1807", "STATE": "18", "BASENAME": "7", "CD120": "07", "CDSESSN": "120", "LSADC": "C2", "FUNCSTAT": "N",
             "NAME": "Congressional District 7", "MTFCC": "G5200", "OID": "2119042393277829", "OBJECTID": 287,
             "CENTLAT": "+39.8252409", "CENTLON": "-086.1382276", "INTPTLAT": "+39.8242555", "INTPTLON": "-086.1381436",
             "AREALAND": 714862470, "AREAWATER": 17700060, "STGEOMETRY_Area": 1243512845.371937, "STGEOMETRY_Length": 148209.0495288396}
          ],
          "2026 State Legislative Districts - Lower": [
            {"GEOID": "18097", "STATE": "18", "BASENAME": "97", "SLDL": "097", "LSADC": "LL", "FUNCSTAT": "N",
             "NAME": "State House District 97", "LSY": "2026", "LDTYP": "O", "MTFCC": "G5220",
             "OID": "2139042393386378", "OBJECTID": 2782, "CENTLAT": "+39.7455009", "CENTLON": "-086.1983029",
             "INTPTLAT": "+39.7459148", "INTPTLON": "-086.1987175", "AREALAND": 66971773, "AREAWATER": 1724246}
          ]
        },
        "coordinates": {"x": -86.161793420796, "y": 39.767220924862},
        "addressComponents": {"zip": "46204", "streetName": "WASHINGTON", "preType": "", "city": "INDIANAPOLIS", "preDirection": "W",
                              "suffixDirection": "", "fromAddress": "200", "state": "IN", "suffixType": "ST", "toAddress": "298",
                              "suffixQualifier": "", "preQualifier": ""},
        "matchedAddress": "200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204"
      }
    ]
  }
}
```

Same address pinned to `vintage=ACS2025_Current` (sitting 119th Congress; note no `CD119` key):

```json
"geographies": {
  "119th Congressional Districts": [{"GEOID": "1807", "BASENAME": "7", "CDSESSN": "119", "NAME": "Congressional District 7", "LSADC": "C2", "STATE": "18", ...}],
  "2024 State Legislative Districts - Upper": [{"GEOID": "18046", "BASENAME": "46", "SLDU": "046", "LSY": "2024", "NAME": "State Senate District 46", ...}],
  "2024 State Legislative Districts - Lower": [{"GEOID": "18097", "BASENAME": "97", "SLDL": "097", "LSY": "2024", "NAME": "State House District 97", ...}]
}
```

Point with no district (Lake Michigan, `geographies/coordinates`):

```json
"120th Congressional Districts": [{"GEOID": "17ZZ", "CD120": "ZZ", "BASENAME": "Congressional Districts not defined", "NAME": "Congressional Districts not defined", "LSADC": "00", "FUNCSTAT": "F", ...}],
"2026 State Legislative Districts - Upper": [{"GEOID": "17ZZZ", "SLDU": "ZZZ", "NAME": "State Senate Districts not defined", ...}]
```

Validation error:

```json
{"errors": ["Address cannot be empty and cannot exceed 100 characters"], "status": "400"}
```

Batch output rows (no header; `geographies/addressbatch`):

```
"1","200 W Washington St, Indianapolis, IN, 46204","Match","Exact","200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204","-86.161793420796,39.767220924862","107991471","R","18","097","391002","2038"
"4","100 N Main St, Nashville, IN, 47448","Match","Non_Exact","100 MAIN ST, NASHVILLE, IN, 47448","-86.240772207645,39.205181031981","43524881","R","18","013","974800","3037"
"6","PO Box 7083, Indianapolis, IN, 46207","No_Match"
```

---

## Gaps and risks

1. **Layer-name and field-name drift (already happened).** Keys embed the Congress ordinal and legislative year; `CDnnn` field names change per Congress and are not even consistent within a vintage family (`ACS2025_Current` lacks `CD119`). The Sept 2026 flip to "120th"/"2026" broke at least one civic app. Mitigation: regex on keys, read `BASENAME`/`GEOID`, assert `CDSESSN`, pin `ACS2025_Current` for the sitting Congress until 2027-01-03, and add a canary test that fails when an unexpected key appears. Unknown `layers=` values are silently ignored, so a stale layer *name* would quietly return the full default payload — prefer ids 54/56/58 and validate the returned keys.
2. **Latency and availability.** ~0.3 s median but tails to ~1.2 s; no SLA, no status page, no documented rate limit (also no guarantee there isn't an undocumented one). Use a 5–10 s timeout, one retry with backoff, cache results keyed on the normalized `matchedAddress` (or a hash of the input), and consider a fallback (Geocodio/Open States or local point-in-polygon on TIGER/Line CD/SLDU/SLDL shapefiles for Indiana).
3. **No-match and near-miss handling.** No-match is a 200 with an empty array; PO Boxes, new construction, some rural and commercial addresses will not match. Ambiguous input can return up to 50 candidates; a missing ZIP can pick the wrong town; a wrong ZIP is silently "fixed". Require ZIP (or city+state), treat `addressMatches.length !== 1` as "ask the user", always show `matchedAddress` back for confirmation, and check for `ZZ`/`ZZZ` placeholders and missing keys.
4. **Batch is not a district tool.** The batch endpoint returns only state/county/tract/block; bulk district assignment needs batch coordinates + per-point `geographies/coordinates` calls or local point-in-polygon. FAQ also warns batch match counts vary under load.
5. **Match quality is opaque.** Single-address JSON exposes no match type/score; `Exact`/`Non_Exact` exists only in batch output. Coordinates are interpolated along TIGER address ranges (User Guide), typically fine for district assignment but can misplace a point that sits right on a district boundary.
6. **Privacy.** Every lookup sends a resident's street address to a US federal server (`geocoding.geo.census.gov`, HTTPS, F5 bot-defense cookie set). The docs contain no retention or logging statement; only the general census.gov privacy policy applies. Recommendations: call server-side (no CORS anyway) so the user's IP is not paired with the address by a third party; send only the address (no name/email); don't persist raw addresses in your logs — store the resolved districts and, if caching, a salted hash; disclose the lookup in your privacy notice; consider the fully local alternative (TIGER/Line shapefiles + a self-hosted geocoder) if this is a concern.
7. **CORS.** Not supported → browser code must go through your backend (JSONP exists but is not recommended).
8. **Roster churn ahead.** Indiana district geometry is stable through 2030, but the district → person mapping changes on Nov 4, 2026 (state legislators assume office), Nov 17, 2026 (Organization Day: leadership/committees), and Jan 3, 2027 (120th Congress). At least 11 of 25 Senate seats and possibly several of 100 House seats will have new members; the Statehouse's own Senate District 46 is an open seat.
9. **Documentation staleness.** API doc updated 02/2026 but still describes only the generic layer list; FAQ is from 05/2024; Ballotpedia and some news pages carry scheduling quirks (e.g. "scheduled to convene Dec 1, 2025"). Verify against live calls, not docs.

---

## Sources

Census Geocoder and TIGERweb (all fetched 2026-09-26)
- https://geocoding.geo.census.gov/geocoder/Geocoding_Services_API.html and .pdf ("Last updated 02/2026")
- https://www2.census.gov/geo/pdfs/maps-data/data/Census_Geocoder_FAQ.pdf (05/15/2024); https://www2.census.gov/geo/pdfs/maps-data/data/Census_Geocoder_User_Guide.pdf
- https://www.census.gov/programs-surveys/geography/technical-documentation/complete-technical-documentation/census-geocoder.html
- https://geocoding.geo.census.gov/geocoder/benchmarks?format=json ; https://geocoding.geo.census.gov/geocoder/vintages?benchmark=Public_AR_Current&format=json
- https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/tigerWMS_Current/MapServer?f=pjson (and tigerWMS_ACS2024/ACS2025/ACS2026/Census2020)
- https://github.com/civdotiq/civ.iq/pull/120 (2026-09-24, "current reps use sitting 119th districts; parse renamed Census layers")

Alternatives
- https://groups.google.com/g/google-civicinfo-api/c/9fwFn-dhktA (Notice of Turndown of the Representatives API, 2024-04-19); https://support.picnet.net/hc/en-us/articles/25130331666459
- https://v3.openstates.org/openapi.json ; https://docs.openstates.org/api-v3/
- https://www.geocod.io/updates/2025-11-21-access-congressional-district-boundaries-for-the-upcoming-120th-congress ; https://www.geocod.io/pricing/
- https://www.cicerodata.com/pricing/
- https://docs.api.iga.in.gov/introduction.html (MyIGA Hypermedia API)

Indiana
- Indiana Code 2-2.1-1-2 and 2-2.1-1-3 via FindLaw: https://codes.findlaw.com/in/title-2-general-assembly/in-code-sect-2-2-1-1-2/ , https://codes.findlaw.com/in/title-2-general-assembly/in-code-sect-2-2-1-1-3
- https://ballotpedia.org/2026_Indiana_legislative_session ; https://ballotpedia.org/Indiana_State_Senate_elections,_2026 ; https://ballotpedia.org/Indiana_House_of_Representatives_elections,_2026
- https://www.wfyi.org/public-affairs/2025-10-27/mike-braun-calls-special-session-to-redraw-indianas-congressional-maps (2025-10-27)
- https://indianacapitalchronicle.com/2025/11/03/indiana-lawmakers-set-mid-cycle-redistricting-work-for-december/ ; https://indianacapitalchronicle.com/2025/11/25/indiana-house-returning-next-week-amid-redistricting-standoff/ (site blocks automated fetch; content via search snippets)
- https://indianacitizen.org/redistricting-defeated-indiana-senate-votes-against-redrawing-congressional-map/ (2025-12-11)
- https://news.ballotpedia.org/2025/12/12/indiana-senate-votes-against-new-all-republican-congressional-map/ ; https://en.wikipedia.org/wiki/2025_Indiana_redistricting_attempt
- https://www.indianasenaterepublicans.com/charbonneau-general-assembly-kicks-off-2026-session (2025-11-18; "Jan. 5" reconvene, "March 14" deadline)
- https://www.wfyi.org/public-affairs/2026-02-27/indiana-2026-general-assembly-legislative-session-wrap-up ; https://www.stateside.com/blog/2026-indiana-legislative-session-wrap
- https://www.ipm.org/news/2026-09-15/democracy-day-a-guide-to-how-indiana-makes-its-laws (ICC, Casey Smith, 2026-09-15: 742 / 452 / 290 / 163)
- https://www.wbaa.org/statewide/2026-09-01/want-a-say-in-indianas-next-budget-heres-how-to-tell-your-state-lawmaker ; https://fox59.com/news/indiana-governor-mike-braun-other-lawmakers-preview-2027-legislative-session-priorities/
- https://clerk.house.gov/xml/lists/MemberData.xml ; https://www.senate.gov/general/contact_information/senators_cfm.xml
- https://www.wfyi.org/statewide/2026-05-05/watch-results-come-in-for-indianas-u-s-house-primary-races ; https://indianacapitalchronicle.com/2026/05/05/indiana-incumbents-fend-off-primary-election-challengers-in-congressional-races/
- https://www.wfyi.org/statewide/2026-05-05/trump-backed-challengers-defeat-indiana-senators-who-blocked-redistricting-push ; https://indianacapitalchronicle.com/2026/05/05/trump-backed-candidates-romp-to-wins-in-indiana-senate-races/
- https://www.oasisforlife.org/oasis-events/rally-at-the-statehouse (event listing citing Organization Day, Tue Nov 17, 2026)
