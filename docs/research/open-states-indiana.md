# Open States API v3 as the source for Indiana General Assembly data

Research report, 2026-09-26. Scope: using Open States API v3 (Plural) to backfill the Indiana 2026 session now and run incremental updates during the 2027 session (convenes January 2027), covering bills, sponsors, actions, versions/text, roll-call votes with per-legislator positions, and legislators.

No Open States API key was available. Evidence labels used throughout:

- **[verified live]** — observed directly (HTTP probes, downloaded files) on 2026-09-26.
- **[from docs/spec]** — docs.openstates.org, the OpenAPI document at `https://v3.openstates.org/openapi.json`, IGA docs.
- **[from source code]** — `openstates/api-v3` (the API server), `openstates/openstates-scrapers` (Indiana scraper), `openstates/openstates-core` (importer), `openstates/openstates.org` (bulk exporter, profiles), `openstates/people` (legislator YAML), all read from the `main` branch on GitHub.
- **[unverified]** — could not be confirmed without a key or was not published anywhere reachable.

---

## Summary

1. **Auth & limits.** Key goes in `X-API-KEY` header or `?apikey` query parameter [verified live: 403 without a key, 401 with a bogus one]. Rate limits are not documented anywhere public; the server source on `main` defines per-key tiers `default` 10/min & 250/day, `bronze` 40/min & 1,000/day, `silver` 80/min & 50,000/day, `unlimited` 360/min [from source code, `api/auth.py`, last changed 2025-09-10]. The day counter resets at 00:00 UTC. New keys start at `default`; upgrades are by emailing `contact@openstates.org` ("Request call volume increase"). `per_page` caps: **20** for `/bills`, **50** for `/people`, 52 for `/jurisdictions` [from source code; the OpenAPI spec only shows the default of 10].
2. **Sessions.** Indiana jurisdiction id is `ocd-jurisdiction/country:us/state:in/government`. Sessions on `main`: `2025` ("2025 Regular Session") and `2026` ("2026 Regular Session", `active: True`, dates flagged `# TODO correct dates`). **There is no 2025 special session identifier and no 2027 session yet.** The December 2025 redistricting votes were taken inside the *Second Regular Session of the 124th General Assembly*, i.e. Open States session `2026` — confirmed by the roll-call PDFs for HB 1032 dated DEC 02–11, 2025 [verified live].
3. **Bills.** All requested parameters and includes exist as named. `updated_since` filters `Bill.updated_at >= fromisoformat(value)` (ISO-8601, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS`). `updated_at` is bumped only when the bill or its *bill-owned* sub-objects change (actions, sponsorships, versions, documents, abstracts, titles, sources). **Vote events are a separate import and do not bump `Bill.updated_at`** [from source code]. `action_since` is a string compare on `latest_action_date`.
4. **People.** Parameters and fields confirmed. `/people?jurisdiction=in` returns *current* members only. Indiana `district` is a plain string like `'46'` (not zero-padded). `people.geo` exists and works by calling an internal `divisions.geo` service that is publicly reachable without a key [verified live].
5. **Votes.** The Indiana scraper uses the IGA API (`api.iga.in.gov`, `x-api-key`, env `INDIANA_API_KEY`) for bill metadata and roll-call *metadata*, then downloads each roll call **as a PDF** and parses names by column. Per-legislator options recorded: `yes`, `no`, `excused`, `not voting`. Names are surnames with disambiguators ("Walker G", "Jackson, L", "Ford J.D.", "Smith, H"); the people repo carries these as `other_names`, and a live 2025 Senate vote page showed 50/50 voters resolved. **Only floor roll calls are captured; committee votes are not.** `motion_classification` is hard-coded to `["passage"]` for every vote, including amendment and procedural votes.
6. **Bulk.** Per-session CSV and JSON zips exist for Indiana 2017–2026 (Indiana 2026 updated 2026-09-26). Download links are hidden behind login on the page, but the S3 objects are public and their URLs are exposed through the API (`legislative_sessions[].downloads[]`). Legislator CSV (`https://data.openstates.org/people/current/in.csv`) and a 10.7 GB monthly PostgreSQL dump are public with no login [verified live].
7. **Freshness & terms.** No published scrape schedule; vote pages say "updated periodically throughout the day". Status is available via the API (`latest_bill_update`, `include=latest_runs`). Terms: "We make no copyright claim over any of the data we collect & publish"; no attribution required; no commercial-use restriction stated.
8. **IGA API.** Free token by email to `apitoken.request@iga.in.gov`; `x-api-key` header plus a `User-Agent: iga-api-client-<token>`; per-minute rate limit (number unpublished) with HTTP 429. Roll calls and committee vote sheets are PDF-only for individual positions; bill text is PDF (JSON metadata only). The same PDFs are publicly downloadable from `iga.in.gov/pdf-documents/...` without any key [verified live].

---

## 1. Auth & limits

### How the key is passed [verified live] [from docs/spec]

- Docs (`https://docs.openstates.org/api-v3/`): "API keys are required. You can register for an API key and once activated, you'll pass your API key via the `X-API-KEY` header or `?apikey` query parameter." Registration: `https://open.pluralpolicy.com/accounts/profile/`.
- OpenAPI: every operation lists `apikey [query]` and `x-api-key [header]` parameters; `components.securitySchemes` is absent (null).
- Live probes on 2026-09-26:
  - No key: `HTTP 403` — `{"detail":"Must provide API Key as ?apikey or X-API-KEY. Login and visit https://openstates.org/account/profile/ for your API key."}`
  - Bogus key: `HTTP 401` — `{"detail":"Invalid API Key. ..."}`
  - Inactive key (from source): `HTTP 401` — `"Inactive API Key. ..."`.
  - Over limit (from source): `HTTP 429` with detail like `exceeded limit of 10/min: 11` or `exceeded limit of 250/day: 251`.

### Key activation [from source code: `openstates.org/profiles/views.py`, `templates/account/profile.html`]

- Account email must be verified, then the user clicks "request key"; the profile is set to tier `default` (`request_key()` sets `api_tier = "default"`). Tier is shown on the profile page; the only upgrade path shown is `mailto:contact@openstates.org` labelled "Request call volume increase (email)". Keys can also be set `inactive`.

### Rate limits and daily quotas

Not published on docs.openstates.org, the Plural help center (`https://help.pluralpolicy.com/how-to-access-the-open-states-api`, which only points to open.pluralpolicy.com), or the Plural pricing page (`https://pluralpolicy.com/pricing/`: Essential $59/mo per seat, Professional $5,000/yr, Enterprise custom — none mention API access). The help center says API "plan and packaging options" require a sales demo.

Server definitions on `main` [from source code: `api-v3/api/auth.py` + `api/rate_limiter.py`]:

```python
Tier(name, per_minute, per_hour, per_day)
Tier("default",   10,  0,           250)
Tier("bronze",    40,  0,         1_000)
Tier("silver",    80,  0,        50_000)
Tier("unlimited", 360, 0, 1_000_000_000)
```

- `per_hour = 0` means no hourly limit. Limits are per API key. Minute buckets are keyed on the current minute; the day bucket is keyed on the **UTC date** (`datetime.utcnow()` because `use_redis_time=False`), so the daily quota resets at 00:00 UTC.
- Commit history of `api/auth.py`: 2021-09-29 "right-size default & bronze tiers" (default became 250/day, bronze 1,000/day; older public numbers were 500 and 5,000/day — GitHub discussion openstates/issues #205 and old blog posts quote those and are stale); 2024-08-19 "increase unlimited tier requests per minute" (240→360); 2025-09-10 "Separate usage rate counting for day by allowed usage and raw usage" (blocked requests no longer consume the daily count).
- Plural's *deployed* configuration could differ from `main`; the tier a new key receives today and the price of bronze/silver are **[unverified]**.
- Legacy API v2 tiers in `openstates.org/profiles/models.py` (`Limit(daily_requests, requests_per_second, burst_size)`) are for the retired GraphQL API and do not apply to v3.

### `per_page` maximums

The OpenAPI spec shows only `per_page: integer, default 10` (no `maximum`). The caps are enforced in code [from source code: `api/pagination.py`, `api/bills.py`, `api/people.py`, `api/jurisdictions.py`]:

| Endpoint | default | `max_per_page` |
|---|---|---|
| `/bills` | 10 | **20** |
| `/people` | 10 | **50** |
| `/jurisdictions` | 52 | 52 |
| `/committees`, `/events` | 20 | not checked |

Out of range → `HTTP 400 {"detail":"invalid per_page, must be in [1, 20]"}`. `page` beyond `max_page` → `HTTP 404 {"detail":"invalid page, must be in [1, N]"}`. Response envelope: `{"results":[...],"pagination":{"per_page","page","max_page","total_items"}}`.

---

## 2. Jurisdiction & sessions

### Jurisdiction [from docs/spec] [from source code]

- Id: `ocd-jurisdiction/country:us/state:in/government`. The `jurisdiction` parameter and the `/bills/{jurisdiction}/...` path accept a 2-letter abbreviation (`in`), the full name (`Indiana`), or the ocd id (`jurisdiction_filter()` in `api/utils.py`).
- `GET /jurisdictions/{jurisdiction_id}?include=legislative_sessions,organizations,latest_runs` returns `Jurisdiction{id, name, classification, division_id, url, latest_bill_update (date-time), latest_people_update (date-time), organizations[]{id,name,classification,districts[]{label,role,division_id,maximum_memberships}}, legislative_sessions[]{identifier,name,classification,start_date,end_date,downloads[]{created_at,updated_at,data_type,url}}, latest_runs[]{success,start_time,end_time}}`.
- Could not call it live (key required). The session list below is therefore from the scraper metadata that feeds the database.

### Indiana `legislative_sessions` [from source code: `openstates-scrapers/scrapers/in/__init__.py`, last commits 2025-11-15 and 2025-11-19]

Recent entries, trimmed:

```python
{"_scraped_name": "Special Session 122nd General Assembly (2022)",
 "classification": "primary", "identifier": "2022ss1", "name": "2022 Special Session",
 "start_date": "2022-07-25", "end_date": "2022-08-14", "active": False},
{"_scraped_name": "First Regular Session 124th General Assembly (2025)",
 "classification": "primary", "identifier": "2025", "name": "2025 Regular Session",
 "start_date": "2025-01-09", "end_date": "2025-04-29", "active": False},
{"_scraped_name": "Second Regular Session 124th General Assembly (2026)",
 "classification": "primary", "identifier": "2026", "name": "2026 Regular Session",
 # TODO correct dates
 "start_date": "2026-01-09", "end_date": "2026-04-29", "active": True},
```

Findings:

- **2025**: `identifier` `2025`, `name` `2025 Regular Session`.
- **2026**: `identifier` `2026`, `name` `2026 Regular Session`. The dates are wrong (the session actually convened 2025-12-01 for redistricting and adjourned sine die 2026-02-27 per Stateside Associates' wrap-up) but only affect the importer's person-resolution date filters.
- **2025 special session: none.** The December 2025 redistricting work (HB 1032) was done inside the 2026 regular session convened early. Evidence [verified live]: `https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1032/rollcalls/HB1032.28_H.pdf` reads "Indiana House of Representatives / SECOND REGULAR SESSION 124TH GENERAL ASSEMBLY DEC 05, 2025 / Roll Call 28: Bill Passed / HB 1032 - Smaltz - 3rd Reading Yea 57 Nay 41", and `HB1032.8_S.pdf` reads "Senate / SECOND REGULAR SESSION 124TH GENERAL ASSEMBLY DEC 11, 2025 / Roll Call 8: Bill Defeated / HB 1032 - Gaskill - 3rd Reading Yea 19 Nay 31". The IGA bill page is `https://iga.in.gov/legislative/2026/bills/house/1032`. Expect these votes under session `2026`.
- **2027: not listed.** Pattern from history: the 2026 entry was added 2025-11-15 ("add 2026 session, inactive for now") and enabled 2025-11-19 ("enable 2026 session now that one bill is posted"). Expect `2027` / `2027 Regular Session` to appear in November 2026 once prefiled bills exist. A special session would follow the `YYYYss1` pattern (`2018ss1`, `2022ss1`).
- Session names are also what the bulk pages show ("Indiana 2025 Regular Session", "Indiana 2026 Regular Session") [verified live].

---

## 3. Bills

### `GET /bills` parameters [from docs/spec, cross-checked with `api/bills.py`]

| Parameter | Type | Notes |
|---|---|---|
| `jurisdiction` | string | abbr, name or ocd id. Required unless `q` is given. |
| `session` | string | session `identifier` (e.g. `2026`). Requires `jurisdiction` (else 400). |
| `chamber` | string | `from_organization.classification` (`lower`/`upper`). |
| `identifier` | string[] (repeatable) | up to 20 per request, normalized via `fix_bill_id` (so `HB1032` matches `HB 1032`). |
| `classification` | string | e.g. `bill`, `resolution` (array-contains). |
| `subject` | string[] | array-contains all given subjects. |
| `updated_since` | string | `Bill.updated_at >= datetime.fromisoformat(value)`; 400 "datetime must be in ISO-8601 format, try YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS" on parse failure. |
| `created_since` | string | same parsing, on `created_at`. |
| `action_since` | string | `Bill.latest_action_date >= value` as a plain string compare (`YYYY-MM-DD`). |
| `sponsor` | string | person name (exact `BillSponsorship.name`) or `ocd-person/...` id. |
| `sponsor_classification` | string | requires `sponsor`; e.g. `author`. |
| `q` | string | if it looks like a bill id → exact identifier match; else Postgres `websearch_to_tsquery('english', q)` full text. |
| `include` | enum[] | `sponsorships, abstracts, other_titles, other_identifiers, actions, sources, documents, versions, votes, related_bills`. |
| `sort` | enum | `updated_asc, updated_desc (default), first_action_asc, first_action_desc, latest_action_asc, latest_action_desc`. |
| `page`, `per_page` | int | `per_page` max 20. |

Non-included sections are **omitted** from the JSON (the API uses `response_model_exclude_none`), not returned as `[]`.

### `updated_since` semantics [from source code: `openstates-core/openstates/importers/base.py`, `data/models/base.py`]

- `updated_at` is Django `auto_now=True` on the bill row. The importer (`import_item`) compares scraped data with the DB; it calls `obj.save()` (bumping `updated_at`) only if a top-level field changed or `_update_related()` reported a change in a bill-owned related set. Unchanged bills are not touched (openstates/issues #171, closed 2021).
- Bill-owned related sets that bump it: `abstracts`, `other_titles`, `other_identifiers`, `actions` (+ `related_entities`), `related_bills`, `sponsorships`, `sources`, `documents`/`versions` (+ `links`). When any item in a set differs, the whole set is **deleted and recreated**, so sub-object UUIDs (`actions[].id`, `sponsorships[].id`, `versions[].id`, `documents[].id`) are not stable across updates.
- **Votes do not bump the bill.** `VoteEvent` is imported by `VoteEventImporter` as its own object (`bill_id` FK). Adding/changing a vote updates the vote row only. Vote events for a bill that are no longer produced by the scraper are deleted in `postimport()`. Matching of an existing vote: by `identifier` if present, else `(legislative_session, bill_id, motion_text, start_date, organization)` — Indiana sets no `identifier`, so vote `id`s are stable only while `motion_text`/`start_date` are unchanged.
- In practice an Indiana floor roll call almost always coincides with a new action on the same day (which bumps `updated_at`), but PDFs that are posted late or corrected can change votes silently. Mitigation is in "Gaps and risks".
- `first_action_date`, `latest_action_date`, `latest_action_description`, `latest_passage_date` are recomputed from actions at import (`computed_fields.update_bill_fields`); `latest_passage_date` = latest action whose classification contains `passage`.

### Bill object [from docs/spec] with Indiana specifics [from source code: `scrapers/in/bills.py`]

`Bill{id (ocd-bill/uuid), session, jurisdiction{id,name,classification}, from_organization{id,name,classification}, identifier, title, classification[], subject[], extras{}, created_at, updated_at, openstates_url, first_action_date, latest_action_date, latest_action_description, latest_passage_date, + included arrays}`.

- `identifier`: web notation with a space, e.g. `HB 1032`, `SB 1`, `HCR 1`, `SJR 2` (the scraper rewrites IGA's `HC 1`/`SJ 2` to `HCR 1`/`SJR 2`).
- `classification`: one of `["bill"]`, `["resolution"]`, `["concurrent resolution"]`, `["joint resolution"]`.
- `title`: IGA `description`, else `latestVersion.shortDescription`, else the bill id (with a scraper warning).
- `subject[]`: IGA subject entries from the latest version (upper-case headings).
- `abstracts[]`: `{abstract: <IGA digest>, note: "Digest"}`.
- `sources[]`: `https://iga.in.gov/legislative/{session}/bills/house/1032`-style page plus `https://api.iga.in.gov/{session}/bills/hb1032` with `note: "API details"`.
- `other_titles`, `other_identifiers`, `related_bills`: empty for Indiana.

**Sponsorship** `{id, name, entity_type, organization, person, primary, classification}`: `name` = `"{firstName} {lastName}"` from IGA; `entity_type` = `"person"`; `classification` ∈ `author | coauthor | sponsor | cosponsor`; `primary` = true for `author`/`sponsor`; `person` = resolved `CompactPerson{id,name,party,current_role}` or `null` if unresolved.

**Action** `{id, organization{id,name,classification}, description, date, classification[], order, related_entities[]{name,entity_type,organization,person}}`: `organization.classification` ∈ `lower | upper | executive` (executive when the description mentions "governor"); `date` is `YYYY-MM-DD` only; classifications from regex rules (`reading-1/2/3`, `passage`, `failure`, `referral-committee`, `committee-passage`, `committee-failure`, `amendment-passage/failure/withdrawal`, `executive-signature`, `executive-veto`, `veto-override-passage`, `became-law`, `filing`, `withdrawal`, `referral`, `receipt`); a `related_entities` organization entry is added when the text matches `committee on (.*)`.

**Version / document** `{id, note, date, classification, links[]{url, media_type}}`:
- `versions[]`: `note` = IGA `stageVerbose` (e.g. "Introduced House Bill (H)"), `date` empty, `media_type` `application/pdf`, `url` = **public** `https://iga.in.gov/pdf-documents/{ga}/{year}/{originChamber}/{bills|resolutions}/{billName}/{printVersionName}.pdf` (e.g. `.../124/2026/house/bills/HB1032/HB1032.02.COMH.pdf`, fetchable without a key [verified live]).
- `documents[]`: notes prefixed `Committee Amendment:`, `Floor Amendment:`, `Amendment:`, `Fiscal Note:`, `Committee Report:`; `url` = `https://api.iga.in.gov{link}?format=pdf`, which **requires an IGA API key** to fetch (the old `in-proxy.openstates.org` proxy is defined but unused; openstates/issues #266 is still open).

**Vote** `VoteEvent{id (ocd-vote/uuid), identifier, motion_text, motion_classification[], start_date, result, organization{id,name,classification}, votes[]{id, option, voter_name, voter{id,name,party,current_role}|null}, counts[]{option, value}, sources[]{url,note}, extras{}}`:
- `identifier`: empty string for Indiana.
- `motion_text`: the PDF's bill line minus the count, e.g. `HB 1065 - Niemeyer - 3rd Reading`, `HB 1032 - Smaltz - 2nd Reading` (an amendment vote), `Committee Report - Wesco`, `Postpone Indefinitely - Johnson B`, `HB 1032 - Smaltz` (ruling of the chair).
- `motion_classification`: always `["passage"]` (hard-coded; openstates/issues #19).
- `start_date`: ISO datetime with offset, e.g. `2026-02-24T11:35:46-05:00` (America/Indiana/Indianapolis).
- `result`: `pass` / `fail`, from the PDF heading keywords PASSED, PREVAILED, SUSTAINED, OVERRIDDEN, ADOPTED (pass) / FAILED, DEFEATED, NOT SECONDED, REJECTED (fail).
- `counts[]`: `yes`, `no` (taken from the IGA API `results.yea/nay`, PDF values logged if different), `excused`, `not voting` (from the PDF).
- `votes[].option`: `yes | no | excused | not voting`. `voter` is `null` when the name did not resolve.
- `sources[0].url`: the public iga.in.gov roll-call PDF, e.g. `https://iga.in.gov/pdf-documents/124/2025/house/bills/HB1001/rollcalls/HB1001.393_S.pdf` [verified live on an Open States vote page].

Live example [verified live, `https://open.pluralpolicy.com/vote/97994311-0eae-4674-b95f-21f2287e7701/`]: "Vote on HB 1001 — Motion Text: HB 1001 - Mishler - 2nd Reading — Indiana 2025 Regular Session — Apr 14, 2025 — Outcome: Fail — Yes 9, No 39, Excused 1, Not Voting 1", with all 50 senators rendered as resolved person links (including Greg Walker, Kyle Walker, La Keisha Jackson, J.D. Ford, Tyler Johnson).

### Single-bill endpoints [from docs/spec] [from source code]

- `GET /bills/{jurisdiction}/{session}/{bill_id}?include=...` — `jurisdiction` = `in` | `Indiana` | ocd id; `session` = `2026`; `bill_id` is normalized with `fix_bill_id` and upper-cased (`hb1032`, `HB1032`, `HB 1032` all work). 404 `{"detail":"No such Bill."}` when absent.
- `GET /bills/ocd-bill/{openstates_bill_id}?include=...` — pass only the UUID part (the server prefixes `ocd-bill/`).
- Same `include` enum as the list endpoint; both count against the rate limit like any request.

---

## 4. People

### `GET /people` [from docs/spec] [from source code: `api/people.py`]

Parameters: `jurisdiction` (abbr/name/id), `name` (case-insensitive substring over `name` and `other_names`), `id` (repeatable `ocd-person/...`), `org_classification` (`legislature | executive | lower | upper | government`, matched against `current_role.org_classification`), `district` (exact match on `current_role.district`, requires `jurisdiction`), `include` (`other_names, other_identifiers, links, sources, offices`), `page`, `per_page` (max 50). One of `jurisdiction`, `name`, or `id` is required.

Important behaviour: with `jurisdiction`, the query adds `Person.current_role IS NOT NULL`, so **only current office-holders are returned**. Former legislators (resignations, mid-term replacements) are reachable by `id` or `name` only.

Person object: `Person{id, name, party, current_role{title, org_classification, district (string|integer), division_id}, jurisdiction{id,name,classification}, given_name, family_name, image, email, gender, birth_date, death_date, extras{}, created_at, updated_at, openstates_url, other_identifiers[]{identifier,scheme}, other_names[]{name,note}, links[]{url,note}, sources[]{url,note}, offices[]{name,fax,voice,address,classification}}`.

Indiana: 150 YAML files in `openstates/people` `data/in/legislature` (100 House + 50 Senate) [verified live]. Sample [verified live, `Andrea-Hunley-f22b3c5a-950d-4e0c-83c8-bf9a7c005c73.yml`]:

```yaml
id: ocd-person/f22b3c5a-950d-4e0c-83c8-bf9a7c005c73
name: Andrea Hunley
given_name: Andrea
family_name: Hunley
email: s46@iga.in.gov
party:
- name: Democratic
roles:
- start_date: 2022-11-09
  type: upper
  jurisdiction: ocd-jurisdiction/country:us/state:in/government
  district: '46'
other_names:
- name: A. Hunley
- name: A.M. Hunley
- name: Hunley, A.
```

And `Aaron-Freeman-...yml` (Senate 32) carries `other_identifiers: [{scheme: legacy_openstates, identifier: INL000285}]` and `sources` including `https://api.iga.in.gov/2021/legislators/aaron_freeman_1`; `Beau-Baird-...yml` (House 44) has `district: '44'`, `email: h44@iga.in.gov`, links to `https://iga.in.gov/legislative/2026/legislators/legislator_beau_baird_1/`.

- **District format**: plain number string, not zero-padded (`'46'`, `'5'`, `'4'`, `'7'`). The API returns `current_role.district` as a string; the public CSV column `current_district` shows `32`, `29`, `77` [verified live]. Filter with `district=7`, not `07`.
- **Identifiers**: `other_identifiers` schemes seen are only `legacy_openstates` (e.g. `INL000285`) and `openstates` (merged duplicate ids). **No IGA legislator id is stored as an identifier.** IGA linkage is available indirectly via `sources`/`links` (`https://api.iga.in.gov/{year}/legislators/{first}_{last}_1`, `https://iga.in.gov/legislative/{year}/legislators/legislator_{first}_{last}_1`) on many but not all people (Hunley lacks the API source), and via the email convention `s{district}@iga.in.gov` (Senate) / `h{district}@iga.in.gov` (House), which the people scraper generates from the district [from source code: `scrapers_next/in/people.py`].
- The Indiana people scraper reads the four caucus websites (Indiana House Republicans/Democrats, Senate Republicans/Democrats), not the IGA API, and district is parsed from "District N" text.

### `GET /people.geo?lat=&lng=` [from docs/spec] [from source code] [verified live in part]

- Exists; required `lat`, `lng` (numbers), optional `include`; no `page`/`per_page`. Description: "Get list of people currently representing a given location. Note: Currently limited to state legislators and US Congress. Governors & mayors are not included."
- Implementation: server calls `https://v3.openstates.org/divisions.geo?lat={lat}&lng={lng}`, collects division ids plus the state division, and returns people whose `current_role.division_id` is in that set; `pagination.per_page` is fixed at 100 and `total_items` equals the result count. Upstream failure → `HTTP 500 "Failed to retrieve data from Geo endpoint"`.
- `divisions.geo` is reachable **without a key** [verified live]: `https://v3.openstates.org/divisions.geo?lat=39.7684&lng=-86.1581` → `{"divisions":[{"id":"ocd-division/country:us/state:in/cd:7","state":"IN","name":"IN-07","division_set":"cd"},{"id":"ocd-division/country:us/state:in/sldl:97",...},{"id":"ocd-division/country:us/state:in/sldu:46",...}]}`. This is a viable address→district cross-check once you have coordinates (you still need a geocoder); it is undocumented and unsupported, so treat it as best-effort.
- Boundary GeoJSON [verified live]: `https://data.openstates.org/boundaries/2018/ocd-division/country:us/state:in/sldl:7.json` (200), `.../2024/...` and `.../2025/...` (200, ~46 KB), `2020`/`2022`/`2026` (403). The `/data/geo/` page still says 2018 only; the 2024/2025 objects exist but are undocumented. Files contain `division_id, year, centroid, extent, shape (simplified MultiPolygon), metadata`; the docs warn the shapes are for display, not point-in-polygon.

---

## 5. Indiana vote coverage (critical)

Source: `openstates-scrapers/scrapers/in/bills.py` (last commits: 2025-04-26 "fix vote processing bug on 'rejected' status", 2025-02-13 "do not fail entire scrape when one vote doc is not parsed"), `apiclient.py`, `actions.py`, `utils.py`, `__init__.py` [from source code].

### (a) IGA API usage and auth

- `ApiClient.root = "https://api.iga.in.gov"`; key from env `INDIANA_API_KEY`, sent as header `x-api-key` with `Accept: application/json` and a `User-Agent` from env `USER_AGENT` (default `openstates`). Resources used: `/{session}/bills`, bill detail (`link`), `bill actions`, `/{session}/rollcalls/{id}`, documents via `?format=pdf`.
- TLS verification is **disabled** (`verify=False`) since 2025-06-12 because IGA's certificate expired; still in place.
- `get_session_list()` reads `GET https://api.iga.in.gov/` → `sessions[].name` (the `_scraped_name` values).
- 429 handling: sleep for `Retry-After` and retry once. Pagination via `nextLink`.

### (b) How roll-call votes are obtained

For each bill, `bill_json["all_rollcalls"]` (IGA metadata) is iterated. Per the scraper's own comment the metadata looks like:

```json
{"target": "HB1001.03.COMH", "chamber": {"link": "/2024/chambers/house", "name": "House"},
 "rollcall_number": "26", "results": {"yea": 80, "nay": 17},
 "link": "/2024/rollcalls/{ID}", "type": "BILL"}
```

The scraper requests `{link}?format=pdf` with the API key, follows the 302 to the real PDF URL (sensitive to `User-Agent`; a Firefox UA is used), downloads it, runs `convert_pdf(path, "text")` (pdftotext) and parses lines:

- line 0 → chamber (`"house of representatives"` → `lower`, else `upper`); line 1 → last 3 tokens are the date; line 2 → time; lines 3–4 → result keyword; lines 4–7 → motion line (`"... Yea N"`, motion = everything but the last two tokens); lines 4–9 → `Yea`, `Nay`, `Excused`, `Not Voting` counts; lines 8+ → names, switching bucket on `YEA -`, `NAY -`, `EXCUSED -`, `NOT VOTING -` headers, names split on double spaces.

Actual PDF text [verified live, `HB1065.231_S.pdf`, pypdf extraction]:

```
Senate
SECOND REGULAR SESSION 124TH GENERAL ASSEMBLY FEB 24, 2026
11:35:46 AM
Roll Call 231:  Bill Passed
HB 1065 - Niemeyer - 3rd Reading Yea 47
Nay 1
Excused 2
 Not Voting 0
Presiding: President
YEA - 47
Alexander Carrasco Glick Qaddoura
...
Buchanan Ford J.D. McKinley Walker G
Buck Freeman Mishler Walker K
...
NAY - 1
Leising
EXCUSED - 2
Pol Young
NOT VOTING - 0
```

House PDFs (`SB0164.344_H.pdf`) additionally contain forms like `Jackson, C`, `Pierce, K`, `Pierce, M`, `Smith, H`, `Smith, V`, `Miller, D`, `Miller, K`, `Johnson, B`, two-word surnames (`Garcia Wilburn`, `Dant Chesser`), and `Mr. Speaker` in the Not Voting list, plus a trailing `v. 1.1` version line that the scraper strips.

Yes: **individual positions come only from PDFs.** The IGA JSON gives aggregate `yea`/`nay` counts and the PDF link; there is no JSON list of how each legislator voted (the IGA spec's `/{year}/rollcalls/{rollcall}` is metadata plus `?format=pdf`).

### (c) Per-legislator positions and name matching

- Options recorded: `yes`, `no`, `excused`, `not voting` (`absent`/`abstain`/`other` are never produced). Counts: `yes`/`no` from the API, `excused`/`not voting` from the PDF.
- Name → person resolution happens at import [from source code: `openstates-core/importers/base.py::resolve_person`]: a name-only pseudo id matches `Person.name`, any `other_names.name`, or `family_name` (case-insensitive), restricted to people with a membership in an Indiana `upper`/`lower`/`legislature` organization whose membership dates do not exclude the session; if several match, it picks the one with a `current_role`; otherwise logs an error and leaves `voter` null (`voter_name` is kept).
- The people repo is curated to match the PDF spellings [verified live]: Greg Walker `other_names` include `Walker G`; Kyle Walker `Walker K`; La Keisha Jackson `Jackson, L.`; J.D. Ford `Ford J.D.`; Hunter Smith `Smith, H`; Vernon Smith `Smith, V`; Kyle/Doug Miller `Miller, K`/`Miller, D`; Kyle/Matt Pierce `Pierce, K`/`Pierce, M`; Carolyn Jackson `Jackson, C`; Blake Johnson `Johnson, B.`.
- Live check: the April 2025 Senate vote page above shows 50 of 50 voters linked to person records.
- Expected unresolved cases: `Mr. Speaker` (never a person name); a newly seated legislator until the people repo adds them; a new member sharing a surname with a sitting member until disambiguating `other_names` are curated (ambiguity resolves to `null` for the PDF form). `sponsorships[].person` uses the same resolver on `"First Last"` names.

### (d) Failure modes visible in code and issues

- IGA serves **HTTP 200 with an HTML page for missing PDFs** [verified live: `HB1032.99_H.pdf` → `200 text/html`]; the scraper checks `Content-Type != application/pdf` and skips the vote with a warning. Any redirect/HTTP error also skips the vote.
- Unparseable date line → skip (since 2025-02-13). "Vote format is weird" (missing counts) → skip.
- **Unknown result wording still raises** `AssertionError("Missing bill passage type")`, which aborts the whole Indiana bill scrape until patched (this is what the 2025-04-26 "rejected" fix addressed). A new heading phrase from IGA is a stale-data risk for the whole state, not just one vote.
- `motion_classification` is always `["passage"]` (openstates/issues #19, open since 2020); amendment votes, "Ruling of the Chair is Sustained", "Postpone Indefinitely", and committee-report adoptions all look like passage votes. Distinguish them by `motion_text` (`3rd Reading` = final passage; `2nd Reading` = amendment stage) and by the linked action.
- Count mismatches between API and PDF are logged, API wins.
- Related history: openstates/issues #1270 (IGA moved its API 2024-12-16), #1207 (2025 scraper rewrite), #291/#266 (document access/proxy), many "IN-scrape failing since ..." issues 2018–2022; #1292 (open) "IN: state committees out of date". No open issue specifically about Indiana vote parsing was found (searched "Indiana", "IN vote", "rollcall" in openstates/issues and openstates/openstates-scrapers).

### Committee votes

**Floor roll calls only.** The scraper processes `all_rollcalls`; IGA's committee vote sheets (`/{year}/votesheets`, added to the IGA API in v1.2.0 on 2025-12-19, PDF via `?format=pdf`) are not scraped. Committee outcomes appear only as actions (`committee-passage`/`committee-failure` classification from "Committee report ... pass/fail" text).

### Public PDF fallback [verified live]

The same roll-call PDFs are public without any key at
`https://iga.in.gov/pdf-documents/{generalAssembly}/{sessionYear}/{originChamber}/bills/{BILLNAME}/rollcalls/{BILLNAME}.{rollCallNumber}_{H|S}.pdf`
(e.g. `.../124/2026/house/bills/HB1032/rollcalls/HB1032.28_H.pdf`). Missing numbers return `200 text/html`, so check `Content-Type`. Roll-call numbers are per chamber per session and not contiguous per bill (HB 1032 House roll calls were 7, 8, 10–24, 27, 28; Senate 8).

---

## 6. Bulk data

Pages: `https://open.pluralpolicy.com/data/` (overview), `/data/session-csv/`, `/data/session-json/`, `/data/legislator-csv/`, `/data/geo/` [verified live]; `https://openstates.org/data/` redirects to open.pluralpolicy.com.

### Session CSV / JSON archives

- Listing pages show every session and an "(updated YYYY-MM-DD)" date but **hide the links behind login** ("Please log in to access download links") [verified live]. Indiana entries [verified live]:
  - CSV: 2017–2026 Regular plus 2018 and 2022 Special; "Indiana 2025 Regular Session (updated 2025-11-25)", "Indiana 2026 Regular Session (updated 2026-09-26)".
  - JSON: same sessions; "Indiana 2025 Regular Session (updated 2025-12-29)", "Indiana 2026 Regular Session (updated 2026-09-26)".
- The overview says CSV/JSON "will update monthly", but active sessions are clearly refreshed more often (Indiana/Alabama/Alaska 2026 all updated today). The exporter supports `--with-updates-days N` to re-export only sessions with recent bill updates [from source code: `openstates.org/bulk/management/commands/bulk_export.py`].
- URL pattern [from source code]: uploaded to S3 bucket `data.openstates.org` with `ACL: public-read` at `https://data.openstates.org/{csv|json}/latest/{state}_{session}_{csv|json}_{random}.zip` where `random` is a base62-encoded UUID — **not guessable**. The URL is stored in `DataExport` and exposed by the API as `legislative_sessions[].downloads[]{data_type, url, created_at, updated_at}` on `GET /jurisdictions/ocd-jurisdiction/country:us/state:in/government?include=legislative_sessions` (one authenticated request yields all Indiana bulk URLs). Public-read once known [unverified: no URL in hand to test].
- CSV zip contents (`README` with "CSV Format Version: 2.1", then `in/2026/in_2026_*.csv`): `bills` (id, identifier, title, classification, subject, session_identifier, jurisdiction, organization_classification), `bill_abstracts`, `bill_titles`, `bill_identifiers`, `bill_actions`, `bill_sources`, `bill_related_bills`, `bill_sponsorships`, `bill_documents`, `bill_versions`, `bill_document_links`, `bill_version_links`, `votes` (id, identifier, motion_text, motion_classification, start_date, result, organization_id, bill_id, bill_action_id, jurisdiction, session_identifier), `vote_people` (PersonVote rows incl. `voter_id`, `voter_name`, `option`), `vote_counts`, `vote_sources`, `organizations`. Action related entities are not exported (TODO in code).
- JSON zip: one `in_2026_bills.json` array; each bill has `abstracts, other_titles, actions, related_bills, sponsors{name,primary,classification}, documents/versions{note,date,links}, sources, votes{identifier,motion_text,motion_classification,start_date,result,organization__classification,counts,votes{option,voter_name}}` and, where text extraction exists, `raw_text` and `raw_text_url` (full bill text). JSON votes do **not** include resolved `voter_id`s; CSV `vote_people` does.

### Legislator CSV [verified live]

`https://data.openstates.org/people/current/in.csv` — public, "published nightly". Columns: `id,name,current_party,current_district,current_chamber,given_name,family_name,gender,email,biography,birth_date,death_date,image,links,sources,capitol_address,capitol_voice,capitol_fax,district_address,district_voice,district_fax,twitter,youtube,instagram,facebook,wikidata`. Example row: `ocd-person/b5e2b0b8-...,Aaron Freeman,Republican,32,upper,...,s32@iga.in.gov,...`. YAML source: `https://github.com/openstates/people/tree/main/data/in/legislature`.

### PostgreSQL dump [verified live]

`https://data.openstates.org/postgres/monthly/2026-09-public.pgdump` (10.73 GB, last-modified 2026-09-01) and `https://data.openstates.org/postgres/schema/2026-09-schema.pgdump` (714 KB, last-modified 2026-09-26); pattern `.../monthly/YYYY-MM-public.pgdump`; "updates regularly throughout the month, typically no more than a day or two behind"; "Currently only supported in the context of restoring a database for development. No guarantees are made about internal schema changes." No login.

### Geo [verified live]

`https://data.openstates.org/boundaries/{year}/{ocd-division-id}.json` (see §4). License statement on the bulk overview: "Unless otherwise noted data is provided under a public domain dedication but attribution is greatly appreciated."

---

## 7. Data freshness & terms

### Scrape cadence and status

- No published schedule for Indiana scrapes was found (docs repo, scrapers repo, `jurisdiction_configs.json` only lists people scrapers; production runs on Plural's AWS). The live vote page states: "Data on Open States is updated periodically throughout the day from the official website of the Indiana General Assembly." [verified live]
- Programmatic status (key required): `Jurisdiction.latest_bill_update`, `latest_people_update`, and `include=latest_runs` → `RunPlan{success, start_time, end_time}` (added 2021-04-19 as "experimental").
- Web status pages: `https://openstates.org/in/` → 301 → `https://pluralpolicy.com/app/jurisdictions/in` (JavaScript app; content not readable without a browser) [verified live]. The legacy public site is degrading: `https://open.pluralpolicy.com/in/` returned **HTTP 500** and `/in/bills/...` 404, while `/vote/{uuid}/` pages still render [verified live].
- Dependency risks for freshness: the Indiana scraper needs Plural's IGA API key, currently runs with TLS verification disabled, and has a history of multi-week outages (issues #2807, #2862, #2903, #725, #798). The IGA API itself changed hosts on 2024-12-16 (#1270) and versions frequently (IGA changelog v1.0.1 Jan 2025 → v1.2.4 Apr 2026).

### Terms of service and license [verified live, `https://open.pluralpolicy.com/tos/`, effective 2021-09-15; `https://openstates.org/tos/` redirects there]

- "We make no copyright claim over any of the data we collect & publish."
- "No attribution is required for using data obtained via Open States." Attribution is appreciated, but "no affiliation or endorsement may be implied on your derivative product."
- "Use of the Services may be subject to certain limitations on access"; Open States may "monitor usage of the service to improve the service or to ensure compliance."
- Commercial use is not restricted or addressed; there is no CC license named (public-domain dedication language on the bulk page). Whether Plural attaches commercial terms to bronze/silver/unlimited API tiers is **[unverified]** (sales conversation).

---

## 8. Indiana General Assembly API (alternative)

- Docs: `https://docs.api.iga.in.gov/` is a React/Swagger UI shell; the spec is `https://docs.api.iga.in.gov/Public-API.json` (OpenAPI 3.0.1, "IGA Public API Documentation", server `https://api.iga.in.gov`) [verified live]. Prose pages still served: `introduction.html`, `usage.html`, `terms_of_service.html`, `changelog.html` [verified live].
- Access: "To register for MyIGA Developer Program and receive your free API Token send an email to apitoken.request@iga.in.gov. Please include your fullname, company name (optional), address, phone number and email address." Open States' own notes add: state that you have read the terms.
- Auth: header `x-api-key: <token>`; usage.html also asks for `User-Agent: iga-api-client-<token>`; `Accept: application/json` (also `text/html`; `application/pdf` and `application/image` on some resources). Spec security scheme: `api_key` in header `x-api-key` (AWS API Gateway). Unauthenticated calls return `403 {"description":"Invalid API key",...,"help":"https://docs.api.iga.in.gov"}` [verified live].
- Rate limit: "we only allow a certain number of requests per minute" (number unpublished); `429` with a `Retry-After` header; spec shows `429` bodies "Quota exceeded" and "Throttled" (usage-plan quota plus throttling).
- Endpoints (per spec): `/{year}` (session), `/{year}/bills`, `/{year}/bills/{name}`, `/{year}/bills/{name}/actions`, `/{year}/bills/{name}/versions/{version}` (+ `/amendments`, `/drafts`), `/{year}/rollcalls`, `/{year}/rollcalls/{rollcall}`, `/{year}/votesheets`, `/{year}/votesheets/{document_name}` (committee vote sheets, since 2025-12-19), `/{year}/legislators`, `/{year}/legislators/{userid}` (district id added 2026-02-11), `/{year}/committees`, `/{year}/meetings`, `/{year}/fiscal-notes`, `/{year}/committee-reports`, `/{year}/journals`, `/{year}/calendars`, `/{year}/acts`, `/{year}/subjects`, plus Indiana Code/IAC/IAR.
- Formats: bill and roll-call **metadata are JSON**; the **documents themselves (bill versions, amendments, fiscal notes, committee reports, roll calls, vote sheets) are PDF** via `?format=pdf` (302 redirect to the file). Only IAC/IAR content gained XML (2025-12/2026-04); bill text has no JSON/XML/HTML body in the API. Identifiers `{type}{number}.{stage}.{print}` (e.g. `HB1032.02.COMH`, stages INTR/COMH/COMS/ENGH/ENGS/ENRH/ENRS) are documented as stable.
- Terms (`terms_of_service.html`): do not share the token; "Users of the API should cite the date that data were accessed or retrieved"; must state "INscribe and the Indiana General Assembly cannot vouch for the data or analyses derived from these data after the data have been retrieved from INscribe"; no state logos; do not circumvent call limits.
- Same PDFs are also public on `iga.in.gov/pdf-documents/...` without a token (§5), which is what Open States links to for versions and vote sources.

---

## Gaps and risks for backfill and incremental sync

### Volume vs. limits

- Indiana 2026 (short session): "more than 800 bills introduced" (Stateside Associates), so roughly 850–950 bills and resolutions [estimate]. 2025 (long session) and 2027 will be larger; budget ~1,300–1,500 [estimate, unverified].
- Full pull via list endpoint with all includes at `per_page=20`: ~45–50 requests for 2026, ~70–75 for a long session. At `default` (10/min, 250/day) that is ~5–8 minutes and well inside one UTC day. Per-bill detail calls instead (~900 requests) would take 4 UTC days at `default`, 1 day at `bronze`, ~12 minutes at `silver`.
- Response size is the real constraint: `include=votes` returns every `PersonVote` (House votes ≈100 rows each; a bill with 10 roll calls ≈1,000 rows), so a 20-bill page can run to a few MB. Consider two passes: `include=sponsorships,actions,versions,documents,abstracts,sources` for all bills, then `include=votes` only for bills whose actions changed.
- People: 150 legislators / 50 per page = 3 requests.
- Incremental during 2027: a daily `updated_since` poll touches tens to a few hundred bills on busy days (deadline weeks) → 5–25 requests/day, fine at `default`; hourly polling is still <250/day in most weeks but can exceed it in the final weeks, so plan for `bronze` or adaptive polling.

### Correctness risks

1. **Vote-only changes are invisible to `updated_since`.** Re-fetch `include=votes` for bills with `action_since=<today - 7d>` (or `latest_action_date` within a window) each run, and re-pull the whole active session weekly. Alternatively diff the session JSON bulk export.
2. **Sub-object ids are unstable.** `actions[].id`, `sponsorships[].id`, `versions[].id`, `documents[].id`, `votes[].votes[].id` are regenerated on change; `votes[].id` changes if `motion_text`/`start_date` change. Key on natural fields (bill id + action `order`/`date`/`description`; vote `start_date` + `motion_text` + `organization`; version `note` + link URL).
3. **Paging drift with `sort=updated_asc`.** Bills updated while you page shift positions; use an overlap (`updated_since = last_max_updated_at − 1h`), dedupe by `id`, and treat every page as upsert.
4. **Session identifiers.** Discover sessions from `/jurisdictions/...?include=legislative_sessions` at runtime; do not hard-code `2027`. Expect `2027` around November 2026, and a `2027ss1`-style id for any special session. Treat December 2025 activity as session `2026`.
5. **Votes are PDF-derived floor roll calls only.** No committee votes; `motion_classification` always `["passage"]`; `identifier` empty; `voter` can be `null` (`Mr. Speaker`, newly seated members, unresolved same-surname cases). Keep `voter_name` and resolve residuals yourself (e.g. map `Mr. Speaker` to the current Speaker; match surnames against `/people` `family_name` + `other_names`).
6. **Whole-scrape fragility.** A new roll-call heading phrase raises `AssertionError` and stalls all Indiana bill updates; IGA cert/API changes have caused multi-week gaps before. Monitor `latest_bill_update`/`latest_runs` and alert when stale for >2 days during session.
7. **Document links need an IGA key.** `documents[].links[].url` point at `api.iga.in.gov/...?format=pdf`; you cannot download amendments, fiscal notes, or committee reports through Open States URLs without your own IGA token. `versions[].links[].url` (bill text PDFs) and vote `sources[]` PDFs are public.
8. **`/people?jurisdiction=in` is current members only.** Backfilling 2025/2026 votes for legislators who have since left requires `/people?id=...` (ids come from `votes[].voter.id` and `sponsorships[].person.id`) or the bulk `vote_people` CSV.
9. **Undocumented dependencies.** `divisions.geo` is internal and unauthenticated today; the 2024/2025 boundary files exist but are undocumented; per-tier limits are only in source. Any of these can change without notice.
10. **Rate-limit accounting.** Daily buckets reset at 00:00 UTC (19:00/20:00 Indiana time); a 429 costs a request against the minute bucket but (since 2025-09-10) not the daily count. Implement `Retry-After`-less backoff on 429 (the API sends no `Retry-After` header).

### Could not verify (needs a key or a login)

- Live Indiana `legislative_sessions` payload and `downloads[]` URLs; `latest_runs` output; actual tier assigned to a new key and any paid pricing; exact `total_items` for Indiana 2026; response shapes beyond the OpenAPI schema (e.g. whether `current_role.district` is ever an integer); public-read status of a specific session zip.

---

## Sources

- OpenAPI: `https://v3.openstates.org/openapi.json` (title "Open States API v3", version 2021.11.12); interactive docs `https://v3.openstates.org/docs`.
- Docs: `https://docs.openstates.org/api-v3/`, `https://docs.openstates.org/api-v3/changelog/`, `https://docs.openstates.org/contributing/state-specific/` (Indiana section), `https://docs.openstates.org/data/`.
- API server source: `https://github.com/openstates/api-v3` — `api/auth.py`, `api/rate_limiter.py`, `api/pagination.py`, `api/bills.py`, `api/people.py`, `api/jurisdictions.py`, `api/utils.py`, `api/db/models/auth.py`.
- Importer source: `https://github.com/openstates/openstates-core` — `openstates/importers/base.py`, `bills.py`, `vote_events.py`, `computed_fields.py`, `openstates/data/models/base.py`, `vote.py`, `openstates/data/common.py`.
- Indiana scraper: `https://github.com/openstates/openstates-scrapers/tree/main/scrapers/in` (`__init__.py`, `bills.py`, `apiclient.py`, `actions.py`, `utils.py`), `scrapers_next/in/people.py`, `jurisdiction_configs.json`.
- People data: `https://github.com/openstates/people/tree/main/data/in/legislature`; CSV `https://data.openstates.org/people/current/in.csv`.
- Bulk: `https://open.pluralpolicy.com/data/` (+ `session-csv/`, `session-json/`, `legislator-csv/`, `geo/`); exporter `https://github.com/openstates/openstates.org/blob/main/bulk/management/commands/bulk_export.py`; dumps `https://data.openstates.org/postgres/monthly/2026-09-public.pgdump`, `https://data.openstates.org/postgres/schema/2026-09-schema.pgdump`.
- Terms: `https://open.pluralpolicy.com/tos/`; Plural: `https://help.pluralpolicy.com/how-to-access-the-open-states-api`, `https://pluralpolicy.com/pricing/`.
- Issues: `https://github.com/openstates/issues/issues/19`, `/171`, `/266`, `/1207`, `/1270`, `/1292`; discussion `/discussions/205` (stale tier numbers).
- Live vote page: `https://open.pluralpolicy.com/vote/97994311-0eae-4674-b95f-21f2287e7701/`.
- IGA: `https://docs.api.iga.in.gov/Public-API.json`, `https://docs.api.iga.in.gov/introduction.html`, `/usage.html`, `/terms_of_service.html`, `/changelog.html`; roll-call PDFs `https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1032/rollcalls/HB1032.28_H.pdf`, `.../HB1032.8_S.pdf`, `.../HB1065/rollcalls/HB1065.231_S.pdf`, `.../124/2026/senate/bills/SB0164/rollcalls/SB0164.344_H.pdf`.
- Session facts: Stateside Associates "2026 Indiana Legislative Session Wrap Up" (adjourned Feb 27, >800 bills); Indiana Citizen (Jan 9, 2026; Dec 5 and Dec 11, 2025 redistricting votes).
