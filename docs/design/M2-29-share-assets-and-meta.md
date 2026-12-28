# M2-29 design: share assets and meta (v0.1, 2026-12-28)

Status: **awaiting Gate 1.** Card: `kanban/cards/M2-29-share-assets-and-meta.md`. Research:
`docs/research/M2-29-share-assets.md`. Builds on M2-04 (layout, tokens, web-check), M2-10 (`SITE_ORIGIN`, Caddy) and
M2-15 (path functions, `check-sitemap`).

## 0. Facts checked while designing

Run on 2026-12-28 in the scratchpad with the repo's installed packages, on macOS and in `just-us-jobs:local` with
`--network none`. Nothing was fetched.

| # | Fact | Consequence |
|---|---|---|
| F1 | **Palette PNGs were not byte-identical across platforms here, which contradicts research finding 9.** Same sharp 0.35.6, libvips 8.18.8 and libpng 1.6.59, same SVG bytes, same pixels, same file length; different bytes for every image. | Do not use `palette: true`. |
| F2 | **8-bit greyscale, non-palette PNG at level 9 is byte-identical** on both: 10 sample cards and 4 icon sizes. Cards are 8.0 to 15.3 KiB. | This is the encoder. Every colour used is neutral, so greyscale loses nothing, and a card cannot contain a hue. |
| F3 | fontkitten 1.0.3 reads the repo's woff2 directly. | No font conversion step. |
| F4 | Ten cards, including font parsing: 175 ms on the laptop, 219 ms in the container at 2 CPUs. | Well inside the 5 s budget. |
| F5 | A minimal Astro 7 project with the Node adapter prerendered a `[image].png.ts` endpoint using sharp and fontkitten, both left external. The font resolved with `createRequire(import.meta.url)`. The endpoint's chunk was not in the final `dist/server`. | An endpoint works, and the web server never loads it. |
| F6 | `Astro.url.pathname` in a prerendered page is `/a/`, with a slash. Served URLs have none. | Canonical URLs come from the path functions, never from `Astro.url`. |
| F7 | Caddy 2.11.9 types `.webmanifest` only through the machine's `/etc/mime.types`. Without that file it sends **no** `Content-Type`. `.png`, `.ico` and `.svg` are typed either way. An explicit `header` gave the right type in both cases. | Add a Caddy header rule. |
| F8 | Adding the two dev dependencies offline changes 5 places in `package-lock.json`: two lines in the `packages/web` entry, and three `optional` flags that become `devOptional`. No version, URL or integrity changes. | The lockfile cannot stay literally unchanged; the installed tree does. |
| F9 | In the local build, 524 of 2,280 vote descriptions exceed 160 characters (max 375). The longest lead is 82 and the longest result 43. | The question can be cut and the result kept. |
| F10 | `truncateAtWord` already exists in `server/truncate-at-word.ts`, pure and tested. | Reuse it; no new helper. |
| F11 | `audit-dist` takes 3.5 s over 6,413 pages. | A further one-pass check costs about the same in `web-check`, not in the build. |

## 1. Context and scope

Delivers: Open Graph, Twitter card and canonical tags; nine card images made in the build; a favicon set and manifest;
a true home description; a cap on vote descriptions; a web-check step that proves all of it on the built site.

Non-goals: per-page images, a drawn logo, dark or bold cards, JSON-LD, `twitter:*` beyond `twitter:card`, submitting
URLs to any platform's preview tool, and marketing copy (M2-28).

Two deliberate exceptions to "every page has every tag":

- **404** has no canonical and no `og:url`. It is served at any missing URL, and `/404` itself answers 404, so there is
  no true URL to name. It has every other tag.
- **`/lookup/results`** has icons but no share or canonical tags. It answers a POST, is `noindex`, and shows an address.
  It is not one of the nine page types.

## 2. Module layout

All paths are under `packages/web/` unless they start with `deploy/` or `tools/`. This is a build feature with no source
client or loader: pure functions (cards, head, SVG) sit inside two edges (PNG encoding, file writing).

New:

| File | Purpose |
|---|---|
| `src/server/home-page-copy.ts` | `HOME_PAGE_TITLE`, `HOME_PAGE_DESCRIPTION`; M2-28 pins these |
| `src/server/share/share-cards.ts` | labels, file stems, `og:type` per page type; image path and alt text; colours |
| `src/server/share/share-head.ts` | pure: page facts to the head's values |
| `src/components/share-tags.astro` | renders a `ShareHead` |
| `src/components/site-icons.astro` | icon and manifest links, `theme-color` |
| `src/server/share-image/glyph-outlines.ts` | font loading; text to an SVG path |
| `src/server/share-image/share-image-svg.ts` | pure: card SVG |
| `src/server/share-image/monogram-svg.ts` | pure: icon SVG |
| `src/server/share-image/encode-neutral-png.ts` | SVG to greyscale PNG (the only importer of sharp) |
| `src/server/share-image/encode-ico.ts` | pure: one PNG wrapped as an ICO |
| `src/server/share-image/render-site-icons.ts` | the full icon set as bytes by file name |
| `src/server/share-image/fixtures/share-image-hashes.json` | recorded SHA-256 per card |
| `src/pages/share/[image].png.ts` | prerendered endpoint, nine static paths |
| `scripts/write-site-icons.ts` | `just web-icons`: writes the icons to `public/` |
| `scripts/check-share-assets.ts` | web-check step (§3.6) |
| `public/{icon.svg,favicon.ico,apple-touch-icon.png,icon-192.png,icon-512.png,icon-maskable-512.png}` | generated, committed |
| `public/manifest.webmanifest` | generated by the same script, committed |

Changed: `base-layout.astro` and every page that uses it; `vote-heading.ts`; `vote-static-paths.ts`; `errors.ts`;
`scripts/page-facts.ts`; `testing/render-astro.ts` (pass `astroConfig: { site: UNSET_SITE_ORIGIN }`);
`packages/web/package.json`; `package-lock.json`; `justfile`; `deploy/caddy/Caddyfile`; `tools/deploy/caddyfile*.test.ts`.

**Import rule.** `base-layout.astro` also renders the on-demand results page, so nothing it imports may reach
`share-image/`, sharp, fontkitten or culori. A test enforces it (T14).

## 3. Public interfaces

### 3.1 Cards (`share/share-cards.ts`)

```ts
import type { PageTypeName } from '../page-types.js';

export const OPEN_GRAPH_TYPES = { website: 'website', article: 'article' } as const;
export type OpenGraphType = (typeof OPEN_GRAPH_TYPES)[keyof typeof OPEN_GRAPH_TYPES];

export interface ShareCard {
  /** The one line under the wordmark. */
  readonly label: string;
  /** Kebab-case file name part. */
  readonly fileStem: string;
  readonly openGraphType: OpenGraphType;
}

/** `satisfies` makes a new PAGE_TYPES row a compile error until it has a card. */
export const SHARE_CARDS = {
  home: { label: 'What your Indiana legislators did', fileStem: 'home', openGraphType: 'website' },
  lookup: { label: 'Find your legislators', fileStem: 'lookup', openGraphType: 'website' },
  legislatorIndex: { label: 'Indiana legislators by chamber', fileStem: 'legislators', openGraphType: 'website' },
  legislator: { label: 'A lawmaker in Indiana', fileStem: 'legislator', openGraphType: 'article' },
  bill: { label: 'A bill', fileStem: 'bill', openGraphType: 'article' },
  vote: { label: 'A vote', fileStem: 'vote', openGraphType: 'article' },
  methodology: { label: 'How this site works', fileStem: 'methodology', openGraphType: 'website' },
  policyDocument: { label: 'A document about this site', fileStem: 'policy', openGraphType: 'website' },
  notFound: { label: 'Page not found', fileStem: 'not-found', openGraphType: 'website' },
} as const satisfies Readonly<Record<PageTypeName, ShareCard>>;

export const SHARE_IMAGE_SIZE = { width: 1200, height: 630 } as const;
export const SHARE_IMAGE_MAX_BYTES = 40 * 1024;
/** Platforms cache a preview by URL. Raise this whenever a card's pixels change. */
export const SHARE_IMAGE_REVISION = 1;

/** Hex of the light tokens background, foreground, muted-foreground and the dark background. Tested against them. */
export const SHARE_COLOURS = {
  paper: '#ffffff', ink: '#0a0a0a', mutedInk: '#636363', darkPaper: '#0a0a0a',
} as const;

/** '/share/bill-v1.png' */
export function shareImagePath(pageType: PageTypeName): `/share/${string}.png`;
/** 'just us. A lawmaker in Indiana. Page: Todd Young, U.S. Senator.' The page part is left out when it equals the label. */
export function shareImageAlt(pageType: PageTypeName, pageTitle: string): string;
```

`website` for lookup, methodology, policy and 404 is this design's reading; the brief named only home and the index.

### 3.2 Head data (`share/share-head.ts`)

```ts
export type SitePath = `/${string}`;

/** What a page tells the layout. Paths come from site-routes.ts and its siblings. */
export type PageShare =
  | { readonly pageType: Exclude<PageTypeName, 'notFound'>; readonly canonicalPath: SitePath }
  | { readonly pageType: 'notFound'; readonly canonicalPath: null };

export interface ShareHeadInput {
  readonly share: PageShare;
  readonly pageTitle: string;
  readonly description: string;
  /** Bare origin, no trailing slash. */
  readonly siteOrigin: string;
}

export interface ShareHead {
  /** Null on the 404 page only: no canonical link and no og:url. */
  readonly canonicalUrl: string | null;
  readonly openGraphType: OpenGraphType;
  readonly siteName: string;
  readonly title: string;
  readonly description: string;
  readonly image: {
    readonly url: string;
    readonly width: number;
    readonly height: number;
    readonly alt: string;
  };
  readonly twitterCard: 'summary_large_image';
}

/** Pure. */
export function buildShareHead(input: ShareHeadInput): ShareHead;
```

`base-layout.astro` gains one **required** prop, `share: PageShare | null`, so a new page does not compile until it
decides. Only `lookup/results.astro` passes `null`. The layout reads the origin from `Astro.site` through the existing
`siteOriginOf`, moved from `sitemap-endpoints.ts` to its own import-light module, and only when `share` is not null.

| Page type | `canonicalPath` | `og:title` (= `pageTitle`) | `og:description` |
|---|---|---|---|
| home | `HOME_PATH` | `HOME_PAGE_TITLE` | `HOME_PAGE_DESCRIPTION` |
| lookup | `LOOKUP_FORM_PATH` | `LOOKUP_COPY.formPage.title` | `LOOKUP_COPY.site.description` |
| legislatorIndex | `LEGISLATOR_INDEX_PATH` | model title | `LEGISLATOR_INDEX_DESCRIPTION` |
| legislator | `legislatorPath(model.slug)` | `model.pageTitle` | `model.description` |
| bill | `billPath(view.routeKey)` | `page.documentTitle` | `page.metaDescription` |
| vote | `votePath(view.routeKey)`, added to the props by `toVoteStaticPaths` | `model.documentTitle` | `model.description`, capped (§3.5) |
| methodology | `METHODOLOGY_PATH` | `METHODOLOGY_PAGE_TITLE` | `METHODOLOGY_DESCRIPTION` |
| policyDocument | the document's own path constant | `policyDocument.title` | `policyDocument.description` |
| notFound | `null` | `Page not found` | existing literal |

`og:title` leaves out " | just us" because `og:site_name` carries it. Emitted markup:

```html
<link rel="canonical" href="https://just-us.fyi/legislators/todd-young" />
<meta property="og:type" content="article" />
<meta property="og:url" content="https://just-us.fyi/legislators/todd-young" />
<meta property="og:site_name" content="just us" />
<meta property="og:title" content="Todd Young, U.S. Senator" />
<meta property="og:description" content="…same text as meta description…" />
<meta property="og:image" content="https://just-us.fyi/share/legislator-v1.png" />
<meta property="og:image:type" content="image/png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:image:alt" content="just us. A lawmaker in Indiana. Page: Todd Young, U.S. Senator." />
<meta name="twitter:card" content="summary_large_image" />
```

`site-icons.astro`, on every page including the results page:

```html
<link rel="icon" href="/favicon.ico" sizes="32x32" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<link rel="manifest" href="/manifest.webmanifest" />
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff" />
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0a0a0a" />
```

There are two `theme-color` tags because the site itself has a dark mode. The one-theme rule applies to the images.

### 3.3 Image renderer (`share-image/`)

```ts
export interface PositionedText {
  readonly text: string;
  readonly fontSizePixels: number;
  readonly x: number;
  readonly baselineY: number;
  readonly fill: `#${string}`;
}
export interface OutlinedText {
  /** One <path>; coordinates rounded to 2 decimals. */
  readonly svgPath: string;
  readonly widthPixels: number;
}
export interface GlyphOutliner {
  /** Throws ShareImageTextError when a character has no glyph. */
  outline(text: PositionedText): OutlinedText;
  /** Bounding box in font units, for centring the monogram. */
  measure(text: string): { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
}
/** Reads the self-hosted latin upright woff2 at its default weight, 400. */
export function loadBodyFontOutliner(): GlyphOutliner;

/** Pure. Throws ShareImageTextError when a line is wider than 1,040 px. */
export function renderShareImageSvg(
  outliner: GlyphOutliner, content: { readonly label: string; readonly siteHost: string },
): string;

/** Pure. `inkFraction`: the taller side of the ink as a share of the square. */
export function renderMonogramSvg(outliner: GlyphOutliner, inkFraction: number): string;

/** flatten on paper → 'b-w' → png({ compressionLevel: 9 }); never palette (F1, F2). */
export function encodeNeutralPng(
  svg: string, size: { readonly width: number; readonly height: number },
): Promise<Uint8Array>;

/** ICONDIR + one ICONDIRENTRY + the PNG. Pure. */
export function encodeIco(png: Uint8Array, sizePixels: 32): Uint8Array;
```

Card layout, left edge x = 80, on a paper rectangle:

| Line | Text | Size | Baseline | Colour |
|---|---|---|---|---|
| Wordmark | `just us` (`SITE_NAME`) | 136 px | 250 | ink |
| Label | from `SHARE_CARDS` | 64 px | 380 | ink |
| Foot | host of `SITE_ORIGIN` | 40 px | 550 | muted ink (6.0:1) |

The widest proposed label measures 932 px of 1,040. An EC2 host name measures 843 px. Text is outlined without kerning,
which looked right in the rendered samples.

### 3.4 Icons

The mark is lowercase `ju` in the body font at weight 400, ink on paper, centred by its ink box. Each file is drawn from
one function at one of two framings:

| File | Pixels | `inkFraction` | Used by |
|---|---|---|---|
| `icon.svg` | vector | 0.80 | browsers |
| `favicon.ico` | 32 | 0.80 | browsers without SVG icons |
| `apple-touch-icon.png` | 180 | 0.58 | iOS |
| `icon-192.png`, `icon-512.png` | 192, 512 | 0.80 | manifest, `purpose: "any"` |
| `icon-maskable-512.png` | 512 | 0.58 | manifest, `purpose: "maskable"` |

At 0.58 the ink's diagonal is 396 of 512, inside the 409 safe circle. `ju` was readable at 32 px and still readable, if
soft, at 16 px. The maskable file is an addition to the brief: without it Android crops the mark or adds a border.

Manifest: `name` and `short_name` "just us", `start_url` "/", `display` "browser", `background_color` and
`theme_color` `#ffffff`, and the three icons. `display: browser` because this is a website, not an installed app.

### 3.5 Descriptions

```ts
export const HOME_PAGE_TITLE = 'What your Indiana legislators did';
export const HOME_PAGE_DESCRIPTION =
  'The bills your Indiana legislators introduced or signed on to, and how they voted. Plain-language pages with official summaries where they exist.';
```

145 characters. "Where they exist" matters: about 44% of the federal bills tracked have a summary (M2-28 research).

`buildVoteDescription` gets `VOTE_META_DESCRIPTION_MAX_CHARACTERS = 160`. When the full text is longer, only the question
is cut with `truncateAtWord`, so the result survives:

> How Indiana's U.S. senators voted on roll call 531, September 29, 2025: On the Cloture Motion, Michael G. Waltz, of Florida,… Result: Cloture Motion Agreed to.

If fewer than 20 characters are left for the question, the whole string goes through `truncateAtWord` instead. Text
already within 160 is unchanged. No full stop follows "…".

### 3.6 Web-check step (`scripts/check-share-assets.ts`)

`PageFacts` gains `metaTags: readonly PageMetaTag[]`, where a tag is
`{ attribute: 'name' | 'property'; key: string; content: string; media: string | null }`.

```ts
export const SHARE_ASSET_CHECKS = {
  missingTag: 'share-tag-missing',
  duplicateTag: 'share-tag-duplicate',
  wrongValue: 'share-tag-value',
  foreignUrl: 'share-url-not-on-origin',
  missingImage: 'share-image-missing',
  badImage: 'share-image-format',
  badIcon: 'site-icon',
  badManifest: 'web-manifest',
} as const;
export type ShareAssetCheck = (typeof SHARE_ASSET_CHECKS)[keyof typeof SHARE_ASSET_CHECKS];

export interface ShareAssetFailure {
  readonly relativePath: string;
  readonly check: ShareAssetCheck;
  readonly detail: string;
}
export interface ShareAssetReport {
  readonly failures: readonly ShareAssetFailure[];
  readonly pageCountByType: ReadonlyMap<PageTypeName, number>;
  readonly imageBytesByPath: ReadonlyMap<string, number>;
}
/** Pure over the built site; reads pages one at a time (M2-16 heap rule). */
export function checkShareAssets(site: BuiltSite, origin: string): ShareAssetReport;
```

It reports every failure and prints at most 200, as `check-sitemap` does. Rules, for every built page:

1. Each tag in §3.2 appears exactly once, with the `og:type`, image, width and height its page type names. The 404 page
   must have neither a canonical nor `og:url`.
2. Canonical and `og:url` equal `origin + canonicalPathOfBuiltPage(path)` (reused from `check-sitemap`).
3. `og:title` plus " | just us" equals `<title>`; `og:description` equals the meta description; the alt text is not empty.
4. Any `meta` whose whole content is an absolute URL, and any `link href`, is on `origin`.
5. The `og:image` file exists, has a PNG signature, measures 1200×630 in its IHDR, and is at most 40 KiB. Each distinct
   image is measured once.
6. All icon links are present. The PNG and ICO sizes match §3.4. The manifest parses with zod and every icon in it exists
   at its stated size.

The step runs after `check-sitemap` in the `web-check` recipe and reads the same `SITE_ORIGIN`. Page weight budgets and
their check do not change; the tags add about 260 B gzip per page.

## 4. Data flow

**Build.**
1. Astro copies `public/` as it is.
2. Each page passes `share` to the layout, which calls `buildShareHead` and renders the tags. No image work happens here.
3. `share/[image].png.ts` lists nine static paths from `SHARE_CARDS`. Each `GET` outlines the text, builds the SVG and
   encodes the PNG. The font is parsed once per build. The domain in the image is the host of Astro's `site`.
4. `web-check` runs `check-share-assets` over `dist/client`.

**Icons.** `just web-icons` rewrites `public/`. A unit test re-renders the set and compares bytes, as with `tokens.css`.

**Incremental.** There is no `--since`. Every release builds all nine images again.

## 5. Error taxonomy

| Failure | Handling |
|---|---|
| A character with no glyph (`glyph.id === 0`), or a line wider than 1,040 px | throw `ShareImageTextError`, code `WEB_SHARE_IMAGE_TEXT_INVALID`, naming the text and problem; the build stops. This is what prevents tofu. |
| Font missing, unreadable or a collection | throw `ShareImageFontError`, code `WEB_SHARE_IMAGE_FONT_UNREADABLE`, with the cause |
| `Astro.site` unset | existing "impossible" error in `siteOriginOf` |
| Unknown `[image]` parameter | "impossible" error, as the sitemap endpoint does |
| sharp rejects the SVG | propagates through `withErrorCodeAsync`; the build stops |
| Bad tags, images or icons in the output | typed `ShareAssetFailure` values; the command exits 1 |

A host name too long for the card stops the release before it goes live. No resident sees any of these errors.

## 6. Idempotency, rate limits and retries

- The same labels, host and pinned packages give the same bytes, so a rebuild changes nothing.
- No network calls are made, so there are no quotas or retries.
- The recorded hashes file is keyed by `SHARE_IMAGE_REVISION`. Changing a card without raising the revision fails the
  hash test, whose message says to raise the revision and record new hashes. That gives platforms a new URL to fetch.
- Upgrading sharp may change the bytes. The same test catches it, and the revision need not change if the pixels match.
- Old image URLs return 404 after a revision bump. Platforms keep their cached copy, so old posts keep their picture.

**Build time.** Budget: at most 5 s added on the laptop. Expected: under 1 s. The implementer records `just web-build`
before and after, three runs each, on the card. It is not a timed test, because those proved unreliable (M2-20); the
automated guard is that exactly nine images are built.

## 7. Configuration

- No new environment variables. `SITE_ORIGIN` (existing) sets the URLs and the domain in the image. Laptop builds show
  `example.invalid`.
- New recipe `just web-icons`. `web-check` gains one line.
- **Caddy**, inside the static `handle` block:

```caddy
# Caddy knows this type only through the host's /etc/mime.types; without it no Content-Type is sent.
@webManifest path /manifest.webmanifest
header @webManifest Content-Type application/manifest+json
```

  Icons, the manifest and `/share/*` keep the existing `no-cache` rule. M2-25 and M2-30 also edit this file, so the
  second to merge should expect a small conflict.
- **Dependencies**, both `devDependencies` of `@just-us/web`, exact: `sharp` `0.35.6` and `fontkitten` `1.0.3`. Both are
  already installed through astro. The lockfile changes only as F8 describes. No runtime dependency is added.

### Schema changes

None.

## 8. Test plan

| Criterion | Tests |
|---|---|
| **AC1** every page type emits the tags | **T1** unit `share-head.test.ts`: all nine types; 404 has no URL. **T2** unit `share-cards.test.ts`: alt text, including the case where title equals label. **T3** container render of `base-layout.astro`: full set once; `share: null` gives icons and no `og:*`; axe clean. **T4** the AC4 test. |
| **AC2** images made in the build, deterministic, ≤ 40 KiB, cheap | **T5** unit `share-images.test.ts`: renders all nine for `just-us.fyi`; SHA-256 equals the recorded hashes; two renders are equal; 1200×630; ≤ 40 KiB. **T6** SVGs contain paths and no `<text>` or `font-family`; a character outside the font and an over-wide line each throw `WEB_SHARE_IMAGE_TEXT_INVALID`. **T7** integration (`build.integration.test.ts`): exactly nine files in `share/`. **T8** the tester renders the cards in the jobs image with no network and compares hashes; output goes in the test report. |
| **AC3** favicon set valid, manifest present, no external requests | **T9** unit: committed `public/` files equal a fresh render; ICO header fields; maskable ink inside the safe circle. **T10** existing `validate-html` and `audit-dist` over the build. **T11** `caddyfile.container.test.ts`: the manifest's type is right with `/etc/mime.types` removed. |
| **AC4** a preview test parses the built HTML per page type | **T12** integration: `checkShareAssets` has no failures over the scenario build, and every page type has at least one page. **T13** unit `check-share-assets.test.ts`: one broken site per check code, including wrong origin, trailing slash, missing, oversized and non-PNG image, and a manifest icon of the wrong size. |
| Decisions beyond the card | **T14** the layout's import tree never reaches `share-image/`, sharp, fontkitten or culori. **T15** `SHARE_COLOURS` equals the tokens converted with culori, and every value is neutral. **T16** labels and home copy pass `plain-language.ts` limits and word lists. **T17** `buildVoteDescription`: longest real question ≤ 160 with the result kept; short text unchanged; fallback path. **T18** the lookup route suite: the results page has no `og:*` and no canonical. |

T7 and T12 extend the existing suite, so no extra `astro build` runs. T5, T6 and T9 read local files, as the existing
`tokens.css` test does.

Fixtures to record: `share-image-hashes.json`, and one real long vote view for T17 (Senate roll call 531 of 2025, the
375-character case) through `just web-record-vote-fixtures`.

Final approval by eye: Dakota looks at the nine PNGs and the icon at 16, 32 and 180 px.

## 9. Alternatives considered

- **One image per page.** 9 to 17 minutes on the server by the research estimate, and about 110 MiB per release.
- **Palette PNG.** Slightly smaller, but not byte-identical across platforms (F1).
- **satori or resvg.** New dependencies for three lines of text.
- **System fonts in the jobs image with SVG `<text>`.** Laptop and server would silently render different faces.
- **Committing the card images like the icons.** The domain in them depends on `SITE_ORIGIN`.
- **Rendering icons in the build.** They never vary, and committed files can be reviewed in a diff.
- **A content hash in the image URL.** The layout would need the image bytes, which would pull sharp into the web server.
- **Extending `audit-dist`.** It takes no origin, and it also audits the on-demand results page, which has no share tags.
- **Cutting the vote description at the end.** Simpler, but it would drop the result on 524 pages.

## 10. Open questions for Dakota

1. **Wording on a legislator's card.** The design uses "A lawmaker in Indiana". I recommend "An Indiana legislator": the
   home page, header and titles say "legislator", the M2-28 marketing kit bans "lawmaker" (and would quote this card's alt
   text), and members of Congress work in Washington. Which one?
2. **The other card labels.** Are these right? Home "What your Indiana legislators did"; lookup "Find your legislators";
   index "Indiana legislators by chamber"; bill "A bill"; vote "A vote"; methodology "How this site works"; policy
   documents "A document about this site"; 404 "Page not found".
3. **The icon.** Is lowercase "ju", near-black on white in the site's font, acceptable as the mark until there is a logo?
4. **Home description.** Is this right? "The bills your Indiana legislators introduced or signed on to, and how they
   voted. Plain-language pages with official summaries where they exist."

## Amendments at review (orchestrator, 2026-12-28)

- **§3.1, §3.2, §10 Q1** The legislator label is "An Indiana legislator" (gate 1).
- **§3.5** For a vote on a bill, only the official question is cut; the bill or amendment citation and the result are
  kept, so no description ends mid-citation (74 did in the first build).
- **§5** A host too wide for the card's foot line (budget 1,040 px, the full line width; 843 px in the design was one
  sample host) is left off the image and the build continues; `og:url` still carries it. A label too wide, or a
  character the font lacks, still stops the build with `WEB_SHARE_IMAGE_TEXT_INVALID`: labels are our own fixed copy.
- **§7** The M2-25 page map gains a second `asset` row for `/share/*-vN.png`, the icons and the manifest.
- `just web-icons` is listed in `CLAUDE.md` Commands.
