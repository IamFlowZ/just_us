# Indiana LSA bill digests: source and extraction (M2-01)

Research report, 2026-11-15. Card: `kanban/cards/M2-01-indiana-digests-research.md`. Labels: **verified live** (run
today, command given), **from docs** (URL or code read), **unverified** (not reachable or not checked). Scratch files
were kept outside the repo; no secrets appear here. Open States calls used the project key (6 API calls and 1 bulk
download in total).

## 1. Summary

- **The card's premise is stale.** Open States does carry the LSA digest for Indiana, in `abstracts[]` with
  `note: "Digest"`. Live 2026-11-15: `HB 1001` has a 2,919-character abstract; the bulk CSV has 933 abstract rows for
  935 bills; 871 are real text. [verified live]
- **The abstract is the digest of the latest version only, one per bill.** Max abstracts per bill is 1. The scraper
  sets it from `bill_json["latestVersion"]["digest"]` of the IGA JSON API. [verified live (CSV); scraper code from docs]
- **62 bills carry the literal string `"None"` as the abstract** (25 HB, 37 SB), all single-version bills (the
  contiguous blocks `SB 26-49`, `SB 93-107`, and `HB 1437-1459` style placeholders). The upstream scraper writes a Python
  `None` as text. Two bills (`HR 15`, `HR 50`) have no abstract row at all. [verified live]
- **What the abstract contains:** the "Synopsis:" paragraph of the first-page digest block, minus the "Synopsis:"
  label and the leading short title. It excludes "Citations Affected:", "Effective:", the sponsor line and the action
  lines. Example: HB 1088 title `Technical corrections.`, abstract begins `Addresses technical issues...`. [verified live,
  compared with a mirror copy of the PDF]
- **Per-version digests are not available from Open States.** Per-version digests exist inside each version PDF's first
  page ("DIGEST OF HB 1088 (Updated January 12, 2026 11:03 am - DI 140)") and, per the IGA API spec, probably in the
  per-version endpoint. Whether the synopsis text actually changes between introduced, committee, engrossed and
  enrolled was **not verifiable today** (see 4). [partly verified on one mirrored committee-report PDF; rest unverified]
- **iga.in.gov was not usable from this machine today.** Every path (`/robots.txt`, `/pdf-documents/124/2026/...pdf`,
  bill pages, `docs.api.iga.in.gov/*.html|json`) returned `200 text/html`, 691 bytes: the React app shell, with
  `x-cache: Error from cloudfront` and `last-modified: Fri, 13 Nov 2026`. The same PDFs were fetchable on 2026-09-26
  (`docs/research/open-states-indiana.md`). Drift, outage or edge-rule change; cause unknown. [verified live, several
  attempts, default `curl` user agent only]
- **The IGA JSON API still demands a key** (`403 Invalid API key` without one). It is the only documented source of
  structured per-version digest data. [verified live]
- **Cheapest path in requests:** the Open States bulk CSV (1 request, 12.9 MB, rebuilt nightly; `updated_at`
  2026-11-14T23:08Z) covers 933 of 935 bills. The API path costs 47 requests at `per_page=20` per full pass. [verified live]
- **Coverage gap that remains:** the 62 `"None"` bills and any per-version history. Only the PDFs (or the keyed IGA
  API) can fill them; PDF access is blocked today. [unverified]
- **No terms of use or robots.txt for iga.in.gov could be read** (robots.txt returns the app shell). The IGA API
  terms page was also unreachable. [unverified]

## 2. Findings per question

### 2.1 Where the digest is published

**Open States (verified live, 2026-11-15).**
`curl -s -H "X-API-KEY: $OPENSTATES_API_KEY" "https://v3.openstates.org/bills/in/2026/HB1001?include=abstracts&include=versions&include=documents&include=sources"`
returned 200 with `abstracts` of one element and `updated_at` `2026-11-12T05:14:57.481445+00:00`. Field names on
the wire: `abstracts[].abstract`, `abstracts[].note` (always `"Digest"`). The existing DTO
(`packages/ingest/src/indiana/client/dtos.ts:172`) already parses `abstracts`, and `constants.ts:28` already requests
`include=abstracts`; no mapper in `packages/ingest/src/indiana` stores it (only `raw` presumably keeps it; the database
was not read). The card's "0 of 935" is consistent with "not mapped or stored", not with "absent upstream". [flag]

Bulk CSV (verified live): `jurisdictions/...?include=legislative_sessions` lists, for session `2026`,
`downloads[0] = {"data_type":"csv","url":"https://data.openstates.org/csv/latest/IN_2026_csv_4JDHdrMrRAoEVxJ2RQl8y9.zip","updated_at":"2026-11-14T23:08:49.501739+00:00"}`.
Zip entries are `IN/2026/IN_2026_*.csv` (upper-case `IN`, not `in/2026` as the previous research wrote).
`IN_2026_bill_abstracts.csv` header: `id,bill_id,abstract,note`. Only a `csv` download is listed for 2026 (no JSON
zip), so `raw_text` is not available this way.

**IGA bill page (from docs / verified live).** `https://iga.in.gov/legislative/2026/bills/house/1001` (the URL in
`sources[]`) is a client-rendered React app: the served HTML is a 691-byte shell
(`<div id="root"></div>`, `<script defer src="/static/js/main.b657eb5a.js">`). A server-side fetch gets no digest.
The app's own network calls could not be inspected: the bundle URL returned the same shell, and no browser was
available. The bill page presumably calls `api.iga.in.gov`, whose per-version fields are unverified.

**IGA public API (from docs; key not held).** Host `https://api.iga.in.gov`; header `x-api-key`; asks for
`User-Agent: iga-api-client-<token>`; token by email to `apitoken.request@iga.in.gov`; per-minute limit unpublished,
HTTP 429 on excess; spec was `https://docs.api.iga.in.gov/Public-API.json` (now returns the shell, 403 from S3).
Endpoints include `/{year}/bills/{name}` and `/{year}/bills/{name}/versions/{version}`. Per
`docs/research/open-states-indiana.md` §IGA API. Open States' scraper reads `bill_json["latestVersion"]["digest"]`,
so the bill detail JSON carries a `digest` string. Whether `versions/{version}` carries one for each stage is
unverified. Live: `curl https://api.iga.in.gov/2026/bills/hb1001` without a key returned
`{"description":"Invalid API key","error":"403",...,"help":"https://docs.api.iga.in.gov"}`.

**Version PDF first page (verified on a third-party mirror, not on iga.in.gov).** The web search surfaced
`https://billtexts.s3.amazonaws.com/_data/in/https-iga-in-gov-pdf-documents-124-2026-house-bills-HB1088-HB1088-02-COMH-pdf.pdf`,
a copy of the IGA committee-report print of HB 1088 (4 MB; origin of the mirror unknown). `gs -sDEVICE=txtwrite`
extracted page 1 text (fixture in 3.3). The digest block is plain text, not an image.

**Robots, terms, rate limits for iga.in.gov (unverified).** `GET https://iga.in.gov/robots.txt` returns the app shell
(`content-type: text/html`), so there is no readable robots.txt. A search for an iga.in.gov terms-of-use page found
only the general IN.gov portal terms (`https://www.in.gov/core/terms_of_use.html`, not read). No rate limit, Crawl-delay
or terms were found for the public site. The API terms are `.../terms_of_service.html`, unreachable today.

### 2.2 Digest structure by version stage

**Verified on one mirrored print (HB 1088 committee report, "Reprinted" form, page 1, trimmed in 3.3):** lines in
order: barcode id (`*HB1088.1*`), date, `HOUSE BILL No. 1088`, `DIGEST OF HB 1088 (Updated January 12, 2026 11:03 am -
DI 140)`, `Citations Affected: ...`, `Synopsis: <short title>. <body>`, `Effective: ...`, sponsor list, one line per
action (`January 5, 2026, read first time and referred to Committee on Judiciary.`, `January 12, 2026, reported — Do
Pass.`), then `HB 1088—LS 6158/DI 112`. The "Updated <date and time> - DI <n>" element is what distinguishes a revised
digest.

**From a search-result snippet of the introduced print of HB 1003 (mirror, not read in full):** introduced digests carry
`Synopsis: Boards and commissions.`, an `Effective:` line, sponsors and a first-reading line. The heading wording for the
introduced print (`DIGEST OF INTRODUCED BILL`) is the project's assumption from the card text, not seen on the wire.
[unverified]

**Do digests change between versions?** Open States gives only the latest. For HB 1088 the latest abstract
(enrolled stage, `HB1088.04.ENRS`) is word-for-word the committee-report synopsis minus the short-title prefix, so for
that bill the text did not change between the committee and final stages. HB 1088's introduced digest was not read.
For a bill that is amended (HB 1001, six versions; abstract 2,919 characters, mentions an interim study referral and
an amendment-era topic list) it is plausible the synopsis grew; unverified. Enrolled-act digests: `/{year}/acts` exists in
the IGA spec; whether it carries a digest is unverified.

**Version stage naming on the wire (Open States `versions[].note`, verified live in the CSV, 1,654 rows):**
`Introduced House Bill (H)` 452, `Introduced Senate Bill (S)` 290, `Senate Bill (S)` 103, `House Bill (S)` 103,
`House Bill (H)` 92, `Enrolled House Bill (H)` 83, `Enrolled Senate Bill (S)` 80, `Senate Bill (H)` 84,
`Engrossed Senate Bill (H)` 51, `Engrossed House Bill (H)` 40, `Engrossed House Bill (S)` 31, `Engrossed Senate Bill (S)` 28,
plus resolution forms (`Introduced Senate Resolution (S)` 109, `Introduced House Resolution (H)` 84, ...). The `(H)`/`(S)`
suffix is the chamber of the version, so the same words recur ("House Bill (S)" is a House bill as it stands in the
Senate committee). The PDF file name suffix is the stable stage key: `INTR`, `COMH`, `COMS`, `ENGH`, `ENGS`, `ENRH`,
`ENRS`, with a leading two-digit sequence (e.g. `HB1001.01.INTR`, `.02.COMH`, `.03.ENGH`, `.04.COMS`, `.05.ENGS`,
`.06.ENRS`). Note the version list can omit sequence numbers (SB 2 lists `.01 .03 .04 .02 .06`; `.05.COMH` is absent in the
live list but present in an older fixture) and is not ordered. [verified live]

### 2.3 Extraction paths compared

| Path | Requests per full session | Covers | Status |
|---|---|---|---|
| Open States bulk CSV `bill_abstracts` | 1 download, 12.9 MB | 871 real digests, latest version only | verified live |
| Open States `/bills?include=abstracts` | 47 pages (935 / 20) | same | verified live per bill (3 calls) |
| IGA keyed API bill detail `latestVersion.digest` | 935 | same data Open States copies, fresher | needs key, unverified |
| IGA keyed API per-version | up to 1,654 | per-version digests if exposed | needs key, unverified |
| Version PDFs, first page only | up to 1,654 (HB/SB: 1,654 minus resolutions) | per-version, plus the 62 gaps | PDF host blocked today; unverified |
| Scrape the IGA bill page | n/a | client-rendered, no digest in HTML | verified live (shell only) |

Worked on three 2026 bills in 3.1 to 3.3.

### 2.4 Request cost and limits

- Open States: default tier 10/min and 250/day (from `docs/research/open-states-indiana.md`, from source). A full
  API pass of 47 pages is 19 percent of a day and about 5 minutes at 10/min. The bulk CSV is one unauthenticated GET
  (`curl -o` returned `200`, 12,879,642 bytes) and consumes no API quota. Bulk rebuild is nightly (`updated_at`
  2026-11-14T23:08:49Z).
- IGA API: per-minute limit unpublished, 429 on excess. A per-version pass is 1,654 calls plus 935 for bills.
- PDFs: 1,654 GETs per full session; size unknown for iga.in.gov (the mirrored COMH PDF is 4 MB, which would be about
  6.6 GB for a full pass if all were that large, unverified). No Crawl-delay readable. Incremental runs would fetch only
  versions not yet seen (the version list changes only when `updated_at` moves).

## 3. Trimmed samples (real)

### 3.1 HB 1001 (House bill, 6 versions, 2,919-character digest)

`GET https://v3.openstates.org/bills/in/2026/HB1001?include=abstracts&include=versions&include=documents&include=sources`
(verified live 2026-11-15, header `X-API-KEY`). Trimmed:

```json
{"identifier":"HB 1001","title":"Housing matters.","updated_at":"2026-11-12T05:14:57.481445+00:00",
 "abstracts":[{"abstract":"Revises the allocation of money available for making loans from the residential housing infrastructure assistance revolving fund. Adds requirements regarding the location of impact zones designated by a county, city, or town (unit) after June 30, 2026. Requires a unit to approve a project that complies with the legal restrictions in effect on the date the project's permit application is submitted. After December 31,  ... [2,919 characters; ends: \"... Provides that bonds, notes, or warrants of a housing authority may be sold at less than par value at a negotiated sale.\"]","note":"Digest"}],
 "versions":[
  {"note":"Introduced House Bill (H)","date":"","links":[{"url":"https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1001/HB1001.01.INTR.pdf","media_type":"application/pdf"}]},
  {"note":"House Bill (H)","links":[{"url":".../HB1001.02.COMH.pdf"}]},
  {"note":"Engrossed House Bill (S)","links":[{"url":".../HB1001.03.ENGH.pdf"}]},
  {"note":"House Bill (S)","links":[{"url":".../HB1001.04.COMS.pdf"}]},
  {"note":"Engrossed House Bill (H)","links":[{"url":".../HB1001.05.ENGS.pdf"}]},
  {"note":"Enrolled House Bill (H)","links":[{"url":".../HB1001.06.ENRS.pdf"}]}],
 "sources":[{"url":"https://api.iga.in.gov/2026/bills/hb1001","note":"API details"},
            {"url":"https://iga.in.gov/legislative/2026/bills/house/1001","note":""}]}
```

The abstract is one paragraph of sentences, with `(1)`, `(2)` enumerations inline and parenthetical defined terms
(`(unit)`, `(program)`). The abstract is not paragraph-broken.

### 3.2 SB 2 (Senate bill, 5 versions) and SB 40 (null digest)

SB 2 `include=abstracts&include=versions` (verified live): abstract 663 characters, begins `Provides that offenses other
than murder are not bailable if the state proves: (1) by a preponderance of the evidence that the proof is evident or
the presumption strong; and (2) by clear and convincing evidence ...`; versions
`SB0002.01.INTR`, `.03.ENGS`, `.04.ENGS`, `.02.COMS`, `.06.ENRH` under
`https://iga.in.gov/pdf-documents/124/2026/senate/bills/SB0002/`; `updated_at` `2026-11-12T05:15:46.733072+00:00`.

SB 40, same call (verified live):

```json
{"identifier":"SB 40","title":"Vehicle Bill.","abstracts":[{"abstract":"None","note":"Digest"}],
 "versions":[{"note":"Introduced Senate Bill (S)","links":[{"url":"https://iga.in.gov/pdf-documents/124/2026/senate/bills/SB0040/SB0040.01.INTR.pdf"}]}],
 "updated_at":"2026-03-17T21:09:01.649360+00:00"}
```

The wire value is the string `"None"`, not JSON `null`. The CSV carries the same `None`. The `abstract` schema
`z.string()` accepts it, so it would pass validation silently.

### 3.3 HB 1088 (multi-version, digest block on page 1 of a PDF)

Open States (verified live): title `Technical corrections.`; abstract `Addresses technical issues in the Indiana Code,
including those related to spelling, tabulation, formatting, grammar, and cross-references. Resolves technical
conflicts from the 2025 legislative session. Makes conforming amendments. (The introduced version of this bill was
prepared by the code revision committee.)`; versions `HB1088.01.INTR`, `.02.COMH`, `.04.ENRS`; `latest_action_date`
`2026-02-24`.

Page 1 of the mirrored `HB1088.02.COMH` PDF, extracted with `gs -q -dNOPAUSE -dBATCH -sDEVICE=txtwrite`
(whitespace collapsed; this is the mirror, not iga.in.gov):

```
*HB1088.1*
January 12, 2026
HOUSE BILL No. 1088
_____
DIGEST OF HB 1088 (Updated January 12, 2026 11:03 am - DI 140)
Citations Affected: Numerous provisions throughout the Indiana Code.
Synopsis: Technical corrections. Addresses technical issues in the Indiana Code, including those related to
spelling, tabulation, formatting, grammar, and cross-references. Resolves technical conflicts from the 2025
legislative session. Makes conforming amendments. (The introduced version of this bill was prepared by the code
revision committee.)
Effective: Upon passage; July 1, 2026; July 1, 2027.
Pierce K, Engleman, DeLaney
January 5, 2026, read first time and referred to Committee on Judiciary.
January 12, 2026, reported — Do Pass.
HB 1088—LS 6158/DI 112
```

Mapping: the Open States abstract equals the text after `Synopsis: <short title>.` (no `Citations Affected`, no
`Effective`). The `Effective:` line is not in the abstract; the `Citations Affected:` line is not either. Both
are separate facts a pure-fact bill page could show, available only from the PDF or the keyed API.

### 3.4 Corpus statistics (verified live, bulk CSV of 2026-11-14)

```
bills 935 (HB 452, SB 290, SR 70, HR 55, SC 26, HC 25, SJ 13, HJ 4)   [CSV identifiers: SCR/HCR/SJR/HJR classes]
versions 1654 per bill: 1 version 673 bills, 2: 51, 3: 42, 4: 123, 5: 15, 6: 31
abstract rows 933, one per bill; real text 871; literal "None" 62 (HB 25, SB 37); no row: HR 15, HR 50
real abstracts by type: HB 427, SB 253, SR 70, HR 53, SCR 26, HCR 25, SJR 13, HJR 4
length 4 to 9,893 characters; non-ASCII in 6 (curly quotes, one e-acute, one en dash); embedded newline in 6; double space in 16
resolutions: one-line digests ("Honoring John Kautzman.", "Recognizing Terry Lynch.")
```

Computed with a short Python script over the CSV (`python3 -I`, `csv` module).

## 4. Gaps and risks

- **iga.in.gov unreachable today.** All `/pdf-documents/...` URLs, including previously verified ones, returned the
  691-byte app shell with `200 text/html` (the same silent-HTML-for-missing behaviour already noted for missing
  roll-call PDFs, now for existing files). Any extractor must check `content-type: application/pdf` and treat HTML as
  an error. Reachability should be re-tested before design; I did not vary the user agent.
- **Digest-per-version is unproven.** Nothing live confirmed that introduced, engrossed and enrolled synopses differ;
  one mirrored committee print matched the final abstract. The IGA API's per-version payload is unseen (no key, spec
  gone).
- **The `"None"` string** (62 bills) will look like a real digest to a `z.string()` schema. Those bills each have only
  an introduced version; the PDFs likely carry a digest that the IGA JSON `latestVersion.digest` does not. Unverified.
- **Freshness lag:** the Open States abstract changes only when the IGA bill is rescraped (`updated_at` 2026-11-12 for
  HB 1001, whose last action is 2026-03-04). During the 2027 session an amended bill's abstract may lag the
  latest version; amendments do not bump `latest_action_date`.
- **Mirror provenance:** the only PDF text read came from a third-party S3 bucket, not iga.in.gov. Layout,
  encoding and whether PDFs are text-extractable on the official host remain to be re-checked.
- **PDF risks (all unverified for iga.in.gov):** the mirrored PDF is 4 MB (fonts embedded), hyphenation and line
  wraps inside the synopsis, `—` and curly quotes in text, "Reprinted"/"Updated ... DI n" headings that vary by
  stage, and resolutions (`HR`, `SR`, `HCR`, `SCR`, ...) with a different first-page form; `HR 1` style digests are short
  one-liners. The runtime has no PDF library installed; Ghostscript `txtwrite` worked locally.
- **Terms of use, robots.txt and rate limits for iga.in.gov are unknown.** Only the IGA API terms (email token) are
  documented; they were not readable today.
- **Docs drift:** the previous report said the CSV zip path was `in/2026/in_2026_*.csv`; today's zip uses
  `IN/2026/IN_2026_*.csv`. The existing bulk reader matches names by suffix (`bulk-csv-files.ts`); case-sensitivity of
  that match was not checked.
- **Cost of the PDF path** is dominated by response size, not request count.

## 5. Input for M2-11's design (options, not decisions)

1. **Source A, Open States abstract (one request in bulk, 871 of 935 real).** Needs a decision on the `"None"` value
   and the fact that it is latest-version-only. Fixtures available: HB 1001, SB 2, SB 40, HB 1088 JSON above.
2. **Source B, IGA keyed API** for per-version digest and `Effective`/`Citations Affected`: needs a token request and
   terms reading; payload unknown.
3. **Source C, version PDFs** for the 62 gaps and per-version digests: parser would read page 1 only, anchored on
   `DIGEST OF` and `Synopsis:` and `Effective:`; reachability to be re-verified; a PDF text tool would be a new
   dependency.
4. **QA coverage check candidates:** bills with no abstract, bills whose abstract is `None` or shorter than N
   characters, resolutions vs bills, abstracts unchanged after a new version appeared, HTML returned for a PDF URL.
5. **Contradiction with the plan:** M2-11 assumes digests are fetched per bill version; the only verified source
   today is one per bill.
