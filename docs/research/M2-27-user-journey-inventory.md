# M2-27 research: inventory of everything a resident can do or see

Date: 2026-12-28. Card: `kanban/cards/M2-27-user-journey-acceptance-runbook.md` (depends on M2-10).

## How each fact was verified

| Tag | Meaning |
|---|---|
| [code] | Read in the source at the cited `file:line` (main checkout, 2026-12-28). Not executed. |
| [db] | SELECT on the local dev database `justus` (`docker exec just_us_postgres psql`, session `default_transaction_read_only=on`). Latest successful ingest there: 2026-12-21T16:36Z. |
| [dist] | Read from the existing build `packages/web/dist/client` (directory dated 2026-12-22). No new build was run. |
| [card] | Recorded observation in a kanban card log; not repeated today. |
| [docs] | Existing research/design document. |
| [inferred] | Reasoned from code or web standards; not observed. |

No request was made to the Census, Open States, Congress.gov or the site. No test suite was run.
One environment change: the `just_us_postgres` container was stopped (exit 255), so it was started with
`docker start`; no data was written.

`P` = `packages/web/src`.

## Summary

- 13 files under `P/pages`; one is on-demand (`lookup/results.astro`), the rest are prerendered. [code]
- Caddy answers several things before the app does: redirects, TRACE/TRACK 405, query on results 303, 404, a restart 503 page. The app's trailing-slash guard is not what a visitor to production meets. [code]
- Lookup rate limit: burst 10, then 1 per minute, so the 429 text can only ever say "about a minute". [code][inferred]
- The Census 2020 fallback has no known public-building address that triggers it. [docs]
- Wrong ZIP (`46201` for the Statehouse) and ambiguity (`200 W Washington St, IN`, 50 matches) were observed live by M1-07 research and are usable runbook inputs. [docs]
- Much resident-facing text is literal markup, not constants (header, footer, 404, legislator headings, table headers, Caddy 503, Astro 403). AC2 covers only the constants. [code]
- No card has a recorded screen-reader pass; only the planned checklists exist, and four cards still owe VoiceOver. [card]
- `a11y-browser` in `just check` does not check any lookup result state (needs `--lookup-origin`). [code]
- Sent-form origin check: browsers without `Sec-Fetch-Site` would send `Origin: null` under `Referrer-Policy: no-referrer` and get a 403. [inferred, unverified]
- M2-25 will change two privacy statements: `methodology-copy.ts:77-78` and `:216-218`. [card]
- Staging sends `X-Robots-Tag: noindex, nofollow`; the card log says just-us.fyi was served that way with `JUST_US_ENVIRONMENT=staging` default. [code][card]
- Page status depends on the build date; on 2027-01-03 the 120th Congress convenes. [code]
- Dev data is older and smaller than the site: the card log reports 6,844 pages and a 2027 Indiana session on staging. [card]

## 1. Routes

All under `P/pages`. [code]; example pages checked to exist in [dist].

| File | URL | Renders |
|---|---|---|
| `index.astro:17-32` | `/` | intro, link to `/legislators`, plain-HTML lookup form (no script), freshness footer |
| `lookup.astro` | `/lookup` | intro, form hydrated `client:idle` |
| `lookup/results.astro` | `/lookup/results` (POST) | resolved, miss or problem page; `robots=noindex` (:42) |
| `legislators/index.astro` | `/legislators` | every legislator by chamber, former members last |
| `legislators/[slug].astro` | `/legislators/<slug>` | one per `legislators` row (198 in dev [db]) |
| `bills/[jurisdiction]/[session]/[type]/[number].astro` | `/bills/<us or in>/<session>/<type>/<n>` | one per bill (3,928 in dev) |
| `votes/[...vote].astro` | `/votes/us/<congress>/<session>/<chamber>/<n>`, `/votes/in/<session>/<chamber>/<n or h-16hex>` | one per live roll call (2,280 in dev) |
| `methodology.astro` | `/methodology` | 7 sections |
| `methodology/[slug].astro` | `/methodology/contributor-license-agreement`, `/methodology/trademark-policy` | policy documents |
| `404.astro` | `404.html` | not-found page |
| `robots.txt.ts` | `/robots.txt` | |
| `sitemap.xml.ts` | `/sitemap.xml` | index |
| `sitemap-[group].xml.ts` | `/sitemap-{pages,legislators,bills,votes}.xml` | |

### Example URLs [db][dist]

| Kind | Path | Note |
|---|---|---|
| US House | `/legislators/andre-carson` | 931 sponsorships, 676 votes |
| US Senate | `/legislators/todd-young` (also `jim-banks`) | 316 / 915 |
| State senate | `/legislators/aaron-freeman` | 68 / 301 |
| State house | `/legislators/alaina-shonkwiler` | 19 / 388 |
| Chamber mover | `/legislators/michelle-davis` | House to 2026-11-03, Senate from 2026-11-04 |
| Former | `/legislators/travis-holdman` | ended 2026-11-03 (36 former in dev) |
| Serving, no votes | `/legislators/allissa-impink` | the Statehouse's state senator |
| No seat on record | `/legislators/andy-zay` | the only one |
| Federal bill with CRS | `/bills/us/119/hr/1` | 4 summaries, so "3 other summaries"; 47 roll calls |
| Federal bill, no CRS | `/bills/us/119/hres/436` | 4 roll calls |
| Federal bill, no versions, no actions | `/bills/us/119/hr/10401` | |
| Indiana bill with digest | `/bills/in/2026/hb/1001` (many sponsors: `hb/1002`) | |
| Indiana bill, no digest | `/bills/in/2026/hb/1436` | vehicle bill; no sponsors, no votes |
| House roll call | `/votes/us/119/2/house/100` | On Motion to Recommit, Failed |
| Senate nomination, no bill | `/votes/us/119/2/senate/256` | |
| Senate cloture, no bill | `/votes/us/119/2/senate/255` | |
| En bloc (107 documents) | `/votes/us/119/1/senate/547` (cloture: `546`) | |
| Vote with no bill or nomination | `/votes/us/119/2/house/106` | On Motion to Adjourn |
| Amendment vote | `/votes/us/119/2/senate/245` | S.Amdt. 6828 |
| Vice President tie-break | `/votes/us/119/1/senate/226` | |
| Speaker election (names, no yes/no) | `/votes/us/119/1/house/2` | |
| Indiana floor vote, House | `/votes/in/2026/house/402` | 100 positions, all linked |
| Indiana floor vote, Senate | `/votes/in/2026/senate/308` | 50 positions |

Not present in dev, so not hand-testable there: a vacant seat, a federal bill with sponsor details pending, an
Indiana vote without a roll-call number (`h-` URL), a vote with no positions, a printed (unlinked) voter name (none
seen in the built Indiana vote pages), a future-start legislator, an empty database. [db][dist]

Also reachable: `/<page>/index.html` and `/404.html` answer 200 through `try_files {path}` (`deploy/caddy/Caddyfile:115`). [inferred]

## 2. Address lookup

### Form

`P/components/lookup/lookup-form-validation.ts:29-39` [code]

| Constant | Text |
|---|---|
| `label` :29 | `Your street address, city, and ZIP code` |
| `hint` :30 | `For example: 200 W Washington St, Indianapolis, IN 46204` |
| `submit` :31 | `Find my legislators` |
| `pending` :32 (JS only) | `Looking up your districts. This usually takes a few seconds.` |
| `errorSummaryTitle` :33 | `There is a problem` |
| `errorPrefix` :34 | `Error:` |
| `problems.empty` :36 | `Enter your street address, city, and ZIP code.` |
| `problems['too-long']` :38 | `That address is longer than 100 characters, the most the Census accepts. Try leaving out an apartment or suite number.` |

- The input has `required` and no `maxlength` (`lookup-form.vue:119-128`). Whitespace is collapsed before the 100-character limit (:48-53).
- JS on (`/lookup`, miss and problem pages): client validation, error summary takes focus, nothing is sent (`lookup-form.vue:60-74`).
- JS off, and the home form always: empty field shows the browser's own `required` bubble (no site copy); spaces only or 101+ characters reach the server and return 422.

`lookup-copy.ts` `formPage.title` :33 `Find your legislators`; `formPage.intro` :35 `We send your address to the U.S. Census Bureau to find your districts. We do not save it.` (the privacy promise on `/` and `/lookup`); `site.description` :30.

### Outcomes

Order of checks: `server/lookup/handle-lookup-request.ts:52-120`. Status map: `lookup-response.ts:62-99`. Every page response has `Cache-Control: no-store` and `X-Robots-Tag: noindex` (:31-34). [code]

| Outcome | Status | Title (`lookup-copy.ts`) | Body | By hand? |
|---|---|---|---|---|
| resolved | 200 | `Your legislators` :41 | below | yes |
| no-match | 200 | `We could not find that address` :68 | guidance below | yes: fixture address |
| ambiguous | 200 | `That address matches more than one place` :69 | :74-75 | yes: `200 W Washington St, IN` |
| outside-indiana | 200 | `That address is outside Indiana` :70 | :76 | needs an out-of-state public address (unverified) |
| layer-missing | 200 | `We could not find your districts` :71 | :79-80 | no |
| placeholder-district | 200 | same :72 | :77-78 | no (point on water) |
| invalid-address | 422 | `Error: Check your address` :86 (h1 drops `Error:`, `lookup-view-model.ts:97-100`) | field error, form again | yes |
| malformed-form (field over 1,000 chars, repeated field, file, unparsable body) | 422 | `Error: We could not read the form` :87 | :99, form again | yes: paste 1,001+ characters with JS off |
| body-too-large (over 16 KiB) | 413 | `Use the lookup form` :88 | :100 + link `Go to the lookup form` :101 | with devtools/curl (or a huge paste, JS off) |
| unsupported-content-type | 415 | :89 | :100-101 | curl only |
| method-not-allowed (PUT etc.) | 405, `Allow: POST` | :90 | :100-101 | curl only |
| rate-limited | 429 + `Retry-After` | `Too many lookups` :91 | :102-103 | yes: 11 quick lookups |
| busy (8 in flight) | 503, `Retry-After: 30` | `The lookup is busy` :92 | :104 | no |
| census-unavailable / deadline 15 s | 503, `Retry-After: 120` | `The Census address service is not responding` :93 | :105-106 | no |
| client-gone | 503 (nobody receives it) | :94 | same | no |
| census-contract-violation | 502 | `Something went wrong` :95 | :107-108 | no |
| district-reference, failed | 500 | :96-97 | :107-108 | no |
| GET/HEAD | 303 `/lookup` | none | none | yes |
| any query string | 303 `/lookup` (Caddy, `Caddyfile:81-85`; app, handler :58) | none | none | yes |

Settings: `lookup-settings.ts:8-21`. Invalid input costs no rate-limit token; busy does (handler :85-99). The limit is per IPv4 address or IPv6 /64 (`client-network.ts:57-81`), in memory. [code]

Outcomes outside the handler, with no copy constant:

- Cross-site POST: 403 `Cross-site POST form submissions are forbidden` (Astro, `node_modules/astro/dist/core/app/origin-check.js`). The check reads `Sec-Fetch-Site` first and allows `same-origin`/`none`; without that header it compares `Origin`, and allows a missing one. Tested for a forged cross-site post (`lookup-route.adversarial.integration.test.ts:404-413`). [code] A form navigation from a `no-referrer` page carries `Origin: null` per the Fetch standard, so a browser that omits `Sec-Fetch-Site` (for example Safari before 16.4) would be refused. No test or observation found for `Origin: null`. [inferred]
- Web process down: Caddy 503, `Retry-After: 60`, title and h1 `Address lookup is restarting`, `Please try again in a minute. Every legislator, bill and vote page still works.`, link `Back to the address form` (`Caddyfile:124-127`). Observed as S11 [card].

### Resolved page

`components/lookup/lookup-resolved.astro:22-72`, copy `lookup-copy.ts:40-65`. [code]

- `matchedLead` :42 `The address the Census Bureau matched:` then the Census's normalised address (not what was typed).
- `addressList.current` :44 `The Census Bureau found it in its current address list.` / `census2020` :45 `The Census Bureau found it in its 2020 Census address list.`
- Fallback only, `fallbackNote` :48 `The Census Bureau's current address list did not include this address, so we found it in its 2020 Census address list. Your districts come from the current district maps.`
- ZIP changed only, `zipNotice` :50 `The ZIP code in this match is different from the one you entered. Check that this is your address.` Shown only if a ZIP was typed and differs (`geo/src/lookup/zip-correction.ts:38-48`). Other silent corrections (typos, dropped directionals) get no notice.
- `notYourAddress` :51 `Not your address? Look up another address.`; `asOf` :52 `Legislators serving on <date>.`
- h2 `In Congress` :54, `In the Indiana General Assembly` :55. Offices :58-61. Each holder: linked name, `office, district name`, party.
- Vacancy :63 `We have no one on record for this seat today.`
- `anotherAddress` :64 `Look up another address`. Only this result page has the freshness footer line.

"Matching-address list" means the sentence naming which Census list matched. Candidate addresses are never listed. [code]

Statehouse expected result [db][docs]: `200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204`; André Carson; Jim Banks and Todd Young; Allissa Impink (IN-SD-46); Justin Moed (IN-HD-97).

### Miss pages

- No-match text comes from `geo/src/lookup/no-match-guidance.ts:49-61`: `The Census Geocoder found no match for that address in its current or 2020 Census address lists.` / `Two things usually help:` / two numbered steps (:56-57) / `PO boxes do not match; use the street address.`
- Other misses: `lookup-copy.ts:74-80`; after a 2020 match, :81 `This match came from the 2020 Census address list.`
- Every miss then shows h2 `Try another address` :82 and the form. The typed input is never echoed.

## 3. Legislator pages

Copy `server/legislator-copy.ts`; model `server/legislator-page-model.ts`; template `components/legislator/legislator-profile.astro`. [code]

| Part | Content |
|---|---|
| Status sentence (model :248-271) | serving `X is <a/the> <office> <seat>.`; incoming `X becomes … on <date>.`; former `X was … until <date>.`; none `X is not in office now. Our records do not show which seat they held.` (copy :201) |
| `Details` (:23, literal) | `Office`, `District`, `Party` (missing: `Not in our records`, copy :75) plus `In this seat since` / `Takes this seat on` / `In this seat until` (model :332-345); no-seat shows `Party` only. `Official website:` (:38, literal) with `<name>'s official website (host)` |
| Seat note | serving only, `SEAT_DATE_NOTE` :198-199 `This is the earliest date our records show them holding this seat without a break. They may have served longer.` Chaining rule: `server/seat-held-since.ts:33-53` |
| `Bills` (:50) | intro :221; federal groups `Sponsored`, `Cosponsored`; Indiana `Authored`, `Coauthored`, `Sponsored`, `Cosponsored`, each with explanation (:88-128), empty groups kept |
| Counts | `None in our records.` :154; `Listed as <role> on N bill(s):`; over 10: `… The 10 most recent:` :158 |
| Item | identifier link, `: title`, session name, `<verb> <date>` or `Introduced <date>` |
| `Recent votes` (:56) | intro :230-236; table caption :244-248; columns `Roll call`, `Date`, `Their vote` (`recent-votes-table.astro:22-24`); max 20 |
| Vote row | label (bill id and title, or description cut at 240 chars, or question); detail `Vote in the <chamber>.` (movers) + question + `Result: …`; positions `Yes`, `No`, `Present`, `Did not vote`, `Excused`, `Other: <raw>` |
| Empty votes | :254-255 `We have no recorded votes for <name> yet.` (no `yet` for former or no-seat) |
| `Where this comes from` (:68) | sources sentence :206-212 (federal / state), `If something here looks wrong, the official website above is the authority.` :204-205 (printed even when there is no website [inferred]) |

Limits: 10 per role, 20 votes (`read-models/legislator-page-limits.ts:9-12`). There is no "show more" or paging.

Index `/legislators` (`server/legislator-index/legislator-index-copy.ts`): title :9 `Indiana legislators`, intro :16-17, lookup prompt :20-24, nav label :27 `Chambers on this page`, groups U.S. Senate, U.S. House, Indiana Senate, Indiana House, `Former members` :30 with intro :33-34, counts `N members.` :45, empty :37, row details :40-77.

## 4. Bill and vote pages

### Bill page (copy `server/bill-page/bill-page-copy.ts`) [code]

h1 is the identifier; then title, `Official title:` (:26, only when different), context line (:119-127) and `Official page on <host>` (:114-116).

| Section (:7-14) | Content | Empty state |
|---|---|---|
| `Where it stands` | `Latest action (date): text` :27 | `No actions recorded yet.` :28 |
| `Official summary` | lead :30-31 (CRS) or :32-33 (LSA), quoted body, caption :67-70 / :86-88, other summaries :73-83 | federal :34-35, Indiana :36-37 |
| `Sponsors` | federal: `Sponsor`, `Cosponsors` (count), `Cosponsors from Indiana` :39-42; Indiana: `Authors`, `Coauthors`, `Sponsors in the second chamber`, `Cosponsors in the second chamber` (`bill-vocabulary.ts:164-169`); notes `joined …`, `withdrew on …` :96-103 | `No cosponsors.` :41, `Sponsor details not loaded yet.` :43, `No authors are listed for this bill yet.` :44 |
| `Floor votes` | caption :46; columns `Date`, `Chamber`, `Vote on`, `Result`, `Count` :49-55; tally :140-154 | :47, Indiana adds :48 `Committee votes and voice votes are not recorded here.` |
| `Bill text` | versions oldest first, `(latest version)`, `Read “<name>” (web page or PDF)` :106-111 | :57, per version :58 |
| `History` | caption :61; `Date`, `Chamber`, `Action` :62; `—` = `Not listed` :63 | :28 |

Official summary attribution and the no-summary text:

- `This summary was written by the Congressional Research Service, part of the Library of Congress. We show it word for word.` (:30-31)
- `This digest was written by the Legislative Services Agency, which works for the Indiana General Assembly. We show it word for word.` (:32-33)
- `There is no official summary of this bill yet. The Congressional Research Service writes summaries of many federal bills, and a summary can take weeks or months to appear. You can read the bill itself under “Bill text” below.` (:35)
- `There is no official digest of this bill yet. Indiana’s Legislative Services Agency usually publishes a digest when a bill is printed. You can read the bill itself under “Bill text” below.` (:37)

Neutrality as implemented: copy describes and never judges (`bill-page-copy.ts:1-5`, `legislator-copy.ts:1-5`, `lookup-copy.ts:1-6`); only `crs`/`lsa` summaries with null model and prompt version can render, else the build fails (`official-summary.ts:54-95`); results and positions are words, never colour; source text is shown verbatim. Source titles and questions are not the site's words and may carry advocacy (e.g. a bill's own short title).

### Vote page [code]

Order (`components/vote/vote-page-body.astro:20-36`): h1 (`vote-heading.ts:116-125`), facts `Chamber`, `Date` (with `Eastern time` when a time is stored), `Roll call`, `Kind of vote` (`vote-page-model.ts:58-72`, `vote-labels.ts:41-49`); `What was voted on`; `Result`; positions; en bloc list; `Official record`.

| Part | Text | Source |
|---|---|---|
| Subject | `This vote was on` [amendment X to] bill; nomination title; `N nominations, voted on together. The full list is below.`; `This roll call was not on a bill or a nomination.` | `vote-heading.ts:59-62, 258-286` |
| En bloc list | `All N nominations in this vote` | :296 |
| Result | `Result: …`; totals; `Members voted by naming a candidate, so there is no yes or no count.`; `Majority required: …`; tie-break sentence; `These totals count the whole <chamber>.` | `vote-totals.ts:34-41, 126-134, 152` |
| Positions | h2 `How Indiana's members voted` / `How each member voted`; columns `Name`, `Vote`, `Party`, `District` (none for US Senate; `Dist.` at narrow width); `Not on record` | `vote-positions.ts:21-30, 65-72` |
| Scope note, empty, printed names | :232-236, :69, :70-71 | `vote-positions.ts` |
| Official record | Clerk / Senate / Indiana General Assembly PDF / `Official record`; `Source: …` | `official-record-link.ts:17-29` |
| No roll-call number | `No roll call number in the official record` | `vote-page-model.ts:71` |

## 5. Methodology, CLA, trademark

- `/methodology` (`server/methodology/methodology-copy.ts:117-297`): `What this site shows`, `Summaries are official text only`, `How often the data updates`, `What happens to an address you enter`, `Accuracy and how to report an error`, `Open source and license`, `Who runs this site`; in-page nav `Sections on this page`. [code]
- E-mail and reply time: `:247-251` `If something looks wrong, please tell us. Include the web address of the page and what looks wrong. Email: <address>. We aim to reply within two weeks.` Address and aim: `site-operator.ts:12, 18` (address not repeated here). [code]
- **Flag (M2-25):** `NO_COOKIES_SENTENCE` `:77-78` `The site uses no cookies, no ads, no analytics, and no outside scripts or fonts.` (printed :220 with `Every page works without JavaScript.`), and `:216-218` `Apart from lookups, our web server does not log visits. It does not record IP addresses or which pages people view.` [code][card]
- `:266` publication state: the code is "not published yet" while `REPOSITORY_URL` is null (:38).
- Update claims (:183) match the timers: federal hourly, Indiana daily 06:30, full Sunday, release at least daily 04:00 (`deploy/systemd/*.timer`). [code]
- CLA sections (`contributor-license-agreement-copy.ts:36-134`): Words used here; You keep your copyright; Copyright license; Patent license; What you promise; No support, and "as is"; How to agree. Trademark (`trademark-policy-copy.ts:33-102`): Who owns the name; Anyone may fork the code; When a copy may use the name; Otherwise, use a different name; Attribution is always allowed; Asking about an exception. [code]

## 6. Site-wide

### HTTP behaviour (`deploy/caddy/Caddyfile`) [code]; [card] where noted

| Journey | Behaviour |
|---|---|
| unknown path | 404 with `404.html` (:119-123). h1 `We could not find that page`, `The address may be mistyped, or the page may have moved.`, `Go to the home page`, document title `Page not found \| just us` (`404.astro:11-17`, literals). S3 passed [card] |
| trailing slash | 308 to slashless, query dropped (:96-99). Includes `/lookup/results/` in production. S2 passed [card] |
| `www.` | 308 to apex, query dropped (:72-78). Confirmed on staging [card] |
| `http://` | Caddy automatic HTTPS redirect (no directive in the file) [docs: caddyserver.com/docs/automatic-https]; not observed |
| TRACE/TRACK | 405 (:63-64) |
| query on `/lookup/results` | 303 `/lookup` (:81-85). S4 passed [card] |
| staging | `X-Robots-Tag: noindex, nofollow` on responses (:58-59) |
| caching | pages `no-cache`; `/_astro/*` one year immutable (:110-113) |

robots.txt [dist, built with no `SITE_ORIGIN`, hence the placeholder host; the site uses its own origin]:

```
User-agent: *
Disallow: /lookup/results

Sitemap: https://example.invalid/sitemap.xml
```

```xml
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<sitemap><loc>https://example.invalid/sitemap-pages.xml</loc><lastmod>2026-12-21T16:36:11.451Z</lastmod></sitemap>
```

`sitemap-pages.xml` lists `/`, `/lookup`, `/legislators`, `/methodology` and the two policy pages (`server/sitemap/sitemap-paths.ts:26-33`). robots.txt allows crawling on staging; only the header blocks indexing.

### Headers visible in devtools (`Caddyfile:44-53`)

`Strict-Transport-Security: max-age=86400` (from `HSTS_MAX_AGE`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'`, `Permissions-Policy: geolocation=(), camera=(), microphone=(), payment=(), usb=(), browsing-topics=()`, `Cross-Origin-Opener-Policy: same-origin`, no `Server`. Each page also has a `<meta>` CSP with `script-src 'self'` plus hashes (`astro.config.ts:88-93`) [dist]. S5 passed [card].

### Cookies and outside requests

- No-cookie tests: `lookup-route.integration.test.ts:262, 381, 391, 537` (built server, every response), `server/lookup/lookup-response.test.ts:38`, `build.integration.test.ts:137` (no `http-equiv` set-cookie), `methodology-claims.adversarial.test.ts:174`. `astro.config.ts:96` sets `session: false`. None of these exercises Caddy. [code]
- Every asset is same-origin under `/_astro/`: `base-layout.*.css`; `atkinson-hyperlegible-next-latin-wght-normal.*.woff2` (latin-ext only when a page needs it); on pages with the hydrated form `lookup-form.*.js`, `client.*.js`, `runtime-dom.esm-bundler.*.js`. [dist] Enforced by `scripts/audit-dist.ts:139-212`.
- There is no favicon link or `public/` directory, so a browser's `/favicon.ico` request gets the 404 page. [dist][inferred]
- External links (Congress.gov, senate.gov, iga.in.gov, Open States, Census, gnu.org, official websites) are only followed on click.

### Structure and accessibility basics [code]

- Skip link `Skip to main content`, first tab stop (`layouts/base-layout.astro:41-44`; `global.css:76-86`); `<main id="main-content" tabindex="-1">` (:46); one h1; header with `nav aria-label="Primary"`: `Home`, `Find your legislators`, `All legislators`, plus the `just us` home link (`site-header.astro:13-23`).
- Footer: `Data last updated <date>.` or `We have not loaded any data yet.` (`data-freshness.astro:17-24`); `We describe what legislators did using official records. Read how this site works.` (`site-footer.astro:22`). Miss and problem pages have no freshness line.
- Focus: 3 px ring, 2 px offset (`global.css:70-73`). Body 18 px, links underlined. Dark mode follows the OS. Reduced motion :231-244. Print :246-297 (nav and forms hidden, link URLs printed, headers repeat). Narrow vote table :196-228.
- Target size has no site CSS rule of its own; it is checked by axe `wcag22aa`.

### What the automated checks cover

| Check | Covers | Does not cover |
|---|---|---|
| `web-check`: astro check + vue-tsc (`justfile:253-254`) | template types | behaviour |
| `validate-html.ts` | every page, html-validate recommended + document; `valid-autocomplete` off | on-demand pages |
| `audit-dist.ts` | no script on static types; internal links and fragments; `lang="en"`; one `<main>`, one h1; skip link first; a reduced-motion rule exists; same-origin scripts, styles, fonts; no server code in bundles | external links, visual layout |
| `check-sitemap.ts` | sitemap and robots against built pages | live origin |
| `check-page-weight.ts` | budgets per type (`server/page-types.ts:41-101`) | real load time |
| `check-placeholders.ts` | no `PLACEHOLDER:` | |
| `a11y-browser.ts` (in `check`) | first and largest page per type, every policy page: axe (wcag2a to 22aa, best-practice) light and dark, includes contrast and target size; no horizontal scroll at 320 px; no running animation under reduced motion | keyboard order, focus visibility, screen reader, print, real 400% zoom, phones, Safari/Firefox |
| `a11y-browser --lookup-origin` (manual, not in `check`) | resolved, no-match (JS on/off), invalid (JS off), focus on empty submit, pending announcement | 429, 503, ambiguous |
| vitest `*.a11y.test.ts`, `design/contrast.test.ts`, `styles/print-colours.test.ts`, `testing/table-reflow*` | axe in jsdom, token contrast including focus ring, print colours, vote table names at 320 px | |

### Screen-reader pass format

No example of a recorded pass exists. `## Review` is empty on the cards checked (e.g. M2-09), and M2-06, M2-07, M2-08, M2-09 logs all say VoiceOver is still owed. The planned scripts are [docs]:

- `docs/design/M2-06-legislator-page.md:698`: VoiceOver + Safari; rotor headings, table by row and column, link list, how "just us" is read; 400% zoom, print preview, keyboard only.
- `docs/design/M2-07-bill-page.md:644`: headings rotor, table navigation, blockquote and caption, unambiguous links.
- `docs/design/M2-08-vote-page.md:545-570`: eight numbered steps (Tables rotor, enter, across, down, read row and column, links, leave, federal scope note).
- `docs/design/M2-09-address-lookup.md:674`: empty submit with JS on and off, no-match, resolved result, 400% zoom, keyboard only.

`.claude/agents/reviewer.md` defines no screen-reader record format.

## 7. Test addresses

No real residential address belongs in the runbook. In the repo (`packages/geo/src/testing/geocoder-fixture-addresses.ts`; expected results recorded live 2026-09-27 per the file header) [code]:

| Address | What it is | Expected |
|---|---|---|
| `200 W Washington St, Indianapolis, IN 46204` :44 | Indiana Statehouse | CD 7, SD 46, HD 97 |
| `101 W Ohio St, Indianapolis, IN 46204` :62 | public/commercial building | CD 7, SD 46, HD 97 |
| `715 S Calhoun St, Fort Wayne, IN 46802` :83 | Allen County Courthouse | CD 3, SD 16, HD 82 (Stutzman, Busch, Miller [db]) |
| `20 E Main St, Nashville, IN 47448` :104 | Brown County Courthouse | CD 9, SD 44, HD 62 |
| `1 Nonexistent Fixture Way, Indianapolis, IN 46204` :125 | invented | no match in both lists |
| `1 Nonexistent Fixture Way, Nowhere, IN 46999` (`deploy/bin/just-us-smoke:23`) | invented | no match |

Other public-building inputs:

- `200 W Washington St, Indianapolis, IN 46201`: wrong ZIP, matched as 46204 (ZIP notice). [docs: `census-geocoder-and-indiana-context.md:155`, live in that research]
- `200 W Washington St, IN`: 50 matches (ambiguous). [docs: same file :151]
- `W Washington St & N Capitol Ave, Indianapolis, IN 46204`: intersection in the guidance text, matched live 2026-10-02 (`no-match-guidance.ts:14-16`).
- A public library (e.g. Indianapolis Central Library, 40 E St Clair St, Indianapolis, IN 46204) and an out-of-state public building (e.g. Ohio Statehouse, 1 Capitol Square, Columbus, OH 43215): from general knowledge, **not verified** against the Census.

These are public buildings, not homes. Census results can change when the benchmark is refreshed.

## Gaps and risks

1. Text with no copy constant (AC2 cannot pin it from the three named sources): 404 page; header nav and skip link; footer sentence and freshness line; home page paragraphs (`index.astro:23-26`); legislator h2s, `Official website:` and vote table headers; Caddy 503 page; Astro 403; browser's `required` bubble. Some have tests (404 h1 in `build.integration.test.ts`, 503 page in `tools/deploy/caddyfile.container.test.ts`, `Where this comes from` in `legislator.a11y.test.ts`). Bill, vote, index copy live in files the card does not name (`bill-page-copy.ts`, `vote-*.ts`, `legislator-index-copy.ts`, `no-match-guidance.ts`, `lookup-form-validation.ts`).
2. No test found for: `Origin: null` / missing `Sec-Fetch-Site` behind `no-referrer`; `/favicon.ico`; `http` to `https`; a real browser against Caddy's headers (cookies, CSP with the island).
3. Not reproducible by hand without breaking something or special data: census2020 fallback (and its two notes), layer-missing, placeholder-district, busy, census-unavailable, 500/502, restart page, vacancy, pending sponsor, `h-` vote URL, printed voter name, empty database. AC1 asks for a step per outcome.
4. 415, 405 and 413 need curl or edited devtools requests, not just browser, phone and screen reader.
5. Rate-limit step spends the tester's quota for about 10 minutes and affects everyone on the same network.
6. Time drift: statuses, `Legislators serving on`, freshness and example pages change with the date and ingest; the 2027 session and 120th Congress will add pages. Dev examples were not checked on the live site.
7. Privacy copy changes with M2-25, so quotes pinned now will fail then by design.
