# M2-15 design: Legislators index page and sitemap (v0.1, 2026-12-20)

Status: **awaiting Gate 1.** Card: `kanban/cards/M2-15-legislators-index-and-sitemap.md`. Process: page-card
variant (`docs/working-methods.md` §1): one combined note, research and design. It builds on M2-05 (read models), M2-06
(legislator page, seat status, copy), M2-09 (lookup, `trailingSlash: 'ignore'`, noindex) and M2-10 (Caddy, `SITE_ORIGIN`,
release sanity).

## 0. Verified facts

SQL ran on 2026-12-20 against the **dev** database `justus` as the read-only login `justus_web` (`WEB_DATABASE_URL`),
with `default_transaction_read_only=on`. `justus_production` was not touched. No live HTTP requests were made.

### 0.1 Data

| # | Fact | Evidence |
|---|---|---|
| D1 | **There are 198 legislators now, not 162.** 11 are federal and active, 150 are Indiana and active, and 37 are Indiana and inactive. The card's "162" dates from before the 2026-11-03 election. The 36 new inactive members all have one live term that ended `2026-11-03`. `andy-zay` has no terms. | `select level, is_active, count(*) from legislators group by 1,2` → `federal t 11`, `state t 150`, `state f 37`; terms of the inactive members |
| D2 | **On 2026-12-20 that is 161 serving, 36 former and 1 with no seat on record** (M2-06 `selectSeatStatus`). The open terms are 109 House (100 state, 9 federal) and 52 Senate (50 state, 2 federal). `michelle-davis` has a closed House term and an open Senate term from `2026-11-04`. | terms grouped by active status, chamber and openness; the multi-term query |
| D3 | `family_name` and `given_name` are filled for all 198. **They hold compound surnames correctly** ("Garcia Wilburn", "Dant Chesser", "Goss-Reaves"), and the generational suffix is not part of them (Rudy Yakym III → `Yakym`). Particles and mixed case occur: `DeLaney`, `DeVon`, `Deery`, `McGuire`, `O'Brien`, `VanNatter`. `LegislatorPageView` **does not carry** the family name (it has `displayName` only). | `select display_name, family_name …`; `src/server/read-models/legislator-page-view.ts` |
| D4 | Parties: Republican 131, Democratic 66, Independent 1. The longest `display_name` is 23 characters. | group-by; `max(length(display_name))` |
| D5 | **Pages a full build emits: 198 legislator, 3,928 bill and 2,280 vote pages,** plus home, `/lookup` and `404`. With the new index that is **6,410 HTML files, so the sitemap gets 6,409 URLs** (404 excluded). The 50,000-URL limit per sitemap file is far away. | `count(*)` on `bills` and on live `votes`; M2-16's measured 6,372 before the election added members |
| D6 | The latest succeeded `ingest_runs.finished_at` is `2026-12-20 02:58:20Z`. The federal ingest runs hourly on staging (M2-10 §7.4), so `readDataFreshness` moves forward many times a day. | `select max(finished_at), status from ingest_runs group by status` |

### 0.2 Code (`main` at `55d8198`)

| # | Fact | Where |
|---|---|---|
| C1 | **Astro writes a prerendered endpoint to the file its route names, whatever `build.format` is.** `getOutFolder` and `getOutFile` treat `endpoint` routes as `dirname(pathname)` plus `basename(pathname)`. So `src/pages/sitemap.xml.ts` becomes `dist/client/sitemap.xml`, not `sitemap.xml/index.html`. `trailingSlash: 'ignore'` does not change endpoint paths. | `node_modules/astro/dist/core/build/common.js:9-45, 115-123` |
| C2 | The dist audit, the weight check, html-validate and the browser-check picker all work on **`.html` files only** (`listBuiltPagePaths` filters on `.html`). A `sitemap*.xml` or `robots.txt` in `dist/client` is never classified, so the "every page matches a type" rule does not apply to them. They do need their own check: today nothing would notice a missing or wrong sitemap. | `scripts/built-site.ts` (`listBuiltPagePaths`, `iterateBuiltPages`); `scripts/audit-dist.ts` (`auditBuiltSite`) |
| C3 | `LEGISLATOR_BUILT_PATH_PATTERN` (`^legislators/<slug>/index.html$`) does not match `legislators/index.html`, so a new `legislatorIndex` row cannot be ambiguous with `legislator`. M2-06's page-types test asserts `legislators/index.html` is **unclassified**. This card changes that assertion. | `src/server/route-patterns.ts`; `src/server/page-types.test.ts` |
| C4 | `checkReleaseSanity` requires at least one page of **every** `PAGE_TYPES` row, plus `index.html` and `404.html`. The index always builds, even from an empty database, so a new row is safe. The release CLI does **not** run `web-check`. | `scripts/site-release/release-sanity.ts`; `scripts/site-release/release-site.ts:118-125` |
| C5 | Astro's `site` is `SITE_ORIGIN`, or `https://example.invalid` when it is unset (laptop builds and `web-check`). An endpoint reads it as `context.site`. | `astro.config.ts` (`site: siteSettings.site`); `src/server/site-origin.ts` |
| C6 | Caddy owns the canonical URL: a 308 to the slash-less path, then `try_files {path} {path}/index.html`. Any non-`/_astro/` file is served `Cache-Control: no-cache` and compressed by `encode zstd gzip`. Staging adds `X-Robots-Tag: noindex, nofollow` to every response. **So a sitemap URL must be the slash-less path** (`/legislators/todd-young`, `/`). | `deploy/caddy/Caddyfile:55-90`; M2-10 §7.3 |
| C7 | `/lookup/results` is on-demand (`prerender = false`), so it leaves no HTML in `dist/client`. Every response from it carries `X-Robots-Tag: noindex` and the page carries `<meta name="robots" content="noindex">`. | M2-09 §4.2; `src/lookup-pages.a11y.test.ts` |
| C8 | `selectSeatStatus(terms, asOfDate)` and the copy helpers (`officeTitle`, `chamberName`, `partyLabel`, `seatPhrase`) are exported and pure. `todayInIndiana(new Date())` is the build's date. `getSitePages()` is memoised per build. | `src/server/legislator-page-model.ts:201`; `src/server/legislator-copy.ts`; `src/server/build-date.ts`; `src/server/site-pages.ts` |
| C9 | Each route's `getStaticPaths` wraps its work in `withErrorCodeInMessage`, so a typed error names its code in Astro's build failure. Tests of routes live **outside** `src/pages`, because Astro routes every `.ts` file there as an endpoint. | `src/pages/votes/[...vote].astro`; `src/legislator-route.a11y.test.ts` header |
| C10 | The current CSS is about 4.7 KiB gzip. A mock index with 198 rows (real name shapes, the classes used below, a former-member date on 36 rows) inside the built home page shell is **3.4 KiB gzip**. So the page is about 8 KiB of the 60 KiB static budget. | `scratchpad/est.mjs` over `dist/client/index.html` |
| C11 | `jsdom` (dev dependency) parses `contentType: 'application/xml'` and throws on XML that is not well-formed. `parse5` is HTML-only. The scripts already use dev dependencies (`parse5` in `page-facts.ts`). | `packages/web/package.json` |
| C12 | `templates-covered.test.ts` fails when a `.astro` file under `pages/`, `layouts/` or `components/` is not imported by some `*.a11y.test.ts`. | M2-06 C6 |

## 1. Context and scope

This card delivers three ways in to the pages, all static with zero JavaScript:

1. **`/legislators`**: every legislator row, linked to its page. It is grouped U.S. Senate → U.S. House → Indiana Senate →
   Indiana House → Former members. Each row shows the name (the link), the party and the district. Incoming and former
   members show their date. The data comes from `getSitePages().legislators`, with **no new read**: the read gains one
   column (§3.6).
2. **`/sitemap.xml`** (a sitemap index) and **four sitemap files** (`/sitemap-pages.xml`, `/sitemap-legislators.xml`,
   `/sitemap-bills.xml` and `/sitemap-votes.xml`) list every built page except `404`. **`/robots.txt`** points at the
   index and disallows `/lookup/results`. Astro endpoints emit all of them during the build. A new `web-check` step
   (`check-sitemap.ts`) proves that the sitemap URL set equals the built-page set.
3. **Home page and header:** a link to `/legislators` next to the lookup.

**Non-goals.**
- No `/bills` or `/votes` index (§10 Q4). No search, filter, sorting control or "jump to letter" (no JavaScript).
- No per-page `lastmod` from source update times (§10 Q3). No `changefreq` or `priority` (§10 Q2).
- No photos and no contact details on the index (M2-06 Q2 and Q3).
- No changes to Caddy, the smoke script or release sanity beyond the automatic new page-type row (§9).
- No schema change. No new dependency. No new error code.

## 2. Module layout

All paths are in `packages/web`.

```
src/pages/legislators/index.astro                     route: getSitePages().legislators + todayInIndiana → model; freshness; BaseLayout
src/components/legislator-index/legislator-index-body.astro   pure template: intro, "On this page" nav, one <section> per group (h2, count, <ul>)
src/components/legislator-index/legislator-index.a11y.test.ts axe over the body for the recorded legislator fixtures, inside the base layout
src/legislator-index-route.a11y.test.ts               axe over pages/legislators/index.astro (outside src/pages, C9), database edge mocked
src/server/legislator-index/legislator-index-model.ts pure: (views, asOfDate) → LegislatorIndexModel (grouping, row copy)
src/server/legislator-index/legislator-index-model.test.ts
src/server/legislator-index/legislator-index-copy.ts  pure vocabulary: group headings and intros, row detail, page title and description
src/server/legislator-index/legislator-index-copy.test.ts
src/server/legislator-index/legislator-name-order.ts  pure: compareLegislatorsByName (family name, Intl.Collator 'en' base, then display name, then slug)
src/server/legislator-index/legislator-name-order.test.ts
src/pages/sitemap.xml.ts                              endpoint: sitemap index over the non-empty groups
src/pages/sitemap-[group].xml.ts                      endpoint: getStaticPaths over the non-empty groups → one urlset each
src/pages/robots.txt.ts                               endpoint: robots.txt
src/server/sitemap/sitemap-groups.ts                  SITEMAP_GROUPS, SITEMAP_GROUP_OF_PAGE_TYPE (satisfies Record<PageTypeName, …>), file paths
src/server/sitemap/sitemap-paths.ts                   pure: SitePages → paths per group (static pages + legislatorPath/billPath/votePath)
src/server/sitemap/sitemap-paths.test.ts
src/server/sitemap/sitemap-xml.ts                     pure: renderUrlset, renderSitemapIndex, absoluteUrl, escapeXmlText
src/server/sitemap/sitemap-xml.test.ts
src/server/sitemap/robots-txt.ts                      pure: renderRobotsTxt(origin)
src/server/sitemap/robots-txt.test.ts
src/server/sitemap/sitemap-endpoints.ts               shared endpoint glue: snapshot + freshness + site → Response (one place for headers and error wrapping)
src/sitemap-endpoints.test.ts                         the three endpoints' GET with getSitePages/readDataFreshness mocked (outside src/pages, C9)
scripts/check-sitemap.ts                              web-check step: parse every sitemap file (jsdom XML), check the shape, compare the URL set with built HTML pages
scripts/check-sitemap.test.ts                         pure core over builtSiteFromText sites: every failure kind
src/server/page-types.ts                              (delta) legislatorIndex row; LEGISLATOR_INDEX_BUILT_PATH_PATTERN in route-patterns.ts
src/server/page-types.test.ts                         (delta) legislators/index.html → legislatorIndex
src/server/route-patterns.ts                          (delta) LEGISLATOR_INDEX_BUILT_PATH_PATTERN = /^legislators\/index\.html$/
src/server/site-routes.ts                             (delta) LEGISLATOR_INDEX_PATH = '/legislators'
src/server/read-models/legislator-page-view.ts        (delta) familyName: string | null (§3.6)
src/server/read-models/query-legislator-page-rows.ts  (delta) select legislators.familyName
src/server/read-models/assemble-legislator-page-views.ts      (delta) pass familyName through
src/testing/legislator-page-fixtures.ts               (delta) schema gains familyName; fixtures re-recorded (§8.3)
src/components/site-header.astro                      (delta) nav gains "All legislators" → /legislators
src/pages/index.astro                                 (delta) one paragraph linking /legislators
src/templates-covered.test.ts                         (delta) the two new templates
src/build.integration.test.ts                         (delta) index rows = legislators rows; checkSitemap passes; counts equal
justfile                                              (delta) web-check runs scripts/check-sitemap.ts after audit-dist
```

## 3. Public interfaces

### 3.1 Page type and route constants

```ts
// route-patterns.ts (delta)
/** Built file of the legislators index, relative to dist/client (M2-15). */
export const LEGISLATOR_INDEX_BUILT_PATH_PATTERN = /^legislators\/index\.html$/;

// page-types.ts (delta): between `lookup` and `legislator`
  /** /legislators (M2-15): every legislator by chamber; about 8 KiB of 60 (§0 C10). */
  legislatorIndex: {
    builtPathPattern: LEGISLATOR_INDEX_BUILT_PATH_PATTERN,
    javaScriptAllowed: false,
    documentBudgetKibibytes: STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES,
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
  },

// site-routes.ts (delta)
/** The legislators index (M2-15). Always built, so links to it need no gating. */
export const LEGISLATOR_INDEX_PATH = '/legislators' as const;
```

The index uses the standard 60 KiB budget. At about 8 KiB, it would take roughly 1,300 rows to reach the budget, more
than six times the current count.

### 3.2 Index model (`src/server/legislator-index/legislator-index-model.ts`)

```ts
import type { GovernmentLevel } from '@just-us/db';
import type { DateLabel, SeatStatus, StatusSentence } from '../legislator-page-model.js';
import type { LegislatorPageView } from '../read-models/legislator-page-view.js';
import type { IsoDate } from '../read-models/view-primitives.js';

/** Section order on the page; each id is also the section's fragment id ('#indiana-house'). */
export const LEGISLATOR_INDEX_GROUP_IDS = [
  'us-senate',
  'us-house',
  'indiana-senate',
  'indiana-house',
  'former-members',
] as const;
export type LegislatorIndexGroupId = (typeof LEGISLATOR_INDEX_GROUP_IDS)[number];

export interface LegislatorIndexRow {
  readonly slug: string;
  /** The link text: the name alone (its purpose comes from the list item, 2.4.4 in context). */
  readonly displayName: string;
  /** legislatorPath(slug): the legislator page type is always built alongside the index. */
  readonly href: `/legislators/${string}`;
  /**
   * The text after the name, split around an optional date for `<time>`:
   * serving  'Republican, District 7' | 'Democratic, statewide'
   * incoming 'Republican, District 7, takes office ' + date + ''
   * former   'Republican, Indiana State Representative for House District 90 until ' + date + ''
   * no seat  'Republican, seat not in our records'
   */
  readonly detail: StatusSentence;
}

export interface LegislatorIndexGroup {
  readonly id: LegislatorIndexGroupId;
  /** 'U.S. Senate' | 'U.S. House' | 'Indiana Senate' | 'Indiana House' | 'Former members' */
  readonly heading: string;
  /** '9 members.' | '1 member.' | the former-members explanation (§3.3). */
  readonly intro: string;
  /** Non-empty; ordered by compareLegislatorsByName. */
  readonly rows: readonly LegislatorIndexRow[];
}

export interface LegislatorIndexModel {
  readonly pageTitle: string;            // 'Indiana legislators'
  readonly description: string;
  readonly intro: string;
  /** Groups with at least one row, in LEGISLATOR_INDEX_GROUP_IDS order. */
  readonly groups: readonly LegislatorIndexGroup[];
  /** Set exactly when groups is empty (an empty database still builds the page). */
  readonly emptySentence: string | null;
}

/**
 * Pure. serving or incoming → the chamber group of the seat's term (level + chamber);
 * former or no-seat-on-record → 'former-members'. Status comes from terms only (M2-06 §9), never is_active.
 */
export function legislatorIndexGroupOf(level: GovernmentLevel, seat: SeatStatus): LegislatorIndexGroupId;

/** Pure, total, deterministic: same views and date → same model. */
export function toLegislatorIndexModel(
  views: readonly LegislatorPageView[],
  asOfDate: IsoDate,
): LegislatorIndexModel;
```

`SeatStatus`, `StatusSentence` and `DateLabel` are M2-06's exported types. Reusing `StatusSentence` lets one template
pattern render "text, `<time>`, text" on both pages.

An incoming member appears in the chamber of the seat they are taking, with "takes office {date}". A seat can then show
its serving holder and its incoming holder together for a few weeks (for example around 3 January 2027). The date
tells them apart. Incoming members do not get their own group.

```ts
// legislator-name-order.ts
/**
 * Family name (falling back to display name when null), compared by Intl.Collator('en', { sensitivity: 'base' }),
 * then display name, then slug, so the order is total and a rebuild is byte-identical.
 * DeLaney, DeVon, Deery sort as Deery < DeLaney < DeVon (case-insensitive); VanNatter under V; O'Brien under O.
 */
export function compareLegislatorsByName(
  left: Pick<LegislatorPageView, 'familyName' | 'displayName' | 'slug'>,
  right: Pick<LegislatorPageView, 'familyName' | 'displayName' | 'slug'>,
): number;
```

The collator is built once at module level. Both arguments are plain readonly data, so the function is pure.

### 3.3 Index copy (`legislator-index-copy.ts`)

The rules are M2-06's: plain words, describe without judging, and no colour or icons.

| Item | Text |
|---|---|
| Page title / `h1` | "Indiana legislators" |
| Description | "Everyone who represents Indiana in Congress and in the Indiana General Assembly, with links to the bills they introduced or signed on to and how they voted." |
| Intro (first `<p>`) | "Everyone who represents Indiana in Congress and in the Indiana General Assembly, listed by chamber. Choose a name to see their bills and votes." This is followed by a second `<p>`: "To find the five who represent you, [look up your address](/lookup)." |
| "On this page" nav | `<nav aria-label="Chambers on this page">` with a `<ul>` of fragment links to each rendered group |
| Group headings | `chamberName(level, chamber)` from `legislator-copy.ts`: "U.S. Senate", "U.S. House", "Indiana Senate" and "Indiana House". The last group is "Former members". |
| Chamber group intro | "{n} members." / "1 member." |
| Former group intro | "People who held one of these seats before and are not in office now. Their pages keep the bills and votes we recorded." |
| District label in a chamber group | federal Senate → "statewide"; federal House → "District {number}"; state → "District {number}"; a null number falls back to `district.name`. The chamber is already in the heading, so it is not repeated. |
| Serving row detail | "{party}, {district label}" |
| Incoming row detail | "{party}, {district label}, takes office {date}" |
| Former row detail | "{party}, {officeTitle} {seatPhrase} until {date}", for example "Republican, Indiana State Representative for House District 90 until November 3, 2026". The chamber is not in the heading, so it is spelled out. |
| No-seat row detail | "{party}, seat not in our records" |
| Party | `partyLabel(party)`. When the party is null, the row reads "Party not in our records". |
| Empty database | "We have no legislators in our records yet." |

### 3.4 Sitemap and robots (`src/server/sitemap/`)

```ts
// sitemap-groups.ts
import type { PageTypeName } from '../page-types.js';

export const SITEMAP_GROUPS = ['pages', 'legislators', 'bills', 'votes'] as const;
export type SitemapGroup = (typeof SITEMAP_GROUPS)[number];

/**
 * Every page type decides its sitemap group, or null to stay out of the sitemap. `satisfies` makes a
 * new PAGE_TYPES row a compile error until its card decides.
 */
export const SITEMAP_GROUP_OF_PAGE_TYPE = {
  home: 'pages',
  notFound: null,
  lookup: 'pages',
  legislatorIndex: 'pages',
  legislator: 'legislators',
  bill: 'bills',
  vote: 'votes',
} as const satisfies Readonly<Record<PageTypeName, SitemapGroup | null>>;

export const SITEMAP_INDEX_PATH = '/sitemap.xml' as const;
export const ROBOTS_TXT_PATH = '/robots.txt' as const;
/** '/sitemap-bills.xml': at the site root, because a sitemap may only list URLs at or below its own directory. */
export function sitemapGroupPath(group: SitemapGroup): `/sitemap-${SitemapGroup}.xml`;
/** The Astro param of src/pages/sitemap-[group].xml.ts, parsed back; undefined for anything else. */
export function parseSitemapGroup(value: string | undefined): SitemapGroup | undefined;

// sitemap-paths.ts
import type { SitePages } from '../read-models/read-site-pages.js';

/** The static pages, in this order: '/', LOOKUP_FORM_PATH, LEGISLATOR_INDEX_PATH. */
export const STATIC_SITEMAP_PATHS: readonly string[];

/**
 * Pure. Slash-less site paths per group, from the same path functions the routes use:
 * legislators → legislatorPath(view.slug), bills → billPath(view.routeKey), votes → votePath(view.routeKey).
 * Sorted by code unit within a group for byte-identical rebuilds. Throws WebRouteKeyInvalidError as the routes would.
 */
export function sitemapPathsByGroup(pages: SitePages): Readonly<Record<SitemapGroup, readonly string[]>>;

// sitemap-xml.ts
import type { IsoInstant } from '../read-models/view-primitives.js';

export const SITEMAP_NAMESPACE = 'http://www.sitemaps.org/schemas/sitemap/0.9' as const;
export const MAX_URLS_PER_SITEMAP = 50_000;
export const MAX_SITEMAP_BYTES = 50 * 1024 * 1024;

/** `${origin}${path}`; origin is Astro's validated site (no trailing slash); path starts with '/'. */
export function absoluteUrl(origin: string, path: `/${string}`): string;
/** & < > " ' → entities (the protocol requires entity escaping in <loc>). */
export function escapeXmlText(text: string): string;
/**
 * <?xml version="1.0" encoding="UTF-8"?> + <urlset xmlns=…> with one <url><loc>…</loc>[<lastmod>…</lastmod>]</url>
 * per path, newline-separated. Throws Error('impossible: …') for zero paths or more than MAX_URLS_PER_SITEMAP:
 * callers emit only non-empty groups, and the largest group is 3,928 paths.
 */
export function renderUrlset(origin: string, paths: readonly string[], lastModified: IsoInstant | null): string;
/** <sitemapindex> with one <sitemap><loc>…</loc>[<lastmod>…</lastmod>]</sitemap> per group. */
export function renderSitemapIndex(
  origin: string,
  groups: readonly SitemapGroup[],
  lastModified: IsoInstant | null,
): string;

// robots-txt.ts
/**
 * 'User-agent: *\nDisallow: /lookup/results\n\nSitemap: {origin}/sitemap.xml\n'.
 * /lookup stays crawlable; only the POST-only results route is disallowed (it is also noindex, C7).
 */
export function renderRobotsTxt(origin: string): string;

// sitemap-endpoints.ts (glue for the three src/pages endpoints)
import type { APIContext } from 'astro';
/** The build's sitemap inputs: one snapshot, freshness (loaded → instant, never-loaded → null), and the origin. */
export interface SitemapInputs {
  readonly pathsByGroup: Readonly<Record<SitemapGroup, readonly string[]>>;
  readonly nonEmptyGroups: readonly SitemapGroup[];
  readonly lastModified: IsoInstant | null;
  readonly origin: string;
}
export function readSitemapInputs(context: Pick<APIContext, 'site'>): Promise<SitemapInputs>;
/** Response with Content-Type 'application/xml; charset=utf-8' (dev server only; Caddy types the file by extension). */
export function xmlResponse(body: string): Response;
export function textResponse(body: string): Response;
```

`readSitemapInputs` throws `Error('impossible: Astro site is not set')` when `context.site` is undefined. The config
always sets it (C5).

**The endpoints:**

```ts
// src/pages/sitemap-[group].xml.ts
export const getStaticPaths = (() =>
  withErrorCodeInMessage(async () => {
    const pathsByGroup = sitemapPathsByGroup(await getSitePages());
    return SITEMAP_GROUPS.filter((group) => pathsByGroup[group].length > 0).map((group) => ({ params: { group } }));
  })) satisfies GetStaticPaths;

export const GET: APIRoute = (context) =>
  withErrorCodeInMessage(async () => {
    const group = parseSitemapGroup(context.params.group) ?? impossible('unknown sitemap group');
    const inputs = await readSitemapInputs(context);
    return xmlResponse(renderUrlset(inputs.origin, inputs.pathsByGroup[group], inputs.lastModified));
  });
// sitemap.xml.ts: renderSitemapIndex(origin, nonEmptyGroups, lastModified)
// robots.txt.ts:  renderRobotsTxt(origin)
```

`withErrorCodeInMessage` is the existing helper. If it is typed only for `getStaticPaths`, the implementer generalises
its type parameter and leaves its behaviour alone.

### 3.5 Sitemap check (`scripts/check-sitemap.ts`)

```ts
export const SITEMAP_CHECKS = {
  missingFile: 'sitemap-file-missing',          // sitemap.xml, a listed group file, or robots.txt absent
  notWellFormed: 'sitemap-not-well-formed',     // jsdom XML parse throws; or a DOCTYPE is present
  shape: 'sitemap-shape',                       // wrong root/namespace, unknown element, loc count ≠ 1, empty urlset,
                                                // > 50,000 URLs, > 50 MB, lastmod not W3C datetime
  foreignUrl: 'sitemap-url-not-on-origin',      // loc not `${origin}/…`, or has a query, fragment or trailing slash
  duplicate: 'sitemap-url-duplicate',
  notBuilt: 'sitemap-url-not-built',            // listed, but no built HTML page has that URL
  notListed: 'built-page-not-in-sitemap',       // built HTML page of a listed type that no sitemap lists
  wrongGroup: 'sitemap-url-in-wrong-group',     // page type's SITEMAP_GROUP_OF_PAGE_TYPE ≠ the file it is in
  excludedListed: 'sitemap-lists-excluded-page',// a page whose type maps to null (404) is listed
  robots: 'robots-txt',                         // missing Sitemap line for `${origin}/sitemap.xml` or Disallow: /lookup/results
} as const;
export type SitemapCheck = (typeof SITEMAP_CHECKS)[keyof typeof SITEMAP_CHECKS];

export interface SitemapFailure { readonly file: string; readonly check: SitemapCheck; readonly detail: string }

export interface SitemapReport {
  readonly failures: readonly SitemapFailure[];
  /** URLs over all group files (each counted once). */
  readonly listedUrlCount: number;
  /** Built HTML pages whose type maps to a group (every page except 404 today). */
  readonly listablePageCount: number;
  readonly urlCountByGroup: ReadonlyMap<SitemapGroup, number>;
}

/** 'index.html' → '/', 'legislators/index.html' → '/legislators', 'bills/us/119/hr/1/index.html' → '/bills/us/119/hr/1'. */
export function canonicalPathOfBuiltPage(relativePath: string): `/${string}`;

/** Pure over the built site (reads only sitemap*.xml and robots.txt; lists, never reads, HTML pages: M2-16 heap rule). */
export function checkSitemap<Name extends string>(
  site: BuiltSite,
  origin: string,
  pageTypes: Readonly<Record<Name, PageTypeDefinition>>,
  groupOfPageType: Readonly<Record<Name, SitemapGroup | null>>,
): SitemapReport;
```

The command is `check-sitemap.ts <dist/client>`. It resolves the origin as the build did:
`resolveSiteConfiguration(process.env.SITE_ORIGIN)`, which gives `example.invalid` when the variable is unset. It prints
"sitemap: pages 3, legislators 198, bills 3928, votes 2280 URLs; 6409 URLs for 6409 listable pages" and exits 1 with the
failure list. The output format follows `audit-dist`.

### 3.6 Read-model delta (M2-05-owned files; no schema change)

`LegislatorPageView` gains one field:

```ts
  /** legislators.family_name, for name order on the index (M2-15). Null when the source gave none. */
  readonly familyName: string | null;
```

The column already exists and is filled for all 198 (D3). The existing legislator query selects it, so the read is the
same and nothing new is queried.

The alternative was to parse a surname out of `displayName`. It is rejected because it gets compound surnames wrong
("Garcia Wilburn" would sort under W) and the source already gives the right answer.

The consumer contract and fixture schemas gain the field, and the seven legislator fixtures and the row fixture are
re-recorded (§8.3).

**Schema changes: none.**

## 4. Page structure and accessibility

```
<main id="main-content">
  <h1>Indiana legislators</h1>                                  (layout)
  <p>intro</p> <p>To find the five who represent you, <a href="/lookup">look up your address</a>.</p>
  <nav aria-label="Chambers on this page"><ul><li><a href="#us-senate">U.S. Senate</a></li> … </ul></nav>
  <section id="us-senate">                                      (id only: no region landmark; see below)
    <h2>U.S. Senate</h2>
    <p>2 members.</p>
    <ul class="space-y-2">
      <li><a href="/legislators/todd-young">Todd Young</a>
          <span class="block text-muted-foreground">Republican, statewide</span></li>
    </ul>
  </section>
  … Indiana House … Former members (rows with <time datetime="2026-11-03">November 3, 2026</time>)
</main>
```

- **Sections have `id` only and no `aria-label` or `aria-labelledby`**, as on the legislator page (M2-06 §5.1). They
  add no region landmarks, and the headings carry the structure: one `h1`, up to five `h2`.
- **Lists, not tables.** Each row is a name plus one phrase. It has no columns to compare, so a table would add header
  noise without adding meaning.
- **Link text is the name.** The detail line sits outside the link, so a screen-reader link list reads 198 distinct
  names (slugs and names are unique, M2-06 D2).
- **The "On this page" nav is a second `nav` landmark.** Its distinct `aria-label` keeps it apart from "Primary". The
  dist audit checks its fragment links (`missing-fragment-target`). It lets a keyboard user reach the Indiana House
  (the 100-row group, about 61 rows down) without tabbing through every name above it.
- **Target size (2.5.8):** the same `space-y-2` list rhythm as the legislator page's bill lists, which `a11y-browser`
  already passes.
- **Reflow:** short lines with no fixed widths. Long names wrap.
- **Print:** the existing rules apply (M2-06 C9). The nav is hidden through `[data-print='hide']`.
- **No JavaScript:** no islands and no `client:*`. The audit enforces `javaScriptAllowed: false`.

**Header and home (deltas).**
- `site-header.astro`'s Primary nav becomes Home · Find your legislators · **All legislators** (`/legislators`).
- `index.astro` gains, after the intro paragraph: "Or [see every Indiana legislator by chamber](/legislators)."
- Both stay zero-JS. Every page gains about 40 bytes.

## 5. Data flow

### 5.1 `just web-build` / release build

1. `pages/legislators/index.astro` frontmatter: `const { legislators } = await getSitePages()` (the memoised snapshot
   shared with every route), `asOfDate = todayInIndiana(new Date())`, `toLegislatorIndexModel(legislators, asOfDate)`,
   `readDataFreshness(...)`. Astro writes `dist/client/legislators/index.html`.
2. `sitemap-[group].xml.ts` `getStaticPaths` uses the same snapshot and gives the non-empty groups. A full build has
   all four; an empty database has `pages` only.
3. Each group's `GET` builds the paths from the snapshot through the route path functions and gets
   `lastModified = freshness.kind === 'loaded' ? toIsoInstant(lastSuccessfulRunFinishedAt) : null`. It renders the
   urlset. Astro writes `dist/client/sitemap-<group>.xml` (C1).
4. `sitemap.xml.ts` writes the index over the same non-empty groups. `robots.txt.ts` writes `robots.txt`. The origin
   comes from `context.site` (`SITE_ORIGIN` on staging and production, `example.invalid` elsewhere).
5. `web-check`: validate-html, audit-dist (now also counting "legislatorIndex: 1 page"), **check-sitemap**, and the
   weight check. `a11y-browser` visits the index automatically as the first and largest page of its type.
6. Release: `checkReleaseSanity` now also requires a `legislatorIndex` page (C4). Caddy serves `/sitemap.xml` as
   `text/xml`, compressed and `no-cache` (C6).

### 5.2 Incremental

None. Every build is a pure function of one snapshot plus the build date. The daily refresh (M2-10 `daily-refresh`)
re-evaluates incoming and former status, and the sitemap's `lastmod`.

### 5.3 Why the endpoints cannot drift from the pages unnoticed

The sitemap is computed from the same snapshot with the same path functions the routes use, not from `dist`. Drift
could only come from a code change, such as a route that skips some views. `check-sitemap` in `web-check` (part of
`just check`) and the build integration test compare the two sets in both directions on every change.

## 6. Error taxonomy

| Failure | Kind | Behaviour |
|---|---|---|
| A route key cannot form a path | `WebRouteKeyInvalidError` (`WEB_ROUTE_KEY_INVALID`, existing) | thrown by `legislatorPath`, `billPath` or `votePath` inside `getStaticPaths`/`GET`. `withErrorCodeInMessage` puts the code in Astro's failure, and the build stops before a release is promoted. |
| The snapshot read fails | `WebSiteReadFailedError` (existing) | same as every route |
| `context.site` undefined; unknown `group` param; zero or more than 50,000 paths passed to `renderUrlset` | programmer error | `Error('impossible: …')` |
| The page model meets an impossible seat (a former term without an end) | programmer error | as M2-06 |
| Sitemap and built pages disagree, XML malformed, robots wrong | check failure list (`SITEMAP_CHECKS`) | `check-sitemap` lists **every** failure and exits 1, like `audit-dist`. These are not exceptions: a report is the expected output. |

There are no new error classes or codes. A legislator with a null party or family name is an expected state with fixed
copy or fallback ordering, not an error.

## 7. Idempotency, rate limits, retries

- **Byte-identical rebuilds** from one snapshot and one date. The index is ordered by `compareLegislatorsByName`, which
  ends on the slug. Sitemap paths are code-unit sorted within each group. The XML has a fixed layout and no build
  timestamp: `lastmod` is the data's freshness, not the build time.
- No HTTP, no quotas, no retries. One database snapshot per build, as before.

## 8. Configuration

| Name | Default | Effect |
|---|---|---|
| `SITE_ORIGIN` (existing) | unset → `https://example.invalid` | origin of every `<loc>` and of the robots `Sitemap:` line; read by the build and by `check-sitemap` |
| `WEB_DATABASE_URL` (existing) | — | the snapshot |

There are no new variables or flags. Staging serves a staging-origin sitemap and an allowing `robots.txt`, and its
`X-Robots-Tag: noindex, nofollow` header keeps it out of indexes. **A `Disallow: /` on staging would be worse**: it
stops crawlers from fetching pages and so from ever seeing the noindex header.

## 9. Test plan

### 9.1 Acceptance criteria → tests

| AC | Test | Kind | File |
|---|---|---|---|
| 1. `/legislators` lists every legislator grouped by chamber, with district and party, from the M2-05 read | Build against `insertReadModelScenario`. Parse `legislators/index.html` (parse5) and assert: the set of `/legislators/<slug>` hrefs equals `select slug from legislators` (every row, the inactive one included); every row has a party phrase; the `h2` order is the expected subset of the five headings; the inactive no-terms legislator is under "Former members". | integration | `src/build.integration.test.ts` (delta) |
| 1 (logic) | Grouping, status, copy and order over the seven recorded fixtures plus synthetic view edits (§9.2) | unit | `legislator-index-model.test.ts`, `legislator-name-order.test.ts`, `legislator-index-copy.test.ts` |
| 2. `sitemap.xml` and `robots.txt` are emitted and list every built page; a test counts them | In the same build: `checkSitemap(site, 'https://example.invalid', PAGE_TYPES, SITEMAP_GROUP_OF_PAGE_TYPE)` has no failures; `listedUrlCount === listablePageCount === listBuiltPagePaths(site).length - 1` (404); the per-group counts equal SQL counts (legislators, bills, live votes) and `pages === 3`; `robots.txt` has the Sitemap and Disallow lines; no `sitemap-*.xml` exists for an empty group (in the empty-database case only `sitemap-pages.xml`, with 3 URLs). The same check runs in `web-check` over the dev build (6,409 URLs). | integration + web-check | `src/build.integration.test.ts`; `scripts/check-sitemap.ts` |
| 2 (shape) | Each failure kind of `SITEMAP_CHECKS` is produced by a planted defect in a `builtSiteFromText` site: a missing index; a group file listed but absent; malformed XML; a DOCTYPE; wrong namespace; `<url>` with two `<loc>`; an empty urlset; a foreign origin; a trailing slash; a query; a duplicate; a URL with no page; a built page not listed; a bill URL in `sitemap-votes.xml`; `/404` listed; robots with no Sitemap line; robots with no Disallow line. A clean site gives zero failures. | unit | `scripts/check-sitemap.test.ts` |
| 2 (rendering) | `renderUrlset` and `renderSitemapIndex`: exact output for 2 paths with and without `lastmod`; XML escaping (`&` in a path); the impossible cases throw; the output parses through jsdom XML with the right namespace. `sitemapPathsByGroup` over the read-model fixtures: paths equal `legislatorPath`/`billPath`/`votePath`, sorted, no duplicates. `renderRobotsTxt` exact text. `canonicalPathOfBuiltPage` cases. `SITEMAP_GROUP_OF_PAGE_TYPE` covers every `PAGE_TYPE_NAMES` entry. | unit | `sitemap-xml.test.ts`, `sitemap-paths.test.ts`, `robots-txt.test.ts`, `check-sitemap.test.ts` |
| 2 (endpoints) | The three `GET`s with `getSitePages` and `readDataFreshness` mocked: content and content type; `never-loaded` freshness → no `<lastmod>`; `getStaticPaths` skips empty groups; an undefined `site` throws. | unit | `src/sitemap-endpoints.test.ts` |
| 3. Complete HTML, no JavaScript, WCAG 2.2 AA via the toolchain, weight under budget | (a) axe in jsdom over the body for every fixture combination, and over the route inside the base layout, under each freshness state; (b) the build's audit (zero `<script>`, one `h1`, skip link, fragment targets), html-validate, and `checkPageWeights` with the `legislatorIndex` row; (c) `a11y-browser` picks the index (first and largest of its type): axe with contrast, 320 px reflow, reduced motion; (d) `templates-covered` includes both templates; (e) `page-types.test.ts`: `legislators/index.html` → `legislatorIndex`, and `legislators/index/index.html` stays `legislator`. | unit + integration + browser | `legislator-index.a11y.test.ts`, `src/legislator-index-route.a11y.test.ts`, `src/build.integration.test.ts`, `scripts/a11y-browser.ts` (unchanged), `src/templates-covered.test.ts`, `page-types.test.ts` |
| 3 (header/home) | `pages.a11y.test.ts` and `components.a11y.test.ts` still pass. The home page and the header contain `href="/legislators"`. The audit's link closure proves it resolves. | unit + integration | existing files (delta) |
| Release | `release-sanity.test.ts`: a listing without `legislators/index.html` is refused with `no page of type "legislatorIndex"` | unit | `scripts/site-release/release-sanity.test.ts` (delta) |

### 9.2 Pure-logic cases (`legislator-index-model.test.ts`, `legislator-name-order.test.ts`)

- **Groups from the fixtures:**
  - `todd-young` → us-senate, "statewide";
  - `andre-carson` → us-house, "District 7";
  - `allissa-impink` → indiana-senate;
  - `mark-genda` → indiana-house;
  - `greg-walker` → former-members, with the until-date in `<time>`;
  - `andy-zay` → former-members, "seat not in our records";
  - `michelle-davis` → indiana-senate (the open Senate term wins over the closed House term).
- **Incoming** (a fixture with its term's `startOn` moved after `asOfDate`): the row is in its chamber group with "takes
  office {date}". **The same view a day after its `endOn`** moves to former-members. Status is never read from
  `is_active` (the view does not carry it).
- **Null cases:** null party gives "Party not in our records". A null family name sorts by display name. A null
  district number falls back to `district.name`.
- **Empty groups** are omitted, and their nav links with them. No views at all gives `groups = []` and the empty
  sentence.
- **Order:** Deery < DeLaney < DeVon; Garcia Wilburn under G; O'Brien before Oliver; VanNatter under V; "André" equals
  "Andre" at base sensitivity, then display name, then slug decide. Shuffled input gives identical output.
- **Determinism:** the model of the seven fixtures is deep-equal across two calls and input orders.
- **Copy:** "1 member." versus "{n} members."; the former phrase uses `officeTitle` and `seatPhrase` exactly as M2-06.

### 9.3 Fixtures to record

- **Re-record** the seven legislator fixtures (`just web-record-legislator-fixtures`) so they carry `familyName`. Also
  re-record the read-model row fixture `fixtures/rows/legislator-page-rows.json` (`just web-record-read-model-fixtures`).
  If the re-recording changes other values (data drift since 2026-12-19), the implementer records the drift on the card,
  as M2-06 did, and fixes the tests that pinned the old values.
- **No new fixture files.** The index tests reuse the seven legislator fixtures. The sitemap tests use
  `builtSiteFromText` sites, which are constructed outputs of our own renderer and not recordings of an external
  source, so they do not fall under the "never fabricated" rule. This follows `audit-dist.test.ts`.

## 10. Alternatives considered

- **A post-build script writing the sitemap from `dist/client`.** This is true by construction. It is rejected because
  every build path would have to call it: `just web-build`, the release CLI's `buildSite`, the integration builds and
  the lookup-fixture build. Missing one ships a site without a sitemap. It also needs the database again for `lastmod`.
- **An inline Astro integration (`astro:build:done`) listing the built pages.** It runs on every `astro build`, which
  fixes the wiring problem, but `astro.config.ts` cannot import workspace packages (`site-origin.ts` header). So it
  cannot read freshness, and the snapshot logic would split between config and routes. The endpoints plus
  `check-sitemap` give the same guarantee with less machinery.
- **`@astrojs/sitemap`.** A new dependency. It builds from Astro's route list, gives no per-type split under our names,
  and has no `lastmod` from our data. Rejected per the dependency rule.
- **One `sitemap.xml` with all 6,409 URLs.** Legal (D5) and simpler by one file. Per-type files are chosen because
  Search Console reports indexing coverage per submitted sitemap, which shows at a glance whether vote pages index
  differently from bills. Each file also stays far from the limits as the 2027 session adds bills.
- **Former members hidden, or mixed into their old chamber.** Hiding them leaves 37 pages reachable only through bills
  and votes. Mixing them in shows two people per seat with no way to tell them apart except small print. A final group
  is clear and needs no JavaScript to collapse.
- **A table per chamber (Name | Party | District).** Rejected: no comparison across columns, more markup, and every row
  announced with headers.
- **District order within a chamber.** It is useful to people who know their district, but they are better served by
  the lookup. Name order is what a reader scanning for a known name expects (§11 Q6).
- **Release sanity requiring `sitemap.xml` and `robots.txt`.** An endpoint either emits its file or fails the build,
  and `check-sitemap` runs in `just check`. Adding a non-HTML listing to `BuiltReleaseListing` is left out as
  speculative.
- **Surname parsed from the display name.** Rejected (§3.6).

## 11. Open questions for Dakota (recommendations in bold)

1. **Former members on the index.** The card says "all 162". There are 198 rows today: 161 serving, 36 who left office
   on 2026-11-03 and `andy-zay` with no seat on record. **Recommendation: list every row, with the 37 in a final
   "Former members" group (always expanded, since there is no JavaScript). AC 1 then reads "every legislator (198
   today)".**
2. **`changefreq` and `priority`.** Google ignores both, and guessed values are noise. **Recommendation: omit them.**
3. **`lastmod`.** As briefed, every `<url>` and `<sitemap>` carries the latest successful ingest time. That is
   literally true, because every page's footer says "Data last updated". But it moves forward hourly for all 6,409
   URLs (D6), and Google discounts a `lastmod` that changes on everything. **Recommendation: ship it as designed for
   launch. File a follow-up card for per-page `lastmod` (the newest source change behind each page) if Search Console
   shows crawl budget being spent on unchanged pages.** The alternative is to omit `<url>` `lastmod` and keep it only
   on the index entries.
4. **`/bills` and `/votes` indexes.** Out of this card: they are paging problems (3,928 and 2,280 rows), and the sitemap
   already exposes those pages to search engines. **Recommendation: defer to a follow-up card after launch. Readers
   reach bills and votes through legislator pages.**
5. **Header link.** **Recommendation: add "All legislators" to the Primary nav on every page (about 40 bytes each),
   not just the home page link the card mentions.**
6. **Order within a chamber.** **Recommendation: by last name (family name from the source) in every group, the U.S.
   House included, rather than by district number.**
