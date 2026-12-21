# M2-17 design: backfill real Indiana term history, warn on open-first-term seating, group correction lines (v0.1, 2026-12-21)

Card: `kanban/cards/M2-17-term-history-backfill.md`. Research: `docs/research/M2-17-term-history-backfill.md`.
Depends on: `docs/design/M2-14-indiana-voter-chamber-mismatch.md` (§3.2a, §3.5, §3.6). Schema: `docs/design/schema.md`
(terms, rule 6, A17, M2-18 transactions).

The orchestrator's decisions of 2026-12-21 are taken as given (source, `start_source` column, re-key as a new row,
QA recompute, YAML end dates, run-level log accumulator). One of them, end dates, needs a guard the data forced (§4.3,
open question 1).

**Hard rule, for this design and its implementer: no request to `v3.openstates.org`.** The backfill reads only GitHub
(`api.github.com` for two directory listings, `raw.githubusercontent.com` for the files) at a pinned commit.

### Facts verified while designing (2026-12-21)

These add to the research. Sources: GitHub at commit `d69af5a338378c3c585347b4cb23568a51b30bc8`, the newest commit
touching `data/in` (2026-12-18), fetched with curl and Node `fetch`, parsed with the repo's `yaml` 2.9.1; dev `justus`
read with SELECT only.

- `GET https://api.github.com/repos/openstates/people/contents/data/in/legislature?ref=<sha>` returns a JSON array of
  150 entries (`retired`: 225), each `{ name, path, sha, size, download_url, type }`. `download_url` is
  `https://raw.githubusercontent.com/openstates/people/<sha>/<path>`. It works anonymously with Node's default
  User-Agent; `x-ratelimit-remaining` counts down from 60 per hour per IP. The contents API lists at most 1,000 entries
  per directory, so there is no pagination at this size.
- `yaml` with the YAML 1.2 core schema keeps `2012-11-07` and `'41'` as strings. No role field in the 375 files
  parses to anything else.
- **Retired `end_date` values are not end dates for the 2026 turnover.** 36 retired roles end `2026-12-16`, the day
  Open States moved those files to `retired/`. Their successors start `2026-11-04` in `legislature/`. Example: SD 17,
  Nick McKinley `2026-02-09..2026-12-16`, Chris Parker `2026-11-04..open`. End conventions also vary from year to
  year: election day (`2018-11-06`), the day after (`2020-11-04`, `2022-11-09`), and inclusive last days
  (`2022-11-08` before a `2022-11-09` start).
- `retired/` holds non-legislative roles too (`mayor` ×19, `secretary of state` ×2, `governor` ×1), and 84 of its
  roles have no `start_date`. `legislature/` has one role without a start (Ellington's closed House role).
- Some files hold several roles in one seat. Mike Young (`Michael-Young-01bb6149-….yml`, SD 35) has four contiguous
  roles. Craig Snow has overlapping roles in HD 22 and HD 18. Exactly one role per current person is open.
- Dry simulation of the planner in §4 against dev's 187 live Indiana terms: 148 starts re-dated (147 earlier, 1 later:
  `nick-mckinley` 2025-11-18 → 2026-02-09) and 37 confirmed (all `2026-11-04`). One start is unpublished (Greg Walker,
  whose retired role has no `start_date`). One term has no published role (`michelle-davis` HD 58, the mover). 36
  published ends would be later than our derived `2026-11-03` and are rejected. None of the 187 Indiana legislators
  lacks a YAML file. `andy-zay` has a file but no terms. `nick-mckinley` has 0 positions before 2026-02-09, so the
  later start unseats nothing.
- Nothing references `terms.id` (no foreign key in `packages/db/src/schema`). Every reader filters removed terms
  (§4.5).

## 1. Context and scope

Indiana `terms.start_on` is derived from when we first synced: the initial lower bound of 2025-11-18, or the day
after the 2026 election. On a database first synced after an election, M2-14's resolver therefore cannot tell a
wrong-chamber voter id from a mover voting in their old chamber (M2-14 review finding 1). The open-first-term allowance
papers over that silently. Separately, M2-14 writes one warn line per corrected position (finding 4).

This card delivers:

1. **A backfill command**, `ingest indiana-term-history`. It reads the `openstates/people` YAML for Indiana at a
   pinned commit and re-dates each live Indiana term that matches a published role. A changed start is written as a
   new row and the old row is marked removed. Published ends are accepted when they are not later than what we
   observed. Every term is marked `start_source`/`end_source` = `derived` | `published`. The command has a
   `--dry-run` that prints the planned changes against any database without writing. The daily `ingest indiana` is
   unchanged except for one column it now writes (§4.6).
2. **Schema:** enum `term_date_source`, columns `terms.start_source` and `terms.end_source`, and one check constraint
   (§3.1).
3. **QA:** a new check, `indiana-open-first-term-seating`, with a section listing positions seated only through the
   open-first-term allowance, grouped per (session, chamber, legislator). It reports a count and the
   published/derived split of open Indiana term starts. `removals` gains a superseded split for `terms`.
4. **Grouped correction log:** a run-level accumulator in the bills step's tally, flushed once at the end of the run.
   It writes one warn line per (printed name, from slug, to slug) with a count and one example vote key.

**Non-goals.**
- The resolver's allowance is not changed. Whether it should stop applying to published starts is open question 3.
- No terms are inserted for legislators who have none (`andy-zay`), and no historical roles are inserted (§9).
- No closing of open terms from YAML. The daily people step owns closing.
- No cross-person overlap check between different legislators in one seat. QA's `indiana-roster` check covers today's
  seat count.
- No change to the legislator page copy (`SEAT_DATE_NOTE`). It stays true; see open question 3.
- Federal terms are not touched. They keep the column defaults (`derived`), which is accurate because
  `termStartDate(startYear)` computes them.
- No scheduled run. The backfill is run by hand after Open States updates its YAML (elections, appointments).

## 2. Module layout

New files (client → mapper → loader → command):

```
packages/shared/src/http/host-policy.ts                     EDIT: KNOWN_HOSTS.gitHubApi + gitHubRaw, their policies
packages/db/src/schema/enums.ts                             EDIT: TERM_DATE_SOURCES, termDateSourceEnum
packages/db/src/schema/people.ts                            EDIT: terms.startSource, terms.endSource, check constraint
packages/db/drizzle/0005_term_date_sources.sql              NEW: migration (generated, renamed like 0001–0004)
packages/ingest/package.json                                EDIT: dependency "yaml": "^2.9.1" (already in the lockfile)
packages/ingest/src/indiana/client/people-repo-dtos.ts      NEW: zod: GitHub contents listing, person YAML document
packages/ingest/src/indiana/client/people-repo-client.ts    NEW: list a directory at a commit; fetch one raw file
packages/ingest/src/indiana/client/fixtures/                NEW: recorded listings + 9 trimmed person files (§8.2)
packages/ingest/src/indiana/map/parse-person-file.ts        NEW: pure: file text → typed person or typed issue
packages/ingest/src/indiana/map/map-published-roles.ts      NEW: pure: person → Indiana legislative roles
packages/ingest/src/indiana/map/plan-term-history.ts        NEW: pure: stored terms × published roles → plan
packages/ingest/src/indiana/load/read-term-history-subjects.ts  NEW: Indiana legislators + live terms + district codes
packages/ingest/src/indiana/load/load-term-history.ts       NEW: one transaction per legislator: remove + upsert
packages/ingest/src/indiana/load/load-people.ts             EDIT: opened terms write endSource 'derived' (managed)
packages/ingest/src/indiana/command/term-history-report.ts  NEW: counts type, pure tallies and stderr lines
packages/ingest/src/indiana/command/run-term-history.ts     NEW: orchestration (run row, fetch, plan, write/print)
packages/ingest/src/indiana/command/chamber-correction-log.ts  NEW: pure accumulator + group summary
packages/ingest/src/indiana/command/bills-step.ts           EDIT: accumulate, flush once at run end
packages/ingest/src/indiana/constants.ts                    EDIT: INDIANA_INGEST_SCOPES.termHistory, commit constant, log docs
packages/ingest/src/indiana/errors.ts                       EDIT: two error classes (§5)
packages/ingest/src/commands/indiana-term-history.ts        NEW: CLI: options, env, lock, report, exit code
packages/ingest/src/cli.ts                                  EDIT: register the command
packages/ingest/src/qa/sections/open-first-term-seating.ts  NEW: SQL reader + pure summarizer
packages/ingest/src/qa/qa-report.ts                         EDIT: types, QA_CHECK_IDS, QaReportSections field
packages/ingest/src/qa/collect-qa-report.ts                 EDIT: read the section in the snapshot transaction
packages/ingest/src/qa/evaluate-qa-checks.ts                EDIT: indianaOpenFirstTermSeating check
packages/ingest/src/qa/render-qa-report.ts                  EDIT: 'OPEN FIRST TERM' section
packages/ingest/src/qa/testing/qa-report-builders.ts        EDIT: healthySections() defaults
packages/ingest/src/qa/sections/removals.ts                 EDIT: terms superseded sibling
packages/ingest/src/qa/parse-ingest-scope.ts                EDIT: 'indiana-term-history' kind
```

## 3. Public interfaces

### 3.1 Schema (`enums.ts`, `people.ts`)

```ts
// enums.ts
/** Who set a term's date: computed by our ingest from what it observed, or stated by a source. */
export const TERM_DATE_SOURCES = ['derived', 'published'] as const;
export type TermDateSource = (typeof TERM_DATE_SOURCES)[number];
export const termDateSourceEnum = pgEnum('term_date_source', TERM_DATE_SOURCES);

// people.ts, inside terms
    /** M2-17. 'published' when a source states the first day (Indiana: openstates/people YAML). */
    startSource: termDateSourceEnum('start_source').notNull().default('derived'),
    /** M2-17. Describes end_on; an open term is always 'derived' (check below). */
    endSource: termDateSourceEnum('end_source').notNull().default('derived'),
// table extras
    check('terms_open_end_derived', sql`${table.endOn} is not null or ${table.endSource} = 'derived'`),
```

#### Schema changes (proposed; the orchestrator amends `docs/design/schema.md` at merge)

Migration `0005_term_date_sources.sql` (additive; existing rows become `derived`/`derived`, which is true of every
row today):

```sql
CREATE TYPE "public"."term_date_source" AS ENUM('derived', 'published');--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "start_source" "term_date_source" DEFAULT 'derived' NOT NULL;--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "end_source" "term_date_source" DEFAULT 'derived' NOT NULL;--> statement-breakpoint
ALTER TABLE "terms" ADD CONSTRAINT "terms_open_end_derived" CHECK ("terms"."end_on" is not null or "terms"."end_source" = 'derived');
```

schema.md amendment text:

- Enums block: add `create type term_date_source as enum ('derived', 'published');`.
- `terms` DDL, after `source_ref`:
  ```sql
  start_source   term_date_source not null default 'derived',  -- M2-17: 'published' when a source states the day
                                                 -- (Indiana: openstates/people YAML at a pinned commit); federal terms
                                                 -- are computed from term years and stay 'derived'
  end_source     term_date_source not null default 'derived',  -- describes end_on; an open term is 'derived'
  ...
  check (end_on is not null or end_source = 'derived')
  ```
- `ingest_runs.counts` comment: append `indiana:term-history (M2-17): filesListed, startsConfirmed, startsRedated,
  startsUnpublished, endsPublished, endsLaterThanObserved, termsWithoutPublishedRole, termsAmbiguous,
  legislatorsWithoutTerms, legislatorsMissingFromSource, and sourceCommit (the pinned openstates/people commit, a
  string).`
- "Writing legislators, identifiers and terms (A17)", new item 5: *Published dates (M2-17).* `ingest
  indiana-term-history` re-dates `openstates:current_role` terms from the openstates/people YAML. A changed `start_on`
  is a correction: in the legislator's transaction, `markRowsRemoved` scoped by `(legislator_id, source_ref)` marks
  the derived row, and the published row is upserted on `(legislator_id, district_id, start_on)`. That upsert
  restores an earlier published row with the same key. A published end is taken only when it is not later than the
  stored end. The daily people step never re-dates an open term and never writes `start_source`. It writes
  `end_source = 'derived'` with every term it opens.
- Loader contract, removals: `terms` gains a superseded split (a removed term with a live sibling of the same
  legislator, district and chamber).

The design-conformance test (`packages/db/src/schema/schema-conformance.acceptance.integration.test.ts`) hard-codes
schema.md's columns and enum labels. It is updated in the same commit as the migration.

### 3.2 Host policies (`host-policy.ts`)

```ts
export const KNOWN_HOSTS = {
  // ...existing...
  /** GitHub REST API: directory listings of openstates/people at a pinned commit (M2-17). Anonymous. */
  gitHubApi: 'api.github.com',
  /** Raw files of a GitHub repository at a pinned commit (M2-17). */
  gitHubRaw: 'raw.githubusercontent.com',
} as const;

/** GitHub's anonymous REST limit per IP (rolling hour). The backfill makes two calls per run. */
export const GITHUB_ANONYMOUS_REQUESTS_PER_HOUR = 60;
const GITHUB_API_BURST = 2;

[KNOWN_HOSTS.gitHubApi]: Object.freeze({
  ...DEFAULT_HOST_POLICY,
  rateLimit: perHour(GITHUB_ANONYMOUS_REQUESTS_PER_HOUR, GITHUB_API_BURST),
  logQueryString: true,          // ?ref=<sha>: public
  captureBodyPreview: true,
}),
[KNOWN_HOSTS.gitHubRaw]: Object.freeze({
  ...DEFAULT_HOST_POLICY,
  rateLimit: POLITE_RATE_LIMIT,  // 2/s, burst 2: ~187 files ≈ 95 s
  logQueryString: true,
  captureBodyPreview: true,
}),
```

No daily budget: GitHub is not the Open States budget. The term-history run never writes `apiRequests`, so
`sumApiRequestsOnUtcDay('openstates', …)` is unaffected.

### 3.3 Client and DTOs (`people-repo-dtos.ts`, `people-repo-client.ts`)

```ts
/** openstates/people, the hand-curated source behind Open States' people data. */
export const OPENSTATES_PEOPLE_REPOSITORY = { owner: 'openstates', name: 'people' } as const;
/** Default pinned commit: newest touching data/in as of 2026-12-21 ("IN: move re-elected Jeff Ellington …"). */
export const OPENSTATES_PEOPLE_DEFAULT_COMMIT = 'd69af5a338378c3c585347b4cb23568a51b30bc8';
/** A full commit SHA; short SHAs are refused so a run is reproducible. */
export const GIT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
export const INDIANA_PEOPLE_DIRECTORIES = ['data/in/legislature', 'data/in/retired'] as const;
export type IndianaPeopleDirectory = (typeof INDIANA_PEOPLE_DIRECTORIES)[number];
/** The contents API truncates a directory listing at this many entries. */
export const GITHUB_CONTENTS_LISTING_LIMIT = 1_000;
/** 'Mark-Genda-38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd.yml' → the uuid. */
export const PERSON_FILE_NAME_PATTERN =
  /^.+-(?<uuid>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.yml$/;
export const OPENSTATES_PERSON_ID_PATTERN =
  /^ocd-person\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const gitHubContentsEntrySchema = z
  .object({
    type: z.enum(['file', 'dir', 'symlink', 'submodule']),
    name: z.string().min(1),
    path: z.string().min(1),
  })
  .loose();
export const gitHubContentsListingSchema = z.array(gitHubContentsEntrySchema);

const isoDateSchema = z.string().refine(isIsoDate, { message: 'expected YYYY-MM-DD' });
export const peopleRepoRoleSchema = z
  .object({
    type: z.string().min(1),                 // 'upper' | 'lower' | 'mayor' | 'secretary of state' | …
    jurisdiction: z.string().min(1),
    district: z.string().min(1).optional(),  // absent on executive and municipal roles
    start_date: isoDateSchema.optional(),
    end_date: isoDateSchema.optional(),
  })
  .loose();
export const peopleRepoPersonSchema = z
  .object({
    id: z.string().regex(OPENSTATES_PERSON_ID_PATTERN),
    name: z.string().min(1),
    roles: z.array(peopleRepoRoleSchema),
  })
  .loose();
export type PeopleRepoRole = z.output<typeof peopleRepoRoleSchema>;
export type PeopleRepoPerson = z.output<typeof peopleRepoPersonSchema>;

/** One person file at a commit. The raw URL is built here, never taken from the listing. */
export interface PeopleRepoFileRef {
  readonly directory: IndianaPeopleDirectory;
  readonly fileName: string;
  /** 'ocd-person/<uuid>' from the file name. */
  readonly personIdFromFileName: string;
  readonly rawUrl: URL;
}

export type PeopleRepoListingEntry =
  | { readonly kind: 'person-file'; readonly ref: PeopleRepoFileRef }
  | { readonly kind: 'unrecognised'; readonly directory: IndianaPeopleDirectory; readonly name: string };

export interface PeopleRepoClient {
  /** One api.github.com request. @throws OpenStatesPeopleRepoUnavailableError, OpenStatesPeopleRepoListingError */
  readonly listDirectory: (
    commit: string,
    directory: IndianaPeopleDirectory,
    signal?: AbortSignal,
  ) => Promise<readonly PeopleRepoListingEntry[]>;
  /** One raw.githubusercontent.com request (getText). @throws OpenStatesPeopleRepoUnavailableError */
  readonly fetchFile: (ref: PeopleRepoFileRef, signal?: AbortSignal) => Promise<string>;
}

export function createPeopleRepoClient(dependencies: { readonly http: HttpClient }): PeopleRepoClient;
```

`listDirectory` asks `https://api.github.com/repos/openstates/people/contents/<directory>?ref=<commit>` with
`Accept: application/vnd.github+json`. It refuses a listing whose length reaches `GITHUB_CONTENTS_LISTING_LIMIT`
(truncated) or any entry whose `path` is not `<directory>/<name>` (`OpenStatesPeopleRepoListingError`). It ignores
`type !== 'file'` and names without `.yml`. A `.yml` name that does not match `PERSON_FILE_NAME_PATTERN` becomes an
`unrecognised` entry. The raw URL is `https://raw.githubusercontent.com/openstates/people/<commit>/<directory>/<name>`,
with the name percent-encoded per path segment.

### 3.4 Pure mappers (`parse-person-file.ts`, `map-published-roles.ts`)

```ts
export const PERSON_FILE_ISSUE_KINDS = ['yaml-invalid', 'schema-invalid', 'source-id-mismatch'] as const;
export type PersonFileIssueKind = (typeof PERSON_FILE_ISSUE_KINDS)[number];

export type PersonFileParse =
  | { readonly kind: 'parsed'; readonly person: PeopleRepoPerson }
  | {
      readonly kind: 'issue';
      readonly issue: PersonFileIssueKind;
      readonly fileName: string;
      /** Schema issue summary, YAML error message, or the two ids; never the file body. */
      readonly detail: string;
    };

/**
 * `yaml.parse(text, { version: '1.2', schema: 'core', uniqueKeys: true })` (dates stay strings), then
 * peopleRepoPersonSchema, then `person.id === ref.personIdFromFileName`, else 'source-id-mismatch'.
 */
export function parsePersonFile(ref: PeopleRepoFileRef, text: string): PersonFileParse;

export const INDIANA_JURISDICTION_ID = 'ocd-jurisdiction/country:us/state:in/government';
/** Open States role types of the General Assembly. */
export const CHAMBER_BY_PEOPLE_ROLE_TYPE = { upper: 'senate', lower: 'house' } as const satisfies Readonly<
  Record<string, Chamber>
>;

/** One Indiana General Assembly role as published. Dates are taken verbatim (end_date as an inclusive last day, §4.3). */
export interface PublishedRole {
  readonly chamber: Chamber;
  /** 'IN-SD-41', via parseIndianaDistrictNumber + formatIndianaStateDistrictCode. */
  readonly districtCode: string;
  readonly startOn: string | null;
  readonly endOn: string | null;
}

export type PublishedRoleIssue =
  | { readonly kind: 'district-invalid'; readonly roleType: string; readonly district: string | null; readonly reason: string }
  | { readonly kind: 'start-after-end'; readonly districtCode: string; readonly startOn: string; readonly endOn: string };

export interface PublishedRoleMapping {
  readonly roles: readonly PublishedRole[];
  /** Roles of another type or jurisdiction (mayor, secretary of state, …): skipped silently, counted. */
  readonly ignoredRoles: number;
  readonly issues: readonly PublishedRoleIssue[];
}

export function mapPublishedRoles(person: PeopleRepoPerson): PublishedRoleMapping;
```

### 3.5 Planner (`plan-term-history.ts`)

```ts
/** A live 'openstates:current_role' term as stored. */
export interface StoredIndianaTerm {
  readonly termId: string;
  readonly chamber: Chamber;
  readonly districtId: string;
  readonly districtCode: string;
  readonly party: string | null;
  readonly startOn: string;
  readonly endOn: string | null;
  readonly startSource: TermDateSource;
  readonly endSource: TermDateSource;
}

/** One Open States legislator and their live Indiana terms. */
export interface TermHistorySubject {
  readonly legislatorId: string;
  /** legislators.source_id, 'ocd-person/<uuid>'. */
  readonly personId: string;
  readonly slug: string;
  readonly isActive: boolean;
  readonly terms: readonly StoredIndianaTerm[];
}

export const TERM_START_OUTCOMES = ['confirmed', 'redated', 'unpublished', 'no-published-role', 'ambiguous-role'] as const;
export type TermStartOutcome = (typeof TERM_START_OUTCOMES)[number];
export const TERM_END_OUTCOMES = [
  'open',                 // stored term is open; nothing to publish
  'published',            // role end ≤ stored end: taken
  'later-than-observed',  // role end > stored end: kept derived (2026-12-16 curation dates)
  'unpublished',          // matched role has no end_date (stored closed): kept derived
  'no-published-role',
  'ambiguous-role',
] as const;
export type TermEndOutcome = (typeof TERM_END_OUTCOMES)[number];

/** The row the term should be after the backfill (TermInsert-compatible for the upsert). */
export interface PlannedTermRow {
  readonly legislatorId: string;
  readonly districtId: string;
  readonly chamber: Chamber;
  readonly party: string | null;
  readonly startOn: string;
  readonly endOn: string | null;
  readonly startSource: TermDateSource;
  readonly endSource: TermDateSource;
}

export interface PlannedTerm {
  readonly stored: StoredIndianaTerm;
  readonly startOutcome: TermStartOutcome;
  readonly endOutcome: TermEndOutcome;
  /** For reporting only: the published end that was refused ('later-than-observed'). */
  readonly refusedEndOn: string | null;
  readonly next: PlannedTermRow;
  /** 'redate': stored row removed, `next` upserted. 'update': same key, managed columns change. 'none': no write. */
  readonly write: 'redate' | 'update' | 'none';
}

export const PERSON_PLAN_CONFLICTS = ['overlap', 'start-after-end', 'role-claimed-twice', 'role-invalid'] as const;
export type PersonPlanConflict = (typeof PERSON_PLAN_CONFLICTS)[number];

export type PersonTermPlan =
  | { readonly kind: 'planned'; readonly subject: TermHistorySubject; readonly terms: readonly PlannedTerm[] }
  /** Nothing is written for this legislator; counted failed ('person-conflict'), warned with slug and detail. */
  | {
      readonly kind: 'conflict';
      readonly subject: TermHistorySubject;
      readonly conflict: PersonPlanConflict;
      readonly detail: string;
    };

/** Pure. Rules in §4.3. */
export function planPersonTermHistory(subject: TermHistorySubject, mapping: PublishedRoleMapping): PersonTermPlan;
```

### 3.6 Loader (`read-term-history-subjects.ts`, `load-term-history.ts`)

```ts
/** Every Open States legislator (active or not) with live terms whose source_ref is OPENSTATES_TERM_SOURCE_REF. */
export async function readTermHistorySubjects(executor: DatabaseExecutor): Promise<readonly TermHistorySubject[]>;

export interface PersonTermHistoryWrite {
  readonly removed: number;
  readonly inserted: number;
  readonly updated: number;
  readonly restored: number;
}

/**
 * One withTransaction per legislator: re-read the legislator's live source_ref terms and throw Error if they
 * differ from plan.subject.terms (impossible under the run lock); markRowsRemoved({ table: terms,
 * scope: [legislatorId, sourceRef], keyColumn: terms.id, keepKeys: live ids − redated ids }) when anything is
 * re-dated; then upsertByNaturalKey(terms, rows of write ≠ 'none', { conflictTarget: [legislatorId, districtId,
 * startOn], managedColumns: ['chamber','party','endOn','sourceRef','startSource','endSource'] }).
 * Precondition: plan.kind === 'planned' and some term has write ≠ 'none'.
 */
export async function loadPersonTermHistory(
  executor: DatabaseExecutor,
  plan: Extract<PersonTermPlan, { kind: 'planned' }>,
): Promise<PersonTermHistoryWrite>;
```

`load-people.ts` change: each opened term row adds `endSource: 'derived'`, and `managedColumns` becomes
`['chamber','party','endOn','sourceRef','endSource']`. A reopened or restored row therefore never keeps a stale
published end. `startSource` is deliberately not managed, so an open that collides with a published row of the same
key keeps `published`.

### 3.7 Command and report (`run-term-history.ts`, `term-history-report.ts`, `commands/indiana-term-history.ts`)

```ts
export const INDIANA_INGEST_SCOPES = {
  sessions: 'indiana:sessions',
  people: 'indiana:people',
  /** M2-17 backfill; in the indiana: family, so the run lock's stale sweep covers it. */
  termHistory: 'indiana:term-history',
} as const;

export const TERM_HISTORY_FAILURE_KINDS = [
  'unrecognised-file-name', 'duplicate-person-file', 'yaml-invalid', 'schema-invalid',
  'source-id-mismatch', 'person-conflict',
] as const;
export type TermHistoryFailureKind = (typeof TERM_HISTORY_FAILURE_KINDS)[number];

export interface IndianaTermHistoryRunCounts extends IngestRunCounts {
  readonly fetched: number;    // person files fetched
  readonly inserted: number;   // published rows inserted (re-dates)
  readonly updated: number;    // same-key rows whose sources/end changed
  readonly unchanged: number;  // terms needing no write
  readonly restored: number;   // re-dates that restored an earlier removed row
  readonly removed: number;    // derived rows marked removed
  readonly skipped: number;    // listed files of people we do not hold (retired members never synced)
  readonly failed: number;     // = sum of failedByKind
  readonly failedByKind?: Readonly<Partial<Record<TermHistoryFailureKind, number>>>;
  readonly filesListed: number;
  readonly startsConfirmed: number;
  readonly startsRedated: number;
  readonly startsUnpublished: number;
  readonly endsPublished: number;
  readonly endsLaterThanObserved: number;
  readonly termsWithoutPublishedRole: number;
  readonly termsAmbiguous: number;
  readonly legislatorsWithoutTerms: number;      // file found, no live term (andy-zay): nothing inserted
  readonly legislatorsMissingFromSource: number; // held by us, no file at the commit
  readonly sourceCommit: string;
}

/** One printable change (dry run and real run print the same lines). */
export interface TermHistoryChangeLine {
  readonly slug: string;
  readonly chamber: Chamber;
  readonly districtCode: string;
  readonly startOutcome: TermStartOutcome;
  readonly endOutcome: TermEndOutcome;
  readonly storedStartOn: string;
  readonly nextStartOn: string;
  readonly storedEndOn: string | null;
  readonly nextEndOn: string | null;
  readonly refusedEndOn: string | null;
}

export interface IndianaTermHistoryReport {
  readonly dryRun: boolean;
  readonly commit: string;
  readonly runId: string | null;            // null on a dry run
  readonly counts: IndianaTermHistoryRunCounts;
  /** Every term except 'confirmed' with write 'none' and 'open' (the quiet majority on a re-run). */
  readonly changes: readonly TermHistoryChangeLine[];
  readonly conflicts: readonly { readonly slug: string; readonly conflict: PersonPlanConflict; readonly detail: string }[];
}

export interface TermHistoryDependencies {
  readonly db: DatabaseExecutor;
  readonly peopleRepo: PeopleRepoClient;
  readonly logger: Logger;
  readonly runStore: IngestRunStore;   // createDryRunIngestRunStore on a dry run
}

/** Unlocked body; the command wraps it in the Indiana run lock unless dry. */
export async function runIndianaTermHistory(
  dependencies: TermHistoryDependencies,
  options: { readonly commit: string; readonly dryRun: boolean; readonly signal?: AbortSignal },
): Promise<IndianaTermHistoryReport>;

/** Pure: report → stderr lines (header, one line per change/conflict, summary, '(dry run: nothing written)'). */
export function formatTermHistoryReport(report: IndianaTermHistoryReport): readonly string[];

// commands/indiana-term-history.ts
export const TERM_HISTORY_EXIT_CODES = { ok: 0, failure: 1, invalidUsage: 2 } as const;
export type TermHistoryExitCode = (typeof TERM_HISTORY_EXIT_CODES)[keyof typeof TERM_HISTORY_EXIT_CODES];
export const termHistoryOptionsSchema = z
  .object({
    commit: z.string().trim().regex(GIT_COMMIT_SHA_PATTERN).default(OPENSTATES_PEOPLE_DEFAULT_COMMIT),
    dryRun: z.boolean().optional(),
    recordFixtures: z.string().trim().min(1).optional(),
  })
  .strict();
export async function runIndianaTermHistoryCommand(rawOptions: unknown, overrides?: TermHistoryOverrides): Promise<TermHistoryExitCode>;
export function registerIndianaTermHistoryCommand(program: Command, overrides?: TermHistoryOverrides): void;
```

### 3.8 Grouped correction log (`chamber-correction-log.ts`)

```ts
/** One (printed name, from, to) group of a run. */
export interface ChamberCorrectionGroup {
  readonly voterName: string;
  readonly fromLegislator: string;
  readonly toLegislator: string | null;
  readonly count: number;
  /** The first correction's vote key seen in the run. */
  readonly exampleVoteKey: string;
}

/** Keyed by JSON.stringify([voterName, fromLegislator, toLegislator]). */
export type ChamberCorrectionGroups = ReadonlyMap<string, ChamberCorrectionGroup>;
export const NO_CHAMBER_CORRECTION_GROUPS: ChamberCorrectionGroups = new Map();

/** Pure: a new map with `corrections` folded in (count += 1; the example is kept from the first). */
export function addChamberCorrections(
  groups: ChamberCorrectionGroups,
  corrections: readonly VoterChamberCorrection[],
): ChamberCorrectionGroups;

/** Pure: groups sorted by voterName, fromLegislator, toLegislator (null last), by code unit. */
export function listChamberCorrectionGroups(groups: ChamberCorrectionGroups): readonly ChamberCorrectionGroup[];

/** One warn line per group: { voterName, fromLegislator, toLegislator, count, exampleVoteKey }. */
export function flushChamberCorrectionLog(logger: Logger, groups: ChamberCorrectionGroups): void;
```

`BillsTally` gains `chamberCorrectionGroups: ChamberCorrectionGroups` (reassigned, never mutated). The
`VOTER_CHAMBER_CORRECTED_LOG_MESSAGE` text is unchanged. Its doc comment becomes "once per (printed name, from, to)
group per run".

### 3.9 QA (`qa-report.ts`, `sections/open-first-term-seating.ts`)

```ts
// QA_CHECK_IDS: insert 'indiana-open-first-term-seating' right after 'indiana-voter-chamber-mismatch'.

/** Positions seated only because the legislator's earliest live term counts as open backwards (M2-14 §3.2a). */
export interface QaOpenFirstTermSeating {
  readonly session: string;
  readonly chamber: Chamber;
  readonly legislatorSlug: string;
  readonly legislatorName: string;
  /** The allowance term: its stored start and who set it. 'published' here means a vote predates a published start. */
  readonly termStartOn: string;
  readonly termStartSource: TermDateSource;
  readonly positions: number;
  readonly votes: number;
  readonly earliestVotedOn: string;
  readonly latestVotedOn: string;
}

/** Live open Indiana terms by start source (AC1's flag, visible in `just qa`). */
export type QaIndianaOpenTermStarts = Readonly<Record<TermDateSource, number>>;

export interface QaReportSections {
  // ...existing...
  readonly openFirstTermSeatings: readonly QaOpenFirstTermSeating[];
  readonly indianaOpenTermStarts: QaIndianaOpenTermStarts;
}

// sections/open-first-term-seating.ts
export interface OpenFirstTermSeatingRow { /* camelCase of the SQL row */ }
export function summarizeOpenFirstTermSeatings(rows: readonly OpenFirstTermSeatingRow[]): readonly QaOpenFirstTermSeating[];
export async function readOpenFirstTermSeatings(executor: DatabaseExecutor): Promise<readonly QaOpenFirstTermSeating[]>;
export async function readIndianaOpenTermStarts(executor: DatabaseExecutor): Promise<QaIndianaOpenTermStarts>;
```

Check status: `warn` when any group exists, otherwise `pass`. Observed text: `N positions on M votes (K
legislators) seated only through the open-first-term allowance; open Indiana terms: P published starts, D derived`.
Rule text: `no live Indiana position is seated only because its legislator's earliest term counts as open backwards`.
`QA_REPORT_SCHEMA_VERSION` stays 1: the change is additive, as M2-14's was.

## 4. Data flow

### 4.1 `ingest indiana-term-history` (real run)

1. **CLI boundary.** Parse the options with zod; anything invalid → exit 2. `loadEnv` needs only `DATABASE_URL` and
   `LOG_LEVEL`; no Open States key is read. Build `createHttpClient({ logger, fetch: recordingFetch? })`, the people
   repo client and the database handle.
2. **Lock.** `withTryAdvisoryLock(pool, INDIANA_INGEST_ADVISORY_LOCK_KEY, …)`, the M1-13 run lock that `ingest
   indiana` and `repair-latest-actions` take. If it is held, `IngestAlreadyRunningError` → exit 1, before any
   request. Once held, `abandonStaleRuns('openstates', { scopePrefix: 'indiana:' })`, as `runLockedIndianaIngest`
   does.
3. **Run row.** `runStore.start({ source: 'openstates', scope: 'indiana:term-history', since: undefined })`.
4. **List.** `listDirectory(commit, 'data/in/legislature')`, then `'data/in/retired'`. That is two api.github.com
   requests, sequential.
5. **Read subjects.** `readTermHistorySubjects(db)`: every `legislators.source = 'openstates'` row with its live
   `openstates:current_role` terms and district codes, indexed by `source_id`.
6. **Partition the listing.**
   - `unrecognised` file names: failed `unrecognised-file-name`, one warn line each.
   - A person id listed in both directories: failed `duplicate-person-file`, and that person is skipped.
   - A person id we do not hold: `skipped`. In `legislature/` this warns per file (roster drift between the API and
     the YAML). In `retired/` it is counted only, because most retired people predate our data.
   - Held legislators without a file: `legislatorsMissingFromSource`. Active ones warn per slug.
7. **Fetch.** `fetchFile` for each held person's file, one at a time; the host policy paces them at 2/s. All
   fetching finishes before any write, so a network failure fails the run with nothing written.
8. **Parse and map** (pure). `parsePersonFile` → issue kinds counted failed and warned per file (file name and kind;
   the detail is a schema summary, never the body). Then `mapPublishedRoles`.
9. **Plan** (pure). `planPersonTermHistory` per held legislator with a parsed file (§4.3). A subject with zero terms
   counts as `legislatorsWithoutTerms`. `conflict` plans are counted failed `person-conflict` and warned with slug,
   conflict and detail.
10. **Write.** For each `planned` plan with any write, `loadPersonTermHistory`, one transaction per legislator, in
    slug order. Outcomes are summed into the counts.
11. **Finish.** `runStore.finish(runId, { status: 'succeeded', counts, watermark: null, error: null })`, with
    `counts.sourceCommit = commit` and `filesListed` = both listings. Any thrown error finishes the row `failed`
    with `describeErrorForRun` and propagates (exit 1). Lock loss is handled by `withTryAdvisoryLock` (M2-18).
12. **Report.** `formatTermHistoryReport` lines go to stderr, and one structured `info` line is logged with the
    counts.

### 4.2 `--dry-run`

The same as §4.1 except: no lock and no `ingest_runs` row (`createDryRunIngestRunStore`), and step 10 is skipped.
The plan is the output. It fetches from GitHub (allowed) and reads the database, so pointing `DATABASE_URL` at dev
shows exactly what a real run would change:

```
just ingest indiana-term-history --dry-run
just ingest indiana-term-history --dry-run --commit <40-hex sha>
```

Expected lines (format, dev today):

```
indiana-term-history: openstates/people@d69af5a3 — 375 files listed (150 legislature, 225 retired), 187 fetched, 188 skipped
  re-date  house   IN-HD-41  mark-genda      start 2025-11-18 → 2022-11-09 (published)
  re-date  senate  IN-SD-17  nick-mckinley   start 2025-11-18 → 2026-02-09 (published); end 2026-11-03 kept (published 2026-12-16 is later than observed)
  keep     house   IN-HD-58  michelle-davis  start 2025-11-18 derived (no published role)
  keep     senate  IN-SD-41  greg-walker     start 2025-11-18 derived (role has no start_date); end 2026-11-03 kept (published 2026-12-16 is later than observed)
  ...
summary: 148 re-dated, 37 confirmed, 1 unpublished start, 1 without a published role, 0 ambiguous, 0 conflicts;
         ends: 0 published, 36 later than observed (kept derived); 1 legislator without terms (andy-zay)
(dry run: nothing written)
```

There is no incremental mode. The run is a full comparison at a commit, and a re-run at the same commit is a no-op
(§6).

### 4.3 Planning rules (`planPersonTermHistory`)

Per held legislator, with roles from `mapPublishedRoles`:

1. If `mapping.issues` is non-empty: `conflict: 'role-invalid'`. A bad district on an Indiana legislative role is
   data we cannot interpret, so nothing is written for that person.
2. **Match** each stored term against the roles with the same `chamber` and `districtCode`:
   - stored **open** (`endOn === null`): candidates are the roles with `endOn === null`.
   - stored **closed**: candidates are the roles overlapping `[stored.startOn, stored.endOn]`, where a missing role
     start counts as −∞ and a missing role end as +∞.
   - Exactly one candidate means matched. None means `no-published-role` (for example Davis's House term: her YAML
     no longer has it). More than one means `ambiguous-role`. Both leave the term as stored.
   - One role matched by two stored terms: `conflict: 'role-claimed-twice'`.
3. **Start:** the role has no `startOn` → `unpublished` (stored start and source kept). Equal → `confirmed`
   (`startSource = 'published'`). Different → `redated` (`startOn = role.startOn`, `startSource = 'published'`), in
   either direction (McKinley moves later: our initial lower bound was earlier than his appointment).
4. **End:** stored open → `open` (`endSource = 'derived'`). Stored closed and role end present: if role end ≤ stored
   end, `published` (`endOn = role.endOn`, `endSource = 'published'`); otherwise `later-than-observed`, keeping the
   stored end and source, with `refusedEndOn` recorded. Stored closed and role open or without an end →
   `unpublished`.
   *Why the guard:* our stored end of a closed term comes from observing the member gone from the roster, or from
   the election rule. A published end after it contradicts an observation, and at this commit it is always a
   curation date (`2026-12-16`) that would overlap the successor who took office on 2026-11-04. A published end
   earlier than ours (resignations, where our end is "run date − 1") is better information and is taken.
   `end_date` is taken verbatim as the inclusive last day, matching `terms.end_on`. Open States mixes conventions
   (§Facts). Verbatim is never later than the convention of the successor's first day, and the guard already
   excludes the cases where it would matter.
5. **Validate** the person's resulting terms: `next.startOn > next.endOn` → `conflict: 'start-after-end'`. Any two
   resulting terms overlapping (inclusive) → `conflict: 'overlap'`.
6. **Write kind:** `startOn` changed → `redate`. Otherwise any of `startSource`, `endOn`, `endSource` changed →
   `update`. Otherwise `none`.

Exhaustive unit tests cover each branch (§8).

### 4.4 Writes for one legislator (`loadPersonTermHistory`)

Inside `withTransaction`:

1. `select id, district_id, start_on, end_on, start_source, end_source from terms where legislator_id = $1 and
   source_ref = 'openstates:current_role' and removed_at is null`. If it differs from `plan.subject.terms` → `throw
   new Error(...)`. That is impossible under the run lock, which every Indiana writer takes.
2. If any term is `redate`: `markRowsRemoved` with scope `[terms.legislatorId = id, terms.sourceRef =
   'openstates:current_role']`, `keyColumn: terms.id`, `keepKeys` = live ids minus the re-dated ids.
3. `upsertByNaturalKey(terms, rows)` for every `redate`/`update` term, with `sourceRef: OPENSTATES_TERM_SOURCE_REF`,
   conflict target `(legislator_id, district_id, start_on)` and the six managed columns. A re-date to a start that
   an earlier run already wrote and later superseded restores that row (`restored`).

### 4.5 Effect of re-keying on what reads `terms` (decision 3)

No foreign key references `terms.id`. Every reader filters removed rows:

| Reader | Filter | Effect after the backfill |
|---|---|---|
| `indiana/load/read-voter-directory.ts` (resolver, M2-14) | `notRemoved(terms)` | Real starts. The strict seat test passes for long-serving members, so the allowance is reached only for genuinely early votes. The earliest term is now the published one. |
| `indiana/load/load-people.ts` (daily) | open, live terms | Open term already in the right district → unchanged: never re-dated, `start_source` kept. |
| `qa/sections/voter-chamber-mismatch.ts`, `sessions-and-roster.ts` (`readIndianaSeats`) | `t.removed_at is null` | Same results on dev (seat count on today's date is unaffected). |
| `qa/sections/removals.ts` | reads removed rows on purpose | `terms` shows 148 removed, 148 superseded (new sibling rule). |
| `web/.../query-legislator-page-rows.ts` → "In this seat since" | `notRemoved(terms)` | Shows the published date (e.g. Mark Genda: November 9, 2022) after the next build. `SEAT_DATE_NOTE` stays true. |
| `web/.../query-vote-page-rows.ts` (seat at the vote) | `notRemoved(terms)` | Unchanged on dev: no vote predates 2025-11-18. |
| `geo/.../find-current-legislators.ts` | `notRemoved(terms)` | Unchanged: open terms stay open. |
| `federal/store/*` | `source_ref like 'congress:%'` | Not touched. |

### 4.6 Daily `ingest indiana`

The only change is `endSource: 'derived'` on opened rows (§3.6). The people step's term plan, sessions and bills are
unchanged, so the daily sync makes no GitHub requests and no extra Open States requests.

### 4.7 Grouped correction log (bills step)

`noteChamberCorrections` keeps its counting and is still called only after a bill's successful load (or after
mapping in a dry run), so a failed bill contributes nothing. Instead of logging, it sets
`tally.chamberCorrectionGroups = addChamberCorrections(tally.chamberCorrectionGroups, bundle.chamberCorrections)`.
`runBillsStep` calls `flushChamberCorrectionLog(logger, tally.chamberCorrectionGroups)` exactly once:

- on the normal path (success or quota stop), right after `finishStepRun`;
- on the error path, before the rethrow, so the corrections of bills loaded before the failure are still logged.

One bills step runs per `ingest indiana` run, so this is once per run.

### 4.8 QA

`collect-qa-report.ts` calls `readOpenFirstTermSeatings` and `readIndianaOpenTermStarts` inside the existing
repeatable-read snapshot. The allowance-only SQL:

```sql
select s.identifier as session, v.chamber::text as chamber,
       l.slug as legislator_slug, l.display_name as legislator_name,
       a.start_on::text as term_start_on, a.start_source::text as term_start_source,
       count(distinct p.id)::int as positions, count(distinct v.id)::int as votes,
       min(v.voted_on)::text as earliest_voted_on, max(v.voted_on)::text as latest_voted_on
  from vote_positions p
  join votes v on v.id = p.vote_id and v.removed_at is null and v.source = 'openstates'
  join legislative_sessions s on s.id = v.session_id
  join legislators l on l.id = p.legislator_id
  -- the allowance term: earliest live term overall, in the vote's chamber, starting after the vote, end bound holds
  join terms a on a.legislator_id = p.legislator_id and a.removed_at is null
              and a.chamber = v.chamber and a.start_on > v.voted_on
              and a.start_on = (select min(e.start_on) from terms e
                                 where e.legislator_id = a.legislator_id and e.removed_at is null)
              and (a.end_on is null or v.voted_on <= a.end_on)
 where p.removed_at is null
   -- and the strict test (heldSeatOn) fails
   and not exists (select 1 from terms t
                    where t.legislator_id = p.legislator_id and t.removed_at is null
                      and t.chamber = v.chamber and t.start_on <= v.voted_on
                      and (t.end_on is null or v.voted_on <= t.end_on))
 group by 1, 2, 3, 4, 5, 6
```

This set is disjoint from `indiana-voter-chamber-mismatch`, which counts positions failing both tests. The header
comment states that it mirrors `heldSeatOnWithOpenFirstTerm` minus `heldSeatOn`, the same manual invariant M2-14
documents. `readIndianaOpenTermStarts`: `select start_source, count(*) from terms t join legislators l on … and
l.source = 'openstates' where t.removed_at is null and t.end_on is null group by 1`, with zeros filled for missing
keys.

Render: section `OPEN FIRST TERM`, one line per group:
`  2026 senate: tyler-johnson (Tyler Johnson): 50 positions on 1 vote, 2026-01-14..2026-01-14; first term starts 2026-11-04 (derived)`.
The section also gets one header line: `open Indiana terms: 150 published starts, 0 derived`.

## 5. Error taxonomy

| Situation | Handling | Code / kind |
|---|---|---|
| Invalid `--commit`, unknown option, extra arguments | usage error, exit 2, before env or I/O | — |
| Env invalid (`DATABASE_URL`) | exit 2 (as `repair-latest-actions`) | `EnvValidationError` |
| Another Indiana writer holds the run lock | thrown before any request; exit 1 | `INGEST_ALREADY_RUNNING` (existing) |
| Lock connection lost mid-run | thrown by `withTryAdvisoryLock`; run row failed; exit 1 | `INGEST_RUN_LOCK_LOST` (existing) |
| Listing or file request fails (miss, non-2xx after retries, timeout, GitHub 403 rate limit) | **thrown**, run failed, nothing written (all fetches precede writes) | new `OpenStatesPeopleRepoUnavailableError`, code `OPENSTATES_PEOPLE_REPO_UNAVAILABLE`, context `{ url (no query secrets), status \| missKind }` |
| Listing fails its schema, reaches 1,000 entries, or an entry's path is not under the directory | **thrown**, run failed | new `OpenStatesPeopleRepoListingError`, code `OPENSTATES_PEOPLE_REPO_LISTING_INVALID`, context `{ directory, commit, problem }` |
| `.yml` name without a person uuid | typed, failed, warn | `unrecognised-file-name` |
| Same person in both directories | typed, failed, person skipped, warn | `duplicate-person-file` |
| Person in the YAML we do not hold | typed, **skipped** (not failed); warn only for `legislature/` | — |
| Held legislator with no file | typed, counted; warn when active | `legislatorsMissingFromSource` |
| YAML syntax error / schema mismatch | typed per file, failed, warn (file name + summary) | `yaml-invalid` / `schema-invalid` |
| File `id` ≠ id in its file name | typed, failed, warn | `source-id-mismatch` |
| Non-legislative or other-jurisdiction role | ignored, counted in the mapping | — |
| Bad district / start after end on a legislative role; overlap; one role claimed twice | typed `PersonTermPlan.conflict`, nothing written for the person, failed, warn | `person-conflict` (+ `PersonPlanConflict`) |
| Term without published role / ambiguous / start unpublished / end later than observed | typed outcomes, counted; the dry-run lines name each | `TermStartOutcome` / `TermEndOutcome` |
| District code not seeded | **thrown** (programmer/setup error, as `loadPeople`: "run `just db-seed`") | `Error` |
| Stored terms changed between plan and write | **thrown** (impossible under the lock) | `Error` |

`failed > 0` makes QA's existing `failed-items` check warn on the `indiana:term-history` scope, which is the right
signal. `failedByKind` sums to `failed` (M1-08 S2) via `optionalRunCounts`. New error classes go in
`indiana/errors.ts` with the `OPENSTATES_` prefix and frozen log-safe context. A YAML body is never logged.

## 6. Idempotency, rate limits, and retries

- **Re-run at the same commit is a no-op.** After a run, every matched term has the role's start, `start_source =
  'published'`, and the accepted end and source, so the planner returns `write: 'none'` for all of them. Nothing is
  written and `updated_at` is not bumped. The new counts are `unchanged = 187`, `inserted = updated = removed = 0`.
  Integration test in §8.
- **Re-run at a newer commit** re-dates only terms whose published start changed. A start that returns to an earlier
  value restores the earlier row (`restored`).
- **Daily sync after the backfill** leaves published rows alone (§4.6), and the backfill leaves derived opens of new
  members for the next manual run.
- **Serialization:** the Indiana run lock (M1-13 key `0x4a55_0106`) for the whole real run, plus one transaction per
  legislator (A17 rule 1). Dry runs take no lock and write nothing, as `ingest indiana --dry-run` does.
- **Rate limits:** two api.github.com requests per run (anonymous limit 60/hour per IP; policy `perHour(60, 2)`), and
  about 187 raw file requests at the polite 2/s. No Open States request and no daily-budget slot. Retries use
  `DEFAULT_RETRY_POLICY` (4 attempts, full jitter). GitHub's 403 rate-limit response is not retryable; the run fails
  with `OPENSTATES_PEOPLE_REPO_UNAVAILABLE` and can be re-run after the hour.
- **Pinning:** raw URLs embed the commit, so the bytes are immutable, and the run row records `sourceCommit`.

## 7. Configuration

| Name | Kind | Default | Notes |
|---|---|---|---|
| `--commit <sha>` | CLI flag | `OPENSTATES_PEOPLE_DEFAULT_COMMIT` = `d69af5a338378c3c585347b4cb23568a51b30bc8` | 40 lowercase hex only. Bump the constant in a reviewed commit when the YAML changes. |
| `--dry-run` | CLI flag | off | No lock, no run row, no writes; prints the plan. |
| `--record-fixtures <dir>` | CLI flag (dev) | unset | Shared `recordingFetch`, as `ingest indiana`. |
| `DATABASE_URL`, `LOG_LEVEL` | env | — | No API key is read. |

Invocation: `just ingest indiana-term-history [--dry-run] [--commit <sha>]` (the existing `just ingest <args>`
recipe).

New dependency declaration: `"yaml": "^2.9.1"` in `packages/ingest/package.json` dependencies. It is already a root
devDependency at 2.9.1 in the lockfile, so nothing new is installed. Reason: YAML is the only format of the source.

## 8. Test plan

### 8.1 Acceptance criteria → tests

| AC | Test | Kind | Fixtures |
|---|---|---|---|
| 1 Real start where published; derived remain and are flagged | `people-repo-dtos.test.ts`: every recorded person file parses; listing schema; the file-name pattern accepts `Jeff--Gahan-…`/`Joseph-Sayler--…` (real double dashes) and refuses a name without a uuid | unit | §8.2 files + listings |
| 1 | `parse-person-file.test.ts`: parsed; `yaml-invalid` (syntax error string); `schema-invalid` (date `2016`); `source-id-mismatch`; dates stay strings | unit | Genda + in-memory strings |
| 1 | `map-published-roles.test.ts`: upper/lower → chamber + code; `mayor` and `secretary of state` ignored and counted (Sullivan); other jurisdiction ignored; district `'0'`/`'101'`/missing → `district-invalid`; start after end → issue; Ellington's start-less closed role kept with `startOn: null` | unit | Sullivan, Ellington |
| 1 | `plan-term-history.test.ts`, **exhaustive**: every `TermStartOutcome` and `TermEndOutcome`; open matches only the open role (Mike Young's four SD 35 roles); closed overlap match; ambiguous (Craig Snow-shaped); no role (Davis HD 58); re-date earlier (Genda) and later (McKinley); end earlier taken; end equal flips source only; end later kept (2026-12-16); `start-after-end`, `overlap`, `role-claimed-twice`, `role-invalid` conflicts; write kind `redate`/`update`/`none`; zero-term subject; input not mutated | unit | Young, Snow, Davis, Genda, McKinley, Walker |
| 1 | `people-repo-client.test.ts`: URL building (commit in the path, `ref=` on listings, encoded names); truncation at 1,000 → `OpenStatesPeopleRepoListingError`; path outside the directory refused; non-file entries ignored; miss → `OpenStatesPeopleRepoUnavailableError` | unit (replayFetch) | listings |
| 1 | `host-policy.test.ts`: both GitHub hosts registered with the stated policies; no daily budget | unit | — |
| 1 | `run-term-history.integration.test.ts`: seed districts and legislators for the nine fixture people with derived terms (2025-11-18 / 2026-11-04 / 2026-11-03 like dev), replay the fixtures, run. Asserts: Genda's derived row `removed_at` set and a live published row 2022-11-09; Davis's senate term confirmed (`published`, same id) and House term unchanged (`derived`); Walker's start `derived` and end kept; McKinley re-dated later with end kept; Zay gets no term; one `ingest_runs` row `indiana:term-history` succeeded with `sourceCommit` and the counts; the unknown listing entry is `skipped` | integration | all of §8.2 |
| 1 | same file: **re-run is a no-op** (no row's `updated_at` changes; counts `unchanged` = all, writes 0). **Restore:** a third run at a fixture set where Genda's start reverts restores the original row id | integration | — |
| 1 | same file: **`--dry-run` writes nothing** (row counts and `updated_at` identical, no `ingest_runs` row, `withDeletesForbidden`) and returns the same plan lines as the real run | integration | — |
| 1 | same file: **run lock**: holding `INDIANA_INGEST_ADVISORY_LOCK_KEY` on another connection → `IngestAlreadyRunningError`, no request made (fetch spy), no row written; a stale `running` `indiana:` row is abandoned | integration | — |
| 1 | `load-term-history.integration.test.ts`: the stored-terms re-check throws on drift; `markRowsRemoved` scoped to the legislator and `source_ref` (another legislator's and a federal term untouched); check constraint refuses `end_on null` with `end_source 'published'` | integration | — |
| 1 | `load-people.integration.test.ts` (extend): after a backfill, a daily people load leaves the published open term unchanged (`start_source` kept); a reopened same-key row gets `end_source 'derived'` | integration | existing people fixtures |
| 1 | `commands/indiana-term-history.test.ts`: option parsing (default commit, short SHA refused, unknown option → 2); `formatTermHistoryReport` lines | unit | — |
| 1 | `schema-conformance.acceptance.integration.test.ts`, `migrations.integration.test.ts`: columns, defaults, enum labels, check constraint; existing rows default to `derived` | integration | — |
| 2 `just qa` warns with a count of allowance-only positions | `pure-sections.test.ts`: `summarizeOpenFirstTermSeatings` sorting and mapping | unit | — |
| 2 | `evaluate-qa-checks.test.ts`: none → pass; one group → warn with the count text and the open-term split | unit | builders |
| 2 | `render-qa-report.test.ts`: `OPEN FIRST TERM` lines and header; check line | unit | builders |
| 2 | `qa-sections.acceptance.integration.test.ts`: seeded fresh post-election shape (every term 2026-11-04, a 2026-01 senate vote): positions counted with `derived`; a strictly seated position not counted; a not-seated (mismatch) position not counted here; a published start after a vote counted with `published`; a removed term ignored; open-term starts split | integration | — |
| 2 | `parse-ingest-scope.test.ts`: `indiana:term-history` → `indiana-term-history` | unit | — |
| 2 | `removals` (acceptance integration): a re-dated term counts as superseded | integration | — |
| 3 One correction line per (name, from, to) with a count | `chamber-correction-log.test.ts`: grouping key; count; first example kept; null `toLegislator` its own group; deterministic order; input map not mutated; flush writes one warn per group with exactly `{ voterName, fromLegislator, toLegislator, count, exampleVoteKey }` | unit | — |
| 3 | `chamber-correction.integration.test.ts` and `chamber-correction.adversarial.integration.test.ts` (**updated**: they pin the per-position shape today): N corrections for one name across two bills → one line with `count: N`; two names → two lines; a failing bill contributes nothing; dry run logs grouped lines; an error after some bills loaded still flushes once; run counts `positionsChamberCorrected`/`Unattributed` unchanged | integration | existing |

### 8.2 Fixtures to record

Record with `just ingest indiana-term-history --dry-run --record-fixtures packages/ingest/src/indiana/client/fixtures`
against dev. Keep only the files below. Trim person files to `id`, `name`, `given_name`, `family_name`, `party`,
`roles` (drop `sources`, `links`, `offices`, `extras`, `email`, `image`). Trim the two listings to the kept entries
plus one real person we do not hold (`retired/Alan-Morrison-3e2f70f5-2f3a-425f-99ed-c7277eb2f13c.yml`). Never edit
values.

| File at `d69af5a3` | Case |
|---|---|
| contents `data/in/legislature`, `data/in/retired` | listings |
| `legislature/Mark-Genda-38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd.yml` | current member, one open role, start earlier than derived |
| `legislature/Michelle-Davis-7580d002-efd7-461a-80ee-06c82ab0db71.yml` | mover with partial history (House role missing upstream) |
| `legislature/Jeff-Ellington-613fe860-b0c3-4d2e-8af8-47a76ed5ebe9.yml` | closed role without `start_date` |
| `legislature/Michael-Young-01bb6149-aa0f-457f-b759-1338b6c8ae5f.yml` | four contiguous roles in one seat |
| `legislature/Craig-Snow-d9c1cb89-9943-4afd-9353-8c771dcac356.yml` | overlapping roles across two districts |
| `retired/Andy-Zay-85c3a6e4-8292-4e3f-a8f4-475aede6b9d6.yml` | retired, both dates; legislator with no terms |
| `retired/Nick-McKinley-b5f773c4-4e25-4fac-b905-5aca0023100d.yml` | start later than derived; `2026-12-16` end later than observed |
| `retired/Greg-Walker-0bee6f8c-db8b-4e92-8bd4-799c71c55c2c.yml` | retired, no start, curation-date end |
| `retired/Holli-Sullivan-636b7e08-fde1-4068-8bd8-323ce56dbfb4.yml` | non-legislative role ignored; legislative role without start |

Fixture file names come from `recordingFetch` (`<host+path slug ≤ 80>.<hash>.json`). The long raw paths make the
slugs collide up to the hash, so the test helper loads them by URL through `replayFetch`, not by file name.

### 8.3 Operator steps after merge

1. `just db-migrate` (dev, then production).
2. `just ingest indiana-term-history --dry-run` on dev; compare with §4.2 (148 / 37 / 1 / 1; 36 ends kept).
3. `just ingest indiana-term-history` on dev, then `just qa`. Expect `indiana-open-first-term-seating` pass (0
   positions), open terms 150 published / 0 derived, and `failed-items` pass.
4. Re-run once and confirm the counts show 0 writes.
5. Production: `just dump-production` first, then steps 2–4 against `justus_production`.

## 9. Alternatives considered

- **Open States API `/people` or the bulk CSV.** Neither carries role dates (research Q1).
- **A flag on `ingest indiana` (`--people-history`).** That command requires `OPENSTATES_API_KEY` and runs the
  sessions and people steps against v3 first. That violates the no-v3 rule for this work and couples a manual
  backfill to the daily sync. A sibling command under the same run lock keeps both simple.
- **`git clone` or the codeload tarball.** That means a git binary or a tar parser dependency, and the whole
  repository (all states) to read 187 files.
- **A committed manifest of file names instead of the api.github.com listing.** It avoids a second host, but every
  commit bump would need a script that calls the same API anyway. Open question 2.
- **Update `start_on` in place.** It loses the derived row's history and breaks the project rule that a changed
  natural key is a new row (decision 3). An in-place update of a unique-key column also takes FOR UPDATE on the row.
- **Overload `source_ref`** (for example `openstates:people-yaml`). Ruled out by decision 2. It would also take
  re-dated rows out of the `(legislator, source_ref)` removal scope.
- **Take every YAML `end_date` (decision 5 as written).** At this commit, 36 ends are the 2026-12-16 curation date
  and would overlap successors seated on 2026-11-04. The guard in §4.3 keeps the observed end. Open question 1.
- **Insert missing terms from YAML** (Zay; historical roles of current members). Pre-2022 roles belong to old maps
  we do not seed. No vote in our window needs them, and Zay's six positions already warn through M2-14's `no-terms`
  path. Inserting would also put the backfill in charge of a seat's existence, which the people step owns.
- **Store the resolution method on `vote_positions` for QA.** It needs a schema change plus a backfill for every
  writer. Recomputing from `terms` and `voted_on` is exact (research Q3).
- **Group correction lines per bill.** That does not meet "one line per group" when a printed name recurs across
  bills, which is the common case.

## 10. Open questions for Dakota

1. **Published end dates.** The data contradicts decision 5 as written. Every retired `end_date` for the 2026 turnover
   is `2026-12-16`, the day Open States moved the files, not the day those members left. Their successors took
   office on 2026-11-04. The design takes a published end only when it is not later than our observed/derived end
   (resignations), and otherwise keeps ours, flagged `derived` and counted (36 on dev). Accept this guard?
2. **Second GitHub host.** Listing the two directories at a commit needs `api.github.com` (two anonymous requests
   per run, limit 60/hour) besides `raw.githubusercontent.com`. Accept, or prefer a committed file-name manifest
   regenerated by hand with each commit bump?
3. **Follow-up cards.** With published starts in place, should (a) the resolver's open-first-term allowance and the
   mismatch QA SQL stop applying to an earliest term whose `start_source` is `published` (which closes M2-14 finding
   1 fully), and (b) the legislator page drop the "may have served longer" note for published starts? Both are
   outside this card's acceptance criteria; file them as new cards?
