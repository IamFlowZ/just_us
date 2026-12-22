# M2-03 design: the methodology page (`/methodology`) (v0.1, 2026-12-20)

Status: **proposal.** Page-card variant: research and design in one note. Card:
`kanban/cards/M2-03-licence-and-methodology-page.md`, remaining AC "Methodology copy ready for the M2-06 layout, in
plain language". Inputs: `docs/research/licence-and-methodology.md` (draft copy, AGPL-3.0, CLA, trademark policy),
CLAUDE.md, `docs/design/schema.md` §Summaries, M2-06, M2-07, M2-08, M2-09, M2-10, M2-11, M2-14 and M2-15, and `main` at
`135a19f`. I read the code on `main` and ran read-only SQL against the dev database `justus`
(`default_transaction_read_only=on`). I did not open `justus_production` and made no live HTTP request.

## 0. Verified facts

Every statement the copy makes rests on one of these rows. "Code" means read on `main` at `135a19f`; "dev" means a
read-only query against `justus` on 2026-12-20.

| # | Fact | Where |
|---|---|---|
| V1 | The footer today shows the freshness line plus the placeholder sentence "We describe what legislators did using official records. How we do it will be explained here." The same sentence is copied into `src/testing/synthetic-dist.ts:234`. | `components/site-footer.astro:20` |
| V2 | **"Data last updated" is `max(finished_at)` over every succeeded `ingest_runs` row, from any source.** On dev the footer reads 2026-12-20 (Indiana) while the last federal and Senate runs finished 2026-10-02. One source can be months behind and the footer does not show it. | `server/data-freshness.ts:27-33`; dev `select scope, max(finished_at) … group by scope` |
| V3 | **GovInfo is not contacted and not linked.** `federal/govinfo.ts` derives package ids from Congress.gov URLs with "zero GovInfo requests"; M3 will fetch text. On dev all 12,896 federal version links point to `https://www.congress.gov` and all 1,774 Indiana links to `https://iga.in.gov`. | `packages/ingest/src/federal/govinfo.ts:1-3`; dev query on `bill_versions.links` |
| V4 | Vote rows on dev by source: `congress_gov` 676 (U.S. House), `senate_gov` 915, `openstates` 689. | dev |
| V5 | Schedules as shipped: federal ingest hourly at :17 UTC; Indiana ingest daily 06:30 Indianapolis time; Indiana full rescan Sundays 05:00; a site rebuild after each successful ingest that changed data, and at least daily at 04:00. | `deploy/systemd/*.timer`; M2-10 §3.3, §4.3 |
| V6 | Open States' `updated_since` does not reflect new votes; ingest unions `action_since` and rescans weekly. Indiana floor votes are parsed upstream from IGA roll-call PDFs. | CLAUDE.md data-source table; `docs/research/open-states-indiana.md:141` |
| V7 | Summaries are official text only: `crs` and `lsa` generators; the bill page names the office and says "We show it word for word." The missing-summary wording exists for both levels (CRS "can take weeks or months"; LSA "usually publishes a digest when a bill is printed"). CRS text keeps its paragraphs and lists (Markdown rendered without raw HTML). | `server/bill-page/bill-page-copy.ts:31-37`; schema §Summaries; M2-07; `no-raw-html.test.ts` |
| V8 | Indiana digests come from Open States `abstracts[]`, copied from IGA. 62 of 935 Indiana 2026 bills are titled "Vehicle Bill." and carry the literal digest "None" (placeholders with no content). | M2-11 §1.1 |
| V9 | The lookup sends the address from **our server** to the Census Geocoder (server side only), in a POST body; nothing reads a query string; responses are `Cache-Control: no-store` and `noindex`; one closed-vocabulary log line per request; the address is never logged or stored. The form page already says "We send your address to the U.S. Census Bureau to find your districts. We do not save it." | M2-09 §1, §4.1; `server/lookup/lookup-copy.ts:35` |
| V10 | Rate limiting keeps, in memory only, a token bucket keyed by HMAC-SHA256 (per-process random key) of the client's network (IPv4 /32, IPv6 /64); no IP or network string is stored; an entry stops counting 10 minutes after the client's last lookup (defaults) and is removed lazily at the next lookup by anyone (or on eviction when the map is full); a restart forgets all. Corrected at review: entries are not erased on a timer (`client-rate-limiter.ts`). | M2-09 §3 (`createClientRateLimiter`) |
| V11 | Caddy writes no access log; its server log deletes `remote_ip`, `client_ip`, `remote_port`, request headers and URI. | `deploy/caddy/Caddyfile:19-36` |
| V12 | Fonts are self-hosted (`@fontsource-variable/atkinson-hyperlegible-next`); `audit-dist` fails any cross-origin `<link>`, CSS `@import`/`url()`, or script. Static pages carry no `<script>`; only `/lookup` has an island, and its form works without it. | `styles/global.css:8`; `scripts/audit-dist.ts`; `page-types.ts` |
| V13 | **No test asserts the absence of `Set-Cookie`.** Nothing in `src/` sets a cookie (grep), but the copy may only say "no cookies" once a test pins it (§8, T9). | grep of `packages/web/src` |
| V14 | No subscribers, accounts or email exist in M2 (M4 adds email; magic links only). | CLAUDE.md; schema §Subscribers (tables exist, nothing writes them) |
| V15 | Federal sponsorships store Indiana members only; federal bills are tracked through an Indiana member's sponsorship or through a recorded roll call (416 dev bills have no sponsorship row). | M2-07 §0 row on federal sponsorships |
| V16 | Federal vote pages list Indiana's members only, with the scope note "We list only Indiana's members. The totals above count the whole U.S. House." | M2-08 Q5 |
| V17 | "In this seat since {date}" is the earliest date our records show them in the seat without a break, with the note "They may have served longer." (wording amended by M2-21 and M2-23, 2026-12-22) | M2-06 Q1; `server/legislator-copy.ts:198` |
| V18 | Indiana vote records name members by surname; ingest re-resolves within the vote's chamber; a name that cannot be matched with certainty is printed as recorded, unlinked. | M2-14 AC1; M2-08 Q2 |
| V19 | Vote words: `Yea`, `Aye`, `Guilty` → Yes; `Nay`, `No`, `Not Guilty` → No; `Not Voting` → Did not vote; Indiana `excused` → Excused; anything else (a Speaker candidate's name) is printed as recorded. | `ingest/src/federal/mappers/vote-option.ts:9-18`; `ingest/src/indiana/constants.ts:101-110`; `server/vote-page/vote-labels.ts` |
| V20 | Bill pages link "Official page on {host}"; vote pages link their official record (`clerk.house.gov`, `senate.gov`, IGA PDF). Committee and voice votes are not recorded ("Committee votes and voice votes are not recorded here."). | `bill-page-copy.ts:48,113`; `vote-page/official-record-link.ts` |
| V21 | `LICENSE` is the canonical AGPL-3.0 text (committed 2026-12-08). No CLA text, no trademark policy, no git remote (`git remote -v` is empty), so no repository URL exists. | card log; repo root |
| V22 | `SITE_NAME` is `just us` (with a space); document titles are "{page} \| just us", 70 characters at most. | `server/document-title.ts` |
| V23 | `SITEMAP_GROUP_OF_PAGE_TYPE` uses `satisfies Record<PageTypeName, …>`, so a new page type is a compile error until it picks a group. `checkReleaseSanity` requires a built page of every type. `templates-covered.test.ts` requires an `*.a11y.test.ts` that imports each template directly. | `server/sitemap/sitemap-groups.ts`; `scripts/site-release/release-sanity.ts`; `src/templates-covered.test.ts` |
| V24 | The official-source home pages linked in §3.4 were **not fetched** for this note (no live HTTP). The reviewer opens each once. | n/a |

## 1. Context and scope

This card delivers one static page at `/methodology` (page type `methodology`, 60 KiB, no JavaScript). In plain
language it says what the site shows and where each fact comes from, that summaries are official text only, how often
data updates, what the lookup does with an address, the known limitations and how to report an error, the licence, and
who runs the site. The footer's placeholder sentence becomes a real link to it on every page.

Every fact only Dakota knows is a visible placeholder. A `web-check` step fails while any placeholder remains, so the
page cannot launch with one (§3.5, Q1).

**Non-goals.**
- The CLA text and the trademark policy themselves (they need the legal entity's name; the page links to them).
- A content licence for our own copy (e.g. CC BY). It is an open decision on the card, and the page says nothing about it.
- Per-source "last updated" dates (Q5). This card explains the single footer date honestly instead.
- Email and digest privacy. Nothing collects an email in M2 (V14). The M4 card that adds sign-up must update §4 of the
  copy, and the copy test pins that the page says no email is collected (T4), so M4 cannot forget.
- A header navigation link. The footer link is on every page; the header stays at three items.
- A corrections log page.

## 2. Module layout

```
packages/web/src/server/methodology/methodology-placeholders.ts   NEW registry of open placeholders (id → what Dakota must supply) + PLACEHOLDER_MARKER
packages/web/src/server/methodology/methodology-content.ts        NEW pure types and builders: InlinePart, ContentBlock, MethodologySection; toPlainText, listPlaceholders
packages/web/src/server/methodology/methodology-copy.ts           NEW the page copy (§3.4) as data: title, description, sections
packages/web/src/server/methodology/methodology-copy.test.ts      NEW neutrality, plain language, link shapes, placeholder registry closure, privacy claims
packages/web/src/server/methodology/methodology-content.test.ts   NEW toPlainText / listPlaceholders
packages/web/src/components/methodology/methodology-inline.astro  NEW renders one InlinePart[] (text, link, visible placeholder <mark>)
packages/web/src/pages/methodology.astro                          NEW the route: BaseLayout, "On this page" nav, one <section> per MethodologySection
packages/web/src/methodology-route.a11y.test.ts                   NEW the route through the Container API: structure, headings, axe, both freshness states
packages/web/src/methodology.weight.test.ts                       NEW rendered page + stylesheet under 60 KiB gzip -9
packages/web/scripts/check-placeholders.ts                        NEW web-check step: fail on PLACEHOLDER_MARKER in any built page (pure core + thin command)
packages/web/scripts/check-placeholders.test.ts                   NEW the scanner over builtSiteFromText sites
packages/web/src/server/route-patterns.ts                         EDIT + METHODOLOGY_BUILT_PATH_PATTERN
packages/web/src/server/page-types.ts                             EDIT + methodology row (no JavaScript, 60 KiB, 40 KiB fonts)
packages/web/src/server/site-routes.ts                            EDIT + METHODOLOGY_PATH = '/methodology'
packages/web/src/server/sitemap/sitemap-groups.ts                 EDIT methodology: 'pages'
packages/web/src/components/site-footer.astro                     EDIT the placeholder sentence → a link to METHODOLOGY_PATH
packages/web/src/testing/synthetic-dist.ts                        EDIT the footer string it copies (V1)
packages/web/src/server/lookup/*.test.ts (one file)               EDIT + a no-Set-Cookie assertion on every lookup outcome (T9)
justfile                                                          EDIT web-check: + check-placeholders.ts step
```

No client, mapper, loader or command layering applies: the page reads only `readDataFreshness` (for the footer), as
`index.astro` and `404.astro` do.

## 3. Public interfaces

### 3.1 Routes, page type, sitemap

```ts
// route-patterns.ts
/** Built file of the methodology page, relative to dist/client (M2-03). */
export const METHODOLOGY_BUILT_PATH_PATTERN = /^methodology\/index\.html$/;

// site-routes.ts
/** The methodology page (M2-03). Always built, so links to it need no gating. */
export const METHODOLOGY_PATH = '/methodology' as const;

// page-types.ts, after legislatorIndex
  /** /methodology (M2-03): prose only; about 5 KiB of 60. */
  methodology: {
    builtPathPattern: METHODOLOGY_BUILT_PATH_PATTERN,
    javaScriptAllowed: false,
    documentBudgetKibibytes: STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES,
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
  },

// sitemap-groups.ts
  methodology: 'pages',
```

### 3.2 Placeholders

```ts
// methodology-placeholders.ts
/**
 * Facts only Dakota can supply. Each one renders as a visible "PLACEHOLDER: …" mark and fails `web-check`
 * (check-placeholders.ts) until it is replaced in methodology-copy.ts and its row deleted here.
 */
export const PLACEHOLDER_MARKER = 'PLACEHOLDER:' as const;

export const METHODOLOGY_PLACEHOLDERS = {
  operatorIdentity:
    'Who runs this site: a name or organisation, one or two sentences on who you are and why you built it, and any party, campaign or employer ties a reader would expect to know',
  organisationalStatus:
    'The legal form: an individual, a company, a nonprofit, or a project with a fiscal sponsor (name it)',
  funding:
    'Who pays for the site (for example your own money, donations, a grant; name any funder), and whether money from campaigns, parties and lawmakers is refused',
  correctionsContact: 'The email address for reporting an error',
  correctionsReplyTime: 'How soon you aim to reply to an error report (for example "within three working days")',
  repositoryUrl: 'The public URL of the code repository',
  rightsHolder: 'The legal name that holds the copyright and the name "just us" (needed by the CLA and the trademark policy)',
  claDocument: 'A link to the contributor licence agreement',
  trademarkPolicyDocument: 'A link to the trademark and fork policy',
} as const satisfies Readonly<Record<string, string>>;

export type MethodologyPlaceholderId = keyof typeof METHODOLOGY_PLACEHOLDERS;
```

When Dakota supplies a fact, the implementer replaces the `placeholder(...)` part in the copy with text or a link and
deletes the row. When the registry is empty, the type is `never` and `placeholder()` can no longer be called.

### 3.3 Content model

```ts
// methodology-content.ts
import type { MethodologyPlaceholderId } from './methodology-placeholders.js';

/** An https URL or a site path: the only hrefs the copy may hold (T5). */
export type MethodologyHref = `https://${string}` | `/${string}`;

export interface LinkPart { readonly kind: 'link'; readonly text: string; readonly href: MethodologyHref }
export interface PlaceholderPart { readonly kind: 'placeholder'; readonly id: MethodologyPlaceholderId }
/** A bare string is plain text. */
export type InlinePart = string | LinkPart | PlaceholderPart;

export type ContentBlock =
  | { readonly kind: 'paragraph'; readonly parts: readonly InlinePart[] }
  | { readonly kind: 'list'; readonly items: readonly (readonly InlinePart[])[] };

export const METHODOLOGY_SECTION_IDS = [
  'what-this-site-shows',
  'summaries',
  'updates',
  'privacy',
  'accuracy',
  'open-source',
  'who-runs-this',
] as const;
export type MethodologySectionId = (typeof METHODOLOGY_SECTION_IDS)[number];

export interface MethodologySection {
  /** The <section>'s heading id and the "On this page" fragment. */
  readonly id: MethodologySectionId;
  readonly heading: string;
  readonly blocks: readonly ContentBlock[];
}

export function link(text: string, href: MethodologyHref): LinkPart;
export function placeholder(id: MethodologyPlaceholderId): PlaceholderPart;
export function paragraph(...parts: readonly InlinePart[]): ContentBlock;
export function list(...items: readonly (readonly InlinePart[])[]): ContentBlock;

/** Every placeholder id in reading order, duplicates kept. Pure. */
export function listPlaceholders(sections: readonly MethodologySection[]): readonly MethodologyPlaceholderId[];

/** Headings and text the reader sees, placeholders left out, one block per line. Pure; for the copy tests. */
export function toPlainText(sections: readonly MethodologySection[]): string;
```

```ts
// methodology-copy.ts
export const METHODOLOGY_PAGE_TITLE = 'How this site works';
export const METHODOLOGY_DESCRIPTION =
  'Where our facts come from, how often they update, what happens to an address you enter, and how to report an error.';
export const METHODOLOGY_NAV_LABEL = 'Sections on this page';
export const METHODOLOGY_SECTIONS: readonly MethodologySection[]; // §3.4, in METHODOLOGY_SECTION_IDS order
```

```astro
---
// components/methodology/methodology-inline.astro
export interface Props { readonly parts: readonly InlinePart[] }
---
<!-- string → text; link → <a href>; placeholder →
     <mark data-placeholder={id}>PLACEHOLDER: {METHODOLOGY_PLACEHOLDERS[id]}</mark>
     (token colours only; no set:html; external links open in the same tab) -->
```

`pages/methodology.astro`: `readDataFreshness(await getBuildDatabase())`, then
`<BaseLayout pageTitle={METHODOLOGY_PAGE_TITLE} description={METHODOLOGY_DESCRIPTION} freshness={freshness}>`, an
intro paragraph, `<nav aria-label={METHODOLOGY_NAV_LABEL}>` listing `#<id>` links, and per section
`<section aria-labelledby={id}><h2 id={id}>…</h2>` with `<p>` and `<ul>` blocks. Levels h1 → h2 only.

Footer (`site-footer.astro`):

```astro
<p>We describe what legislators did using official records. <a href={METHODOLOGY_PATH}>Read how this site works</a>.</p>
```

### 3.4 The copy

Grade-8 target: short sentences, one idea each, no idioms. **Bold** marks headings; `[P: id]` marks a placeholder part;
`(link: url)` marks a link. The URLs are the sources' home pages (V24).

Intro paragraph (under the h1): "This page explains what this site shows, where the facts come from, and what we do
with an address you enter."

**What this site shows** (`what-this-site-shows`)

1. This site shows what Indiana's lawmakers have done. It lists the bills they introduced or signed on to, and how they
   voted on the floor of their chamber.
2. It covers the 150 members of the Indiana General Assembly (100 in the House and 50 in the Senate). It also covers
   Indiana's 11 members of Congress (9 in the U.S. House and 2 in the U.S. Senate).
3. When you enter an address, we find your five lawmakers: your U.S. Representative, your two U.S. Senators, your
   Indiana State Senator, and your Indiana State Representative.
4. This is not a government website. Every fact on it comes from a public source:
   - list:
     - Congress.gov (link: https://www.congress.gov/), run by the Library of Congress: federal bills, who introduced
       them and who signed on, the actions taken on them, their official summaries, links to their text, and U.S.
       House votes.
     - The U.S. Senate's website (link: https://www.senate.gov/): U.S. Senate votes.
     - Open States (link: https://openstates.org/): Indiana lawmakers, bills, authors and sponsors, actions, links to
       bill text, official digests, and floor votes. Open States collects these from the Indiana General Assembly's
       website (link: https://iga.in.gov/).
     - The U.S. Census Bureau's Geocoder (link: https://geocoding.geo.census.gov/): it turns an address into district
       numbers.
5. Each bill and vote page links to the official record it came from. If our page and the official record disagree,
   the official record is correct.
6. We do not show committee votes or voice votes. Voice votes do not record how each member voted.

**Summaries are official text only** (`summaries`)

1. Every bill summary on this site was written by a government office. We show it word for word, with its paragraphs
   and lists. We do not write, shorten, or rewrite summaries, and no software writes them.
2. Federal bill summaries come from the Congressional Research Service, part of the Library of Congress. Indiana bill
   digests come from the Legislative Services Agency, which works for the Indiana General Assembly.
3. Each summary names the office that wrote it and the version of the bill it describes. A bill changes as it moves,
   so we show the summary of the most recent version that has one.
4. Some bills have no official summary yet. The Congressional Research Service can take weeks or months to write one.
   The Legislative Services Agency usually writes a digest when a bill is printed. Until a summary exists, the bill's
   page says so and links to the bill's text. We do not fill the gap with our own words.
5. Some Indiana bills are placeholders with no content yet, called vehicle bills. They have no digest.

**How often the data updates** (`updates`)

1. We check Congress.gov and the U.S. Senate about once an hour. We check Open States once a day, and we re-check all
   Indiana bills once a week. The site is rebuilt after each check that finds something new, and at least once a day.
2. The "Data last updated" line at the bottom of each page is when our most recent check finished. It covers all our
   sources together. If one source is behind the others, that date does not show it.
3. Some facts can take longer to appear:
   - list:
     - Indiana floor votes. Open States reads them from files the Indiana General Assembly posts. A vote can take a few
       days to appear here, and sometimes up to a week.
     - U.S. Senate votes appear after the Senate posts its record of the vote.
     - Some details load in a second step. A new bill can appear before its sponsors do. Until they load, the page says
       "Sponsor details not loaded yet."

**What happens to an address you enter** (`privacy`)

1. Our server sends your address to one place: the U.S. Census Bureau's Geocoder. Your browser does not contact the
   Census Bureau. The Census Bureau sends back your district numbers, and we use them to find your lawmakers.
2. We do not save your address. We do not write it in our logs. The address travels inside the form, never in the
   page's web address. The results page is not stored by your browser's cache or by search engines.
3. We keep your district numbers only while we build your results page. Then they are gone.
4. We do not save your IP address. To stop one computer from sending too many lookups, our server keeps a short count
   in its memory. The count is labelled with a scrambled code, not your address or your IP address. It is erased
   within ten minutes and is never written to disk.
5. Our server logs do not record visitors' IP addresses or the pages they view.
6. There are no accounts and no sign-ups. We do not ask for your name or your email address. *(T4 pins this sentence:
   M4 rewrites the section when the digest email starts.)*
7. The site uses no cookies, no ads, no analytics, and no outside scripts or fonts. Every page works without
   JavaScript. *("no cookies" only after T9 passes; V13.)*

**Accuracy and how to report an error** (`accuracy`)

1. We copy facts from our sources. We do not change them. Some limits to know about:
   - list:
     - On U.S. House and Senate vote pages, we list only Indiana's members. The totals count the whole chamber.
     - On federal bill pages, we list only the sponsors from Indiana. We include a federal bill when an Indiana member
       introduced it or signed on to it, or when it came up in a recorded vote.
     - "In this seat since" is the earliest date our records show a lawmaker in that seat without a break. For Indiana lawmakers, it is the date Open States lists, or the day our records of them begin. Open States may list only the latest part of a longer time in the seat. For members of Congress, it is the first day of a two-year Congress in our records. A lawmaker may have served longer. (M2-21; first sentence M2-23, 2026-12-22)
     - Indiana vote records name members by last name. We match each name to the member who sat in that chamber on the
       day of the vote. When we cannot be sure, we show the name as the record prints it, without a link.
     - Different records use different words for the same vote. We show "Yea" and "Aye" as Yes, "Nay" as No, and "Not
       Voting" as Did not vote. In an impeachment trial, "Guilty" shows as Yes and "Not Guilty" as No. Any other
       choice, such as a name in a vote for Speaker, is shown as recorded.
2. If something looks wrong, please tell us. Include the web address of the page and what looks wrong. Email: [P:
   correctionsContact]. We aim to reply [P: correctionsReplyTime].
3. If the mistake is in our work, we fix it. If it is in the official record, we tell you where to report it.

**Open source and licence** (`open-source`)

1. The code that runs this site is open source under the GNU Affero General Public License, version 3 (link:
   https://www.gnu.org/licenses/agpl-3.0.html). Anyone may read it, copy it, and run their own version. Anyone who runs
   a changed version as a website has to share their changes with its users.
2. The code is at [P: repositoryUrl].
3. People who contribute code sign a contributor licence agreement ([P: claDocument]), so that [P: rightsHolder] can
   change the licence later, for example if the project moves to a nonprofit.
4. The name "just us" belongs to [P: rightsHolder]. A copy of this site that changes its rules on privacy or
   neutrality has to use a different name ([P: trademarkPolicyDocument]).

**Who runs this site** (`who-runs-this`)

1. [P: operatorIdentity]
2. [P: organisationalStatus]
3. [P: funding]

The page renders nine distinct placeholder ids (ten marks: `rightsHolder` appears twice).

### 3.5 The placeholder guard

```ts
// scripts/check-placeholders.ts
export const PLACEHOLDER_CHECK = 'placeholder-in-built-page' as const;

export interface PlaceholderFinding {
  readonly relativePath: string;
  /** Occurrences of PLACEHOLDER_MARKER in the page's HTML. */
  readonly count: number;
  /** The data-placeholder ids found on the page, in order (empty when a marker has no <mark>). */
  readonly ids: readonly string[];
}

/** Every built page (iterateBuiltPages) whose HTML contains PLACEHOLDER_MARKER. Pure over the site. */
export function findPlaceholders(site: BuiltSite): readonly PlaceholderFinding[];

/** '  methodology/index.html: 10 placeholder(s): correctionsContact, …' per page. */
export function formatPlaceholderFindings(findings: readonly PlaceholderFinding[]): string;
```

The command (`runWebScript`, like `audit-dist.ts`) reads `dist/client`, prints the findings and sets
`process.exitCode = 1` when any exist, else prints `check-placeholders: N page(s) pass`. It scans **every** page, not
only `/methodology`, so a placeholder added to the footer or any template is caught too. The marker is the literal
`PLACEHOLDER:` (upper case, colon). No stored data on dev contains it (implementer confirms with one read-only
`ilike` query over `summaries.body_markdown` and `bills.title`; if a real record ever does, the scanner would need to
match `data-placeholder=` instead, and the test fixture in T11 shows the switch).

## 4. Data flow

Build: `methodology.astro` awaits `readDataFreshness` → renders `METHODOLOGY_SECTIONS` (static data) inside
`BaseLayout` → `dist/client/methodology/index.html`. Every other page's footer links `/methodology`.

`just web-check`: `web-build` → templates typecheck → `validate-html` → `audit-dist` (classifies `methodology/index.html`,
checks no script, the nav's fragments, one h1, skip link, no cross-origin asset) → `check-sitemap` (the page is in
`sitemap-pages.xml`) → `check-page-weight` (60 KiB) → **`check-placeholders`** (fails while any marker remains).
`a11y-browser` picks the page as its type's first and largest (reflow at 400 %, target size, focus).

No incremental path: the page changes only with a code change. The footer date changes with each release (V5).

## 5. Error taxonomy

- **A placeholder in a built page:** `check-placeholders` failure (exit 1, every page listed). Not an exception.
- **A placeholder id that is not registered:** compile error (`MethodologyPlaceholderId`).
- **A registered placeholder that the copy no longer uses:** unit test failure (T6), so filled facts leave the registry.
- **An href that is neither `https://` nor `/`:** compile error (`MethodologyHref`) plus T5; a site path that resolves
  to no built file: `audit-dist` `broken-internal-link`.
- **A section id with no matching nav entry, or a duplicated id:** T7; a dangling fragment: `audit-dist`
  `missing-fragment-target`.
- **The freshness read fails:** the build fails as it does for `index.astro` (`WEB_DATABASE_UNAVAILABLE`). Unchanged.

No new error class or code.

## 6. Idempotency, rate limits, and retries

Not applicable: no ingestion, no external request at build or run time. The page is a pure function of the copy and the
freshness date, so rebuilding it is deterministic apart from that date.

## 7. Configuration

None new. The guard has no override flag on purpose: the only way past it is to fill the fact (Q1).

## 8. Test plan

| Criterion | Test | Kind | Fixture |
|---|---|---|---|
| AC3: methodology copy ready for the M2-06 layout | T1 `methodology-route.a11y.test.ts`: renders through `BaseLayout`; `<html lang="en">`, one `<h1>` "How this site works", title "How this site works \| just us", no `<script>`, no `on*=` attribute | unit (Container API) | none; freshness mocked with `representative-data` |
| AC3: in plain language | T2 `methodology-copy.test.ts`: over `toPlainText`, no sentence longer than 25 words and a mean of 16 or fewer; no idiom from a short banned list ("on the record", "fall through the cracks", "at a glance", "in a nutshell") | unit | none |
| Brief: neutral copy | T3 same file: `toPlainText` and the title and description match none of `/\b(controversial|landmark|historic|radical|extreme|partisan|bipartisan|good|bad|great|terrible|best|worst|unfortunately|fortunately|should|must|unbiased|objective|trustworthy|trusted|conservative|liberal|progressive|corrupt)\b/i`. ("only", "just" and "still" are allowed here, unlike M2-06's list, because "Indiana only" and the site name are descriptive.) | unit | none |
| Brief §4: privacy claims stay true | T4 same file: the privacy section contains "We do not save your address", names the Census Bureau's Geocoder as the one recipient, and contains "There are no accounts and no sign-ups"; the word "email" appears nowhere else in the privacy section, and no sentence says an address, ZIP code, coordinate or IP address is kept | unit | none |
| Links to official sources | T5 same file: every `LinkPart.href` starts with `https://` or is a site path exported by `site-routes.ts` or `lookup-paths.ts`; the sources list links congress.gov, senate.gov, openstates.org, iga.in.gov and geocoding.geo.census.gov; no link to govinfo.gov (V3, Q3) | unit | none |
| Placeholder registry closed | T6 same file: `new Set(listPlaceholders(METHODOLOGY_SECTIONS))` equals the keys of `METHODOLOGY_PLACEHOLDERS` | unit | none |
| Brief: headings | T7 route test: h2s in `METHODOLOGY_SECTION_IDS` order, each `id` unique and targeted by exactly one nav link; no h3+ (no skipped level); each `<section>` is `aria-labelledby` its h2 | unit (Container API) | none |
| Brief: axe | T8 route test: `runAxeOnHtml` empty for both `FRESHNESS_STATES`, with placeholders present (the `<mark>` contrast) and with an empty-registry variant rendered from a copy stub (no marks) | unit (Container API) | none |
| "No cookies" claim (V13) | T9 one lookup handler test: every outcome plan's headers have no `set-cookie` key; the static route test asserts the copy's cookie sentence exists only together with T9 (a comment ties them) | unit | existing lookup harness |
| Brief: weight | T10 `methodology.weight.test.ts`: rendered HTML gzip -9 + stylesheet (built or `MEASURED_STYLESHEET_GZIP_BYTES`, as `legislator-index.weight.test.ts`) under 60 KiB; `check-page-weight` measures the real page in `web-check` | unit | none |
| Brief: placeholder guard | T11 `check-placeholders.test.ts` over `builtSiteFromText`: (a) a clean site → `[]`; (b) one page with two marks → one finding, count 2, ids in order; (c) markers on two pages → two findings; (d) a marker in a CSS file is ignored (HTML only); (e) `formatPlaceholderFindings` lists path and ids | unit | none |
| Brief: placeholder guard fails launch | T12 the `just web-check` run on the branch **fails** at `check-placeholders` and lists `methodology/index.html` with 10 marks; the tester records this as the expected red until Q1 is resolved, then a green run after Dakota's facts land | manual run (tester) | real build |
| Footer link on every page | T13 `base-layout.a11y.test.ts` (or `components.a11y.test.ts` for the footer): the footer contains `<a href="/methodology">Read how this site works</a>`; the placeholder sentence is gone; `synthetic-dist.ts` updated; `audit-dist` proves the link resolves on every built page, including the on-demand lookup states audited by `lookup-route.integration.test.ts` | unit + existing integration | none |
| Page type wiring | T14 `page-types.test.ts`: `methodology/index.html` classifies as `methodology` and nothing else; `sitemap-paths.test.ts`: `/methodology` is in group `pages`; `release-sanity` already requires the type | unit | none |
| Template coverage | `templates-covered.test.ts` passes because T1/T7/T8 import both `pages/methodology.astro` and `components/methodology/methodology-inline.astro` | unit | none |

No recorded fixtures are needed: the page has no stored data.

## 9. Alternatives considered

- **Copy written inline in `methodology.astro`.** Simplest to edit, but the neutrality and sentence-length tests would
  have to render the page, and placeholders would be untyped strings. The copy-as-data module matches `bill-page-copy`,
  `lookup-copy` and `legislator-index-copy`, and makes the placeholder registry a compile-time check.
- **Markdown or an Astro content collection.** Needs Markdown rendering for our own copy (the no-raw-HTML rule) or a
  new integration; more machinery than one page needs.
- **A `PLACEHOLDER` check as a unit test over the copy module.** It would miss a placeholder typed into a template and
  would fail `just test` as well as `web-check`. The dist scan checks what actually ships.
- **A launch-only guard** (a `just launch-check` recipe or a `release-site` refusal keyed to production) so `main`
  stays green with placeholders. Main would pass, but staging would publish placeholders, and the rule depends on
  someone remembering a separate recipe. Kept as Q1 option (b).
- **Listing GovInfo as a source** as the brief and the research draft do. Untrue today (V3); deferred to M3.
- **The research draft's "What we store" list (email, districts).** Nothing collects an email in M2 (V14); the
  district sentence is rewritten as "only while we build your results page".
- **Calling CRS and LSA "nonpartisan".** Accurate self-descriptions, but a characterisation; the bill page already
  avoids it, and this page uses the same neutral wording (V7).

## 10. Open questions for Dakota

1. **The guard versus a green `main`.** `main` must always pass `just check`, and `web-check` will fail while any of the
  nine facts is a placeholder. (a) The branch is implemented and tested with the placeholders, `web-check` is red only
  at `check-placeholders`, and the branch merges after you supply the nine facts (a commit on the branch before final
  review). (b) Merge with placeholders and move the guard to a launch-only step; staging shows the marks. **Recommend
  (a).**
2. **Route name: `/methodology` or `/about`?** `/about` is the more common word. `/methodology` is what journalists and
  researchers look for and cite, it matches the card and page type, and the footer link text "Read how this site
  works" already carries the plain wording. **Recommend `/methodology`.**
3. **Show the exact source URL for each fact on this page?** The bill and vote pages already link the official record
  of each item (V20); repeating per-fact URLs here would duplicate them and go stale. **Recommend no: this page links
  each source's home page; the detail pages keep the per-item links.** A related point: GovInfo is neither contacted
  nor linked today (V3). **Recommend leaving GovInfo off the page until M3 fetches bill text from it.**
4. **State the update schedule publicly?** The copy says "about once an hour" (federal), "once a day" (Open States) and
  "once a week" (full Indiana re-check), from the shipped timers (V5), as a description, not a promise. **Recommend
  yes, worded with "about" as written.**
5. **Per-source "last updated" dates.** The footer date can hide a stale source (V2: on dev, federal is 79 days behind
  Indiana). The copy says so plainly. **Recommend a follow-up card** for a small per-source table on this page (one
  grouped read of `ingest_runs`), not this card.
6. **The nine facts** (the placeholder list in §3.2): who runs the site, the organisational status, funding and the
  campaign-money policy, the corrections email, the reply-time target, the repository URL, the rights holder's legal
  name, and links to the CLA and the trademark policy. The last two documents do not exist yet. **Recommend writing
  them before launch, with the rights holder named once in both.**

## Amendments at fill (2026-12-21)

Dakota supplied the nine facts of §3.2 (Q6). The fill changes the design as follows.

- **Placeholders retired.** `METHODOLOGY_PLACEHOLDERS`, `PlaceholderPart`, `placeholder()`, `listPlaceholders` and the
  `<mark>` branch of `methodology-inline.astro` are removed; the test-only "filled copy" variant is gone because the real
  copy is now the filled page. `PLACEHOLDER_MARKER` and the `check-placeholders` web-check step stay, so a placeholder
  typed into the copy or any template later still fails `web-check`.
- **Operator facts** live once in `server/methodology/site-operator.ts` (name, corrections address, reply aim) and are
  read by the methodology copy and both policy documents. `MethodologyHref` gains `mailto:${string}` so the corrections
  address is a link; T5 allows exactly that one mailto href.
- **Repository sentence.** The repository is not public and its address waits on the domain. `REPOSITORY_URL` in
  `methodology-copy.ts` is `null`, and `repositoryParagraph(REPOSITORY_URL)` renders "The code is not published yet. A
  link will appear here when it is." Setting the constant is the whole follow-up: the paragraph becomes "The code is at
  {link}.", and a copy test fails if "not published yet" survives a non-null URL.
- **Two documents written.** A Contributor License Agreement (individual; Apache ICLA structure, shorter: definitions,
  contributor keeps copyright, perpetual worldwide non-exclusive royalty-free irrevocable copyright license with the
  right to sublicense and relicense, matching patent license, three representations, no support and "as is", how to
  agree by a pull-request line plus `Signed-off-by`) and a Trademark and fork policy ("just_us"/"just us" are Dakota
  Lewallen's unregistered marks; anyone may fork under the AGPL; a fork may use the name only if it keeps the privacy
  rules and the neutrality rule; otherwise another name and no suggested endorsement; plain attribution always allowed;
  exceptions by email). The canonical text is `CLA.md` and `TRADEMARK-POLICY.md` at the repository root.
- **Routes.** Because the repository is not public, the site also publishes each document as a static page:
  `/methodology/contributor-license-agreement` and `/methodology/trademark-policy` (no trailing slash, like every other
  route), built by `pages/methodology/[slug].astro` from copy as data (`*-copy.ts`, `policy-documents.ts`) with the same
  layout and a shared `content-blocks.astro`. New page type `policyDocument` (pattern
  `^methodology/(contributor-license-agreement|trademark-policy)/index.html$`, no JavaScript, 60 KiB document, 40 KiB
  fonts), sitemap group `pages`, both paths in `STATIC_SITEMAP_PATHS`. `policy-documents-markdown.test.ts` reads the
  two Markdown files and fails unless their headings, paragraphs, list items and link targets equal the page data.
- **Inline code.** `InlinePart` gains `{ kind: 'code' }` (rendered `<code>`) for the agreement line, `git commit -s`
  and the `Signed-off-by` example.
- **Review fixes (same day).** While `REPOSITORY_URL` is null the open-source section states the reuse rights as a
  condition ("Once it is published, anyone may read it, copy it, and run their own version."), and as a present fact
  only once the URL is set; `REPOSITORY_URL` is typed `https://${string}`. The page names both "just_us" and "just us".
  The trademark policy's privacy rule reads "From an address, it stores only the resolved districts." and separates
  branding from plain attribution. The CLA defines the rights holder as Dakota Lewallen and any person or organization
  the project is transferred to, grants the right to "sublicense it, and license it under any terms", and extends the
  patent license to everyone who receives the project, for claims infringed alone or combined with the project. The
  Markdown parity reader keeps code spans in backticks and rejects single emphasis. `a11y-browser` visits every
  `policyDocument` page (`BROWSER_CHECK_EVERY_PAGE_TYPES`).
