# Congress.gov API research for the Indiana delegation ingestion pipeline

Researched 2026-09-26. Scope: tracking Indiana's 11-member federal delegation (9 House, 2 Senate) in the 119th Congress and later: sponsored/cosponsored bills, bill summaries, bill text versions, bill actions, and House roll-call votes with each member's position.

Labels used throughout:

- **verified live** – confirmed by an HTTP call made on 2026-09-26 (Congress.gov and GovInfo calls used `api_key=DEMO_KEY`; Clerk, congress.gov text, govinfo.gov content and docs pages were fetched without a key).
- **from docs** – taken from current documentation only (GitHub `Documentation/*.md`, `openapi.json`, `ChangeLog.md`, README, GovInfo README, api.data.gov developer manual).

Primary sources:

- API landing / Swagger UI: https://api.congress.gov/
- GitHub repo: https://github.com/LibraryOfCongress/api.congress.gov (`README.md`, `ChangeLog.md`, `Documentation/MemberEndpoint.md`, `Documentation/BillEndpoint.md`, `Documentation/HouseRollCallVoteEndpoint.md`, `Documentation/SummariesEndpoint.md`, `Documentation/openapi.json` / `openapi.yaml`)
- GovInfo API: https://github.com/usgpo/api (README) and https://api.govinfo.gov/docs
- api.data.gov developer manual: https://api.data.gov/docs/developer-manual/
- House Clerk: https://clerk.house.gov/evs/{year}/roll{NNN}.xml, https://clerk.house.gov/evs/vote.dtd, https://clerk.house.gov/xml/lists/MemberData.xml
- Congress.gov developer guidance (live page is HTTP 403 to non-browser clients; read via Wayback snapshot 2026-09-25): https://www.congress.gov/help/using-data-offsite
- Library of Congress legal notice: https://www.loc.gov/legal/

---

## 1. Summary of key facts

| Topic | Fact |
| --- | --- |
| Base URL / auth | `https://api.congress.gov/v3/...` with `api_key=<key>` query param (or `X-Api-Key` header, per api.data.gov). Keys are api.data.gov keys; sign up at https://api.congress.gov/sign-up/. |
| Response format | **Default is XML for every endpoint since April 2026** (ChangeLog). Always pass `format=json`. |
| Pagination | `limit` default 20, **max 250** (values above 250 are clamped); `offset` (0-based). Responses carry `pagination.count` and `pagination.next` / `pagination.prev` URLs. |
| Rate limit | **5,000 requests/hour per key** (README). `DEMO_KEY` on this API is **10/hour** (live header `x-ratelimit-limit: 10`; my 8th call returned `429 OVER_RATE_LIMIT`). Headers `x-ratelimit-limit` / `x-ratelimit-remaining` are returned on every response. |
| Caching | Responses are served through Cloudflare with `cache-control: public, max-age=1800` (30 min) and `cf-cache-status` / `x-cache` headers (verified live). |
| Members for a state | `GET /v3/member/congress/119/IN?currentMember=true` returned exactly the 11 Indiana members (verified live). This path is **not in the OpenAPI spec** (spec lists `/member/congress/{congress}`, `/member/{stateCode}`, `/member/{stateCode}/{district}`, `/member/congress/{congress}/{stateCode}/{district}`), but the markdown docs use it and it works. |
| Stable member key | `bioguideId` (e.g. `B001299`). No LIS, GovTrack, FEC, Thomas or other identifiers are exposed anywhere in the member endpoints. |
| Bill incremental sync | `GET /v3/bill/{congress}?fromDateTime=YYYY-MM-DDT00:00:00Z&toDateTime=...&sort=updateDate+desc&limit=250` filters on `updateDate` (verified live: a 3-day window in the 119th returned `pagination.count` 1064). |
| Per-member legislation | `/member/{bioguideId}/sponsored-legislation` and `/cosponsored-legislation`: `limit`/`offset` only; **no `fromDateTime`/`toDateTime`; items have no `updateDate`**. Sort by introduced/sponsored date was announced May 2026 but the syntax is not in the spec. |
| House votes | `/house-vote/{congress}/{session}`, `/house-vote/{congress}/{session}/{voteNumber}`, `/house-vote/{congress}/{session}/{voteNumber}/members`. Still labelled "currently in beta" in the OpenAPI spec and markdown, although the Dec 2025 ChangeLog said the label would be removed. Member vote records use **`bioguideID`** (capital D), `voteCast`, `voteParty`, `voteState`. No date filter/sort on the list endpoint. |
| Senate votes | **Not available** in this API (no path in spec; open GitHub issue #249 since 2024). Bill `/actions` items do carry `recordedVotes[].url` pointing at senate.gov LIS XML / clerk.house.gov XML. |
| House Clerk XML | `https://clerk.house.gov/evs/2026/roll001.xml` and `roll300.xml` fetched live (HTTP 200, `text/xml`). `<legislator name-id="...">` **is the Bioguide ID**. Per-year index is HTML only (`/evs/{year}/index.asp`, `ROLL_000.asp`, `ROLL_100.asp`, ...). |
| Bill text | congress.gov `.htm`/`.xml` text URLs returned by `/text` **are fetchable with plain curl** (HTTP 200, `<html><body><pre>` GPO text; verified live). A non-existent version returns **HTTP 404 with a 341 KB HTML shell**, so check status codes. GovInfo (`https://api.govinfo.gov/packages/BILLS-119hr5103ih/htm`) is a verified alternative with a 36,000/hour default limit. |
| Terms | U.S. government works; congress.gov pages declare `<meta name="dc.rights" content="Text is government work">`. Guidance page: API is the preferred access path; honour `robots.txt` or be blocked. Member portraits carry an `attribution` field and may be third-party rights-encumbered. |

---

## 2. Findings per question

### Q1. Members

**Endpoints (from docs + OpenAPI; list-by-state verified live)**

| Path | Notes |
| --- | --- |
| `/v3/member` | All members; supports `fromDateTime`/`toDateTime` (on `updateDate`), `currentMember`, `limit`, `offset` (spec). |
| `/v3/member/congress/{congress}` | Supports `currentMember=true|false`. Docs: for prior congresses use `currentMember=False` "to get the most complete data". |
| `/v3/member/congress/{congress}/{stateCode}` | **Verified live**: `/member/congress/119/IN?currentMember=true&limit=20` → `pagination.count: 11`. Not present in `openapi.json`; documented only by example in `MemberEndpoint.md`. |
| `/v3/member/congress/{congress}/{stateCode}/{district}` | In spec. Docs warn redistricted former members can appear; use `currentMember=true` for only the current member. |
| `/v3/member/{stateCode}` and `/v3/member/{stateCode}/{district}` | In spec (all congresses). |
| `/v3/member/{bioguideId}` | Detail. **Verified live** for `B001299` (Sen. Jim Banks). |

**List item shape (verified live)**

```json
{
  "bioguideId": "S001229",
  "depiction": {
    "attribution": "Image courtesy of the Member",
    "imageUrl": "https://www.congress.gov/img/member/67745f0e0b34857ecc90918b_200.jpg"
  },
  "district": 6,
  "name": "Shreve, Jefferson",
  "partyName": "Republican",
  "state": "Indiana",
  "terms": { "item": [ { "chamber": "House of Representatives", "startYear": 2025 } ] },
  "updateDate": "2026-09-26T07:40:29Z",
  "url": "https://api.congress.gov/v3/member/S001229?format=json"
}
```

Senators have no `district` key. Note the list wraps terms as `terms.item[]` while the detail uses a flat `terms[]` array.

The 11 current Indiana members returned (verified live 2026-09-26): `M001214` Mrvan (D, IN-1), `Y000067` Yakym (R, IN-2), `S001188` Stutzman (R, IN-3), `B001307` Baird (R, IN-4), `S000929` Spartz (R, IN-5), `S001229` Shreve (R, IN-6), `C001072` Carson (D, IN-7), `M001233` Messmer (R, IN-8), `H001093` Houchin (R, IN-9), `Y000064` Young (R, Senate), `B001299` Banks (R, Senate). These match the House Clerk's `MemberData.xml` `bioguideID` values for `IN01`–`IN09` (verified live).

**Detail shape (verified live, trimmed)** – top-level keys: `addressInformation, bioguideId, birthYear, cosponsoredLegislation, currentMember, depiction, directOrderName, firstName, honorificName, invertedOrderName, lastName, officialWebsiteUrl, partyHistory, previousNames, sponsoredLegislation, state, terms, updateDate`.

```json
{
  "member": {
    "bioguideId": "B001299",
    "currentMember": true,
    "birthYear": "1979",
    "directOrderName": "Jim Banks",
    "invertedOrderName": "Banks, Jim",
    "honorificName": "Mr.",
    "firstName": "Jim",
    "lastName": "Banks",
    "state": "Indiana",
    "officialWebsiteUrl": "https://www.banks.senate.gov/",
    "depiction": { "attribution": "Official U.S. Senate Photo", "imageUrl": "https://www.congress.gov/img/member/677d83cbfdb6cf36bbb64998_200.jpg" },
    "partyHistory": [ { "partyAbbreviation": "R", "partyName": "Republican", "startYear": 2017 } ],
    "terms": [
      { "chamber": "House of Representatives", "congress": 115, "district": 3, "endYear": 2019, "memberType": "Representative", "startYear": 2017, "stateCode": "IN", "stateName": "Indiana" },
      { "chamber": "Senate", "congress": 119, "memberType": "Senator", "startYear": 2025, "stateCode": "IN", "stateName": "Indiana" }
    ],
    "addressInformation": { "city": "Washington", "district": "DC", "officeAddress": "303 Hart Senate Office Building  Washington, DC 20510", "phoneNumber": "(202) 224-4814", "zipCode": 20515 },
    "sponsoredLegislation": { "count": 271, "url": "https://api.congress.gov/v3/member/B001299/sponsored-legislation" },
    "cosponsoredLegislation": { "count": 1399, "url": "https://api.congress.gov/v3/member/B001299/cosponsored-legislation" },
    "previousNames": [ { "directOrderName": "Jim Banks", "startDate": "2017-01-03T05:00:00Z", "endDate": "2023-06-01T03:59:59Z", "...": "..." } ],
    "updateDate": "2026-03-08T10:30:27Z"
  }
}
```

Observations:

- Terms: `chamber` ("House of Representatives" | "Senate"), `congress`, `district` (House terms only; `0` for at-large), `startYear`, `endYear` (absent on the current term), `memberType` ("Representative" | "Resident Commissioner" | "Delegate" | "Senator"), `stateCode`, `stateName`. Only years, not dates.
- `partyHistory[]` exists live and in the OpenAPI `Member` schema but is **not described in `MemberEndpoint.md`** (which instead documents a `party` string and says it "does not currently reflect party changes").
- `officialWebsiteUrl` is the live field name; `MemberEndpoint.md` calls it `officialUrl` (stale). `depiction.imageUrl` is a 200 px portrait with an `attribution` string.
- `leadership[]` (`type`, `congress`, `current`) is documented and in the schema; it was absent for Banks (omitted when empty).
- `previousNames[]` was added July 2025 (ChangeLog).
- No LIS ID, GovTrack ID, FEC ID, Thomas ID, or any identifier other than `bioguideId`. **`bioguideId` is the stable key** and is also what bill `sponsors[]`, `cosponsors[]`, house-vote `results[]` (as `bioguideID`) and the Clerk XML (`name-id`) use.
- Data quality note: Banks' `zipCode` is `20515` (House zip) for a Hart Senate office address; do not rely on address fields.

### Q2. Per-member legislation

Endpoints: `/v3/member/{bioguideId}/sponsored-legislation`, `/v3/member/{bioguideId}/cosponsored-legislation`.

**Parameters (OpenAPI spec):** `format`, `offset`, `limit` only. **No `fromDateTime`/`toDateTime`** and no `sort` declared. ChangeLog May 2026: "An optional sort by introduced date or sponsored date ascending and descending has been enabled in these endpoints" – the parameter syntax is not documented in the spec or markdown, and I could not test it (DEMO_KEY budget exhausted). Treat as unverified; test with a real key (likely `sort=introducedDate+desc` by analogy with the bill list, which accepts `introducedDate asc|desc` since Aug 2026).

**Item shape (verified live, `/member/B001299/sponsored-legislation?limit=2`)** – keys: `congress, introducedDate, latestAction, number, policyArea, title, type, url`.

```json
{
  "pagination": { "count": 271, "next": "https://api.congress.gov/v3/member/B001299/sponsored-legislation?offset=2&limit=2&format=json" },
  "request": { "bioguideId": "b001299", "contentType": "application/json", "format": "json" },
  "sponsoredLegislation": [
    {
      "congress": 119,
      "introducedDate": "2026-09-22",
      "latestAction": { "actionDate": "2026-09-22", "text": "Read twice and referred to the Committee on Health, Education, Labor, and Pensions." },
      "number": "5451",
      "policyArea": { "name": null },
      "title": "A bill to amend the Higher Education Act of 1965 to require that recipients of Pell Grants be citizens or nationals of the United States.",
      "type": "S",
      "url": "https://api.congress.gov/v3/bill/119/s/5451?format=json"
    }
  ]
}
```

- Live field is `title`; `MemberEndpoint.md` documents `latestTitle` (stale docs).
- `policyArea.name` can be `null` for freshly introduced bills.
- **Items do not include `updateDate`** (neither live nor in docs). Default order appeared to be newest-introduced first, but ordering is not documented.
- Cosponsored items have the same shape (from docs). Since April 2026 the cosponsored **count excludes withdrawn cosponsorships** (ChangeLog). Amendments sponsored by a member also appear in these lists (type values include amendment types in practice; docs list only the eight bill types).
- Pagination: `limit` max 250; `pagination.count` gives the total (271 sponsored, 1,399 cosponsored for Banks), so the whole list is 2 and 6 pages respectively.

Implication: these endpoints cannot be queried "since date X". Incremental options are (a) re-page the lists periodically and diff against stored keys (cheap: ~1 to 6 requests per member), or (b) drive from `/bill/{congress}?fromDateTime=...` and filter to bills whose `sponsors[].bioguideId` or `/cosponsors` include a tracked member (see Q3).

### Q3. Bills

**List endpoints** `/v3/bill`, `/v3/bill/{congress}`, `/v3/bill/{congress}/{billType}`

- Params (spec): `format`, `offset`, `limit` (max 250), `fromDateTime`, `toDateTime`. Spec text: "The starting timestamp to filter by update date. Use format: YYYY-MM-DDT00:00:00Z." `sort` is not declared on these paths in the spec but is documented in `BillEndpoint.md`/ChangeLog and **works live**: `sort=updateDate+asc|desc`, and since Aug 2026 `introducedDate asc|desc`. Default sort is by latest action date (fixed April 2026).
- **Verified live:** `GET /v3/bill/119?fromDateTime=2026-09-24T00:00:00Z&toDateTime=2026-09-26T23:59:59Z&sort=updateDate+desc&limit=3` → HTTP 200, `pagination.count: 1064`, `pagination.next` = `.../bill/119?fromDateTime=2026-09-24T00:00:00Z&sort=updateDate desc&toDateTime=2026-09-26T23:59:59Z&offset=3&limit=3&format=json` (note the **unencoded space** in `sort=updateDate desc` – re-encode or build your own URLs).
- List item (verified live):

```json
{
  "congress": 119,
  "introducedDate": "2026-02-09",
  "latestAction": { "actionDate": "2026-09-16", "text": "Received in the Senate and Read twice and referred to the Committee on Homeland Security and Governmental Affairs." },
  "number": "7436",
  "originChamber": "House",
  "originChamberCode": "H",
  "title": "Department of Homeland Security Intelligence and Analysis Training Act",
  "type": "HR",
  "updateDate": "2026-09-26",
  "updateDateIncludingText": "2026-09-26",
  "url": "https://api.congress.gov/v3/bill/119/hr/7436?format=json"
}
```

  `introducedDate` on list items was added Aug 2026. At list level `updateDate`/`updateDateIncludingText` are **date-only strings**; at item level they are full timestamps (`2026-09-19T23:26:15Z`). `latestAction` may also include `actionTime` for some House actions.

**`updateDate` vs `updateDateIncludingText` (from docs):** `updateDate` is "the date of update on Congress.gov. This update date does not include updates to bill text"; `updateDateIncludingText` is "the date of update on Congress.gov, including if the update was to bill text". Both are ingestion timestamps, "not a date corresponding to the legislative date or legislative action date". The `fromDateTime`/`toDateTime` filter is on the update date.

**Detail** `/v3/bill/{congress}/{billType}/{billNumber}` – **verified live** for `/bill/119/hr/1`. Keys present: `actions, amendments, cboCostEstimates, committeeReports, committees, congress, introducedDate, latestAction, laws, legislationUrl, number, originChamber, originChamberCode, policyArea, relatedBills, sponsors, subjects, summaries, textVersions, title, titles, type, updateDate, updateDateIncludingText`.

```json
{
  "bill": {
    "congress": 119, "type": "HR", "number": "1",
    "title": "One Big Beautiful Bill Act",
    "introducedDate": "2025-05-20",
    "originChamber": "House", "originChamberCode": "H",
    "policyArea": { "name": "Economics and Public Finance" },
    "latestAction": { "actionDate": "2025-07-04", "text": "Became Public Law No: 119-21." },
    "laws": [ { "number": "119-21", "type": "Public Law" } ],
    "legislationUrl": "https://www.congress.gov/bill/119th-congress/house-bill/1",
    "sponsors": [ { "bioguideId": "A000375", "district": 19, "firstName": "Jodey", "fullName": "Rep. Arrington, Jodey C. [R-TX-19]", "isByRequest": "N", "lastName": "Arrington", "middleName": "C.", "party": "R", "state": "TX", "url": "https://api.congress.gov/v3/member/A000375?format=json" } ],
    "actions":      { "count": 59,  "url": "https://api.congress.gov/v3/bill/119/hr/1/actions?format=json" },
    "amendments":   { "count": 493, "url": "https://api.congress.gov/v3/bill/119/hr/1/amendments?format=json" },
    "committees":   { "count": 1,   "url": "..." },
    "relatedBills": { "count": 39,  "url": "..." },
    "subjects":     { "count": 240, "url": "..." },
    "summaries":    { "count": 5,   "url": "..." },
    "textVersions": { "count": 6,   "url": "..." },
    "titles":       { "count": 12,  "url": "..." },
    "cboCostEstimates": [ { "description": "...", "pubDate": "2025-06-04T14:00:00Z", "title": "...", "url": "https://www.cbo.gov/publication/61461" } ],
    "committeeReports": [ { "citation": "H. Rept. 119-106,Book 1", "url": "https://api.congress.gov/v3/committee-report/119/HRPT/106?format=json" } ],
    "updateDate": "2026-09-19T23:26:15Z",
    "updateDateIncludingText": "2026-09-19T23:26:15Z"
  }
}
```

- The `cosponsors` container (`count`, `countIncludingWithdrawnCosponsors`, `url`) is **omitted entirely when a bill has no cosponsors** (H.R. 1 had none) – treat as optional.
- Also documented: `constitutionalAuthorityStatementText` (CDATA/HTML, House bills), `onBehalfOfSponsor[]` (Senate), `notes[]`, `laws[]` (`type` "Public Law" | "Private Law", `number` e.g. `117-108`). `legislationUrl` was added Aug 2025.

**Sub-endpoints (from `BillEndpoint.md` + spec; all support `limit`/`offset`):**

| Path | Fields per item | Extra params |
| --- | --- | --- |
| `/cosponsors` | `bioguideId, fullName, firstName, middleName, lastName, party ("D","R","I","ID","L"), state, district, url, sponsorshipDate (YYYY-MM-DD), isOriginalCosponsor ("True"/"False" – boolean in JSON), sponsorshipWithdrawnDate`. `pagination.count` excludes withdrawn; `pagination.countIncludingWithdrawnCosponsors` includes them. | `fromDateTime`, `toDateTime` (filter on `sponsorshipDate`, added June 2025), `sort` |
| `/summaries` | `versionCode` (e.g. `00`), `actionDate`, `actionDesc` (e.g. "Introduced in House"), `updateDate`, `text` (CDATA containing HTML `<p>`, `<strong>`, `<ul>`; docs warn HTML "may not be valid"). Version-code table (00 Introduced, 07 Reported to House, 17 Reported to House with amendment(s), 36 Passed House amended, 53 Passed House, 49 Public Law, ...) is in `BillEndpoint.md`. | none besides paging |
| `/text` | `textVersions[]` of `type` (e.g. "Introduced in House", "Reported in House", "Engrossed in House", "Placed on Calendar Senate", "Engrossed Amendment Senate", "Enrolled Bill", "Public Law"), `date` (may be `null`), `formats[]` of `{type, url}` with `type` in "Formatted Text" (`.htm`), "PDF", "Formatted XML" (`.xml`), and – **undocumented but live** – "United States Legislative Markup" (`_uslm.xml`). Verified live for H.R. 1 (6 versions). | none besides paging |
| `/actions` | `actionDate`, `actionTime` (some House actions), `text`, `type` ("Committee", "Calendars", "Floor", "BecameLaw", "IntroReferral", "President", "ResolvingDifferences", "Discharge", "NotUsed", "Veto"), `actionCode` (present only when `sourceSystem.code` is 2 House or 9 Library of Congress; authoritative list only for code 9 at https://www.congress.gov/help/field-values/action-codes), `sourceSystem {code ("0" Senate, "1"/"2" House, "9" LoC), name ("Senate", "House committee actions", "House floor actions", "Library of Congress")}`, `committees[] {url, systemCode, name}`, `recordedVotes[] {rollNumber, url (senate.gov LIS XML or clerk.house.gov XML), chamber ("House"/"Senate"), congress, date, sessionNumber}`, `calendarNumber {calendar, number}`. | `fromDateTime`, `toDateTime` |
| `/titles` | `titleType`, `title`, `chamberCode`, `chamberName`, `billTextVersionName`, `billTextVersionCode` (e.g. `EH`), `titleTypeCode`, `updateDate`. | `fromDateTime`, `toDateTime` |
| `/subjects` | `legislativeSubjects[] {name}`, `policyArea {name, updateDate}`. | `fromDateTime`, `toDateTime` |
| `/relatedbills` | `url, title, congress, number, type, latestAction{actionDate,text,actionTime}, relationshipDetails[] {type, identifiedBy ("House","Senate","CRS")}`. | none besides paging |
| `/committees`, `/amendments` | documented; not needed here. | |

Sample text version (verified live):

```json
{
  "type": "Enrolled Bill",
  "date": null,
  "formats": [
    { "type": "Formatted Text", "url": "https://www.congress.gov/119/bills/hr1/BILLS-119hr1enr.htm" },
    { "type": "PDF", "url": "https://www.congress.gov/119/bills/hr1/BILLS-119hr1enr.pdf" },
    { "type": "United States Legislative Markup", "url": "https://www.congress.gov/119/bills/hr1/BILLS-119hr1enr_uslm.xml" },
    { "type": "Formatted XML", "url": "https://www.congress.gov/119/bills/hr1/BILLS-119hr1enr.xml" }
  ]
}
```

**Summaries list endpoint** (`SummariesEndpoint.md`, spec): `/v3/summaries`, `/v3/summaries/{congress}`, `/v3/summaries/{congress}/{billType}` support `fromDateTime`, `toDateTime`, `sort=updateDate+asc|desc`, `limit`, `offset`. "By default, only bill summaries published in the last day are available from this endpoint unless `fromDateTime` and/or `toDateTime` parameters are added." Items: `bill {congress, type, originChamber, originChamberCode, number, url, title, updateDateIncludingText}`, `text`, `actionDate`, `updateDate`, `currentChamber`, `currentChamberCode`, `actionDesc`, `versionCode`, `lastSummaryUpdateDate`. Useful as a cheap incremental feed for new/republished summaries across all bills.

### Q4. House roll-call votes

Endpoints (spec + docs): `/v3/house-vote`, `/v3/house-vote/{congress}`, `/v3/house-vote/{congress}/{session}`, `/v3/house-vote/{congress}/{session}/{voteNumber}`, `/v3/house-vote/{congress}/{session}/{voteNumber}/members`.

**Beta status.** The OpenAPI spec (current as of Aug 2026) still says for every house-vote path "This endpoint is currently in beta." and `HouseRollCallVoteEndpoint.md` still opens with "Beta House Roll Call Vote data...". The ChangeLog (December 2025, Part 2, Change #4) states "The 'beta' label will be removed from the House roll call vote endpoints", and the spec tag is now plain `house-vote` (the markdown still links to `#/[BETA]_house-vote`). Net: treat it as **production-supported but still described as beta**; expect field/shape drift.

**Coverage.** `HouseRollCallVoteEndpoint.md`: "all House roll call votes in the 118th and 119th Congresses associated with a piece of legislation. Non-legislation related votes (e.g., 'Election of the Speaker') will be added at a later date." The ChangeLog supersedes this: non-legislation votes for 2023–present were added June 2025, and "117th Congress House roll call votes will be added" in April 2026 (Change #5). So earliest coverage is the **117th Congress (2021)** per ChangeLog (118th per the stale markdown). Not verified live.

**List parameters (spec):** `congress`, `session` (path), `format`, `offset`, `limit`. **No `fromDateTime`, `toDateTime`, or `sort`.** (My live probe with `fromDateTime` was rejected with 429 because the DEMO_KEY budget was exhausted, so silent-ignore behaviour is unverified.) Default ordering is not documented.

**List item fields (from docs; spec schema `HouseVote`):** `congress, identifier, legislationNumber, legislationType, legislationUrl, result, rollCallNumber, sessionNumber, sourceDataURL, startDate, updateDate, url, voteType`; docs add `amendmentType` ("HAMDT"), `amendmentNumber`, `amendmentAuthor` for amendment votes. `identifier` is "the three digit Congress number, the session number, the year of the vote, and the vote number" (e.g. `11922026100` = 119 / 2 / 2026 / 100). `result` values documented: "Passed", "Failed", "Agreed to". `voteType` documented values: "2/3 Recorded Vote", "2/3 Yea-And-Nay", "3/5 Recorded Vote", "3/5 Yea-And-Nay", "Quorum", "Recorded Vote", "Yea and Nay" (live value seen: `"Yea-and-Nay"`).

**Item level** adds `voteQuestion` and `votePartyTotal[] { party {type ("R","D","I"), name}, yeaTotal, nayTotal, presentTotal, notVotingTotal }`, plus a `notes` container (added March 2026).

**Members level – verified live** `GET /v3/house-vote/119/2/100/members`:

```json
{
  "houseRollCallVoteMemberVotes": {
    "congress": 119,
    "identifier": 11922026100,
    "legislationNumber": "5103",
    "legislationType": "HR",
    "legislationUrl": "https://www.congress.gov/bill/119/house-bill/5103",
    "result": "Failed",
    "rollCallNumber": 100,
    "sessionNumber": 2,
    "sourceDataURL": "https://clerk.house.gov/evs/2026/roll100.xml",
    "startDate": "2026-03-25T15:22:00-04:00",
    "updateDate": "2026-03-26T15:08:21-04:00",
    "voteQuestion": "On Motion to Recommit",
    "voteType": "Yea-and-Nay",
    "results": [
      { "bioguideID": "A000055", "firstName": "Robert", "lastName": "Aderholt", "voteCast": "Nay", "voteParty": "R", "voteState": "AL" },
      { "bioguideID": "B001307", "firstName": "James", "lastName": "Baird", "voteCast": "Nay", "voteParty": "R", "voteState": "IN" }
    ]
  },
  "request": { "...": "..." }
}
```

- 432 `results` came back in one response with **no `pagination` object** (all members, not paged).
- Field is **`bioguideID`** (capital I-D) live and in the spec schema `houseVoteResults`; the markdown says `bioguideId`. Code should accept both.
- `voteCast` live values on this vote: `"Yea"`, `"Nay"`, `"Not Voting"`. The markdown lists "Aye", "Nay", "Present", "Not Voting". The Clerk XML uses `Yea`/`Nay` on yea-and-nay votes and `Aye`/`No` on recorded votes (verified live on roll 300 of 2026), and its DTD says the value may also be "the name of a candidate" (Speaker elections). **Model the enum as {Yea, Aye, Nay, No, Present, Not Voting, other(string)}.**
- `startDate` carries a `-04:00`/`-05:00` offset (Eastern), unlike the `Z` timestamps elsewhere.
- Ingestion lag observed: `startDate` 2026-03-25 15:22 ET vs `updateDate` 2026-03-26 15:08 ET (about one day).
- `legislationUrl` is the congress.gov web URL, not an API URL; `legislationNumber` is a string.

**Senate votes:** not available. The spec has no `senate-vote` path (only `senate-communication`), and GitHub issue #249 "Endpoint to Retrieve Senate Votes?" (2024) remains open. Bill `/actions` `recordedVotes[].url` links to `https://www.senate.gov/legislative/LIS/roll_call_votes/vote{congress}{session}/vote_{congress}_{session}_{NNNNN}.xml`, which is the only path to per-senator positions.

### Q5. House Clerk fallback (verified live)

- `GET https://clerk.house.gov/evs/2026/roll001.xml` → HTTP 200, `text/xml`, 84 KB (a quorum call). `GET .../2026/roll300.xml` → 200 (H.Res. 1530, recorded vote). Roll numbers are zero-padded to three digits (`roll001.xml`). Highest existing 2026 file at research time: `roll314.xml` (16-Sep-2026); `roll400.xml` → 404.
- Document structure (`https://clerk.house.gov/evs/vote.dtd`, DTD "-//US Congress//DTDs/vote v1.0 20031119 //EN"):

```xml
<rollcall-vote>
  <vote-metadata>
    <majority>R</majority>
    <congress>119</congress>
    <session>2nd</session>
    <chamber>U.S. House of Representatives</chamber>
    <rollcall-num>300</rollcall-num>
    <legis-num>H RES 1530</legis-num>            <!-- "QUORUM" on quorum calls; DTD allows vote-issue instead -->
    <vote-question>On Agreeing to the Resolution</vote-question>
    <vote-type>RECORDED VOTE</vote-type>          <!-- also "YEA-AND-NAY", "QUORUM", ... -->
    <vote-result>Passed</vote-result>
    <action-date>15-Sep-2026</action-date>        <!-- d-Mon-YYYY -->
    <action-time time-etz="17:27">5:27 PM</action-time>
    <vote-desc>Providing for consideration of ...</vote-desc>
    <vote-totals>
      <totals-by-party><party>Republican</party><yea-total>..</yea-total><nay-total>..</nay-total><present-total>..</present-total><not-voting-total>..</not-voting-total></totals-by-party>
      <totals-by-vote><total-stub>Totals</total-stub><yea-total>..</yea-total>...</totals-by-vote>
    </vote-totals>
  </vote-metadata>
  <vote-data>
    <recorded-vote>
      <legislator name-id="B001307" sort-field="Baird" unaccented-name="Baird" party="R" state="IN" role="legislator">Baird</legislator>
      <vote>Aye</vote>
    </recorded-vote>
  </vote-data>
</rollcall-vote>
```

- **`legislator/@name-id` is the Bioguide ID** – all nine Indiana `name-id` values (`B001307`, `C001072`, `H001093`, `M001233`, `M001214`, `S001229`, `S000929`, `S001188`, `Y000067`) match the API's `bioguideId`s. DTD attributes: `name-id`, `sort-field`, `state`, `district`, `party`, `role` (legislator | chairman | speaker | vice-chairman | ranking), `unaccented-name`. The DTD also allows optional `amendment-num`, `amendment-author`, `vote-correction`, `committee-name`.
- Vote values seen live: `Present`/`Not Voting` (roll 1), `Aye`/`No`/`Not Voting` (roll 300); the DTD comment: "Yea, Aye, Nay, No, Present, Not Voting, or the name of a candidate".
- **Index of votes per year:** HTML only. `https://clerk.house.gov/evs/2026/index.asp` (200, ~11 KB) is a table of every vote in the year (columns Roll, Date, Issue, Question, Result, Title/Description), and `ROLL_000.asp`, `ROLL_100.asp`, `ROLL_200.asp`, `ROLL_300.asp` are 100-vote pages (`ROLL_400.asp` → 404 until vote 400 exists). No JSON/XML index exists (`index.xml`, `ROLL_000.xml`, `/Votes/2026?format=xml`, `/api/votes/2026` all 404). Practical approach: probe `roll{N+1}.xml` sequentially from the last stored number (404 = not yet), or scrape `index.asp`.
- Bonus machine-readable file: `https://clerk.house.gov/xml/lists/MemberData.xml` (200, 557 KB, `publish-date="September 2, 2026"`) lists all 441 House seats with `statedistrict` (e.g. `IN06`), `member-info/bioguideID`, names, `party`, `caucus`, `state/@postal-code`, `district`, office and phone, `elected-date`, `sworn-date`, and `committee-assignments` – a good vacancy/district cross-check.

### Q6. Bill text access

**congress.gov text URLs are fetchable by a plain HTTP client (verified live).**

| URL | curl UA | Browser UA | Result |
| --- | --- | --- | --- |
| `https://www.congress.gov/119/bills/hr1/BILLS-119hr1rh.htm` | 200 | 200 | `text/html`, 1.51 MB, body is `<html><body><pre>[Congressional Bills 119th Congress]...` (GPO plain text in `<pre>`), `cf-cache-status: HIT`, `cache-control: public, max-age=1800` |
| `https://www.congress.gov/119/bills/hr1/BILLS-119hr1rh.xml` | 200 | 200 | `application/xml`, 2.13 MB, `<bill bill-stage="Reported-in-House" ...>` (GPO bill DTD) |
| `https://www.congress.gov/119/bills/hr5103/BILLS-119hr5103ih.htm` | 200 | 200 | 10,656 bytes, same `<pre>` format |
| `https://www.congress.gov/119/bills/hr1/BILLS-119hr1ih.htm` (version does not exist) | **404** | 404 | 341 KB congress.gov HTML shell (title "Congress.gov | Library of Congress", contains "enable JavaScript") – not a bot challenge, just the site's 404 page. **Check the status code; do not sniff the body.** |
| `https://www.congress.gov/help/using-data-offsite` (HTML help page) | 403 | 403 | Site HTML pages are blocked for non-browser clients; the static `/119/bills/...` files are not. |

No bot challenge was encountered on the text files. Constraints to respect: `https://www.congress.gov/robots.txt` sets `Crawl-delay: 2` for `User-agent: *`, disallows `/search`, `/quick-search`, `/advanced-search`, `/account`, `/lac` and `?q=`/`?r=`/`?s=` query URLs, and fully disallows (`Disallow: /`) a long list of named AI crawlers (anthropic-ai, ClaudeBot, GPTBot, CCBot, Bytespider, ...). The developer guidance page says disregarding robots.txt "will cause you to be blocked from using Congress.gov". LOC's legal page adds: "software programs submit a total of no more than 10 requests per minute to our applications". Use a descriptive, non-AI-crawler User-Agent and stay under ~10 requests/minute when pulling text from www.congress.gov.

**GovInfo API alternative (same api.data.gov key) – verified live with DEMO_KEY.**

- Package ID format: `BILLS-{congress}{billType}{number}{versionCode}` – e.g. `BILLS-119hr1ih`, `BILLS-119hr1rh`, `BILLS-119hr5103ih`. Version codes are GPO's (`ih` Introduced in House, `rh` Reported in House, `eh` Engrossed in House, `is`/`rs`/`es` Senate equivalents, `pcs` Placed on Calendar Senate, `eas` Engrossed Amendment Senate, `enr` Enrolled). These match the file names in the Congress.gov `/text` URLs (`BILLS-119hr1enr.htm`), so the package ID can be derived directly from `formats[].url`.
- `GET https://api.govinfo.gov/packages/BILLS-119hr5103ih/summary?api_key=DEMO_KEY` → 200. Trimmed:

```json
{
  "packageId": "BILLS-119hr5103ih",
  "collectionCode": "BILLS", "docClass": "hr", "billType": "hr", "billNumber": "5103", "billVersion": "ih",
  "congress": "119", "session": "1", "originChamber": "HOUSE", "currentChamber": "HOUSE",
  "dateIssued": "2025-09-03", "lastModified": "2026-07-11T02:27:43Z",
  "title": "To establish a program to Beautify the District of Columbia ...",
  "detailsLink": "https://www.govinfo.gov/app/details/BILLS-119hr5103ih",
  "download": {
    "txtLink":   "https://api.govinfo.gov/packages/BILLS-119hr5103ih/htm",
    "xmlLink":   "https://api.govinfo.gov/packages/BILLS-119hr5103ih/xml",
    "xhtmlLink": "https://api.govinfo.gov/packages/BILLS-119hr5103ih/xhtml",
    "pdfLink":   "https://api.govinfo.gov/packages/BILLS-119hr5103ih/pdf",
    "modsLink":  "https://api.govinfo.gov/packages/BILLS-119hr5103ih/mods",
    "premisLink":"https://api.govinfo.gov/packages/BILLS-119hr5103ih/premis",
    "zipLink":   "https://api.govinfo.gov/packages/BILLS-119hr5103ih/zip"
  },
  "related": { "billStatusLink": "https://api.govinfo.gov/packages/BILLSTATUS-119hr5103/xml" },
  "members": [ { "role": "SPONSOR", "chamber": "H", "congress": "119", "bioGuideId": "M001239", "memberName": "McGuire, John J.", "state": "VA", "party": "R" } ],
  "committees": [ { "authorityId": "hsgo00", "chamber": "H", "committeeName": "Committee on Oversight and Government Reform", "type": "S" } ]
}
```

- `GET https://api.govinfo.gov/packages/BILLS-119hr5103ih/htm?api_key=DEMO_KEY` → 200, `text/html`, 10,656 bytes – byte-for-byte the same size as the congress.gov copy, same `<html><body><pre>` GPO text.
- Unauthenticated static copies also work (verified 200): `https://www.govinfo.gov/content/pkg/BILLS-119hr5103ih/html/BILLS-119hr5103ih.htm` and `https://www.govinfo.gov/content/pkg/BILLS-119hr5103ih/xml/BILLS-119hr5103ih.xml`.
- Incremental discovery (from GovInfo README): `GET https://api.govinfo.gov/collections/BILLS/{lastModifiedStartDate}[/{lastModifiedEndDate}]?offsetMark=*&pageSize=1000&congress=119&docClass=hr&api_key=...` (`pageSize` max 1000; follow `nextPage`; `lastModified` is the GovInfo add/update time, not the issue date). `GET /published/{dateIssuedStartDate}/{dateIssuedEndDate}?collection=BILLS&congress=119&offsetMark=*&pageSize=100` lists by issue date. `GET /related/BILLS-119hr5103ih` lists related bill versions, BILLSTATUS, laws, reports.
- Also note `BILLSTATUS-{congress}{type}{number}` packages (`https://api.govinfo.gov/packages/BILLSTATUS-119hr5103/xml`) – GPO's bill-status XML with actions, cosponsors, summaries, titles, and House/Senate roll-call references, mirroring what the Congress.gov API exposes; it is the same data feed and a viable bulk fallback.
- GovInfo rate limits (README): defaults "36,000 requests per hour (Primary Rate limit), 1,200 requests per minute, 40 requests per second"; live DEMO_KEY header on GovInfo was `x-ratelimit-limit: 10`. `503` + `Retry-After: 30` is returned while ZIP/MODS files are generated on demand.

### Q7. Limits and terms

- **Congress.gov API rate limit:** "The rate limit is set to 5,000 requests per hour." (README, from docs). Live headers confirm the api.data.gov mechanism: `x-ratelimit-limit`, `x-ratelimit-remaining`; exceeding it returns HTTP 429 `{"error":{"code":"OVER_RATE_LIMIT","message":"You have exceeded your rate limit. Try again later or contact us for assistance: https://api.congress.gov:443"}}` (verified live). api.data.gov developer manual: limits are per key "applied across all api.data.gov API requests", the hourly counter resets "on a rolling basis", and a blocked key is "automatically ... lifted by waiting an hour"; default DEMO_KEY limits are "30 requests per IP address per hour" and "50 requests per IP address per day", but **Congress.gov and GovInfo both advertise `x-ratelimit-limit: 10` for DEMO_KEY** (verified live), so DEMO_KEY is only good for a handful of smoke tests. Higher limits: "contact the API owner at the agency".
- **Caching guidance:** no explicit client guidance in the docs, but the API itself sends `cache-control: public, max-age=1800` (30 minutes) and is fronted by Cloudflare (`cf-cache-status`), so data is at most 30 minutes stale at the edge; polling faster than every 30 minutes buys nothing. Coverage/update-frequency page: https://www.congress.gov/help/coverage-dates (from docs; not fetched – 403 to non-browsers).
- **Terms of use / redistribution:** the developer guidance page (archived 2026-09-25) contains no licence text; it positions the API as "the preferred source for use by developers", points to the sitemap and GPO Bill Status bulk data as alternatives, and warns that ignoring robots.txt leads to blocking. Congress.gov pages declare `<meta name="dc.rights" content="Text is government work">`; legislative text, summaries (CRS), actions and votes are U.S. government works and freely reusable. LOC's legal page cautions that "we generally do not own the rights to materials in our collections" and users "should determine for yourself whether or not an item is protected by copyright" – relevant to **member portraits**, which the API labels with `depiction.attribution` (e.g. "Image courtesy of the Member", "Official U.S. Senate Photo"); Senate/House official photos are government works, but "courtesy of the Member" images may not be, so store and display the attribution. Privacy: API keys/registration follow the data.gov privacy policy; API content follows the LOC privacy policy (README). No attribution requirement is stated, but citing Congress.gov/GPO as the source is good practice.

### Q8. ChangeLog items (2025–2026) affecting this pipeline

From `ChangeLog.md` (all marked Completed):

| When | Change |
| --- | --- |
| Aug 2026 P2 | `/bill`, `/bill/{congress}`, `/bill/{congress}/{billType}`: sort with `introducedDate asc` / `introducedDate desc` (#467). |
| Aug 2026 P1 | `introducedDate` added to bill list items (#142). Spec renamed `swagger.yaml/json` → `openapi.yaml/json` (#458). |
| Jul 2026 | `updateDate` values in committee-print endpoints normalised to RFC 3339 (signals ongoing date-format normalisation; watch for the same on other endpoints). |
| May 2026 | `/member/{bioguideId}/sponsored-legislation` and `/cosponsored-legislation`: optional sort by introduced date or sponsored date, asc/desc (syntax undocumented). |
| Apr 2026 P2 | Cosponsored-legislation counts now exclude withdrawn cosponsorships. Error fixes in bill `/text`, `/summaries`, amendment `/text` (#431, #434). |
| Apr 2026 P1 | Bill list default sort fixed to latest action date (#406). **117th Congress House roll call votes added** to all `/house-vote` endpoints. **Default response format is now XML for all endpoints** – "We strongly suggest that API clients specify the response format they want in all API calls." |
| Mar 2026 | `<notes>` container added to `/house-vote/{congress}/{session}/{voteNumber}`. |
| Feb 2026 | (committee-report only) |
| Jan 2026 | `/bill` incorrect counts and duplicate entries when using `limit` fixed (#399). `UnboundLocalError` in bill detail fixed (#398). Swagger auth param renamed to `api_key` (#400). |
| Dec 2025 P2 | `/bill` and `/amendment` pagination/count issues fixed (#74, #334). **"The 'beta' label will be removed from the House roll call vote endpoints."** |
| Aug 2025 P2 | `legislationUrl` added to bill detail (#268). |
| Aug 2025 P1 | On-behalf-of sponsor data on bill detail. |
| Jul 2025 | `previousNames` container added to `/member/{bioguideId}`. |
| Jun 2025 P2 | Non-legislation House votes (e.g. Election of the Speaker) added to `/house-vote/.../{voteNumber}` and `/members` for 2023–present. |
| Jun 2025 P1 | Bill `/cosponsors` filterable by `sponsorshipDate` via `fromDateTime`/`toDateTime` (#57). Amendment `textVersions` container. |
| May 2025 | **NEW beta House Roll Call Votes endpoints** (list, item, member-votes), list filterable by congress and session (#64). Bill detail returns 404 (not 500) for non-existent bills. |
| Feb 2025 | On-behalf-of sponsor data on bill and amendment detail. |
| Jan 2025 P1 | `/bill/{congress}/{billType}` no longer returns an item out of order with `sort=updateDate+desc` (#231). |

No "UPCOMING" entries were listed at research time. Related open GitHub issues: #249 (Senate votes endpoint, open since 2024), #420 (documentation of action and title type codes), #160 (bill action type docs), #23 (votes in common between members).

---

## 3. Recommended sync design (derived from the above)

1. **Members (daily):** `GET /member/congress/{congress}/IN?currentMember=true&format=json` (expect 11; alert if not) → `GET /member/{bioguideId}` for each. Cross-check House seats against Clerk `MemberData.xml`. Key everything by `bioguideId`.
2. **Bills (incremental, every 30–60 min):** `GET /bill/{congress}?fromDateTime={lastSync-1d}&toDateTime={now}&sort=updateDate+desc&limit=250&format=json`, page by `offset` until `pagination.count` is exhausted; dedupe on (`congress`,`type`,`number`). For each bill already tracked, refresh detail + sub-resources whose counts changed. For new bills, fetch detail and keep it only if `sponsors[].bioguideId` is a tracked member or `/cosponsors` (`fromDateTime`-filterable by `sponsorshipDate`) contains one. Because a 3-day window in the 119th contained ~1,064 bills, budget roughly 5 list requests plus up to 2 requests per candidate bill per cycle; 5,000/hour is ample.
3. **Per-member lists (daily reconciliation):** re-page `/member/{bioguideId}/sponsored-legislation` and `/cosponsored-legislation` at `limit=250` (about 8 requests per member) and diff against stored keys to catch anything the update feed missed.
4. **Summaries:** `GET /summaries/{congress}?fromDateTime=...&sort=updateDate+desc` for republished summaries, or `/bill/.../summaries` per tracked bill; store `versionCode`, `actionDate`, `updateDate`, sanitize `text` HTML.
5. **Text:** from `/text`, derive the GPO package id from the file name and fetch HTML/XML from either congress.gov (respect Crawl-delay 2 s, ≤10 req/min, status-code check) or GovInfo `/packages/{id}/htm|xml` (36k/hour). Prefer the `Formatted XML` (bill DTD) or USLM XML for structured rendering.
6. **House votes:** poll `GET /house-vote/{congress}/{session}?limit=250&format=json` (no date filter) and diff `rollCallNumber`s; for each new vote fetch `/members` and keep the 9 `voteState == "IN"` rows (or filter by tracked `bioguideID`). For same-day freshness, poll the Clerk directly: probe `https://clerk.house.gov/evs/{year}/roll{NNN}.xml` for `NNN = lastSeen+1`, or scrape `index.asp`; `name-id` maps straight to `bioguideId`. Normalise `voteCast` across {Yea, Aye, Nay, No, Present, Not Voting, candidate-name}.
7. **Senators' votes:** out of scope for this API; if needed later, follow bill `/actions` → `recordedVotes[].url` to senate.gov LIS XML.

---

## 4. Gaps and risks for the pipeline

1. **Documentation drift – code against live shapes, not the markdown.** Verified mismatches: `bioguideID` (live/spec) vs `bioguideId` (markdown) in vote results; `title` (live) vs `latestTitle` (markdown) in sponsored/cosponsored items; `officialWebsiteUrl` (live/spec) vs `officialUrl` (markdown); `partyHistory[]` undocumented in markdown; `voteType` `"Yea-and-Nay"` (live) vs `"Yea and Nay"` (markdown); text format `"United States Legislative Markup"` undocumented; house-vote coverage statement stale; list-by-state member path missing from the spec; `sort` missing from the spec for bill list endpoints. Use tolerant parsers (unknown fields logged, not fatal) and schema tests against recorded fixtures.
2. **No incremental filter on per-member legislation.** `/sponsored-legislation` and `/cosponsored-legislation` lack `fromDateTime`/`toDateTime` and items lack `updateDate`; they must be re-paged and diffed, or the bill update feed must be used as the driver.
3. **No date filter or documented sort on the house-vote list.** Incremental vote sync must diff roll-call numbers page by page (the list is small: at most a few hundred votes per session, so 1–3 requests). Default ordering is undocumented – do not assume newest-first.
4. **Beta ambiguity on house-vote.** Spec and markdown still say beta; ChangeLog says label removed. Expect further schema changes (e.g. the March 2026 `notes` addition) without versioning.
5. **Vote value vocabulary is inconsistent across sources** (Yea/Nay vs Aye/No; Present; Not Voting; candidate names for Speaker elections) – normalise explicitly and keep the raw string.
6. **Senate roll-call votes are absent** from the API; Indiana's two senators' positions require senate.gov LIS XML.
7. **Rate limits:** registered key 5,000/hour is sufficient, but DEMO_KEY is 10/hour on this API – never ship code that falls back to DEMO_KEY. Honour `x-ratelimit-remaining` and back off on 429 (rolling one-hour window).
8. **Default format is XML** (since April 2026) – every request must include `format=json`; a missing parameter yields XML with an `<api-root>` wrapper.
9. **`pagination.next` URLs contain an unencoded space** (`sort=updateDate desc`) – build URLs yourself or re-encode before following.
10. **List-level `updateDate` is date-only** while the filter is timestamp-based; overlap sync windows (e.g. `fromDateTime = lastSync - 24h`) and dedupe.
11. **Optional containers vanish when empty:** `cosponsors` absent on bills with no cosponsors; `leadership` absent; `district` absent for senators/Senate terms; `policyArea.name` and `textVersions[].date` can be `null`; `laws` can be `[]`. Type these as optional/nullable.
12. **Edge caching of 30 minutes** on API responses (and on congress.gov text files) bounds freshness; the observed API vote ingestion lag was about one day after the vote, versus minutes for the Clerk XML.
13. **Bill text fetching etiquette:** congress.gov static files are fetchable today but sit behind Cloudflare and a robots.txt that bans AI-crawler user agents and sets `Crawl-delay: 2`; a missing version returns a 341 KB HTML 404 page. GovInfo is the more scalable/authoritative text source and shares the same api.data.gov key.
14. **Timestamps mix formats:** `Z` UTC on most `updateDate`s, Eastern offsets (`-04:00`) on house-vote `startDate`/`updateDate`, date-only on list items and `introducedDate`, `d-Mon-YYYY` in Clerk XML `action-date`. Normalise on ingest.
15. **Vacancies/special elections:** re-run the state member list regularly; use `currentMember=true`; treat count ≠ 11 as an alert, and use Clerk `MemberData.xml` (`publish-date`) as an independent check.
16. **Non-legislation votes** (quorum calls, Speaker elections) have `legis-num` `QUORUM` in Clerk XML and may lack `legislationType`/`legislationNumber` in the API – make those fields optional.

---

## 5. Live call log (2026-09-26, UTC evening)

Congress.gov API with `api_key=DEMO_KEY` (`x-ratelimit-limit: 10`):

1. `GET /v3/member/congress/119/IN?currentMember=true&limit=20&format=json` → 200, `pagination.count` 11.
2. `GET /v3/member/B001299?format=json` → 200.
3. `GET /v3/bill/119/hr/1?format=json` → 200.
4. `GET /v3/bill/119/hr/1/text?format=json` → 200, 6 text versions.
5. `GET /v3/house-vote/119/2/100/members?format=json` → 200, 432 results, no pagination.
6. `GET /v3/bill/119?fromDateTime=2026-09-24T00:00:00Z&toDateTime=2026-09-26T23:59:59Z&sort=updateDate+desc&limit=3&format=json` → 200, `pagination.count` 1064.
7. `GET /v3/member/B001299/sponsored-legislation?limit=2&format=json` → 200, `pagination.count` 271.
8. `GET /v3/house-vote/119/2?fromDateTime=2026-09-15T00:00:00Z&limit=2&format=json` → **429 OVER_RATE_LIMIT** (budget exhausted; not a statement about the parameter).

GovInfo API with `api_key=DEMO_KEY` (`x-ratelimit-limit: 10`):

9. `GET https://api.govinfo.gov/packages/BILLS-119hr5103ih/summary` → 200.
10. `GET https://api.govinfo.gov/packages/BILLS-119hr5103ih/htm` → 200, 10,656 bytes.

Unkeyed fetches: `clerk.house.gov/evs/2026/roll001.xml`, `roll300.xml`, `roll100..314` existence probes, `evs/2026/index.asp`, `ROLL_000.asp`, `ROLL_300.asp`, `evs/vote.dtd`, `xml/lists/MemberData.xml`; `www.congress.gov/119/bills/hr1/BILLS-119hr1rh.htm|.xml`, `.../hr5103/BILLS-119hr5103ih.htm`, `.../BILLS-119hr1ih.htm` (404), `www.congress.gov/robots.txt`, `www.congress.gov/help/using-data-offsite` (403 live; Wayback snapshot 20260925083832 read); `www.govinfo.gov/content/pkg/BILLS-119hr5103ih/html|xml/...`; `api.data.gov/docs/developer-manual/`; `www.loc.gov/legal/`; GitHub raw docs, `openapi.json`, `ChangeLog.md`, README and issue search.
