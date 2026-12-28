# M2-09 design: address lookup form and result page (v0.2, 2026-12-19)

Status: **approved at Gate 1 by Dakota on 2026-12-19, all six recommendations (§11); amended the same day (v0.2): `legislatorPath` now comes from M2-05's `site-routes.ts`, and the client-address dependency on M2-10 is made explicit (§6.1).** Card: `kanban/cards/M2-09-address-lookup.md`.
Page-card variant: this one note is both the research and the design. Depends on M2-04 (web scaffold) and
M1-14 (geocoder benchmark fallback). It does not depend on M2-05: the lookup reads through `@just-us/geo`.

## 0. Verified facts

Each fact was read in the installed code on 2026-12-11, unless it is marked otherwise. No live Census request was made.

| # | Fact | Where |
|---|---|---|
| F1 | Astro 7.4.14 and `@astrojs/node` 11.1.15 are installed. The built `dist/server/entry.mjs` exports `handler` and `startServer`. It starts by itself unless `ASTRO_NODE_AUTOSTART=disabled`. It listens on `HOST`/`PORT` from the environment. | `node_modules/@astrojs/node/dist/server.js`, `standalone.js` |
| F2 | Astro reads the client address once per request. It uses the **first** `X-Forwarded-For` value only when the `Host` (or forwarded host) validates against `security.allowedDomains`. Otherwise it uses the socket's `remoteAddress`. M2-04's config sets no `allowedDomains`, so today `Astro.clientAddress` is always the socket peer. | `node_modules/astro/dist/core/app/node.js` lines 61–67 |
| F3 | The `checkOrigin` check works as follows. `Sec-Fetch-Site: same-origin` or `none` passes. Without that header, the `Origin` is compared with the request URL's origin. Without `allowedDomains`, that origin falls back to `localhost:<port>`. So behind a proxy, a browser that omits `Sec-Fetch-Site` gets a plain-text 403. The rejection page is Astro's own plain text, not our HTML. | `node_modules/astro/dist/core/app/origin-check.js`, `node.js` Amended 2026-12-28 (M2-30): `allowedDomains` alone is not enough. Under `Referrer-Policy: no-referrer` a browser sends `Origin: null` on form POSTs, even same-origin, so a browser without `Sec-Fetch-Site` (Safari before 16.4) got the 403 from our own form. The site now sends `same-origin`: our form's POST carries the real `Origin`, and other sites still get no referrer. |
| F4 | The node adapter writes `req.url` (path **and query**) to the console in two cases: when it cannot build the request, and for an unhandled rejection or render error inside a request. | `serve-app.js` lines 33, 107, 161 |
| F5 | `bodySizeLimit` defaults to 1 GiB. A larger body throws when the body is consumed. | `@astrojs/node/dist/types.d.ts`, `index.js:62` |
| F6 | Under the Container API, `clientAddress` is `""`. | `astro/dist/container/index.js:332` |
| F7 | Today's build emits the Vue renderer as `dist/client/_astro/client.BAL544K1.js`, 74,394 bytes raw. Rolldown output is minified: imports look like `import{a as b}from"./x.js"`, and string literals use backticks. `check-page-weight.ts`'s `STATIC_IMPORT` regex needs whitespace before `from`, so it misses minified named imports. It also reads only `<script type=module src>`, and the link audit reads only `href`/`src`. So `<astro-island component-url renderer-url before-hydration-url>` escapes both (the card's 2026-12-08 log line). | `packages/web/dist/client` (local build), `scripts/check-page-weight.ts`, `scripts/audit-dist.ts` |
| F8 | The Census host policy is 2 req/s with a burst of 2, 10 s per attempt and 2 attempts. The query string is never logged and body previews are withheld. A lookup makes at most 3 requests. The worst case is about 63 s before a throw. M1-14 §6 asks M2 to wrap the lookup in an `AbortSignal` deadline. | `packages/shared/src/http/host-policy.ts`, `docs/design/M1-14-geocoder-benchmark-fallback.md` §6 |
| F9 | `lookupLegislatorsForAddress({ http, db, clock }, AddressInput, { signal })` returns `Result<AddressLookup, ResolutionMiss>`. The miss kinds are `no-match`, `ambiguous`, `outside-indiana`, `layer-missing` and `placeholder-district`. It throws `GEO_CENSUS_CONTRACT_VIOLATION` (layer-name, CDSESSN and GEOID assertions), `GEO_DISTRICT_REFERENCE`, and the shared HTTP errors. A miss never touches the database. | `packages/geo/src/lookup/lookup-legislators.ts`, `errors.ts` |
| F10 | The approved no-match wording (gate 1 of M1-14, 2026-10-03) lives only inside `renderMissText` in `packages/geo/src/command/render-lookup-report.ts`, which is not exported. The geo privacy helpers (`findForbiddenFragments`, `findLocationLogKeys`, the fixture addresses, `statehouseGapRoutes`) live in `packages/geo/src/testing/`, which is not exported either. `@just-us/db` already has a `./testing` subpath export to copy. | the files named |
| F11 | Legislator slugs come from names and are unique across both levels. They never change once assigned (`packages/ingest/src/indiana/map/assign-slugs.ts`; schema.md: "Internal ids never appear in URLs; `slug` does"). Samples from the dev database: `andre-carson`, `jim-banks`, `erin-houchin`. There are 11 federal and 151 state rows. `CurrentLegislator.slug` is already part of the lookup result. | dev db `justus`, `assemble-legislator-lookup.ts` |
| F12 | `takeToken(state, policy, now)` in `@just-us/shared` is a pure token bucket that returns `{ state, waitMs }`. `perMinute(n, burst)` builds a policy. | `packages/shared/src/http/token-bucket.ts` |
| F13 | Caddy (**from Caddy's `reverse_proxy` docs, recalled, not fetched today**): it sets `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host`. From a client that is not in `trusted_proxies` (none by default), it **replaces** any incoming `X-Forwarded-For` with the peer IP (since v2.5), so the first value is the real client. Caddy writes no access log unless a `log` directive is present. `docs/research/deployment-ec2.md` does not cover headers. **M2-10 is researching this now and owns it** (§6.1). | the M2-02 research does not cover it |

## 1. Context and scope

The card delivers the one interactive page of the slice:

1. **`GET /lookup`** is a static (prerendered) page. It holds a form that works as plain HTML, enhanced by a Vue island.
2. **`POST /lookup/results`** is an on-demand route (`prerender = false`). It parses the form, then rate-limits per
   client and caps concurrency globally. It calls `@just-us/geo` (Current, then the M1-14 fallback), under a
   deadline. It renders a complete HTML page:
   - the matched address and the address list it matched in;
   - a notice when the Census changed the ZIP code;
   - the five legislators, linked to M2-06's pages.

   Misses and failures get their own pages: the approved no-match guidance, 429, busy, Census-down, and error.
3. **The privacy rules at the HTTP layer:**
   - the address travels only in a POST body;
   - nothing reads or echoes a query string;
   - no redirect carries input;
   - nothing is cached;
   - the one log line per request holds a closed vocabulary.

   The `packages/geo` privacy scans run against the captured stdout and stderr of a real built server.
4. **The toolchain follow-up from M2-04's review:** the weight script and the dist audit learn to count and check
   `<astro-island>` assets.

**Non-goals.**
- Subscribing (M4). Persisting anything (no table, no counts).
- Recent activity per legislator (that is M2-06's page).
- A JSON API, and client-side rendering of results.
- Caddy, TLS, `allowedDomains` with the real hostname, and CSP headers. These belong to M2-10; §7.3 lists what M2-10
  must set.
- Moving the browser checks into `check`. That happens from M2-06, as decided on M2-04's Q1.

### Schema changes

None. The route reads `districts`, `legislators` and `terms` through the existing read-only role (`justus_web`), and
writes nothing.

## 2. Module layout

The layering is client → mapper → loader → command, adapted to the web: services (edge) → a pure classifier and
view-model mappers → templates (pure) → route (thin).

```
packages/web/
  astro.config.ts                                  Δ node adapter bodySizeLimit (16 KiB)
  astro.lookup-fixture.config.ts                   NEW test-only build config: production config + Vite alias swapping lookup-services for the fixture one
  src/pages/lookup.astro                           NEW static form page (prerendered), hydrates the form island client:idle
  src/pages/lookup/results.astro                   NEW prerender=false; ~20 lines: services → handleLookupRequest → status/headers → view
  src/components/lookup/lookup-form.vue            NEW the form; server-rendered as complete no-JS HTML; enhances when hydrated
  src/components/lookup/lookup-form-validation.ts  NEW pure: the island's client-side checks (mirror of parseAddressInput's limits)
  src/components/lookup/lookup-resolved.astro      NEW the result: confirmation, address list, ZIP notice, legislators by level
  src/components/lookup/lookup-miss.astro          NEW no-match guidance and the other miss kinds, then the form again
  src/components/lookup/lookup-problem.astro       NEW invalid input, 413/415, 429, busy, Census unavailable, error: message plus next step
  src/server/lookup/lookup-paths.ts                NEW LOOKUP_FORM_PATH, LOOKUP_RESULTS_PATH (legislatorPath and isPageTypeBuilt are imported from M2-05's src/server/site-routes.ts)
  src/server/lookup/lookup-settings.ts             NEW the reviewed constants (§7.2)
  src/server/lookup/lookup-form-schema.ts          NEW zod boundary for the form body; field name constant
  src/server/lookup/client-network.ts              NEW pure: clientAddress → network string (IPv4 /32, IPv6 /64, mapped v4 unwrapped)
  src/server/lookup/client-rate-limiter.ts         NEW in-memory token buckets keyed by HMAC(network), TTL sweep, size cap
  src/server/lookup/concurrency-gate.ts            NEW global in-flight cap (try-enter, release)
  src/server/lookup/lookup-outcome.ts              NEW LookupOutcome union; pure classifyLookupFailure(error, clientGone)
  src/server/lookup/lookup-response.ts             NEW pure: outcome → { status, headers, page | redirect }
  src/server/lookup/lookup-view-model.ts           NEW pure: outcome → template props (seat labels, links, notices)
  src/server/lookup/lookup-copy.ts                 NEW every resident-facing sentence the route writes (one file to review)
  src/server/lookup/lookup-log.ts                  NEW the one log line: closed-vocabulary record + writer
  src/server/lookup/handle-lookup-request.ts       NEW the orchestration (injected services; the only side effects)
  src/server/lookup/lookup-services.ts             NEW LookupServices; getLookupServices() memoised from env (http, db, logger, limiter, gate)
  src/server/server-database.ts                    NEW getServerDatabase(): request-time sibling of getBuildDatabase (same role assertion)
  src/testing/fixture-lookup-services.ts           NEW test-only getLookupServices: Census replay by scenario, test DB, pino to stdout
  src/layouts/base-layout.astro                    Δ `freshness` optional (on-demand problem pages omit the footer line); `robots` prop
  src/components/site-header.astro                 Δ nav link "Find your legislators" → /lookup
  src/server/page-types.ts                         Δ `lookup` row (static form page; budget below)
  scripts/island-assets.ts                         NEW pure: a page's script and island module URLs, and their transitive import closure
  scripts/check-page-weight.ts                     Δ counts island assets through island-assets.ts; fixed import regex
  scripts/audit-dist.ts                            Δ island URLs must resolve; on JS pages, no third-party script URL anywhere
  scripts/a11y-browser.ts                          Δ on-demand lookup states via the fixture build, with JS on and off
packages/geo/
  src/lookup/no-match-guidance.ts                  NEW the approved no-match wording as data; render-lookup-report.ts renders it (byte-identical)
  src/lookup/zip-correction.ts                     NEW pure: typed ZIP vs matched ZIP → a vocabulary word (a new, audited reveal site)
  src/testing/index.ts                             NEW barrel for `@just-us/geo/testing`
  package.json                                     Δ exports "./testing" (same shape as @just-us/db)
  src/index.ts                                     Δ exports the guidance and zip-correction
  src/location-data-audit.acceptance.test.ts       Δ reveal allow-list gains lookup/zip-correction.ts
```

**Import rules.** These extend M2-04's and are enforced by the audits in §8.
- `lookup-form.vue` imports only `vue`, `@/components/ui/*` and `./lookup-form-validation`. Never `@just-us/*`.
- Only `results.astro` imports `@/server/lookup/*`.
- Only `fixture-lookup-services.ts` imports `@just-us/geo/testing`.

## 3. Public interfaces

### 3.1 Paths (`src/server/lookup/lookup-paths.ts`, plus M2-05's `site-routes.ts`)

```ts
// src/server/lookup/lookup-paths.ts (this card)
export const LOOKUP_FORM_PATH = '/lookup' as const;
export const LOOKUP_RESULTS_PATH = '/lookup/results' as const;

// src/server/site-routes.ts. Built by M2-05 (M2-05 design §3.5 and §12.4); imported here, not redefined.
/** '/legislators/todd-young'. Throws WebRouteKeyInvalidError (WEB_ROUTE_KEY_INVALID) outside SLUG_PATTERN_SOURCE. */
export function legislatorPath(slug: string): `/legislators/${string}`;
/** True when PAGE_TYPES has a row for the type (link gating for any merge order). */
export function isPageTypeBuilt(pageType: LinkablePageType): boolean;
```

**Signature as checked in M2-05's note.** For legislators, the "key" is the slug string itself, `legislators.slug`.
`CurrentLegislator.slug` from the geo lookup is passed unchanged. Bills and votes take structured keys
(`BillRouteKey`, `VoteRouteKey`), but this card links only legislators. M2-05 §12.4 adopts the return type
`` `/legislators/${string}` `` and so settles Q5. The rule is `/legislators/<slug>` for both levels, never bioguide.

**Link gating.** `toLookupPageView` emits `href` only when `isPageTypeBuilt('legislator')` is true; otherwise the name
renders as plain text. So M2-09 is correct in any merge order, although the approved order is M2-06 first (Q5).
`legislatorPath` throws on a slug that breaks the pattern. That throw happens inside `handleLookupRequest`'s try block,
is classified `failed` (500) and is logged once with `err`. The error names the slug and never the address.

### 3.2 Form boundary (`lookup-form-schema.ts`)

```ts
export const LOOKUP_ADDRESS_FIELD = 'address' as const;
/** Generous cap on what is read from the body before parseAddressInput applies the Census's 100. */
export const LOOKUP_FORM_FIELD_MAX_CHARACTERS = 1_000;

export const lookupFormSchema = z.object({
  [LOOKUP_ADDRESS_FIELD]: z.string().max(LOOKUP_FORM_FIELD_MAX_CHARACTERS),
});

/** FormData → raw address, or a typed problem. A missing field reads as "empty"; a File entry or an over-long field
 *  is "malformed". Never returns or logs zod issues, which could quote the input. */
export type LookupFormParse =
  | { readonly kind: 'parsed'; readonly rawAddress: string }
  | { readonly kind: 'malformed' };
export function parseLookupForm(formData: FormData): LookupFormParse;
```

### 3.3 Rate limiting and concurrency

```ts
// client-network.ts
/** Pure. '203.0.113.9' → '203.0.113.9'; '::ffff:203.0.113.9' → '203.0.113.9';
 *  '2001:db8:1:2:3:4:5:6' → '2001:0db8:0001:0002::/64' (one household usually holds a /64). Anything else, including
 *  '' (Container API, F6), → UNKNOWN_CLIENT_NETWORK, so all unknown clients share one strict bucket. */
export const UNKNOWN_CLIENT_NETWORK = 'unknown' as const;
export function toClientNetwork(clientAddress: string): string;

// client-rate-limiter.ts
export type RateLimitDecision =
  | { readonly kind: 'allowed' }
  | { readonly kind: 'limited'; readonly retryAfterSeconds: number };

export interface ClientRateLimiter {
  /** Takes one token for the client's network at `now`, or refuses without taking one. */
  readonly take: (clientAddress: string, now: number) => RateLimitDecision;
  /** Tracked networks (tests and the size-cap test only; never logged). */
  readonly size: () => number;
}

export interface ClientRateLimiterOptions {
  readonly policy: RateLimitPolicy;        // LOOKUP_SETTINGS.perClientRateLimit
  readonly maxTrackedClients: number;      // LOOKUP_SETTINGS.maxTrackedClients
  /** Default crypto.randomBytes(32): per-process HMAC key, never persisted, logged or exported. */
  readonly hmacKey?: Uint8Array;
}

/**
 * Map<HMAC-SHA256(key, toClientNetwork(address)) base64url, first 22 chars → TokenBucketState>. Rules:
 * - No IP or network string is stored.
 * - A refused take leaves the state unchanged.
 * - An entry is dropped once its bucket would be full again ((burst − tokens) / rate after updatedAt; at most
 *   10 minutes with the defaults). Entries are swept lazily on take.
 * - When the map is at maxTrackedClients after a sweep, the oldest entry (Map insertion order) is evicted.
 * - A restart forgets everything.
 */
export function createClientRateLimiter(options: ClientRateLimiterOptions): ClientRateLimiter;

// concurrency-gate.ts
export interface ConcurrencyGate {
  /** Returns a release function, or undefined when `maxInFlight` lookups are already running. */
  readonly tryEnter: () => (() => void) | undefined;
  readonly inFlight: () => number;
}
export function createConcurrencyGate(maxInFlight: number): ConcurrencyGate;
```

The decision uses `takeToken` from `@just-us/shared` (F12): `waitMs === 0` means allowed, and then the new state is
committed. Otherwise the request is limited with `retryAfterSeconds = ceil(waitMs / 1000)`, and the old state stays.

### 3.4 Outcomes, responses, views

```ts
// lookup-outcome.ts
export const LOOKUP_OUTCOME_KINDS = [
  'resolved',
  // ResolutionMiss kinds (geo):
  'no-match', 'ambiguous', 'outside-indiana', 'layer-missing', 'placeholder-district',
  // our own:
  'invalid-address', 'malformed-form', 'body-too-large', 'unsupported-content-type',
  'method-redirect', 'method-not-allowed', 'query-rejected', 'rate-limited', 'busy',
  'census-unavailable', 'census-contract-violation', 'district-reference', 'failed', 'client-gone',
] as const;
export type LookupOutcomeKind = (typeof LOOKUP_OUTCOME_KINDS)[number];

export type LookupOutcome =
  | {
      readonly kind: 'resolved';
      readonly lookup: AddressLookup;          // holds the MatchedAddress Secret
      readonly zipCheck: ZipCheck;             // from @just-us/geo (§3.6)
      readonly freshness: DataFreshness;
    }
  | { readonly kind: 'miss'; readonly miss: ResolutionMiss }
  | { readonly kind: 'invalid-address'; readonly reason: InvalidAddressReason }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number }
  | {
      readonly kind:
        | 'malformed-form' | 'body-too-large' | 'unsupported-content-type'
        | 'method-redirect' | 'method-not-allowed' | 'query-rejected' | 'busy';
    }
  | {
      readonly kind:
        | 'census-unavailable' | 'census-contract-violation' | 'district-reference' | 'failed' | 'client-gone';
      readonly error: unknown;
    };

/** Pure. A thrown value → the failure kind (§5). `clientGone` = the request's own signal aborted. */
export function classifyLookupFailure(
  error: unknown,
  clientGone: boolean,
): 'census-unavailable' | 'census-contract-violation' | 'district-reference' | 'failed' | 'client-gone';

// lookup-response.ts
export type LookupResponsePlan =
  | { readonly kind: 'redirect'; readonly status: 303; readonly location: typeof LOOKUP_FORM_PATH }
  | {
      readonly kind: 'page';
      readonly status: 200 | 405 | 413 | 415 | 422 | 429 | 500 | 502 | 503;
      readonly headers: Readonly<Record<string, string>>;   // always Cache-Control: no-store, X-Robots-Tag: noindex
      readonly view: LookupPageView;
    };
/** Pure, exhaustive over LookupOutcome (assertNever). */
export function planLookupResponse(outcome: LookupOutcome): LookupResponsePlan;

// lookup-view-model.ts
export type LookupPageView =
  | { readonly kind: 'resolved'; readonly title: string; readonly resolved: ResolvedView }
  | { readonly kind: 'miss'; readonly title: string; readonly miss: MissView }
  | { readonly kind: 'problem'; readonly title: string; readonly problem: ProblemView };

export interface ResolvedView {
  /** Still a Secret: revealed once, in lookup-resolved.astro, the only reveal site in packages/web. */
  readonly matchedAddress: MatchedAddress;
  readonly addressListSentence: string;            // copy per GeocoderBenchmark
  readonly fallbackNote: string | null;            // census2020 only
  readonly zipNotice: string | null;               // zipCheck === 'zip-changed' only
  readonly asOfSentence: string;                   // "Legislators serving on December 11, 2026."
  readonly groups: readonly [LegislatorGroupView, LegislatorGroupView];   // Congress, then General Assembly
  readonly freshness: DataFreshness;
}
export interface LegislatorGroupView {
  readonly heading: string;                        // "In Congress" | "In the Indiana General Assembly"
  readonly seats: readonly SeatView[];
}
export interface SeatView {
  readonly office: string;                         // "U.S. Representative" | "U.S. Senator" | "State Senator" | "State Representative"
  readonly districtName: string;                   // districts.name
  /** Empty = vacancy or not yet ingested: rendered as COPY.vacancy, never hidden. */
  readonly holders: readonly { readonly name: string; readonly party: string | null; readonly href: `/legislators/${string}` | null }[];  // null while the legislator page type is not built
}
export interface MissView {
  readonly kind: ResolutionMiss['kind'];
  readonly paragraphs: readonly string[];
  readonly steps: readonly string[];               // no-match: the two numbered steps; otherwise empty
  readonly closing: string | null;                 // no-match: "PO boxes do not match; use the street address."
  readonly fallbackNote: string | null;
}
export interface ProblemView {
  readonly kind: Exclude<LookupOutcomeKind, 'resolved' | ResolutionMiss['kind'] | 'method-redirect' | 'query-rejected'>;
  readonly paragraphs: readonly string[];
  /** Invalid input only: the form is shown again with this field error and an error summary. */
  readonly fieldError: { readonly reason: InvalidAddressReason; readonly message: string } | null;
}
export function toLookupPageView(outcome: LookupOutcome, asOf: { readonly now: number }): LookupPageView;
```

### 3.5 Services and the handler

```ts
// lookup-services.ts
export interface LookupServices {
  readonly http: HttpClient;                                  // one per process (M1-03 rule 1)
  readonly database: () => Promise<DatabaseExecutor>;         // getServerDatabase
  readonly clock: Pick<Clock, 'now'>;
  readonly logger: Logger;                                    // createLogger({ bindings: { component: 'web-lookup' } })
  readonly rateLimiter: ClientRateLimiter;
  readonly concurrencyGate: ConcurrencyGate;
  readonly deadlineMs: number;
}
/** Memoised per server process; created on the first on-demand request (never at build). */
export function getLookupServices(): LookupServices;

// handle-lookup-request.ts
export interface LookupRequestInput {
  readonly request: Request;          // Astro.request (its signal aborts when the client disconnects)
  readonly clientAddress: string;     // Astro.clientAddress (F2)
}
/** Never throws: every failure becomes an outcome. Writes exactly one log line. */
export async function handleLookupRequest(
  services: LookupServices,
  input: LookupRequestInput,
): Promise<LookupResponsePlan>;
```

`results.astro` contains only wiring:

```astro
---
export const prerender = false;
import { getLookupServices } from '@/server/lookup/lookup-services';
import { handleLookupRequest } from '@/server/lookup/handle-lookup-request';
// …templates
const plan = await handleLookupRequest(getLookupServices(), { request: Astro.request, clientAddress: Astro.clientAddress });
if (plan.kind === 'redirect') return Astro.redirect(plan.location, plan.status);
Astro.response.status = plan.status;
for (const [name, value] of Object.entries(plan.headers)) Astro.response.headers.set(name, value);
---
<BaseLayout …>{/* one of LookupResolved | LookupMiss | LookupProblem by plan.view.kind */}</BaseLayout>
```

The test build replaces `@/server/lookup/lookup-services` by alias with `src/testing/fixture-lookup-services.ts`, which
exports the same `getLookupServices`. Production code has no test seam (§8.3).

### 3.6 `@just-us/geo` additions

```ts
// lookup/no-match-guidance.ts. The approved wording (M1-14 §3.8), as data. The CLI's noMatchText is rebuilt from it
// and its existing exact-text tests stay green unchanged.
export interface NoMatchGuidance {
  readonly searched: string;          // "The Census Geocoder found no match for that address in its current or 2020 Census address lists."
  readonly lead: string;              // "Two things usually help:"
  readonly steps: readonly [string, string];   // step 2 as one sentence: the CLI's line-wrapped text, joined
  readonly closing: string;           // "PO boxes do not match; use the street address."
}
export function describeNoMatchGuidance(benchmarksTried: BenchmarksTried): NoMatchGuidance;

// lookup/zip-correction.ts. Pure. Compares the ZIP the resident typed (the last 5-digit group, ZIP+4 allowed) with the
// matched address's ZIP. Reveals both Secrets locally; returns only a vocabulary word, so nothing location-shaped leaves.
export const ZIP_CHECKS = ['zip-changed', 'zip-unchanged', 'no-zip-entered', 'no-zip-in-match'] as const;
export type ZipCheck = (typeof ZIP_CHECKS)[number];
export function checkZipCorrection(typed: AddressInput, matched: MatchedAddress): ZipCheck;
```

`@just-us/geo/testing` re-exports these, for the web's tests:
- the fixture addresses and `GEOCODER_FIXTURE_DIRECTORY`;
- `loadCascadeRecordings` and `statehouseGapRoutes`;
- `findForbiddenFragments`, `findLocationLogKeys` and `LOG_KEYS_ALLOWED_DESPITE_PATTERN`;
- `STATEHOUSE_ADDRESS_FRAGMENTS`, `LOCATION_REQUEST_FRAGMENTS` and `pointLeakFragments`;
- `insertStatehouseRoster`, plus `respondJson`, `failWithNetworkError` and `hangUntilAborted`.

### 3.7 Toolchain (`scripts/island-assets.ts`)

```ts
/** Same-origin module URLs a page makes the browser load: <script type=module src>, and every <astro-island>'s
 *  component-url, renderer-url and before-hydration-url. Pure over the parsed document. */
export function listPageModuleUrls(document: Document): readonly string[];

/** Transitive closure over static imports (`import…from"x"`, `import"x"`, `export…from"x"`, minified or not) and
 *  literal dynamic imports (`import("x")`, `import(\`x\`)`), resolved against each file, deduplicated. A specifier that
 *  resolves to no file is reported (the audit fails on it), never silently dropped. */
export function collectModuleClosure(site: BuiltSite, entryPaths: readonly string[]): {
  readonly files: readonly string[];
  readonly unresolved: readonly { readonly from: string; readonly specifier: string }[];
};
```

The page-type row:

```ts
lookup: { builtPathPattern: /^lookup\/index\.html$/, javaScriptAllowed: true,
          documentBudgetKibibytes: 90, fontBudgetKibibytes: 40 },
```

The on-demand result states are measured against the same `lookup` definition in the route integration test (§8),
because they never exist in `dist/client`.

## 4. Data flow

### 4.1 `GET /lookup` (static)

1. The page is built once, like every static page. Its contents:
   - the `h1` "Find your legislators";
   - one sentence on what happens: "We send your address to the U.S. Census Bureau to find your districts. We do not
     save it.";
   - `<LookupForm client:idle />`.
2. Astro server-renders the Vue component into complete HTML. The output is a
   `<form method="post" action="/lookup/results">` with:
   - a visible `<label for="address">Your street address, city, and ZIP code</label>`;
   - a hint `<p id="address-hint">For example: 200 W Washington St, Indianapolis, IN 46204</p>`;
   - `<input id="address" name="address" type="text" autocomplete="street-address" aria-describedby="address-hint" required>`;
   - a submit button "Find my legislators", at least 44 px tall (M2-04's `min-h-11`).

   With JavaScript off, this is the whole experience. The `required` attribute gives native validation; the server
   validates again.
3. With JavaScript on, the island hydrates when the browser is idle. It adds three things:
   - **Inline validation on submit:** `lookup-form-validation.ts` checks the same rules as `parseAddressInput`, empty
     or over 100 characters after whitespace collapsing. On failure it prevents submission, sets
     `aria-invalid="true"`, adds `address-error` to `aria-describedby`, renders the error summary above the form and
     moves focus to it.
   - **A pending state on a valid submit:** the native submit proceeds (no `fetch`). The button gets
     `aria-disabled="true"` and keeps focus. A polite live region reads "Looking up your districts. This usually takes
     a few seconds." A second submit is ignored.
   - **A `pageshow` reset:** a page restored from the back-forward cache clears the pending state.

   The island's serialised props carry only `initialProblem` (`null | 'empty' | 'too-long'`), never input.

### 4.2 `POST /lookup/results` (main path)

`handleLookupRequest` runs these steps in order. Each early exit writes the log line and returns a plan.

1. **URL.**
   - If `new URL(request.url).search !== ''`, the outcome is `query-rejected`: 303 to `/lookup`. The body is not
     read, and the query is neither read further nor logged.
   - Then method: GET or HEAD gives `method-redirect` (303 `/lookup`). Any other non-POST method gives `method-not-allowed` (405) with
     `Allow: POST`.
2. **Content type.** It must be `application/x-www-form-urlencoded` or `multipart/form-data`. Otherwise the outcome
   is `unsupported-content-type` (415).
3. **Body.**
   - `await request.formData()` runs inside try/catch. The adapter's `bodySizeLimit` (16 KiB, F5) throws past the
     limit; that becomes `body-too-large` (413).
   - `parseLookupForm` produces `malformed-form` (422, with the form) when the field is a File or longer than 1,000
     characters.
4. **Address.** `parseAddressInput(raw)` (geo) produces `invalid-address` with `empty` or `too-long` (422, form,
   field error and error summary). The raw string goes out of scope here; only the `AddressInput` Secret continues.
   Invalid input costs no rate-limit token, because it never reaches the Census.
5. **Per-client rate limit.** `rateLimiter.take(clientAddress, clock.now())` gives `rate-limited` (429 with
   `Retry-After`).
6. **Global concurrency.** `concurrencyGate.tryEnter()` gives `busy` (503, `Retry-After: 30`). The rate-limit token
   is not refunded. Retrying during overload is what the limit exists to slow down.
7. **Lookup.**
   - `signal = AbortSignal.any([request.signal, AbortSignal.timeout(deadlineMs)])`.
   - Then `lookupLegislatorsForAddress({ http, db: await database(), clock }, address, { signal })`.
   - The Census sees one to three requests (F8). The HTTP client's host bucket keeps the whole process at 2 req/s
     or less, whatever the traffic.
   - The gate is released in `finally`.
8. **Result.**
   - `ok`: `checkZipCorrection(address, resolution.matchedAddress)`, then `readDataFreshness(db)`, giving
     `resolved` (200).
   - `err(miss)`: `miss` (200; a miss is a valid answer to a valid form, with the guidance and the form again).
   - **Thrown:** `classifyLookupFailure(error, request.signal.aborted)` (§5).
9. **Plan.** `planLookupResponse(outcome)` produces the status, headers and view.
   - Every page plan carries `Cache-Control: no-store` and `X-Robots-Tag: noindex`, and the layout adds
     `<meta name="robots" content="noindex">`.
   - 429 and 503 plans carry `Retry-After`.
10. **Log.** One line at `info`, or at `warn` for `layer-missing`, or at `error` for the contract, reference and
    `failed` kinds. Its fields:

    ```json
    {"component":"web-lookup","msg":"address lookup request finished","outcome":"resolved","benchmark":"current",
     "districtCodes":["IN-CD-07","IN-US-SEN","IN-SD-46","IN-HD-97"],"legislatorCount":5,"rosterComplete":true,
     "httpStatus":200,"durationMs":412}
    ```

    - Misses spread their log-safe fields, as the CLI does (`benchmark` or `benchmarksTried`, `seat`, `matchCount`).
    - Failures add `err`. Geo and HTTP errors are address-free by construction, and the shared redaction hook is the
      safety net.
    - **Never logged:** the address, the matched address, the client address or its hash, the user agent, the
      ZIP-check word, the URL query, or any request header.
11. **Render.** The page renders the view.
    - Only `lookup-resolved.astro` calls `matchedAddress.reveal()`. The matched address appears exactly once on the
      page.
    - The resolved page links each legislator to `legislatorPath(slug)` from M2-05's `site-routes.ts` (gated by `isPageTypeBuilt('legislator')`), and offers "Look up another address", a link
      to `/lookup`. The resolved page has no island and no script.

### 4.3 The 2020 fallback path

Nothing changes in the route. On a Current no-match, geo itself runs R2 (Census2020 locations) and R3 (Current
geographies at the point). The outcome carries `benchmark: 'census2020'`.

The page then names the list: "The Census Bureau's current address list did not include this address, so we found it
in its 2020 Census address list. Your districts come from the current district maps."

A miss after a 2020 match gets one extra line: "This match came from the 2020 Census address list."

### 4.4 Incremental or `--since`

Not applicable. A lookup is a stateless read. Repeating it is a new Census call (nothing is cached, by AC 1), subject
to the rate limit.

## 5. Error taxonomy

The rule is M1-07's: when the resident can act, the outcome is a typed result rendered as a page. When only an
operator can act, the error is a thrown error, caught at the route's edge, classified, logged once with `err`, and
rendered as a page.

**The route never lets an error escape.** If one did, F4 would print `req.url` and the error to the console, outside
pino and its redaction hook.

| Situation | Model | Outcome kind | HTTP | Page |
|---|---|---|---|---|
| Query string on `/lookup/results` | early exit | `query-rejected` | 303 → `/lookup` | the form |
| GET or HEAD | early exit | `method-redirect` | 303 → `/lookup` | the form |
| PUT, DELETE, … | early exit | `method-not-allowed` | 405 `Allow: POST` | "This page only accepts the lookup form." with a link |
| Wrong content type | typed | `unsupported-content-type` | 415 | same sentence with a link |
| Body over 16 KiB | `formData()` throw, classified locally | `body-too-large` | 413 | same sentence with a link |
| Field missing or a File, or over 1,000 characters | typed | `malformed-form` / `invalid-address` (`empty`) | 422 | form with field error |
| Empty or over 100 characters | typed (`InvalidAddressInput`) | `invalid-address` | 422 | form with field error and error summary; title starts "Error:" |
| Per-client bucket empty | typed | `rate-limited` | 429, `Retry-After` | §6 copy |
| In-flight cap reached | typed | `busy` | 503, `Retry-After: 30` | "Many people are looking up addresses right now. Please try again in a minute." |
| `no-match`, `ambiguous`, `outside-indiana`, `placeholder-district` | typed (`ResolutionMiss`) | the miss kind | 200 | miss copy, then the form |
| `layer-missing` | typed (`ResolutionMiss`), logged at `warn` | `layer-missing` | 200 | "The Census did not return your {seat description}, so we cannot find your legislators right now. Please try again later." |
| `HTTP_RETRY_EXHAUSTED`, `HTTP_HOST_PAUSED`, `HTTP_UNEXPECTED_MISS`, `HTTP_STATUS` with status ≥ 500, or `HTTP_ABORTED` from the deadline | thrown → classified | `census-unavailable` | 503, `Retry-After: 120` | Census-down copy |
| `HTTP_ABORTED` because the client disconnected (`request.signal.aborted`) | thrown → classified | `client-gone` | 503 (nobody reads it) | Census-down copy |
| `GEO_CENSUS_CONTRACT_VIOLATION` (layer names, CDSESSN, GEOID), `HTTP_SCHEMA_MISMATCH` | thrown → classified, `error` | `census-contract-violation` | 502 | error copy |
| `GEO_DISTRICT_REFERENCE` | thrown → classified, `error` | `district-reference` | 500 | error copy |
| `HTTP_STATUS` below 500, database errors, `WEB_DATABASE_*`, anything else | thrown → classified, `error` | `failed` | 500 | error copy |
| Cross-site POST without `Sec-Fetch-Site` (F3) | Astro's `checkOrigin`, before our code | n/a | 403 plain text | Astro's text. Accepted: with `allowedDomains` set and `Referrer-Policy: same-origin` (M2-30), our own form no longer triggers it; posts from other sites or opaque origins do. |

**Copy** (in `lookup-copy.ts`; plain language, neutral, no blame):
- **Census unavailable:** "We could not reach the U.S. Census Bureau's address service, which we use to find your
  districts. This is usually temporary. Please try again in a few minutes. Your address was not saved."
- **Error:** "Something went wrong on our side, and we could not look up your districts. The problem has been
  recorded. Please try again later. Your address was not saved."
- **Ambiguous:** "The Census found {n} places that match that address. Add the city and ZIP code so it matches only
  one."
- **Outside Indiana:** "That address is outside Indiana. This site covers Indiana only."
- **Placeholder district:** "The Census places that address outside every {seat description}. This can happen for a
  location on water or at the edge of a map. Check the address and try again."
- **Empty:** "Enter your street address, city, and ZIP code."
- **Too long:** "That address is longer than 100 characters, the most the Census accepts. Try leaving out an apartment
  or suite number."
- **No match:** the approved M1-14 text, verbatim, from `describeNoMatchGuidance`. Its two steps are rendered as an
  `<ol>`.

**No new error classes.** Everything the route throws already has a code. The outcome kinds are data, not exceptions.
`WEB_ERROR_CODES` is unchanged.

## 6. Idempotency, rate limits, and retries

- **Idempotent by construction.** No writes, no cache and no files. The only mutable state is the in-memory limiter
  map and the gate counter, both at the edge in `lookup-services.ts`. A re-POST is a new lookup.
- **Per-client limit (fairness)** is `perMinute(1, 10)`: ten lookups at once, then one more per minute, per IPv4
  address or IPv6 /64.
  - A resident fixing a typo or trying a neighbour's number has room.
  - One script cannot take the Census capacity from everyone.
  - Shared connections (libraries, campuses, carrier NAT) share a bucket. The 429 copy says so.
- **Global protection of the Census:**
  - `maxConcurrentLookups = 8` in flight.
  - The shared HTTP client's host bucket (2 req/s) underneath, which already serialises every Census request of the
    process.
  - At 8 in flight and up to 3 requests each, the queue is at most 24 tokens, about 12 s, which fits inside the
    15 s deadline. Beyond 8, a visitor gets "busy" at once rather than a slow page.
- **Deadline.** It is 15 s, through `AbortSignal.timeout`. Without it, the worst case is about 63 s (F8). Geo already
  retries once per request (host policy). The route adds no retries of its own.
- **No IP is stored.** Keys are 128-bit truncations of HMAC-SHA256 under a random per-process key. They live only in
  memory, for at most 10 minutes after the client's last request. A restart forgets them. They are never logged or
  exported, and are not even shown in a metric.
- **The 429 page.** Title "Too many lookups". Body: "You have looked up many addresses in a short time. To keep this
  service working for everyone, please wait {about a minute | N minutes} and try again. If you share an internet
  connection, such as at a library, other people's lookups count too." `Retry-After` is in seconds.
### 6.1 Dependency on M2-10: the client address behind the proxy

**The per-client limit is only per client if M2-10 delivers trusted-proxy handling.** The proxy-header behaviour
(F13) is being researched for M2-10 now. This card does not decide it, but its rate limiter depends on it:

- **What the limiter needs.** `Astro.clientAddress` must be the visitor's address, not the proxy's. Per F2, Astro reads
  the first `X-Forwarded-For` value only when the `Host` validates against `security.allowedDomains`. Otherwise it
  reads the socket peer, which behind Caddy is always `127.0.0.1`.
- **M2-10 deliverables.**
  - Set `security.allowedDomains` to the public host.
  - Keep Node on `127.0.0.1` only.
  - Configure the proxy so the first `X-Forwarded-For` value is the visitor and cannot be spoofed by the client. F13 is
    the expected Caddy behaviour; M2-10's research confirms it or replaces it.
  - If a CDN is added in front later, revisit the client key at that point.
- **Failure mode if it is missing.** Every visitor maps to one network, so everyone shares one bucket. After 10
  lookups site-wide, everyone gets 429 for a minute. That fails safe for the Census, but badly for residents.
  `getLookupServices` logs one `warn` line, with no address, on the first loopback client address when
  `NODE_ENV=production`: "every client shares one rate-limit bucket; set security.allowedDomains".
- **The test that catches a shared bucket** belongs to M2-10's staging checks, against the deployed stack. A runnable
  form:
  1. From two different source addresses, send 10 invalid-but-well-formed lookups each. Use the invented
     no-match fixture address `1 Nonexistent Fixture Way, Indianapolis, IN 46204` (public, never a resident's). Each
     is one or two Census calls.
  2. Expected: each source's 11th request gets 429, and the other source's first request still gets 200.
  3. Then send a request from source A with a spoofed `X-Forwarded-For: <B's address>`. It must count against A's
     bucket (429), not B's.
  4. A shared bucket shows up as a 429 for B before B's 11th request.

  Locally, `client-rate-limiter.test.ts` proves the per-network logic, and the route integration test (§8.1) proves
  that the bucket is keyed by `Astro.clientAddress`, which equals the socket peer when no `allowedDomains` is set.
  The proxy half can only be tested on the deployed stack.

## 7. Configuration

### 7.1 Environment

| Variable | Default | Notes |
|---|---|---|
| `WEB_DATABASE_URL` | as M2-04 | `getServerDatabase()`: same read-only role and assertion as the build. Pool of at most 4, no `allowExitOnIdle` (long-lived server). |
| `LOG_LEVEL` | `info` | pino to stdout, captured by journald |
| `HOST`, `PORT` | adapter defaults | M2-10 sets `HOST=127.0.0.1` (F1) |
| `NODE_ENV` | unset | `production` enables the loopback warning (§6) |

### 7.2 Code constants (`lookup-settings.ts`)

These are reviewed code, not configuration, for the same reason as `geocoder-constants.ts`.

```ts
export const LOOKUP_SETTINGS = {
  perClientRateLimit: perMinute(1, 10),
  maxTrackedClients: 10_000,
  maxConcurrentLookups: 8,
  deadlineMs: 15_000,
  busyRetryAfterSeconds: 30,
  censusUnavailableRetryAfterSeconds: 120,
  requestBodyLimitBytes: 16 * 1_024,   // also passed to node({ bodySizeLimit }) in astro.config.ts
} as const;
```

### 7.3 What M2-10 must set (handed off, not done here; see §6.1)

- `security.allowedDomains: [{ hostname: '<domain>', protocol: 'https' }]`. This is for the client address (F2) and
  for `checkOrigin` on browsers without `Sec-Fetch-Site` (F3).
- Node on `127.0.0.1` only.
- Caddy:
  - no `trusted_proxies`;
  - `Referrer-Policy: same-origin` on every response, errors included, never `no-referrer` (F3, M2-30). Same-origin requests then carry a `Referer`, which can hold a query someone typed into `/lookup`. Neither Caddy nor Node may log its path or query; M2-25 may keep the hostname only. The full security header set goes on every response through the `security_headers` snippet, which every `handle_errors` block must import, because the site block's copy never reaches an error response. The site CSP is added with `+Content-Security-Policy`, never set, because Astro sends its own hashed `script-src`/`style-src` header with on-demand pages and browsers enforce both.
  - **no access log** (an access log would store IPs and request URIs); *amended by M2-25 (2026-12-28): a filtered log that never holds the request object replaces this rule; see `docs/design/M2-25-page-view-counts-from-filtered-access-log.md`*;
  - optionally, `rewrite` stripping any query on `/lookup/results*` before proxying (defence in depth against F4).
- Run §6.1's shared-bucket test against staging: two sources each get their own 10 lookups, and a spoofed `X-Forwarded-For` lands in the sender's own bucket.

## 8. Test plan

### 8.1 Acceptance criteria → tests

| AC | Test | Kind | File |
|---|---|---|---|
| 1 Address never in URL, log, cache key or error; geo scans pass on the server's logs | **Built server, real HTTP.** `astro build --config astro.lookup-fixture.config.ts` into `.integration-builds/`, then start `node dist/server/entry.mjs` (child process, `HOST=127.0.0.1`, free `PORT`) once per scenario: `normal`, `current-gap`, `census-down`, `census-slow`. POST each fixture input: four buildings, the invented no-match, the Statehouse via the fallback, empty, 101 characters. Capture the child's **entire** stdout and stderr. Assertions: `findForbiddenFragments` over the fixture inputs, matched addresses, `STATEHOUSE_ADDRESS_FRAGMENTS`, `LOCATION_REQUEST_FRAGMENTS` and `pointLeakFragments` is empty; `findLocationLogKeys` over parsed lines is empty; exactly one `address lookup request finished` line per request, with the expected `outcome`; no `Location` header other than exactly `/lookup`; every page has `Cache-Control: no-store`; a POST to `/lookup/results?address=<Statehouse>` gives 303 `/lookup` and the fragment appears nowhere in the captured output | integration | `src/lookup-route.integration.test.ts` |
| 1 | Every outcome kind through `handleLookupRequest` with injected services: misses use an untouchable database, failures a failing or hanging fetch, resolved the test database (integration). Captured pino lines are scanned as above. The log record's key set is a subset of the allowed keys for every kind. The response plan never contains input | unit + integration | `src/server/lookup/handle-lookup-request.test.ts`, `.integration.test.ts` |
| 1 | Static audit of `packages/web/src`: `.reveal()` occurs only in `lookup-resolved.astro`; logger calls only in `lookup-log.ts`; no template has `method="get"` (case-insensitive); nothing reads `url.search` or `searchParams` except `handle-lookup-request.ts`'s emptiness check; no `Cache-Control` other than `no-store`. Plus the geo audit's allow-list update for `zip-correction.ts` | unit | `src/server/lookup/lookup-privacy-audit.test.ts`, `packages/geo/src/location-data-audit.acceptance.test.ts` |
| 1 | The limiter's map keys never contain the client address or network, for v4, mapped v4 and v6 inputs; two limiters (two keys) hash one address differently | unit | `client-rate-limiter.test.ts` |
| 2 Rate limited per client | Under fake time: 10 allowed, the 11th `limited` with `retryAfterSeconds: 60`; one more after 60 s; separate networks are independent; one /64 shares a bucket; `::ffff:` maps to v4; `''` → `unknown`; a refusal does not change state; sweep after refill to full; the cap evicts the oldest | unit | `client-network.test.ts`, `client-rate-limiter.test.ts` |
| 2 | The gate allows 8 and refuses the 9th; release frees a slot; release is idempotent | unit | `concurrency-gate.test.ts` |
| 2 | Through the handler: the 11th POST gives 429 with `Retry-After: 60` and the 429 copy; invalid input consumes no token; `busy` gives 503 with `Retry-After: 30`. Through the built server: 11 POSTs from one client, the 11th is 429 | unit + integration | as above |
| 2 No-match shows the approved guidance | `describeNoMatchGuidance(['current','census2020'])` equals M1-14 §3.8 sentence by sentence; the CLI's existing exact-text tests pass unchanged. The rendered `lookup-miss.astro` contains each sentence verbatim and the two steps as `<ol><li>`. Through the built server, the invented no-match input gives 200 with the guidance and the form | unit + integration | `packages/geo/src/lookup/no-match-guidance.test.ts`, `src/components/lookup/lookup-miss.a11y.test.ts`, route integration |
| 3 Complete HTML with no JavaScript; the form works without scripts | The built `lookup/index.html` contains a `form[method=post][action="/lookup/results"]` with a labelled `input[name=address]` and a submit button, with nothing depending on script. The route test POSTs plain `application/x-www-form-urlencoded` (what a no-JS browser sends) and gets complete pages. The resolved page has zero `<script>` and no `<astro-island>`. `a11y-browser` submits the form in Chromium with `javaScriptEnabled: false` and reads the result | dist audit + integration + browser | `scripts/audit-dist.ts`, route integration, `scripts/a11y-browser.ts` |
| 4 WCAG 2.2 AA | axe in jsdom (M2-04 helper) over every view state: resolved current, resolved 2020 with the ZIP notice, resolved with a vacancy, each miss kind, invalid empty and too-long, 413, 415, 429, busy, Census down, error. Structural checks: one `h1`; the error summary has `tabindex="-1"`, `autofocus` and links to `#address`; the input has `aria-invalid` and `aria-describedby="address-hint address-error"`; the title starts "Error:" on 422; the resolved page has an `h2` per level and a list per group | unit (web) | `src/components/lookup/*.a11y.test.ts` |
| 4 | Browser checks: full axe with contrast and target size, 320 px reflow, and reduced motion (the pending indicator has no animation under `reduce`) over `/lookup` and over each on-demand state served by the fixture build. With JS on: an empty submit moves focus to the error summary, and a valid submit announces the pending text | browser (`just a11y-browser`; in `check` from M2-06) | `scripts/a11y-browser.ts` |
| 4 Data tables carry header scope | None on these pages: the result is headings and lists (§9). Recorded so the reviewer does not look for one | n/a | n/a |
| 4 Plain language | Every sentence lives in `lookup-copy.ts` (one file for review). A unit test checks that no copy string contains "benchmark", "GEOID", "layer" or "vintage" (Census jargon) | unit | `lookup-copy.test.ts` |
| 5 Self-hosted fonts, no third-party scripts | The audit is extended: on JS-allowed pages, every script `src` and island URL is same-origin under `/_astro/` and resolves to a file; inline scripts contain no `http:`, `https:` or `//` URL. The pure audit tests cover a page with a third-party `component-url` and an unresolved import | unit + check | `scripts/audit-dist.test.ts` |
| 5 Weight under budget on the built output | `listPageModuleUrls` reads module scripts and all three island attributes. `collectModuleClosure` follows minified named imports, side-effect imports, `export…from`, quoted and backtick dynamic imports and cycles, and reports unresolved specifiers. The `lookup` page type: `web-check` measures `lookup/index.html` with island closure, CSS and fonts. The route integration test measures every on-demand response's HTML with `measurePageWeight` against the fixture build's `dist/client` (same hashed assets) and the `lookup` budget, and runs html-validate and the audit's page checks on it | unit + check + integration | `scripts/island-assets.test.ts`, `scripts/check-page-weight.test.ts`, route integration |
| 6 Manual VoiceOver pass | The reviewer records on the card, with Safari and VoiceOver: the form with an empty submit, with JS on and off; a no-match; a resolved result (headings rotor, link list); 400 % zoom; keyboard only | manual | card *Review* |

### 8.2 Further unit tests

- `checkZipCorrection`: `46201` typed and `…, 46204` matched gives `zip-changed`. Also covered: ZIP+4 typed,
  no ZIP typed, a ZIP-like house number at the start (`46204 Main St` is not a ZIP: only the last group counts),
  and lower or upper case. It never throws.
- `classifyLookupFailure`: one case per row of §5, including deadline versus client abort.
- `planLookupResponse` is exhaustive. Every page has `no-store`, and every 429 and 503 has `Retry-After`.
- `toLookupPageView`:
  - seat labels;
  - a two-senator group;
  - a vacancy (empty holders);
  - overlapping terms shown, not hidden;
  - the as-of date formatted in `America/Indiana/Indianapolis`.
- `lookup-form-validation.ts` mirrors `parseAddressInput` on whitespace-only input, 100 and 101 characters, and
  internal runs of whitespace. A test runs both over the same cases.

### 8.3 Fixtures and test support

- **Census.** These are the existing recorded fixtures in `packages/geo/src/census/fixtures/`. There are **no new
  recordings and no live requests**. `fixture-lookup-services.ts` builds the Census fetch by
  `LOOKUP_FIXTURE_SCENARIO`:
  - `normal`: `replayFetch` over the fixture directory;
  - `current-gap`: `statehouseGapRoutes` (M1-14's simulated TIGER gap over real recordings);
  - `census-down`: every request answers 503;
  - `census-slow`: hangs until aborted.

  It uses the test database through `createTestWebLoginRole`, seeded with `insertStatehouseRoster`, a pino logger to
  stdout at `trace`, and the real limiter and gate.
- **View models for templates.** `src/server/lookup/fixtures/legislator-lookup-statehouse.json` is recorded once from
  the dev database (`lookupLegislatorsForDistricts` for IN-CD-07, IN-US-SEN, IN-SD-46 and IN-HD-97, as the read-only
  role) and trimmed. A Fort Wayne variant comes from the Allen County codes. They are real rows, never fabricated.
  The matched address in template tests is the public-building fixture's.
- **Speed.** The route integration test builds once, about 15 to 30 s by M2-04's measurement of its own build test.
  It starts four short-lived servers. Like every database-backed suite, it runs under the orchestrator's
  one-suite-at-a-time rule.

**Spike gate (implementer).** The first commit proves two things: that the Vite `resolve.alias` in
`astro.lookup-fixture.config.ts` replaces `@/server/lookup/lookup-services` in the server chunk, and that the
production build contains no `fixture-lookup-services` code (a grep of `dist/server`). If the alias cannot work, the
fallback is a `globalThis` symbol that only `fixture-lookup-services.ts` sets, read in `getLookupServices`. It is
recorded on the card; no new approval is needed.

## 9. Alternatives considered

- **Same path for form and result (`/lookup` on demand, GET form and POST result).** Rejected. The form page would
  become on-demand, so it would escape the static audit and the weight check and touch the server per view. The split
  keeps the common page static.
- **Post/Redirect/Get to a result URL.** The result would need state somewhere: a token, a session, or districts in
  the URL. A token means storing the result (it contains the matched address) keyed by something; districts in a URL
  land in access logs and browser history. POST-only rendering stores nothing. The cost is the browser's "resubmit
  form?" prompt on refresh. That prompt is honest, and the resubmission takes a token (Q2).
- **A JSON endpoint with client-side rendering.** Rejected. It means two code paths, the no-JS path is a second-class
  citizen, and the island would grow by a rendering layer and its bytes.
- **Caching Census answers keyed by the normalised address** (suggested in `census-geocoder-and-indiana-context.md`
  §314). Rejected: AC 1 forbids an address-keyed cache, and the rate limit already protects the Census.
- **Rate limiting in Caddy.** `rate_limit` is a third-party Caddy module (a custom build), and its state is keyed by
  raw IP inside the proxy. Rejected for the MVP.
- **A persistent limiter store (Postgres or Redis).** Rejected. It would persist IP-derived data, and there is one
  process.
- **A cookie or CAPTCHA.** A cookie is trivially dropped and adds a consent question. A CAPTCHA means third-party
  scripts and an accessibility barrier. Both rejected.
- **Three fields (street, city, ZIP) instead of one.** Better autofill and an exact ZIP, but it departs from the
  Census one-line contract, from the CLI, and from the approved guidance wording ("Re-enter it with the city, state,
  and ZIP code"). Kept as Q4.
- **Prefilling the input after a miss.** It would add a reveal site for the raw input, and the browser's Back button
  already restores the field. Rejected.
- **Testing the route only through the Container API.** Fast, but `clientAddress` is `""` (F6), the assets are
  dev-mode (no real weight), and Astro's own console output (F4) is never exercised. The built-server test is the one
  that answers "the server's logs". The handler unit tests give the fast feedback.
- **`@vue/test-utils` for the island.** It would be a new dependency. The island's logic is the pure
  `lookup-form-validation.ts`, and its DOM behaviour is checked in the browser recipe.
- **A table for the five legislators.** Rejected. Headings and lists reflow at 400 % without horizontal scrolling and
  read naturally on a screen reader. The data is not tabular in the comparison sense.

## 10. Dependencies

None new from npm.
- `packages/web` gains the workspace dependency `@just-us/geo`, as a dependency.
- `@just-us/geo` gains a `./testing` export, mirroring `@just-us/db`.
- Everything used already exists: `node:crypto` (HMAC), `takeToken` and `perMinute` from `@just-us/shared`, pino,
  zod, axe-core, jsdom, html-validate and Playwright.

## 11. Decisions (Dakota, 2026-12-19: all six recommendations approved)

1. **Rate-limit and capacity numbers.** Each IPv4 address or IPv6 /64 gets 10 lookups at once, then 1 per minute.
   The server allows 8 lookups in flight, each with a 15 s deadline (`LOOKUP_SETTINGS`, §7.2).
2. **Result page.** POST-only, with no one-time token, because nothing is stored between requests.
3. **ZIP correction.** The notice is shown when `checkZipCorrection` returns `zip-changed`: "The ZIP code in this match
   is different from the one you entered. Check that this is your address." The matched address is always shown.
4. **Address field.** One field (`autocomplete="street-address"`).
5. **Legislator links.** `/legislators/<slug>` for both levels, through `legislatorPath` imported from M2-05's shared
   `src/server/site-routes.ts` (§3.1). M2-06 merges first. Link gating with `isPageTypeBuilt('legislator')` keeps any
   order safe.
6. **Home-page form.** The same Vue component, server-rendered as plain HTML with no `client:` directive, so the home
   page keeps zero JavaScript. The header link goes to `/lookup`, where the enhanced form lives.

No open questions remain. The proxy-header behaviour is an M2-10 research item that this card depends on (§6.1),
not a question for this gate.
