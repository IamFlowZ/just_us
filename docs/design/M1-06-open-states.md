# M1-06 design: Open States client and Indiana ingest (v0.1, 2026-09-26)

Status: **proposal, awaiting design approval (Gate 1).** Card:
`kanban/cards/M1-06-open-states.md`. Research: `docs/research/open-states-indiana.md`.
Depends on M1-02 (schema, loader primitives) and M1-03 (shared HTTP client, provisional).

## 1. Context and scope

M1-06 delivers Indiana ingestion from Open States v3 in `packages/ingest`, as the `ingest indiana`
command:

1. **Client** on the M1-03 `HttpClient`: `GET /jurisdictions/{id}?include=legislative_sessions`,
   `GET /people` (by jurisdiction, and by `id` for former members), `GET /bills` (full session,
   `updated_since`, `action_since`, and by `identifier`). Zod DTOs, pagination, per-record parsing so one
   malformed bill never fails a page.
2. **Two input adapters, one mapper.** The API adapter and a bulk adapter for the per-session **CSV** zip
   (`--from-bulk <path|url>`) both produce the same adapter-neutral `OpenStatesBillRecord`; one pure
   mapper turns it into `@just-us/db` insert rows.
3. **Pure mappers** for sessions, people (legislators, identifiers, seats), and bills (sponsorships,
   actions, versions, votes, vote positions), plus the `motion_kind` parser, the vote natural key, and a
   name resolver for surname-with-disambiguator voter names.
4. **Loaders** on the M1-02 primitives (`upsertBySourceKey`, `replaceChildSet`), one transaction per
   parent (session list, legislator, bill).
5. **Command orchestration**: sessions → people → bills → hydrate referenced former members →
   re-resolve unresolved voters. It records one `ingest_runs` row per scope and a watermark. It carries
   the daily request budget across runs, stops cleanly when the budget runs out, and prints a run report
   that counts unresolved voters.

### Findings that change the brief (read from upstream source on 2026-09-26)

The research doc is right on every point below, but these details decide the design and were confirmed
in the upstream code (`openstates/api-v3`, `openstates/openstates.org` `bulk_export.py`,
`openstates/openstates-scrapers` `scrapers/in/bills.py`, `openstates/openstates-core` models):

| # | Finding | Consequence here |
|---|---|---|
| F1 | The v3 `LegislativeSession` model has **no `active` field** (`api/schemas.py`: `identifier, name, classification, start_date, end_date, downloads`). Sessions come back ordered by `start_date` (`db/models/jurisdiction.py`). | `is_active` is **derived**: the Indiana session with the latest `start_date` (ties → greatest identifier). `--session` defaults to it. |
| F2 | `include` is `List[Enum] = Query([])` in FastAPI, so it is a **repeated** parameter (`include=votes&include=actions`). A comma-joined value fails enum validation (422). The same holds for `id` and `identifier`. | URL builders emit repeated keys in a fixed order; a unit test pins the exact query string. |
| F3 | Bulk **JSON** has no vote-event ids, no `voter_id`, no sponsor `person_id`, and no vote sources. **CSV** has all four (`vote_people.voter_id`, `bill_sponsorships.person_id`, `votes.id`, `vote_sources.url`). CSV array cells are Python list reprs (`['bill']`), booleans are `True`/`False`, and **empty tables produce no file**. The archive is written by `zipfile.ZipFile(path, "w")`, which defaults to `ZIP_STORED`. | CSV adapter, a small Python-literal parser, required-vs-optional file rules, and a zip reader that needs no dependency (§2, §9). |
| F4 | Every Indiana vote gets exactly one source, `vote.add_source(vote_url)`, where `vote_url` is the redirect target of IGA's `…/rollcalls/{id}?format=pdf`. It has the form `https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1065/rollcalls/HB1065.231_S.pdf`, and its basename encodes the **per-chamber roll-call number** (231, Senate). No `dedupe_key` is set. | The vote natural key is the roll call itself (§3.8). `votes.roll_call_number` gets filled. |
| F5 | `/people?id=…` is **not** restricted to current members; only `jurisdiction=` adds `current_role IS NOT NULL` (`api/people.py`). | Former members referenced by sponsorships and votes are hydrated by id (0–2 requests), so their positions resolve. |
| F6 | `/bills` sorts by `updated_at` (default `updated_desc`) with LIMIT/OFFSET paging and no tiebreaker; `updated_at` has microsecond precision. | Paging uses `updated_desc` plus id dedupe; the drift analysis is in §4.4. |
| F7 | The M1-02 seed carries researched 2026 dates (2025-11-18 → 2026-02-27). Open States' own values (2026-01-09 → 2026-04-29) are flagged `# TODO correct dates` upstream. | The sessions loader never overwrites non-null `start_on`/`end_on` (§4.1). |
| F8 | `current_role` has no dates (`CurrentRole{title, org_classification, district, division_id}`). | `terms.start_on`/`end_on` are **derived** (§3.6, §4.2). The Indiana election calendar is used where it applies: terms run "from the day next after their general election", so the Nov 3, 2026 election gives the last day 2026-11-03 and the first day 2026-11-04. Otherwise session starts and run dates are used. Each date records its basis. `end_on` is the inclusive last day in office (schema.md convention). |

### Non-goals

- Committee votes (Open States has none for Indiana). Bill text download or PDF parsing. Bulk JSON
  `raw_text` (the M3 input; noted in §9). The IGA API. Amendment and fiscal-note documents beyond `raw`.
- `bills.status`, significance, and summaries (later milestones).
- Exact per-member role dates from the `openstates/people` YAML repo (`roles[].start_date`/`end_date`).
  M1 derives calendar-based bounds instead (§3.6); adopting the repo is open question 5.
- A keyless mode. Sessions and people always come from the API, so even `--from-bulk` needs
  `OPENSTATES_API_KEY`.
- Scheduling, freshness alerting (M5), multi-state support, and re-mapping from `raw` without a fetch.

### Schema changes

**None required.** Items for Dakota, in order of importance:

- **S1 — `other_names` retention (decision requested, open question 1).** *Recommended: no table.*
  `legislators.raw` already holds the full `/people` payload, including `other_names` (the DTO makes
  the include mandatory, so it cannot silently disappear). Legislators are never deleted, and
  `/people` stops returning departed members, so their `raw` and aliases persist. The resolver builds
  its alias index in memory from about 200 rows per run (§3.9). Option A, if you prefer explicit
  storage (queryable aliases and a home for manual aliases), is an additive migration:
  ```sql
  create table legislator_aliases (
    id             uuid primary key default gen_random_uuid(),
    legislator_id  uuid not null references legislators(id) on delete cascade,
    alias          text not null,             -- as printed upstream: 'Walker G', 'Jackson, L.', 'Ford J.D.'
    alias_key      text not null,             -- normalizeNameKey(alias): 'walker g', 'jackson l', 'ford jd'
    kind           text not null,             -- 'openstates_other_name' | 'manual'
    created_at     timestamptz not null default now(),
    updated_at     timestamptz not null default now(),
    unique (legislator_id, alias_key)
  );
  create index legislator_aliases_key_idx on legislator_aliases (alias_key);
  ```
  Under A, the people loader replaces the `openstates_other_name` rows per legislator (a custom delete
  scoped by `kind`, because `replaceChildSet` would also delete manual rows). The resolver reads this
  table instead of `raw`. Cost: a migration that must be ordered after M1-02 and any M1-04/M1-05
  migrations, plus one more loader.
- **S2 — column conventions for Open States rows (documentation only, no DDL).** These should be added
  to `schema.md` comments once approved:
  - `votes.source_id` = `in:{session}:{chamber}:rc:{rollCallNumber}` (e.g. `in:2026:senate:rc:231`),
    or `in:{session}:{chamber}:h:{16 hex}` when no roll-call PDF URL parses (§3.8). The `ocd-vote/…`
    id stays in `raw`.
  - `votes.motion_kind` for Indiana uses the card's vocabulary: `third_reading | second_reading |
    amendment | concurrence | conference_report | other`. `schema.md`'s cross-source list does not
    cover it (open question 2).
  - `votes.not_voting_count` = Open States `excused` + `not voting` (+ `absent`). Indiana
    distinguishes excused from not voting, and that split survives in `vote_positions.option`.
    `present_count` = `abstain` (Indiana never produces it).
  - `bills.source_updated_at` = Open States `updated_at` for API rows. For bulk rows it is the export's
    `Generated At` time, an upper bound on the upstream value.
  - `terms` with `source_ref = 'openstates:current_role'` follow the adopted convention. `start_on` is
    the first day and `end_on` the inclusive last day in office (null = current). Both are derived by
    `deriveTermStart`/`deriveTermEnd` (§3.6):
    - An election-attributable change gives `end_on` = G and `start_on` = G + 1 (**derivable**; Indiana
      Constitution art. 4 §3). A change is election-attributable when the latest general election G before
      the run falls inside the observation window, or the run is within 60 days after G (upstream curates
      `/people` by hand and lags elections).
    - Otherwise `end_on` = the day before the run date and `start_on` = the run date (**fallback**).
    - On the very first people sync, `start_on` = max(start of the latest session that has begun,
      day after the latest general election), which is a lower bound.
- **S3 — not proposed:** `votes.excused_count`. The positions carry the split already, and a column
  would need a migration for one state.

### Requests to M1-03 (provisional design; nothing here invents a parallel mechanism)

- **R1.** Make `OPENSTATES_API_KEY` optional in `envSchema` (already the orchestrator's recommended
  answer to M1-03 open question 4). `createOpenStatesClient` then fails fast with
  `OPENSTATES_API_KEY_MISSING` when a step needs the API.
- **R2.** Export the zod-issue summariser behind `HttpSchemaMismatchError`, e.g.
  `summarizeSchemaIssues(error: z.ZodError, max?: number): readonly SchemaIssueSummary[]`. Page
  envelopes are parsed by `getJson`, but each bill and person inside a page is `safeParse`d separately
  (one bad record must not fail 19 good ones). Both paths should then report issues in the same shape.
- **R3 (confirmation only).** M1-06 carries the daily budget across processes without a new API. At
  start it sums today's `apiRequests` from `ingest_runs` and passes
  `hosts: { 'v3.openstates.org': { dailyBudget: remaining } }` to `createHttpClient`. This relies on
  `resolveHostPolicy` applying a `dailyBudget` override as specified in M1-03 §3.6. It also answers
  M1-03 open question 3 without a cache file.

### Request to M1-02 (loader primitives, found while designing idempotency)

- **R4.** `upsertBySourceKey` and `replaceChildSet` assign **every** non-key column from `excluded.*` on
  conflict (`buildConflictUpdateAssignments`). A column the incoming row omits is therefore reset to its
  default. That is harmless today, but once M3/M4 write enrichment columns, every re-ingest of a bill
  would silently null `bill_versions.text_content`, `text_sha256`, `text_fetched_at`,
  `bills.status`/`significance`/`significance_source` and `votes.significance`/`significance_source`.
  Proposed: an optional `preserveOnConflict: ReadonlyArray<column key>` on both primitives (merged into
  the existing `preserve` set). M1-06 passes the lists above. If M1-02 has merged without it, M1-06 adds
  it as a small additive change in `packages/db` with its own integration test. It must land before M3
  writes text.

### Dependencies

**No new packages.** `packages/ingest/package.json` gains `zod` (^4.6.5) and `drizzle-orm` (^0.45.3)
as declared dependencies, because ingest imports them directly. Both are already in the lockfile via
`shared`/`db`, so only the workspace entry changes. The zip reader uses `node:zlib`
(`inflateRawSync`, `crc32`, both in Node 24). The CSV and Python-literal parsers are about 40 lines
each. `fflate` is the named fallback (§9).

## 2. Module layout

Layering: **client** (HTTP + zod DTOs) and **bulk** (bytes → typed rows) → **records** (the
adapter-neutral shape) → **map** + **resolve** (pure) → **load** (transactions) → **command**. Tests
sit next to their sources (`*.test.ts` unit, `*.integration.test.ts` needs `TEST_DATABASE_URL`).

```
packages/ingest/
  package.json                               + "zod", "drizzle-orm" (already locked; see §1 Dependencies)
  src/cli.ts                                 commander root for `just ingest` (shared file: created by the first of M1-04/05/06
                                             to land; M1-06 adds one line, `registerIndianaCommand(program, …)`)
  src/runs/ingest-run-log.ts                 start/progress/finish `ingest_runs` rows, last successful watermark, requests used
                                             since an instant (generic; M1-04 may reuse or replace it with its own)
  src/openstates/
    constants.ts                             jurisdiction id, page sizes, include lists, overlap, roster minimum, scopes (as const)
    errors.ts                                OPENSTATES_ERROR_CODES and the error classes of §5
    client/dtos.ts                           zod DTO schemas + inferred types: jurisdiction/session/downloads, person, bill,
                                             sponsorship, action, version, vote event, person vote, page envelope
    client/urls.ts                           pure URL builders (repeated `include`/`id`/`identifier`, fixed parameter order)
    client/open-states-client.ts             createOpenStatesClient: getJurisdiction, listPeople, listBills (async page generators)
    client/fixtures/                         recorded exchanges (M1-03 `recordingFetch` format), see §8
    bulk/zip-archive.ts                      readZipArchive: central-directory reader over node:zlib (stored + deflate, CRC-32)
    bulk/csv.ts                              parseCsv (RFC 4180, CRLF or LF, quoted newlines) and csvToTable (header-keyed)
    bulk/python-literals.ts                  parsePythonStringList (`['a', "b's"]`), parsePythonBoolean (`True`/`False`)
    bulk/bulk-csv-files.ts                   per-file suffix, required columns, presence rule (always / optional / with-votes)
    bulk/read-bulk-csv-archive.ts            README check (state, session, Generated At, format 2.x) → typed tables
    bulk/assemble-bulk-bill-records.ts       joins the tables → OpenStatesBillRecord[] plus per-bill failures
    bulk/fixtures/                           python-written container zips + the trimmed real 2026 session zip, see §8
    records/bill-record.ts                   OpenStatesBillRecord and child record types, OpenStatesRawEnvelope
    records/api-bill-record.ts               toBillRecordFromApi(dto): the API adapter's normalisation (pure)
    map/map-sessions.ts                      jurisdiction DTO → legislative_sessions rows + derived active session
    map/map-person.ts                        person DTO → LegislatorDraft (+ identifiers, seat) or skipped
    map/assign-slugs.ts                      assignLegislatorSlugs: keep existing, else base, else base + short id (pure)
    map/map-bill.ts                          OpenStatesBillRecord → Result<BillBundle, BillMappingFailure>
    map/map-vote.ts                          vote record → vote row + positions; option mapping; counts
    map/motion-kind.ts                       parseMotionKind(motionText) with an ordered pattern table
    map/roll-call.ts                         parseRollCallPdfUrl, buildVoteKey (natural key)
    map/bill-identifier.ts                   parseIndianaBillIdentifier('HB 1001') → { billType, number, display }
    map/version-key.ts                       IGA print-version name from a PDF URL ('HB1032.02.COMH'), print ordinal
    map/names.ts                             normalizeNameKey, toSlugSegment
    map/party.ts                             normalizePartyName
    map/district-code.ts                     formatIndianaStateDistrictCode(chamber, number) → 'IN-SD-46' | 'IN-HD-07'
    map/term-dates.ts                        Indiana general-election calendar; deriveTermStart / deriveTermEnd with a basis (pure)
    map/content-hash.ts                      canonical JSON + sha256 of a vote record (votes.content_sha256)
    resolve/voter-directory.ts               VoterDirectory from legislator rows; resolveByPersonId, resolveName (tiers)
    resolve/resolve-vote-positions.ts        per-vote resolution: person id → name tiers → presiding officer → previous
    load/load-sessions.ts                    upsert on (level, identifier), date-preserving; single active session
    load/load-people.ts                      legislator + identifiers + term reconciliation per legislator; deactivation
    load/load-bill-bundle.ts                 one transaction per bill: bill, three child sets, votes (per-bill set), positions
    load/read-voter-directory.ts             reads openstates legislators + terms (+ raw other_names) for the resolver
    load/read-existing-bill-state.ts         stored source_updated_at, vote hashes, previous position resolutions (one query set per bill)
    load/reresolve-unresolved.ts             DB-only pass: resolve positions/sponsorships whose legislator_id is null
    command/indiana-options.ts               zod schema for the CLI flags, mutual exclusions, BillSyncMode
    command/daily-budget.ts                  remaining-budget computation, stop classification (budget vs server 429)
    command/run-indiana-ingest.ts            orchestration of the steps, runs, report
    command/indiana-report.ts                IndianaIngestReport type and its text rendering
    command/register-indiana-command.ts      commander wiring: flags → options, dependencies, exit codes
```

Coordination with parallel cards: `src/cli.ts` and `src/runs/ingest-run-log.ts` are the only files
M1-04/05 might also create. Everything else lives under `src/openstates/`, so merges stay mechanical.
`ingest` owns no error base; errors extend `JustUsError` from `@just-us/shared` with an `OPENSTATES_`
code prefix.

## 3. Public interfaces

Real TypeScript against zod 4, `@just-us/db` (M1-02 branch) and `@just-us/shared` (M1-03 design).
`readonly` throughout, explicit return types, no `enum`, no parameter properties, `.js` relative
imports. Bodies are omitted except where the logic *is* the contract.

### 3.1 Constants and vocabularies (`openstates/constants.ts`)

```ts
import type { Chamber, VoteOption } from '@just-us/db';
import { KNOWN_HOSTS } from '@just-us/shared';

export const INDIANA_JURISDICTION_ID = 'ocd-jurisdiction/country:us/state:in/government' as const;
export const OPENSTATES_API_ORIGIN = `https://${KNOWN_HOSTS.openStates}` as const;
export const OPENSTATES_BULK_ORIGIN = `https://${KNOWN_HOSTS.openStatesData}` as const;

/** Server-enforced caps (api/bills.py max_per_page 20, api/people.py 50). Out of range is a 400. */
export const OPENSTATES_PAGE_SIZE = { bills: 20, people: 50 } as const;
/** `identifier=` is repeatable up to 20 per request; `id=` batches follow the people page size. */
export const OPENSTATES_MAX_IDENTIFIERS_PER_REQUEST = 20;
export const OPENSTATES_MAX_PERSON_IDS_PER_REQUEST = OPENSTATES_PAGE_SIZE.people;

/** Sent as repeated `include=` parameters (F2). `votes` is mandatory: its presence makes the vote set authoritative. */
export const OPENSTATES_BILL_INCLUDES = [
  'sponsorships', 'abstracts', 'other_titles', 'other_identifiers', 'actions', 'sources',
  'documents', 'versions', 'votes',
] as const;
/** `offices` and `sources` are not requested: no column uses them and contact features are out of MVP scope. */
export const OPENSTATES_PERSON_INCLUDES = ['other_names', 'other_identifiers', 'links'] as const;
export const OPENSTATES_JURISDICTION_INCLUDES = ['legislative_sessions'] as const; // also eager-loads downloads[]
export const OPENSTATES_BILL_SORT = 'updated_desc' as const; // see §4.4 for why not updated_asc

export const INCREMENTAL_OVERLAP_MS = 86_400_000; // CLAUDE.md: last successful watermark minus one day
export const INDIANA_TIME_ZONE = 'America/Indiana/Indianapolis' as const;
export const INDIANA_LEGISLATURE_SEATS = 150;
/** Fewer current legislators than this means an upstream problem: nobody is deactivated. */
export const MINIMUM_CURRENT_ROSTER_SIZE = 135; // 90 % of 150

export const INDIANA_INGEST_SCOPES = { sessions: 'indiana:sessions', people: 'indiana:people' } as const;
export function indianaBillsScope(sessionIdentifier: string): `indiana:bills:${string}` {
  return `indiana:bills:${sessionIdentifier}`;
}

export const OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION = { lower: 'house', upper: 'senate' } as const satisfies Readonly<Record<string, Chamber>>;
export const SESSION_CLASSIFICATION_BY_OPENSTATES = { primary: 'regular', special: 'special', '': 'regular' } as const;

export const INDIANA_BILL_TYPES = ['hb', 'sb', 'hjr', 'sjr', 'hcr', 'scr', 'hr', 'sr'] as const;
export type IndianaBillType = (typeof INDIANA_BILL_TYPES)[number];

/** Indiana: authors/coauthors sit in the chamber of origin, sponsors/cosponsors in the second chamber. */
export const SPONSORSHIP_ROLES = {
  author: { chamberOfOrigin: true },
  coauthor: { chamberOfOrigin: true },
  sponsor: { chamberOfOrigin: false },
  cosponsor: { chamberOfOrigin: false },
} as const;
export type SponsorshipRole = keyof typeof SPONSORSHIP_ROLES;

/** Open States option vocabulary → vote_option. Indiana produces only yes / no / excused / not voting. */
export const OPENSTATES_VOTE_OPTION_MAP = {
  yes: 'yes', no: 'no', 'not voting': 'not_voting', excused: 'excused',
  absent: 'not_voting', abstain: 'present', paired: 'other', other: 'other',
} as const satisfies Readonly<Record<string, VoteOption>>;

export const OPENSTATES_VOTE_RESULT_PASSED = { pass: true, fail: false } as const;

/** Normalised voter names that denote the presiding officer rather than a person (§3.9). */
export const PRESIDING_OFFICER_NAME_KEYS = { house: ['mr speaker', 'madam speaker'], senate: [] } as const satisfies Readonly<Record<Chamber, readonly string[]>>;

/** sysexits EX_TEMPFAIL for "stopped cleanly on quota; run again after the reset". */
export const EXIT_CODES = { success: 0, failure: 1, retryLater: 75 } as const;
```

### 3.2 DTOs (`openstates/client/dtos.ts`)

The API omits `null` fields (`response_model_exclude_none`), so every nullable field is `.nullish()`.
Every included collection we request is **required**: an omitted array means the include was not
honoured, and a set replacement must never run on it. Objects are `.loose()` so upstream additions do
not break parsing. The schemas follow the OpenAPI document and `api/schemas.py`; per CLAUDE.md they are
re-derived from recorded responses when the key arrives (§8).

```ts
import { z } from 'zod';

/** '2026-02-27T19:43:22.123456+00:00' → '2026-02-27T19:43:22.123Z'. Naive values are read as UTC;
 *  fractional seconds are truncated to milliseconds before Date parsing. */
export const openStatesInstantSchema = z.iso.datetime({ offset: true, local: true }).transform(toUtcInstantIso);
export declare function toUtcInstantIso(value: string): string;

const OCD_ID = (type: 'bill' | 'person' | 'vote') =>
  new RegExp(`^ocd-${type}/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$`);

export const openStatesDataExportSchema = z.object({
  created_at: z.string(), updated_at: z.string(), data_type: z.string(), url: z.url(),
}).loose();

export const openStatesLegislativeSessionSchema = z.object({
  identifier: z.string().min(1),          // '2025', '2026', later '2027', '2027ss1'
  name: z.string().min(1),                // '2026 Regular Session'
  classification: z.string(),             // 'primary' | 'special' | ''
  start_date: z.string(),                 // 'YYYY-MM-DD' or ''
  end_date: z.string(),
  downloads: z.array(openStatesDataExportSchema).nullish(),
}).loose();

export const openStatesJurisdictionSchema = z.object({
  id: z.literal(INDIANA_JURISDICTION_ID),
  name: z.string(),
  latest_bill_update: z.string(),          // freshness signal, logged in the report
  latest_people_update: z.string(),
  legislative_sessions: z.array(openStatesLegislativeSessionSchema).min(1),
}).loose();
export type OpenStatesJurisdictionDto = z.output<typeof openStatesJurisdictionSchema>;

const openStatesCurrentRoleSchema = z.object({
  title: z.string(),
  org_classification: z.string(),         // 'upper' | 'lower' | 'executive' | …, checked by the mapper
  district: z.union([z.string(), z.number().int()]).nullish()
    .transform((district) => (district === null || district === undefined ? null : String(district).trim())),
  division_id: z.string().nullish(),
}).loose();

const openStatesCompactPersonSchema = z.object({ id: z.string().regex(OCD_ID('person')), name: z.string(), party: z.string() }).loose();

export const openStatesPersonSchema = z.object({
  id: z.string().regex(OCD_ID('person')),
  name: z.string().min(1),
  party: z.string(),
  current_role: openStatesCurrentRoleSchema.nullish(),   // absent for former members fetched by id (F5)
  given_name: z.string(),
  family_name: z.string(),
  image: z.string(),
  email: z.string(),
  updated_at: openStatesInstantSchema,
  openstates_url: z.string(),
  other_names: z.array(z.object({ name: z.string(), note: z.string() }).loose()),        // required (S1)
  other_identifiers: z.array(z.object({ identifier: z.string(), scheme: z.string() }).loose()),
  links: z.array(z.object({ url: z.string(), note: z.string().nullish() }).loose()),
}).loose();
export type OpenStatesPersonDto = z.output<typeof openStatesPersonSchema>;

const openStatesOrganizationRefSchema = z.object({ id: z.string(), name: z.string(), classification: z.string() }).loose();
const openStatesLinkSchema = z.object({ url: z.string(), note: z.string().nullish() }).loose();

export const openStatesVoteEventSchema = z.object({
  id: z.string().regex(OCD_ID('vote')),             // regenerates when motion_text/start_date change: kept in raw only
  identifier: z.string(),                           // '' for Indiana
  motion_text: z.string().min(1),                   // 'HB 1065 - Niemeyer - 3rd Reading'
  motion_classification: z.array(z.string()).nullish(), // always ['passage'] for Indiana
  start_date: z.string().min(10),                   // '2026-02-24T11:35:46-05:00'
  result: z.string(),                               // 'pass' | 'fail'
  organization: openStatesOrganizationRefSchema,    // classification 'lower' | 'upper'
  votes: z.array(z.object({
    id: z.string(), option: z.string(), voter_name: z.string().min(1),
    voter: openStatesCompactPersonSchema.nullish(), // null when Open States could not resolve the name
  }).loose()),
  counts: z.array(z.object({ option: z.string(), value: z.number().int().nonnegative() }).loose()),
  sources: z.array(openStatesLinkSchema),           // [0].url is the roll-call PDF (F4)
}).loose();

export const openStatesBillSchema = z.object({
  id: z.string().regex(OCD_ID('bill')),
  session: z.string(),
  identifier: z.string().min(1),                    // 'HB 1001', 'SJR 2', 'HCR 1'
  title: z.string(),
  from_organization: openStatesOrganizationRefSchema,
  classification: z.array(z.string()),
  subject: z.array(z.string()),
  updated_at: openStatesInstantSchema,
  openstates_url: z.string(),
  abstracts: z.array(z.object({ abstract: z.string(), note: z.string() }).loose()),
  sources: z.array(openStatesLinkSchema),
  sponsorships: z.array(z.object({
    id: z.string(), name: z.string().min(1), entity_type: z.string(), primary: z.boolean(),
    classification: z.string(), person: openStatesCompactPersonSchema.nullish(),
  }).loose()),
  actions: z.array(z.object({
    id: z.string(), organization: openStatesOrganizationRefSchema, description: z.string(),
    date: z.string().min(10), classification: z.array(z.string()), order: z.number().int().nonnegative(),
  }).loose()),
  versions: z.array(z.object({
    id: z.string(), note: z.string(), date: z.string(),
    links: z.array(z.object({ url: z.string(), media_type: z.string() }).loose()),
  }).loose()),
  votes: z.array(openStatesVoteEventSchema),
}).loose();
export type OpenStatesBillDto = z.output<typeof openStatesBillSchema>;

/** Parsed by getJson; items are left `unknown` and parsed one by one (R2). */
export const openStatesPageEnvelopeSchema = z.object({
  results: z.array(z.unknown()),
  pagination: z.object({
    per_page: z.number().int(), page: z.number().int(), max_page: z.number().int().nonnegative(),
    total_items: z.number().int().nonnegative(),
  }),
});
```

### 3.3 URL builders and client (`client/urls.ts`, `client/open-states-client.ts`)

```ts
export type OpenStatesBillsQuery =
  | { readonly kind: 'session'; readonly session: string }
  | { readonly kind: 'updated-since'; readonly session: string; readonly updatedSince: Date }   // sent as 'YYYY-MM-DDTHH:MM:SS+00:00'
  | { readonly kind: 'action-since'; readonly session: string; readonly actionSince: string }  // 'YYYY-MM-DD' (string compare upstream)
  | { readonly kind: 'identifiers'; readonly session: string; readonly identifiers: readonly string[] }; // 1–20

export type OpenStatesPeopleQuery =
  | { readonly kind: 'current' }                                    // jurisdiction=…: current members only
  | { readonly kind: 'ids'; readonly ids: readonly string[] };      // 1–50 ocd-person ids, any status (F5)

/** Parameter order is fixed (jurisdiction, session, filter, sort, include…, per_page, page) so fixture hashes are stable. */
export function buildJurisdictionUrl(): URL; // …/jurisdictions/ocd-jurisdiction/country:us/state:in/government?include=legislative_sessions
export function buildBillsUrl(query: OpenStatesBillsQuery, page: number): URL;
export function buildPeopleUrl(query: OpenStatesPeopleQuery, page: number): URL;
/** Seconds precision with an explicit offset; Python's fromisoformat accepts it on every supported version. */
export function formatUpdatedSince(instant: Date): string;

export interface OpenStatesRecordParseFailure {
  readonly index: number;                 // position within the page
  readonly openstatesId: string | null;   // results[i].id when it is a string
  readonly issues: readonly SchemaIssueSummary[]; // from @just-us/shared (R2), first 5
}
export type OpenStatesItem<T> = Result<T, OpenStatesRecordParseFailure>;

export interface OpenStatesPage<T> {
  readonly page: number;
  readonly maxPage: number;
  readonly totalItems: number;
  readonly items: readonly OpenStatesItem<T>[];
  readonly meta: HttpResponseMeta;        // fetchedAt → bills.detail_fetched_at
}

export interface OpenStatesClient {
  readonly getJurisdiction: () => Promise<HttpSuccess<OpenStatesJurisdictionDto>>;
  /** Pages 1…max_page (re-read from each response). Throws what HttpClient throws; a miss is a bug (HttpMissError). */
  readonly listPeople: (query: OpenStatesPeopleQuery) => AsyncGenerator<OpenStatesPage<OpenStatesPersonDto>, void, undefined>;
  readonly listBills: (query: OpenStatesBillsQuery) => AsyncGenerator<OpenStatesPage<OpenStatesBillDto>, void, undefined>;
}

export interface OpenStatesClientOptions {
  readonly http: HttpClient;                                   // the process's single client (M1-03 rule 1)
  readonly apiKey: Secret<'OPENSTATES_API_KEY'> | undefined;   // R1: optional in env
  readonly signal?: AbortSignal;
}
/** Throws OpenStatesApiKeyMissingError when apiKey is undefined. Sends `X-API-KEY: apiKey.reveal()` on every request. */
export function createOpenStatesClient(options: OpenStatesClientOptions): OpenStatesClient;
```

### 3.4 Adapter-neutral records (`records/bill-record.ts`, `records/api-bill-record.ts`)

Both adapters produce exactly this, and the mapper reads nothing else. Fields that exist in only one
source are nullable and documented. Everything the mapper derives (latest action, introduced date,
chamber, keys) it derives from these fields, so an API run and a bulk run of the same bill produce the
same rows apart from `raw`, `source_updated_at` and `detail_fetched_at`.

```ts
export const RAW_ADAPTERS = ['openstates-api-v3', 'openstates-bulk-csv-2'] as const;
export type RawAdapter = (typeof RAW_ADAPTERS)[number];
/** What lands in bills.raw / votes.raw: the source record as received, tagged with its adapter. */
export interface OpenStatesRawEnvelope {
  readonly adapter: RawAdapter;
  readonly payload: unknown;   // API: the bill object minus `votes` (votes.raw holds each vote); bulk: the joined CSV rows
}

export interface OpenStatesBillRecord {
  readonly openstatesBillId: string;                    // 'ocd-bill/…' → bills.source_id
  readonly sessionIdentifier: string;                   // '2026'
  readonly identifier: string;                          // 'HB 1001'
  readonly title: string;
  readonly classification: readonly string[];           // ['bill']
  readonly subjects: readonly string[];
  readonly originOrganizationClassification: string;    // 'lower' | 'upper' expected
  readonly updatedAt: string | null;                    // ISO instant: API updated_at; bulk: export Generated At (S2)
  readonly openstatesUrl: string | null;                // API only
  readonly sources: readonly OpenStatesLinkRecord[];    // IGA bill page + IGA API link
  readonly sponsorships: readonly OpenStatesSponsorshipRecord[];
  readonly actions: readonly OpenStatesActionRecord[];
  readonly versions: readonly OpenStatesVersionRecord[];
  /** null = the source did not provide the bill's vote set; existing votes are then left untouched. */
  readonly votes: readonly OpenStatesVoteRecord[] | null;
  readonly fetchedAt: string;                           // API page fetchedAt; bulk: Generated At → detail_fetched_at
  readonly raw: OpenStatesRawEnvelope;
}
export interface OpenStatesLinkRecord { readonly url: string; readonly note: string }
export interface OpenStatesSponsorshipRecord {
  readonly name: string;                 // 'Greg Walker' (IGA first + last)
  readonly classification: string;       // 'author' | 'coauthor' | 'sponsor' | 'cosponsor' expected
  readonly primary: boolean;
  readonly entityType: string;           // 'person'
  readonly personId: string | null;      // resolved by Open States, or null
}
export interface OpenStatesActionRecord {
  readonly order: number;
  readonly date: string;                 // 'YYYY-MM-DD' (Indiana is date-only)
  readonly description: string;
  readonly classification: readonly string[];
  readonly organizationClassification: string | null; // 'lower' | 'upper' | 'executive'; null if the bulk org id is unknown
  readonly raw: unknown;
}
export interface OpenStatesVersionRecord {
  readonly note: string;                 // 'Introduced House Bill (H)'
  readonly date: string;                 // '' for Indiana
  readonly links: readonly { readonly url: string; readonly mediaType: string }[];
}
export interface OpenStatesVoteRecord {
  readonly openstatesVoteId: string | null;          // 'ocd-vote/…' (both adapters have it), raw only
  readonly motionText: string;
  readonly motionClassification: readonly string[];
  readonly startDate: string;                        // '2026-02-24T11:35:46-05:00'
  readonly result: string;                           // 'pass' | 'fail'
  readonly organizationClassification: string;       // 'lower' | 'upper'
  readonly counts: readonly { readonly option: string; readonly value: number }[];
  readonly positions: readonly { readonly option: string; readonly voterName: string; readonly voterPersonId: string | null }[];
  readonly sources: readonly OpenStatesLinkRecord[];
  readonly raw: OpenStatesRawEnvelope;
}

/** API adapter. Pure; `fetchedAt` comes from the page meta. */
export function toBillRecordFromApi(bill: OpenStatesBillDto, fetchedAt: string): OpenStatesBillRecord;
```

### 3.5 Bulk CSV adapter (`bulk/*`)

```ts
// bulk/zip-archive.ts — Node 24 supplies the hard parts: zlib.inflateRawSync and zlib.crc32.
export const MAX_BULK_UNCOMPRESSED_BYTES = 536_870_912; // 512 MiB zip-bomb guard (~20× an expected session)
export type ZipArchiveProblem =
  | { readonly kind: 'not-a-zip' }                                         // no end-of-central-directory record
  | { readonly kind: 'truncated'; readonly structure: 'eocd' | 'central-directory' | 'local-header' | 'entry-data' }
  | { readonly kind: 'unsupported'; readonly feature: 'zip64' | 'multi-disk' | 'encrypted' | 'compression-method'; readonly entry: string | null }
  | { readonly kind: 'crc-mismatch' | 'size-mismatch' | 'duplicate-entry'; readonly entry: string }
  | { readonly kind: 'too-large'; readonly totalBytes: number };
/**
 * EOCD scan (last 65,557 bytes) → central directory → per entry: local header name/extra lengths locate the
 * data; method 0 copies, method 8 inflates (maxOutputLength = declared size); CRC-32 and size verified.
 * Directory entries are skipped. Every offset is bounds-checked before it is read.
 */
export function readZipArchive(
  archive: Uint8Array,
  options?: { readonly maxUncompressedBytes?: number },   // default MAX_BULK_UNCOMPRESSED_BYTES; tests pass a small limit
): Result<ReadonlyMap<string, Uint8Array>, ZipArchiveProblem>;

// bulk/csv.ts — the dialect of Python's csv module (',' / '"' / '""', CRLF or LF, quoted newlines, UTF-8).
export interface CsvSyntaxProblem { readonly line: number; readonly message: string }
export function parseCsv(text: string): Result<readonly (readonly string[])[], CsvSyntaxProblem>;
export interface CsvTable { readonly header: readonly string[]; readonly records: readonly Readonly<Record<string, string>>[] }
/** Row 1 is the header; each row must have exactly header.length cells (else CsvSyntaxProblem with its line). */
export function csvToTable(rows: readonly (readonly string[])[]): Result<CsvTable, CsvSyntaxProblem>;

// bulk/python-literals.ts — Django `.values()` rows through csv.DictWriter are str()'d (F3).
export interface PythonLiteralProblem { readonly literal: string; readonly message: string }
/** `[]`, `['bill']`, `['A', "CHILD'S"]` with \\ \' \" \n \r \t \xhh \uhhhh \Uhhhhhhhh escapes; '' → []. */
export function parsePythonStringList(literal: string): Result<readonly string[], PythonLiteralProblem>;
/** 'True' | 'False' only. */
export function parsePythonBoolean(literal: string): Result<boolean, PythonLiteralProblem>;

// bulk/bulk-csv-files.ts — what the exporter writes (bulk_export.py) and what we require.
export const BULK_CSV_FORMAT_MAJOR_VERSION = '2';          // README "CSV Format Version: 2.1"
/** 'always': absence ⇒ BULK_FORMAT error (a session with bills always has them).
 *  'optional': absence ⇒ empty (abstracts) or "votes not provided" (votes: existing votes untouched).
 *  'with-votes': required whenever votes.csv is present. Columns listed are the ones we read; extra columns are ignored. */
export const BULK_CSV_FILES = {
  bills:            { suffix: 'bills',              presence: 'always',     columns: ['id', 'identifier', 'title', 'classification', 'subject', 'session_identifier', 'organization_classification'] },
  billAbstracts:    { suffix: 'bill_abstracts',     presence: 'optional',   columns: ['bill_id', 'abstract', 'note'] },
  billActions:      { suffix: 'bill_actions',       presence: 'always',     columns: ['bill_id', 'organization_id', 'description', 'date', 'classification', 'order'] },
  billSources:      { suffix: 'bill_sources',       presence: 'always',     columns: ['bill_id', 'url', 'note'] },
  billSponsorships: { suffix: 'bill_sponsorships',  presence: 'always',     columns: ['bill_id', 'name', 'entity_type', 'person_id', 'primary', 'classification'] },
  billVersions:     { suffix: 'bill_versions',      presence: 'always',     columns: ['id', 'bill_id', 'note', 'date'] },
  billVersionLinks: { suffix: 'bill_version_links', presence: 'always',     columns: ['version_id', 'media_type', 'url'] },
  votes:            { suffix: 'votes',              presence: 'optional',   columns: ['id', 'motion_text', 'motion_classification', 'start_date', 'result', 'organization_id', 'bill_id', 'session_identifier'] },
  votePeople:       { suffix: 'vote_people',        presence: 'with-votes', columns: ['vote_event_id', 'option', 'voter_name', 'voter_id'] },
  voteCounts:       { suffix: 'vote_counts',        presence: 'with-votes', columns: ['vote_event_id', 'option', 'value'] },
  voteSources:      { suffix: 'vote_sources',       presence: 'with-votes', columns: ['vote_event_id', 'url', 'note'] },
  organizations:    { suffix: 'organizations',      presence: 'always',     columns: ['id', 'classification'] },
} as const;
/** Entry path inside the zip: 'in/2026/in_2026_vote_people.csv'. */
export function bulkCsvEntryPath(state: string, session: string, suffix: string): string;

export interface BulkCsvReadme {
  readonly state: string;            // 'in'
  readonly session: string;          // '2026'
  readonly generatedAt: string;      // 'Generated At: 2026-09-26 03:12:45.123456' (naive UTC) → ISO instant
  readonly formatVersion: string;    // '2.1'
}
export type BulkFormatProblem =
  | { readonly kind: 'readme'; readonly message: string }                       // missing, unparseable, wrong state, major ≠ 2
  | { readonly kind: 'missing-file'; readonly file: string }
  | { readonly kind: 'missing-columns'; readonly file: string; readonly columns: readonly string[] }
  | { readonly kind: 'csv-syntax'; readonly file: string; readonly problem: CsvSyntaxProblem }
  | { readonly kind: 'encoding'; readonly file: string };                       // not valid UTF-8
export interface BulkCsvTables {
  readonly readme: BulkCsvReadme;
  readonly tables: { readonly [File in keyof typeof BULK_CSV_FILES]: CsvTable | null }; // null = file absent (allowed by presence)
}
export function readBulkCsvArchive(entries: ReadonlyMap<string, Uint8Array>): Result<BulkCsvTables, BulkFormatProblem>;

// bulk/assemble-bulk-bill-records.ts
export interface BulkAssembly {
  readonly records: readonly OpenStatesBillRecord[];   // sorted by identifier; votes null when votes.csv is absent
  readonly failures: readonly BillMappingFailure[];    // unparseable Python literal, bad `order`, unknown vote org id…
  readonly votesWithoutBill: number;                   // Indiana has none; counted and skipped
}
/** Joins by bill_id / version_id / vote_event_id; organization_id → organizations.classification. Pure. */
export function assembleBulkBillRecords(tables: BulkCsvTables): BulkAssembly;
```

### 3.6 Session and people mappers (`map/map-sessions.ts`, `map/map-person.ts`, …)

```ts
export interface SessionMapping {
  readonly rows: readonly LegislativeSessionInsert[];  // level 'state'; raw = the session DTO including downloads[]
  readonly activeIdentifier: string;
  readonly issues: readonly MappingIssue[];            // unrecognised classification (passed through as text)
}
/**
 * One row per session. classification: primary/'' → 'regular', special → 'special'. start_on/end_on from
 * 'YYYY-MM-DD' ('' → null). source_updated_at null (sessions carry no timestamp). is_active: exactly one
 * row, the session with the latest start_date (ties → greatest identifier) — F1.
 */
export function mapJurisdictionSessions(jurisdiction: OpenStatesJurisdictionDto): SessionMapping;

export interface LegislatorDraft {
  readonly row: Omit<LegislatorInsert, 'id' | 'slug' | 'createdAt' | 'updatedAt'> & SourceKeyFields;
  readonly baseSlug: string;                                   // toSlugSegment(name): 'andrea-hunley', 'jd-ford'
  readonly identifiers: readonly { readonly scheme: 'openstates' | 'iga'; readonly value: string }[];
  readonly seat: { readonly chamber: Chamber; readonly districtCode: string } | null;
  readonly issues: readonly MappingIssue[];
}
export type PersonMapping =
  | { readonly kind: 'legislator'; readonly draft: LegislatorDraft }
  | { readonly kind: 'skipped'; readonly personId: string; readonly reason: 'non-legislative-role' };
/**
 * 'current' (from /people?jurisdiction): is_active true; seat from current_role (upper → senate, lower →
 * house; district '46' → IN-SD-46); executive and other roles → skipped. 'referenced' (from /people?id
 * hydration): is_active false, seat null.
 * Row: level 'state', source 'openstates', source_id = id, display_name = name, given/family ('' → null),
 * party = normalizePartyName(party), image_url = image, email, website_url = first iga.in.gov link else first
 * link else null, source_url = openstates_url, source_updated_at = updated_at, raw = the person DTO.
 * Identifiers: ('openstates', id) plus other_identifiers whose scheme is 'iga' (none today).
 */
export function mapPerson(person: OpenStatesPersonDto, mode: 'current' | 'referenced'): PersonMapping;

/** Keeps every existing slug (URLs never change); new people get baseSlug, or baseSlug-<first 8 hex of the uuid> on collision. */
export function assignLegislatorSlugs(
  drafts: readonly LegislatorDraft[],
  existingSlugBySourceId: ReadonlyMap<string, string>,
  takenSlugs: ReadonlySet<string>,          // every slug in `legislators`, federal included
): ReadonlyMap<string, string>;

/** 'IN-SD-46', 'IN-HD-07', 'IN-HD-100'. Unit-tested against buildIndianaDistrictSeedRows() for all 150 seats. */
export function formatIndianaStateDistrictCode(chamber: Chamber, districtNumber: number): string;
/** '46' → 46 within 1–50 (senate) / 1–100 (house); anything else → Err(reason). */
export function parseIndianaDistrictNumber(district: string, chamber: Chamber): Result<number, string>;
/** 'Democratic'|'Democrat' → 'Democratic', 'Republican', 'Independent', 'Libertarian'; others passed through, recognized false. */
export function normalizePartyName(party: string): { readonly party: string; readonly recognized: boolean };
```

Term dates (`map/term-dates.ts`) follow the schema convention: `end_on` is the **inclusive** last day in
office, and "current on D" ⇔ `start_on ≤ D` and (`end_on` is null or `D ≤ end_on`). The API gives no role
dates (F8), so dates are derived from what is known. Each derived date carries its basis, which the loader
counts and logs.

```ts
/** Indiana general elections: first Tuesday after the first Monday of November, even years (2022-11-08, 2024-11-05, 2026-11-03, 2028-11-07). */
export function indianaGeneralElectionDates(fromYear: number, toYear: number): readonly string[];

export const TERM_DATE_BASES = ['general-election', 'initial-lower-bound', 'run-date'] as const;
export type TermDateBasis = (typeof TERM_DATE_BASES)[number];
export interface DerivedTermDate { readonly date: string; readonly basis: TermDateBasis } // date 'YYYY-MM-DD'

/** P = Indiana-local date of the previous successful `indiana:people` run (null on the first sync); R = this run's date. */
export interface ObservationWindow {
  readonly previousObservedOn: string | null;
  readonly observedOn: string;
  readonly latestStartedSessionStartOn: string | null; // start_on of the latest Indiana session with start_on ≤ R (seed dates survive, F7)
}

/**
 * Start of a newly observed seat:
 *  - first sync (P null): max(latestStartedSessionStartOn, day after the latest general election < R), capped at R,
 *    basis 'initial-lower-bound'. This is exact for everyone seated at the session start or election; it is early
 *    only for members appointed mid-session.
 *  - election-attributable (see isElectionAttributable): G + 1 day, basis 'general-election' (Indiana Constitution
 *    art. 4 §3: terms run "from the day next after their general election"; 2026 → 2026-11-04).
 *  - otherwise (a mid-term appointment first seen in (P, R]): R, basis 'run-date'.
 */
export function deriveTermStart(window: ObservationWindow): DerivedTermDate;

/** After an election, /people is updated by hand, days or weeks late; changes seen this soon after G are attributed to G. */
export const TURNOVER_GRACE_DAYS = 60;
/** G = the latest general election before R. True when P ≤ G (the window straddles the election) or R ≤ G + 1 + TURNOVER_GRACE_DAYS. */
export function isElectionAttributable(window: ObservationWindow): { readonly attributable: boolean; readonly electionOn: string | null };

/**
 * Inclusive last day of a seat that vanished (absent from a complete roster) or changed district/chamber:
 *  - election-attributable and the term started on or before G: G, basis 'general-election' (derivable: the
 *    constitutional last day);
 *  - otherwise: R − 1 day, basis 'run-date' ("the day before the run date": the latest day the member may have
 *    served, per the adopted convention).
 * Never earlier than the term's own start_on (a seat opened and closed within one day keeps end_on = start_on).
 */
export function deriveTermEnd(window: ObservationWindow, termStartOn: string): DerivedTermDate;
```

The two rules pair up: a departing member's `end_on` G and a newcomer's `start_on` G + 1 neither
overlap nor leave a gap, and the same holds for R − 1 and R. Re-elected and hold-over members keep one
open term across an election, because a term row here is continuous service in one seat. A party
switch updates the open term's `party` in place.

### 3.7 Bill mapper (`map/map-bill.ts`)

```ts
export const MAPPING_ISSUE_KINDS = [
  'unresolved-voter', 'unresolved-sponsor', 'unknown-vote-option', 'vote-count-mismatch',
  'vote-key-fallback', 'motion-kind-other', 'unknown-vote-result', 'unknown-sponsorship-role',
  'duplicate-vote-dropped', 'duplicate-position-dropped', 'duplicate-sponsorship-dropped', 'version-key-fallback',
  'unrecognized-party', 'unrecognized-session-classification', 'unusable-district',
] as const;
export type MappingIssueKind = (typeof MAPPING_ISSUE_KINDS)[number];
export interface MappingIssue { readonly kind: MappingIssueKind; readonly detail: string } // detail: ids and names only

/** Fatal for one bill: nothing of that bill is written this run, its previous state stays, the run continues. */
export const BILL_FAILURE_KINDS = [
  'record-schema', 'bulk-reference', 'bill-identifier', 'origin-chamber', 'action-date',
  'duplicate-action-order', 'vote-chamber', 'vote-start-date', 'conflicting-duplicate-vote',
  'conflicting-duplicate-position', 'load-conflict',   // load-conflict: a unique violation rolled back this bill only
] as const;
export type BillFailureKind = (typeof BILL_FAILURE_KINDS)[number];
export interface BillMappingFailure {
  readonly kind: BillFailureKind;
  readonly openstatesBillId: string | null;
  readonly identifier: string | null;
  readonly message: string;
}

export interface BillMappingContext {
  readonly sessionId: string;
  readonly sessionIdentifier: string;
  readonly directory: VoterDirectory;
  readonly previous: PreviousPositionResolutions;       // from readExistingBillState (sticky fallback, §3.9)
}
export interface VoteBundle {
  readonly vote: Omit<VoteInsert, 'id' | 'billId' | 'createdAt' | 'updatedAt'> & SourceKeyFields;
  readonly positions: readonly Omit<VotePositionInsert, 'id' | 'voteId'>[];
}
export interface BillBundle {
  readonly bill: Omit<BillInsert, 'id' | 'createdAt' | 'updatedAt'> & SourceKeyFields;
  readonly sponsorships: readonly Omit<SponsorshipInsert, 'id' | 'billId'>[];
  readonly actions: readonly Omit<BillActionInsert, 'id' | 'billId'>[];
  readonly versions: readonly Omit<BillVersionInsert, 'id' | 'billId' | 'createdAt' | 'updatedAt'>[];
  readonly votes: readonly VoteBundle[] | null;         // null ⇔ record.votes null
  readonly referencedPersonIds: readonly string[];      // sponsor/voter ids absent from the directory → hydration
  readonly issues: readonly MappingIssue[];
}
export function mapBillRecord(record: OpenStatesBillRecord, context: BillMappingContext): Result<BillBundle, BillMappingFailure>;

export function parseIndianaBillIdentifier(identifier: string): Result<{ readonly billType: IndianaBillType; readonly number: number; readonly display: string }, string>;
/** Basename without '.pdf' when it matches {TYPE}{NNNN}.{NN}.{STAGE} ('HB1032.02.COMH'); null otherwise. */
export function parseIgaPrintVersion(url: string): { readonly name: string; readonly printNumber: number } | null;
```

Field derivations (every one is covered by a unit test):

| Column | Derivation |
|---|---|
| `bills.source` / `source_id` | `'openstates'` / `openstatesBillId` |
| `level`, `session_id` | `'state'`, `context.sessionId` |
| `bill_type`, `number`, `identifier` | `parseIndianaBillIdentifier`: `/^(HB\|SB\|HJR\|SJR\|HCR\|SCR\|HR\|SR)\s*0*(\d{1,5})$/i` → `'hb'`, `1001`, `'HB 1001'`. No match → `bill-identifier` failure |
| `slug` | `${billType}-${number}-${sessionIdentifier}` → `hb-1001-2026` |
| `chamber` | `originOrganizationClassification` lower/upper → house/senate; else `origin-chamber` failure |
| `title`, `subjects` | `title`, `subjects`; `official_title`, `policy_area`, `status`, `significance*` null |
| `introduced_on` | date of the action with the lowest `order` (null when no actions) |
| `latest_action_on` / `_text` | date/description of the action with the highest `order`. Derived rather than copied from the API's `latest_action_*`, so both adapters agree |
| `source_url` | first `sources[].url` starting `https://iga.in.gov/legislative/` (the official bill page), else `openstatesUrl`, else null. The brief suggested `openstates_url`, but bulk rows lack it, so API and bulk runs would flip the column; the IGA page is in both and is the official record. `openstates_url` stays in `raw` |
| `source_updated_at` | `updatedAt` (S2) |
| `detail_fetched_at` | `fetchedAt` |
| `raw` | `record.raw` (API: bill object without `votes`) |
| **sponsorships** | `sponsor_name` = name; `role` = classification (unknown values kept, `unknown-sponsorship-role` issue); `is_primary` = primary; `chamber` = origin chamber for author/coauthor, the other chamber for sponsor/cosponsor, null for unknown roles; `legislator_id` via `resolveSponsor`: the person id when present (an id unknown to the directory stays unresolved until hydration, never falls back to names), else the name within that chamber; `source_key` = `${role}:${personId ?? resolvedPersonId ?? 'name:' + normalizeNameKey(name)}`; a repeated `source_key` keeps the first row (`duplicate-sponsorship-dropped`) |
| **actions** | `sequence` = order; `acted_on` = `date.slice(0, 10)` (must match `YYYY-MM-DD`, else `action-date` failure); `acted_at` null; `chamber` lower/upper → house/senate, executive/unknown → null; `description`; `classification`; `source_key` = `order:${order}` (duplicate order → failure); `raw` = the action |
| **versions** | `source_key` = IGA print name from the PDF link (`HB1032.02.COMH`), else `note:${note}\|date:${date}` with `#2…` for repeats (`version-key-fallback`). The brief's note + date alone collides, because Indiana version dates are empty and a stage note can repeat; the print name is IGA's documented stable id; `sequence` = rank by print number, then (date, note); `name` = note; `published_on` = date or null; `links` = `[{ media_type, url }]`; `text_url` = first `application/pdf` link. `text_content`/`text_sha256`/`text_fetched_at` are never written by ingest (M3 owns them). **Leaving them out of the row does not protect them:** the M1-02 primitives set every non-key column from `excluded.*` on conflict, which resets omitted columns to their defaults. Hence request R4 |

### 3.8 Votes (`map/map-vote.ts`, `map/roll-call.ts`, `map/motion-kind.ts`, `map/content-hash.ts`)

```ts
export interface RollCallReference { readonly number: number; readonly chamber: Chamber; readonly pdfUrl: string }
/** Basename /^[A-Z]+\d+\.(\d+)_([HS])\.pdf$/i: 'HB1065.231_S.pdf' → { 231, 'senate' }, 'HB1032.28_H.pdf' → { 28, 'house' }. */
export function parseRollCallPdfUrl(url: string): RollCallReference | null;

export interface VoteKey {
  readonly sourceId: string;                       // votes.source_id
  readonly rollCall: RollCallReference | null;     // → votes.roll_call_number
  readonly kind: 'roll-call' | 'content-hash';
}
/**
 * The natural key of an Open States Indiana vote event (AC 3), independent of every upstream UUID:
 *   roll call:     `in:${session}:${chamber}:rc:${n}`                       e.g. in:2026:senate:rc:231
 *   content hash:  `in:${session}:${chamber}:h:${sha256(billSourceId ⏎ startInstant ⏎ motionKey)[0..16)}`
 * The roll-call form is used when a source URL parses and its H/S letter agrees with the vote's chamber;
 * otherwise the hash form (issue 'vote-key-fallback'). startInstant is the UTC ISO instant (or the bare
 * date when there is no time); motionKey is motion_text lower-cased with whitespace collapsed.
 */
export function buildVoteKey(input: {
  readonly sessionIdentifier: string; readonly chamber: Chamber; readonly billSourceId: string;
  readonly startDate: string; readonly motionText: string; readonly sources: readonly OpenStatesLinkRecord[];
}): VoteKey;

export const MOTION_KINDS = ['third_reading', 'second_reading', 'amendment', 'concurrence', 'conference_report', 'other'] as const;
export type MotionKind = (typeof MOTION_KINDS)[number];
/** First match wins. Order matters: "Conference Committee Report" before "concur"; readings before "amend". */
export const MOTION_KIND_PATTERNS = [
  { kind: 'conference_report', pattern: /\bconference\s+committee\s+report\b|\bccr\b/i },
  { kind: 'concurrence', pattern: /\bconcur(?:s|red|rence)?\b/i },
  { kind: 'third_reading', pattern: /\b(?:3rd|third)\s+reading\b/i },
  { kind: 'second_reading', pattern: /\b(?:2nd|second)\s+reading\b/i },
  { kind: 'amendment', pattern: /\bamend(?:ment|ments|ed)?\b/i },
] as const satisfies readonly { readonly kind: Exclude<MotionKind, 'other'>; readonly pattern: RegExp }[];
export function parseMotionKind(motionText: string): MotionKind;

export function mapVoteOption(option: string): { readonly option: VoteOption; readonly recognized: boolean }; // unknown → 'other'
export interface VoteCountSummary {
  readonly yesCount: number; readonly noCount: number; readonly presentCount: number; readonly notVotingCount: number;
  readonly countedTotal: number;          // Σ counts[].value
  readonly matchesPositions: boolean;     // countedTotal === positions.length and per-option agreement
}
/** yes, no, abstain → present, excused + not voting + absent → not_voting (S2). Missing count options fall back to position tallies. */
export function summarizeVoteCounts(vote: OpenStatesVoteRecord): VoteCountSummary;

export const VOTE_CONTENT_HASH_VERSION = 1;
/** sha256 hex of canonical JSON { version, billSourceId, chamber, startInstant, motionText, result, counts sorted by option,
 *  positions sorted by (voterPersonId ?? '', voterName, option) }. Same input from either adapter → same hash. */
export function computeVoteContentSha256(vote: OpenStatesVoteRecord, billSourceId: string): string;
```

Vote row: `level 'state'`, `chamber` from `organizationClassification` (else `vote-chamber` failure),
`source 'openstates'`, `source_id` / `roll_call_number` from `buildVoteKey`, `session_id`,
`voted_on` = `startDate.slice(0, 10)` (upstream writes local Indianapolis time with its offset, so the
prefix is the legislative date; not `YYYY-MM-DD` → `vote-start-date` failure), `voted_at` = the instant
when a time is present, `question` = motion text, `motion_kind` = `parseMotionKind`,
`motion_classification` as given (`['passage']`), `result` as given, `passed` = `pass`→true /
`fail`→false / else null (`unknown-vote-result`), counts per `summarizeVoteCounts` (mismatch →
`vote-count-mismatch`, a known upstream effect: yes/no come from the IGA API, the rest from the PDF),
`description`, `majority_requirement`, `document_*` and `amendment_number` null, `documents` `[]`,
`source_url` = the roll-call PDF URL, `source_updated_at` null (vote events carry no timestamp),
`content_sha256` = `computeVoteContentSha256`, `raw` = the record's envelope.

Positions: `voter_name` as printed; `option` / `raw_option` from `mapVoteOption`; `party` null
(Open States records no party at vote time; consumers join `terms`); `legislator_id` and `voter_key`
from §3.9: `voter_key` = the resolved or given ocd-person id, else `name:${normalizeNameKey(voterName)}`.
Using the resolved id keeps the key stable when Open States later resolves the same voter. Within one
payload, two vote records with the same key and the same content hash are deduplicated
(`duplicate-vote-dropped`); different hashes → `conflicting-duplicate-vote`. Two positions with one
`voter_key` and the same option → one dropped; different options → `conflicting-duplicate-position`.

### 3.9 Name resolution (`map/names.ts`, `resolve/*`)

Most positions arrive with `voter.id` (API) or `voter_id` (CSV) already resolved by Open States (50/50
on the live sample). The resolver matters for the residue: `Mr. Speaker`, brand-new members, and
same-surname cases that upstream has not curated yet. It is pure. Its input is a directory built once per
run from the `legislators` rows (`raw.other_names`, per S1) and their `terms`.

```ts
/** NFKD, strip combining marks, lower-case, delete . ' ’, turn , - into spaces, collapse whitespace.
 *  'Walker G' → 'walker g'; 'Jackson, L.' → 'jackson l'; 'Ford J.D.' → 'ford jd'; 'Mr. Speaker' → 'mr speaker'. */
export function normalizeNameKey(name: string): string;
/** 'J.D. Ford' → 'jd-ford'; 'La Keisha Jackson' → 'la-keisha-jackson'. */
export function toSlugSegment(name: string): string;

export interface VoterDirectoryEntry {
  readonly legislatorId: string;
  readonly personIds: readonly string[];     // source_id + raw.other_identifiers[scheme = 'openstates'] (merged ids)
  readonly displayName: string;
  readonly givenName: string | null;
  readonly familyName: string | null;
  readonly otherNames: readonly string[];    // raw.other_names[].name
  readonly chambers: readonly Chamber[];     // from all terms; empty = unknown (hydrated former members) → eligible in both chambers
  readonly openTermChamber: Chamber | null;  // current seat (feeds the presiding-officer roster)
}
export interface VoterDirectory {
  readonly entries: readonly VoterDirectoryEntry[];
  readonly byPersonId: ReadonlyMap<string, VoterDirectoryEntry>;
  readonly byTierKey: { readonly [Tier in NameMatchTier]: ReadonlyMap<string, readonly VoterDirectoryEntry[]> };
}
export function buildVoterDirectory(entries: readonly VoterDirectoryEntry[]): VoterDirectory;

/** Keys per entry, most specific tier first:
 *  alias:       display name, each other_name, `${given} ${family}`             ('greg walker', 'walker g' when curated)
 *  generated:   `${family} ${g}`, `${family} ${compactGiven}` (≤ 3 letters), `${g} ${family}`  ('walker g', 'ford jd', 'g walker')
 *  family-name: `${family}`                                                     ('leising', 'garcia wilburn') */
export const NAME_MATCH_TIERS = ['alias', 'generated', 'family-name'] as const;
export type NameMatchTier = (typeof NAME_MATCH_TIERS)[number];

export type NameResolution =
  | { readonly kind: 'resolved'; readonly legislatorId: string; readonly personId: string; readonly tier: NameMatchTier }
  | { readonly kind: 'unresolved'; readonly reason: 'no-match' | 'ambiguous'; readonly candidateCount: number };

export function resolveByPersonId(directory: VoterDirectory, personId: string): VoterDirectoryEntry | null;
/** The first tier with any chamber-eligible candidate decides: exactly one → resolved; more → 'ambiguous' (no fall-through). */
export function resolveName(directory: VoterDirectory, name: string, chamber: Chamber | null): NameResolution;

export interface PreviousPositionResolutions {
  /** vote source_id → normalizeNameKey(voter_name) → stored resolution (from vote_positions where legislator_id is not null) */
  readonly byVote: ReadonlyMap<string, ReadonlyMap<string, { readonly legislatorId: string; readonly personId: string }>>;
}
export const POSITION_RESOLUTION_METHODS = ['person-id', 'alias', 'generated', 'family-name', 'presiding-officer', 'previous'] as const;
export type PositionResolutionMethod = (typeof POSITION_RESOLUTION_METHODS)[number];
export type PositionResolution =
  | { readonly kind: 'resolved'; readonly legislatorId: string; readonly personId: string; readonly method: PositionResolutionMethod }
  | { readonly kind: 'unresolved'; readonly reason: 'unknown-person-id' | 'no-match' | 'ambiguous' | 'presiding-officer-undetermined' | 'duplicate-legislator' };

export interface VoteResolutionInput {
  readonly voteSourceId: string;
  readonly chamber: Chamber;
  readonly countedTotal: number;                   // VoteCountSummary.countedTotal
  readonly positions: readonly { readonly voterName: string; readonly voterPersonId: string | null }[];
}
/**
 * One resolution per position, in order:
 *  1. person id present → directory. An id the directory does not know stays unresolved ('unknown-person-id') and is
 *     reported for hydration. It never falls through to names, because a departed "Smith" must not resolve to a current one;
 *     hydration plus the re-resolution pass (§4.7) resolve it by id;
 *  2. no person id → resolveName within the vote's chamber;
 *  3. presiding officer: the name key is in PRESIDING_OFFICER_NAME_KEYS[chamber], it is the only such
 *     position, countedTotal === positions.length (no dropped names), and exactly one legislator with an
 *     open term in that chamber is not already resolved in this vote → that legislator. Otherwise
 *     'presiding-officer-undetermined'. This fails closed: any anomaly leaves the position unresolved,
 *     never wrongly attributed;
 *  3–4 apply only to positions without a person id (an id, even an unknown one, is authoritative);
 *  4. previous: the stored resolution for (voteSourceId, name key) if steps 2–3 failed. Once made, an
 *     attribution is never lost to a later roster change;
 *  5. consistency: two positions resolved to one legislator → both 'duplicate-legislator' (unresolved).
 */
export function resolveVotePositions(
  directory: VoterDirectory, input: VoteResolutionInput, previous: PreviousPositionResolutions,
): readonly PositionResolution[];

/** Sponsors: the same fail-closed person-id rule, then resolveName within the role's chamber (see the sponsorship row of §3.7). */
export function resolveSponsor(directory: VoterDirectory, sponsor: OpenStatesSponsorshipRecord, chamber: Chamber | null): PositionResolution;
```

Disambiguator forms and their route to a legislator (all from the research doc's PDFs and YAML):

| Printed name | Key | Resolves via |
|---|---|---|
| `Walker G` / `Walker K` (Senate) | `walker g` / `walker k` | alias (`other_names`), else generated `${family} ${g}` |
| `Jackson, L` (Senate) vs `Jackson, C` (House) | `jackson l` / `jackson c` | alias `Jackson, L.` normalises to the same key; the chamber separates them anyway |
| `Ford J.D.` | `ford jd` | alias, else generated `${family} ${compactGiven}` from given name `J.D.` |
| `Smith, H` / `Smith, V`, `Miller, D` / `Miller, K`, `Pierce, K` / `Pierce, M`, `Johnson, B` | `smith h`, … | alias, else generated |
| `Garcia Wilburn`, `Dant Chesser` | `garcia wilburn`, `dant chesser` | family-name (two-word family names) |
| `Leising`, `Alexander` | `leising`, `alexander` | family-name when unique in the chamber; two Walkers ⇒ `walker` is ambiguous and stays unresolved |
| `Mr. Speaker` | `mr speaker` | presiding officer (step 3), else previous (step 4), else unresolved |

### 3.10 Loaders (`load/*`)

```ts
// load-sessions.ts
export interface SessionsLoadOutcome {
  readonly inserted: number; readonly updated: number;
  readonly sessionIdByIdentifier: ReadonlyMap<string, string>;
}
/** One transaction: insert … on conflict (level, identifier) do update set name, classification, is_active, raw,
 *  source_updated_at, updated_at = now(), start_on = coalesce(legislative_sessions.start_on, excluded.start_on),
 *  end_on = coalesce(…) (F7); then update … set is_active = (identifier = $active) where level = 'state'. */
export function loadSessions(db: DatabaseExecutor, mapping: SessionMapping): Promise<SessionsLoadOutcome>;

// load-people.ts
export interface PeopleLoadInput {
  readonly drafts: readonly LegislatorDraft[];
  readonly slugs: ReadonlyMap<string, string>;        // assignLegislatorSlugs
  readonly window: ObservationWindow;                 // term dates (§3.6)
  readonly deactivateMissing: boolean;                // true only for a complete current roster (§4.2)
}
export interface PeopleLoadOutcome {
  readonly inserted: number; readonly updated: number;
  readonly termsOpened: { readonly [Basis in TermDateBasis]: number };
  readonly termsClosed: { readonly [Basis in TermDateBasis]: number };
  readonly termsUnchanged: number; readonly deactivated: number; readonly seatsUnresolved: number;
}
/** Per legislator, one transaction: upsertBySourceKey(legislators), identifiers upsert on (legislator_id, scheme)
 *  (the table has no uuid id, so replaceChildSet does not apply), term reconciliation. Then, in one transaction and
 *  only when deactivateMissing: every openstates legislator not in drafts → is_active false, open terms closed. */
export function loadPeople(db: DatabaseExecutor, input: PeopleLoadInput): Promise<PeopleLoadOutcome>;

// read-existing-bill-state.ts — one round of reads per bill, feeding the mapper and the loader.
export interface ExistingBillState {
  readonly billId: string;
  readonly storedSourceUpdatedAt: string | null;              // bulk stale guard + 'unchanged' count
  readonly voteContentHashes: ReadonlyMap<string, string | null>; // source_id → content_sha256 (changed/unchanged counts)
  readonly previous: PreviousPositionResolutions;              // sticky resolutions (§3.9 step 4)
}
export function readExistingBillState(db: DatabaseExecutor, billSourceId: string): Promise<ExistingBillState | null>;

// load-bill-bundle.ts
export interface ChildSetCounts { readonly inserted: number; readonly updated: number; readonly deleted: number }
export interface BillLoadOutcome {
  readonly billInserted: boolean;
  readonly sponsorships: ChildSetCounts; readonly actions: ChildSetCounts; readonly versions: ChildSetCounts;
  readonly votesInserted: number; readonly votesChanged: number; readonly votesUnchanged: number; readonly votesDeleted: number;
  readonly positionsWritten: number;
}
/** One transaction for the bill and everything under it (§4.3 step 6). Passes preserveOnConflict (R4):
 *  bills [status, significance, significanceSource], bill_versions [textContent, textSha256, textFetchedAt],
 *  votes [significance, significanceSource]. */
export function loadBillBundle(db: DatabaseExecutor, bundle: BillBundle, existing: ExistingBillState | null): Promise<BillLoadOutcome>;

// read-voter-directory.ts
export function readVoterDirectoryEntries(db: DatabaseExecutor): Promise<readonly VoterDirectoryEntry[]>;

// reresolve-unresolved.ts
export interface UnresolvedNameCount { readonly name: string; readonly chamber: Chamber; readonly count: number }
export interface ReresolutionOutcome {
  readonly positionsResolved: number; readonly sponsorshipsResolved: number;
  readonly positionsUnresolved: number; readonly sponsorshipsUnresolved: number;   // session-wide, after the pass
  readonly unresolvedVoterNames: readonly UnresolvedNameCount[];                  // top 20, session-wide
}
/** DB-only: for the session's openstates positions/sponsorships with legislator_id null, run the resolver again
 *  (grouped by vote, so the presiding-officer rule sees the whole roll call) and update legislator_id. Keys unchanged. */
export function reresolveUnresolved(db: DatabaseExecutor, directory: VoterDirectory, sessionId: string): Promise<ReresolutionOutcome>;
```

### 3.11 Run log and daily budget (`runs/ingest-run-log.ts`, `command/daily-budget.ts`)

```ts
export interface IngestRunStart { readonly source: SourceSystem; readonly scope: string; readonly since: Date | null; readonly startedAt: Date }
export function startIngestRun(db: DatabaseExecutor, start: IngestRunStart): Promise<string>;              // → run id
export function recordIngestRunProgress(db: DatabaseExecutor, runId: string, counts: IngestRunCounts): Promise<void>;
export interface IngestRunFinish {
  readonly status: 'succeeded' | 'failed'; readonly finishedAt: Date; readonly counts: IngestRunCounts;
  readonly watermark: Date | null; readonly error: string | null;   // error: `${code}: ${message}` (log-safe)
}
export function finishIngestRun(db: DatabaseExecutor, runId: string, finish: IngestRunFinish): Promise<void>;
/** Watermark of the most recently started succeeded run of `scope` that has one. */
export function findLastSuccessfulWatermark(db: DatabaseExecutor, scope: string): Promise<Date | null>;
/** started_at of the most recent succeeded run of `scope` (P in §3.6). */
export function findLastSuccessfulRunStart(db: DatabaseExecutor, scope: string): Promise<Date | null>;
/** Σ counts.apiRequests over runs of `source` started at or after `since` (any status; jsonb parsed with zod, missing = 0). */
export function sumApiRequestsSince(db: DatabaseExecutor, source: SourceSystem, since: Date): Promise<number>;

/** Structural subtype of IngestRunCounts, so no change to M1-02's json type is needed. */
export interface IndianaBillsRunCounts extends IngestRunCounts {
  readonly fetched: number; readonly inserted: number; readonly updated: number; readonly unchanged: number;
  readonly skipped: number; readonly failed: number; readonly apiRequests: number;
  readonly votesInserted: number; readonly votesChanged: number; readonly votesUnchanged: number; readonly votesDeleted: number;
  readonly positionsUnresolved: number; readonly sponsorshipsUnresolved: number;  // session-wide after re-resolution
  readonly voteKeyFallbacks: number; readonly motionKindOther: number; readonly voteCountMismatches: number;
  readonly peopleHydrated: number; readonly positionsReresolved: number;
}
export interface IndianaPeopleRunCounts extends IngestRunCounts {
  readonly fetched: number; readonly inserted: number; readonly updated: number; readonly skipped: number; readonly apiRequests: number;
  readonly termsOpened: number; readonly termsClosed: number; readonly termsClosedAtElection: number; readonly deactivated: number;
  readonly seatsUnresolved: number;
}
export interface IndianaSessionsRunCounts extends IngestRunCounts { readonly fetched: number; readonly inserted: number; readonly updated: number; readonly apiRequests: number }

export interface DailyBudgetPlan {
  readonly limit: number;            // OPENSTATES_REQUESTS_PER_DAY (250)
  readonly usedBeforeRun: number;    // sumApiRequestsSince(openstates, today 00:00 UTC)
  readonly remaining: number;        // max(0, limit − usedBeforeRun) → hosts override for v3.openstates.org (R3)
  readonly resetsAt: string;         // next 00:00 UTC
}
export function planDailyBudget(usedBeforeRun: number, now: Date, limit?: number): DailyBudgetPlan;

export type IngestStop =
  | { readonly kind: 'client-daily-budget'; readonly resetsAt: string }  // HttpDailyBudgetExhaustedError (no request sent)
  | { readonly kind: 'server-rate-limited'; readonly endpoint: string }; // HttpRetryExhaustedError whose last attempt was a 429 from v3.openstates.org
/** null for every other error, which is then a failure rather than a clean stop. */
export function classifyIngestStop(error: unknown): IngestStop | null;
```

### 3.12 Command (`command/*`)

```ts
export const indianaIngestFlagsSchema = z.object({
  session: z.string().trim().min(1).optional(),            // default: the derived active session
  since: z.string().trim().min(1).optional(),              // 'YYYY-MM-DD' or ISO date-time with offset
  full: z.boolean().default(false),
  fromBulk: z.string().trim().min(1).optional(),           // local path, or https://data.openstates.org/… only
  bill: z.array(z.string().trim().min(1)).default([]),     // repeatable: --bill "HB 1001" --bill SB164
  dryRun: z.boolean().default(false),
  recordFixtures: z.string().trim().min(1).optional(),     // dev only: swap fetch for M1-03 recordingFetch
}).superRefine((flags, context) => { /* at most one of: since, full, fromBulk, bill (non-empty) */ });
export type IndianaIngestFlags = z.output<typeof indianaIngestFlagsSchema>;

export type BillSyncMode =
  | { readonly kind: 'incremental'; readonly updatedSince: Date; readonly actionSince: string; readonly origin: 'flag' | 'watermark' }
  | { readonly kind: 'full'; readonly origin: 'flag' | 'no-watermark' }
  | { readonly kind: 'bulk'; readonly source: { readonly kind: 'path'; readonly path: string } | { readonly kind: 'url'; readonly url: URL } }
  | { readonly kind: 'identifiers'; readonly identifiers: readonly string[] };
/** Pure. updatedSince = --since, or lastWatermark − INCREMENTAL_OVERLAP_MS; actionSince = its Indiana-local date.
 *  No flag and no watermark → full. Bulk URL must be https on data.openstates.org. */
export function resolveBillSyncMode(flags: IndianaIngestFlags, lastWatermark: Date | null): Result<BillSyncMode, InvalidIngestOptionsError>;

export interface IndianaIngestDependencies {
  readonly db: Database;
  readonly http: HttpClient;                 // one per process, created with the budget override (§4.6)
  readonly openStates: OpenStatesClient;
  readonly budget: DailyBudgetPlan;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly readLocalFile: (path: string) => Promise<Uint8Array>;
}
export function runIndianaIngest(dependencies: IndianaIngestDependencies, flags: IndianaIngestFlags): Promise<IndianaIngestReport>;

export interface StepReport<Counts extends IngestRunCounts> {
  readonly scope: string;
  readonly runId: string | null;             // null in --dry-run (nothing written)
  readonly status: 'succeeded' | 'failed' | 'stopped' | 'skipped';
  readonly counts: Counts;
  readonly watermark: string | null;
  readonly error: string | null;
}
export interface IndianaIngestReport {
  readonly session: string;
  readonly mode: BillSyncMode['kind'];
  readonly dryRun: boolean;
  readonly sessions: StepReport<IndianaSessionsRunCounts>;
  readonly people: StepReport<IndianaPeopleRunCounts>;
  readonly bills: StepReport<IndianaBillsRunCounts>;
  readonly stop: IngestStop | null;
  readonly budget: DailyBudgetPlan & { readonly usedThisRun: number };
  readonly unresolvedVoterNames: readonly UnresolvedNameCount[];      // top 20, session-wide
  readonly otherMotionTexts: readonly { readonly text: string; readonly count: number }[]; // top 20 'other' motion texts
  readonly failures: readonly BillMappingFailure[];                   // first 20; all are logged
  readonly upstreamLatestBillUpdate: string;                          // jurisdiction.latest_bill_update (freshness)
  readonly exitCode: (typeof EXIT_CODES)[keyof typeof EXIT_CODES];
}
export function renderIndianaIngestReport(report: IndianaIngestReport): string;   // human summary on stderr (console.error allowed in CLIs)

/** Wires flags → loadEnv → logger → db → planDailyBudget → createHttpClient({ hosts: { 'v3.openstates.org': { dailyBudget: remaining } },
 *  fetch: recordFixtures ? recordingFetch({ directory }) : undefined }) → createOpenStatesClient → runIndianaIngest → process.exitCode. */
export function registerIndianaCommand(program: Command): void;
```

## 4. Data flow

### 4.0 The command

```
just ingest indiana [--session S] [--since X | --full | --from-bulk P|URL | --bill ID…] [--dry-run] [--record-fixtures DIR]

0. flags (zod; mutual exclusions) → loadEnv → logger → db
   bulk only: read + validate the archive now (zip, README, required files), before any API request
1. budget   usedBeforeRun = Σ apiRequests of today's (UTC) openstates runs → remaining = 250 − used
            → createHttpClient({ hosts: { 'v3.openstates.org': { dailyBudget: remaining } } }) → createOpenStatesClient
2. sessions GET /jurisdictions/{id}?include=legislative_sessions                     1 request    run indiana:sessions
3. target   --session, else (bulk) the archive's session, else the derived active session; unknown → OPENSTATES_SESSION_NOT_FOUND
4. people   GET /people?jurisdiction=…&include=other_names&include=other_identifiers&include=links&per_page=50
                                                                                     ≈3 requests  run indiana:people
5. bills    API pages (20 bills each) | bulk zip (0 Open States requests) | --bill batches of 20
                                                                                     N requests   run indiana:bills:S
6. hydrate  GET /people?id=…×≤50 for referenced ids missing from the DB              0–2          (bills run)
7. re-resolve unresolved positions/sponsorships of session S                        0 (DB only)  (bills run)
8. finish runs, print the report (stderr), exit 0 / 1 / 75
```

Transactions: one for the session list, one per legislator, one for the deactivation sweep, one per
bill (bill + its three child sets + its votes + their positions). Run-progress updates happen between
bills and never inside a bill's transaction.

### 4.1 Sessions

1. `openStates.getJurisdiction()` → `OpenStatesJurisdictionDto` (downloads come with the include).
2. `mapJurisdictionSessions` → rows, one of them active (F1). `raw` keeps the whole session object,
   including `downloads[]`, so a bulk URL is one query away:
   `raw->'downloads'` where `data_type = 'csv'`.
3. `loadSessions` (one transaction). Dates already present are kept (F7). `is_active` is set to exactly
   the derived identifier for every `level = 'state'` row.
4. Run `indiana:sessions`: `counts { fetched, inserted, updated, apiRequests: 1 }`, no watermark. The
   report logs `latest_bill_update` as the upstream freshness signal.

### 4.2 People, terms, turnover

1. `listPeople({ kind: 'current' })`: three pages of 50. Per-record parse failures are counted.
   `mapPerson(dto, 'current')`: executive and other non-chamber roles are skipped and counted. A person
   whose district does not parse is still upserted with `seat: null` (issue `unusable-district`).
2. **Completeness gate.** `deactivateMissing` = (valid legislators = `pagination.total_items` minus
   skipped) and (count ≥ `MINIMUM_CURRENT_ROSTER_SIZE`, 135). If the gate fails, the people who did
   parse are loaded, nobody is deactivated, and the step ends `failed`
   (`OPENSTATES_ROSTER_INCOMPLETE`). The command carries on, because bills do not need a complete
   roster, and exits 1.
3. **Observation window.** R = today's Indiana-local date. P = the Indiana-local date of the last
   *succeeded* `indiana:people` run (null on the first sync). S′ = `start_on` of the latest session with
   `start_on ≤ R`.
4. **Slugs.** One read of `(source, source_id, slug)` for all legislators → `assignLegislatorSlugs`
   (existing slugs never change).
5. **Per legislator** (one transaction): `upsertBySourceKey(legislators)`; identifiers upsert; then
   term reconciliation against the district id for `seat.districtCode` (preloaded
   `code → id` for `cycle = INDIANA_DISTRICT_CYCLE`):
   - an open term in the same district → unchanged (its `party` is updated if it changed);
   - an open term in another district or chamber → close it (`end_on = deriveTermEnd(window, start_on)`),
     then open the new one (`start_on = deriveTermStart(window)`);
   - no open term → open one: `insert … on conflict (legislator_id, district_id, start_on) do update set
     end_on = null`, so a same-day re-run after a mistaken close reopens the row instead of duplicating it;
   - `source_ref = 'openstates:current_role'`, `party` = the normalised party.
6. **Deactivation sweep** (only when the gate passed; one transaction). Every `openstates` legislator not
   in this roster gets `is_active = false`, and each of their open terms gets `end_on = deriveTermEnd`.
   Nothing is ever deleted. Returning people get `is_active = true` and a new term from step 5.
7. Run `indiana:people`: watermark = max person `updated_at`, which is informational because people are
   always synced in full. Counts include terms opened and closed per basis.

**Worked turnover (Nov 2026).** P = 2026-10-30, R = 2026-11-12, G = 2026-11-03. The window straddles
G, so a departing member's term closes with `end_on = 2026-11-03` (basis `general-election`) and a
newcomer's opens with `start_on = 2026-11-04`. Re-elected members keep their open term. If upstream
has not updated `/people` until R = 2026-11-25 (P = 2026-11-12 > G), the 60-day grace still attributes
the change to G. A resignation first seen on 2027-03-10 closes with `end_on = 2027-03-09` (basis
`run-date`, "the day before the run date"). **Known error mode:** a mid-term change inside the
60-day grace (e.g. a senator elected to Congress who resigns in December) is dated to G / G + 1. The
exact fix is the people-repo YAML (open question 5).

**First sync (now).** P is null and R = 2026-09-27. S′ = 2025-11-18 (the seed's 2026 date). The latest
election before R is 2024-11-05, so G + 1 = 2024-11-06, and every current member gets
`start_on = max(2025-11-18, 2024-11-06) = 2025-11-18` (basis `initial-lower-bound`). That is exact in
the "current on D" sense for everyone seated before the 2026 session. It is too early only for members
appointed during it.

### 4.3 Bills through the API (full, incremental, `--bill`)

Per page from `listBills(query)`, per item:

1. A parse failure becomes a `record-schema` failure: counted, logged with its id, not loaded.
2. A bill id already processed in this run is skipped (paging drift or the second stream, §4.4).
3. `toBillRecordFromApi(dto, meta.fetchedAt)`.
4. `readExistingBillState(db, id)`: stored `source_updated_at`, vote hashes, and previous position
   resolutions.
5. `mapBillRecord(record, context)`. A failure is counted and logged, and the bill's previous DB state is
   untouched. The context carries the directory, which was built after step 4.2.
6. `loadBillBundle(db, bundle, existing)`, in **one transaction**:
   1. `upsertBySourceKey(bills, [bill])` → `billId`;
   2. `replaceChildSet` for sponsorships, actions and versions, keyed by `source_key`;
   3. if `bundle.votes !== null`: `upsertBySourceKey(votes, …with billId)`; `replaceChildSet(vote_positions,
      voter_key)` per vote; then `delete from votes where source = 'openstates' and bill_id = $billId and
      source_id <> all($keys)`. This per-bill set replacement is justified in §6: upstream deletes vote
      events it no longer produces, and the bill payload carries its complete vote set. The delete
      cascades to positions and vote summaries.
   4. A unique violation (e.g. two upstream bills claiming `hb-1001-2026`) rolls back that bill only and
      becomes a failure. Any other database error aborts the run.
7. Tallies: inserted, or `updated` vs `unchanged` (stored `source_updated_at` equal to incoming);
   votes inserted, changed or unchanged by `content_sha256`, and deleted; issues by kind; `other`
   motion texts; referenced person ids missing from the directory; max `updated_at`.
8. After each page: `recordIngestRunProgress` with the counts and `apiRequests` (the budget delta since
   the step began).

### 4.4 Incremental: `updated_since` ∪ `action_since`

- Default: `since` = last successful watermark of `indiana:bills:{S}` minus one day. With no
  watermark, the run is a **full** scan. `--since X` overrides it.
- Stream U: `updated_since = since` (`YYYY-MM-DDTHH:MM:SS+00:00`). Stream A:
  `action_since = Indiana-local date of since` (a string compare upstream). Both use
  `sort=updated_desc` and all includes. Ids processed in U are skipped in A.
- **Why the union.** Vote events are imported upstream as separate objects and **do not bump**
  `Bill.updated_at` (research §3). Suppose a roll-call PDF is parsed in a later scrape than the action
  that records it. The bill's `updated_at` then stays at the action's import time and can fall below the
  next run's `updated_since`, so stream U never sees the vote. Stream A keys on the *legislative* date
  instead. A floor roll call almost always has a same-day action (the action that records the vote), so
  the bill's `latest_action_date` is the vote date, and every bill with an action in the window is
  re-fetched with `include=votes`. A vote posted after the window with no new action is caught by the
  weekly `--full` rescan (≈ 50 requests, scheduled in M5), as the plan specifies. A wider `action_since`
  lookback is in §9.
- **Paging drift (F6).** OFFSET paging over `updated_desc` lets a bill updated mid-scan jump to page 1,
  which was already read. It is missed this run, but its new `updated_at` is later than the run's start
  and so falls inside the next run's `since`. Bills pushed to later pages are read twice and deduplicated
  by id. `updated_asc` has the opposite failure: an *unchanged* bill can slide into an already-read page
  and be missed for good, because its old `updated_at` sits below every later `since`.
- **Watermark** on success = max(previous watermark, max `updated_at` seen in U and A). A quiet day never
  resets it.
- `--full`: `session=S`, all pages, same handling, same watermark rule. `--bill`: `identifier=` batches
  of 20. The run records `since` null and carries the previous watermark forward, because a targeted
  refresh proves nothing about other bills.

Request budget: 2026 (about 850–950 bills) is 43–48 pages, plus 1 + 3 + ≤ 2 ≈ **50–55 requests**. A
long session (about 1,300–1,500 bills) is 65–75 pages. Daily incremental runs in session are about
5–25 (U) plus about 5–20 (A) pages. All fit the 250/day default; hourly polling in deadline weeks would
not (M5 scheduling concern).

### 4.5 Bulk backfill (`--from-bulk <path|url>`)

1. Bytes, read **before any API request** (§4.0 step 0), so a bad file costs no quota: a path →
   `readLocalFile`. A URL must be `https://data.openstates.org/…`, fetched with `http.getBytes` (M1-03
   policy for that host: 2 req/s, 300 s timeout). It is not counted against the Open States budget. The URL is in `legislative_sessions.raw->downloads`, or on the bulk page with a
   free Plural login.
2. `readZipArchive` → `readBulkCsvArchive`. README `State` must be `in` and the format major 2. The
   session is README `Session`; `--session`, if given, must equal it (`OPENSTATES_BULK_SESSION_MISMATCH`),
   and it must exist in `legislative_sessions`.
3. `assembleBulkBillRecords` → records sorted by identifier, plus failures. `updatedAt` and `fetchedAt` =
   README `Generated At`. `votes` is null for every record when `votes.csv` is absent (existing votes
   untouched).
4. Per record: `readExistingBillState`. **Stale guard:** stored `source_updated_at` > Generated At means
   the API refreshed this bill after the snapshot, so it is skipped (`skipped`, reason
   `database-newer`). Otherwise map and load exactly as §4.3 steps 5–7. Progress is recorded every 50
   bills.
5. Hydration and re-resolution as §4.7 (hydration uses the API, 0–2 requests).
6. Watermark on success = Generated At. The next API run starts from the snapshot minus one day, which is
   what "bulk for backfill, API for incremental" needs.

Same bill, either adapter: `buildVoteKey`, `source_key`s, derived dates and `content_sha256` all come from
fields both adapters carry. Loading a bill from bulk and later from the API therefore **updates the same
rows** (same ids); only `raw`, `source_updated_at` and `detail_fetched_at` differ.

### 4.6 Daily budget: accounting, clean stop, resume

- **Accounting.** At start: `usedBeforeRun` = Σ `counts.apiRequests` of `openstates` runs started since
  00:00 UTC. The HttpClient gets `dailyBudget = 250 − used` (R3) and enforces 10/min (burst 2) itself
  (M1-03). Each step writes its own `apiRequests` (every attempt counts, retries included, which is
  conservative). Progress rows are updated after every page, so even a killed run leaves its request
  count behind for the next run's sum.
- **Clean stop.** `HttpDailyBudgetExhaustedError` (our counter, thrown before any request) or
  `HttpRetryExhaustedError` whose last attempt was a 429 from `v3.openstates.org` (the server's own
  limit; it sends no `Retry-After`) → `classifyIngestStop` returns a stop. Then:
  - the current step's run is finished `failed` with
    `error = 'OPENSTATES_QUOTA_STOP: <kind>; resets at <ISO>'`, its progress counts, and **no watermark**;
  - remaining API work is `skipped`;
  - the DB-only re-resolution still runs;
  - the report is printed and the exit code is **75** (EX_TEMPFAIL).
- **Resume.** Everything committed before the stop stays; each bill is its own transaction. The next run
  takes its default `since` from the last *successful* watermark, which did not move, so it re-covers the
  window and rewrites already-loaded bills idempotently. A partial `updated_desc` scan has loaded the
  *newest* bills, so its max `updated_at` is not a safe resume point, which is why the watermark stays
  put. The costliest window (a long-session `--full`, ~75 pages) fits in one day's budget, so a stopped
  run always completes after the reset.
- **Projection.** After the first bills page, `max_page` is known. If `remaining < (max_page − 1) + 2`, the
  command warns, then proceeds, because partial progress loads the newest bills first.
- **Concurrency.** Runs take no lock. Two concurrent processes see each other's recorded usage only at
  start, and the server's 429 turns the overrun into a clean stop. M5 schedules a single instance.

### 4.7 Hydrating former members, then re-resolving

1. `referencedPersonIds` from all bundles (sponsor `person.id`, voter ids) not in the directory, in
   batches of 50 → `listPeople({ kind: 'ids' })` → `mapPerson(…, 'referenced')` (inactive, no seat) →
   slugs → `loadPeople({ deactivateMissing: false })`. Ids that `/people?id` does not return stay
   unresolved and counted.
2. Rebuild the directory (`readVoterDirectoryEntries`).
3. `reresolveUnresolved(db, directory, sessionId)`. Every `openstates` position and sponsorship of the
   session with `legislator_id` null is resolved again, grouped by vote so the presiding-officer rule
   sees the whole roll call. Hits are updated in place. Session-wide totals and the top unresolved names
   go into the report and `counts.positionsUnresolved` / `sponsorshipsUnresolved` (AC 4). This pass also
   makes ingestion order irrelevant: aliases curated upstream later fix old positions at the next run,
   without re-fetching bills.

### 4.8 `--dry-run` and `--record-fixtures`

- `--dry-run`: every API call and DB **read** happens (the budget is spent and reported). Nothing is
  written: no `ingest_runs` rows, no loader calls, no hydration fetch (the would-be id count is
  reported), no re-resolution writes. The report shows mapping-level numbers: bills mapped, failures,
  issues by kind, positions unresolved within the mapped bundles. Because dry runs write no run rows,
  later budget sums cannot see their requests; the report prints them.
- `--record-fixtures DIR`: the HttpClient is built with `fetch: recordingFetch({ directory: DIR })`
  (M1-03). Combine it with `--bill` to capture small, targeted exchanges (§8). Recording never runs in
  tests.

### 4.9 `ingest_runs` rows

| Scope | `since` | `watermark` on success | Notes |
|---|---|---|---|
| `indiana:sessions` | null | null | `apiRequests` 1 |
| `indiana:people` | null | max person `updated_at` | started_at of the last succeeded run is P in §4.2 |
| `indiana:bills:{S}` incremental | the `since` used | max(previous, max `updated_at` seen) | default `since` source |
| `indiana:bills:{S}` `--full` | null | max(previous, max seen) | |
| `indiana:bills:{S}` bulk | null | README Generated At | |
| `indiana:bills:{S}` `--bill` | null | previous (carried forward) | |
| any, stopped or failed | as above | null | `error` = code + message; counts = progress |

## 5. Error taxonomy

Rule, as in M1-03: **a typed result when the caller has a sensible branch at the call site; a thrown
`JustUsError` when the unit of work (a step or the command) must stop.** The unit that can fail alone
is the **bill**. One bad bill is recorded and skipped, and never aborts the run.

### 5.1 Typed results (expected outcomes)

| Outcome | Type | Where it goes |
|---|---|---|
| Voter or sponsor not resolvable | `PositionResolution { kind: 'unresolved', reason }` | row kept with `legislator_id` null and the printed name; `MappingIssue` counted; session-wide totals + top names in the report (AC 4) |
| One record in a page fails its schema | `OpenStatesItem<T>` Err (`OpenStatesRecordParseFailure`) | bill failure `record-schema` (people: counted, roster gate may fail) |
| A bill cannot be mapped | `Result<BillBundle, BillMappingFailure>` | counted in `failed`, logged at warn with `{ openstatesBillId, identifier, kind }`; previous DB state kept |
| Non-fatal oddities (unknown option, count mismatch, fallback key, `other` motion…) | `MappingIssue` | counted by kind; distinct `other` motion texts listed |
| Bulk row literal, CSV syntax, zip structure, README | `PythonLiteralProblem` / `CsvSyntaxProblem` / `ZipArchiveProblem` / `BulkFormatProblem` | pure layers return them. A literal problem inside one bill's rows → that bill fails (`record-schema`); the rest become the thrown errors below |
| Quota reached | `IngestStop` (from `classifyIngestStop`) | clean stop, run `failed` with `OPENSTATES_QUOTA_STOP`, exit 75 (§4.6) |
| Bulk bill older than the stored copy | skip | `skipped` count, reason `database-newer` |

### 5.2 Thrown errors

```ts
export const OPENSTATES_ERROR_CODES = {
  API_KEY_MISSING: 'OPENSTATES_API_KEY_MISSING',
  INVALID_OPTIONS: 'OPENSTATES_INVALID_OPTIONS',
  SESSION_NOT_FOUND: 'OPENSTATES_SESSION_NOT_FOUND',
  ROSTER_INCOMPLETE: 'OPENSTATES_ROSTER_INCOMPLETE',
  BULK_SOURCE_INVALID: 'OPENSTATES_BULK_SOURCE_INVALID',       // unreadable path, non-https or foreign host URL
  BULK_ARCHIVE_INVALID: 'OPENSTATES_BULK_ARCHIVE_INVALID',     // not a zip, truncated, CRC/size mismatch, duplicate entry, too large
  BULK_ARCHIVE_UNSUPPORTED: 'OPENSTATES_BULK_ARCHIVE_UNSUPPORTED', // zip64, multi-disk, encrypted, method ∉ {0, 8}
  BULK_FORMAT_UNSUPPORTED: 'OPENSTATES_BULK_FORMAT_UNSUPPORTED',   // README, format major ≠ 2, missing file/columns, bad CSV/UTF-8
  BULK_SESSION_MISMATCH: 'OPENSTATES_BULK_SESSION_MISMATCH',
  QUOTA_STOP: 'OPENSTATES_QUOTA_STOP',                         // recorded in ingest_runs.error; never thrown past the command
} as const;
export type OpenStatesErrorCode = (typeof OPENSTATES_ERROR_CODES)[keyof typeof OPENSTATES_ERROR_CODES];

// Each class: `extends JustUsError<typeof OPENSTATES_ERROR_CODES.X>`, readonly typed fields, a frozen log-safe context
// (ids, identifiers, counts, file names; never the key, never a URL with credentials).
export class OpenStatesApiKeyMissingError extends JustUsError<typeof OPENSTATES_ERROR_CODES.API_KEY_MISSING> {}
export class InvalidIngestOptionsError extends JustUsError<typeof OPENSTATES_ERROR_CODES.INVALID_OPTIONS> { readonly problems: readonly string[] }
export class OpenStatesSessionNotFoundError extends JustUsError<typeof OPENSTATES_ERROR_CODES.SESSION_NOT_FOUND> { readonly requested: string; readonly available: readonly string[] }
export class OpenStatesRosterIncompleteError extends JustUsError<typeof OPENSTATES_ERROR_CODES.ROSTER_INCOMPLETE> { readonly received: number; readonly totalItems: number; readonly minimum: number }
export class OpenStatesBulkSourceError extends JustUsError<typeof OPENSTATES_ERROR_CODES.BULK_SOURCE_INVALID> { readonly source: string }
export class OpenStatesBulkArchiveError extends JustUsError<typeof OPENSTATES_ERROR_CODES.BULK_ARCHIVE_INVALID | typeof OPENSTATES_ERROR_CODES.BULK_ARCHIVE_UNSUPPORTED> { readonly problem: ZipArchiveProblem }
export class OpenStatesBulkFormatError extends JustUsError<typeof OPENSTATES_ERROR_CODES.BULK_FORMAT_UNSUPPORTED> { readonly problem: BulkFormatProblem }
export class OpenStatesBulkSessionMismatchError extends JustUsError<typeof OPENSTATES_ERROR_CODES.BULK_SESSION_MISMATCH> { readonly archiveSession: string; readonly requestedSession: string }
```

| Situation | Error | Effect |
|---|---|---|
| `OPENSTATES_API_KEY` unset | `OpenStatesApiKeyMissingError` (at client construction) | exit 1 before any DB write |
| Conflicting flags, bad `--since`, bulk URL not `https://data.openstates.org/` | `InvalidIngestOptionsError` / `OpenStatesBulkSourceError` | exit 1 |
| `--session` (or README session) not among discovered sessions | `OpenStatesSessionNotFoundError` (lists available identifiers) | exit 1 |
| Roster gate fails | `OpenStatesRosterIncompleteError` | caught by the command: the people step is `failed`, nobody is deactivated, bills still run, exit 1 |
| Zip / README / file / column problems | `OpenStatesBulkArchiveError`, `OpenStatesBulkFormatError`, `…SessionMismatchError` | bills step `failed`, exit 1. Nothing loaded: validation completes before the first bill |
| Our daily counter exhausted | `HttpDailyBudgetExhaustedError` (M1-03) | → `IngestStop`, exit 75 |
| Server 429 through every retry | `HttpRetryExhaustedError`, last attempt 429 on `v3.openstates.org` | → `IngestStop`, exit 75 |
| 401/403 (bad or inactive key), 400 (per_page), 422 (include format) | `HttpStatusError` (M1-03) | step `failed`, exit 1. Configuration or programmer error; never retried |
| Envelope or jurisdiction does not match its schema | `HttpSchemaMismatchError` (M1-03) | step `failed`, exit 1. The data contract broke; stop rather than guess |
| 5xx, network or timeouts past the retries | `HttpRetryExhaustedError` (other) | step `failed`, exit 1. Committed bills stay; the watermark does not move |
| Unique violation inside one bill's transaction | Postgres 23505 | that bill rolls back → `BillMappingFailure { kind: 'load-conflict' }`, run continues |
| `DuplicateKeyInBatchError`, `ChildParentMismatchError`, `InvalidLoaderArgumentError` (M1-02) | rethrown | programmer error (a dedupe the mapper missed): abort, exit 1 |
| Anything else | rethrown | exit 1 with the serialised error (M1-03 `serializeError`) |

On every exit path the command finishes each started `ingest_runs` row (`succeeded`/`failed` with
`error = '${code}: ${message}'`) in a `finally`. So `status = 'running'` only survives a killed process,
and even then the per-page progress rows keep `apiRequests` accurate.

## 6. Idempotency, rate limits, and retries

### 6.1 Why a re-run is a no-op, table by table (given regenerating upstream UUIDs)

"No-op" here is the M1-02 contract: same row counts, same ids, same column values. The exceptions are
`updated_at` (bumped on conflict by the primitives), `detail_fetched_at` (the fetch time, fixed in tests),
and `raw` when upstream has regenerated sub-object UUIDs in the meantime. A second identical run reports
0 inserted, 0 child rows deleted, 0 votes changed or deleted.

| Table | Key used | Why regenerating UUIDs cannot create duplicates |
|---|---|---|
| `legislative_sessions` | `(level, identifier)` | No UUIDs involved. `is_active` is a pure function of the same payload; dates are coalesced, so seed dates survive (F7) |
| `legislators` | `(source, source_id = ocd-person id)` | Person ids are stable upstream. Merged-away ids live in `raw.other_identifiers` and the directory indexes them. Existing slugs are never reassigned |
| `legislator_identifiers` | PK `(legislator_id, scheme)` | Upsert of the same value; no deletes |
| `terms` | reuse of the open term; open = upsert on `(legislator_id, district_id, start_on)` | An unchanged seat keeps its open row. A same-day re-run has P = R, so it derives nothing new; the unique key absorbs a reopen |
| `bills` | `(source, source_id = ocd-bill id)` | Bill ids are stable upstream (matched on jurisdiction + session + identifier) |
| `sponsorships` | `(bill_id, source_key = role:personKey)` | Upstream deletes and recreates the whole set on any change (new `sponsorships[].id`); the key uses only role + person id or name |
| `bill_actions` | `(bill_id, source_key = order:n)` | Action ids regenerate; `order` is the upstream sequence. A corrected action updates its row in place |
| `bill_versions` | `(bill_id, source_key = IGA print name)` | Version ids regenerate; `HB1032.02.COMH` is IGA's documented stable id |
| `votes` | `(source, source_id = in:S:chamber:rc:n)`; per-bill set replacement | `ocd-vote` ids regenerate when `motion_text`/`start_date` change; the roll-call number does not. Under the hash fallback a changed motion text yields a new key, and the per-bill delete removes the stale row in the same transaction, so a vote is never double-counted |
| `vote_positions` | `(vote_id, voter_key)` | `PersonVote` ids regenerate. `voter_key` is the person id or `name:<key>`, so a later upstream resolution changes the key: delete + insert, never a duplicate |
| `ingest_runs` | none (append-only log) | One row per scope per run, by design |

**Votes as a per-bill set, not upsert-only roots.** CLAUDE.md treats votes as roots. For Open States the
bill payload carries the bill's *complete* vote set (the include is mandatory in the DTO, `votes.csv` is
all-or-nothing), and upstream itself deletes vote events it no longer produces (`postimport`). Mirroring
that is the only way to guarantee no duplicates if a key ever changes form (hash ↔ roll call). The cost:
a vote upstream drops *transiently* (an IGA PDF served as HTML) disappears here until it is re-scraped,
cascading its positions and any vote summary. Deletions are counted (`votesDeleted`) and logged with
their keys. Open question 4 offers the alternative.

**Cross-adapter idempotency.** Every key and derived column comes from fields both adapters carry, so
API → bulk → API on the same bill converges on the same rows (§4.5). The bulk stale guard stops a
snapshot from overwriting a bill the API refreshed later.

**Enrichment columns** owned by later stages must be passed as `preserveOnConflict` (R4). Otherwise a
re-run would reset them; the columns are listed in §1.

### 6.2 Rate limits

- `v3.openstates.org`: 10 requests/minute, burst 2 (M1-03 default policy, token bucket shared by
  every call in the process). The daily budget is `250 − usedBeforeRun` (§4.6), per-attempt timeout
  60 s (pages with `include=votes` run to a few MB), `logQueryString: true` (queries carry no key; the
  key is a header).
- `data.openstates.org`: 2/s, 300 s timeout, no daily budget (public S3, one request per bulk run).
- 2026 backfill ≈ 50–55 requests ≈ 5–6 minutes of wall time, a fifth of one day's quota. Bulk costs
  4–6 API requests (sessions, people, hydration).

### 6.3 Retries

All from M1-03, unchanged. Up to 4 attempts. A 429 without `Retry-After` (Open States never sends one)
gets full-jitter backoff (0–1 s, 0–2 s, 0–4 s) and pauses the host bucket. A fixed-minute server
bucket clears within 60 s, so a *persisting* 429 means the day is spent (or another process shares the
key), and it becomes a clean stop, not a failure. 5xx, network errors and timeouts are retried, then
fail the step. 4xx other than 429 are never retried. Nothing at the Open States layer retries on its
own; per-bill failures are not retried within a run, because the next run or `--bill` re-fetches them.

## 7. Configuration

### 7.1 Environment (validated by `loadEnv()`, M1-03)

| Variable | Required by `ingest indiana` | Notes |
|---|---|---|
| `OPENSTATES_API_KEY` | yes (every run: sessions and people always come from the API) | `Secret`; sent only as the `X-API-KEY` header; never logged, never in URLs or fixtures. Optional at env level (R1); a missing key fails fast at client construction |
| `DATABASE_URL` | yes | M1-02 client |
| `TEST_DATABASE_URL` | integration tests only | |
| `LOG_LEVEL` | no (default `info`) | per-bill failures at `warn`, per-page progress at `info`, per-request at `debug` (M1-03) |

### 7.2 Flags

| Flag | Default | Meaning |
|---|---|---|
| `--session <id>` | the derived active session (F1) | Open States session identifier (`2026`, later `2027`, `2027ss1`). Must exist in the jurisdiction's list |
| `--since <date\|datetime>` | last successful watermark of `indiana:bills:{S}` − 1 day; none → full | incremental window start. `2026-09-01` = midnight UTC; ISO date-times need an offset |
| `--full` | off | rescan every bill of the session (weekly safety net for late-posted votes) |
| `--from-bulk <path\|url>` | off | load the per-session **CSV** zip: a local path, or an `https://data.openstates.org/…` URL |
| `--bill <identifier>` (repeatable) | none | refresh specific bills (`HB 1065`, `SB164`), 20 per request; the watermark is carried forward |
| `--dry-run` | off | fetch and map, write nothing (the API budget is still spent) |
| `--record-fixtures <dir>` | off | dev only: record every HTTP exchange with M1-03 `recordingFetch` |

`--since`, `--full`, `--from-bulk` and `--bill` are mutually exclusive (`InvalidIngestOptionsError`).
Exit codes: `0` success, `1` failure (including a failed people gate or bills step), `75` clean quota stop.

```
just ingest indiana                                         # incremental, active session (first run: full)
just ingest indiana --session 2026 --full                   # weekly rescan
just ingest indiana --from-bulk ~/Downloads/in_2026_csv_<id>.zip
just ingest indiana --bill "HB 1065" --bill "HB 1032" --bill "SB 164" \
  --record-fixtures packages/ingest/src/openstates/client/fixtures      # targeted fixture capture
just ingest indiana --dry-run
```

### 7.3 Constants (not configurable; in `openstates/constants.ts` unless noted)

| Constant | Value | Source |
|---|---|---|
| `INDIANA_JURISDICTION_ID` | `ocd-jurisdiction/country:us/state:in/government` | research §2 |
| `OPENSTATES_PAGE_SIZE` | bills 20, people 50 | server caps (research §1) |
| `OPENSTATES_BILL_INCLUDES` / `PERSON_INCLUDES` | §3.1 | repeated params (F2) |
| `OPENSTATES_BILL_SORT` | `updated_desc` | §4.4 |
| `INCREMENTAL_OVERLAP_MS` | 1 day | CLAUDE.md |
| `MINIMUM_CURRENT_ROSTER_SIZE` | 135 | 90 % of 150 seats |
| `TURNOVER_GRACE_DAYS` (`map/term-dates.ts`) | 60 | §4.2 |
| `MAX_BULK_UNCOMPRESSED_BYTES` (`bulk/zip-archive.ts`) | 512 MiB | zip-bomb guard |
| `VOTE_CONTENT_HASH_VERSION` | 1 | bump when the canonical form changes |
| Host policies, `OPENSTATES_REQUESTS_PER_DAY` (250) | M1-03 `DEFAULT_HOST_POLICIES` | not duplicated here |

## 8. Test plan

Unit tests (`*.test.ts`) are pure and always runnable. Integration tests (`*.integration.test.ts`)
use `useTestDatabase()` from `@just-us/db/testing` (tables truncated per test) plus `seedAll()` for
districts and sessions. Time is injected: a fixed `Clock` everywhere, and `vi.useFakeTimers()` for the
one rate-limit test. The command is tested with a **fake `OpenStatesClient`**, which serves typed
pages and counts requests, and without HTTP. The real client is tested over the M1-03 `HttpClient`
with an injected fetch (unit) and, once recorded, with `replayFetch`.

### 8.1 Acceptance criteria → tests

| Acceptance criterion | Tests (file → cases) |
|---|---|
| **AC1** Sessions upserted from the jurisdiction endpoint with `is_active` and bulk download URLs kept in `raw`; `--session` defaults to the active session | `map/map-sessions.test.ts`: 2025/2026 metadata → 2026 active (latest `start_date`); tie → greatest identifier; exactly one active; `primary`→`regular`, `special`→`special`, unknown passed through + issue; `''` dates → null; `raw.downloads` retained. `load/load-sessions.integration.test.ts`: seeded 2026 dates (2025-11-18/2026-02-27) survive Open States' 2026-01-09/04-29; `is_active` true for exactly one `state` row after a second payload makes 2027 latest; `raw->'downloads'` queryable; re-run → same ids, 0 inserts. `command/run-indiana-ingest.integration.test.ts`: no `--session` → bills run scope `indiana:bills:2026`; `--session 2019` → `OpenStatesSessionNotFoundError` listing `2025, 2026` |
| **AC2** People with terms and districts (`46` → `IN-SD-46`); missing people inactive, never deleted; `other_names` retained | `map/district-code.test.ts`: every senate 1–50 and house 1–100 code is in `buildIndianaDistrictSeedRows()` (M1-02); `'46'`+upper → `IN-SD-46`, `'7'`+lower → `IN-HD-07`, `'100'` → `IN-HD-100`; `'0'`, `'51'` (senate), `'At-Large'` rejected. `map/map-person.test.ts`: Andrea Hunley (research YAML: `ocd-person/f22b3c5a-…`, SD 46, Democratic, `s46@iga.in.gov`, three `other_names`) → row, `('openstates', id)` identifier, seat `IN-SD-46`; executive role skipped; `referenced` → inactive, no seat; website prefers the `iga.in.gov` link (Beau Baird). `map/term-dates.test.ts`: election dates 2022-11-08, 2024-11-05, 2026-11-03, 2028-11-07; first sync on 2026-09-27 → 2025-11-18 `initial-lower-bound`; P 2026-10-30 / R 2026-11-12 → end 2026-11-03, start 2026-11-04 `general-election`; P 2026-11-12 / R 2026-11-25 → still G (grace); R 2027-03-10 → end 2027-03-09, start 2027-03-10 `run-date`; end never before start. `map/assign-slugs.test.ts`: existing kept, base, collision with a federal slug → `-<8 hex>`. `load/load-people.integration.test.ts`: first load → 150-style roster (trimmed, gate threshold injected) with open terms on the right district ids; re-run → identical rows; person absent from a complete roster → `is_active false`, term `end_on` per basis, **row still present with its sponsorships and positions**; incomplete roster → nobody deactivated, `OpenStatesRosterIncompleteError`; district change → close + open; return → new term. `load/read-voter-directory.integration.test.ts`: aliases of a deactivated legislator still come back from `raw` |
| **AC3** Bills with sponsorships (role, chamber), actions, versions (PDF links) and votes; children replaced as sets by natural keys; vote events deduplicated by a documented natural key | `map/map-bill.test.ts` (every row of the §3.7 derivation table; author/coauthor → origin chamber, sponsor/cosponsor → other; `text_url` = the PDF link); `map/bill-identifier.test.ts` (`HB 1001`, `HB1032`, `SJR 2`, `HCR 1`, `hb 0164` → `hb`/164, garbage → Err); `map/version-key.test.ts` (`HB1032.02.COMH.pdf` → name + print 2; fallback + `#2`); `map/roll-call.test.ts` (`HB1065.231_S.pdf` → 231 senate, `HB1032.28_H.pdf` → 28 house, `HB1032.8_S.pdf`, `SB0164.344_H.pdf`; letter/chamber mismatch → hash key; hash invariant under case/whitespace in motion text, sensitive to start instant; key format `in:2026:senate:rc:231`); `map/map-vote.test.ts` (HB 1065 roll call 231: yes 47, no 1, not_voting 2 (= excused 2 + NV 0), `passed` true, `voted_on` 2026-02-24, `voted_at` 16:35:46Z; identical duplicate dropped; conflicting duplicate → failure); `map/content-hash.test.ts` (an API record and a bulk record of the same vote hash equal). `load/load-bill-bundle.integration.test.ts`: insert; re-run → same ids everywhere; *regenerated upstream UUIDs* (same natural fields, new `id`s in raw) → no new rows; action description corrected → same row updated; sponsor withdrawn → deleted; motion text corrected under a roll-call key → same vote id; under a hash key → old row deleted and new inserted in one transaction (count stays 1); vote dropped upstream → deleted with its positions; `votes: null` → votes untouched; `preserveOnConflict` keeps `bill_versions.text_content` and `bills.significance` (R4) |
| **AC4** Vote positions resolve surname-with-disambiguator names via `other_names`; unresolved voters kept with `legislator_id` null and counted | `map/names.test.ts`: `Walker G`, `Jackson, L`, `Jackson, L.`, `Ford J.D.`, `Mr. Speaker`, `Garcia Wilburn`, `A.M. Hunley`, `Hunley, A.` → keys of §3.9; diacritics stripped. `resolve/voter-directory.test.ts`: every row of the §3.9 table (Senate directory with Greg and Kyle Walker, La Keisha Jackson, J.D. Ford; House with Carolyn Jackson, Hunter and Vernon Smith, Doug and Kyle Miller, Kyle and Matt Pierce, Blake Johnson, Garcia Wilburn, Dant Chesser): each resolves in its chamber; `Walker` alone → ambiguous; `Jackson, L` in the House → no-match; generated tier works with `other_names` empty; merged person id resolves. `resolve/resolve-vote-positions.test.ts`: the SB 164 House roll call 344 names with `Mr. Speaker` → the one open-term House member not otherwise present; undetermined when Σcounts ≠ positions, when two candidates remain, when none; previous tier restores a resolution the roster can no longer make; two names → one legislator → both unresolved. `load/reresolve-unresolved.integration.test.ts`: positions loaded unresolved become resolved after aliases arrive; the rest counted, top names reported. Command test: `counts.positionsUnresolved` and report names match the fixture (e.g. `Mr. Speaker` unresolved when the Speaker is absent from the roster) |
| **AC5** `motion_kind` parsed from `motion_text` | `map/motion-kind.test.ts`: `HB 1065 - Niemeyer - 3rd Reading` → `third_reading`; `HB 1032 - Smaltz - 2nd Reading`, `HB 1001 - Mishler - 2nd Reading` → `second_reading`; `Committee Report - Wesco`, `Postpone Indefinitely - Johnson B`, `HB 1032 - Smaltz` → `other`; precedence: conference report before concurrence before readings before amendment. Concurrence, conference and amendment vectors are **provisional** (IGA wording not in the research) and are replaced by real motion texts from the bulk file (§8.3 step B′3) |
| **AC6** 2026 backfills within the default tier or from bulk; `--since` uses `updated_since` ∪ `action_since`; `--full` rescans | `command/run-indiana-ingest.integration.test.ts` (fake client): a 48-page session full scan → ≤ 55 requests total and all bills loaded; incremental → both streams requested with the exact `since`/`action_since`, a bill present in both processed once, watermark = max(previous, max seen); quiet run keeps the watermark; `--full` ignores the watermark; no watermark → full; `--bill` → `identifier` batches and watermark carried. `bulk/bulk-end-to-end.integration.test.ts`: phase A container zip, then the trimmed real 2026 zip → bills, children, votes, positions loaded; re-run no-op; API record of the same bill afterwards → same row ids; stale guard skips a bill whose stored `source_updated_at` is newer than Generated At; watermark = Generated At |
| **AC7** Client enforces 10/min and tracks daily budget; `just check` green | `client/open-states-client.test.ts` (real `createHttpClient`, fake fetch, fake timers): 12 page requests start at 0, 0, 6, 12, … s; `X-API-KEY` header on every request, never in the URL; exact query strings with repeated `include` (F2); one malformed bill in a page → one `Err` item, 19 `Ok`; pagination follows `max_page` from each response. `command/daily-budget.test.ts`: remaining = 250 − used (floor 0); `classifyIngestStop` → budget error, 429-exhausted on `v3.openstates.org`, 503-exhausted → null, 429 on another host → null. `runs/ingest-run-log.integration.test.ts`: `sumApiRequestsSince` includes today's succeeded, failed and running rows, excludes yesterday's. Command test: the fake client throws `HttpDailyBudgetExhaustedError` on page 3 → bills run `failed`, `OPENSTATES_QUOTA_STOP`, progress counts kept, no watermark, exit 75; the next run's default `since` is unchanged. `just check` is run by the implementer and re-run by the tester |

### 8.2 Other unit tests

- `bulk/zip-archive.test.ts`: stored and deflated entries (Python-written fixtures), directories
  skipped, one flipped data byte → `crc-mismatch`, truncated archive → `truncated`, zip64 sentinel →
  `unsupported`, encrypted flag → `unsupported`, duplicate names, limit exceeded (small
  `maxUncompressedBytes`).
- `bulk/csv.test.ts`: quoted comma, quoted CRLF and LF, doubled quotes, CRLF and LF record ends, no
  trailing newline, BOM, empty cells, unterminated quote → line number, ragged row → line number.
- `bulk/python-literals.test.ts`: `[]`, `['bill']`, `['A', "CHILD'S"]`, `\\`, `\'`, `\n`, `\x41`,
  `\u00e9` (all escapes decoded), a literal non-ASCII letter passed through, `''` → `[]`, malformed → Err; `True`/`False`, anything else → Err.
- `bulk/read-bulk-csv-archive.test.ts`: README parse (the exporter's exact text); state ≠ `in`,
  format 3.0, missing `bills.csv`, missing column → the matching `BulkFormatProblem`; `votes.csv` absent
  → votes null; `votes.csv` present without `vote_people.csv` → `missing-file`.
- `bulk/assemble-bulk-bill-records.test.ts`: joins (org id → classification, version links, vote
  children); an unparseable `classification` cell fails only its bill; vote without `bill_id` counted.
- `records/api-bill-record.test.ts`: DTO → record (votes kept, `raw.payload` without `votes`).
- `client/dtos.test.ts`: omitted nullable fields parse; a missing `votes` include fails; naive and
  offset timestamps normalise to UTC; `district` given as a number becomes a string.
- `client/urls.test.ts`: exact URLs for each query kind; `updated_since` = `2026-09-25T00:00:00+00:00`;
  ids batched ≤ 50, identifiers ≤ 20 (programmer error beyond).
- `command/indiana-options.test.ts`: exclusions, `--since` forms, bulk URL host rule,
  `resolveBillSyncMode` table (watermark − 1 day, Indiana-local `action_since` across midnight UTC).
- `command/indiana-report.test.ts`: rendering of stop, failures, unresolved names.

### 8.3 Fixtures

Two phases, because the API key does not exist yet (§1) and CLAUDE.md forbids fabricated fixtures.

**Phase A: available now; the implementer does this.**
- Inline **research-derived literals** in unit tests. Every name, district, alias, motion text, count,
  date and URL above is quoted from `docs/research/open-states-indiana.md` (people YAML, roll-call PDF
  text, vote page, scraper metadata). Only ids other than Hunley's are placeholders; they are opaque
  strings and replaced in phase B. These are test inputs, not recorded responses, so nothing sits in
  `fixtures/`.
- `bulk/fixtures/container-stored.zip` and `container-deflated.zip`, written by Python's `zipfile`
  (the exporter's writer; `ZIP_STORED` is its default) from the exporter's README text and 2–3-row
  CSVs built from the same research values. They exercise the container and CSV dialect, not
  upstream content. The one-line recipe is kept as a comment in `zip-archive.test.ts`.

**Phase B: when the API key arrives; Dakota runs the commands, the implementer or tester trims.**
1. `just ingest indiana --bill "HB 1065" --bill "HB 1032" --bill "SB 164" --record-fixtures packages/ingest/src/openstates/client/fixtures`
   records the jurisdiction exchange, the three people pages, and one `identifier=` bills page. Trim:
   - people results → the §3.9 legislators plus Hunley and Baird (pagination left as recorded; tests
     inject the roster threshold);
   - HB 1032 votes → its 3rd-reading votes plus one 2nd-reading vote;
   - HB 1065 and SB 164 stay whole, because they carry roll calls 231 and 344 with the disambiguator
     names and `Mr. Speaker`.
2. One incremental pair (`updated_since`, `action_since`, page 1) trimmed to ≤ 3 bills with one bill in
   both, for a `replayFetch` command test.
3. `/people?id=` for one former member referenced by a 2025 or 2026 vote (hydration).
4. Re-derive the DTO schemas from these recordings (CLAUDE.md) and replace the provisional
   `dtos.test.ts` literals.

**Phase B′: needs only a free Plural login (can happen before the key).**
1. Download "Indiana 2026 Regular Session" from `open.pluralpolicy.com/data/session-csv/`.
2. Trim with the exporter's own writer, so quoting stays byte-compatible:
   ```python
   import csv, io, sys, zipfile  # python3 trim.py in_2026_csv_<id>.zip in-2026-csv-trimmed.zip
   KEEP = {'HB 1065', 'HB 1032', 'SB 164'}
   src, out = zipfile.ZipFile(sys.argv[1]), zipfile.ZipFile(sys.argv[2], 'w')   # ZIP_STORED, like bulk_export.py
   rows = {n: list(csv.DictReader(io.TextIOWrapper(src.open(n), 'utf-8', newline=''))) for n in src.namelist() if n.endswith('.csv')}
   name = lambda s: next(n for n in rows if n.rsplit('/', 1)[-1].split('_', 2)[2] == f'{s}.csv')  # exact table, not *_bills.csv
   bills = {r['id'] for r in rows[name('bills')] if r['identifier'] in KEEP}
   versions = {r['id'] for r in rows[name('bill_versions')] if r['bill_id'] in bills}
   votes = {r['id'] for r in rows[name('votes')] if r['bill_id'] in bills}
   keep = lambda n, r: (r.get('bill_id') in bills or r.get('version_id') in versions or r.get('vote_event_id') in votes
                        or (n == name('bills') and r['id'] in bills) or n == name('organizations'))
   out.writestr('README', src.read('README'))
   for n, rs in rows.items():
       buffer = io.StringIO(); writer = csv.DictWriter(buffer, rs[0].keys()); writer.writeheader()
       writer.writerows(r for r in rs if keep(n, r)); out.writestr(n, buffer.getvalue())
   ```
   The result goes to `bulk/fixtures/in-2026-csv-trimmed.zip` (tens of KB).
3. On the untrimmed file:
   `duckdb -c "select motion_text, count(*) from read_csv('in/2026/in_2026_votes.csv') group by 1 order by 2 desc"`
   lists the real motion vocabulary. Replace the provisional AC5 vectors, and add patterns if a frequent
   form lands in `other`.

Until phase B and B′ land, `just check` stays green on phase A alone. The card's implementation log
should record the phase B/B′ follow-up.

## 9. Alternatives considered

| Alternative | Why not |
|---|---|
| **Bulk JSON** instead of CSV | JSON has no vote-event ids, no `voter_id`, no sponsor `person_id` and no vote sources (F3). Every voter would need name resolution, and the roll-call key would be unavailable. Its only advantage is `raw_text` (full bill text), which M3 can read with a small separate reader keyed by bill id |
| **`fflate`** for zips (zero-dependency, `unzipSync` + filter) | The named fallback. Not chosen: Node 24 ships the two hard parts (`inflateRawSync`, `crc32`), and the exporter writes plain Python `ZIP_STORED` archives. A 20-line central-directory walk read a Python-written zip correctly on Node 24.21 (throwaway check, nothing committed). The lockfile is shared across parallel worktrees (CLAUDE.md). Switch if the reader ever meets a feature it rejects |
| **`yauzl`** | Streaming and callback-based with two transitive dependencies; streaming is pointless for a tens-of-MB file read whole |
| **Shelling out to `unzip -p`** | An external binary that slim deploy images (M5) may lack; URL downloads would need temp files; errors come back as exit codes; behaviour differs across platforms |
| **`csv-parse`** | Same dependency cost for a fixed, known dialect (Python's `excel` dialect) that a ~40-line parser covers with exhaustive tests |
| **`ocd-vote/…` as `votes.source_id`** | Upstream regenerates it whenever `motion_text` or `start_date` changes (its matching rule), and bulk JSON lacks it |
| **Hash of (bill, chamber, start, motion) as the only vote key** (the brief's example) | Equivalent to upstream's own identity, so it changes exactly when the `ocd-vote` id does. Kept as the fallback. The roll-call number is IGA's identity of a floor vote and survives motion-text corrections; it also fills `roll_call_number` |
| **Votes upsert-only (never deleted)** with field-based reconciliation | Keeps a transiently dropped vote, but needs matching logic on (chamber, instant, motion) to avoid duplicates when a key changes form. The mirror is simpler and duplicate-proof (open question 4) |
| **`sort=updated_asc` with keyset paging** (`updated_since` = last seen) | Resumable mid-window and free of OFFSET drift, but it needs a no-progress guard for equal timestamps and a checkpoint per stream. Every realistic window fits one day's budget, so re-running a stopped window is cheaper than checkpointing it |
| **`action_since` lookback of 7 days** (research suggestion) | Catches late-posted roll-call PDFs sooner, at 10–20 extra pages per daily in-session run. The weekly `--full` covers it; add a flag if M1-08 QA shows late votes are common |
| **`/bills/ocd-bill/{uuid}` per bill** | Same payload as the list endpoint at 1 request per bill; `identifier=` batches 20 per request, which is what `--bill` uses |
| **Two-pass fetch** (bills without votes, then votes for changed bills) | Saves bytes but adds requests, and requests are the binding constraint |
| **Budget counter persisted to a file** (M1-03 open question 3) | `ingest_runs.counts.apiRequests` is already written for the report; summing it needs no new format or locking |
| **`is_active` from a date window** | Open States' dates are placeholders (F7), and between sessions nothing would be active, so `--session` would have no default. "Latest `start_date`" matches the scraper's own `active` flag in practice |
| **`Mr. Speaker` via a manual session → person constant** | Needs an edit every Organization Day and silently misattributes after a change. Leaving it unresolved drops about one position per House roll call, so the Speaker's record would look empty (open question 3) |
| **`openstates/people` YAML** for role dates and departed members | Exact dates, but a new host, a YAML parser dependency and ~150 files. `/people?id=` already recovers departed members' identities (F5); calendar derivation covers dates (open question 5) |
| **Hydrate before loading** (buffer every page first) | Holds a whole session's JSON (~100–200 MB) in memory. The DB-only re-resolution pass reaches the same result and also absorbs alias curation that happens later |
| **Skip writes when unchanged** (`source_updated_at` / hash equal) | Saves writes, but a mapper fix would never reach unchanged bills. Writes are cheap at Indiana scale; hashes drive reporting only |
| **Sponsorship chamber from the sponsor's `current_role`** | A current role is not the role at the time (members change chambers). The Indiana author/sponsor rule is exact and needs no lookup |
| **Advisory lock against concurrent runs** | Deferred: a concurrent run degrades into a clean quota stop (exit 75) and writes are idempotent |

## 10. Open questions for Dakota

1. **Aliases (S1):** keep `other_names` in `legislators.raw` (no migration; recommended), or add the
   `legislator_aliases` table now (DDL in §1)?
2. **`motion_kind`:** store the card's Indiana values (`third_reading` … `other`) and leave cross-source
   normalisation to M4 (recommended), or map onto schema.md's list now?
3. **`Mr. Speaker`:** resolve by elimination (the one current House member not named in that roll call;
   fails closed; recommended, §3.9), or leave it unresolved?
4. **Vanished votes:** delete them with the bill's vote set (mirror, duplicate-proof; recommended, §6.1),
   or keep and report them?
5. **Term dates:** accept calendar-derived bounds for M1 (recommended; error modes in §4.2), or add the
   `openstates/people` YAML repo for exact role dates (a new source plus a YAML dependency)?
6. **Bulk fixture:** can you download the Indiana 2026 CSV zip with a free Plural login, so bulk is
   tested on real data before the API key arrives?

---

## Addendum (orchestrator, 2026-09-27): loader contract after the M1-02 review

The M1-02 review changed the `@just-us/db` loader primitives. Implement this card against the final
contract below, which supersedes any loader assumptions in the sections above:

- Every loader takes a required `managedColumns` list; only those columns are overwritten on conflict,
  everything else keeps its stored value. A row with `undefined` for a listed column is rejected before
  any write. `managedColumnsFromPayload(payload, excludedKeys?)` derives the list from a payload.
- Unchanged rows are skipped in SQL (no write, no `updated_at` bump); every row reports
  `outcome: 'inserted' | 'updated' | 'unchanged'`, and `countUpsertOutcomes` totals them for `ingest_runs`.
- `managedColumns: []` is insert-if-absent, which is how partial `bills` rows for voted-on bills are
  created without a bespoke loader.
- `upsertByNaturalKey(executor, table, rows, { conflictTarget, managedColumns })` is exported and returns
  counts only (no ids); follow it with a SELECT when an id is needed (e.g. sessions).
- Names: the option is `managedColumns` (not `managedKeys`, not `preserveOnConflict`). `wasInserted` and
  `buildConflictUpdateAssignments` no longer exist.
- Any carry-forward logic this design added to protect hydrated columns from partial re-loads is now
  unnecessary: list only the columns the step actually knows.

---

## Addendum (orchestrator, 2026-09-27): soft deletes (M1-10)

Project convention: nothing ingested or user-supplied is hard-deleted while keeping it is an option.
Implement this card against the M1-10 loader contract (docs/design/schema.md, "Loader contract"):
- `replaceChildSet` returns `{ rows, removedCount, restoredCount }` (no `deletedCount`); stale rows are
  marked `removed_at`, reappearing rows are restored in place with outcome `restored`.
- Outcomes are `inserted | updated | unchanged | restored`; `LOAD_OUTCOMES` adds `removed`; `IngestRunCounts`
  has `restored` and `removed` fields to fill from `countUpsertOutcomes` plus the loader results.
- `removed_at` is loader-owned: never list it in `managedColumns`, never write it directly.
- Every read over a removable table (`bill_actions`, `bill_versions`, `sponsorships`, `vote_positions`,
  `votes`, `terms`, `subscriber_districts`) applies `notRemoved(table)`, including joins through a removable
  parent (a position under a removed vote is hidden). This applies to the lookup CLI's recent-activity
  queries, the QA report, and any "current terms" resolution.
- Vanished Indiana vote events (M1-06 Q4) are therefore marked, not deleted; corrected federal terms (M1-04)
  are marked and re-created rows are restored.
See the M1-10 design for details: §4.5 (scoped set replacement outside `replaceChildSet`), §4.7 (readers
that must adopt `notRemoved`), §4.9 (these addenda).
