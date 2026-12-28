# M2-27 design: user-journey acceptance runbook and its drift test

Card: `kanban/cards/M2-27-user-journey-acceptance-runbook.md`. Facts: `docs/research/M2-27-user-journey-inventory.md`
(cited as R§n). House style: `docs/research/ec2-staging-runbook.md` §5.

## 1. Context and scope

**Delivers.** `docs/runbooks/user-journey-acceptance.md`, which a person follows against the live site with a browser, a
phone and a screen reader; and a unit test that fails when a quoted sentence, a route, a lookup outcome, an owner card
or a step list in it no longer matches the repository.

**Acceptance criteria as designed against** (the orchestrator relaxed AC1 and AC2; the card text should be amended):

- **AC1.** Every route file and every lookup outcome has a hand step, a curl recipe, or a "verified by test only"
  entry naming the test file.
- **AC2.** Every expected text of ours is quoted from its source file, constant or literal markup, and the test pins
  each quote to the file it came from.
- **AC3.** An accessibility section per page type with the WCAG 2.2 AA checks reviewers record.
- **Wording.** "Fallback with the matching-address list" means: the page names which Census address list matched.
  Candidate addresses are never listed.

**Non-goals.** Automating the journeys; running the runbook (the first run happens after merge); fixing defects it
finds; changing any site copy or template; the lookup-result browser check (follow-up card, §4.4); pinning data
(names, counts, dates), which changes with every ingest.

### Schema changes

None. No new dependency.

## 2. Module layout

| File | Purpose |
|---|---|
| `docs/runbooks/user-journey-acceptance.md` | the runbook (§4) |
| `packages/web/src/testing/runbook-document.ts` | pure parser: Markdown to steps, quotes, coverage rows, checklist and results ids |
| `packages/web/src/testing/runbook-document.test.ts` | parser tests on small inline documents |
| `packages/web/src/testing/quote-in-source.ts` | pure matcher: does this source file contain this quote |
| `packages/web/src/testing/quote-in-source.test.ts` | matcher tests |
| `packages/web/src/user-journey-runbook.test.ts` | the drift test: reads the real runbook and the files it cites |

`packages/web`, not `tools/`: the test imports `LOOKUP_COPY` and `CORRECTIONS_EMAIL_ADDRESS`, and the fast `web` Vitest
project already compiles them. It reads repository files but uses no network, database or build, as
`no-raw-html.test.ts` and `templates-covered.test.ts` already do. The client/mapper/loader layering does not apply.

## 3. Public interfaces

### 3.1 Expect-block syntax

A fenced block whose info string is exactly `expect`. The first line names one source; each `- ` line starts a quote;
any other non-blank line continues the quote above it, so long sentences can wrap.

````markdown
```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- Your legislators
- Legislators serving on <date>.
- The ZIP code in this match is different from the one you entered.
  Check that this is your address.
```
````

| Rule | Meaning |
|---|---|
| `source: <path>` | relative to the repository root, no `..`, must exist; one per block, so a step quoting two files has two blocks |
| plain quote | the **whole** text run in the source, after whitespace is collapsed: it must start and end at a string quote, a backtick, a tag or a template brace |
| `<date>`, `<name>` | a value the page fills in; matches exactly one `${…}` in the source |
| leading or trailing `…` | the source text continues there; the quote is only part of the run |

Whole-run matching goes one step beyond "occurs in the file": without it, `Too many lookups` still passes after the
title becomes `Too many lookups today`. Whole-line comments are removed from the source first. This matters because
`no-match-guidance.ts` and `bill-page-copy.ts` repeat their sentences in doc comments, which would keep a changed
sentence passing.

Text that is not ours to pin (names, dates, Census output, a browser's own message) goes in ordinary prose under
**Expect**, marked "data, may differ".

### 3.2 Step syntax

```markdown
### 2.3 A wrong ZIP code

- **Do:** …
- **Expect:** …            (followed by zero or more expect blocks)
- **Record:** …
- **Owner:** M2-09
```

Ids are `<section>.<number>`. All four labels are required on every step. `Owner` holds one or more card ids.

### 3.3 Types and functions

```ts
// runbook-document.ts
export interface RunbookQuote {
  readonly sourcePath: string;
  readonly text: string;
  /** 1-based line in the runbook, for failure messages. */
  readonly line: number;
}

export interface RunbookStep {
  readonly id: string;
  readonly title: string;
  readonly line: number;
  readonly ownerCardIds: readonly string[];
  readonly missingLabels: readonly StepLabel[];
}

export const STEP_LABELS = ['Do', 'Expect', 'Record', 'Owner'] as const;
export type StepLabel = (typeof STEP_LABELS)[number];

/** A row of a coverage table: a route file or an outcome, and what covers it. */
export interface CoverageRow {
  readonly key: string;
  readonly stepIds: readonly string[];
  readonly testFiles: readonly string[];
  /** Curl recipe ids in Appendix B ('B1'). */
  readonly recipeIds: readonly string[];
  readonly line: number;
}

export interface RunbookDocument {
  readonly steps: readonly RunbookStep[];
  readonly quotes: readonly RunbookQuote[];
  readonly routeCoverage: readonly CoverageRow[];
  readonly outcomeCoverage: readonly CoverageRow[];
  readonly recipeIds: readonly string[];
  readonly checklistStepIds: readonly string[];
  readonly resultsStepIds: readonly string[];
}

/** Throws Error naming the line on malformed syntax (§6). Pure. */
export function parseRunbookDocument(markdown: string): RunbookDocument;

// quote-in-source.ts
/** Drops whole-line comments: block, //, <!-- --> in .ts/.astro/.vue; # lines in any other file. Pure. */
export function removeWholeLineComments(source: string, sourcePath: string): string;

/** True when `source` (comments removed) holds the quote under the rules of §3.1. Pure. */
export function sourceContainsQuote(source: string, quoteText: string): boolean;
```

Matcher, prototyped against today's sources (§8.2):

```ts
const PLACEHOLDER = /<[a-z][a-z ]*>/;
const INTERPOLATION = '\\$\\{[^{}]*\\}';
const RUN_START = '(?:[\'"`>}]\\s?)';
const RUN_END = '(?:\\s?[\'"`<{])';
// Collapse whitespace in both; strip a leading/trailing '…' and drop that side's boundary;
// split on PLACEHOLDER, RegExp.escape each piece, join with INTERPOLATION, test once.
```

A limit, stated in the runbook's maintenance note: `sourceContainsQuote` proves the words are in the file, not that the
page shows them. The page tests own that.

## 4. The runbook: outline and content

### 4.1 Document outline

| Section | Steps |
|---|---|
| **Before you start** | purpose and time needed; privacy warning (§4.2); test addresses; build sha; how to record; when text differs |
| **0 Browsers to test** | 0.1 Browsers and devices; 0.2 Safari before 16.4 (iOS 15) |
| **1 Arriving** | 1.1 The home page; 1.2 A direct link or search result; 1.3 `www.` and `http://`; 1.4 A trailing slash; 1.5 A page that does not exist; 1.6 Header and footer links; 1.7 `robots.txt` and the sitemap |
| **2 Finding your legislators** | 2.1 The form; 2.2 A match; 2.3 A wrong ZIP code; 2.4 More than one match; 2.5 No match; 2.6 Outside Indiana; 2.7 An empty form; 2.8 An address that is too long; 2.9 Without JavaScript; 2.10 A form the site cannot read; 2.11 Opening the results address directly; 2.12 Too many lookups (do this last) |
| **3 Legislator pages** | 3.1 All legislators; 3.2 U.S. Representative; 3.3 U.S. Senator; 3.4 State Senator; 3.5 State Representative; 3.6 Someone who changed chambers; 3.7 A former member; 3.8 No votes yet; 3.9 No seat on record |
| **4 Bill pages** | 4.1 Federal, with an official summary; 4.2 Federal, without one; 4.3 Federal, no text or actions yet; 4.4 Indiana, with a digest; 4.5 Indiana, without one |
| **5 Vote pages** | 5.1 U.S. House; 5.2 U.S. Senate, no bill (nomination, cloture); 5.3 En bloc; 5.4 No bill or nomination; 5.5 Tie-break; 5.6 Speaker election; 5.7 Amendment; 5.8 Indiana House; 5.9 Indiana Senate |
| **6 How the site explains itself** | 6.1 Methodology; 6.2 Reading the "Data last updated" line; 6.3 Reporting a correction; 6.4 Contributor license agreement; 6.5 Trademark policy |
| **7 Accessibility, per page type** | the five checks defined once (§4.5), then 7.1 Home; 7.2 Lookup form; 7.3 Lookup results; 7.4 Legislators index; 7.5 Legislator; 7.6 Bill; 7.7 Vote; 7.8 Methodology and policy pages; 7.9 Not-found page; 7.10 Print |
| **8 What must not be possible** | 8.1 A cookie; 8.2 A request to another site; 8.3 An address in a web address; 8.4 A query carried through a redirect; 8.5 TRACE; 8.6 Staging in a search engine; 8.7 A lookup sent from another site |
| **Phone checklist** | one screen, about 15 lines |
| **Results template** | header, step rows, accessibility grid |
| **Appendix A** | Verified by test only |
| **Appendix B** | Curl recipes B1 405, B2 413, B3 415 |
| **Appendix C** | Coverage: routes, lookup outcomes |
| **Appendix D** | Known gaps |
| **Appendix E** | Keeping this document true (syntax of §3.1–3.2, what to do when the test fails) |

### 4.2 Before you start

- **Privacy warning, bold, first thing on the page:** "**Never type a real home address during a test, yours or anyone
  else's. Use only the test addresses below.**" Then the reason: each lookup sends the typed address to the U.S. Census
  Bureau's Geocoder, and on a shared or recorded screen everyone sees it. We do not save it, but we cannot take it back
  from the Census Bureau. Screenshots of a results page show only a test address if this rule is kept.
- **Test addresses.** All are public buildings or invented.

| Use | Address |
|---|---|
| match | `200 W Washington St, Indianapolis IN 46204` (Indiana Statehouse) |
| wrong ZIP | `200 W Washington St, Indianapolis IN 46201` |
| more than one match | `200 W Washington St, IN` |
| no match | `1 Nonexistent Fixture Way, Nowhere, IN 46999` |
| outside Indiana | `1 Capitol Square, Columbus, OH 43215` (Ohio Statehouse; not yet checked against the Census, R§7) |

- **Lookup allowance.** Ten lookups at once, then about one a minute, shared by everyone on the same connection. A
  group on one Wi-Fi network takes turns, or uses phone data. Seeing `Too many lookups` early is not a failure.
- **Build sha.** On the server, `sudo just-us-status` prints the current release; copy `gitRevision` (and `builtAt`).
  A tester without server access asks the operator. Without it a failure cannot be tied to a version.
- **When text differs.** The quotes match the repository, not necessarily the deployed build. Compare the sha before
  filing: a site one release behind is a deploy note, not a copy defect.
- **Data may differ.** Example pages were picked from a development database dated 2026-12-21. If one is missing on
  the site, use another of the same kind and record which. After 2027-01-03 (120th Congress) status sentences change.

### 4.3 Step catalogue

The implementer writes each step in the §3.2 form from this table. Quotes for each step are in §4.6. `P` pages are paths
on the site.

| Id | Do | Expect besides the quotes | Record | Owner |
|---|---|---|---|---|
| 0.1 | Run sections 1–6 in one desktop browser; repeat the phone checklist on an iPhone (Safari) and an Android phone (Chrome); spot-check 2.2 in Firefox and in Safari on a Mac | same words everywhere | browser and version per run | M2-04 |
| 0.2 | On iOS 15 or Safari before 16.4, submit the match address on `/lookup` | the results page, never a bare "forbidden" page. Explain why this is a separate step: these browsers do not send `Sec-Fetch-Site`, so the site relies on the `Origin` header (M2-30). No device: record "not tested" | device, version, page shown | M2-30 |
| 1.1 | Open `/` | one page heading, form, header, footer | pass/fail | M2-04, M2-09 |
| 1.2 | Paste `/legislators/andre-carson` in a new private window; if the site is indexed, also open it from a search result | the page itself, no interstitial or redirect | pass/fail | M2-06 |
| 1.3 | Open `http://` + host + `/legislators`, then `https://www.` + host + `/legislators` | address bar ends at `https://` + host + `/legislators` both times | final addresses | M2-22, M2-10 |
| 1.4 | Open `/legislators/` | slash is gone, page loads | final address | M2-10 |
| 1.5 | Open `/no-such-page` | not-found page with a working home link; devtools shows 404 | status | M2-04 |
| 1.6 | Click every header link, the site name and the footer link | each opens the page it names | any wrong target | M2-04, M2-15, M2-03 |
| 1.7 | Open `/robots.txt`, `/sitemap.xml` and each file it lists | `Disallow: /lookup/results`; every address uses this site's own host | wrong host, if any | M2-15 |
| 2.1 | Open `/lookup` | the privacy promise is above the field | pass/fail | M2-09 |
| 2.2 | Look up the match address | matched address in Census form; which Census list matched; five people under two headings, each linked, with office, district and party. Data, may differ: districts CD 7, SD 46, HD 97 | names shown, list named | M2-09 |
| 2.3 | Look up the wrong-ZIP address | same five people plus the boxed ZIP notice | pass/fail | M2-09 |
| 2.4 | Look up the ambiguous address | a count, no candidate addresses, the form again and empty | the count | M2-09 |
| 2.5 | Look up the no-match address | two numbered tips, the form again, the typed address nowhere on the page | pass/fail | M2-09 |
| 2.6 | Look up the out-of-state address | outside-Indiana page. If the Census gives another outcome, record it; the outcome is also in Appendix A | page shown | M2-09 |
| 2.7 | Submit `/lookup` empty, JavaScript on | error summary takes focus; its link moves to the field; no request in devtools | pass/fail | M2-09 |
| 2.8 | Submit 101 letters | the length message; no request | pass/fail | M2-09 |
| 2.9 | Turn JavaScript off. On `/` submit empty, then three spaces, then the match address | empty: the browser's own message (not ours); spaces: the error page with the form; match: same result as 2.2 | pass/fail each | M2-09 |
| 2.10 | JavaScript still off: paste 1,001 letters and submit | the "could not read" page with the form | pass/fail | M2-09 |
| 2.11 | Open `/lookup/results`, then `/lookup/results?x=1`, directly | both land on `/lookup` with nothing after it | final addresses | M2-09, M2-10 |
| 2.12 | Submit the no-match address until refused (11 quick tries); warn others on the network first | the "too many" page; after about a minute one more works | which try was refused | M2-09 |
| 3.1 | Open `/legislators` | groups in order U.S. Senate, U.S. House, Indiana Senate, Indiana House, former members; chamber links jump | counts per group | M2-15 |
| 3.2 | `/legislators/andre-carson` | sections in order Details, Bills, Recent votes, Where this comes from; at most 10 bills per role and 20 votes; follow one bill, one vote, the official website | broken links | M2-06 |
| 3.3 | `/legislators/todd-young` | as 3.2; "for Indiana", no district number | as 3.2 | M2-06 |
| 3.4 | `/legislators/aaron-freeman` | as 3.2; four Indiana roles, empty ones kept | as 3.2 | M2-06 |
| 3.5 | `/legislators/alaina-shonkwiler` | as 3.4 | as 3.2 | M2-06 |
| 3.6 | `/legislators/michelle-davis` | votes cast in the House say so on the row; the intro names the chambers of the listed votes | wrong chamber, if any | M2-06 |
| 3.7 | `/legislators/travis-holdman` | "was … until" with a date; no seat-date note | pass/fail | M2-06 |
| 3.8 | `/legislators/allissa-impink` | the no-votes sentence with "yet", or a votes table once she has voted | which | M2-06 |
| 3.9 | `/legislators/andy-zay` | no office or district is guessed | pass/fail | M2-06 |
| 4.1 | `/bills/us/119/hr/1` | six sections in order; who wrote the summary; official-page link opens; only Indiana cosponsors named | broken links | M2-07 |
| 4.2 | `/bills/us/119/hres/436` | the no-summary text, or a summary if one has since appeared | which | M2-07 |
| 4.3 | `/bills/us/119/hr/10401` | the empty-state sentences, or the real text once published | which | M2-07 |
| 4.4 | `/bills/in/2026/hb/1001` | digest attributed; authors and second-chamber sponsors; open one version | broken links | M2-07, M2-11 |
| 4.5 | `/bills/in/2026/hb/1436` | the no-digest text; no authors; no votes | pass/fail | M2-07 |
| 5.1 | `/votes/us/119/2/house/100` | Indiana's members only; totals for the whole chamber; official record opens | broken links | M2-08 |
| 5.2 | `/votes/us/119/2/senate/256` (nomination) and `/votes/us/119/2/senate/255` (cloture) | no bill is invented; no District column | pass/fail each | M2-08 |
| 5.3 | `/votes/us/119/1/senate/547` | a count, then the full list at the end | count and list length | M2-08 |
| 5.4 | `/votes/us/119/2/house/106` | the no-bill sentence | pass/fail | M2-08 |
| 5.5 | `/votes/us/119/1/senate/226` | who broke the tie and how | pass/fail | M2-08 |
| 5.6 | `/votes/us/119/1/house/2` | names voted for, no yes/no totals | pass/fail | M2-08 |
| 5.7 | `/votes/us/119/2/senate/245` | the amendment is named before the bill | pass/fail | M2-08 |
| 5.8 | `/votes/in/2026/house/402` | every member, grouped by vote; link opens a PDF | row count | M2-08 |
| 5.9 | `/votes/in/2026/senate/308` | as 5.8 | row count | M2-08 |
| 6.1 | `/methodology` | in-page links jump to seven sections; what it says about addresses matches 2.1 and 8.1–8.3 | any untrue sentence | M2-03, M2-25 |
| 6.2 | Read the footer line on `/` and on `/legislators` | §4.4 below | the date | M2-10 |
| 6.3 | On `/methodology`, find how to report an error; click the address | mail opens to the published address. Do not copy the address into the results | pass/fail | M2-03 |
| 6.4 | `/methodology/contributor-license-agreement` | seven sections; links work | broken links | M2-03 |
| 6.5 | `/methodology/trademark-policy` | six sections; links work | broken links | M2-03 |
| 7.1–7.9 | The five checks of §4.5 on the page type | §4.5 | the grid | see §4.5 |
| 7.10 | Print preview of 3.2, 4.1 and 5.8 | header, navigation and forms hidden; tables whole, heading row repeated; outside link addresses printed | pass/fail | M2-04, M2-08 |
| 8.1 | Devtools, Application (Safari: Storage), after 2.2 | no cookies, local or session storage for the site | anything listed | M2-09 |
| 8.2 | Devtools, Network, cache off, on every page type and through 2.2 | every request goes to the site's own host, none to the Census. A `/favicon.ico` 404 is known (Appendix D) | any other host | M2-04, M2-29 |
| 8.3 | After 2.2 look at the address bar, browser history and the page title | no part of the typed address | pass/fail | M2-09 |
| 8.4 | Open `/legislators/?x=1`, then `https://www.` + host + `/legislators?x=1` | both end without `?x=1`. Never use an address as the test value | final addresses | M2-10, M2-22 |
| 8.5 | `curl -s -o /dev/null -w '%{http_code}\n' -X TRACE "$O/"` | `405` | status | M2-10 |
| 8.6 | `curl -sI "$O/" \| grep -i x-robots-tag` | staging: `noindex, nofollow`. Production: no such line. The `/lookup/results` page is never indexed in either | line shown; which environment | M2-24 |
| 8.7 | `curl -s -o /dev/null -w '%{http_code}\n' "$O/lookup/results" -H 'Origin: https://example.com' -H 'Sec-Fetch-Site: cross-site' --data-urlencode 'address=1 Nonexistent Fixture Way, Nowhere, IN 46999'` | `403` | status | M2-09, M2-30 |

### 4.4 Fixed texts

**6.2, reading the footer line.** "Data last updated" is when our most recent successful check finished, across all
sources together. Federal data is checked about hourly, so today or yesterday is healthy. Older than that: record it and
tell the operator, who runs `just-us-status`. A fresh date does not prove Indiana data is fresh, because one source can
lag behind the others; the operator reads each source's last run under "last ten ingest runs". Lookup error and no-match
pages have no such line, by design.

**6.3, corrections.** The runbook points to the "Accuracy and how to report an error" section of `/methodology` and
never retypes the address, so there is one place to change it. A tester's own findings go in the results file, not
to that address.

**Appendix A, verified by test only.** One line each: what a resident would see, why a person cannot cause it, the test.

| Outcome | Test file |
|---|---|
| resolved from the 2020 Census list | `packages/web/src/lookup-route.integration.test.ts` |
| outside-indiana (also step 2.6) | `packages/web/src/server/lookup/lookup-response.test.ts` |
| layer-missing, placeholder-district | `packages/web/src/server/lookup/lookup-view-model.test.ts` |
| busy, census-unavailable, client-gone | `packages/web/src/server/lookup/handle-lookup-request.test.ts` |
| census-contract-violation (502), district-reference (500) | `packages/web/src/server/lookup/lookup-outcome.test.ts` (which error becomes which outcome), `packages/web/src/server/lookup/lookup-response.test.ts` (status) |
| failed (500) | `packages/web/src/server/lookup/handle-lookup-request.test.ts` |
| web process restarting (503 from Caddy) | `tools/deploy/caddyfile.container.test.ts` |

**Appendix B, curl recipes.** `O` is the site's origin. Each sends no address. Expect the status and, in the body, the
"Use the lookup form" page.

```bash
# B1: 405, and an "Allow: POST" header
curl -si -X PUT "$O/lookup/results" | head -20
# B2: 413 (17,000 bytes; the limit is 16 KiB)
head -c 17000 /dev/zero | tr '\0' 'a' | curl -s -o /dev/null -w '%{http_code}\n' "$O/lookup/results" -H 'Content-Type: application/x-www-form-urlencoded' --data-binary @-
# B3: 415
curl -s -o /dev/null -w '%{http_code}\n' "$O/lookup/results" -H 'Content-Type: application/json' -d '{}'
```

These were written from the handler's order of checks (`handle-lookup-request.ts`), not run. The implementer runs
them against the local built server and corrects the runbook if Astro's origin check answers B1 or B3 first.

**Appendix D, known gaps.**

- No favicon, so browsers get a 404 for `/favicon.ico`: M2-29.
- No screen-reader pass has ever been recorded; M2-06, M2-07, M2-08 and M2-09 still owe one. This runbook's first run
  records them (7.2, 7.3, 7.5, 7.6, 7.7), and the orchestrator copies the outcome to those cards.
- `just check` does not check lookup result pages in a browser (`a11y-browser` has `--lookup-origin`, but the recipe
  does not pass it). **Follow-up card to file**; the runbook names it by id once it exists.
- Not present in the example data, so no step: vacant seat, sponsor details pending, an Indiana vote without a roll-call
  number, a voter name without a link, an empty database.
- The privacy sentences in 6.1 change with M2-25. The drift test will fail on that branch, and M2-25 updates the
  runbook in the same change.

**Results.** Copy the template to `docs/runbooks/results/<yyyy-mm-dd>-<browser-or-device>.md`. No names of testers, no
addresses other than the test ones, no IP addresses.

```markdown
Date: · Site: · Build sha (gitRevision): · Built at: · Browser and version: · Device and OS: · Screen reader:

| Step | Result (pass / fail / not tested) | Notes | Card to file against |
|---|---|---|---|
| 0.1 | | | |
```

The runbook's copy has one row per step. "Card to file against" starts as the step's owner; when that card is done, the
orchestrator files a new card that links to it.

**Phone checklist.** One line per item, an existing step id and at most 45 characters, for a person holding a phone:
1.1, 2.1, 2.2, 2.3, 2.5, 2.7, 3.1, 3.2, 3.4, 4.1, 4.4, 5.1, 5.8, 6.1, 6.2. Format: `- [ ] 2.2 Look up the Statehouse`.
The privacy warning is repeated above it.

### 4.5 Accessibility section

Five checks, defined once at the top of section 7 with the WCAG 2.2 AA criteria they evidence:

| Check | How | Pass | Criteria |
|---|---|---|---|
| **K** Keyboard | Tab from the address bar to the end and back; Enter on the skip link. In Safari turn on "Press Tab to highlight each item" | skip link first; order follows reading order; focus ring always visible and not covered; no trap | 2.1.1, 2.1.2, 2.4.1, 2.4.3, 2.4.7, 2.4.11 |
| **V** VoiceOver | Safari on a Mac, Command-F5; VO is Control-Option; VO-U opens the rotor. The script is in the step | script passes; "just us" is read as two words | 1.3.1, 2.4.4, 2.4.6, 4.1.2, 4.1.3 |
| **Z** 400% zoom | window 1280 px wide, Command-plus to 400% | no sideways page scrolling; nothing cut off or overlapping | 1.4.4, 1.4.10 |
| **M** Reduced motion | system setting on; reload; use links and the form | nothing animates | supports 2.2.2; project rule beyond AA |
| **C** Contrast spot check | light and dark system themes; with the browser's inspector check body text, a link, muted text, the focus ring | text 4.5:1 (large 3:1), ring 3:1 | 1.4.3, 1.4.11 |

VoiceOver scripts, reused from the planned review scripts:

| Step | Pages | V script | Owner |
|---|---|---|---|
| 7.1 Home | `/` | headings rotor: h1 then the form heading; landmarks: banner, Primary navigation, main, content info; field read with its label and example | M2-04 |
| 7.2 Lookup form | `/lookup` | submit empty with JavaScript on (summary announced, its link goes to the field, field read as invalid with its message) and off; a valid submit announces the waiting message | M2-09 |
| 7.3 Lookup results | 2.2, 2.5 | headings rotor: h1, two group headings; links rotor: each name unique; the matched address and list sentence are read; no-match tips read as a list of two. Results pages are POST: do not reload, each reload spends a lookup | M2-09 |
| 7.4 Legislators index | `/legislators` | headings rotor lists every group; landmarks tell the two navigations apart; link names unique in context | M2-15 |
| 7.5 Legislator | andre-carson, mark-genda, andy-zay | headings rotor: one h1, the four h2s, the role h3s; votes table by row and column; links rotor; how "just us" is read | M2-06 |
| 7.6 Bill | 4.1, 4.4 | headings rotor: h1 and six h2s; table cells announced with column and row headers; quoted summary and its caption announced; version links unambiguous | M2-07 |
| 7.7 Vote | 5.8, 5.5, 5.3 | the eight steps of `docs/design/M2-08-vote-page.md` §5.10, copied into the runbook: find, enter, across, down, read row and column, links, leave, federal scope note. Also totals read as term and value pairs | M2-08 |
| 7.8 Methodology and policies | 6.1, 6.4, 6.5 | headings rotor matches the in-page links; jumping moves the reading position | M2-03 |
| 7.9 Not-found | 1.5 | h1 read on arrival; the home link reachable | M2-04 |

The results template adds a grid with rows 7.1–7.9 and columns K, V, Z, M, C.

### 4.6 Quotes per step

The implementer places these blocks under their steps, using the file as it stands on the card's branch. All matched
today's sources with the §3.3 matcher.

**1.1, 2.1**

```expect
source: packages/web/src/pages/index.astro
- What your Indiana legislators did
- Find out what your state and federal legislators have done: the bills they wrote or supported,
  and how they voted.
- see every Indiana legislator by chamber
```

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- Find your legislators
- We send your address to the U.S. Census Bureau to find your districts. We do not save it.
```

```expect
source: packages/web/src/components/lookup/lookup-form-validation.ts
- Your street address, city, and ZIP code
- For example: 200 W Washington St, Indianapolis, IN 46204
- Find my legislators
```

**1.5**

```expect
source: packages/web/src/pages/404.astro
- We could not find that page
- The address may be mistyped, or the page may have moved.
- Go to the home page
```

**1.6, 6.2, 7 (check K)**

```expect
source: packages/web/src/components/site-header.astro
- Home
- Find your legislators
- All legislators
```

```expect
source: packages/web/src/components/site-footer.astro
- We describe what legislators did using official records.
```

```expect
source: packages/web/src/server/methodology/methodology-copy.ts
- Read how this site works
```

```expect
source: packages/web/src/components/data-freshness.astro
- Data last updated
```

```expect
source: packages/web/src/layouts/base-layout.astro
- Skip to main content
```

**2.2, 2.3**

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- Your legislators
- The address the Census Bureau matched:
- The Census Bureau found it in its current address list.
- Not your address? Look up another address.
- Legislators serving on <date>.
- In Congress
- In the Indiana General Assembly
- Look up another address
- The ZIP code in this match is different from the one you entered.
  Check that this is your address.
```

**2.4, 2.5, 2.6**

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- That address matches more than one place
- The Census found <number> places that match that address.
  Add the city and ZIP code so it matches only one.
- We could not find that address
- That address is outside Indiana
- That address is outside Indiana. This site covers Indiana only.
- Try another address
```

```expect
source: packages/geo/src/lookup/no-match-guidance.ts
- The Census Geocoder found no match for that address in its <lists>.
- Two things usually help:
- Re-enter it with the city, state, and ZIP code, e.g. <example>.
- Use a neighbor's house number on your side of the same block, or the nearest intersection, …
- PO boxes do not match; use the street address.
```

**2.7, 2.8, 2.9, 2.10**

```expect
source: packages/web/src/components/lookup/lookup-form-validation.ts
- There is a problem
- Enter your street address, city, and ZIP code.
- That address is longer than 100 characters, the most the Census accepts.
  Try leaving out an apartment or suite number.
- Looking up your districts. This usually takes a few seconds.
```

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- Error: Check your address
- Error: We could not read the form
- We could not read that form. Enter your street address, city, and ZIP code.
```

**2.12, Appendix B**

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- Too many lookups
- You have looked up many addresses in a short time. To keep this service working for everyone, please wait <wait>
  and try again. If you share an internet connection, such as at a library, other people's lookups count too.
- Use the lookup form
- This page only accepts the lookup form.
- Go to the lookup form
```

**3.1**

```expect
source: packages/web/src/server/legislator-index/legislator-index-copy.ts
- Indiana legislators
- Everyone who represents Indiana in Congress and in the Indiana General Assembly, listed by chamber.
  Choose a name to see their bills and votes.
- look up your address
- Former members
```

**3.2–3.9**

```expect
source: packages/web/src/components/legislator/legislator-profile.astro
- Details
- Official website:
- Bills
- Recent votes
- Where this comes from
```

```expect
source: packages/web/src/components/legislator/recent-votes-table.astro
- Roll call
- Date
- Their vote
```

```expect
source: packages/web/src/server/legislator-copy.ts
- This is the earliest date our records show them holding this seat without a break. They may have served longer.
- Bills <name> introduced or signed on to, newest first.
- Listed as <role> on <bills>. The <limit> most recent:
- None in our records.
- Roll call votes on the floor of <chambers>. We do not include committee votes.
- Vote in the <chamber>.
- We have no recorded votes for <name><yet>.
- is not in office now. Our records do not show which seat they held.
- Bills and House votes come from Congress.gov. Senate votes come from the U.S. Senate's website.
- Bills and votes come from Open States, which collects them from the Indiana General Assembly.
```

**4.1–4.5**

```expect
source: packages/web/src/server/bill-page/bill-page-copy.ts
- Where it stands
- Official summary
- Sponsors
- Floor votes
- Bill text
- History
- This summary was written by the Congressional Research Service, part of the Library of Congress.
  We show it word for word.
- This digest was written by the Legislative Services Agency, which works for the Indiana General Assembly.
  We show it word for word.
- There is no official summary of this bill yet. …
- There is no official digest of this bill yet. …
- Cosponsors from Indiana
- No actions recorded yet.
- The text of this bill has not been published yet.
- No authors are listed for this bill yet.
- There have been no recorded floor votes on this bill.
- Committee votes and voice votes are not recorded here.
- Official page on <host>
```

**5.1–5.9**

```expect
source: packages/web/src/server/vote-page/vote-page-model.ts
- What was voted on
- Result
- Official record
- Kind of vote
```

```expect
source: packages/web/src/server/vote-page/vote-heading.ts
- This vote was on
- This roll call was not on a bill or a nomination.
- <number> <kind>, voted on together. The full list is below.
- All <number> <kind> in this vote
```

```expect
source: packages/web/src/server/vote-page/vote-positions.ts
- How Indiana's members voted
- How each member voted
- We list only Indiana's members. The totals above count the whole <chamber>.
```

```expect
source: packages/web/src/server/vote-page/vote-totals.ts
- These totals count the whole <chamber>.
- The vote was tied. <who> broke the tie by voting <vote>.
- Members voted by naming a candidate, so there is no yes or no count.
```

```expect
source: packages/web/src/server/vote-page/official-record-link.ts
- Official roll call from the Clerk of the U.S. House
- Official roll call from the U.S. Senate
- Official roll call (PDF) from the Indiana General Assembly
```

**6.1–6.3, 8.1–8.2**

```expect
source: packages/web/src/server/methodology/methodology-copy.ts
- How this site works
- What this site shows
- Summaries are official text only
- How often the data updates
- What happens to an address you enter
- Accuracy and how to report an error
- Open source and license
- Who runs this site
- We never store your address or write it in a log. …
- …It covers all our sources together. If one source is behind the others, that date does not show it.
- The site uses no cookies, no ads, no analytics, and no outside scripts or fonts.
- If something looks wrong, please tell us. Include the web address of the page and what looks wrong. Email:
- …We aim to reply <when>.
```

**6.4, 6.5.** The page titles and section headings, from `contributor-license-agreement-copy.ts` and
`trademark-policy-copy.ts` in the same directory (headings listed in R§5).

## 5. Data flow

1. The test resolves the repository root from its own location and reads the runbook.
2. `parseRunbookDocument` returns steps, quotes, coverage rows, and the checklist and results ids.
3. Quotes are grouped by source. Each file is read once, whole-line comments are removed, whitespace is collapsed, and
   each quote is tested. All failures are collected and reported together.
4. Route coverage is compared with a recursive listing of `packages/web/src/pages`.
5. Outcome coverage is compared with keys derived from code: `resolved/<list>` for each key of
   `LOOKUP_COPY.resolved.addressList`, every key of `LOOKUP_COPY.miss.titles` and of `LOOKUP_COPY.problems.titles`,
   plus two fixed keys, `redirect` (GET, HEAD or a query) and `restarting` (Caddy). Those title maps are typed by the
   outcome unions, so a new outcome cannot compile without a title, nor pass without a coverage row.
6. Step ids, recipe ids, test files and owner cards named anywhere are checked to exist.

There is no incremental path.

## 6. Error taxonomy

| Situation | Model |
|---|---|
| Malformed runbook: expect block without `source:`, no quotes, unclosed fence, duplicate step id, bad coverage row | the parser throws `Error` with the line number, as the sibling test helper `markdown-plain-text.ts` does; no error class, because nothing outside tests calls it |
| Quote not in its source; source missing or outside the repository | collected failure: ``runbook line 212: "Too many lookups" is not in packages/web/…/lookup-copy.ts. If the copy changed on purpose, update the runbook.`` |
| Missing step label, unknown step id, uncovered route or outcome, missing test file or owner card | collected failure naming the item |

## 7. Idempotency, configuration, limits

The test only reads, so reruns are identical. No env vars, flags or recipes: it runs in `just test` and `just check`
through the `web` project. The matcher runs one regular expression per quote, with no nested repetition. The only
quota involved is the tester's lookup allowance (§4.2); 2.12 is last in its section because it uses the allowance up.

## 8. Test plan

### 8.1 Acceptance criteria

| Criterion | Test (all unit) | Fixture |
|---|---|---|
| AC1 routes | route coverage keys equal the files under `src/pages`; each has at least one existing step | none |
| AC1 outcomes | every derived outcome key has a row; each row names an existing step, recipe or test file | none |
| AC2 quotes | every quote is found in its source; at least 80 quotes and 15 sources, so a parser that finds nothing cannot pass | the runbook |
| AC3 accessibility | steps 7.1–7.9 exist; the results grid has a row for each and columns K, V, Z, M, C | the runbook |
| Step form (f) | every step has all four labels; each owner id has a file in `kanban/cards/` | the runbook |
| Lists agree | results rows equal the step ids, in order; checklist ids are a subset without repeats, each line at most 45 characters after the id | the runbook |
| Privacy (e), (g) | the bold warning is present; the runbook does not contain `CORRECTIONS_EMAIL_ADDRESS` | the runbook |
| Matcher | whole run passes; an extended or shortened title fails; text only in a comment fails; `//` inside a URL string survives; placeholder matches one interpolation and not literal words; `…` on either side; text split over source lines; `.` and `?` are literal | inline strings |
| Parser | wrapped quotes; two blocks in one step; each malformed case throws with its line; other fences are ignored | inline strings |
| Manual | tester follows sections 1–2 against a local build and reports any step that cannot be followed as written | none |

No recorded fixtures are needed.

### 8.2 Prototype result

The parser and matcher were prototyped outside the repository and run over every expect block in §4.6:
119 quotes from 20 source files, all found. Two mutations were tried: lengthening `Too many lookups` in the source makes
its quote fail, and changing the `PO boxes…` constant while leaving its doc comment fails only because comments are
removed first. The prototype is not kept; the implementer writes the module and its tests from §3.

## 9. Alternatives considered

- **Import the constants and compare.** Cannot reach literal markup (404, header, footer, headings), and would force
  copy into constants only to be tested.
- **Plain substring search.** Simpler, but misses extended sentences and is satisfied by doc comments (§3.1).
- **Generate the runbook from the constants.** No drift, but the document becomes a build product that is harder to edit
  and read, for 66 steps.
- **Check quotes against built HTML.** Proves the page shows them, but needs a build and particular data, and the
  existing page tests cover it.
- **Test in `tools/`.** Would import web modules from the `node` project, which does not have the web aliases.
- **One accessibility step per check per page type.** 45 steps saying nearly the same thing; a grid records the same
  evidence.

## 10. Open questions for Dakota

1. Do you have, or can you borrow, a device on iOS 15 (such as an iPhone 6s or 7) for step 0.2? Without one, the first
   run records that step as "not tested", and M2-30 rests on its automated tests.

## Amendments at review (orchestrator, 2026-12-28)

As built: 68 steps, not 66 (§9). Added 1.8 (icon and link preview image, M2-29) and 8.8 (security headers, M2-30).
168 quotes from 25 sources (prototype: 119 from 20), pinned as an exact count (`QUOTE_COUNT`). The home title is quoted
from `home-page-copy.ts`. §4.6 uses the M2-25 sentences plus the page-count paragraph. Appendix A gains the access-log
row and section 8 gains "What only a test can show". Appendix D drops the favicon and M2-25 bullets, names M2-31, and
adds "a bill with no actions" and "sponsor details not loaded". Step 4.3 is "no text yet". Appendix B records a local
run made before M2-25, M2-29 and M2-30 were merged; the tester's walk on 2026-12-28 matched steps 1.x, 2.x and 8.x on
the local build and staging. Matcher: inline `/* */`, `<!-- -->` and Astro `{/* */}` comments are stripped; a quotation
mark ends a run only next to code; `…` partials need ≥ 12 characters of source text; in configuration files a quote may
be one complete line (header values pinned whole); any fence whose info string starts with `expect` but is not exactly
```` ```expect ```` throws; repeated labels throw. Known limits (Appendix E): lengthening by an adjacent literal, tag or
`{expr}`; duplicated strings weaken a pin; trailing `//` comments and `#` lines in `.md` sources are kept. Testers
without repository access send findings to the contact on `/methodology` (6.3 allows it for them only); phone testers
skip devtools parts and use the short phone results format; the `www.` steps are recorded "not tested on a subdomain".
