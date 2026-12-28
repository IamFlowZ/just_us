# M2-29 research: share assets and meta

Date: 2026-12-28. Tags: **[code]** read in the main checkout; **[live]** run locally (no live data-source API
requests); **[docs]** page fetched; **[search]** search-result summary only (weaker); **[unverified]**.

## Summary
1. No page has canonical, `og:*`, `twitter:*`, favicon, manifest or `theme-color`; there is no `packages/web/public/`. [code]
2. Every page's head comes from `layouts/base-layout.astro`: title `<pageTitle> | just us`, `description`, optional `robots`. [code]
3. Neither CSP restricts images or manifests (no `default-src`, no `img-src`). [code]
4. Weight check counts only HTML, CSS, modules and latin woff2. No check measures images; none reads `meta content`. [code]
5. The proposed tag set passes html-validate 11.27.0 with the project config. It adds about 260 B gzip to the home page. [live]
6. `sharp` 0.35.6 is installed only as an optional dependency of `astro`; `satori` and `resvg` are absent. [code]
7. **The jobs image has no fonts.** SVG `<text>`, and sharp `text` with the woff2 `fontfile`, both render tofu boxes there. [live]
8. On macOS the same calls silently use a fallback face (not Atkinson), so a laptop render hides the problem. [live]
9. Text converted to SVG paths with `fontkitten` renders in Atkinson, byte-identical on macOS and in the container. Only the default weight (400) worked; `getVariation({wght:700})` throws on the WOFF2. [live]
10. SVG is not an accepted card image on X [search] or Mastodon (JPEG, PNG, GIF, WebP only) [docs].
11. Bluesky thumbnails are limited to 1,000,000 bytes [search]; other limits are 5 MB or more. A 40 KiB target is far inside all of them.
12. A text-only 1200x630 palette PNG measured 15 to 18 KiB. [live]
13. Per-page rendering costs about 40 to 50 ms per image on an M1 (2 CPUs): about 5 minutes serial for 6,844. [live] The t4g is slower. [unverified estimate]
14. Mastodon reads only `og:image` and `og:image:alt` (no `twitter:` fallback). [docs]
15. Vote descriptions reach 375 characters; other types top out at about 156. [live, Dec 22 build]

## 1. Current head, headers, public files

[code] `packages/web/src/layouts/base-layout.astro` is the only layout. Head:

```html
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{documentTitle}</title>
<meta name="description" content={description} />
{robots !== undefined && <meta name="robots" content={robots} />}
```

Astro adds a `<meta http-equiv="content-security-policy">` (hashed `script-src` and `style-src` only) and one
stylesheet link. [live, `head -c 1500 dist/client/index.html`]

- Title: `formatDocumentTitle` gives `"<pageTitle> | just us"`; `MAX_DOCUMENT_TITLE_CHARACTERS = 70`, measured
  on the escaped text (`server/document-title.ts`).
- Canonical: none. `astro.config.ts` sets `site` from `SITE_ORIGIN`; unset gives `https://example.invalid`.
  `release-site` requires a real origin unless `--allow-fallback-origin`. The only current absolute-URL uses
  are robots.txt and the sitemaps. Caddy 308s trailing slashes, so served URLs are slash-less (`/` excepted).
- `robots="noindex"`: only the on-demand lookup results page. Staging adds `X-Robots-Tag: noindex, nofollow`.
- Caddy CSP (`deploy/caddy/Caddyfile`): `frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'`.
  Also `Referrer-Policy no-referrer`, `X-Content-Type-Options nosniff`. No `Cross-Origin-Resource-Policy`.
- Caching: `/_astro/*` is `public, max-age=31536000, immutable`; everything else is `no-cache`.
  `scripts/serve-web.ts` already maps `.svg`, `.png`, `.ico`, `.webmanifest` to content types. The type Caddy
  sends for `.webmanifest` was not checked. [unverified]
- `public/`: absent. No logo or wordmark asset; the header is the text "just us".

## 2. Checks in `just web-check`

Steps: `astro check`/`vue-tsc`, `validate-html`, `audit-dist`, `check-sitemap`, `check-page-weight`,
`check-placeholders`; `a11y-browser` is separate. [code, `justfile`]

- **Weight** (`scripts/check-page-weight.ts`): document = gzip-9 of HTML + linked same-origin stylesheets +
  module closure; fonts = raw latin woff2. Budgets (`server/page-types.ts`): 60 KiB static types, 80 bill,
  90 lookup; fonts 40. Images, icons and the manifest are not counted, wherever they live (`/_astro/`, `/og/`).
- **Audit** (`scripts/audit-dist.ts`):
  - Every element's `href`/`src` that is site-relative must resolve to a built file (`broken-internal-link`),
    so icon and manifest links are checked for existence.
  - "No external requests": cross-origin `<link href>` fails unless every `rel` token is in
    `NON_FETCHING_LINK_RELATIONS` = `canonical`; cross-origin `url()`/`@import` in CSS fails; scripts must be
    under `_astro/`. An absolute canonical passes. Absolute `og:image` in `meta content` is not inspected,
    so a wrong origin or missing image file would go unnoticed.
  - It does not look inside `manifest.webmanifest` (icon URLs there are unchecked).
- **Release sanity** (`scripts/site-release/release-sanity.ts`) counts HTML files only.
- **html-validate**: `recommended` + `document`; `require-sri` off. [live] A sample page with canonical, seven
  `og:*`, `twitter:card`, three icon links, manifest and two media-scoped `theme-color` metas exited 0. It
  does not validate that icon files or manifest contents exist or have the right size.

## 3. Build-time image generation

Lockfile [code]:
- `sharp` 0.35.6 (`"optional": true`, via `astro` `^0.35.4`), with `@img/sharp-linux-arm64` and libvips 1.3.5.
  `packages/web/package.json` does not declare it. The jobs stage runs `npm ci`, and the existing
  `just-us-jobs:local` image could load it. [live]
- `fontkitten` 1.0.3 (MIT, dependency of `astro`). Not declared either. No `satori`, `resvg`, `fontkit`.
- sharp cannot write ICO (no `ico` in `sharp.format`). [live]

Experiments [live], macOS M1 and `docker run --network none --cpus 2 just-us-jobs:local` (a locally built,
possibly older image):

| Method | Container result |
|---|---|
| SVG `<text>` via librsvg | tofu boxes; `Fontconfig error: Cannot load default config file` |
| `sharp({text:{fontfile: <woff2>}})` | tofu boxes |
| `fontkitten` glyph outlines into SVG `<path>`, then sharp | correct Atkinson; PNG sha256 identical to macOS (`adb13744...`) |

Limits of the path method as tested: `font.layout` is undefined, so `glyphsForString` plus `advanceWidth` gives
no kerning, shaping or line wrapping; bold failed
(`Cannot read properties of undefined (reading 'unitsPerEm')`); latin-ext glyphs live in a second woff2.
`satori` states "WOFF2" is supported and "Variable fonts are rendered as their default instance" [docs:
https://github.com/vercel/satori]; it is a new dependency.

Timings and sizes, 1200x630, three or two lines of text:

| Output | Bytes | ms/image (M1) |
|---|---|---|
| PNG level 9 (system-font SVG) | 31,343 | 31.5 |
| Palette PNG (system-font SVG) | 18,174 | 43.0 |
| JPEG q85 | 35,427 | 8.3 |
| Palette PNG (paths, host) | 15,286 | 40.5 |
| Palette PNG (paths, container 2 CPUs) | 15,286 | 50.9 |

Repeated renders gave identical bytes. Determinism across libvips upgrades was not tested.

Cost:
- Six to nine per-type images: under 1 s in total.
- One per page, 6,844: 6,844 x 40 to 50 ms = about 4.5 to 6 minutes serial on M1. If a Graviton2 core is 2 to
  3 times slower (assumption, not measured), about 9 to 17 minutes serial; parallelism across 2 vCPUs was not
  measured. At about 16 KiB each, about 110 MiB per release, times retained releases.
- Release build reference: the card log (M2-10 S13) records **32 s** for 6,413 pages on a t4g.medium; the
  brief quotes 36 s. No t4g.small measurement exists.

## 4. Open Graph and Twitter cards

[docs https://ogp.me/] Required basic properties:
- `og:title`: "The title of your object as it should appear within the graph"
- `og:type`: "The type of your object"
- `og:image`: "An image URL which should represent your object within the graph."
- `og:url`: "The canonical URL of your object that will be used as its permanent ID in the graph"

Also: `og:image:width` "The number of pixels wide.", `og:image:height`, `og:image:alt` "A description of what
is in the image (not a caption).", `og:image:type`, `og:description` "A one to two sentence description of
your object.", `og:site_name`, `og:locale` (default `en_US`). Note that the card's criteria list omits
`og:type`, `og:url` and `og:site_name`.

X [search, https://developer.x.com/en/docs/x-for-websites/cards/overview/markup ; direct fetch returned 402]:
images under 5 MB; JPG, PNG, WEBP, GIF; "SVG is not supported"; `twitter:image:alt` describes the image.
`twitter:card` values include `summary` and `summary_large_image`; other `twitter:*` fields falling back to
`og:*` is widely documented but was not fetched here. [unverified]

| Consumer | What it reads / limits | Tag |
|---|---|---|
| Facebook | 8 MB max; 1200x630 recommended; min 200x200; caches images by URL, so a changed image needs a new URL; width/height tags let the first share render the image; crawler accepts gzip and deflate | docs https://developers.facebook.com/documentation/sharing/webmasters/images |
| LinkedIn | `og:title`, `og:image`, `og:description`, `og:url`; 5 MB; "1200 (w) x 627 (h)" minimum; 1.91:1 | docs https://www.linkedin.com/help/linkedin/answer/a521928 |
| Slack | "oEmbed and Twitter Card / Open Graph tags"; reads part of the page with Range requests | docs https://api.slack.com/robots |
| iMessage | `og:title`, `og:image`, `og:site_name`, also `twitter:card`; no JavaScript, no meta redirects; images "at least 900 pixels in width"; page 1 MB, resources 10 MB; icons square, at least 108 px | docs https://developer.apple.com/documentation/technotes/tn3156-create-rich-previews-for-messages |
| Mastodon | title `og:title` (JSON-LD and `<title>` also), description `og:description` else `meta description`, image only `og:image`, alt only `og:image:alt`; MIME JPEG/PNG/GIF/WebP, 8 MB | docs, mastodon `app/lib/link_details_extractor.rb`, `app/models/preview_card.rb` (main) |
| Bluesky | the posting client builds `app.bsky.embed.external`; `thumb` max 1,000,000 bytes, `image/*` | search only; official lexicon and docs fetch failed; which tags its card service reads is unverified |

The brief's premise "they read OG only" is not exactly true for iMessage and Slack, which also read Twitter tags.

## 5. Favicons

[docs https://evilmartians.com/chronicles/how-to-favicon-in-2021-six-files-that-fit-most-needs , page metadata
2026-01-21; a third-party guide, not a standard]

```html
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
```

Files: `favicon.ico` (32x32), `icon.svg` (may carry a `prefers-color-scheme` block), `apple-touch-icon.png`
(180x180), manifest with 192 and 512 PNGs plus a 512 `"purpose": "maskable"` entry (safe zone "a central circle
of 409x409"). The brief lists 192/512 without the maskable one.

- `theme-color` takes a `media` attribute; MDN marks it "Limited availability" (not Baseline).
  [docs https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/theme-color]
- Astro `public/`: files are "copied into the build folder untouched", served at `/`, not hashed.
  [docs https://docs.astro.build/en/reference/configuration-reference/] Unhashed files get Caddy's `no-cache`.
- An SVG icon using `<text>` renders with the viewer's fonts, not the build's.
- The Dockerfile copies `packages/` and `.dockerignore` does not exclude `public/`. [code]

## 6. Fonts, colours, neutrality

[code] One family: Atkinson Hyperlegible Next (`@fontsource-variable/atkinson-hyperlegible-next` 5.3.1,
OFL-1.1). Variable `wght` 200 to 800, latin and latin-ext; the site imports upright only. Files are **woff2
only** (no TTF/OTF in the package).

Tokens (`src/design/design-tokens.ts`; hex via culori, ratios via `evaluateContrast`) [live]:

| Token | Light | Dark | Contrast on background (light / dark) |
|---|---|---|---|
| `background` | `#ffffff` | `#0a0a0a` | n/a |
| `foreground` | `#0a0a0a` | `#fafafa` | 19.79 / 18.96 |
| `muted-foreground` | `#636363` | `#aeaeae` | 6.00 / 8.90 |
| `link` | `#1957bb` | `#8cc3fc` | 6.72 / 10.66 |

Neutrality: no design note sets rules for imagery or party colours specifically. The nearest rule is M2-06
("No colour or icons: positions and results are words"), repeated in M2-15. The palette is greyscale except
`link`, `ring` (blue) and `destructive` (red); blue and red carry party associations in US politics. A card
image cannot follow the reader's colour scheme: one file, one theme.

## 7. Descriptions and plain language

| Page type | Source of `description` | Max chars (Dec 22 build) |
|---|---|---|
| home | literal in `pages/index.astro`: "Plain-English summaries of the bills your Indiana legislators wrote and how they voted." Title "What your Indiana legislators did" | 87 |
| lookup (and results) | `LOOKUP_COPY.site.description` | 108 |
| methodology | `METHODOLOGY_DESCRIPTION` | 115 |
| policy documents | `policyDocument.description` | within methodology's 115 |
| legislators index | `LEGISLATOR_INDEX_DESCRIPTION` | 156 |
| legislator | `pageDescription(displayName)`: "Bills {name} introduced or signed on to, and how they voted on recent roll calls, from official records." | about 156 or less |
| bill | `toMetaDescription(title)`, `META_DESCRIPTION_MAX_CHARACTERS = 155` (the official title, not a summary) | 155 |
| vote | `buildVoteDescription`: "How {who} voted on roll call N, {date}: {question}. Result: {result}." **No cap** | 375 |
| 404 | literal | 38 |

Home already has a meta description; the card asks for a "tagline / meta description".
Plain-language limits (`src/testing/plain-language.ts`): 25 words per sentence, mean 16, banned idioms,
`JUDGEMENT_WORDS`, American spelling. Vote and bill descriptions embed official text, so they are not copy we wrote.

## Gaps and risks
- Fontless container (finding 7): a test that only checks size or dimensions would pass on tofu images.
- Bold weight is not achievable with what is installed by the path method as tested; other routes (static
  font package, committed TTF, system fonts in the image, `wght` via satori, pre-rendered committed PNGs) were not tested.
- `sharp` is optional and transitive; an install that skips optional dependencies would lack it.
- Page types: the code has nine (`home`, `notFound`, `lookup`, `legislatorIndex`, `methodology`,
  `policyDocument`, `legislator`, `bill`, `vote`); the card names six. "Every page type" is ambiguous for
  404, the index, policy documents, and the on-demand lookup result, miss and problem states.
- "Card images ≤ 40 KiB", image dimensions and manifest icons have no existing check.
- Previews are cached by URL on the platforms; a stable image URL keeps old art after a redesign.
- Laptop and web-check builds emit `https://example.invalid` URLs.
- Not verified: Bluesky's and X's current official rules, Caddy's `.webmanifest` type, Graviton timings,
  behaviour on the live site (no requests were made to it).
