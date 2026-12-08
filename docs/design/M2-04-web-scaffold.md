# M2-04 design — Web scaffold: Astro static, Vue islands, shadcn-vue, Tailwind, accessibility toolchain (v0.1 — 2026-11-15)

Status: **proposal, awaiting design approval (Gate 1).** Card: `kanban/cards/M2-04-web-scaffold.md`.
Research: `docs/research/web-scaffold.md`. New package: `packages/web`. Small deltas in `packages/db` and `packages/shared`.

## 1. Context and scope

This card creates `packages/web`, the Astro site that later page cards (M2-06..M2-09) fill in. It delivers:

1. **The package.** Astro 7 with `output: 'static'`, `@astrojs/node` (standalone) so a route can opt out with
   `export const prerender = false`, `@astrojs/vue` for islands, Tailwind 4 through `@tailwindcss/vite`, and
   shadcn-vue initialised with only the three components M2-09's form needs (`button`, `input`, `label`).
2. **A base layout** with landmarks, a skip link, one `h1` per page, `lang="en"`, Atkinson Hyperlegible Next
   self-hosted through Fontsource, print styles, a reduced-motion reset, and light and dark tokens that a unit
   test proves meet AA.
3. **One real page**, the home page. It renders the layout around an empty `<main>` with an `h1` and a footer line
   "Data last updated …" read from `ingest_runs` through the read-only role. This is the "empty page" in the
   acceptance criteria. It contains a real database read, so the read-only path is exercised from the start
   rather than assumed. There is also a `404.astro` page.
4. **The read-only role.** A migration creates `justus_web_reader` (`NOLOGIN`) with `SELECT` on the public data
   tables, including tables created later, and no access to subscriber tables. An idempotent script creates
   the `justus_web` login role from `WEB_DATABASE_URL`. The build asserts at startup that its role cannot write.
5. **The accessibility toolchain, browser-less, in `just check`:**
   - axe-core in jsdom over every template, rendered with representative props through Astro's Container API
     (colour contrast off, because jsdom has no layout);
   - a token-contrast unit test covering every foreground/background pair in both modes, including focus-ring
     and input-border pairs at 3:1;
   - `astro build`, followed by html-validate over every built page;
   - a dist audit script: zero `<script>` on static page types, internal links resolve, skip-link target
     exists, the reduced-motion rule is present;
   - a page-weight budget per page type.

   A browser recipe, `just a11y-browser` (Playwright with axe including contrast, a 320 px reflow check, and
   reduced-motion emulation), exists but is **not** in `check`.
6. **Recipes:** `just web-dev`, `just web-build`, `just web-check`, `just web-role`, `just web-tokens`,
   `just a11y-browser`. `check` becomes `typecheck lint test web-check`.

**Non-goals.**
- No legislator, bill, vote or lookup pages. They belong to M2-06..09.
- No read models beyond the one freshness query. M2-05 owns them.
- No on-demand route ships in this card. The adapter is installed and the `prerender = false` mechanism is
  proven by a test route that exists only in a test build (see §8).
- No theme toggle (see Q2).
- No deployment, no reverse proxy, no CSP headers. Those belong to M2-10.
- No write role. The subscribe route is in M4; §4.5 sketches the role it will need.
- No sitemap or SEO metadata beyond `<title>` and `<meta name="description">`.

## 2. Module layout

The client → mapper → loader → command layering applies only loosely here. The equivalents are `src/server/`
(the edge: env, database, queries), pure view-model mappers next to them, `.astro` templates (pure: props in,
HTML out), and `scripts/` (the commands run by `just`).

The package is split into two typechecking zones (§9, alternative A1). **Zone N** is Node-side `.ts` that the
root `tsc -b` (TypeScript 7) checks. **Zone T** is templates (`.astro`, `.vue`) and anything that imports them,
checked by `astro check` and `vue-tsc` under a TypeScript 6 devDependency pinned in this package only.

```
packages/web/
  package.json                     @just-us/web; scripts dev/build/check/typecheck:templates; deps in §3.12
  astro.config.ts                  static output, node adapter (standalone), vue, tailwind vite plugin, ssr conditions
  tsconfig.json                    Zone T: Astro/Vue editor + `astro check` + `vue-tsc` config (not composite, not in tsc -b)
  tsconfig.node.json               Zone N: composite, extends base, include src/server/**, src/testing/**, scripts/**; root reference
  vitest.config.ts                 web Vitest project: getViteConfig() from astro/config, include src/**/*.test.ts
  components.json                  shadcn-vue config (aliases @/components, @/lib/utils, ui → @/components/ui)
  .htmlvalidate.json               html-validate:recommended + html-validate:document, tuned rules with reasons
  src/
    env.d.ts                       /// <reference types="astro/client" />, ImportMetaEnv left empty (we read process.env)
    pages/index.astro              the empty home page: h1, empty sections, freshness footer
    pages/404.astro                not-found page through the same layout
    layouts/base-layout.astro      html lang, head, skip link, header/nav/main/footer landmarks, slots
    components/site-header.astro   banner landmark: site name link, primary nav (one link for now)
    components/site-footer.astro   contentinfo landmark: freshness line, methodology link placeholder (M2-03 copy)
    components/data-freshness.astro renders a DataFreshness view model ("not loaded yet" | "last updated <time>")
    components/ui/button/{button.vue,index.ts}   shadcn-vue copy, adapted to repo lint and solid focus ring
    components/ui/input/{input.vue,index.ts}     shadcn-vue copy
    components/ui/label/{label.vue,index.ts}     shadcn-vue copy
    lib/utils.ts                   shadcn `cn()` (clsx + tailwind-merge); Zone T because components import it via @/
    styles/global.css              @import "tailwindcss"; fontsource; tokens.css; @theme inline; base, focus, print, motion
    styles/tokens.css              GENERATED from design-tokens.ts by `just web-tokens`; committed; freshness-tested
    server/                        Zone N (Node only; never imported by an island)
      web-environment.ts           zod schema for WEB_DATABASE_URL, LOG_LEVEL; loadWebEnvironment()
      build-database.ts            getBuildDatabase(): one lazily created read-only handle per build process
      read-only-role.ts            assertReadOnlyRole(executor): fails the build if the role can write
      data-freshness.ts            pure toDataFreshness(row) + readDataFreshness(executor) query
      errors.ts                    WEB_ERROR_CODES and the web error classes
      page-types.ts                PAGE_TYPES vocabulary: route pattern, JS allowed, weight budget per type
    design/                        Zone N (pure data + maths, imported by scripts and tests; no DOM)
      design-tokens.ts             LIGHT and DARK token values (oklch strings) as const; the single source of truth
      contrast-requirements.ts     every (foreground, background, minimumRatio, kind) pair that must hold
      oklch-contrast.ts            parseOklch(), WCAG relative luminance and contrast via culori, alpha compositing
      render-tokens-css.ts         pure: tokens → the text of tokens.css (three blocks, see §4.3)
    testing/                       Zone N test helpers
      axe-in-jsdom.ts              runAxeOnHtml(html): axe-core inside a jsdom window, contrast rule disabled
      render-astro.ts              renderAstroComponent(): Container API with the Vue renderer
  scripts/                         Zone N commands (run with node_ts)
    write-tokens-css.ts            `just web-tokens`: writes src/styles/tokens.css
    audit-dist.ts                  zero-JS, internal links, skip-link target, reduced-motion rule, every page typed
    check-page-weight.ts           per page type: gzip(HTML + linked CSS + JS) and fonts vs PAGE_TYPES budgets
    create-web-role.ts             `just web-role`: idempotent CREATE/ALTER ROLE justus_web LOGIN from WEB_DATABASE_URL
    a11y-browser.ts                optional: Playwright + @axe-core/playwright over built pages (not in check)
```

Outside `packages/web`:

```
packages/db/drizzle/0003_web_reader_role.sql   custom migration (drizzle-kit generate --custom): role + grants
packages/db/src/schema/table-access.ts         TABLE_ACCESS: every table classified 'public' | 'private'
packages/db/src/client.ts                      CreateDatabaseOptions gains allowExitOnIdle?: boolean
packages/shared/src/env/load-env.ts            loadEnvironment(schema, source) generic; loadEnv delegates to it
tsconfig.json (root)                           references gain { "path": "packages/web/tsconfig.node.json" }
vitest.config.ts (root)                        test.projects: the existing node project (excluding packages/web) + packages/web
biome.json                                     html.experimentalFullSupportEnabled, css tailwindDirectives, excludes
justfile, .env.example, .gitignore             recipes; WEB_DATABASE_URL; packages/web/.astro/
```

**Import rules.** These are enforced by the dist audit and by review.
- `.vue` islands import only from `@/components`, `@/lib` and `vue`/`reka-ui`. They never import `@/server` or
  `@just-us/*`.
- `.astro` frontmatter may import `@/server/*`.
- Nothing in `src/server` imports a template.

## 3. Public interfaces

### 3.1 Page types and budgets (`src/server/page-types.ts`)

```ts
/** Compressed size unit: budgets are KiB (1,024 bytes) of gzip output at level 9 (what Caddy serves; M2-02). */
export const BYTES_PER_KIBIBYTE = 1024;

export interface PageTypeDefinition {
  /** Matched against the built file path relative to dist/client, e.g. 'index.html', 'legislators/x/index.html'. */
  readonly builtPathPattern: RegExp;
  /** False: the page must contain no <script> element at all (inline or external). */
  readonly javaScriptAllowed: boolean;
  /** gzip(HTML) + gzip(each linked same-origin stylesheet) + gzip(each module script), in KiB. */
  readonly documentBudgetKibibytes: number;
  /** Sum of woff2 files referenced by the page's stylesheets for the latin subset, in KiB (already compressed). */
  readonly fontBudgetKibibytes: number;
}

/** Page types present in this card. M2-06..09 add 'legislator', 'bill', 'vote', 'lookup' (§3.1 table). */
export const PAGE_TYPES = {
  home: { builtPathPattern: /^index\.html$/, javaScriptAllowed: false, documentBudgetKibibytes: 60, fontBudgetKibibytes: 40 },
  notFound: { builtPathPattern: /^404\.html$/, javaScriptAllowed: false, documentBudgetKibibytes: 60, fontBudgetKibibytes: 40 },
} as const satisfies Readonly<Record<string, PageTypeDefinition>>;

export type PageTypeName = keyof typeof PAGE_TYPES;

/** Classifies a built page. Pure. A page that matches no type, or more than one, is a typed miss the audit fails on. */
export function classifyBuiltPage(relativePath: string): ClassifiedPage;

export type ClassifiedPage =
  | { readonly kind: 'classified'; readonly pageType: PageTypeName }
  | { readonly kind: 'unclassified'; readonly relativePath: string }
  | { readonly kind: 'ambiguous'; readonly relativePath: string; readonly matches: readonly PageTypeName[] };
```

Proposed budgets for the whole milestone. M2-04 enforces the first two rows. Each page card adds its own row
to `PAGE_TYPES` as part of its acceptance criteria.

| Page type | Card | JS | HTML + CSS (+ JS) gzip | Fonts (woff2, latin) |
|---|---|---|---|---|
| home, 404 | M2-04 | none | ≤ 60 KiB | ≤ 40 KiB |
| legislator | M2-06 | none | ≤ 60 KiB | ≤ 40 KiB |
| bill | M2-07 | none | ≤ 60 KiB | ≤ 40 KiB |
| vote | M2-08 | none | ≤ 60 KiB | ≤ 40 KiB |
| lookup (form + result) | M2-09 | island only | ≤ 90 KiB including the island's JS | ≤ 40 KiB |

The font budget fits one file: Atkinson Hyperlegible Next, variable weight, latin, normal. That file is
33,996 bytes, read from unpkg's `content-length` for `@fontsource-variable/atkinson-hyperlegible-next@5.3.0`
on 2026-11-15. The latin-ext and italic files exist but are not loaded:
- latin-ext only downloads when a page uses a code point in its `unicode-range`; the weight script counts only
  the latin file.
- `wght-italic.css` is not imported (Q3).

### 3.2 Environment (`src/server/web-environment.ts`)

The web process must not need the owner's `DATABASE_URL`, so it does not use the global `envSchema`.
`@just-us/shared` gains a generic loader so the issue formatting and `EnvValidationError` are reused:

```ts
// packages/shared/src/env/load-env.ts (delta)
/** Parses `source` with any object schema; throws EnvValidationError naming every bad variable. Result frozen. */
export function loadEnvironment<Shape extends z.ZodRawShape>(
  schema: z.ZodObject<Shape>,
  source?: Readonly<Record<string, string | undefined>>,
): Readonly<z.output<z.ZodObject<Shape>>>;
// loadEnv(source) becomes loadEnvironment(envSchema, source); its behaviour and tests are unchanged.
```

```ts
// packages/web/src/server/web-environment.ts
export const webEnvironmentSchema = z.object({
  WEB_DATABASE_URL: postgresUrlSecret('WEB_DATABASE_URL'),   // same POSTGRES_URL_PROBLEM message as DATABASE_URL
  LOG_LEVEL: z.preprocess(blankToUndefined, z.enum(LOG_LEVELS).default('info')),
});
export type WebEnvironment = Readonly<z.output<typeof webEnvironmentSchema>>;
export function loadWebEnvironment(source?: Readonly<Record<string, string | undefined>>): WebEnvironment;
```

`postgresUrlSecret` and `blankToUndefined` are exported from `@just-us/shared` (today they are module-private in
`env-schema.ts`). That is a two-line export delta.

### 3.3 Build database (`src/server/build-database.ts`)

```ts
import type { DatabaseExecutor } from '@just-us/db';

/**
 * The one read-only database handle of this build process, created on first use, with the role asserted
 * read-only before it is handed out. Every page's frontmatter / getStaticPaths awaits this.
 * Pool: max 4 connections, allowExitOnIdle so the process exits when the build finishes without a close hook
 * (Astro bundles this module into the prerender chunk, so an integration hook would hold a different instance).
 */
export function getBuildDatabase(): Promise<DatabaseExecutor>;

export const BUILD_DATABASE_MAX_CONNECTIONS = 4;
export const BUILD_DATABASE_IDLE_TIMEOUT_MILLIS = 1_000;
```

The memoised promise is the one piece of module state in the package. It is acceptable because it lives at
the edge, and the alternative (a close hook) cannot reach the bundled module instance. If creation fails, the
promise rejects and the build fails. A failed promise is not retried.

`@just-us/db` delta: `CreateDatabaseOptions` gains `readonly allowExitOnIdle?: boolean` and
`readonly idleTimeoutMillis?: number`. Both are passed through to `pg.Pool`, and existing callers are
unaffected.

### 3.4 Read-only assertion (`src/server/read-only-role.ts`)

```ts
export interface RolePrivilegeReport {
  readonly roleName: string;
  readonly isSuperuser: boolean;
  /** Tables in schema public on which the current role has INSERT, UPDATE, DELETE or TRUNCATE. */
  readonly writableTables: readonly string[];
  /** Private tables (TABLE_ACCESS) the current role can SELECT. */
  readonly readablePrivateTables: readonly string[];
}

/** Pure: an empty list means acceptable. */
export function findReadOnlyViolations(report: RolePrivilegeReport): readonly string[];

/** Reads the report with one query (pg_roles + has_table_privilege over pg_class) and throws
 *  WebDatabaseRoleNotReadOnlyError when findReadOnlyViolations is non-empty. */
export async function assertReadOnlyRole(executor: DatabaseExecutor): Promise<RolePrivilegeReport>;
```

### 3.5 Data freshness (`src/server/data-freshness.ts`)

```ts
export type DataFreshness =
  | { readonly kind: 'never-loaded' }
  | { readonly kind: 'loaded'; readonly lastSuccessfulRunFinishedAt: Date };

/** Pure mapper from the aggregate row. */
export function toDataFreshness(row: { readonly lastFinishedAt: Date | null }): DataFreshness;

/** select max(finished_at) from ingest_runs where status = 'succeeded'. */
export async function readDataFreshness(executor: DatabaseExecutor): Promise<DataFreshness>;
```

`data-freshness.astro` takes `{ freshness: DataFreshness }` and renders one of:
- "We have not loaded any data yet."
- "Data last updated <time datetime="…">November 15, 2026</time>."

The date is formatted in `America/Indiana/Indianapolis` with `Intl.DateTimeFormat('en-US', { dateStyle: 'long' })`.
Templates take view models as props and never query. Pages query, then pass the result to components. The axe
tests (§8) depend on this split.

### 3.6 Templates' props

```ts
// layouts/base-layout.astro
export interface BaseLayoutProps {
  /** Becomes "<pageTitle> | just us"; also the visible h1 unless `heading` is given. */
  readonly pageTitle: string;
  readonly description: string;
  readonly freshness: DataFreshness;
  /** Visible h1 text when it differs from the title. */
  readonly heading?: string;
}
```

### 3.7 Tokens and contrast (`src/design/*`)

```ts
/** Token names: shadcn-vue's set plus destructive-foreground and link, minus chart/sidebar tokens (unused). */
export const TOKEN_NAMES = [
  'background', 'foreground', 'card', 'card-foreground', 'popover', 'popover-foreground',
  'primary', 'primary-foreground', 'secondary', 'secondary-foreground', 'muted', 'muted-foreground',
  'accent', 'accent-foreground', 'destructive', 'destructive-foreground', 'border', 'input', 'ring', 'link',
] as const;
export type TokenName = (typeof TOKEN_NAMES)[number];

/** CSS oklch() strings without alpha, e.g. 'oklch(0.205 0 0)'. Every value must be inside sRGB (tested). */
export type OklchColour = `oklch(${string})`;
export type TokenSet = Readonly<Record<TokenName, OklchColour>>;

export const LIGHT_TOKENS: TokenSet;   // start from shadcn neutral, darken input/ring/muted-foreground until AA
export const DARK_TOKENS: TokenSet;

export const CONTRAST_KIND = { text: 'text', nonText: 'non-text' } as const;
export type ContrastKind = (typeof CONTRAST_KIND)[keyof typeof CONTRAST_KIND];
export const MINIMUM_RATIO = { text: 4.5, 'non-text': 3 } as const satisfies Record<ContrastKind, number>;

export interface ContrastRequirement {
  readonly foreground: TokenName;
  readonly background: TokenName;
  readonly kind: ContrastKind;
  /** Opacity the foreground is painted at, when a component uses e.g. `ring/50`. Default 1. */
  readonly foregroundAlpha?: number;
  /** Why this pair exists, e.g. 'body text', 'text input boundary (1.4.11)'. */
  readonly reason: string;
}

/** Text pairs (4.5:1): foreground/background, card-foreground/card, popover-foreground/popover,
 *  primary-foreground/primary, secondary-foreground/secondary, muted-foreground/muted,
 *  muted-foreground/background, accent-foreground/accent, destructive-foreground/destructive,
 *  destructive/background (error text), link/background, link/card.
 *  Non-text pairs (3:1): input/background, input/card (control boundary), ring/background, ring/card
 *  (focus indicator), primary/background (button fill as its boundary).
 *  `border` is decorative (dividers) and deliberately absent; using it for a control boundary is a review finding. */
export const CONTRAST_REQUIREMENTS: readonly ContrastRequirement[];

/** WCAG 2.x contrast of two in-gamut colours, foreground alpha-composited over background first. */
export function contrastRatio(foreground: OklchColour, background: OklchColour, foregroundAlpha?: number): number;

/** True when the colour converts to sRGB with every channel in [0, 1] within 1e-4. */
export function isInsideSrgbGamut(colour: OklchColour): boolean;

export interface ContrastResult extends ContrastRequirement {
  readonly mode: 'light' | 'dark';
  readonly ratio: number;
  readonly passes: boolean;
}
/** Pure: every requirement in both modes. */
export function evaluateContrast(light: TokenSet, dark: TokenSet): readonly ContrastResult[];

/** Pure: the full text of src/styles/tokens.css (§4.3). */
export function renderTokensCss(light: TokenSet, dark: TokenSet): string;
```

Links are always underlined (base CSS), so a link needs only 4.5:1 against its background. WCAG 1.4.1's 3:1
link-to-text requirement does not apply.

### 3.8 Table access (`packages/db/src/schema/table-access.ts`)

```ts
export const TABLE_ACCESS_LEVEL = { public: 'public', private: 'private' } as const;
export type TableAccessLevel = (typeof TABLE_ACCESS_LEVEL)[keyof typeof TABLE_ACCESS_LEVEL];

/** Every SQL table name in the schema. Public = readable by justus_web_reader. A unit test fails when a
 *  schema table is missing here, so a new table cannot merge unclassified. */
export const TABLE_ACCESS = {
  legislators: 'public', legislator_identifiers: 'public', districts: 'public', terms: 'public',
  legislative_sessions: 'public', bills: 'public', bill_actions: 'public', bill_versions: 'public',
  sponsorships: 'public', votes: 'public', vote_positions: 'public', summaries: 'public', ingest_runs: 'public',
  subscribers: 'private', subscriber_districts: 'private', magic_link_tokens: 'private',
  digest_issues: 'private', sends: 'private',
} as const satisfies Readonly<Record<string, TableAccessLevel>>;

export const WEB_READER_ROLE = 'justus_web_reader';
```

### 3.9 Errors (`src/server/errors.ts`)

```ts
export const WEB_ERROR_CODES = {
  WEB_DATABASE_ROLE_NOT_READ_ONLY: 'WEB_DATABASE_ROLE_NOT_READ_ONLY',
  WEB_PAGE_UNCLASSIFIED: 'WEB_PAGE_UNCLASSIFIED',
  WEB_ROLE_SCRIPT_INVALID_URL: 'WEB_ROLE_SCRIPT_INVALID_URL',
} as const;
export class WebDatabaseRoleNotReadOnlyError extends JustUsError<'WEB_DATABASE_ROLE_NOT_READ_ONLY'> { /* violations, roleName */ }
```

### 3.10 Test helpers (`src/testing/*`)

```ts
export interface AxeFinding { readonly ruleId: string; readonly impact: string | null; readonly targets: readonly string[]; readonly help: string }
/** Runs axe-core 4.14 (tags wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa, best-practice) in a jsdom window
 *  built from `html`; disables only 'color-contrast' (no layout in jsdom; covered by the token test). */
export async function runAxeOnHtml(html: string): Promise<readonly AxeFinding[]>;

/** Renders an .astro component (Vue renderer loaded) to a full HTML string with the given props. */
export async function renderAstroComponent<Props>(component: AstroComponent<Props>, props: Props): Promise<string>;
```

When the component under test is not a full document (a fragment), the helper wraps it in
`base-layout.astro`. axe therefore always sees a complete page, and landmark rules apply.

### 3.11 Schema changes

- **New migration `0003_web_reader_role.sql`** (custom; §4.4). It adds the `justus_web_reader` role, grants,
  default privileges and revokes on private tables. It changes no tables or columns, and the Drizzle schema is
  unchanged.
- **New `TABLE_ACCESS` classification** (§3.8) in `packages/db/src/schema/table-access.ts`, exported from
  `@just-us/db`. It is metadata in TypeScript, not SQL.
- `docs/design/schema.md` should gain a short "Roles" paragraph after approval. That edit is the
  orchestrator's or implementer's, not this design's.

### 3.12 Dependencies (each a decision)

`packages/web` dependencies, at the versions verified by `npm view` on 2026-11-15:

| Package | Version | Kind | Reason |
|---|---|---|---|
| `astro` | ^7.4.12 | dep | The site framework (plan decision); static output plus per-route on-demand |
| `@astrojs/node` | ^11.1.13 | dep | Adapter needed for any `prerender = false` route (M2-09) |
| `@astrojs/vue` | ^7.1.6 | dep | Vue islands, and server rendering of shadcn-vue components to plain HTML |
| `vue` | ^3.5.45 | dep | Peer of `@astrojs/vue`; component runtime |
| `tailwindcss`, `@tailwindcss/vite` | ^4.3.5 | dep | Styling (plan decision); the official Tailwind 4 path for Astro |
| `reka-ui` | ^2.11.0 | dep | Accessible primitives under shadcn-vue (`Label`, `Primitive`) |
| `class-variance-authority` | ^0.7.1 | dep | shadcn `button` variants |
| `clsx`, `tailwind-merge` | ^2.1.1, ^3.7.0 | dep | shadcn `cn()` |
| `@vueuse/core` | ^15.0.0 | dep | Only if the copied shadcn `input` still uses `useVModel`. Otherwise the copy is rewritten with `defineModel` (Vue 3.4+) and this is dropped. The design prefers dropping it. |
| `@fontsource-variable/atkinson-hyperlegible-next` | ^5.3.0 | dep | Self-hosted typeface designed for low-vision legibility (Q3); 34 KB latin woff2 |
| `@just-us/db`, `@just-us/shared` | 0.0.0 | dep | Read path and env/errors |
| `zod` | ^4.6.5 | dep | Web env schema (already in the repo) |
| `typescript` | ~6.0.3 | dev (web only) | `@astrojs/check` peers `^5 \|\| ^6`; TypeScript 7 cannot run the checker (research fact 1) |
| `@astrojs/check` | 0.9.12 | dev | `.astro` type checking |
| `vue-tsc` | 3.3.14 | dev | `.vue` type checking (shadcn copies, M2-09 island) |
| `axe-core` | ^4.14.0 | dev | Rules engine for template checks (browser-less) and the browser recipe |
| `jsdom`, `@types/jsdom` | ^31.0.1, ^30.0.0 | dev | DOM for axe in Vitest and for the dist audit's parsing |
| `html-validate` | ^11.21.1 | dev | Linter over every built page (the "crawl" criterion) |
| `culori`, `@types/culori` | ^4.0.2, ^4.0.1 | dev | oklch→sRGB conversion and WCAG contrast for the token test; replaces hand-rolled colour maths |
| `playwright`, `@axe-core/playwright` | ^1.65.1, ^4.14.0 | dev | Optional `just a11y-browser` only. Installs no browser by itself. |

Root: `@biomejs/biome` `^2.5.14` → `2.6.8` (exact), for the `.astro`/`.vue`/Tailwind support (§7.4).

The CLI-only `shadcn-vue` (2.9.0) runs once through `npx shadcn-vue@2.9.0` and is **not** added to
`package.json`.

**Rejected:** `vitest-axe`, `size-limit`, `pa11y-ci`, `@lhci/cli`, `prettier`, `prettier-plugin-astro`,
`lucide-vue-next` (no icon is needed yet) and `tw-animate-css` (no animated component). Reasons are in §9.

## 4. Data flow

### 4.1 `just web-build` (static build with a database read)

1. `just` loads `.env`. The recipe runs `npm run -w @just-us/web build`, which runs `astro build`. Astro's own
   `.env` loading is not relied on: the server code reads `process.env`, which `just` has already populated.
2. Vite resolves `@just-us/db` and `@just-us/shared` through the `development` condition, set for SSR only
   (§7.2), and bundles them (`ssr.noExternal: [/^@just-us\//]`). Third-party packages stay external and resolve
   normally, so no dev builds of libraries leak in. The client build never sees `development`.
3. For each page, the frontmatter calls `getBuildDatabase()`:
   - On first use: `loadWebEnvironment()`, then `createDatabase({ connectionString, maxConnections: 4,
     allowExitOnIdle: true, idleTimeoutMillis: 1000 })`, then `assertReadOnlyRole()`.
   - If the role is superuser, can write any public table, or can read any private table, the build stops
     with `WebDatabaseRoleNotReadOnlyError`. The error names the role and the offending tables, never the URL.
4. `index.astro` calls `readDataFreshness(db)`, passes the result to `base-layout.astro`, and renders.
5. Astro writes the prerendered HTML and the CSS to `dist/client/` and the (empty for now) server entry to
   `dist/server/entry.mjs`. Hashed assets go to `dist/client/_astro/`, and the fonts arrive there through
   Fontsource's CSS `url()`s.
6. The process exits when the pool goes idle (`allowExitOnIdle`).

### 4.2 `just web-check` (browser-less, after `test`)

```
web-check: web-typecheck web-build web-validate web-audit web-weight
  web-typecheck   astro check && vue-tsc --noEmit -p tsconfig.json        (TypeScript 6, Zone T)
  web-build       as 4.1, against WEB_DATABASE_URL
  web-validate    html-validate "dist/client/**/*.html"
  web-audit       node_ts scripts/audit-dist.ts dist/client
  web-weight      node_ts scripts/check-page-weight.ts dist/client
```

Zone N `.ts` is typechecked by the root `just typecheck` (`tsc -b`, TypeScript 7). The axe-on-templates tests
and the token-contrast test are ordinary Vitest tests in the web project, so `just test` runs them and they
need no build.

`audit-dist.ts` walks every `*.html` under `dist/client`. Each page is parsed once with jsdom, which is
already a devDependency, and each check reports every failing page:
1. `classifyBuiltPage` must return `classified`; otherwise `WEB_PAGE_UNCLASSIFIED`. No page can escape a budget.
2. If the type has `javaScriptAllowed: false`, the page has zero `<script>` elements (inline or src) and no
   `on*` attributes.
3. Every `href`/`src` starting with `/` (excluding `/_astro/` assets, which are checked as files) resolves to a
   file in `dist/client`: either `<path>/index.html` or `<path>` itself. Every `href="#id"` has a matching `id`.
   This covers the skip link, which targets `#main-content`.
4. `<html lang="en">` is present, there is exactly one `<main id="main-content">` and exactly one `<h1>`, and
   the first focusable element is the skip link.
5. Some linked stylesheet contains a `prefers-reduced-motion:reduce` media block (minified form). This guards
   the motion reset against regression.
6. No file under `dist/client/_astro/*.js` contains code from a workspace package, detected by the marker
   strings `drizzle-orm` and `pg-protocol`. The marker check fails the audit, which guards the client from
   importing server code.

`check-page-weight.ts` works per page:
- gzip level 9 (`node:zlib`) of the HTML;
- plus each linked same-origin stylesheet and each `<script type="module" src>`;
- plus their static imports one level deep, which is enough for one island chunk graph (to revisit in M2-09).

Fonts are the `url(*.woff2)` files whose `@font-face` `unicode-range` covers U+0041 (the latin subset). The
script prints a table of the maximum per type and exits 1 on any excess, naming the page and the bytes.

### 4.3 Tokens, CSS, and dark mode

`design-tokens.ts` is the source of truth. `just web-tokens` runs `renderTokensCss` and writes
`src/styles/tokens.css`, which is committed. A unit test asserts the committed file equals the rendered output,
so the two cannot drift. The rendered CSS has three blocks:

```css
/* GENERATED by `just web-tokens` from src/design/design-tokens.ts. Do not edit. */
:root { color-scheme: light dark; --background: oklch(1 0 0); /* …light… */ }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) { --background: oklch(0.145 0 0); /* …dark… */ }
}
:root[data-theme='dark'] { color-scheme: dark; --background: oklch(0.145 0 0); /* …dark… */ }
:root[data-theme='light'] { color-scheme: light; }
```

- **Without JavaScript**, the operating-system preference decides, through `prefers-color-scheme`. This
  is the only mode shipped in this card.
- **With JavaScript**, a future toggle sets `data-theme` on `<html>`. The CSS for that already exists, but
  nothing sets the attribute yet. Persisting the choice across pages needs an inline head script on every page,
  which breaks "zero JS" on static pages, so it is deferred (Q2).
- `light-dark()` would avoid the duplicated block but is unsupported before Safari 17.5. Older iPhones stay in
  use, and a failed declaration would drop every colour. Rejected.

`global.css` (hand-written, Biome-linted with Tailwind directives on):

```css
@import 'tailwindcss';
@import '@fontsource-variable/atkinson-hyperlegible-next/wght.css';
@import './tokens.css';

@custom-variant dark {
  @media (prefers-color-scheme: dark) { &:where(:root:not([data-theme='light']) *) { @slot; } }
  &:where(:root[data-theme='dark'] *) { @slot; }
}
@theme inline {
  --color-background: var(--background); /* …one line per token… */
  --font-sans: 'Atkinson Hyperlegible Next Variable', ui-sans-serif, system-ui, sans-serif;
  --radius-md: 0.375rem;
}
@layer base {
  html { font-family: var(--font-sans); background: var(--background); color: var(--foreground); }
  body { font-size: 1.125rem; line-height: 1.6; }           /* 18px body: readability for the audience */
  a { color: var(--link); text-decoration-line: underline; text-underline-offset: 0.15em; }
  :focus-visible { outline: 3px solid var(--ring); outline-offset: 2px; }  /* never removed without replacement */
  .skip-link:not(:focus) { /* visually hidden pattern */ }
}
@media (prefers-reduced-motion: reduce) {
  *, ::before, ::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important; scroll-behavior: auto !important; }
}
@media print {
  :root { color-scheme: light; --background: oklch(1 0 0); --foreground: oklch(0 0 0); --link: oklch(0 0 0); }
  .skip-link, nav, form, [data-print='hide'] { display: none !important; }
  a[href^='http']::after { content: ' (' attr(href) ')'; font-size: 0.875em; }
  tr, h2, h3 { break-inside: avoid; } h2, h3 { break-after: avoid; }
}
```

The shadcn components use `focus-visible:ring-ring/50`. The copies are edited to `focus-visible:ring-ring` (solid),
or the ring alpha is recorded as `foregroundAlpha: 0.5` in `CONTRAST_REQUIREMENTS`, so whatever ships is what the
contrast test measures. The design picks solid, which is simpler to reason about.

### 4.4 The read-only role

**Migration `0003_web_reader_role.sql`** runs as the migrating role (`justus` locally) in every database that
migrates: dev, test, the production stand-in, and per-card test databases.

```sql
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'justus_web_reader') THEN
    CREATE ROLE justus_web_reader NOLOGIN;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO justus_web_reader;
--> statement-breakpoint
GRANT SELECT ON ALL TABLES IN SCHEMA public TO justus_web_reader;
--> statement-breakpoint
-- Future tables created by the migrating role (the role running this statement) are readable by default.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO justus_web_reader;
--> statement-breakpoint
-- Private tables: never readable by the web. A migration adding a private table must REVOKE likewise (tested).
REVOKE ALL ON subscribers, subscriber_districts, magic_link_tokens, digest_issues, sends FROM justus_web_reader;
```

- Roles are cluster-wide, so creation is guarded. Grants are per database, so they run unguarded and are
  idempotent.
- The `drizzle` schema, which holds the migration journal, gets no grant.

**Login role.** `just web-role` runs `scripts/create-web-role.ts` with the owner's `DATABASE_URL`:
1. Parse `WEB_DATABASE_URL` for user and password. Fail with `WEB_ROLE_SCRIPT_INVALID_URL` if either is
   missing, the user is not a valid identifier, or the user equals the owner user.
2. `CREATE ROLE <user> LOGIN PASSWORD …`, or `ALTER ROLE … PASSWORD …` if the role exists. Use
   `quotePostgresIdentifier` for the name and a bound literal through `format('%L')` for the password.
3. `GRANT justus_web_reader TO <user>`.
4. Print `web role justus_web ready` and never the password.

No password ever lives in a migration. On EC2 (M2-10) the same recipe runs once per instance.

### 4.5 On-demand routes (later cards; designed here so the role shape does not need redoing)

- **Lookup (M2-09)** reads only public tables: legislators, terms, districts. It may run as `justus_web`
  through a request-time sibling of `getBuildDatabase`, for example `getServerDatabase()`, which uses the same
  `WEB_DATABASE_URL` and the same assertion. It needs no new role.
- **Subscribe (M4)** writes `subscribers`, `subscriber_districts` and `magic_link_tokens`. That card adds:
  - a `justus_web_writer` NOLOGIN role with `INSERT`/`UPDATE` on exactly those tables plus `USAGE` on their
    sequences, granted in its own migration;
  - a separate login role, `justus_web_server`, that is a member of both groups, with its own
    `WEB_SERVER_DATABASE_URL`.

  The static build keeps the SELECT-only role, so a template bug can never write. M4 also decides whether the
  server role may read `subscribers` at all (it should only need INSERT … ON CONFLICT).
- `prerender = false` is proven in this card by an integration test that adds a fixture route (§8). No
  production on-demand route ships yet.

### 4.6 `just web-dev`

`astro dev` (Vite dev server, `NODE_ENV` unset, so `development` resolves without the override; the override is
harmless). It uses the same `WEB_DATABASE_URL` and the same assertion. `just up` and `just web-role` must have run.

## 5. Error taxonomy

| Situation | Model | Code / class |
|---|---|---|
| Ingest has never succeeded | typed result `DataFreshness { kind: 'never-loaded' }`, rendered as a sentence | n/a |
| `WEB_DATABASE_URL` missing or not `postgres://` | thrown at first `getBuildDatabase()`, build fails | `ENV_INVALID` (`EnvValidationError`, names the variable, never its value) |
| Database unreachable | thrown by pg after `connectionTimeoutMillis` (5 s), build fails; message from the build tells the user to run `just up` and `just web-role` | pg error wrapped as cause of `DatabaseConfigurationError`-style message (existing `@just-us/db` behaviour) |
| Role is superuser, can write, or can read private tables | thrown, build fails | `WEB_DATABASE_ROLE_NOT_READ_ONLY` (`WebDatabaseRoleNotReadOnlyError`, `violations[]`, `roleName`) |
| Built page matches no page type, or two | audit failure, exit 1, listed with the others | `WEB_PAGE_UNCLASSIFIED` |
| Static page contains a script / broken internal link / missing skip target / budget exceeded | audit or weight failure, exit 1; every failure listed, not just the first | script exit codes; not error classes (they are reports) |
| `WEB_DATABASE_URL` unusable for `just web-role` (no password, same user as owner) | thrown | `WEB_ROLE_SCRIPT_INVALID_URL` |
| Token outside sRGB gamut or failing contrast | unit test failure naming mode, pair, ratio, required ratio | n/a |
| axe violation | unit test failure listing rule id, impact, CSS targets, help text | n/a |

The scripts in `scripts/` print reports with `console.error` (allowed in CLIs) and exit 1. They never log a
connection string; the URL is a `Secret` from the moment it is parsed.

**Privacy.** No route in this card accepts input. The lookup route's no-address-in-logs rule belongs to
M2-09. One thing is verified now: Astro's build output and the Vite logs contain no environment values. A test
greps `dist/` for the `WEB_DATABASE_URL` password.

## 6. Idempotency, rate limits, and retries

- **Builds are pure functions of the database contents.** Re-running `astro build` against the same data produces
  byte-identical HTML. Hashed asset names are content hashes, and the freshness date is data, not
  "now". The weight script therefore gives the same answer twice. `dist/` is wiped by Astro on each build.
- **Migration 0003 is idempotent:** the role is created only when absent, and grants and revokes are
  set-semantics. It runs once per database through the drizzle journal like every other migration.
- **`just web-role` is idempotent:** it creates or alters the role and re-grants. Re-running it after a
  password change in `.env` updates the password.
- **`just web-tokens` is idempotent:** running it twice is a no-op, and the freshness test catches forgotten
  runs.
- **Rate limits and retries do not apply.** No external HTTP happens in this card. Fontsource is an npm
  package, so there is no font CDN. Database reads are not retried, because a failed build should be loud.
- **Build-time connection pressure** is bounded by `BUILD_DATABASE_MAX_CONNECTIONS = 4`. That matters when
  M2-05 enumerates thousands of pages and Astro prerenders concurrently.

## 7. Configuration

### 7.1 Environment

| Variable | Default | Used by | Notes |
|---|---|---|---|
| `WEB_DATABASE_URL` | `.env.example`: `postgres://justus_web:justus_web_local@localhost:5433/justus` | `astro build`, `astro dev`, `just web-role` | Must not be the owner. The local password is a dev-only placeholder, like `justus:justus`. |
| `DATABASE_URL` | unchanged | `just web-role` only (owner creates the login role) | Never read by the web process. |
| `LOG_LEVEL` | `info` | server code | Unchanged semantics. |

The `web-check` build reads the **dev** database (`justus`), so it passes on whatever data is there. An empty
database is a valid state: the home page says "not loaded yet". M2-05 may add a sampling knob when page
enumeration makes full builds slow (Q5).

### 7.2 `astro.config.ts`

```ts
import node from '@astrojs/node';
import vue from '@astrojs/vue';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import { defaultServerConditions } from 'vite';

/** Workspace packages export `development` → src/*.ts and have no build step. Vite only adds `development`
 *  when NODE_ENV !== 'production', so `astro build` needs it explicitly — for SSR (build-time and server code)
 *  only; client bundles must never import a workspace package (audit-dist checks no @just-us code in _astro). */
const WORKSPACE_SOURCE_CONDITION = 'development';
const WORKSPACE_PACKAGES = /^@just-us\//;

export default defineConfig({
  output: 'static',
  adapter: node({ mode: 'standalone' }),
  integrations: [vue()],
  site: 'https://example.invalid', // replaced by the real origin in M2-10; needed for canonical URLs only
  trailingSlash: 'never',
  build: { format: 'directory', inlineStylesheets: 'never' }, // one cached CSS file; weight script counts it once per page
  compressHTML: true,
  security: { checkOrigin: true },
  vite: {
    plugins: [tailwindcss()],
    ssr: {
      noExternal: [WORKSPACE_PACKAGES],
      resolve: { conditions: [WORKSPACE_SOURCE_CONDITION, ...defaultServerConditions] },
    },
  },
});
```

`inlineStylesheets: 'never'` is deliberate. Inlining would add the full CSS to every page's HTML bytes and
defeat caching across pages. `compressHTML: true` restores the pre-7 behaviour, collapsing whitespace. The
Astro 7 default (`'jsx'`) can remove spaces between inline elements, which changes how screen readers join
adjacent words. A template test asserts that "Data last updated" and its `<time>` keep their space.

### 7.3 TypeScript: two zones (recommendation A1)

- `packages/web/tsconfig.node.json` is Zone N and is checked by the root `tsc -b` under TypeScript 7:
  ```json
  { "extends": "../../tsconfig.base.json",
    "compilerOptions": { "rootDir": ".", "outDir": "dist-types", "tsBuildInfoFile": "dist-types/.tsbuildinfo",
                         "lib": ["ES2023"], "types": ["node"] },
    "include": ["src/server/**/*.ts", "src/design/**/*.ts", "src/testing/**/*.ts", "scripts/**/*.ts"],
    "references": [{ "path": "../shared" }, { "path": "../db" }] }
  ```
  `outDir` is `dist-types` rather than `dist` because Astro owns `dist/` and wipes it on each build. The new
  directory goes into `.gitignore` and the Biome excludes.
  The root `tsconfig.json` gains `{ "path": "packages/web/tsconfig.node.json" }`.
- `packages/web/tsconfig.json` is Zone T. It is what the editor, `astro check` and `vue-tsc` read. It extends
  `astro/tsconfigs/strictest` and then re-applies the repo's flags (`exactOptionalPropertyTypes`,
  `noPropertyAccessFromIndexSignature`, `erasableSyntaxOnly`, `verbatimModuleSyntax`,
  `customConditions: ["development"]`), plus `lib: ["ES2023", "DOM", "DOM.Iterable"]`, `jsx: "preserve"`,
  `paths: { "@/*": ["./src/*"] }`. There is no `baseUrl`: it is deprecated in TypeScript 6 and removed in 7.
  It includes `src/**/*` and `.astro/types.d.ts`, and is not composite.
- `packages/web/package.json` devDependencies pin `typescript: "~6.0.3"`, `@astrojs/check: "0.9.12"` and
  `vue-tsc: "3.3.14"`. npm nests TypeScript 6 under `packages/web/node_modules`, so `astro check` and `vue-tsc`
  resolve 6 while the root `tsc -b` keeps 7.
- **Spike gate 1.** The implementer's first commit proves that `npm install` succeeds with no ERESOLVE and that
  `npx -w @just-us/web astro check` runs. If it fails, fall back to A2 (§9) and record the failure on the card.
  This needs no new approval, because the risk note below already covers it.
- **Risk note.** Template type errors are caught by TypeScript 6, not 7. The two agree on everything this repo
  uses, since TypeScript 7 is a port of 6. The package must be moved to TypeScript 7 when `@astrojs/check` and
  Volar support it (expected with 7.1; unconfirmed).

### 7.4 Biome (recommendation: Biome for everything, experimental HTML-ish support on, no Prettier)

```jsonc
{
  "$schema": "https://biomejs.dev/schemas/2.6.8/schema.json",
  "files": { "includes": ["**", "!**/dist", "!**/dist-types", "!**/.astro", "!**/node_modules",
                          "!**/drizzle/meta", "!**/fixtures", "!packages/web/src/styles/tokens.css"] },
  "html": { "experimentalFullSupportEnabled": true },
  "css": { "parser": { "tailwindDirectives": true } },
  "overrides": [
    { "includes": ["**/*.astro", "**/*.vue"],
      "linter": { "rules": { "correctness": { "noUndeclaredVariables": "off" } } } }
  ]
}
```

- Root `@biomejs/biome` moves from `^2.5.14` to the exact version `2.6.8`. Experimental formatting can change
  between minors, and an exact pin keeps `just lint` reproducible across worktrees.
- `noUndeclaredVariables` is off for templates, because Vue macros (`defineProps`) and Astro globals (`Astro`)
  are compiler-provided. `noUnusedVariables` and `noUnusedImports` stay on.
- **Spike gate 2.** If the spike shows false positives on bindings used only in templates, the override also
  turns off those two rules for `*.astro`/`*.vue` only, as Biome's language-support page prescribes. The
  implementer records which rules were turned off and why. `vue-tsc`/`astro check` with `noUnusedLocals` then
  covers the gap.
- The generated `tokens.css` is excluded: it is checked by its freshness test, not by formatting.

### 7.5 Vitest

Root `vitest.config.ts` gains projects, so `just test` still runs everything:

```ts
test: {
  projects: [
    { extends: true, test: { name: 'node', include: ['packages/*/src/**/*.test.ts', 'tools/**/*.test.ts'],
                             exclude: ['packages/web/**'] } },
    'packages/web/vitest.config.ts',
  ],
}
```

`packages/web/vitest.config.ts` uses `getViteConfig({ test: { name: 'web', include: ['src/**/*.test.ts',
'scripts/**/*.test.ts'], environment: 'node' } })` from `astro/config`, so `.astro` and `.vue` imports compile
in tests. jsdom is created inside `runAxeOnHtml`. There is no global jsdom environment, so the tests stay fast
and explicit.

### 7.6 html-validate (`packages/web/.htmlvalidate.json`)

```json
{ "extends": ["html-validate:recommended", "html-validate:document"],
  "rules": { "void-style": "off", "no-trailing-whitespace": "off",
             "heading-level": ["error", { "allowMultipleH1": false }],
             "require-sri": "off" } }
```

- `void-style` and `no-trailing-whitespace` are off because Astro's compiler controls them.
- `require-sri` is off because every asset is same-origin.
- Any other rule disabled during implementation must carry a reason in the card's implementation log.

### 7.7 `justfile` additions

```
# Astro dev server for packages/web (needs `just up` and `just web-role`)
web-dev *ARGS:
    npm run -w @just-us/web dev -- "$@"

# Static build of packages/web into packages/web/dist (reads WEB_DATABASE_URL)
web-build:
    npm run -w @just-us/web build

# Create or update the read-only login role named in WEB_DATABASE_URL (runs as DATABASE_URL's owner)
web-role:
    {{node_ts}} packages/web/scripts/create-web-role.ts

# Regenerate packages/web/src/styles/tokens.css from design-tokens.ts
web-tokens:
    {{node_ts}} packages/web/scripts/write-tokens-css.ts

# Browser-less accessibility, HTML and weight checks over the built site
web-check: web-build
    npm run -w @just-us/web typecheck:templates
    npx -w @just-us/web html-validate "dist/client/**/*.html"
    {{node_ts}} packages/web/scripts/audit-dist.ts packages/web/dist/client
    {{node_ts}} packages/web/scripts/check-page-weight.ts packages/web/dist/client

# Optional: axe with contrast, 320px reflow and reduced motion in headless Chromium (one-time download)
a11y-browser: web-build
    npx -w @just-us/web playwright install --only-shell chromium
    {{node_ts}} packages/web/scripts/a11y-browser.ts packages/web/dist/client

# Typecheck, lint, test, web checks. main must always pass this.
check: typecheck lint test web-check
```

`a11y-browser.ts` serves `dist/client` with `node:http`, a small static server with no dependency, and visits
one page per page type. On each it:
1. runs `AxeBuilder.withTags([...wcag2a..wcag22aa])` with `color-contrast` and `target-size` on;
2. sets the viewport to 320×800 and asserts `scrollWidth <= 320` (reflow, 1.4.10);
3. emulates `prefers-reduced-motion: reduce` and asserts no running animations through
   `document.getAnimations()`.

Cost:
- **Download:** a one-time Chromium download, about 281 MB for full Chromium per Playwright's docs. The
  `--only-shell` headless shell is smaller, but its size is unmeasured.
- **Install:** `playwright` itself installs no browser on `npm install`.
- **Runtime:** a few seconds per page.

## 8. Test plan

### 8.1 Acceptance criteria → tests

| AC | Test | Kind | File |
|---|---|---|---|
| `just check` runs axe against every template with representative data | `base-layout` rendered with `freshness` never-loaded and loaded, `heading` present and absent: zero axe findings | unit (web project) | `src/layouts/base-layout.a11y.test.ts` |
| ″ | `index.astro` and `404.astro` rendered through the Container API with both freshness states: zero findings | unit | `src/pages/pages.a11y.test.ts` |
| ″ | Every template is covered: a test globs `src/{pages,layouts,components}/**/*.{astro,vue}` (excluding `components/ui`) and fails if a file is not imported by some `*.a11y.test.ts` | unit | `src/templates-covered.test.ts` |
| ″ | shadcn `button`/`input`/`label` composed as a labelled form field, server-rendered: zero findings; `<label for>` matches the input `id`; the button has `type` | unit | `src/components/ui/form-field.a11y.test.ts` |
| ″ | `runAxeOnHtml` is not vacuous: an `<img>` without `alt` and an unlabelled `<input>` each produce a finding; contrast disabled is the only rule turned off | unit | `src/testing/axe-in-jsdom.test.ts` |
| ″ (contrast, focus, motion per CLAUDE.md) | Every `CONTRAST_REQUIREMENTS` pair passes in light and dark; every token is in sRGB gamut; every token appears in `TOKEN_NAMES` for both modes; `contrastRatio` matches published references (white/black = 21, `#767676` on white ≈ 4.54) | unit | `src/design/contrast.test.ts`, `oklch-contrast.test.ts` |
| ″ | `tokens.css` on disk equals `renderTokensCss(LIGHT_TOKENS, DARK_TOKENS)`; rendered CSS contains the media block and both `[data-theme]` blocks | unit | `src/design/render-tokens-css.test.ts` |
| crawls the built site with an accessibility linter | `web-check` runs html-validate over every `dist/client/**/*.html`; the audit checks structure, links and zero JS | check recipe | `.htmlvalidate.json`, `scripts/audit-dist.ts` |
| ″ (the crawler can fail) | `auditBuiltPages` (pure function over `{path, html}` records) reports: a `<script>` on a static type, a dangling `/x` link, a missing `#main-content`, two `h1`s, an unclassified page, a missing motion rule, a client chunk with `drizzle-orm` | unit | `scripts/audit-dist.test.ts` |
| a weight budget per page type is enforced | `measurePageWeight` (pure over file bytes) sums gzip of HTML + linked CSS + JS; over-budget and font-over-budget fixtures fail; `classifyBuiltPage` covers unclassified and ambiguous | unit | `scripts/check-page-weight.test.ts`, `src/server/page-types.test.ts` |
| ″ | `web-check` runs the weight script against the real build | check recipe | `justfile` |
| An empty page passes all checks | The home page against an empty dev database (`never-loaded`) passes `web-check` end to end; the same against a database with one succeeded `ingest_runs` row. The test builds into a temp `outDir` with the test database's role, then runs the audit, weight and html-validate functions programmatically. | integration | `src/build.integration.test.ts` |
| the site reads from `@just-us/db` through a read-only role | As `justus_web_reader` (`SET ROLE` inside a transaction on the test database): SELECT on every `public` table succeeds; INSERT/UPDATE/DELETE/TRUNCATE on each fails with 42501; SELECT on every `private` table fails with 42501 | integration | `packages/db/src/web-reader-role.integration.test.ts` |
| ″ | A table created after migration by the migrating role is SELECTable by the reader (default privileges) | integration | same file |
| ″ | `TABLE_ACCESS` keys equal `listSchemaTableNames()` exactly; the private names in migration 0003's REVOKE equal the private keys | unit | `packages/db/src/schema/table-access.test.ts` |
| ″ | `findReadOnlyViolations`: superuser, a writable table, a readable private table each produce a violation; a clean report produces none | unit | `src/server/read-only-role.test.ts` |
| ″ | `assertReadOnlyRole` passes as the reader and throws `WEB_DATABASE_ROLE_NOT_READ_ONLY` as the owner (the test connection) | integration | `src/server/read-only-role.integration.test.ts` |
| ″ | `readDataFreshness` returns never-loaded on an empty table and the max `finished_at` of succeeded runs, ignoring running/failed | integration | `src/server/data-freshness.integration.test.ts` |
| ″ | `create-web-role` is idempotent (run twice), rejects a URL whose user is the owner, and never prints the password | integration | `scripts/create-web-role.integration.test.ts` |
| Every added dependency is listed with its reason | §3.12 of this design; the reviewer checks the diff of `package.json` against it | review | n/a |

### 8.2 Further unit tests (no AC, but behaviour this design specifies)

- `web-environment.test.ts`: a missing `WEB_DATABASE_URL` throws `ENV_INVALID` naming it, the value never
  appears in the message, and `DATABASE_URL` is not required.
- `load-env.test.ts` (shared): `loadEnvironment` with a custom schema; the existing `loadEnv` tests unchanged.
- `data-freshness.test.ts`: `toDataFreshness`, and the rendered sentence keeps the space before `<time>` under
  `compressHTML`.
- `on-demand-route.integration.test.ts`: a build with a fixture `src/pages/__probe.ts` endpoint
  (`prerender = false`), added only through the test's Astro config `srcDir` overlay, emits the route into
  `dist/server` and no HTML for it. This proves the adapter wiring without shipping a route. If the overlay
  proves awkward, the implementer may replace this with a manual verification recorded on the card.
- `build.integration.test.ts` also asserts the built HTML contains neither the `WEB_DATABASE_URL` password nor
  a `postgres://` string.

### 8.3 Fixtures

There are no external HTTP responses, so there is nothing to record from a source. Representative data for
templates is the `DataFreshness` view model, in both variants. Page cards (M2-06..09) will record trimmed
view-model JSON from the production stand-in under `src/**/fixtures/`, per the repo rule. This card
establishes the pattern with `src/server/fixtures/data-freshness-loaded.json`, captured from
`readDataFreshness` against the production stand-in as the reader role.

### 8.4 Manual checks recorded on the card by the reviewer

- VoiceOver on Safari over the home page in both colour schemes.
- Keyboard only: the skip link is the first tab stop and is visible on focus.
- Print preview.
- 400 % zoom.
- One `just a11y-browser` run, with its output pasted.

## 9. Alternatives considered

**Template type checking.**
- **A1 (chosen):** `astro check` + `vue-tsc` on a TypeScript 6 devDependency nested in `packages/web`, with Zone N
  still checked by the root `tsc -b` on TypeScript 7. Templates are typed today. The cost is a second TypeScript
  in the lockfile (about 23 MB unpacked) and a migration to 7 later.
- **A2 (fallback): defer template checking.** Only Zone N is typechecked, and `.astro`/`.vue` errors surface at
  `astro build` (syntax only) or not at all. It is cheaper, but M2-06..09 put most of their logic in frontmatter
  and props, which is exactly what would go unchecked. The fallback is acceptable only if spike gate 1 fails.
  Its compensation is to keep frontmatter thin and push logic into Zone N `.ts`, which the design already does.
- **A3: downgrade the whole repo to TypeScript 6.** Rejected. It reverts a deliberate repo-wide choice for the
  sake of one package.

**Linting `.astro`/`.vue`.**
- **Biome with experimental full support (chosen).** One tool, one config, and the existing `just lint`.
  Formatting churn is contained by the exact pin.
- **Biome excludes templates and Prettier with `prettier-plugin-astro` formats them.** Rejected. It means two
  formatters, two configs and two more dependencies, and Prettier lints nothing. The accessibility of templates
  is checked on the output anyway (axe, html-validate), which is where it matters.
- **No lint on templates.** Rejected, because copied shadcn code would go unchecked.

**Axe runner.**
- **`axe-core` + `jsdom` directly (chosen).** About 30 lines of helper on current versions.
- **`vitest-axe` 0.1.0.** Rejected. It was last published in January 2025, its compatibility with Vitest 5
  is unknown, and its matcher adds nothing.

**Crawler.**
- **html-validate plus our audit (chosen).** Browser-less and fast over thousands of pages.
- **`pa11y-ci`, Lighthouse CI.** Rejected for `check`: each downloads its own Chrome (Puppeteer or
  chrome-launcher), and their accessibility engines are axe or HTML_CodeSniffer, which the browser recipe
  already covers with axe.

**Weight budget.**
- **Our script (chosen).** It is page-aware: one HTML file plus exactly the CSS and JS that page links, keyed
  by page type, which `size-limit`'s file globs cannot express without a per-page config. No dependency.
- **`size-limit` with `@size-limit/file`.** Rejected for the reason above.

**Dark mode.**
- **`prefers-color-scheme` only, with generated duplicate blocks (chosen).**
- **`light-dark()`.** Rejected: it fails closed on Safari before 17.5.
- **shadcn's `.dark` class with a head script.** Rejected: it needs JavaScript on every page.

**Read-only role.**
- **Default-grant with explicit revokes and a classification test (chosen).**
- **Pure allowlist (no default privileges, every migration grants explicitly).** Equally safe given the
  classification test, which fails both ways. It adds a grant line to every future migration. Default
  privileges were requested in the brief and keep public tables zero-effort.
- **Column-level grants hiding `raw jsonb`.** Not done. Raw payloads are public-source data, and column
  grants complicate `select *`-style Drizzle queries.

**Database at build vs a JSON export step.**
- **Read at build (chosen).** It is what the plan says, and it keeps one source of truth.
- **An ingest-side JSON export the site reads.** Rejected. It adds a second format to keep in sync, and the
  card requires the read-only role path.

**Closing the build pool.**
- **`allowExitOnIdle` (chosen).**
- **An Astro integration `astro:build:done` hook.** Rejected: the prerender bundle holds its own module
  instance of `build-database.ts`, so the hook would close a pool that was never opened (research marks the
  bundling unverified; `allowExitOnIdle` works either way).

## 10. Open questions for Dakota

1. **Browser checks in `just check`?**
   - CLAUDE.md says the toolchain in `just check` checks "contrast, focus visibility, target size, reflow at
     400% zoom and reduced motion".
   - Browser-less, this design covers contrast (token level, including focus-ring and input-border pairs),
     focus-ring presence, and the reduced-motion rule. Target size and reflow need a browser.
   - The brief asked to keep Playwright out of `check`.
   - *Recommendation:* add `a11y-browser` to `check` from M2-06 (the first real page) onward, at the cost of a
     one-time Chromium headless-shell download (full Chromium is about 281 MB) and a few seconds per page type.
     Until then it stays optional. The alternative is to amend CLAUDE.md to say "browser checks at testing and
     review".
2. **Theme toggle?**
   - A toggle that persists across pages needs a small inline script in every page's `<head>`, which ends
     "zero JS" on static pages and needs a CSP hash later.
   - *Recommendation:* no toggle at launch; follow the operating-system setting. The CSS hook already exists
     if you want a toggle later.
3. **Typeface?**
   - *Recommendation:* Atkinson Hyperlegible Next (Braille Institute, designed for low vision): variable
     weight, latin plus latin-ext, upright only (34 KB for the latin file), no italic file. Browsers will
     synthesise italics, which our copy rarely uses.
   - The alternative is a system font stack: zero bytes, trivially "self-hosted", but less consistent.
4. **Is `digest_issues` private?**
   - *Recommendation:* private now. If M4 wants a public digest archive, that card flips it with a grant and a
     `TABLE_ACCESS` change.
5. **Which database does `just check` build against?**
   - *Recommendation:* the dev database (`justus`) through `WEB_DATABASE_URL`. The checks must pass on any
     content, and the dev database is what you browse in `web-dev`.
   - M2-05 decides whether full enumeration makes `check` too slow and adds a sampling knob if so.
   - Alternatives: the production stand-in (real but large) or the test database (deterministic but truncated
     by suites).
6. **A second TypeScript (6.0.3) in the lockfile, scoped to `packages/web`, until Astro's checker supports 7?**
   - *Recommendation:* yes (A1). The fallback is unchecked templates (A2).
