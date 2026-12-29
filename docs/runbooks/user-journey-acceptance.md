# User-journey acceptance runbook

**Never type a real home address during a test, yours or anyone else's. Use only the test addresses below.**
Each lookup sends the typed address to the U.S. Census Bureau's Geocoder, and on a shared or recorded screen everyone
sees it. We do not save it, but we cannot take it back from the Census Bureau. If you keep this rule, a screenshot of a
results page shows only a test address.

This runbook walks through everything a resident can do on the site, by hand, in a browser, on a phone and with a
screen reader. It is for anyone who can use a browser; a few steps need a terminal and say so.

## Before you start

**Time.** Plan half a day for the whole run, or 20 minutes for the phone checklist. These are guesses until a first run
has been timed; note your real time in the results.

**What you need.** A desktop browser with developer tools ("devtools"), an iPhone and an Android phone if you can get
them, and a Mac with Safari for the VoiceOver checks. Record a step you cannot do as "not tested", never as a pass.

**Test addresses.** All are public buildings or invented.

| Use | Address |
|---|---|
| match | `200 W Washington St, Indianapolis IN 46204` (Indiana Statehouse) |
| wrong ZIP | `200 W Washington St, Indianapolis IN 46201` |
| more than one match | `200 W Washington St, IN` |
| no match | `1 Nonexistent Fixture Way, Nowhere, IN 46999` |
| outside Indiana | `1 Capitol Square, Columbus, OH 43215` (Ohio Statehouse; not yet checked against the Census) |

**Lookup allowance.** You get ten lookups at once, then about one more a minute. Everyone on the same internet
connection shares that allowance. A group on one Wi-Fi network takes turns, or uses phone data. Seeing the "too many"
page (step 2.12) early is not a failure: wait a minute and go on.

**Build sha.** On the server, `sudo just-us-status` prints the current release. Copy `gitRevision` and `builtAt` into
the results. If you have no server access, ask the operator. Without the sha, a failure cannot be tied to a version.

**How to record.** Copy the [results template](#results-template) to
`docs/runbooks/results/<yyyy-mm-dd>-<browser-or-device>.md` and fill in one row per step. Write no tester names, no
addresses other than the test ones, and no IP addresses. On a phone, use the short format under the
[phone checklist](#phone-checklist).

**No repository access?** Send your notes to the operator. The e-mail address is on the site's `/methodology` page, in
the section about accuracy and errors.

**How to read the expected texts.** The grey boxes quote the site word for word. The `source:` line says which file in
the repository the words come from; a tester can skip it. In a quote, `<date>` or `<name>` stands for a value the page
fills in, and `…` means the text goes on. "Data, may differ" marks facts that change with the records.

**When text differs.** The quotes match the repository, not necessarily the site you are testing. Compare the build sha
before you file anything: a site one release behind is a deploy note, not a copy defect.

**When data differs.** The example pages were picked from a development database dated 2026-12-21. If one is missing on
the site, use another of the same kind and record which. After 2027-01-03, when the 120th Congress convenes, sentences
about who holds which seat change.

**Terminal steps.** Set the site's address once, without a slash at the end:

```bash
O=https://the-site-you-are-testing
```

## 0 Browsers to test

### 0.1 Browsers and devices

- **Do:** Run sections 1 to 6, then 9, in one desktop browser. Repeat the [phone checklist](#phone-checklist) on an iPhone
  (Safari) and on an Android phone (Chrome). Repeat step 2.2 in Firefox and in Safari on a Mac.
- **Expect:** The same words everywhere.
- **Record:** The browser and version of each run.
- **Owner:** M2-04

### 0.2 Safari before 16.4 (iOS 15)

- **Do:** On a device with iOS 15, or in Safari older than 16.4, open `/lookup` and submit the match address. This is
  a separate step because these browsers do not send the `Sec-Fetch-Site` header, so the site has to rely on the
  `Origin` header to tell its own form from another site's. The fix for these browsers (M2-30) was deployed to staging
  on 2026-12-28, so a failure here on that build or a later one is a defect.
- **Expect:** The results page of step 2.2, never a bare page that says the form submission is forbidden.
- **Record:** The device, the version and the page shown. With no such device, record "not tested".
- **Owner:** M2-30

## 1 Arriving

### 1.1 The home page

- **Do:** Open `/`.
- **Expect:** One large page heading, a short introduction, the lookup form, a header and a footer, with these words:

```expect
source: packages/web/src/server/home-page-copy.ts
- What your Indiana legislators did
```

```expect
source: packages/web/src/pages/index.astro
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

- **Record:** Pass or fail.
- **Owner:** M2-04, M2-09

### 1.2 A direct link or search result

- **Do:** Paste the site's address followed by `/legislators/andre-carson` into a new private window. If the site is in
  search engines, also open that page from a search result.
- **Expect:** The legislator's page itself, with nothing in front of it and no jump to another page.
- **Record:** Pass or fail, and whether you could test a search result.
- **Owner:** M2-06

### 1.3 `www.` and `http://`

- **Do:** Type `http://` + the site's host + `/legislators`. Then type `https://www.` + the host + `/legislators`.
- **Expect:** Both times the address bar ends at `https://` + the host + `/legislators`, and the page loads.
- **Record:** Both final addresses. The site has a `www.` name only on its own domain. If you are testing it on a
  subdomain or a cloud host name, record the `www.` part as "not tested on a subdomain".
- **Owner:** M2-22, M2-10

### 1.4 A trailing slash

- **Do:** Open `/legislators/`.
- **Expect:** The slash at the end is gone from the address bar and the page loads.
- **Record:** The final address.
- **Owner:** M2-10

### 1.5 A page that does not exist

- **Do:** Open devtools, choose Network, then open `/no-such-page`. Follow the link on the page.
- **Expect:** Status 404 for the page in devtools, a link that leads home, and these words:

```expect
source: packages/web/src/server/not-found-copy.ts
- We could not find that page
- The address may be mistyped, or the page may have moved.
- Go to the home page
```

- **Record:** The status.
- **Owner:** M2-04

### 1.6 Header and footer links

- **Do:** Click each link in the header, the site name, and the link in the footer.
- **Expect:** Each one opens the page it names. The site name opens the home page. The links and the footer read:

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

- **Record:** Any link that opens the wrong page.
- **Owner:** M2-04, M2-15, M2-03

### 1.7 `robots.txt` and the sitemap

- **Do:** Open `/robots.txt`, then `/sitemap.xml`, then each file the sitemap lists.
- **Expect:** `robots.txt` has the line `Disallow: /lookup/results`. The sitemap lists four files: pages, legislators,
  bills and votes. Every address in all of them uses the host of the site you are testing.
- **Record:** Any wrong host.
- **Owner:** M2-15

### 1.8 The icon and the link preview image

- **Do:** Look at the browser tab on any page. Then open `/favicon.ico` and `/share/home-v1.png`.
- **Expect:** The tab shows the site's icon, the letters "ju", and `/favicon.ico` opens it. The share image shows the
  site's name, the words below, and the host of the site you are testing. (A very long host is left out of the image.)

```expect
source: packages/web/src/server/share/share-cards.ts
- What your Indiana legislators did
```

- **Record:** Pass or fail for each, and any wrong host.
- **Owner:** M2-29

## 2 Finding your legislators

### 2.1 The form

- **Do:** Open `/lookup`.
- **Expect:** The promise about your address stands above the field, and an example stands with the field:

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

- **Record:** Pass or fail.
- **Owner:** M2-09

### 2.2 A match

- **Do:** On `/lookup`, submit the match address.
- **Expect:** The address as the Census Bureau writes it, the name of the Census list it was found in, and five people
  under two headings. Each name is a link, with the office, the district and the party below it. Data, may differ: the
  districts are Indiana's 7th congressional district, Senate District 46 and House District 97. The page's own words:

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
```

- **Record:** The five names, and which Census list the page names.
- **Owner:** M2-09

### 2.3 A wrong ZIP code

- **Do:** Submit the wrong-ZIP address.
- **Expect:** The same five people as in step 2.2, and this notice in a box:

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- The ZIP code in this match is different from the one you entered.
  Check that this is your address.
```

- **Record:** Pass or fail.
- **Owner:** M2-09

### 2.4 More than one match

- **Do:** Submit the address that has more than one match.
- **Expect:** How many places matched, but no list of them. The form is there again, and it is empty.

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- That address matches more than one place
- The Census found <number> places that match that address.
  Add the city and ZIP code so it matches only one.
- Try another address
```

- **Record:** The number.
- **Owner:** M2-09

### 2.5 No match

- **Do:** Submit the no-match address.
- **Expect:** Two numbered tips and the form again. The address you typed is nowhere on the page.

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- We could not find that address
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

- **Record:** Pass or fail.
- **Owner:** M2-09

### 2.6 Outside Indiana

- **Do:** Submit the address outside Indiana.
- **Expect:** The page below. This address has not been tried before, so the Census Bureau may give another outcome; if
  so, record it. Appendix A names the test that covers this page.

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- That address is outside Indiana
- That address is outside Indiana. This site covers Indiana only.
- Try another address
```

- **Record:** The page shown.
- **Owner:** M2-09

### 2.7 An empty form

- **Do:** With JavaScript on, open `/lookup`, open devtools on Network, and press the button with the field empty. Then
  use the link in the message. On a phone, skip the devtools part.
- **Expect:** A boxed message takes the focus. Its link moves you to the field. Devtools shows no request.

```expect
source: packages/web/src/components/lookup/lookup-form-validation.ts
- There is a problem
- Enter your street address, city, and ZIP code.
```

- **Record:** Pass or fail.
- **Owner:** M2-09

### 2.8 An address that is too long

- **Do:** With JavaScript on, paste 101 letters into the field on `/lookup` and submit. On a Mac this copies them:
  `head -c 101 /dev/zero | tr '\0' 'a' | pbcopy`
- **Expect:** This message, and no request in devtools:

```expect
source: packages/web/src/components/lookup/lookup-form-validation.ts
- There is a problem
- That address is longer than 100 characters, the most the Census accepts.
  Try leaving out an apartment or suite number.
```

- **Record:** Pass or fail.
- **Owner:** M2-09

### 2.9 Without JavaScript

- **Do:** Turn JavaScript off in the browser. On `/`, submit three times: with the field empty, with three spaces, and
  with the match address.
- **Expect:** Empty: the browser shows its own message next to the field and sends nothing; those words are the
  browser's, not ours. Three spaces: a page with the words below and the form. The match address: the same result as
  step 2.2.

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- Error: Check your address
```

```expect
source: packages/web/src/components/lookup/lookup-form-validation.ts
- There is a problem
- Enter your street address, city, and ZIP code.
```

  The words "Error:" are in the browser tab's title. The heading on the page leaves them out.

- **Record:** Pass or fail for each of the three.
- **Owner:** M2-09

### 2.10 A form the site cannot read

- **Do:** Keep JavaScript off. Paste 1,001 letters into the field on `/` and submit. On a Mac this copies them:
  `head -c 1001 /dev/zero | tr '\0' 'a' | pbcopy`
- **Expect:** A page with the form and these words ("Error:" is only in the tab's title):

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- Error: We could not read the form
- We could not read that form. Enter your street address, city, and ZIP code.
```

- **Record:** Pass or fail. Turn JavaScript back on.
- **Owner:** M2-09

### 2.11 Opening the results address directly

- **Do:** Type `/lookup/results` into the address bar. Then type `/lookup/results?x=1`.
- **Expect:** Both times you land on `/lookup`, with nothing after it in the address bar.
- **Record:** Both final addresses.
- **Owner:** M2-09, M2-10

### 2.12 Too many lookups

- **Do:** Do this last in this section, and warn others on your network first. Submit the no-match address again and
  again until the site refuses. That takes 11 quick tries, or fewer if you have just done other lookups. Then wait
  about a minute and submit once more.
- **Expect:** The page below, without a form. After the wait, one more lookup works. The full allowance is back after
  about ten minutes.

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- Too many lookups
- You have looked up many addresses in a short time. To keep this service working for everyone, please wait <wait>
  and try again. If you share an internet connection, such as at a library, other people's lookups count too.
- Go to the lookup form
```

- **Record:** Which try was refused.
- **Owner:** M2-09

## 3 Legislator pages

### 3.1 All legislators

- **Do:** Open `/legislators`. Use each link under "Chambers on this page".
- **Expect:** Groups in this order: U.S. Senate, U.S. House, Indiana Senate, Indiana House, former members. Each
  chamber link jumps to its group.

```expect
source: packages/web/src/server/legislator-index/legislator-index-copy.ts
- Indiana legislators
- Everyone who represents Indiana in Congress and in the Indiana General Assembly, listed by chamber.
  Choose a name to see their bills and votes.
- look up your address
- Chambers on this page
- Former members
```

- **Record:** The number of members the page gives for each group.
- **Owner:** M2-15

### 3.2 U.S. Representative

- **Do:** Open `/legislators/andre-carson`. Follow one bill, one vote and the official website.
- **Expect:** Four sections in the order below, at most 10 bills for each role, and at most 20 votes. Every link opens
  what it names.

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
- Roll call votes on the floor of <chambers>. We do not include committee votes.
- Bills and House votes come from Congress.gov. Senate votes come from the U.S. Senate's website.
```

- **Record:** Broken links.
- **Owner:** M2-06

### 3.3 U.S. Senator

- **Do:** Open `/legislators/todd-young`. Follow one bill, one vote and the official website.
- **Expect:** The same sections and limits as step 3.2. The page says "for Indiana" and gives no district number.
- **Record:** Broken links.
- **Owner:** M2-06

### 3.4 State Senator

- **Do:** Open `/legislators/aaron-freeman`. Follow one bill, one vote and the official website.
- **Expect:** The same sections and limits as step 3.2. Bills are in four groups: authored, coauthored, sponsored and
  cosponsored. (Step 3.8 shows what an empty group says.)

```expect
source: packages/web/src/server/legislator-copy.ts
- Authored
- Coauthored
- Sponsored
- Cosponsored
- Bills and votes come from Open States, which collects them from the Indiana General Assembly.
```

- **Record:** Broken links.
- **Owner:** M2-06

### 3.5 State Representative

- **Do:** Open `/legislators/alaina-shonkwiler`. Follow one bill, one vote and the official website.
- **Expect:** The same as step 3.4, for a House district.
- **Record:** Broken links.
- **Owner:** M2-06

### 3.6 Someone who changed chambers

- **Do:** Open `/legislators/michelle-davis`, who moved from the Indiana House to the Indiana Senate in November 2026.
- **Expect:** Each vote she cast in the House says so on its row. The sentence above the table names the chambers of the
  votes listed.

```expect
source: packages/web/src/server/legislator-copy.ts
- Vote in the <chamber>.
- Roll call votes on the floor of <chambers>. We do not include committee votes.
```

- **Record:** Any wrong chamber.
- **Owner:** M2-06

### 3.7 A former member

- **Do:** Open `/legislators/travis-holdman`.
- **Expect:** The first sentence says he "was" in the seat "until" a date. The note that starts "This is the earliest
  date our records show" is not on the page.
- **Record:** Pass or fail.
- **Owner:** M2-06

### 3.8 No votes yet

- **Do:** Open `/legislators/allissa-impink`.
- **Expect:** The second sentence below, ending in "yet". Once she has voted, a table of votes takes its place. All four
  bill groups are there, and a group with no bills says so with the first sentence.

```expect
source: packages/web/src/server/legislator-copy.ts
- None in our records.
- We have no recorded votes for <name><yet>.
```

- **Record:** Which of the two you saw.
- **Owner:** M2-06

### 3.9 No seat on record

- **Do:** Open `/legislators/andy-zay`.
- **Expect:** The page does not guess an office or a district. After his name it says:

```expect
source: packages/web/src/server/legislator-copy.ts
- is not in office now. Our records do not show which seat they held.
```

- **Record:** Pass or fail.
- **Owner:** M2-06

## 4 Bill pages

### 4.1 Federal, with an official summary

- **Do:** Open `/bills/us/119/hr/1`. Follow the link to the official page.
- **Expect:** Six sections in the order below. The page says who wrote the summary.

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
- Official page on <host>
```

- **Record:** Broken links.
- **Owner:** M2-07

### 4.2 Federal, without an official summary

- **Do:** Open `/bills/us/119/hres/436`.
- **Expect:** The text below, or a summary if one has been published since.

```expect
source: packages/web/src/server/bill-page/bill-page-copy.ts
- There is no official summary of this bill yet. …
```

- **Record:** Which of the two you saw.
- **Owner:** M2-07

### 4.3 Federal, no text yet

- **Do:** Open `/bills/us/119/hr/10401`.
- **Expect:** The sentences below, or the real text once it is published. The page gives the number of all cosponsors,
  but names only those from Indiana.

```expect
source: packages/web/src/server/bill-page/bill-page-copy.ts
- The text of this bill has not been published yet.
- There have been no recorded floor votes on this bill.
- Cosponsors from Indiana
```

  This bill already has actions. If you come across a bill that has none, its page says:

```expect
source: packages/web/src/server/bill-page/bill-page-copy.ts
- No actions recorded yet.
```

- **Record:** Which of the two you saw.
- **Owner:** M2-07

### 4.4 Indiana, with a digest

- **Do:** Open `/bills/in/2026/hb/1001`. Open one version of the bill's text.
- **Expect:** The page says who wrote the digest. It lists the authors, and the sponsors in the second chamber.

```expect
source: packages/web/src/server/bill-page/bill-page-copy.ts
- This digest was written by the Legislative Services Agency, which works for the Indiana General Assembly.
  We show it word for word.
```

- **Record:** Broken links.
- **Owner:** M2-07, M2-11

### 4.5 Indiana, without a digest

- **Do:** Open `/bills/in/2026/hb/1436`.
- **Expect:** No digest, no authors and no votes, each said in words:

```expect
source: packages/web/src/server/bill-page/bill-page-copy.ts
- There is no official digest of this bill yet. …
- No authors are listed for this bill yet.
- There have been no recorded floor votes on this bill.
- Committee votes and voice votes are not recorded here.
```

- **Record:** Pass or fail.
- **Owner:** M2-07

## 5 Vote pages

### 5.1 U.S. House

- **Do:** Open `/votes/us/119/2/house/100`. Follow the link to the official record.
- **Expect:** A table of Indiana's members only, and totals for the whole U.S. House. The official record opens.

```expect
source: packages/web/src/server/vote-page/vote-page-model.ts
- What was voted on
- Result
- Official record
```

```expect
source: packages/web/src/server/vote-page/vote-heading.ts
- This vote was on
```

```expect
source: packages/web/src/server/vote-page/vote-totals.ts
- These totals count the whole <chamber>.
```

```expect
source: packages/web/src/server/vote-page/vote-positions.ts
- How Indiana's members voted
- We list only Indiana's members. The totals above count the whole <chamber>.
```

```expect
source: packages/web/src/server/vote-page/official-record-link.ts
- Official roll call from the Clerk of the U.S. House
```

- **Record:** Broken links.
- **Owner:** M2-08

### 5.2 U.S. Senate, no bill

- **Do:** Open `/votes/us/119/2/senate/256` (a nomination), then `/votes/us/119/2/senate/255` (a vote to end debate,
  called cloture).
- **Expect:** Neither page names a bill. Each says what kind of vote it was. The table of senators has no District
  column. The official record is the Senate's:

```expect
source: packages/web/src/server/vote-page/vote-page-model.ts
- Kind of vote
```

```expect
source: packages/web/src/server/vote-page/official-record-link.ts
- Official roll call from the U.S. Senate
```

- **Record:** Pass or fail for each.
- **Owner:** M2-08

### 5.3 Many nominations in one vote (en bloc)

- **Do:** Open `/votes/us/119/1/senate/547`.
- **Expect:** A count near the top, and the full list near the end of the page. The two numbers agree.

```expect
source: packages/web/src/server/vote-page/vote-heading.ts
- <number> <kind>, voted on together. The full list is below.
- All <number> <kind> in this vote
```

- **Record:** The count and the length of the list.
- **Owner:** M2-08

### 5.4 No bill or nomination

- **Do:** Open `/votes/us/119/2/house/106`.
- **Expect:** This sentence:

```expect
source: packages/web/src/server/vote-page/vote-heading.ts
- This roll call was not on a bill or a nomination.
```

- **Record:** Pass or fail.
- **Owner:** M2-08

### 5.5 A tie-break

- **Do:** Open `/votes/us/119/1/senate/226`.
- **Expect:** Who broke the tie, and how they voted:

```expect
source: packages/web/src/server/vote-page/vote-totals.ts
- The vote was tied. <who> broke the tie by voting <vote>.
```

- **Record:** Pass or fail.
- **Owner:** M2-08

### 5.6 The election of a Speaker

- **Do:** Open `/votes/us/119/1/house/2`.
- **Expect:** The name each member voted for, and no totals of yes and no:

```expect
source: packages/web/src/server/vote-page/vote-totals.ts
- Members voted by naming a candidate, so there is no yes or no count.
```

- **Record:** Pass or fail.
- **Owner:** M2-08

### 5.7 An amendment

- **Do:** Open `/votes/us/119/2/senate/245`.
- **Expect:** The amendment is named before the bill it would change.
- **Record:** Pass or fail.
- **Owner:** M2-08

### 5.8 Indiana House

- **Do:** Open `/votes/in/2026/house/402`. Follow the link to the official record.
- **Expect:** Every member of the chamber, grouped by how they voted. The link opens a PDF.

```expect
source: packages/web/src/server/vote-page/vote-positions.ts
- How each member voted
```

```expect
source: packages/web/src/server/vote-page/official-record-link.ts
- Official roll call (PDF) from the Indiana General Assembly
```

- **Record:** The number of rows. Data, may differ: 100.
- **Owner:** M2-08

### 5.9 Indiana Senate

- **Do:** Open `/votes/in/2026/senate/308`. Follow the link to the official record.
- **Expect:** The same as step 5.8, for the Senate.
- **Record:** The number of rows. Data, may differ: 50.
- **Owner:** M2-08

## 6 How the site explains itself

### 6.1 Methodology

- **Do:** Open `/methodology`. Use each link under "Sections on this page". Read what it says about addresses and
  compare it with what you see in steps 2.1, 8.1, 8.2 and 8.3. What it says about counting page views cannot be seen
  from a browser; see "What only a test can show" at the end of section 8.
- **Expect:** Eight sections in this order, and each link jumps to its section. While the digest sign-up is closed
  (`DIGEST_SIGNUP_OPEN` in the server's `host.env` is not `true`), there are seven: "What happens to your email
  address" is missing, and the last sentence below about accounts replaces the other one. Every sentence is true of the site you
  are testing.

```expect
source: packages/web/src/server/methodology/methodology-copy.ts
- How this site works
- Sections on this page
- What this site shows
- Summaries are official text only
- How often the data updates
- What happens to a street address you enter
- What happens to your email address
- Accuracy and how to report an error
- Open source and license
- Who runs this site
- We never store your street address or write it in a log. …
- There are no accounts. We do not ask for your name. We ask for your email address only if you want our email digest.
- There are no accounts. We do not ask for your name or your email address. An email digest is planned but is not
  available yet.
- Our web server counts how many times each page is viewed, by day. It does not keep IP addresses, device details
  or which pages one person viewed. It also counts which websites send people here, when a browser shares that.
- The site uses no cookies, no ads, no outside scripts or fonts, and no third-party analytics.
```

- **Record:** Any sentence that is not true.
- **Owner:** M2-03, M2-25, M4-01

### 6.2 Reading the "Data last updated" line

- **Do:** Read the first line of the footer on `/` and on `/legislators`.
- **Expect:** The same date on both: today or yesterday. The line shows when our most recent successful check finished,
  across all sources together. Federal data is checked about every hour. If the date is older, record it and tell the
  operator, who runs `sudo just-us-status`. A fresh date does not prove that the Indiana data is fresh, because one
  source can fall behind the others; the operator reads each source's last run under "last ten ingest runs". Lookup
  error and no-match pages have no such line, on purpose.

```expect
source: packages/web/src/components/data-freshness.astro
- Data last updated
```

```expect
source: packages/web/src/server/methodology/methodology-copy.ts
- …It covers all our sources together. If one source is behind the others, that date does not show it.
```

- **Record:** The date.
- **Owner:** M2-10

### 6.3 Reporting a correction

- **Do:** On `/methodology`, go to the section about accuracy and errors. Click the e-mail address. Close the message
  without sending it.
- **Expect:** Your mail program opens a new message to the address the page shows. This runbook does not repeat the
  address, so that there is one place to change it. Do not copy it into the results. Your own findings go in the results
  file; use that address for them only if you have no access to the repository.

```expect
source: packages/web/src/server/methodology/methodology-copy.ts
- Accuracy and how to report an error
- If something looks wrong, please tell us. Include the web address of the page and what looks wrong. Email:
- …We aim to reply <when>.
```

- **Record:** Pass or fail.
- **Owner:** M2-03

### 6.4 Contributor license agreement

- **Do:** Open `/methodology/contributor-license-agreement`. Follow each link.
- **Expect:** Seven sections in this order:

```expect
source: packages/web/src/server/methodology/contributor-license-agreement-copy.ts
- Contributor License Agreement
- Words used here
- You keep your copyright
- Copyright license
- Patent license
- What you promise
- No support, and "as is"
- How to agree
```

- **Record:** Broken links.
- **Owner:** M2-03

### 6.5 Trademark policy

- **Do:** Open `/methodology/trademark-policy`. Follow each link.
- **Expect:** Six sections in this order:

```expect
source: packages/web/src/server/methodology/trademark-policy-copy.ts
- Trademark and fork policy
- Who owns the name
- Anyone may fork the code
- When a copy may use the name
- Otherwise, use a different name
- Attribution is always allowed
- Asking about an exception
```

- **Record:** Broken links.
- **Owner:** M2-03

## 7 Accessibility, per page type

Do the same five checks on each page type, and record them in the [accessibility grid](#accessibility-grid). The last
column lists the WCAG 2.2 AA criteria each check gives evidence for.

| Check | How | Pass | Criteria |
|---|---|---|---|
| **K** Keyboard | Press Tab from the address bar to the end of the page, then Shift-Tab back. Press Enter on the skip link. In Safari, first turn on "Press Tab to highlight each item on a webpage" in Settings, Advanced | The skip link comes first. The order follows the reading order. You can always see the focus ring, and nothing covers it. You never get stuck | 2.1.1, 2.1.2, 2.4.1, 2.4.3, 2.4.7, 2.4.11 |
| **V** VoiceOver | Use Safari on a Mac. Command-F5 turns VoiceOver on and off. VO means Control-Option. VO-U opens the rotor, which lists headings, links, landmarks and tables. Follow the script in the step | Everything in the script happens. "just us" is read as two words | 1.3.1, 2.4.4, 2.4.6, 4.1.2, 4.1.3 |
| **Z** 400% zoom | Use Chrome or Firefox, because Safari stops at 300%. Make the window 1280 pixels wide. Press Command-plus until the zoom is 400% | The page does not scroll sideways. Nothing is cut off or overlaps | 1.4.4, 1.4.10 |
| **M** Reduced motion | Turn on "Reduce motion" in the system's accessibility settings, then reload. For step 7.3, turn it on before you submit the form, and do not reload. Use links and the form | Nothing animates | Supports 2.2.2; a project rule beyond AA |
| **C** Contrast spot check | Use the light and then the dark system theme. With the browser's inspector, check body text, a link, muted text and the focus ring | Text is at least 4.5:1 (large text 3:1), and the ring 3:1 | 1.4.3, 1.4.11 |

The skip link reads:

```expect
source: packages/web/src/layouts/base-layout.astro
- Skip to main content
```

### 7.1 Home

- **Do:** Run the five checks on `/`. VoiceOver script: open the headings list in the rotor, then the landmarks list,
  then move to the address field.
- **Expect:** Headings: the page heading, then the form's heading. Landmarks: banner, Primary navigation, main and
  content information. The field is read with its label and its example.
- **Record:** The grid row.
- **Owner:** M2-04

### 7.2 Lookup form

- **Do:** Run the five checks on `/lookup`. VoiceOver script: submit the empty form with JavaScript on, follow the link
  in the message, then submit the match address. Turn JavaScript off, submit three spaces on `/`, and listen again.
- **Expect:** JavaScript on: the message is announced, its link goes to the field, and the field is read as invalid with
  its message. The valid submit announces the words below. JavaScript off: the page that comes back announces the same
  message, and the field is read as invalid.

```expect
source: packages/web/src/components/lookup/lookup-form-validation.ts
- Looking up your districts. This usually takes a few seconds.
```

- **Record:** The grid row.
- **Owner:** M2-09

### 7.3 Lookup results

- **Do:** Run the five checks on the pages from steps 2.2 and 2.5. Do not reload them: each reload sends the form again
  and spends a lookup. For the motion check, turn "Reduce motion" on before you submit the form. VoiceOver script: on the match page, open the headings list and the links list, then read from
  the top. On the no-match page, read the tips.
- **Expect:** Headings on the match page: the page heading and two group headings. Each person's link has its own name.
  The matched address is read, and the sentence that names the Census list. The tips are read as a list of two.
- **Record:** The grid row.
- **Owner:** M2-09

### 7.4 Legislators index

- **Do:** Run the five checks on `/legislators`. VoiceOver script: open the headings list, the landmarks list and the
  links list.
- **Expect:** The headings list has every group. The two navigation landmarks have different names. You can tell the
  links apart.
- **Record:** The grid row.
- **Owner:** M2-15

### 7.5 Legislator

- **Do:** Run the five checks on `/legislators/andre-carson`, `/legislators/mark-genda` and `/legislators/andy-zay`.
  VoiceOver script: open the headings list; move through the votes table by row and by column; open the links list;
  listen to how the site's name is read.
- **Expect:** One page heading, the four section headings of step 3.2, and a smaller heading for each role. Each table
  cell is read with its column header and its row header.
- **Record:** The grid row.
- **Owner:** M2-06

### 7.6 Bill

- **Do:** Run the five checks on `/bills/us/119/hr/1` and `/bills/in/2026/hb/1001`. VoiceOver script: open the headings
  list; move through the tables; read the official summary; open the links list.
- **Expect:** The page heading and the six section headings of step 4.1. Table cells are read with their column and row
  headers. The summary is announced as a quotation, with its caption. You can tell the links to the versions apart.
- **Record:** The grid row.
- **Owner:** M2-07

### 7.7 Vote

- **Do:** Run the five checks on `/votes/in/2026/house/402`, `/votes/us/119/1/senate/226` and
  `/votes/us/119/1/senate/547`. Follow this VoiceOver script on each page:

  1. **Find the table.** Press VO-U and open the tables list, the landmarks list and the headings list.
  2. **Enter the table.**
  3. **Go across a row** with VO-Right.
  4. **Go down the Vote column** with VO-Down.
  5. **Read a whole row** with VO-R, and a column header with VO-C.
  6. **Open the links list** with VO-U.
  7. **Leave the table** with Tab.
  8. **On the two Senate pages,** read from the "How Indiana's members voted" heading into the table.

  Then move through the totals.
- **Expect:** For each part of the script:

  1. The tables list and the landmarks list both show the table's caption, such as "100 members of the Indiana House"
     and the count of each vote. The headings list has the page heading and every section heading, in page order.
  2. VoiceOver reads the caption, then the size of the table. The heading row counts, so 100 members make 101 rows. The
     Indiana House table has four columns. The Senate tables have three, because they have no District column.
  3. Each cell is read with its column header, such as "Vote, Yes". The first cell is read as a row header with the
     person's link in it.
  4. Each cell is read with the person's name, not only "Yes, Yes, Yes".
  5. The row is read in column order. The column is named.
  6. Each person's link has its own name. A name without a link is read as plain text.
  7. Tab goes to the next link after the one you are on, and in the end out of the table. The table's scroll area is a
     single Tab stop before the first name.
  8. The sentence saying that only Indiana's members are listed is read before the table. The caption names Indiana's
     two U.S. senators.

  Each total is read as a label with its number. Dates are read as dates. Around the table you hear its name, but no
  extra "clickable" or "group".
- **Record:** The grid row, and the number of any part that fails.
- **Owner:** M2-08

### 7.8 Methodology and policy pages

- **Do:** Run the five checks on `/methodology`, `/methodology/contributor-license-agreement` and
  `/methodology/trademark-policy`. VoiceOver script: on `/methodology`, compare the headings list with the links under
  "Sections on this page", then follow one of those links and read on.
- **Expect:** The headings match the links. After you follow a link, reading goes on from that section.
- **Record:** The grid row.
- **Owner:** M2-03

### 7.9 Not-found page

- **Do:** Run the five checks on `/no-such-page`. VoiceOver script: listen when the page opens, then find the link home.
- **Expect:** The heading of step 1.5 is read soon after the page opens. You can reach the link home.
- **Record:** The grid row.
- **Owner:** M2-04

### 7.10 Print

- **Do:** Open the print preview of `/legislators/andre-carson`, `/bills/us/119/hr/1` and `/votes/in/2026/house/402`.
- **Expect:** The navigation, the skip link and any form are hidden. Tables are whole, and the heading row is repeated
  on each page. Addresses of links to other sites are printed after the link.
- **Record:** Pass or fail for each.
- **Owner:** M2-04, M2-08

## 8 What must not be possible

### 8.1 A cookie

- **Do:** After step 2.2, open devtools, then Application (in Safari: Storage).
- **Expect:** No cookies, no local storage and no session storage for the site. The site promises:

```expect
source: packages/web/src/server/methodology/methodology-copy.ts
- The site uses no cookies, no ads, no outside scripts or fonts, and no third-party analytics.
```

- **Record:** Anything listed.
- **Owner:** M2-09

### 8.2 A request to another site

- **Do:** In devtools, open Network and turn off the cache. Open one page of each type (steps 1.1, 1.5, 2.1, 3.1, 3.2,
  4.1, 5.1 and 6.1) and do step 2.2.
- **Expect:** Every request goes to the site's own host. None goes to the Census Bureau, because our server asks for
  you.
- **Record:** Any other host.
- **Owner:** M2-04, M2-29

### 8.3 An address in a web address

- **Do:** After step 2.2, look at the address bar, the browser's history and the title of the tab.
- **Expect:** No part of the address you typed.
- **Record:** Pass or fail.
- **Owner:** M2-09

### 8.4 A query carried through a redirect

- **Do:** Open `/legislators/?x=1`. Then open `https://www.` + the host + `/legislators?x=1`. Never use an address as
  the test value.
- **Expect:** Both end at `/legislators`, without `?x=1`.
- **Record:** Both final addresses. On a subdomain or a cloud host name there is no `www.` name: record that part as
  "not tested on a subdomain".
- **Owner:** M2-10, M2-22

### 8.5 TRACE

- **Do:** In a terminal, send a TRACE request, which asks a server to repeat what it received:
  `curl -s -o /dev/null -w '%{http_code}\n' -X TRACE "$O/"`
- **Expect:** `405`, which means the server refuses it.
- **Record:** The status.
- **Owner:** M2-10

### 8.6 Staging in a search engine

- **Do:** In a terminal, run `curl -sI "$O/" | grep -i x-robots-tag`
- **Expect:** On staging: `noindex, nofollow`. In production: no such line. The results page is never indexed in either.
- **Record:** The line shown, and which environment it was.
- **Owner:** M2-24

### 8.7 A lookup sent from another site

- **Do:** In a terminal, send the form the way a browser would from another site:

```bash
curl -s -o /dev/null -w '%{http_code}\n' "$O/lookup/results" \
  -H 'Origin: https://example.com' -H 'Sec-Fetch-Site: cross-site' \
  --data-urlencode 'address=1 Nonexistent Fixture Way, Nowhere, IN 46999'
```

- **Expect:** `403`, which means the site refuses it.
- **Record:** The status.
- **Owner:** M2-09, M2-30

### 8.8 A page without its security headers

- **Do:** In devtools, open Network, load `/`, choose the first request and read its response headers. Then do the same
  for `/no-such-page`. Or, in a terminal, run `curl -sI "$O/"` and `curl -sI "$O/no-such-page"`.
- **Expect:** The same set on both, also on the 404: `strict-transport-security`, `x-content-type-options: nosniff`,
  `referrer-policy: same-origin`, `x-frame-options: DENY`, `content-security-policy`, `permissions-policy` and
  `cross-origin-opener-policy: same-origin`. There is no `server` header. The settings below come from the server's
  configuration, which writes a header's name and value without a colon:

```expect
source: deploy/caddy/Caddyfile
- X-Content-Type-Options nosniff
- Referrer-Policy same-origin
- X-Frame-Options DENY
- frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'
- Cross-Origin-Opener-Policy same-origin
```

- **Record:** Any header that is missing or different, and on which page.
- **Owner:** M2-30, M2-10

### 8.9 A mail event from anyone but our mail provider

- **Do:** In a terminal, send an empty event to the address our mail provider (Postmark) reports bounces to:
  `curl -s -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' --data '{}' "$O/hooks/postmark"`
- **Expect:** `404`, whether or not mail is set up. Only the provider's own servers reach that page.
- **Record:** The status.
- **Owner:** M4-02

### What only a test can show

A request with an address in its path or query leaves no trace of that address in the server's access log. Do not try
this by hand: it would mean typing an address into a web address. The test sends such requests to the real server
configuration in a container and searches the log: `tools/deploy/caddyfile.access-log.adversarial.container.test.ts`
(M2-25). It needs Docker, and is skipped without it.

## 9 The email digest

**Use only a mailbox that belongs to you or that the operator gives you.** Every request sends a real email. Never write
the address, or a link from an email, in the results: whoever has the link can stop or start the email. This section
needs a site where mail is set up and the sign-up is open (`DIGEST_SIGNUP_OPEN=true` in the server's `host.env`, then
`sudo just-us-site-release --force`). While it is closed, do only this: the results page of step 2.2 has no sign-up
form, `/subscribe` is the not-found page of step 1.5, and every other step is "not tested". Do the steps in order. You get ten sign-up requests at once, then ten an hour. One mailbox gets at most three emails to
confirm in 24 hours.

### 9.1 The sign-up form

- **Do:** Submit the match address on `/lookup` and scroll past the five legislators. Follow the link about privacy, then
  go back. Then submit the no-match address.
- **Expect:** A form with one field after the match, and none on the no-match page. The privacy link goes to the section
  "What happens to your email address". The form does not show the street address. Its words:

```expect
source: packages/web/src/server/subscribe/subscribe-copy.ts
- Get an email digest
- We can email you what these legislators did: their floor votes, and new actions on bills they introduced or signed on
  to. We send it once a week while the Indiana General Assembly meets, and once a month otherwise. If there is nothing
  new to list, we send nothing.
- Email address
- Enter one email address. We will send it a link to confirm. We store your email address and your districts, not your
  street address.
- Read what happens to your email address
- Send me the link
```

- **Record:** Pass or fail.
- **Owner:** M4-01, M4-03

### 9.2 A mistake in the email address

- **Do:** In the form from step 9.1, type `a@b` and submit. Leave the field on the next page as it is.
- **Expect:** A page with the form again and the words below ("Error:" is in the tab's title). The message links to the
  field. The field is empty: the site does not repeat what you typed. You do not have to look up the address again.

```expect
source: packages/web/src/server/subscribe/subscribe-copy.ts
- Enter an email address in the form …
```

- **Record:** Pass or fail.
- **Owner:** M4-01

### 9.3 Asking for the digest

- **Do:** On the page from step 9.2, enter your test mailbox and submit. Open the email.
- **Expect:** The page below. It says the same whether or not we know the address. The email arrives in a few minutes.

```expect
source: packages/web/src/server/subscribe/subscribe-copy.ts
- Check your email
- If that address can get our digest, we sent it a link. Open the link and press the button to confirm. The link works
  for <hours> hours. If no email comes in a few minutes, check your spam folder.
```

```expect
source: packages/mail/src/messages/confirm-message.ts
- Confirm your email digest
- Someone asked us to send this address an email digest about the legislators for four Indiana districts.
- If that was you, open this link and press the button:
- The link works once, for <hours> hours.
- If it was not you, you can ignore this email. Nothing changes unless you confirm.
- To get no more digests from us, open this link:
- If someone enters this address in our form again, we will send one link to confirm, at most once a week.
```

- **Record:** Pass or fail, how long the email took, and whether it went to the spam folder.
- **Owner:** M4-01, M4-02

### 9.4 Confirming

- **Do:** Open the first link in the email. Press the button.
- **Expect:** Opening the link only shows a button. Nothing starts until you press it, because some mail programs open
  links on their own. Then the second page below.

```expect
source: packages/web/src/server/subscribe/subscribe-copy.ts
- Press the button to start your email digest.
- Start the digest
- You will get the email digest
- We will email you when your legislators have votes or bill actions to list. Every email has a link to stop.
```

- **Record:** Pass or fail.
- **Owner:** M4-01

### 9.5 A confirm link that does not work

- **Do:** Open the first link in the email again, change its last ten characters to `AAAAAAAAAA`, and press the button.
- **Expect:** The page with the button, then this page:

```expect
source: packages/web/src/server/subscribe/subscribe-copy.ts
- This link does not work
- The link may be more than <hours> hours old, or it may have been used already. Look up your street address to ask for
  a new one.
- Look up your address
```

- **Record:** Pass or fail.
- **Owner:** M4-01

### 9.6 Stopping the email

- **Do:** Open the second link in the email and press the button. Then open the link and press the button once more.
  Then open the first link of the same email and press its button.
- **Expect:** You never have to log in. The page below comes both times. After it, the same mailbox gets one email to
  confirm in seven days, however often someone asks. The used first link does not start the email
  again: it shows the page of step 9.5.

```expect
source: packages/web/src/server/subscribe/subscribe-copy.ts
- Stop the email digest
- Press the button to stop the email digest.
- Stop the digest
- You will get no more digests from us
- If someone enters this address in our form again, we will send one link to confirm, at most once a week. An email that
  was already on its way may still arrive.
```

- **Record:** Pass or fail.
- **Owner:** M4-01

### 9.7 The stop button of a mail program

- **Do:** In a terminal, send what a mail program sends when someone uses its own "unsubscribe" button. The link here is
  invented; do not put a real one in a terminal, because the terminal keeps it:

```bash
curl -s -o /dev/null -w '%{http_code}\n' --data 'List-Unsubscribe=One-Click' \
  "$O/unsubscribe/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
```

- **Expect:** `404`, which means that the site took the request and found no such subscription. `403` is a failure: then
  no mail program could stop our email.
- **Record:** The status.
- **Owner:** M4-01

### 9.8 Opening the sign-up address directly

- **Do:** Type `/subscribe` into the address bar. Then type `/unsubscribe`.
- **Expect:** The first one ends at `/lookup`. The second one is the not-found page of step 1.5.
- **Record:** Pass or fail.
- **Owner:** M4-01

### 9.9 The digest pages with a keyboard, a screen reader and zoom

- **Do:** Run the five checks of section 7 on the pages of steps 9.1, 9.2 and 9.4. Submit the form of step 9.2 with
  JavaScript turned off as well. VoiceOver script: open the headings list on the results page, then move to the email
  field; on the error page, start from the top; on the confirm page, move to the button.
- **Expect:** The form has its own heading after the legislators. The field is read with its label and its hint. On the
  error page the message is read first, its link goes to the field, and the field is read as invalid. Everything works
  the same without JavaScript.
- **Record:** One letter per check that failed (K, V, Z, M or C), and the page.
- **Owner:** M4-01

### 9.10 Deleting a subscriber

- **Do:** Ask the operator to delete your test mailbox: `sudo just-us-job subscriber-delete` on the server asks for the
  address. Then open the second link of the email from step 9.3 and press the button.
- **Expect:** The command prints `deleted` and never the address. The link no longer finds anything:

```expect
source: packages/web/src/server/subscribe/subscribe-copy.ts
- We could not find this subscription. If you still get email from us, write to
```

- **Record:** Pass or fail.
- **Owner:** M4-01, M4-02

## Phone checklist

**Never type a real home address. Use only the [test addresses](#before-you-start).**

- [ ] 1.1 Open the home page
- [ ] 2.1 Open the lookup form
- [ ] 2.2 Look up the Statehouse
- [ ] 2.3 Look up the Statehouse, wrong ZIP
- [ ] 2.5 Look up the no-match address
- [ ] 2.7 Submit the empty form
- [ ] 3.1 Open the list of legislators
- [ ] 3.2 Open André Carson's page
- [ ] 3.4 Open Aaron Freeman's page
- [ ] 4.1 Open the bill H.R. 1
- [ ] 4.4 Open Indiana's HB 1001
- [ ] 5.1 Open a U.S. House vote
- [ ] 5.8 Open an Indiana House vote
- [ ] 6.1 Read how the site works
- [ ] 6.2 Read the footer's date

**Results from a phone.** Write one line per step: the step number, pass or fail, and a few words. Start with the site,
the date, the phone and the browser. For example:

```text
Site, date, iPhone 15, Safari 18
1.1 pass
2.3 fail: no notice about the ZIP code
```

## Results template

Copy from here to the end of the accessibility grid into your results file. Leave out the instructions.

Date: · Site: · Build sha (`gitRevision`): · Built at: · Browser and version: · Device and OS: · Screen reader: · Time taken:

"Result" is pass, fail or not tested. "Card to file against" starts as the step's owner. When that card is done, the
orchestrator files a new card that links to it.

### Step results

| Step | Result | Notes | Card to file against |
|---|---|---|---|
| 0.1 | | | |
| 0.2 | | | |
| 1.1 | | | |
| 1.2 | | | |
| 1.3 | | | |
| 1.4 | | | |
| 1.5 | | | |
| 1.6 | | | |
| 1.7 | | | |
| 1.8 | | | |
| 2.1 | | | |
| 2.2 | | | |
| 2.3 | | | |
| 2.4 | | | |
| 2.5 | | | |
| 2.6 | | | |
| 2.7 | | | |
| 2.8 | | | |
| 2.9 | | | |
| 2.10 | | | |
| 2.11 | | | |
| 2.12 | | | |
| 3.1 | | | |
| 3.2 | | | |
| 3.3 | | | |
| 3.4 | | | |
| 3.5 | | | |
| 3.6 | | | |
| 3.7 | | | |
| 3.8 | | | |
| 3.9 | | | |
| 4.1 | | | |
| 4.2 | | | |
| 4.3 | | | |
| 4.4 | | | |
| 4.5 | | | |
| 5.1 | | | |
| 5.2 | | | |
| 5.3 | | | |
| 5.4 | | | |
| 5.5 | | | |
| 5.6 | | | |
| 5.7 | | | |
| 5.8 | | | |
| 5.9 | | | |
| 6.1 | | | |
| 6.2 | | | |
| 6.3 | | | |
| 6.4 | | | |
| 6.5 | | | |
| 7.1 | | | |
| 7.2 | | | |
| 7.3 | | | |
| 7.4 | | | |
| 7.5 | | | |
| 7.6 | | | |
| 7.7 | | | |
| 7.8 | | | |
| 7.9 | | | |
| 7.10 | | | |
| 8.1 | | | |
| 8.2 | | | |
| 8.3 | | | |
| 8.4 | | | |
| 8.5 | | | |
| 8.6 | | | |
| 8.7 | | | |
| 8.8 | | | |
| 8.9 | | | |
| 9.1 | | | |
| 9.2 | | | |
| 9.3 | | | |
| 9.4 | | | |
| 9.5 | | | |
| 9.6 | | | |
| 9.7 | | | |
| 9.8 | | | |
| 9.9 | | | |
| 9.10 | | | |

### Accessibility grid

Write pass, fail or not tested in each cell, and put the details in the notes of the step's row above.

| Step | Page | K | V | Z | M | C |
|---|---|---|---|---|---|---|
| 7.1 | Home | | | | | |
| 7.2 | Lookup form | | | | | |
| 7.3 | Lookup results | | | | | |
| 7.4 | Legislators index | | | | | |
| 7.5 | Legislator | | | | | |
| 7.6 | Bill | | | | | |
| 7.7 | Vote | | | | | |
| 7.8 | Methodology and policy pages | | | | | |
| 7.9 | Not-found page | | | | | |

## Appendix A: Verified by test only

A person cannot cause these on purpose. The tests named here cover them.

| Outcome | What a resident would see | Why not by hand | Test |
|---|---|---|---|
| Found in the 2020 Census list | The results page, which names the 2020 list and explains why | No public address is known to be missing from the current list only | `packages/web/src/lookup-route.integration.test.ts` |
| Outside Indiana (also step 2.6) | A page saying the site covers Indiana only | The address in step 2.6 has not been checked against the Census | `packages/web/src/server/lookup/lookup-response.test.ts` |
| A district layer is missing | A page saying we cannot find your legislators right now | The Census answer would have to be incomplete | `packages/web/src/server/lookup/lookup-view-model.test.ts` |
| A placeholder district | A page saying the address is outside every district of one kind | It needs a place on water or at the edge of a map | `packages/web/src/server/lookup/lookup-view-model.test.ts` |
| Busy (503) | A page asking you to try again in a minute | It needs many lookups at the same moment | `packages/web/src/server/lookup/handle-lookup-request.test.ts` |
| Census not answering (503) | A page saying this is usually temporary | The Census service would have to be down | `packages/web/src/server/lookup/handle-lookup-request.test.ts` |
| The visitor left (503) | Nothing: the browser has gone | Nobody is there to see the page | `packages/web/src/server/lookup/handle-lookup-request.test.ts` |
| A Census answer we cannot read (502) | A page saying something went wrong on our side | The Census would have to change its format | `packages/web/src/server/lookup/lookup-outcome.test.ts` (which error becomes which outcome), `packages/web/src/server/lookup/lookup-response.test.ts` (status) |
| A district we have no record of (500) | The same page | Our own district table would have to be wrong | `packages/web/src/server/lookup/lookup-outcome.test.ts`, `packages/web/src/server/lookup/lookup-response.test.ts` |
| Any other failure (500) | The same page | It needs a defect | `packages/web/src/server/lookup/handle-lookup-request.test.ts` |
| The lookup or a digest page is restarting (503) | A short page saying that every legislator, bill and vote page still works | It lasts a few seconds during a release | `tools/deploy/caddyfile.container.test.ts` |
| Our mail service or our database is away (503) | A page saying sign-up is not working, or that we could not confirm or stop right now | A part of the server would have to be down | `packages/web/src/server/subscribe/subscribe-response.test.ts`, `packages/web/src/subscribe-route.integration.test.ts` |
| An address that reported our email as spam asks again | "Check your email", the same page as for everyone, and no email | It needs a real spam report | `packages/web/src/server/subscribe/subscribe-response.test.ts` |
| An address typed into a web address | Nothing: the request leaves no trace of it in the access log | The log is on the server, and nobody should type an address into a web address | `tools/deploy/caddyfile.access-log.adversarial.container.test.ts` |

The words on these pages, in case you meet one:

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- The Census Bureau found it in its 2020 Census address list.
- We could not find your districts
- The lookup is busy
- The Census address service is not responding
- Something went wrong
```

```expect
source: deploy/caddy/Caddyfile
- This page is restarting
```

## Appendix B: Curl recipes

A browser's form never sends these requests, so they need a terminal. `O` is the site's address, set in "Before you
start". None of them sends an address. Each response also carries a page with these words:

```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- Use the lookup form
- This page only accepts the lookup form.
- Go to the lookup form
```

### B1 405, a method the page does not accept

Expect status 405 and the header `Allow: POST`.

```bash
curl -si -X PUT "$O/lookup/results" | head -20
```

### B2 413, a form that is too large

Expect `413`. The recipe sends 17,000 bytes; the limit is 16 KiB (16,384 bytes).

```bash
head -c 17000 /dev/zero | tr '\0' 'a' | curl -s -o /dev/null -w '%{http_code}\n' "$O/lookup/results" -H 'Content-Type: application/x-www-form-urlencoded' --data-binary @-
```

### B3 415, a body that is not a form

Expect `415`.

```bash
curl -s -o /dev/null -w '%{http_code}\n' "$O/lookup/results" -H 'Content-Type: application/json' -d '{}'
```

### Verified locally on 2026-12-28

Run against a local build of this site, on a developer's machine, with `packages/web/scripts/serve-web.ts` and recorded
Census answers in place of the live Geocoder. Caddy, the web server in front of the real site, was not part of it. The run was
made before M2-25, M2-29 and M2-30 were merged into this branch, and was not repeated after.

| What | Result |
|---|---|
| B1 | 405, `allow: POST`, the "Use the lookup form" page |
| B2 | 413, the same page |
| B3 | 415, the same page |
| Step 8.7 | 403 |
| Step 2.11 | 303 to `/lookup`, with and without a query |
| Steps 2.8, 2.9 and 2.10, sent with curl | 422 for 101 letters, for three spaces and for 1,001 letters, each with the right title |
| Every example page in sections 3 to 5 | 200; headings and key sentences in the HTML match the step. Links were not followed |
| The three pages of section 6, `/robots.txt` and `/sitemap.xml` | 200 |
| `/no-such-page` | 404 |

Not covered by this run: steps 1.3, 1.4, 8.4, 8.5, 8.6, 8.8 and 8.9, which Caddy answers, and everything that needs a real
browser, a phone or a screen reader.

## Appendix C: Coverage

A test compares these tables with the site's code. A dash means "nothing of this kind".

### Routes

Files are under `packages/web/src/pages`.

| Route file | Steps | Recipes | Test files |
|---|---|---|---|
| `index.astro` | 1.1, 2.9, 7.1 | — | — |
| `404.astro` | 1.5, 7.9 | — | — |
| `lookup.astro` | 2.1, 2.7, 2.8, 7.2 | — | — |
| `lookup/results.astro` | 2.2, 2.3, 2.4, 2.5, 2.6, 2.9, 2.10, 2.11, 2.12, 7.3, 8.7, 9.1 | B1, B2, B3 | — |
| `subscribe.astro` | 9.2, 9.3, 9.8, 9.9 | — | `packages/web/src/subscribe-route.integration.test.ts` |
| `subscribe/confirm/[token].astro` | 9.4, 9.5, 9.9 | — | `packages/web/src/subscribe-route.integration.test.ts` |
| `unsubscribe/[token].astro` | 9.6, 9.7, 9.10 | — | `packages/web/src/subscribe-route.integration.test.ts` |
| `legislators/index.astro` | 3.1, 7.4 | — | — |
| `legislators/[slug].astro` | 1.2, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 7.5 | — | — |
| `bills/[jurisdiction]/[session]/[type]/[number].astro` | 4.1, 4.2, 4.3, 4.4, 4.5, 7.6 | — | — |
| `votes/[...vote].astro` | 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 7.7 | — | — |
| `methodology.astro` | 6.1, 6.3, 7.8 | — | — |
| `methodology/[slug].astro` | 6.4, 6.5, 7.8 | — | — |
| `robots.txt.ts` | 1.7 | — | — |
| `sitemap.xml.ts` | 1.7 | — | — |
| `sitemap-[group].xml.ts` | 1.7 | — | — |
| `share/[image].png.ts` | 1.8 | — | — |
| `hooks/postmark.ts` | 8.9 | — | `tools/deploy/caddyfile.webhook.container.test.ts` |

### Lookup outcomes

| Outcome | Steps | Recipes | Test files |
|---|---|---|---|
| `resolved/current` | 2.2, 2.3 | — | — |
| `resolved/census2020` | — | — | `packages/web/src/lookup-route.integration.test.ts` |
| `no-match` | 2.5 | — | — |
| `ambiguous` | 2.4 | — | — |
| `outside-indiana` | 2.6 | — | `packages/web/src/server/lookup/lookup-response.test.ts` |
| `layer-missing` | — | — | `packages/web/src/server/lookup/lookup-view-model.test.ts` |
| `placeholder-district` | — | — | `packages/web/src/server/lookup/lookup-view-model.test.ts` |
| `invalid-address` | 2.7, 2.8, 2.9 | — | — |
| `malformed-form` | 2.10 | — | — |
| `body-too-large` | — | B2 | — |
| `unsupported-content-type` | — | B3 | — |
| `method-not-allowed` | — | B1 | — |
| `rate-limited` | 2.12 | — | — |
| `busy` | — | — | `packages/web/src/server/lookup/handle-lookup-request.test.ts` |
| `census-unavailable` | — | — | `packages/web/src/server/lookup/handle-lookup-request.test.ts` |
| `client-gone` | — | — | `packages/web/src/server/lookup/handle-lookup-request.test.ts` |
| `census-contract-violation` | — | — | `packages/web/src/server/lookup/lookup-outcome.test.ts`, `packages/web/src/server/lookup/lookup-response.test.ts` |
| `district-reference` | — | — | `packages/web/src/server/lookup/lookup-outcome.test.ts`, `packages/web/src/server/lookup/lookup-response.test.ts` |
| `failed` | — | — | `packages/web/src/server/lookup/handle-lookup-request.test.ts` |
| `redirect` | 2.11 | — | — |
| `restarting` | — | — | `tools/deploy/caddyfile.container.test.ts` |

## Appendix D: Known gaps

- No screen-reader pass has been recorded yet. M2-06, M2-07, M2-08, M2-09 and M2-15 still owe one. The first
  run of this runbook records them (steps 7.2 to 7.7), and the orchestrator copies the outcome to those cards.
- No device with iOS 15, or Safari before 16.4, is available yet. Until there is one, step 0.2 is "not tested", and the
  fix in M2-30 rests on its automated tests.
- `just check` does not check lookup result pages in a browser: M2-31.
- Some states are not in the example data, so they have no step: a vacant seat, a bill whose sponsor details are not
  loaded yet, a bill with no actions, an Indiana vote without a roll-call number, a voter's name without a link, and an
  empty database.

## Appendix E: Keeping this document true

`packages/web/src/user-journey-runbook.test.ts` reads this file in `just test` and `just check`. It fails when a quoted
sentence is no longer in its source file, when a route or a lookup outcome has no row in Appendix C, or when a step, a
recipe, a test file or a card named here does not exist.

**When it fails.** The message gives the line in this file. If the site's words changed on purpose, change the quote
here in the same commit. If they did not, the site has a defect.

**Quotes** go in a fenced block that starts at the left margin:

````markdown
```expect
source: packages/web/src/server/lookup/lookup-copy.ts
- Your legislators
- Legislators serving on <date>.
- The ZIP code in this match is different from the one you entered.
  Check that this is your address.
```
````

- `source:` is one path from the top of the repository. A step that quotes two files has two blocks.
- A quote is the whole text between two quotation marks, tags or braces in the source. A long quote may wrap.
- `<date>` stands for exactly one `${…}` in the source.
- `…` at the start or the end means that the source text goes on there. Such a quote needs at least 12 characters of the
  source's own text.
- In a configuration file such as the Caddyfile, a quote may also be one whole line, or the quoted value after its first
  word.
- An apostrophe, or a quotation inside a sentence, does not end a quote: write the sentence to its end.
- Block, markup and template comments in the source do not count, and neither do whole `//` lines. A `//` comment after code on the same line
  does count, because the test cannot tell it from the `//` in a web address. In a `.md` source, `#` lines count,
  because they are headings.
- A quote that occurs twice in its file is a weak pin: if one copy changes, the other still matches. The role headings
  in step 3.4 are like this, because `legislator-copy.ts` uses the same words again as `activityVerb`. Prefer a longer
  sentence where there is one.
- Text that is not ours, such as names, dates, Census answers and a browser's own messages, goes in the sentence after
  **Expect**, marked "data, may differ" where it can change.

**When you add or remove a quote,** set `QUOTE_COUNT` in the test to the new number. The count is exact, so that a quote
lost by accident is noticed.

**Known limit: a longer neighbour.** The test compares text and does not read code. It cannot see that a sentence was
made longer by something next to it: a second string (`'Too many lookups' + ' today'`), another tag, or a `{value}`. If
you change copy that way, check its step here yourself.

The test proves that the words are in the file, not that the page shows them. The page tests check that.

**Steps** have a `### <section>.<number> <title>` heading and four labels, **Do**, **Expect**, **Record** and
**Owner**, each once and with words on its own line. An `expect` block opens with exactly three backticks and
`expect`; any other fence that starts with that word is an error. The owner is one or more card ids.

**Lists.** A new step also needs a row under "Step results". Keep the headings "Step results", "Accessibility grid",
"Phone checklist", "Routes" and "Lookup outcomes": the test finds the tables by them. A checklist line has at most 45
characters after the step id. A new route or outcome needs a row in Appendix C.
