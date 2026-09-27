# senate.gov roll-call vote XML and the LIS ↔ bioguide crosswalk

Research date: 2026-09-26 (119th Congress, 2nd session). Every claim marked **verified live** was checked with `curl` on this date; **from docs** means it comes from a published README/page rather than a live data check; **inference** means a reasoned conclusion, not observed.

## Summary

- senate.gov publishes two XML layers, both fetchable with plain `curl` (no User-Agent tricks needed):
  - Per-session **vote menu**: `https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_{congress}_{session}.xml` (244 votes so far in 119-2; 659 in 119-1).
  - Per-vote **detail**: `https://www.senate.gov/legislative/LIS/roll_call_votes/vote{congress}{session}/vote_{congress}_{session}_{NNNNN}.xml` (5-digit zero-padded). Contains all 100 members with `lis_member_id` and `vote_cast` (`Yea` / `Nay` / `Not Voting` / `Present`).
- Coverage begins with the 101st Congress (Jan 1989). The 100th returns a redirect to a not-found page. Older files have schema drift (no `modify_date`, no `document_congress`).
- Indiana senators in the vote XML: **Young (R-IN) = `S391`**, **Banks (R-IN) = `S429`**.
- Crosswalk: `unitedstates/congress-legislators` (`id.lis` ↔ `id.bioguide`, CC0, last commit 2026-09-24) **and** a first-party senate.gov file, `https://www.senate.gov/legislative/LIS_MEMBER/cvc_member_data.xml`, which carries `lis_member_id` and `bioguideId` together and is regenerated daily. The two agree for all 100 current senators (0 mismatches).
- Incremental sync should be driven by diffing the menu's `vote_number` set (menu supports `If-Modified-Since` → 304) plus re-reading detail XML `modify_date` for recent votes. HTTP `Last-Modified` on detail files is **not** a change signal: every older 119-2 file was bulk-regenerated on 2026-08-24.
- Surprises: no `robots.txt` (302 to a not-found page); not-found is a 301/302 redirect, never 404; menu `vote_date` has no year; en bloc nomination votes repeat `<document>` 74 times in one file; `modify_date` can be months after `vote_date`.

---

## PART A — senate.gov roll-call XML

### Q1. Vote menu XML — **verified live**

| Check | Result |
|---|---|
| `GET .../roll_call_lists/vote_menu_119_2.xml` | HTTP 200, `text/xml`, 159,559 bytes (15,024 gzipped) |
| `GET .../roll_call_lists/vote_menu_119_1.xml` | HTTP 200, 419,112 bytes |
| User-Agent required? | **No.** Default curl UA, an empty UA (`-A ""`), a custom bot UA and a Chrome UA all returned identical 200 responses. |
| Votes in 119-2 so far | **244** (latest `00244`, 24-Sep-2026, H.Con.Res. 89, Rejected 49-50) |
| Votes in 119-1 | 659 (last `00659`, 18-Dec-2025) |
| Ordering | Newest first (descending `vote_number`) |

Structure (trimmed, from `vote_menu_119_2.xml`):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<vote_summary>
  <congress>119</congress>
  <session>2</session>
  <congress_year>2026</congress_year>
  <votes>
    <vote>
      <vote_number>00244</vote_number>          <!-- 5-digit zero-padded -->
      <vote_date>24-Sep</vote_date>             <!-- DD-Mon, NO YEAR -->
      <issue>H.Con.Res. 89</issue>              <!-- also "PN999-1", "S. 4668" -->
      <question>On the Concurrent Resolution
         </question>                            <!-- trailing whitespace/newline -->
      <result>Rejected</result>
      <vote_tally>
        <yeas>49</yeas>
        <nays>50</nays>
      </vote_tally>
      <title>H. Con. Res. 89; A concurrent resolution directing the President ... Iran.</title>
    </vote>
    <vote>
      <vote_number>00242</vote_number>
      <vote_date>24-Sep</vote_date>
      <issue>S. 4668</issue>
      <question>On the Amendment
        <measure>S.Amdt. 6776</measure></question>   <!-- MIXED CONTENT: text + child element (53 of 244 votes) -->
      <result>Agreed to</result>
      ...
    </vote>
    <vote>                                       <!-- EN BLOC form: NO top-level issue/question/result -->
      <vote_number>00225</vote_number>
      <vote_date>07-Aug</vote_date>
      <en_bloc>
        <matter>
          <issue>PN961-1</issue>
          <question>On the Nomination</question>
          <result>Confirmed</result>
        </matter>
        <matter> ... </matter>                  <!-- 74 <matter> children in vote 00225 -->
      </en_bloc>
      <vote_tally><yeas>51</yeas><nays>47</nays></vote_tally>
      <title>Confirmation: En Bloc nominations provided for under the provisions of S. Res. 817</title>
    </vote>
  </votes>
</vote_summary>
```

Element census for 119-2: 244 `<vote>`, 4 `<en_bloc>`, 246 `<matter>`, 486 `<issue>`/`<question>`/`<result>` (= 240 top-level + 246 inside matters, i.e. the 4 en bloc votes have **no** top-level issue/question/result), 53 `<measure>`.

Distinct `question` values in 119-2 (top-level, trimmed): On the Cloture Motion (180), On the Nomination (173), On the Motion (34), On the Motion to Proceed (29), On Cloture on the Motion to Proceed (18), On the Motion to Discharge (15), On the Amendment (15), On the Motion to Table (7), On Passage of the Bill (6), On the Concurrent Resolution (3), On the Resolution (2), On the Point of Order (2), On the Joint Resolution (2). (Counts include matters.)

Distinct `result` values: Agreed to (211), Confirmed (173), Rejected (92), Passed (8), Well Taken (2).

`issue` prefixes: PN (342), S. (43), H.R. (36), S.J.Res. (33), S.Con.Res. (18), S.Res. (7), H.J.Res. (5), H.Con.Res. (2). Roughly 70% of issue references are nominations.

### Q2. Individual vote XML — **verified live**

URL pattern confirmed: `https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00001.xml` → 200 (28,742 bytes). The directory is `vote` + congress + session concatenated (`vote1192`, `vote1011`), and the file uses the 5-digit zero-padded number. Fetched: `00244` (concurrent resolution), `00241` (nomination), `00242` (amendment), `00001`, `00225` (en bloc), `00050`, 40 stratified samples, plus `119_1_00015` and `119_1_00372` (VP tie-breaks) and `101_1_00001` (1989).

Nomination vote (`vote_119_2_00241.xml`, trimmed):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<roll_call_vote>
  <congress>119</congress>
  <session>2</session>
  <congress_year>2026</congress_year>
  <vote_number>241</vote_number>                                  <!-- UNPADDED here, padded in menu -->
  <vote_date>September 23, 2026,  02:16 PM</vote_date>            <!-- two spaces after the year comma; no TZ -->
  <modify_date>September 23, 2026,  03:46 PM</modify_date>
  <vote_question_text>On the Nomination PN999-1</vote_question_text>
  <vote_document_text>Angela Veronica Colmenero, of Texas, to be United States District Judge for the Southern District of Texas</vote_document_text>
  <vote_result_text>Nomination Confirmed (50-47)</vote_result_text>
  <question>On the Nomination</question>
  <vote_title>Confirmation: Angela Veronica Colmenero, of T.X., to be U.S. District Judge for the Southern District of Texas</vote_title>
  <majority_requirement>1/2</majority_requirement>
  <vote_result>Nomination Confirmed</vote_result>
  <document>
    <document_congress>119</document_congress>
    <document_type>PN</document_type>
    <document_number>999-1</document_number>                      <!-- "-1" = partitioned nomination part -->
    <document_name>PN999-1</document_name>
    <document_title>Angela Veronica Colmenero, of Texas, to be ... Southern District of Texas</document_title>
    <document_short_title/>
  </document>
  <amendment>
    <amendment_number/>
    <amendment_to_amendment_number/>
    <amendment_to_amendment_to_amendment_number/>
    <amendment_to_document_number/>
    <amendment_to_document_short_title/>
    <amendment_purpose>No Statement of Purpose on File.</amendment_purpose>
  </amendment>
  <count>
    <yeas>50</yeas>
    <nays>47</nays>
    <present/>                                                    <!-- empty element, not "0" -->
    <absent>3</absent>
  </count>
  <tie_breaker>
    <by_whom/>
    <tie_breaker_vote/>
  </tie_breaker>
  <members>
    <member>
      <member_full>Alsobrooks (D-MD)</member_full>
      <last_name>Alsobrooks</last_name>
      <first_name>Angela</first_name>
      <party>D</party>
      <state>MD</state>
      <vote_cast>Not Voting</vote_cast>
      <lis_member_id>S428</lis_member_id>
    </member>
    ... (100 <member> elements, alphabetical by last name)
  </members>
</roll_call_vote>
```

Amendment vote (`vote_119_2_00242.xml`, differences only):

```xml
  <vote_question_text>On the Amendment S.Amdt. 6776 to S. 4668 (No short title on file)</vote_question_text>
  <vote_document_text>In the nature of a substitute.</vote_document_text>
  <vote_result_text>Amendment Agreed to (77-23)</vote_result_text>
  <vote_title>Amdt. No. 6776</vote_title>
  <document>
    <document_congress>119</document_congress>
    <document_type>S.Amdt.</document_type>
    <document_number/>                 <!-- EMPTY for every S.Amdt. vote in the sample (9/9) -->
    <document_name/>
    <document_title/>
    <document_short_title/>
  </document>
  <amendment>
    <amendment_number>S.Amdt. 6776</amendment_number>
    <amendment_to_document_number>S. 4668</amendment_to_document_number>   <!-- the bill lives HERE -->
    <amendment_to_document_short_title>No short title on file</amendment_to_document_short_title>
    <amendment_purpose>In the nature of a substitute.</amendment_purpose>
  </amendment>
```

VP tie-break (`vote_119_1_00015.xml`, Hegseth; also `119_1_00372`, H.R. 1):

```xml
  <vote_result_text>Nomination Confirmed (50-50, Vice President of the United States, voted Yea)</vote_result_text>
  <count><yeas>50</yeas><nays>50</nays><present/><absent/></count>
  <tie_breaker>
    <by_whom>Vice President of the United States</by_whom>
    <tie_breaker_vote>Yea</tie_breaker_vote>
  </tie_breaker>
```

En bloc nominations (`vote_119_2_00225.xml`): `vote_title` = "Confirmation: En Bloc nominations provided for under the provisions of S. Res. 817"; `vote_question_text` = "On the Nomination PN961-1 and PN937-5 and ... " (74 PNs joined by " and "); the file contains **74 sibling `<document>`/`<amendment>` pairs** before `<count>`. A parser that assumes one `<document>` per vote will silently keep the first or last.

Field value inventory (from the 40-vote stratified sample of 119-2 plus the extra fetches above):

| Field | Values / format observed |
|---|---|
| `congress`, `session`, `congress_year` | `119`, `2`, `2026` |
| `vote_number` | Unpadded integer (`1`, `244`) |
| `vote_date`, `modify_date` | `Month D, YYYY,  hh:mm AM/PM` — full month name, non-padded day, **two spaces** after the year comma, zero-padded 12-hour clock (`01:45 PM`, `05:31 PM`), no timezone (Eastern implied). 40/40 sample files matched `^[A-Z][a-z]+ \d{1,2}, \d{4},  \d{2}:\d{2} (AM\|PM)$`. Python `strptime('%B %d, %Y,  %I:%M %p')` parsed all 40. |
| `vote_question_text` | `question` + document reference, e.g. `On the Cloture Motion S.Amdt. 4308 to H.R. 6644 (No short title on file)` |
| `vote_document_text` | Document title / nominee text / amendment purpose |
| `vote_result_text` | `vote_result` + ` (yeas-nays[, qualifiers])`, e.g. `Cloture Motion Agreed to (89-9, 3/5 majority required)`, `Veto Overridden (81-13, 2/3 majority required)` |
| `question` | Same vocabulary as menu (13 values listed in Q1); historical also `On Overriding the Veto` |
| `vote_title` | Free text (`H. Con. Res. 89`, `Amdt. No. 6776`, `Confirmation: ...`, `H.R. 1, as Amended`; 1989 style `Nomination - Baker`) |
| `majority_requirement` | `1/2` (31/40), `3/5` (9/40, cloture); `2/3` observed on veto override `vote_116_2_00292.xml` |
| `vote_result` | `Cloture Motion Agreed to`, `Cloture on the Motion to Proceed Agreed to/Rejected`, `Nomination Confirmed`, `Amendment Agreed to/Rejected`, `Bill Passed`, `Joint Resolution Passed`, `Resolution Agreed to`, `Concurrent Resolution Agreed to/Rejected`, `Motion Agreed to/Rejected`, `Motion to Proceed Agreed to/Rejected`, `Motion to Table Agreed to`, `Motion to Discharge Rejected`, `Point of Order Well Taken`, `Veto Overridden` (116th) |
| `document/document_congress` | `119` (absent in 1989 record) |
| `document/document_type` | `PN`, `S.`, `H.R.`, `S.J.Res.`, `H.J.Res.`, `S.Res.`, `S.Con.Res.`, `H.Con.Res.`, `S.Amdt.` |
| `document/document_number` | `89`, `1`, `999-1` (PN part suffix); **empty for `S.Amdt.`** |
| `document/document_name` | `H.Con.Res. 89`, `PN999-1`; empty for `S.Amdt.` |
| `document/document_title`, `document_short_title` | Long title; short title often empty |
| `amendment/*` | `amendment_number` (`S.Amdt. 6776`), `amendment_to_amendment_number`, `amendment_to_amendment_to_amendment_number`, `amendment_to_document_number` (`S. 4668`), `amendment_to_document_short_title`, `amendment_purpose` (`In the nature of a substitute.` or `No Statement of Purpose on File.`) |
| `count/*` | `yeas`, `nays` integers; `present` empty or integer (`1` seen); `absent` empty or integer (1–15 seen). `absent` equals the number of `Not Voting` members; `present` equals `Present` members. |
| `tie_breaker/*` | Empty except VP ties: `by_whom` = `Vice President of the United States`, `tie_breaker_vote` = `Yea`. The VP is **not** in `<members>`. |
| `members/member/*` | `member_full` (`Banks (R-IN)`), `last_name`, `first_name`, `party` (`D`/`R`/`I`), `state` (2-letter), `vote_cast` ∈ {`Yea`, `Nay`, `Not Voting`, `Present`} (all four observed: 2,213 / 1,673 / 112 / 2 in the sample), `lis_member_id` (`S` + digits, e.g. `S429`). Always 100 members. |

### Q3. Indiana senators — **verified live**

| member_full | first_name | party | state | lis_member_id | vote 244 (H.Con.Res. 89) | vote 241 (PN999-1) | vote 242 (S.Amdt. 6776) |
|---|---|---|---|---|---|---|---|
| `Young (R-IN)` | Todd | R | IN | **`S391`** | Nay | Yea | Yea |
| `Banks (R-IN)` | Jim | R | IN | **`S429`** | Nay | Yea | Yea |

LIS ids are stable across Congresses: `vote_115_1_00001.xml` (2017) shows `Young (R-IN) S391` and `Donnelly (D-IN) S356`; `117_1` and `118_1` show `Young S391` and `Braun (R-IN) S397`; 119-2 shows `Young S391` and `Banks S429`.

### Q4. Index, coverage, terms — **verified live** unless noted

- Index page: `https://www.senate.gov/legislative/votes_new.htm` (`votes.htm` is a meta-refresh to it). It links 38 menu pages, `vote_menu_101_1.htm` … `vote_menu_119_2.htm`; each has an `.xml` sibling with the same basename. There is no single cross-congress XML index; iterate congress 101..current × session 1..2.
- Coverage: `vote_menu_101_1.xml` → 200 (312 votes, oldest `00001` = 25-Jan-1989, PN128 Baker confirmation); `vote_menu_100_1.xml` → **302** to `/pagelayout/general/one_item_and_teasers/file_not_found.htm`. Detail XML exists back to `vote_101_1_00001.xml` with `lis_member_id` present for all 100 members (`S180` for Adams).
- Schema drift: the 1989 detail record has **no `<modify_date>`**, **no `<document_congress>`**, and no `<amendment_to_amendment_to_amendment_number>`; whitespace/indentation also differs.
- Not-found semantics: a missing vote number (`vote_119_2_00999.xml`) → **301** to `https://www.senate.gov/legislative/roll-call-vote-not-available.htm`; a missing menu (`vote_menu_120_1.xml`) → **302** to `file_not_found.htm`. **Never a 404** — the client must disable redirect-following (or check `Content-Type: text/xml` and the root element) to detect absence.
- HTTP: Apache; `Last-Modified` and `ETag` present; `If-Modified-Since` → **304** works; `If-None-Match` → 200 (ETag revalidation not honored in the test); gzip honored (159 KB → 15 KB).
- `robots.txt`: `https://www.senate.gov/robots.txt` → 302 to `file_not_found.htm` (final 200 HTML). **No robots.txt exists**, so nothing is disallowed and no crawl-delay is declared.
- Terms: `https://www.senate.gov/general/privacy.htm` contains no reuse restriction (only a CFAA notice against unauthorized uploads/changes). `https://www.senate.gov/usage/internetpolicy.htm` is the "Senate Internet Services Usage Rules" for Senate offices (bans on campaign/commercial use of Senate resources), not terms for public consumers. `https://www.senate.gov/general/XML.htm` ("XML Sources Available on Senate.gov") officially lists "Roll Call Vote Lists" and "Roll Call Votes" as published XML sources, alongside `senators_cfm.xml` and `cvc_member_data.xml`. **From docs / general knowledge:** works of the US federal government are not copyrightable (17 U.S.C. § 105); no rate limit is published, so polite fetching (conditional GETs, gzip, low concurrency, identifying UA) is the practical obligation.

### Q5. Senators list XML — **verified live**

`https://www.senate.gov/general/contact_information/senators_cfm.xml` → 200, `text/xml`, 52,541 bytes, 100 `<member>` elements. **JSON equivalent (`senators_cfm.json`) does not exist** (302 to not-found).

```xml
<contact_information>
  <member>
    <member_full>Banks (R-IN)</member_full>
    <last_name>Banks</last_name>
    <first_name>Jim</first_name>
    <party>R</party>
    <state>IN</state>
    <address>303 Hart Senate Office Building Washington DC 20510</address>
    <phone>(202) 224-4814</phone>
    <email>https://www.banks.senate.gov/</email>        <!-- actually a URL, not an email -->
    <website>https://www.banks.senate.gov/</website>
    <class>Class I</class>
    <bioguide_id>B001299</bioguide_id>
  </member>
  <member> ... <bioguide_id>Y000064</bioguide_id> ... <class>Class III</class> </member>   <!-- Young -->
  ...
  <last_updated>2026-09-23T13:19-05:00</last_updated>
</contact_information>
```

Fields: `member_full`, `last_name`, `first_name`, `party`, `state`, `address`, `phone`, `email`, `website`, `class`, `bioguide_id` (100/100), optional `leadership_position` (5), one `last_updated`. **It contains `bioguide_id` but NOT `lis_member_id`.**

The richer, officially documented file is `https://www.senate.gov/legislative/LIS_MEMBER/cvc_member_data.xml` (200, 67,618 bytes, `Last-Modified` 2026-09-26 09:02 GMT, `<lastUpdate>` "Saturday, September 26, 2026 5:00:09 AM EDT" — regenerated daily):

```xml
<senators>
  <lastUpdate><date>Saturday, September 26, 2026</date><time>5:00:09 AM EDT</time></lastUpdate>
  <senator lis_member_id="S429">                 <!-- LIS id as an ATTRIBUTE -->
    <name><prefix>Mr.</prefix><first>Jim </first><last>Banks</last><suffix>        </suffix></name>  <!-- note trailing spaces -->
    <party>R</party>
    <state>IN</state>
    <homeTown>Columbia City</homeTown>
    <stateRank>2</stateRank>                     <!-- 1 = senior, 2 = junior -->
    <bioguideId>B001299</bioguideId>             <!-- bioguide in the SAME record -->
    <office>303 Hart </office>
    <committees>
      <committee code="SSAS00">Committee on Armed Services</committee>
      ...
    </committees>
  </senator>
  <senator lis_member_id="S391"> ... <last>Young</last> ... <stateRank>1</stateRank><bioguideId>Y000064</bioguideId> ... </senator>
</senators>
```

All 100 senators have both ids here. This is the only senate.gov file that pairs `lis_member_id` with `bioguideId`.

---

## PART B — bioguide ↔ LIS crosswalk

### Q6. `unitedstates/congress-legislators` — **verified live**

| Artifact | URL | Result |
|---|---|---|
| YAML (source of truth, `main`) | `https://raw.githubusercontent.com/unitedstates/congress-legislators/main/legislators-current.yaml` | 200, 1,081,187 bytes |
| YAML (gh-pages mirror) | `https://unitedstates.github.io/congress-legislators/legislators-current.yaml` | 200, same size |
| JSON (gh-pages) | `https://unitedstates.github.io/congress-legislators/legislators-current.json` | 200, 1,469,059 bytes, `application/json` |
| CSV (gh-pages) | `https://unitedstates.github.io/congress-legislators/legislators-current.csv` | 200, 181,149 bytes |
| Historical JSON | `https://unitedstates.github.io/congress-legislators/legislators-historical.json` | 200, 13.5 MB; 228 records carry `id.lis` |

**From docs (README):** "The files are maintained in YAML format in the main branch … CSV and JSON formatted files are also provided in the `gh-pages` branch" (generated by `scripts/alternate_bulk_formats.py`; the CSV omits some fields). `bioguide` is documented as "the best field to use as a primary key"; `lis` is "The alphanumeric ID for this legislator found in Senate roll call votes". `senate_contacts.py` refreshes senators' party/class/state_rank/contact fields and bioguide + lis ids.

Field presence across 539 current members (JSON): `id.bioguide` 539, `id.govtrack` 539, `id.wikipedia` 538, `id.wikidata` 538, `id.fec` 537 (a list), `id.opensecrets` 523, `id.ballotpedia` 525, `id.votesmart` 519, `id.lis` **100 (exactly the 100 senators; 0 representatives)**, plus `thomas`, `cspan`, `icpsr`, `maplight`, `google_entity_id`, `pictorial`, `house_history`. Term keys: `type`, `start`, `end`, `state`, `party` (always), `district` (reps), `class` and `state_rank` (senators), `url`, `address`, `office`, `phone`, `contact_form`, `rss_url`, `fax`, `how`, `caucus`, `end-type`, `party_affiliations`. Party values: `Democrat`, `Republican`, `Independent`. The CSV has `bioguide_id`, `lis_id`, `govtrack_id`, `opensecrets_id`, `fec_ids` (comma-joined), `wikipedia_id`, but **no wikidata column**.

Indiana senators (YAML, trimmed):

```yaml
- id:
    bioguide: Y000064
    thomas: '02019'
    govtrack: 412428
    opensecrets: N00030670
    votesmart: 120345
    fec: [H0IN09070, S6IN00191]
    wikipedia: Todd Young
    wikidata: Q25483
    lis: S391
  name: {first: Todd, middle: C., last: Young, official_full: Todd Young}
  terms:
  - {type: sen, start: '2023-01-03', end: '2029-01-03', state: IN, class: 3, state_rank: senior, party: Republican}
- id:
    bioguide: B001299
    lis: S429
    govtrack: 412702
    wikipedia: Jim Banks
    wikidata: Q16146788
    votesmart: 116801
    fec: [H6IN03229, S4IN00196]
    opensecrets: N00037185
  name: {first: Jim, last: Banks, official_full: Jim Banks}
  terms:
  - {type: sen, start: '2025-01-03', end: '2031-01-03', state: IN, class: 1, state_rank: junior, party: Republican}
```

Indiana House delegation (current term 2025-01-03 → 2027-01-03; `id.lis` is null for all):

| District | Name | bioguide | govtrack | opensecrets | wikidata | Party |
|---|---|---|---|---|---|---|
| 1 | Frank J. Mrvan | M001214 | 456821 | N00045905 | Q96077897 | Democrat |
| 2 | Rudy Yakym III | Y000067 | 456873 | N00051733 | Q115137719 | Republican |
| 3 | Marlin A. Stutzman | S001188 | 412392 | N00030891 | Q1902106 | Republican |
| 4 | James R. Baird | B001307 | 412777 | N00041954 | Q48813213 | Republican |
| 5 | Victoria Spartz | S000929 | 456822 | N00046537 | Q44059867 | Republican |
| 6 | Jefferson Shreve | S001229 | 456988 | N00054651 | Q130979817 | Republican |
| 7 | André Carson | C001072 | 412258 | N00029513 | Q517649 | Democrat |
| 8 | Mark B. Messmer | M001233 | 456989 | N00054523 | Q6768869 | Republican |
| 9 | Erin Houchin | H001093 | 456903 | N00037427 | Q20676994 | Republican |

Former Indiana senators in `legislators-historical`: Mike Braun `B001310`/`S397`, Joe Donnelly `D000607`/`S356`, Dan Coats `C000542`/`S212` — useful for backfilling earlier Congresses.

Update cadence (GitHub API): `pushed_at` 2026-09-24T10:20:55Z; last commits touching `legislators-current.yaml`: 2026-09-24 ("added urls for Gallagher, Blair and Wahab"), 2026-09-02 ("Rep. Wahab sworn in, and fix party on Rep. Blair"; "ran house_contacts.py, senate_contacts.py"). Pattern: updates within days of membership changes plus periodic script runs; no fixed schedule.

License: GitHub reports `CC0-1.0`; `LICENSE` is the CC0 1.0 Universal text; README "Public domain" section confirms.

Crosswalk validation: joining `cvc_member_data.xml` (`lis_member_id`, `bioguideId`) against `legislators-current.json` (`id.lis`, `id.bioguide`) for all 100 senators → **0 mismatches**; every `lis_member_id` in `vote_119_2_00244.xml` resolves; `senators_cfm.xml` bioguide set = `cvc` bioguide set (100/100).

### Q7. Alternative crosswalk sources — **verified live**

| Source | Exposes LIS + bioguide together? | Evidence |
|---|---|---|
| senate.gov `cvc_member_data.xml` | **Yes** (first-party, daily) | `<senator lis_member_id="S391"> … <bioguideId>Y000064</bioguideId>` |
| senate.gov `senators_cfm.xml` | No (bioguide only) | Fields listed in Q5. Joinable to vote XML on `member_full`: 99/100 exact; the miss is `Luján (D-NM)` (contact list) vs `Lujan (D-NM)` (vote XML). |
| senate.gov vote XML | No (LIS only) | `<lis_member_id>` plus name/party/state; no bioguide |
| Congress.gov API `GET /v3/member/Y000064` | **No** | Response keys: `addressInformation, bioguideId, birthYear, cosponsoredLegislation, currentMember, depiction, directOrderName, firstName, honorificName, invertedOrderName, lastName, officialWebsiteUrl, partyHistory, previousNames, sponsoredLegislation, state, terms, updateDate` — no LIS field anywhere in the payload |
| Congress.gov API Senate votes | **Not available** | `GET /v3/senate-vote/119/2` → 404 `{"error": "Unknown resource: senate-vote/119/2"}`; `GET /v3/house-vote/119/2` → 200 (House only) |
| GovTrack API `role?current=true&state=IN` | No | `person` keys: `bioguideid, birthday, cspanid, firstname, gender, lastname, link, middlename, name, namemod, nickname, osid, pvsid, sortname, twitterid, youtubeid` — no LIS |

Conclusion: two independent crosswalks exist (`congress-legislators` and `cvc_member_data.xml`) and they agree; Congress.gov never exposes LIS ids, so the Senate XML → `lis_member_id` → bioguide → Congress.gov join has to go through one of them.

---

## Gaps and risks

1. **Votes without a bill.** In 119-2, 342 of 486 issue references are nominations (`PN…`), and cloture votes (180) mostly target nominations or amendments. Amendment votes leave `document_number` empty and put the bill in `amendment/amendment_to_document_number`. Procedural votes ("On the Motion", "On the Motion to Discharge", "On the Point of Order") name a vehicle whose relationship to the underlying policy is loose. Model `vote → document` as optional and polymorphic (bill | nomination | amendment | none), and derive the bill for amendment votes from `amendment_to_document_number`.
2. **En bloc votes.** One `<vote>` can carry 74 `<document>`/`<amendment>` pairs and 74 `<matter>` menu entries, with no top-level menu `issue`/`question`/`result`. Parse `document` as a list; treat the menu's `en_bloc/matter` as the item list.
3. **Menu `vote_date` has no year**, only `DD-Mon`. Sessions can run into January of the next calendar year: `vote_menu_116_2.xml` has `congress_year=2020` but votes `00291`/`00292` dated `01-Jan`, whose detail XML says `January 1, 2021`. Take the authoritative date from the detail record, or, if only the menu is available, roll the year forward when the month is January and the sequence has passed December.
4. **Date parsing.** Detail dates are `Month D, YYYY,  hh:mm AM/PM` with two spaces and no timezone (Eastern implied, DST ambiguous). Normalize whitespace before parsing and attach `America/New_York` explicitly. `vote_number` is padded in the menu and file name but unpadded inside the detail record.
5. **`modify_date` semantics for incremental sync.** `modify_date` is when the LIS record was last edited, not when the file was written. It is often the same day as the vote (28/40 sample), but 12/40 were modified on a later day, 4/40 more than a week later (votes 160–163: +18 days), and vote `00050` was modified on 2026-07-21, 4 months after its 2026-03-10 vote. HTTP `Last-Modified` is worse: every older 119-2 detail file reports `Mon, 24 Aug 2026 14:12 GMT` (bulk regeneration) regardless of content, and the closed 119-1 menu shows the same date. Recommended approach: (a) poll the current session menu with `If-Modified-Since` (304 supported) and diff the `vote_number` set for new votes; (b) fetch detail XML for new numbers; (c) periodically re-fetch the current session's detail files (244 × ~29 KB ≈ 7 MB, ~1 MB gzipped) and compare `modify_date` (or a content hash) to catch corrections; (d) store `modify_date` per vote and treat it as a watermark, not as a reliable "changed since" filter from the server side.
6. **Not-found is a redirect, never 404.** Follow-redirects-by-default clients will happily parse an HTML "not available" page. Disable redirects or assert `Content-Type: text/xml` and root element `roll_call_vote` / `vote_summary`.
7. **Name-matching hazards.** `member_full` is last name + party + state, so joins on it break on diacritics (`Luján` vs `Lujan`), and `cvc_member_data.xml` has trailing spaces in `first`/`suffix`. Always key on `lis_member_id`, resolve to bioguide via `cvc_member_data.xml` or `congress-legislators`, and store both.
8. **Schema drift over time.** 1989 records lack `modify_date`, `document_congress` and the third-level amendment element; make those optional if backfilling before roughly the 2000s. Older `vote_title` values are terse ("Nomination - Baker").
9. **VP tie-breakers** are not members: `count` shows 50-50, `tie_breaker/by_whom` and `tie_breaker_vote` record the VP, and `vote_result_text` repeats it. Model the outcome from `vote_result`, not from tallies.
10. **`Present` and `Not Voting`.** Both occur (`Present` twice in the sample; vote 00050 has one of each). `count/absent` equals the `Not Voting` count and `count/present` the `Present` count; empty elements mean zero.
11. **Terms and etiquette.** No robots.txt, no published terms for the XML, no rate limits; data is public-domain federal work. Use conditional GETs, gzip, an identifying User-Agent and low concurrency. `If-None-Match` did not return 304 in testing, so rely on `If-Modified-Since`.
12. **Crosswalk freshness.** `congress-legislators` is community-maintained and lagged a new member's URLs by ~3 weeks in September 2026; `cvc_member_data.xml` is first-party and regenerated daily at ~05:00 ET. Use `cvc_member_data.xml` as the primary current-senator crosswalk and `congress-legislators` (current + historical) for other identifiers and for senators no longer serving.
13. **Congress.gov linkage.** Congress.gov has no Senate-vote API (`senate-vote` → 404), so senate.gov XML is the only structured source for Senate roll calls. **Inference (not verified):** `PN999-1` maps to Congress.gov nomination 999, part 1 of the 119th; confirm the nomination endpoint's part handling before relying on it.
