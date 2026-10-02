# Milestone 1 plan (v0.1 — 2026-09-26)

Status: **complete 2026-10-02.** Nine cards merged (M1-01..08, M1-10) through the research → design → gate →
implementation → testing → review → gate pipeline; `main` passes `just check` with 4,821 tests. Both the dev
database and the production stand-in `justus_production` hold the 2026 Indiana session and the 119th Congress:
162 legislators, 3,928 bills (2,993 federal, 935 Indiana), 2,280 roll calls, 61,646 positions, 1,386 CRS
summaries, 0 unresolved names; results in `docs/research/backfill-2026-10.md`. Follow-ups live on M1-09, M1-11,
M1-12, M1-13 and M1-14 (geocoder benchmark fallback, needed before the M2 signup form). Hard dates ahead: the
production Indiana re-sync before Nov 4, 2026; the 119th Congress re-sync before Jan 3, 2027.

Original proposal follows. Companion docs: `docs/design/schema.md`,
`docs/working-methods.md`, `docs/research/*.md`.

## Goal

By the end of M1 a developer can clone the repo, run `just up && just db-migrate`, run
`just ingest federal --congress 119` and `just ingest indiana --session 2026`, and then run
`just lookup "200 W Washington St, Indianapolis, IN 46204"` and see five legislators with their
recent sponsorships and votes drawn from a populated Postgres. No web, no email, no LLM yet.

## Monorepo layout

```
just_us/
  package.json              npm workspaces: packages/*
  tsconfig.base.json        strict, ES2022, NodeNext, verbatimModuleSyntax, erasableSyntaxOnly
  biome.json                lint + format (see tooling)
  vitest.workspace.ts
  justfile                  up/down, db-*, ingest, lookup, check, board, qa
  docker-compose.yml        postgres:17 (dev + test databases)
  .env.example              CONGRESS_API_KEY, OPENSTATES_API_KEY, ANTHROPIC_API_KEY, DATABASE_URL
  .nvmrc                    node version pin
  CLAUDE.md                 project context + conventions (from the brief)
  kanban/                   file-based board (see working-methods.md)
  docs/{research,design,plan}/
  tools/board.ts            renders the kanban
  .claude/agents/           researcher, designer, implementer, tester, reviewer
  packages/
    shared/     env config (zod), logger (pino, address redaction), http client (rate limit, retry,
                zod-parsed responses), error types, Result helpers
    db/         Drizzle schema + migrations + client; loaders (upsert / set-replace primitives);
                seed for Indiana districts; test helpers (truncate, fixtures)
    ingest/     source clients (congress-gov, senate-gov, house-clerk fallback, openstates,
                congress-legislators crosswalk), mappers (pure), CLI `ingest`
    geo/        census geocoder client, district resolution, legislator lookup, CLI `lookup`
    web/        M2 — Astro
    summarize/  M3 — Claude API
    digest/     M4 — Postmark/Resend
```

Layering inside `ingest` and `geo` (each layer is separately testable):

1. **client** — HTTP + parsing into zod-validated source DTOs. Fixtures are recorded real responses.
2. **mapper** — pure functions from source DTOs to domain records. Unit tested exhaustively.
3. **loader** — transactional upsert / set-replace into Postgres. Integration tested against Docker Postgres.
4. **command** — CLI orchestration: `--since` watermarks via `ingest_runs`, progress logging, `--dry-run`.

## Tooling decisions (with the alternatives passed over)

| Area          | Pick                                  | Why / trade-off                                                                                                     |
|---------------|---------------------------------------|---------------------------------------------------------------------------------------------------------------------|
| Node          | **24 LTS** (proposed change from 22)  | Node 22 enters maintenance Oct 2025 and is EOL April 2027, three months after launch. 24 is LTS to April 2028. The machine already runs 24.21. Say the word and we pin 22 instead. |
| TS execution  | `tsx` for CLIs, `tsc -b` for typecheck| No build step for CLIs during M1; `erasableSyntaxOnly` keeps the option of running on Node's native type stripping. Means `as const` objects instead of `enum`. |
| Lint/format   | **Biome**                             | One fast tool, one config. Trade-off: fewer type-aware rules than typescript-eslint (`no-floating-promises` is partial). If that bites, add typescript-eslint for that rule alone. |
| Tests         | Vitest                                | Unit tests per package; integration tests use a `justus_test` database in the same Postgres container, truncated per test file. |
| ORM           | Drizzle + drizzle-kit, `pg` driver    | As specified. Migrations generated from the schema and committed.                                                    |
| Validation    | zod                                   | Env at startup (fail fast), every external response at the boundary.                                                 |
| HTTP          | native `fetch` + small in-house rate limiter/retry | Token bucket per host, exponential backoff with jitter, honours `Retry-After`. ~100 lines, deterministic tests with fake timers. Avoids pulling in bottleneck/p-retry for a core concern we want to own. |
| XML           | fast-xml-parser                       | Senate and Clerk XML.                                                                                                |
| CLI           | commander                             | Boring and sufficient.                                                                                               |
| Logging       | pino                                  | JSON logs; a redaction hook strips anything shaped like an address from `lookup` logs.                                |

## Cards

Dependencies flow downward. Cards on the same row run in parallel worktrees.

```
M1-01 scaffold
  └─ M1-02 schema & migrations ─┐
  └─ M1-03 shared http client ──┴─┬─ M1-04 congress.gov client + federal ingest
                                  ├─ M1-05 senate.gov votes + LIS crosswalk
                                  ├─ M1-06 open states client + indiana ingest
                                  └─ M1-07 census geocoder + lookup CLI
                                       └─ M1-08 backfill + QA report
```

### M1-01 Scaffold
Workspaces, TS config, Biome, Vitest, Docker Compose, justfile, `.env.example`, CLAUDE.md, kanban board
+ `tools/board.ts`, `.claude/agents/*`, `git init` with `main`. **AC:** `just check` passes on an empty
workspace; `just up` starts Postgres; `just board` renders the M1 cards.

### M1-02 Schema and migrations (`packages/db`)
Drizzle schema per `docs/design/schema.md`, first migration, client factory, loader primitives
(`upsertBySourceKey`, `replaceChildSet`), seed for Indiana's 160 district rows (9 CD, 1 US Senate,
50 SD, 100 HD) and both `legislative_sessions`. **AC:** migration applies to a fresh DB; loader
primitives have integration tests proving idempotency (run twice, same row count, same ids).

### M1-03 Shared HTTP client (`packages/shared`)
Env config, logger, `HttpClient` with per-host rate limits, retries, timeouts, zod parsing, and
a recording mode that writes fixtures for tests. **AC:** unit tests with fake timers cover 429 with
`Retry-After`, 5xx backoff, network errors, and the rate limiter's token bucket.

### M1-04 Congress.gov client + federal ingest
Members for a state/congress; per-member sponsored/cosponsored legislation; bill hydration
(detail, actions, text versions, CRS summaries); House roll calls via `house-vote`; `ingest federal`
with `--congress`, `--since`, `--only members|bills|votes`, `--hydrate`. **AC:** idempotent re-run;
`--since` uses the watermark; fixtures from real responses; unresolved data reported not dropped.

### M1-05 Senate.gov votes + identifier crosswalk
Vote menu + individual vote XML for a congress/session; `congress-legislators` import into
`legislator_identifiers`; LIS → legislator resolution. **AC:** all Indiana senator positions resolve;
votes without bills load; incremental run only fetches new/modified votes.

### M1-06 Open States client + Indiana ingest
Legislators (people), sessions, bills with sponsorships/actions/versions/votes; two input adapters
(API with `updated_since`; bulk download files for backfill) feeding one mapper; `ingest indiana`
with `--session`, `--since`, `--from-bulk`. **AC:** 2026 session loads within API quota (or from
bulk); vote positions resolve to legislators with an unresolved-name report; re-run is a no-op.

### M1-07 Census geocoder + lookup (`packages/geo`)
Geocoder client (layers restricted; timeout; retry), district resolution that parses layer names by
pattern (Congress number and vintage change), legislator lookup via `terms`, `lookup` CLI printing
the five legislators plus recent activity. **AC:** the four test addresses in the research doc resolve
to the expected districts; no address or coordinates are logged or persisted; no-match and
non-exact matches produce typed errors.

### M1-08 Backfill and QA
Run the 2026 Indiana session and the 119th Congress delegation end to end; `just qa` prints counts
per table, unresolved voters/sponsors, bills without versions, votes without bills (expected for
Senate), and watermarks. Fix what it surfaces. **AC:** numbers match the sources within documented
tolerances; the QA report is committed to `docs/research/backfill-2026-09.md`.

## Data-source flags

Everything below was verified live on 2026-09-26 (details and URLs in `docs/research/*.md`).
**Bold** items force a design change relative to the brief; the rest shape implementation.

### Forced design changes

1. **Senate votes identify members by LIS id, not bioguide id.** Congress.gov has no Senate-vote
   endpoint (open issue #249) and exposes no LIS id. → `legislator_identifiers` table (multi-scheme ids).
   Primary crosswalk: senate.gov's own `LIS_MEMBER/cvc_member_data.xml` (has both ids, refreshed daily,
   matched `congress-legislators` 100/100). Indiana: Young = S391, Banks = S429.
2. **Many votes have no bill, and some have many.** Senate nominations, cloture, motions; en bloc votes
   carry up to 74 `<document>` elements; amendment votes have an empty document number (the bill is in
   `amendment_to_document_number`). → `votes.bill_id` nullable, plus `documents jsonb`.
3. **Both rosters turn over before launch.** Indiana's new state legislators take office **Nov 4, 2026**
   (25 Senate seats and all 100 House seats are up; SD 46, the Statehouse's own district, has a retiring
   senator). The 120th Congress starts Jan 3, 2027. Open States `/people` returns *current* members only.
   → `terms` with date ranges; legislators are never deleted, only marked inactive; **backfill Indiana
   people before Nov 4** and add the `openstates/people` repo (retired/ folder) as a secondary source so
   2026-session votes by departing members still resolve.
4. **Open States `updated_since` does not see new votes.** Vote events are imported separately and do not
   bump the bill's `updated_at`; actions do. → `ingest indiana --since` queries the union of
   `updated_since` and `action_since`, and a weekly `--full` rescan of the active session (~50 requests)
   is the safety net.
5. **Open States sub-object UUIDs are regenerated on change** (actions, sponsorships, versions, per-voter
   rows). → child collections keyed by natural `source_key`, replaced as a set (already in the schema).
   Vote-event ids need a natural-key dedupe as well; exact key is an M1-06 design decision.
6. **Census layer names have already changed.** `Current_Current` now returns "120th Congressional
   Districts" (field `CD120`, `CDSESSN`) and "2026 State Legislative Districts - Upper/Lower", even
   though Indiana's boundaries are unchanged. Unknown `layers=` values are silently ignored and missing
   layers are omitted, not empty. → parse keys by regex, assert `CDSESSN`, read `GEOID`/`BASENAME`,
   fail loudly when a layer is missing; `districts.census_geoid` stays stable across the rename.
7. **Sessions are discovered, not configured.** Open States lists only `2025` and `2026` for Indiana; the
   December 2025 redistricting votes sit *inside* the 2026 regular session (no special-session id); `2027`
   will appear around Nov 2026. → `legislative_sessions` upserted from the jurisdiction endpoint;
   `--session` defaults to the active one.

### Constraints that shape the implementation

- **Congress.gov incremental sync.** Per-member `sponsored-/cosponsored-legislation` lists have no date
  filter and no `updateDate` (only `limit`/`offset`). Plan: (a) re-list the 22 member lists to discover new
  bills (~70 requests); (b) `/bill/{congress}?fromDateTime&toDateTime&sort=updateDate+desc` to find
  updated bills (1,064 in a 3-day window ≈ 5 pages) and intersect with tracked bills; (c) per updated bill,
  `/cosponsors?fromDateTime` and `/actions`. Use `updateDateIncludingText` for the watermark and overlap
  windows by a day (responses are cached 30 min). Always pass `format=json` (default is now XML), build
  pagination URLs ourselves (`pagination.next` contains an unencoded space), and derive zod schemas from
  live responses (several documented field names are stale: `bioguideID`, `officialWebsiteUrl`).
- **House votes.** `house-vote` covers the 117th Congress onward, still labelled beta, no date filter or
  sort, ~1-day lag; member rows use `bioguideID` and `voteCast`. Page newest-first until a known vote.
  Clerk XML (`clerk.house.gov/evs/{year}/roll{NNN}.xml`, `name-id` = bioguide) is the fallback; its index
  is HTML only.
- **Bill text.** congress.gov text URLs work but robots.txt sets `Crawl-delay: 2` and LOC asks for ≤10
  req/min. Use GovInfo (`api.govinfo.gov/packages/BILLS-119hr1ih/htm`, same api.data.gov key, 36k/hr).
  Indiana version text: PDFs on iga.in.gov, but the Open States per-session **JSON bulk includes
  `raw_text`** — likely the M3 input, avoiding PDF parsing.
- **Senate XML details.** Menu supports `If-Modified-Since` (304); diff `vote_number` for new votes.
  `modify_date` lags votes by weeks, so re-fetch the current session's details periodically (~1 MB gzipped)
  and compare a content hash. Menu dates lack a year; detail dates look like
  `September 24, 2026,  01:45 PM` (two spaces, Eastern, no TZ). Missing votes return 30x redirects to
  HTML, never 404.
- **Open States quotas.** Undocumented, code-enforced: default 10/min and 250/day; `per_page` 20 for
  bills, 50 for people. Backfilling 2026 (~850 bills incl. resolutions; 742 bills proper) ≈ 50 list
  requests, minutes even on the default tier. Per-session CSV/JSON bulk zips are public-read S3, with
  URLs exposed via `legislative_sessions[].downloads[]`. **Action for Dakota:** request a tier upgrade
  from contact@openstates.org before the 2027 session.
- **Indiana vote quality.** Floor roll calls only, parsed from PDFs; `motion_classification` is always
  `["passage"]` and `identifier` is empty, so the motion kind (3rd reading, amendment, concurrence) must
  be parsed from `motion_text`. Voter names are surnames with disambiguators ("Walker G", "Jackson, L")
  and resolve via people `other_names` (50/50 on a live sample); "Mr. Speaker" and brand-new members will
  not. An unknown result phrase stalls the entire upstream Indiana scrape, so freshness monitoring is
  required during session.
- **Geocoder behaviour.** ~0.3 s per call; no key, no documented limits, no CORS (server-side only).
  No match = HTTP 200 with empty `addressMatches`; ambiguous input returns up to 50 matches; wrong ZIPs are
  silently corrected, so the matched address must be echoed back for confirmation in the signup UX (M2);
  out-of-district points return `ZZZ` placeholders. `layers=54,56,58` cuts payload to 2 KB. Keyless
  cross-check available: Open States `divisions.geo?lat&lng`. Google Civic representatives endpoints
  shut down 2025-04-30.
- **Licensing.** Congress.gov/GovInfo/Census: public domain. Open States: no attribution or commercial
  restriction stated. `congress-legislators`: CC0. IGA documents (fiscal notes, amendments) need a free
  IGA token if we ever want them.

## Later milestones (sketch, for context only)

- **M2 web** — Astro; pages per legislator/bill/vote; address form → district lookup → subscribe (magic link).
- **M3 summarize** — Claude API, structured output per bill version, cache by `input_sha256`, Batch API for
  backfill cost, review queue for high-significance items, neutrality style guide + prompt versioning.
- **M4 digest** — cadence rules (weekly in session, monthly otherwise), significance thresholds, Postmark/Resend,
  one-click unsubscribe, `sends` idempotency.
- **M5 launch hardening** — hosting, scheduled ingest, monitoring, backups, privacy policy, 120th Congress
  and 2027 session cutover (new terms, new sessions, geocoder layer names).
