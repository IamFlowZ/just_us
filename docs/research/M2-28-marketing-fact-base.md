# M2-28 research: marketing fact base

Date: 2026-12-28. Card: `kanban/cards/M2-28-marketing-copy-kit.md`. No request was made to any live site or API.
The database was read with SELECT only, in a read-only session.

Source tags: **[code]** read in this checkout (file:line or file); **[doc]** a repo document or card log;
**[db]** local database `justus_production` (the dev `justus` database gave identical counts), 2026-12-28;
**[task]** from the research brief, not verified.

Path prefixes: `web/` = `packages/web/src/`. `MC` = `web/server/methodology/methodology-copy.ts`.

## 1. Summary

1. The home meta description says "Plain-English summaries". Summaries are official text, word for word. See 8.1.
2. just-us.fyi runs as the `staging` environment, which sends `X-Robots-Tag: noindex, nofollow`. See 8.2.
3. The code is AGPL-3.0 but **not published**. No repository link exists (`MC:41-59`).
4. M2-25 will make two privacy sentences false as written (`MC:77-78`, `MC:217`).
5. No manual screen-reader pass is recorded. It is still owed for the page types.
6. Vote history is short: federal from 2025-01-03, Indiana from 2025-11-18.
7. Federal CRS summaries cover 1,304 of 2,993 tracked bills; LSA digests cover 871 of 935 [db].
8. No email digest, account or sign-up exists (`MC:84-85`).
9. No licence for the site's own content is decided (`docs/design/M2-03-methodology-page.md:54`).
10. The methodology page has no sentence headed "neutrality". The rule text is in the trademark policy and CLAUDE.md.

## 2. What the site does

| Fact | Exact source text or detail | Source |
|---|---|---|
| Purpose | "This site shows what Indiana's lawmakers have done. It lists the bills they introduced or signed on to, and how they voted on the floor of their chamber." | `MC` "what-this-site-shows" [code] |
| Coverage | 150 members of the Indiana General Assembly (100 House, 50 Senate) and 11 members of Congress (9 U.S. House, 2 U.S. Senate) | `MC:126` [code]; seat counts confirmed 9/2/100/50 [db] |
| Five legislators | "your U.S. Representative, your two U.S. Senators, your Indiana State Senator, and your Indiana State Representative" | `MC:129` [code] |
| Not government | "This is not a government website. Every fact on it comes from a public source:" | `MC:131` [code] |
| Page types | home, lookup, legislators index, legislator, bill, vote, methodology, two policy documents, 404 | `web/server/page-types.ts` [code] |
| Legislator page lists | 10 most recent bills per role, 20 most recent roll calls | `web/server/read-models/legislator-page-limits.ts` [code] |
| Index | "Everyone who represents Indiana in Congress and in the Indiana General Assembly, listed by chamber. Choose a name to see their bills and votes." Includes a "Former members" group | `web/server/legislator-index/legislator-index-copy.ts` [code] |
| Official link | "Each bill and vote page links to the official record it came from. If our page and the official record disagree, the official record is correct." | `MC` [code] |
| Summaries | "Every bill summary on this site was written by a government office. We show it word for word, with its paragraphs and lists. We do not write, shorten, or rewrite summaries, and no software writes them." | `MC:162` [code] |
| Summary authors | Congressional Research Service (federal), Legislative Services Agency digests (Indiana) | `MC` "summaries" [code]; `CLAUDE.md:13` |
| Missing summaries | "Some bills have no official summary yet." The page says so and links to the bill text | `MC` "summaries" [code] |
| Federal bill scope | Only bills an Indiana member introduced or signed on to, or that came up in a recorded vote; only Indiana sponsors are listed | `MC` "accuracy" [code] |
| Federal vote pages | Only Indiana's members are listed; totals count the whole chamber | `MC` "accuracy" [code] |
| Unmatched names | Indiana vote records use last names; an uncertain match is shown as printed, without a link | `MC` "accuracy" [code] |
| Not shown | "We do not show committee votes or voice votes." | `MC` [code] |

**Coming (M4), not live.** Planned: an email digest, "weekly during session, monthly otherwise, skipped when nothing
significant happened" (`CLAUDE.md:12`); magic-link sign-up, one-click unsubscribe (`docs/plan/milestone-2.md:147-151`)
[doc]. The email provider is not decided and no date is set. "digest" also means the LSA's Indiana bill digest on
the site today.

**Out of scope at launch** (`CLAUDE.md:20`): SMS, native app, user accounts (magic links only), other states,
committee votes, contact-your-legislator, election tools, watchlists.

## 3. Privacy

Quoted from the source. Lookup form and home page:

> "We send your address to the U.S. Census Bureau to find your districts. We do not save it."
> (`web/server/lookup/lookup-copy.ts:35`)

Methodology, section "What happens to an address you enter" (`MC:205-219` and following):

- "Our server sends your address to one place: the U.S. Census Bureau's Geocoder. Your browser does not contact the Census Bureau." (`MC:205`)
- "We never store your address or write it in a log. The address travels inside the form, never in the page's web address. The results page is not stored by your browser's cache or by search engines." (`MC:208`)
- The lookup log line "records when it happened, which server wrote it, which districts the lookup found, and whether it worked", plus which Census list matched, match and lawmaker counts, and duration. "It never records your address, your IP address, or anything else about you."
- "We do not save your IP address." A rate-limit count sits in memory under a scrambled code; it stops applying ten minutes after the last lookup and is removed at the next lookup by anyone, or at restart.
- **[changes with M2-25]** "Apart from lookups, our web server does not log visits. It does not record IP addresses or which pages people view." (`MC:217`)
- "There are no accounts and no sign-ups. We do not ask for your name or your email address." (`MC:84-85`, changes with M4)
- **[changes with M2-25]** "The site uses no cookies, no ads, no analytics, and no outside scripts or fonts." (`MC:77-78`) "Every page works without JavaScript."

Stored versus never stored:

- Trademark policy: "From an address, it stores only the resolved districts." / "It never stores addresses, coordinates, ZIP codes, or IP addresses." / "It uses no third-party scripts or trackers." (`TRADEMARK-POLICY.md`, "When a copy may use the name")
- `CLAUDE.md:22`: "we store resolved districts, never addresses, coordinates, ZIPs, or IPs."
- What happens today: with no accounts, no per-visitor row is written to the database. District codes appear in the lookup log line.
- The methodology page does not mention coordinates or ZIP codes by name.
- On the 2020-list fallback the server calls the Census again, including with the matched point (`CLAUDE.md:81`). The recipient is still only the Census Bureau.

M2-25 (status research) keeps method, path, status, size, referrer host and response time, without IP, user agent,
cookie, query or body, and folds them into daily counts per path (`kanban/cards/M2-25-...md`) [doc].

Contact, operator, ownership:

| Fact | Text | Source |
|---|---|---|
| Corrections address | dakota.lewallen17@gmail.com | `web/server/methodology/site-operator.ts` (`CORRECTIONS_EMAIL_ADDRESS`) [code] |
| Reply time | "We aim to reply within two weeks." (an aim, not a promise) | same file; `MC:250` |
| What to include | "Include the web address of the page and what looks wrong." | `MC` "accuracy" |
| Who | "One person built this site and runs it: Dakota Lewallen, a software engineer. It is a personal project." | `MC` "who-runs-this" |
| Ties | "The site is not connected to any political party, campaign, or lawmaker. No employer has a part in it." | `MC:287` |
| Status | "runs the site as an individual. It is not a company or a nonprofit." | `MC` "who-runs-this" |
| Funding | "pays for the site personally and takes no money from anyone else. If enough people find it useful, it may become a nonprofit later." | `MC:293` |
| "Just me" | Dakota's answer behind the above | `docs/plan/launch-questions-for-dakota.md` §2 [doc] |
| Rights holder | Dakota Lewallen (name and contributor licence) | `site-operator.ts`, `MC:273` |
| CLA | Version 1, December 21, 2026. `CLA.md`; page `/methodology/contributor-license-agreement` | [code] |
| Trademark policy | Version 1, December 21, 2026. `TRADEMARK-POLICY.md`; page `/methodology/trademark-policy` | [code] |

## 4. Neutrality

Rule text:

- `CLAUDE.md:15-16`: "**Neutrality is a hard requirement: describe effects, never judge them.**"
- `TRADEMARK-POLICY.md`, "Second, the neutrality rule": "Every bill summary it shows is official text, word for word." / "It shows no summaries written by software, and no editorial text that judges a bill or a lawmaker."
- Footer on every page: "We describe what legislators did using official records." (`web/components/site-footer.astro`)
- Methodology: "We copy facts from our sources. We do not change them." and, under open source, "A copy of this site that changes its rules on privacy or neutrality has to use a different name." It has no separate neutrality section.

Checker: `web/testing/plain-language.ts` [code].

| Export | Value |
|---|---|
| `MAX_WORDS_PER_SENTENCE` | 25 |
| `MAX_MEAN_WORDS_PER_SENTENCE` | 16 |
| `BANNED_IDIOMS` | on the record; fall through the cracks; at a glance; in a nutshell |
| `JUDGEMENT_WORDS` | controversial, landmark, historic, radical, extreme, partisan, bipartisan, good, bad, great, terrible, best, worst, unfortunately, fortunately, should, must, unbiased, objective, trustworthy, trusted, conservative, liberal, progressive, corrupt (whole words, any case) |
| `BRITISH_SPELLINGS` | licence, labelled, organisation, organise, favour, colour, behaviour |
| functions | `sentencesOf`, `wordCount`, `sentencesOverLimit`, `meanWordsPerSentence` |

Stricter lists exist in other tests and are not exported:

- `web/methodology-claims.adversarial.test.ts:60` adds failed, failure, sweeping, heroic, shameful, obstruct*, reckless, dangerous, woke, pro-life, pro-choice, anti-* and others.
- `web/acceptance/legislator-page.acceptance.test.ts:368` adds bold, brave, win(s), victory, defeat, only, merely, even, just, still. "just" would match the product name.
- `web/server/vote-page/vote-page.adversarial.test.ts:612` adds sadly, finally, narrowly, blocked, killed, gutted, slammed.

How it runs: Vitest (`just test`, project `web`), for example
`web/server/methodology/methodology-copy.test.ts` and `policy-documents.test.ts`. No command line tool exists.

Reuse over Markdown: the functions take plain strings. `web/testing/markdown-plain-text.ts` `readMarkdownPlainText`
reads only `#`/`##` headings, `- ` lists, paragraphs, links and code spans. It throws on `###`, numbered lists,
emphasis, quotes and raw HTML. It does not handle tables or footnotes: a table reads as one long paragraph, and a
marker such as `.[^1]` stops the sentence splitter from splitting there. The card asks for source footnotes.
Headings and list items each count as a sentence in the mean.

## 5. Accessibility: what is tested

Say "tested for", against WCAG 2.2 AA (stated as the target in `CLAUDE.md`, "Accessibility").

| Claim | Check | Source |
|---|---|---|
| Automated axe checks, WCAG 2.0/2.1/2.2 A and AA plus best practice, light and dark, colour contrast and target size | `just a11y-browser`: the first and the largest page of each page type, not every page | `packages/web/scripts/a11y-browser.ts:31`; `justfile:265-268` |
| Reflow with no horizontal scroll at 320 px (WCAG 1.4.10, the 400% zoom case) | same | same |
| No running animation under reduced motion | same; also `audit-dist` `reduced-motion-rule` | same |
| Colour token pairs meet 4.5:1 text, 3:1 non-text | `web/design/contrast.test.ts`, `contrast-requirements.ts` | [code] |
| Valid HTML, document structure, skip link, internal links | `just web-check`: html-validate, `audit-dist` over every built page | `justfile:253-263` |
| Static pages carry no JavaScript; no third-party script or asset | `audit-dist` (`javascript-on-static-page`, `third-party-script`, `third-party-asset`) | `packages/web/scripts/audit-dist.ts` |
| Pages and forms work without JavaScript | the form is a plain POST; `/lookup` adds a script that only enhances it | `web/components/lookup/lookup-form.vue` |
| Component and route axe tests | `*.a11y.test.ts` (jsdom) | [code] |
| Self-hosted font | Atkinson Hyperlegible Next (`@fontsource-variable/...`) | `web/styles/global.css:8,45` |
| Weight budgets, gzip level 9 (HTML + stylesheets + scripts) | 60 KiB for home, 404, index, legislator, vote, methodology and policy pages; 80 KiB bill; 90 KiB lookup; 40 KiB fonts (woff2, latin) | `web/server/page-types.ts:31-39`; `check-page-weight.ts` |

Measured figures from card logs [doc]: legislator pages at most 9.4 KiB (M2-06); vote pages about 13 KiB at worst
(M2-08, comment in `page-types.ts`).

**Not done:** manual VoiceOver passes. M2-06, 07, 08 and 09 record "VoiceOver pass still owed by Dakota", and the
answers in `launch-questions-for-dakota.md` §3 are blank. No 400% zoom or assistive-technology test by a person is
recorded. No conformance audit by a third party is recorded.

## 6. Data sources, cadence, counts

| Official name (as the site writes it) | Supplies | Link on methodology page |
|---|---|---|
| Congress.gov, run by the Library of Congress | federal bills, sponsors, actions, official summaries, text links, U.S. House votes | https://www.congress.gov/ |
| The U.S. Senate's website | U.S. Senate votes | https://www.senate.gov/ |
| Open States (collects from the Indiana General Assembly's website, https://iga.in.gov/) | Indiana lawmakers, bills, authors, sponsors, actions, text links, digests, floor votes | https://openstates.org/ |
| The U.S. Census Bureau's Geocoder | address to district numbers | https://geocoding.geo.census.gov/ |

GovInfo is deliberately not named on the page: the site does not contact it today (`methodology-copy.test.ts`).
Open States is not an official government source.

Cadence, page text (`MC:183`): "We check Congress.gov and the U.S. Senate about once an hour. We check Open States
once a day, and we re-check all Indiana bills once a week. The site is rebuilt after each check that finds something
new, and at least once a day."

Timers (`deploy/systemd/*.timer`): federal hourly at :17 UTC; Indiana daily 06:30 Indianapolis; Indiana full Sunday
05:00; site release daily 04:00 as the floor. Page caveats: an Indiana floor vote "can take a few days to appear
here, and sometimes up to a week"; CRS summaries "can take weeks or months".

Counts [db]. This is the laptop copy, last successful ingest 2026-12-21. It is **not** a staging reading.

| Figure | Count |
|---|---|
| Legislator records | 198 (11 federal; 187 Indiana, of whom 150 active) |
| Seats with a serving member today | 9 U.S. House, 2 U.S. Senate, 100 IN House, 50 IN Senate |
| Bills | 3,928 (2,993 119th Congress; 935 Indiana 2026 session) |
| Roll call votes | 2,280 (U.S. House 676, U.S. Senate 915, IN House 388, IN Senate 301) |
| Federal vote dates | 2025-01-03 to 2026-09-30 |
| Indiana vote dates | 2025-11-18 to 2026-02-27 |
| Bills with a current official summary | federal 1,304 of 2,993; Indiana 871 of 935 |

Staging, from `kanban/cards/M2-10-deploy-slice-staging.md` log [doc]:

- **6,844 pages** (2026-12-22, deploy of 1e237df). This is the latest recorded figure.
- 2026-12-22 also: the Indiana 2027 session was live upstream; 81 bills and 81 digests were ingested.
- No `just-us-status` output with legislator, bill or vote counts is recorded. Current staging counts are unknown
  from the repo, and the federal catch-up and hourly runs since then have changed them.

## 7. Key dates

| Date | Event | Source |
|---|---|---|
| 2026-11-03 | Election | `CLAUDE.md:17-19` |
| 2026-11-04 | New state legislators take office | same |
| 2026-11-17 | Organization Day | same; `docs/research/census-geocoder-and-indiana-context.md:200` |
| 2027-01-03 | 120th Congress convenes | `CLAUDE.md` |
| January 2027 | Launch with the Indiana 2027 session | `CLAUDE.md` |
| no later than 2027-01-25 | Session reconvenes. The exact day is set by leadership; press reports said early January | research doc above, `:201` [doc, not re-checked] |
| 2027-04-29 | Adjournment deadline (budget session) | `CLAUDE.md`; research doc `:202` |

On 2026-12-28, Nov 3, 4 and 17 are past. Operator work is scheduled for Jan 3-4, 2027 to switch ingest to the 120th
Congress (`launch-questions-for-dakota.md` §4), and the Census layer names change then. Until it is done, "current"
federal members may lag.

## 8. Name, domain, tagline, licence, conventions

### 8.1 Tagline and metadata as shipped

| Place | Text | Source |
|---|---|---|
| Site name (header, title suffix) | `just us` (lowercase, one space) | `web/server/document-title.ts:10` |
| Home `<title>` | "What your Indiana legislators did \| just us" | `web/pages/index.astro:18` |
| Home meta description | "Plain-English summaries of the bills your Indiana legislators wrote and how they voted." | `web/pages/index.astro:19` |
| Home intro | "Find out what your state and federal legislators have done: the bills they wrote or supported, and how they voted." | `web/pages/index.astro:23-24` |
| Lookup meta | "Enter your address to find your U.S. Representative, U.S. Senators, State Senator, and State Representative." | `lookup-copy.ts` |
| Footer | "We describe what legislators did using official records. Read how this site works." | `site-footer.astro` |

No other tagline exists. The meta description conflicts with `MC:162` and the summaries section: the site shows
official CRS and LSA text word for word and writes no summaries. The text is not rewritten into plain English.
The same phrase appears in `README.md:3` and in the opening of `CLAUDE.md`. M2-29 (research) may change the home
meta description. The home intro's "supported" is wider than "signed on to".

### 8.2 Domain

- just-us.fyi, registered at Namecheap; `https://just-us.fyi/` served 200 with a Let's Encrypt certificate on
  2026-12-22; `www` redirects to it (M2-10 log) [doc].
- The box runs with `JUST_US_ENVIRONMENT=staging`, so Caddy sends `X-Robots-Tag: noindex, nofollow`
  (`deploy/caddy/Caddyfile:58-59`; `deploy/env/host.env.example:6`). The smoke test passed that check after the
  domain was set. Not re-checked live for this report.
- The public announcement is listed under M5 launch hardening, with a production instance and a privacy policy
  (`docs/plan/milestone-2.md`, "Milestones after this one").

### 8.3 How others may write the name (`TRADEMARK-POLICY.md`)

- "just_us" and "just us", and any logo, belong to Dakota Lewallen. They are unregistered common-law trademarks, so
  no registered mark symbol applies.
- A copy of the code may use the name, or say "based on just_us", only if it keeps the privacy and neutrality rules.
  Otherwise it uses a different name and may not suggest endorsement.
- Plain attribution ("derived from code by just_us") is always allowed.
- The policy covers copies of the code. It states nothing about press or partner mentions.
- The policy and CLA write `just_us`; the site's header and titles write `just us`. The card goal writes `just us`.
- An Indiana nonprofit called "Just Us Civil Rights" exists (`docs/research/domain-and-name-options.md`) [doc].

### 8.4 Licence

- Code: GNU Affero General Public License, version 3 (`LICENSE`; `MC` "open-source").
- "The code is not published yet. A link will appear here when it is." `REPOSITORY_URL` is null (`MC:41`). "Once it
  is published, anyone may read it, copy it, and run their own version."
- Site content: no content licence is decided.
- Upstream: US government works for Congress.gov and senate.gov; Open States data CC0 (from docs, not re-verified:
  `docs/research/licence-and-methodology.md:17,178`).

### 8.5 Copy conventions

- "we", "our server", "you", "your lawmakers". "this site" more often than the name; body copy on the methodology
  page calls it "This site". The policy documents say "just_us".
- "lawmakers" in methodology prose; "legislators" in navigation, headings, footer, meta and lookup results. Both are
  in use.
- Offices: "U.S. Representative", "U.S. Senator", "State Senator", "State Representative" (lookup);
  "Indiana State Senator", "Indiana State Representative" (legislator pages, `legislator-copy.ts`).
- Verbs: "introduced or signed on to", "how they voted". Role words: sponsored, cosponsored, authored, coauthored.
- The site copy does not address people as "residents", "Hoosiers", "constituents" or "voters". `CLAUDE.md` says
  "Indiana residents".
- American spelling ("license"). Plain words, about grade 8. Vote results and positions are words, never colours.
- Avoided: the words in section 4, idioms, "click here".

## 9. Audience facts for the outreach kit

- Indiana public library systems and the League of Women Voters of Indiana exist [task]. No contact lists were
  fetched, and nothing about their programs, chapters or policies was checked.
- No endorsement, partnership or user of the site is recorded anywhere in the repo.
- Public example address: "200 W Washington St, Indianapolis, IN 46204" (the Indiana Statehouse), already shown as
  the form hint (`web/components/lookup/lookup-form-validation.ts`).
- Library relevance in shipped copy: the rate-limit message says "If you share an internet connection, such as at a
  library, other people's lookups count too." (`lookup-copy.ts`, `rateLimited`). A group demonstration from one
  connection can hit the limit.

## 10. Claims the kit must NOT make

1. "Plain-English summaries", "we explain what bills mean", or any rewritten or AI-written summary.
2. "Every bill has a summary" (see the coverage counts).
3. "Get email updates", "sign up", "subscribe", "alerts", or a digest date. Digest is coming only.
4. "Open source on GitHub", "read the code today", or any repository link.
5. "Accessible", "WCAG compliant", "certified", "screen-reader tested", or "every page is checked in a browser".
6. "No analytics" or "we do not record which pages people view" in copy that outlives M2-25.
7. "We never log anything", "anonymous", "no data collected". District codes and timing are logged per lookup.
8. "No JavaScript" for the whole site. The accurate form is "works without JavaScript".
9. "Unbiased", "objective", "trusted", "nonpartisan organization", or any claim about a legislator, bill, party or
   outcome. The first three are in the banned word list.
10. "Nonprofit", "company", "team", "our staff", "donate", "funded by".
11. "Official", "government", or endorsement by the IGA, Congress, the Census Bureau, a library or the League.
12. "All bills", "all votes", "complete history", "since [year]". No committee or voice votes; history starts 2025.
13. "All federal bills" or "how all of Congress voted". Only Indiana members are listed.
14. "Real time", "live", "instant", "always up to date".
15. "Contact your legislator", "elections", "ballot", "compare", "score", "rate", "watchlist", "app", "SMS",
    "text alerts", or other states.
16. "Registered trademark".
17. A content licence such as "CC BY", or "free to reprint".
18. User numbers, testimonials or partners.

## 11. Gaps and risks

- **Staging counts** are not recorded beyond 6,844 pages. The card asks for a test pinning a figures table to source
  constants; record counts are not source constants and change hourly.
- **Constants available to pin:** `SITE_NAME`, `METHODOLOGY_DESCRIPTION`, `NO_COOKIES_SENTENCE`,
  `NO_ACCOUNTS_SENTENCE`, `CORRECTIONS_EMAIL_ADDRESS`, `CORRECTIONS_REPLY_AIM`, `OPERATOR_NAME`, `LOOKUP_COPY`,
  `PAGE_TYPES` budgets, `LEGISLATOR_PAGE_LIMITS`. The home title, meta and intro are literals inside `index.astro`,
  and the key dates are in no source constant. The domain is configured through `SITE_ORIGIN` and is not a code
  constant.
- **The corrections address is a personal mailbox** that the methodology page publishes. Press release and outreach
  contact would be the same one. No separate press contact and no phone number exist.
- **M2-25 and M2-29** run alongside this card and can change quoted strings.
- **Banned words in natural marketing copy:** "should", "must", "great", "good", "best", "historic", "progressive"
  all fail. So does a FAQ question worded "Is it unbiased?".
- **Upstream licence terms** for Open States were not re-read.
- **The launch checks named above** (tests) were read, not run, for this report.
