# just_us

A civic tool that tells Indiana residents, in plain English, what their own legislators have done:
bills they authored or cosponsored, how they voted, and what those things mean. A resident enters an
address; we resolve it to their five legislators (US House member, two US senators, state senator,
state representative) and email a digest. Public pages per legislator, bill, and vote are the SEO engine.

## Product context

- **MVP scope:** Indiana only. Indiana General Assembly (House 100 seats, Senate 50) plus Indiana's
  federal delegation (9 US House members, 2 US senators).
- **Digest:** weekly during session, monthly otherwise, skipped only when nothing happened. Decided 2026-12-28:
  periodic digests only, no ranking or significance (subjective); every action and vote in the period, in date order.
  Provider: Postmark. No event alerts or calendar notices at launch.
- **Summaries:** official text only at launch (decided 2026-11-07): Congressional Research Service summaries for
  federal bills, Legislative Services Agency digests for Indiana bills; no generated text. The `summaries` table
  keeps a `generator` column so a Claude-written layer can return later. **Neutrality is a hard requirement:
  describe effects, never judge them.**
- **Launch:** Indiana 2027 session, January 2027. Dates that matter: Nov 3 2026 election; Nov 4 2026
  new state legislators take office; Nov 17 2026 Organization Day; Jan 3 2027 the 120th Congress
  convenes; Apr 29 2027 adjournment deadline (budget session).
- **Out of scope for MVP:** SMS, native app, user accounts (magic links only), other states, committee
  votes, contact-your-legislator, election tools, watchlists.
- **Privacy:** we store resolved districts, never addresses, coordinates, ZIPs, or IPs; for digest subscribers an
  email address, its districts and dates (M4-01; sign-up stays closed until `DIGEST_SIGNUP_OPEN` is set). Never log an
  address or an email. The Census Geocoder is the only place an address is sent.

## Stack

TypeScript (strict) on Node 24 · npm workspaces · Postgres 17 in Docker · Drizzle ORM + drizzle-kit ·
Biome (lint + format) · Vitest · tsx (run sources, no build step) · `just` as the command runner.
M2 (in progress): Astro static pages + Vue islands + shadcn-vue + Tailwind in `packages/web`; one small EC2 instance.
Email: Postmark (M4; `packages/mail`).

## Repo map

```
packages/shared   env config (zod), pino logger, HTTP client (rate limit + retry + zod parsing), errors
packages/db       Drizzle schema, migrations, client, loader primitives, district seed
packages/ingest   source clients, pure mappers, loaders, `ingest` CLI, `qa` report
packages/geo      Census Geocoder client, district resolution, legislator lookup, `lookup` CLI
packages/mail     Postmark sender, subscriber status rules, sends ledger, subscriber jobs (M4)
packages/web      Astro site: static legislator/bill/vote pages, address lookup route (M2)
tools/            repo tooling (kanban board renderer)
kanban/           the board: one Markdown card per unit of work (orchestrator-owned)
docs/research     verified facts about data sources (research stage output)
docs/design       schema and per-card designs (design stage output)
docs/plan         milestone plans
.claude/agents    pipeline agents: researcher, designer, implementer, tester, reviewer
```

Workspace packages import each other by name (`@just-us/shared`). The `development` export
condition points at `src/index.ts`, so tsx and Vitest run sources directly; `tsc -b` typechecks
through project references. Run sources with `node --conditions=development --import tsx <file>`.

## Commands

```
just up / down / nuke      Postgres on localhost:5433 (dev db `justus`, test db `justus_test`)
                           db-reset refuses non-local hosts (--i-know-this-is-remote) and any *_production name, no override
just check                 typecheck + lint + db-check-migrations + test; main must always pass
just typecheck | lint | fix | test
just db-generate | db-migrate | db-reset | db-seed
just db-clean-test         drop idle throwaway test databases left by killed runs (--dry-run lists)
just ingest <args>         e.g. just ingest federal --congress 119 --since 2026-09-01
just lookup "<address>"
just qa                    data-quality report
just dump-production       pg_dump -Fc of justus_production into .claude/dumps/ (owner-only file; copy it off the laptop)
just digest [week]         print the newest (or one) weekly operator digest from S3 (M2-26; Monday after 07:00 Indianapolis)
just web-dev | web-build | web-check   Astro dev server; static build; a11y/HTML/weight checks over the build (in check)
just web-role              create/update the read-only `justus_web` login named in WEB_DATABASE_URL
just subscribe-role        create/update the login named in SUBSCRIBE_DATABASE_URL and check its rights (M4-02)
just web-icons             rewrite packages/web/public (favicon set, web manifest) from the site's font
just board | just card M1-04
```

Copy `.env.example` to `.env`; `just` loads it. Keys: `CONGRESS_API_KEY` (api.data.gov; also
GovInfo), `OPENSTATES_API_KEY`, `ANTHROPIC_API_KEY`, `WEB_DATABASE_URL` (read-only login the web build uses). On the box, `web.env` mail keys come all or none: `POSTMARK_SERVER_TOKEN`, `POSTMARK_WEBHOOK_USERNAME`,
`POSTMARK_WEBHOOK_PASSWORD`, `SUBSCRIBE_DATABASE_URL`, `SUBSCRIBE_FORM_SECRET` (M4-02).

## Data sources (verified live 2026-09-26; details in docs/research/)

| Source | Used for | Key facts |
|---|---|---|
| Congress.gov API (`api.congress.gov/v3`) | federal members, bills, sponsors/cosponsors, CRS summaries, text versions, actions, House roll calls (`house-vote`, 117th+) | 5,000 req/hr per key. Always `format=json`. Per-member legislation lists have no date filter; incremental sync uses `/bill/{congress}?fromDateTime…sort=updateDate+desc` intersected with tracked bills. `bioguideId` is the only member id. No Senate votes. |
| GovInfo API (`api.govinfo.gov`) | federal bill text (`BILLS-119hr1ih`) | same key, 36k/hr. Use instead of scraping congress.gov (Crawl-delay 2). |
| senate.gov LIS XML | Senate roll calls | menu `vote_menu_{c}_{s}.xml` (supports If-Modified-Since), detail `vote_{c}_{s}_{NNNNN}.xml`; members keyed by `lis_member_id`; crosswalk to bioguide via `LIS_MEMBER/cvc_member_data.xml`. Many votes have no bill (nominations, cloture); en bloc votes carry many documents. Missing votes redirect to HTML, never 404. |
| Open States API v3 (`v3.openstates.org`) | Indiana legislators, sessions, bills, sponsorships, actions, versions, floor votes | `X-API-KEY`. Default tier 10/min, 250/day (undocumented); a per-minute 429 waits 61 s and retries once, and only a second 429 is the daily stop (exit 75). `per_page` max 20 (bills) / 50 (people). `updated_since` does NOT reflect new votes; union with `action_since` and rescan weekly. Sub-object UUIDs regenerate: use natural keys. `/people` is current members only. Per-session bulk CSV/JSON zips via `legislative_sessions[].downloads[]`. Votes are parsed upstream from IGA PDFs; floor votes only. |
| Census Geocoder | address → CD, state senate, state house districts | no key, ~0.3 s, server-side only. `benchmark=Public_AR_Current&vintage=Current_Current&layers=54,56,58`. Layer names embed the Congress number and year ("120th Congressional Districts", "2026 State Legislative Districts - Upper"): parse by pattern, assert `CDSESSN`. No match = 200 with empty `addressMatches`. Wrong ZIPs are silently corrected: echo the matched address to the user. When Current has no match, retry the address against `benchmark=Public_AR_Census2020` (`locations/onelineaddress`), then read the Current districts at the matched point (`geographies/coordinates`, `vintage=Current_Current`); never take districts from 2020 geographies; name the matching address list to the user (M1-14). |

## Conventions

**TypeScript.** Strict everything (see `tsconfig.base.json`). `erasableSyntaxOnly`: no `enum`, no
parameter properties, no namespaces; use `as const` objects with derived union types. Explicit
return types on exported functions. `readonly` by default. No `any`, no non-null assertions.
Long, descriptive names; kebab-case file names; one concept per file; `.js` extension on relative
imports (NodeNext).

**Boundaries.** Every external input (HTTP response, XML, env, CLI args) is parsed with zod at the
boundary into a typed DTO. Schemas are derived from recorded live responses, not docs, because
documented field names drift.

**Functional core.** Mappers from source DTOs to domain records are pure and exhaustively unit
tested. Side effects live at the edges: clients, loaders, CLI commands. Prefer immutable data and
composition; no shared mutable state.

**Errors.** Custom error classes with a stable `code` (extend the base in `@just-us/shared`).
Expected outcomes (no address match, unresolved legislator name) are modelled as typed results,
not exceptions. Programmer errors and impossible states throw immediately. Never swallow an error;
never log-and-continue silently.

**Ingestion rules.** Idempotent by construction: roots upsert on `(source, source_id)`; child
collections (sponsorships, actions, versions, vote positions) are replaced as a set inside the parent's
transaction keyed by a natural `source_key`; children missing from the new set are marked `removed_at`,
never deleted; the last raw payload is kept in `raw jsonb`. Legislators
are never deleted, only marked inactive. Every run writes an `ingest_runs` row; `--since` defaults to
the last successful watermark minus a one-day overlap. Rate limits are enforced client-side per host.

**Deletion.** Never hard-delete ingested or user data where keeping it is an option. Rows that
vanish from a source or a set are marked `removed_at` and filtered by readers; rows that reappear are
restored. Readers filter with `notRemoved(table)` from `@just-us/db`. Permitted hard deletes: expired
magic-link tokens, subscribers who never confirmed (after 7 days; stopped ones are kept), account-deletion requests,
test databases, raw access-log files once folded (M2-25).

**Tests.** Colocated. `*.test.ts` = unit, no I/O, always runnable. `*.integration.test.ts` = needs
`TEST_DATABASE_URL`, fails fast if the database is unreachable. Fixtures are recorded real responses
under `src/**/fixtures/` (trimmed, never fabricated). Time is controlled with fake timers.

**Accessibility (a product pillar).** WCAG 2.2 AA. Every page is complete HTML with no JavaScript; forms work
without scripts; Vue islands only enhance. Contrast, focus visibility, target size, reflow at 400% zoom and reduced
motion are checked by the toolchain in `just check`; data tables carry header scope; copy we write is plain language;
fonts are self-hosted and there are no third-party scripts; each page type has a weight budget measured on the built
output. Reviewers record a manual screen-reader pass on page cards.

**Logging.** pino, structured JSON. `console.log` is a lint error (`console.error` allowed in CLIs).
A redaction hook drops anything shaped like a street address.

**Git.** Conventional commits (`feat:`, `fix:`, `chore:`, `docs:`, `test:`, `refactor:`). `main`
always passes `just check`. One branch per card, `card/<id>-<slug>`, merged with a merge commit (`--no-ff`) after final
approval so the card's own commits stay in `main`'s history; the branch is deleted right after. Read `main` with
`git log --first-parent` for one entry per card. Push only the current branch.

**Dependencies.** Adding one is a decision: name it in the hand-back with the reason. The lockfile is
shared across worktrees, so avoid gratuitous additions.

## Working method

Read `docs/working-methods.md`. Short version: every card passes research → design → **Dakota
approves** → implementation → testing → review → **Dakota approves** → merge. Five agents in
`.claude/agents/` each do exactly one stage. The main session is the orchestrator and is the
**only writer of `kanban/`**; agents report in their hand-back and write only where their stage
allows (`docs/research/`, `docs/design/`, or the card's worktree). Agents never commit to `main`.
