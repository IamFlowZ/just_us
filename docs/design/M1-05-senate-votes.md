# M1-05 design — senate.gov roll calls and identifier crosswalk (v0.1 — 2026-09-27)

Status: **proposal, awaiting design approval (Gate 1).**
Card: `kanban/cards/M1-05-senate-votes.md`. Research: `docs/research/senate-gov-votes-and-crosswalk.md`.
Builds on: `docs/design/schema.md`, `docs/design/M1-03-http-client.md` (provisional),
`docs/design/M1-04-congress-gov.md` (complete draft awaiting approval; shared `federal/` and `runs/` modules), and the M1-02
implementation (`packages/db`, branch `card/M1-02-schema`).

## 1. Context and scope

M1-05 delivers, in `packages/ingest`:

1. **senate.gov XML client.** The per-session vote menu `vote_menu_{c}_{s}.xml` (conditional, with
   `If-Modified-Since`), per-vote detail `vote_{c}_{s}_{NNNNN}.xml`, and `cvc_member_data.xml`, all through
   the shared `HttpClient.getXml` (M1-03). Redirects are treated as not-found (the M1-03 client does this
   with `redirect: 'manual'`) and never parsed. Each document gets a zod schema taken from the live files.
2. **Pure parsing and mapping.** Eastern-time timestamps become `voted_on` / `voted_at` using only `Intl`,
   with no new dependency. Menu dates get their year from congress/session, including the January
   rollover. Padded and unpadded vote numbers are both accepted. Mixed-content `<question>` is flattened.
   Documents are handled whether there is one, a nomination (`PN`), an amendment (the bill is in
   `amendment_to_document_number`), or an en bloc list of 74. The Vice President's tie-breaking vote is
   parsed. `motion_kind` and `passed` are normalized. `content_sha256` is computed.
3. **Loading.** Each vote is loaded in one transaction, using the M1-02 primitives: `votes` is upserted
   on `(senate_gov, '119-2-00123')`, and `vote_positions` is replaced as a set keyed by `lis_member_id`.
   Positions are stored for **all 100 senators**. A bill-type document links to `bills`. When the bill
   is not in `bills` yet, the loader inserts a **partial bill row** (`detail_fetched_at` null) and never
   overwrites an existing one (product rule, see §4.4).
4. **Identifier crosswalk.** The primary source is `cvc_member_data.xml` (lis ↔ bioguide). The
   secondary source is `congress-legislators/legislators-current.json` (govtrack, opensecrets, fec,
   wikidata, wikipedia). Together they feed `legislator_identifiers` for **legislators that already
   exist**; M1-04's members ingest creates those.
5. **Incremental sync.** The menu is fetched conditionally, and its vote-number set is diffed against
   `votes`. A rolling re-fetch window (`--since`, which defaults to the watermark minus 1 day) catches
   same-day corrections. A **weekly automatic full pass** of the current session compares
   `content_sha256`. A manual full re-fetch is `--since <any date before the session>`, so this card adds
   no new flag. One `ingest_runs` row is written per session scope (`senate:votes:119-2`, source
   `senate_gov`), plus one for the crosswalk (`federal:identifiers`).
6. **Entry point.** `runSenateVotesStep(deps, options): Promise<StepReport[]>` mirrors M1-04's
   `runHouseVotesStep`. M1-04's votes step calls it after House votes, both for
   `ingest federal --only votes` and within a full run (`FEDERAL_STEP_ORDER`: members → votes → bills).

**Alignment with M1-04.** M1-04's design was written at the same time and is now complete. This card
**reuses** its shared modules instead of defining parallel ones, and asks only for six small additions
(§11, C2):

- `federal/bill-types.ts`: `BILL_TYPES` (its `display` strings are exactly senate.gov's
  `document_type` values), `BillKey`, and the key formatters.
- `federal/calendar.ts`: `sessionYear`, `sessionsToIngest`.
- `federal/eastern-time.ts`: §3.3 fixes its spring-forward rule.
- `federal/party.ts`.
- `federal/mappers/vote-option.ts`: plus two impeachment entries.
- `FederalReader.legislatorIdsByBioguide` and `FederalWriter.ensureCongressSession`.
- The vote loader's partial-bill step: `ensurePartialBill`, to be extracted.
- The `IngestRunStore` (database and dry-run), `resolveSince` / `foldWatermark`, and `processItem`
  with its transport breaker, `tallyCounts` and `StepReport`.
- `SourceDataError`, `NoTrackedMembersError` and `SourceUnavailableError`.
- `TRACKED_STATE_CODE`.
- The advisory lock.

Design decisions made here, argued in §4 and §9:

- **All 100 positions, not just Indiana's.** They are cheap: about 900 votes × 100 = 90k rows per
  Congress. They give "how the chamber voted" context (party breakdown) for vote pages and digests
  without guessing from totals. They also let the parser **check itself**: per-option position counts
  must equal `<count>`, which catches array-forcing and mapping bugs on every vote. When a new senator's
  legislator row appears later, their positions resolve without re-fetching anything. M1-04's
  `house-vote` payload also carries every member, so the same rule could apply to both chambers. The
  cost is that `legislator_id` is null for about 98% of Senate rows. The design separates **untracked** voters (from a state we do not
  cover, which is expected) from **unresolved** voters (from a tracked state but with no identifier
  match, which is a defect that gets counted and logged). **This diverges from M1-04**, which keeps
  Indiana-only positions for House votes so that every null is a failure. Open question 3 asks for one
  rule across both chambers. Switching the Senate to Indiana-only is a one-line filter in the mapper
  (§3.6).
- **`content_sha256` hashes the parsed content, not the bytes.** It is the sha256 of the canonical JSON
  (object keys sorted) of the zod-validated document, which is exactly what `raw` stores. Formatting-only
  regeneration therefore does not look like a change. senate.gov bulk-regenerated every 119-2 file on
  2026-08-24 (research gap 5). The hash can also be recomputed from `raw` in the database.
- **The watermark is the menu's HTTP `Last-Modified`** (server clock). It is sent back as
  `If-Modified-Since`, and minus one day it becomes the default `--since`. `modify_date`, which can lag
  by weeks, is stored per vote as `source_updated_at` but never drives what gets fetched. The weekly full
  pass covers that long tail.

**Non-goals.** Congresses before the 119th: coverage starts at the 101st, but older records drift in
schema, and the 120th cutover is M5. Committee votes. Deleting votes that disappear from the menu:
never deleted; a full pass logs them at `warn`. Re-mapping from `raw` after a mapper change: for M1,
reset and re-ingest. Creating `legislators` rows for non-Indiana senators. Hydrating the partial bills,
which M1-04 does. A CLI of our own: M1-04 owns `ingest federal` and its flag parsing. Separate columns
for the Vice President's tie-break: kept in `raw`, see open question 2.

### Schema changes

**None (DDL).** Every column this card writes exists in the M1-02 migration. Two notes that need no
migration:

- `ingest_runs.counts` holds M1-04's `FederalRunCounts`, a structural subtype of M1-02's
  `IngestRunCounts`, plus one Senate key (`relinked`). The column is `jsonb`, so `packages/db` does not
  change.
- `legislator_identifiers.scheme` is open `text`. This card writes `wikipedia`, which is not in M1-02's
  documentation-only `KNOWN_LEGISLATOR_IDENTIFIER_SCHEMES` list. Adding it there is optional, a
  one-line follow-up and not required. The crosswalk has its own `as const` scheme list.

### Dependency changes

**None.** `fast-xml-parser` (through `@just-us/shared`'s `parseXml` / `getXml`), `zod`, `drizzle-orm`
(through `@just-us/db`) and `node:crypto` are all present already. Time-zone handling uses
`Intl.DateTimeFormat`: Node 24.21 has **no `Temporal`** (verified: `typeof Temporal === 'undefined'`),
and neither date-fns-tz nor luxon is needed for one zone.

### Facts verified during design (2026-09-26, `curl` against senate.gov; files in `/tmp` only)

These add to or confirm `docs/research/senate-gov-votes-and-crosswalk.md`, using fast-xml-parser 5.11.1
with the M1-03 parse options:

- En bloc detail `vote_119_2_00225.xml`: it **does** have a top-level `<question>On the Nomination</question>`,
  and 74 interleaved `<document>`/`<amendment>` siblings. The documents appear in the **reverse** order
  of `vote_question_text`. In the menu, the en bloc entry has no top-level `issue`/`question`/`result`,
  only `en_bloc.matter[74]`.
- Mixed content parses as `{ measure: 'S.Amdt. 6776', '#text': 'On the Amendment' }`, so text/element
  order is lost. `&amp;` is decoded. Empty elements (`<present/>`, `<document_number/>`) become `''`.
  `cvc_member_data.xml` has no XML declaration, the LIS id arrives as `@_lis_member_id`, and trailing
  spaces are trimmed (`'Jim '` → `'Jim'`). All 100 LIS ids match `^S\d{3}$`, and all bioguide ids match
  `^[A-Z]\d{6}$`.
- `vote_119_2_00009.xml` is a **119-2 VP tie-break**: point of order on S.J.Res. 98, 50-50,
  `by_whom` "Vice President of the United States", `tie_breaker_vote` Yea, result "Point of Order Well
  Taken".
- `vote_119_2_00073.xml`: `Cloture Motion Rejected` at **53-47** (3/5 required), so `passed` must
  come from `vote_result` and not from tallies. The bill is in `amendment_to_document_number` (`S. 1383`).
- `vote_119_2_00050.xml`: `present` 1 and `absent` 1 match one `Present` and one `Not Voting`, and
  `modify_date` is July 21 for a March 10 vote.
- `vote_116_2_00033.xml` (impeachment): question "Guilty or Not Guilty", `vote_cast` ∈ {`Guilty`,
  `Not Guilty`}, `count` yeas 48 = Guilty and nays 52 = Not Guilty, result "Not Guilty", and the
  document is `H.Res. 755`.
- `vote_116_2_00292.xml`: "On Overriding the Veto", 2/3, "Veto Overridden", dated January 1, 2021.
  `vote_menu_116_2.xml` (`congress_year` 2020) lists `00290 30-Dec`, then `00291`/`00292 01-Jan`, and has
  291 `<vote>` elements for 292 numbers (**numbers can be missing**).
- `vote_119_2_00999.xml` returns **301 `text/html`** with a redirect to `/legislative/roll-call-vote-not-available.htm`.
- The host time zone of this machine is `America/Indianapolis`, so tests must not depend on the host TZ
  (§3.3 is host-independent by construction, verified under `TZ=UTC` and `TZ=Asia/Kolkata`).

## 2. Module layout

All paths are under `packages/ingest/src/`. The layering is client → mapper → loader → command. Tests
are colocated. `*.test.ts` files are unit tests (no I/O); `*.integration.test.ts` files need
`TEST_DATABASE_URL`.

New files for this card:

```
senate-gov/
  senate-gov-urls.ts               voteMenuUrl, rollCallVoteUrl, CVC_MEMBER_DATA_URL, formatPaddedVoteNumber, senateVoteSourceId [client]
  vote-menu-schema.ts              zod voteMenuDocumentSchema + VOTE_MENU_ARRAY_PATHS + VoteMenuDocument DTO    [client]
  roll-call-vote-schema.ts         zod rollCallVoteDocumentSchema + ROLL_CALL_VOTE_ARRAY_PATHS + DTO          [client]
  cvc-member-data-schema.ts        zod cvcMemberDataDocumentSchema + CVC_MEMBER_DATA_ARRAY_PATHS + DTO        [client]
  senate-gov-client.ts             createSenateGovClient(http): getVoteMenu / getRollCallVote / getCvcMemberData [client]
  senate-timestamp.ts              parseSenateTimestamp ('September 24, 2026,  01:45 PM') on federal/eastern-time [mapper]
  menu-dates.ts                    parseVoteNumber, assignMenuVoteDates (year from sessionYear + January rollover) [mapper]
  senate-question.ts               flattenSenateQuestion (mixed content → text)                              [mapper]
  senate-bill-reference.ts         billKeyFromSenateDocument, billKeyFromAmendmentTarget (over BILL_TYPES.display) [mapper]
  vote-classification.ts           classifySenateMotionKind, classifySenateVoteOutcome                         [mapper]
  map-vote-menu.ts                 mapVoteMenu(dto) → SenateVoteMenu                                          [mapper]
  map-roll-call-vote.ts            mapRollCallVote(dto, context) → SenateVoteRecord (throws on invariants)    [mapper]
  plan-vote-fetches.ts             planVoteFetches(menu | null, known, mode) → VoteFetchPlan                  [mapper]
  senate-votes-reader.ts           SenateVotesReader: known votes, lis map, existing identifiers              [loader]
  senate-votes-writer.ts           SenateVotesWriter + database and dry-run implementations (M1-04's FederalWriter pattern) [loader]
  load-senate-vote.ts              one transaction = ensure partial bill + vote upsert + position set        [loader]
  relink-senate-positions.ts       re-derive vote_positions.legislator_id from the current lis identifiers    [loader]
  senate-xml-invariants.ts         SENATE_XML_INVARIANTS as const (SourceDataError context discriminator)
  record-senate-fixtures.ts        dev script: records the §8 fixture URLs via recordingFetch (never run in tests)
  fixtures/                        recorded exchanges (M1-03 format), see §8
crosswalk/
  congress-legislators-schema.ts   zod currentLegislatorsSchema + DTO                                         [client]
  congress-legislators-client.ts   createCongressLegislatorsClient(http).getCurrentLegislators()              [client]
  map-legislator-identifiers.ts    pure: desired identifier rows per existing legislator; chooseFecCandidateId [mapper]
  plan-identifier-writes.ts        pure: desired vs existing → writes / unchanged / conflicts                 [mapper]
  legislator-crosswalk.ts          runLegislatorCrosswalk (fetch both, map, plan, apply, ingest_runs row)    [command]
  fixtures/
votes/
  motion-kind.ts                   MOTION_KINDS as const: schema.md's votes.motion_kind vocabulary. M1-04 leaves House motion_kind null; M1-06 can reuse it.
runs/
  content-hash.ts                  canonicalJson, sha256Hex, contentSha256 (next to M1-04's watermark / item-results helpers)
federal/steps/
  senate-votes-step.ts             runSenateVotesStep, SenateVotesDependencies, createSenateVotesDependencies   [command]
```

Reused from M1-04, with additions this card needs (§11, C2):

```
errors.ts                          SourceDataError, NoTrackedMembersError, SourceUnavailableError         (+ senate.gov source/entity values)
federal/bill-types.ts              BILL_TYPES, BillKey, billSourceId, billSlug, billDisplayIdentifier    (unchanged)
federal/calendar.ts                CongressSession, sessionYear, sessionsToIngest                         (unchanged)
federal/eastern-time.ts            easternWallTimeToInstant, easternCalendarDate                          (+ the §3.3 DST rule and tests)
federal/party.ts                   normalizePartyName                                                     (unchanged)
federal/mappers/vote-option.ts     VOTE_CAST_OPTIONS, toVoteOption                                        (+ Guilty, Not Guilty)
federal/store/vote-loader.ts       ensurePartialBill, extracted from loadVote (select-then-insert)        (extraction only)
runs/ingest-run-store.ts           IngestRunStore (database + dry-run)                                   (+ lastSuccessfulFullPass)
runs/watermark.ts                  resolveSince, foldWatermark                                            (unchanged)
runs/item-results.ts               ItemResult, tallyCounts, FederalRunCounts                              (+ skip reason 'not-published')
federal/steps/step-runner.ts       processItem, StepReport, FederalDependencies, TRACKED_STATE_CODE       (unchanged)
federal/store/federal-reader.ts    legislatorIdsByBioguide                                                (unchanged)
federal/store/federal-writer.ts    ensureCongressSession                                                  (unchanged)
federal/run-federal-ingest.ts      calls runSenateVotesStep in the votes step, after runHouseVotesStep    (wiring)
```

Colocated tests: one `*.test.ts` per pure module above. The integration tests are
`load-senate-vote.integration.test.ts`, `relink-senate-positions.integration.test.ts`,
`senate-votes-step.integration.test.ts` and `legislator-crosswalk.integration.test.ts`. The
partial-bill "ensure" test lives with M1-04's loader test (§8). Fixtures live in `senate-gov/fixtures/`
and `crosswalk/fixtures/`.

## 3. Public interfaces

The TypeScript below is written against `tsconfig.base.json`: strict, `exactOptionalPropertyTypes`,
`noUncheckedIndexedAccess`, `erasableSyntaxOnly`, `verbatimModuleSyntax`. It uses `.js` relative
imports, `readonly` by default, explicit return types on exports, and no `enum`. Bodies are shown only
where the algorithm is the design. Names imported from M1-04 are taken from its §3 as written on
2026-09-26.

### 3.1 URLs and identifiers

```ts
// senate-gov/senate-gov-urls.ts
import type { CongressSession } from '../federal/calendar.js';

export const SENATE_GOV_ORIGIN = 'https://www.senate.gov' as const;
export const PADDED_VOTE_NUMBER_DIGITS = 5;
export const CVC_MEMBER_DATA_URL = `${SENATE_GOV_ORIGIN}/legislative/LIS_MEMBER/cvc_member_data.xml` as const;

/** 244 → '00244' (detail file names, votes.source_id). Throws RangeError unless 1 ≤ n ≤ 99_999 (programmer error). */
export function formatPaddedVoteNumber(voteNumber: number): string;
/** …/legislative/LIS/roll_call_lists/vote_menu_119_2.xml */
export function voteMenuUrl(congress: number, session: CongressSession): URL;
/** …/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00244.xml — the directory is 'vote' + congress + session. */
export function rollCallVoteUrl(congress: number, session: CongressSession, voteNumber: number): URL;
/** votes.source_id per schema.md: '119-2-00244'. */
export function senateVoteSourceId(congress: number, session: CongressSession, voteNumber: number): string;
```

### 3.2 Boundary schemas (zod 4)

Rule: **the schemas validate shape and format and do not transform.** With `parseTagValue: false`
every XML leaf is a string and every empty element is `''`. Regexes reject malformed values at the
boundary. Pure functions in the mapper layer do the interpreting (integers, dates, vocabularies).
Every object is `z.looseObject`, so the zod output **is** the parsed document with unknown elements
kept. That output is what goes into `votes.raw` and what `content_sha256` hashes, and re-mapping from
`raw` later means `schema.parse(raw)` followed by the mapper.

```ts
// senate-gov/roll-call-vote-schema.ts
import { z } from 'zod';

export const DIGITS_PATTERN = /^\d+$/;
export const OPTIONAL_DIGITS_PATTERN = /^\d*$/;                 // <present/> → ''
export const LIS_MEMBER_ID_PATTERN = /^S\d+$/;                  // 'S391'; all 100 current ids are S + 3 digits
export const STATE_CODE_PATTERN = /^[A-Z]{2}$/;
/** 'September 24, 2026,  01:45 PM' — one or more spaces after the year comma (two observed in 42/42 files). */
export const SENATE_TIMESTAMP_PATTERN = /^[A-Z][a-z]+ \d{1,2}, \d{4}, +\d{1,2}:\d{2} (?:AM|PM)$/;

export const digits = z.string().regex(DIGITS_PATTERN);                 // shared by the menu schema
export const optionalDigits = z.string().regex(OPTIONAL_DIGITS_PATTERN);
const senateTimestamp = z.string().regex(SENATE_TIMESTAMP_PATTERN);

/** Plain text, or mixed content parsed as { '#text', measure } (the parser loses the order). */
export const senateQuestionSchema = z.union([
  z.string(),
  z.looseObject({ '#text': z.string().optional(), measure: z.string().optional() }),
]);
export type SenateQuestionNode = z.output<typeof senateQuestionSchema>;

const rollCallDocumentSchema = z.looseObject({
  document_congress: digits.optional(),                          // absent in 1989-era records
  document_type: z.string(),                                     // 'PN' | 'S.' | 'H.R.' | 'S.Amdt.' | …
  document_number: z.string(),                                   // '89' | '999-1' | '' (S.Amdt.)
  document_name: z.string(),
  document_title: z.string(),
  document_short_title: z.string(),
});

const rollCallAmendmentSchema = z.looseObject({
  amendment_number: z.string(),                                  // 'S.Amdt. 6776' | ''
  amendment_to_amendment_number: z.string(),
  amendment_to_amendment_to_amendment_number: z.string().optional(),
  amendment_to_document_number: z.string(),                      // 'S. 4668': the bill of an amendment vote
  amendment_to_document_short_title: z.string(),                 // often the placeholder 'No short title on file'
  amendment_purpose: z.string(),
});

const rollCallMemberSchema = z.looseObject({
  member_full: z.string().min(1),                                // 'Young (R-IN)'
  last_name: z.string(),
  first_name: z.string(),
  party: z.string().min(1),                                      // 'R' | 'D' | 'I'
  state: z.string().regex(STATE_CODE_PATTERN),
  vote_cast: z.string().min(1),                                  // vocabulary checked in the mapper (§3.5)
  lis_member_id: z.string().regex(LIS_MEMBER_ID_PATTERN),
});

export const rollCallVoteDocumentSchema = z.looseObject({
  roll_call_vote: z.looseObject({
    congress: digits,
    session: digits,
    congress_year: digits,
    vote_number: digits,                                         // unpadded here ('241'), padded in the menu
    vote_date: senateTimestamp,
    modify_date: senateTimestamp.optional(),                     // absent in 1989-era records
    vote_question_text: z.string(),
    vote_document_text: z.string(),
    vote_result_text: z.string(),
    question: senateQuestionSchema,                              // also present on en bloc details (verified on 00225)
    vote_title: z.string(),
    majority_requirement: z.string(),                            // '1/2' | '3/5' | '2/3'
    vote_result: z.string().min(1),
    document: z.array(rollCallDocumentSchema).optional(),        // forced array; 74 on en bloc votes
    amendment: z.array(rollCallAmendmentSchema).optional(),      // forced array; paired with document by index
    count: z.looseObject({ yeas: optionalDigits, nays: optionalDigits, present: optionalDigits, absent: optionalDigits }),
    tie_breaker: z.looseObject({ by_whom: z.string(), tie_breaker_vote: z.string() }),
    members: z.looseObject({ member: z.array(rollCallMemberSchema).min(1) }),
  }),
});
export type RollCallVoteDocument = z.output<typeof rollCallVoteDocumentSchema>;

export const ROLL_CALL_VOTE_ARRAY_PATHS = [
  'roll_call_vote.document',
  'roll_call_vote.amendment',
  'roll_call_vote.members.member',
] as const;
```

```ts
// senate-gov/vote-menu-schema.ts
import { z } from 'zod';
import { digits, optionalDigits, senateQuestionSchema } from './roll-call-vote-schema.js';

export const MENU_DAY_MONTH_PATTERN = /^\d{1,2}-[A-Z][a-z]{2}$/;   // '24-Sep': no year

const menuMatterSchema = z.looseObject({ issue: z.string(), question: senateQuestionSchema, result: z.string() });

const menuVoteSchema = z.looseObject({
  vote_number: digits,                                   // padded here ('00244'); parseVoteNumber accepts both forms
  vote_date: z.string().regex(MENU_DAY_MONTH_PATTERN),
  issue: z.string().optional(),                          // the three are absent on en bloc entries …
  question: senateQuestionSchema.optional(),
  result: z.string().optional(),
  en_bloc: z.looseObject({ matter: z.array(menuMatterSchema).min(1) }).optional(),   // … which carry matters instead
  vote_tally: z.looseObject({ yeas: optionalDigits, nays: optionalDigits }),
  title: z.string(),
});

export const voteMenuDocumentSchema = z.looseObject({
  vote_summary: z.looseObject({
    congress: digits,
    session: digits,
    congress_year: digits,
    // A session with no votes yet would serialise <votes/> as ''. This is unverified, because no such file
    // exists today. It is accepted so that the first run of January 2027 cannot fail on it.
    votes: z.union([z.literal(''), z.looseObject({ vote: z.array(menuVoteSchema) })]),
  }),
});
export type VoteMenuDocument = z.output<typeof voteMenuDocumentSchema>;

export const VOTE_MENU_ARRAY_PATHS = ['vote_summary.votes.vote', 'vote_summary.votes.vote.en_bloc.matter'] as const;
```

```ts
// senate-gov/cvc-member-data-schema.ts
import { z } from 'zod';
import { LIS_MEMBER_ID_PATTERN, STATE_CODE_PATTERN } from './roll-call-vote-schema.js';
import { BIOGUIDE_ID_PATTERN } from '../federal/congress-gov/schemas/members.js';   // M1-04: /^[A-Z]\d{6}$/

const cvcSenatorSchema = z.looseObject({
  '@_lis_member_id': z.string().regex(LIS_MEMBER_ID_PATTERN),    // attribute: <senator lis_member_id="S391">
  name: z.looseObject({ first: z.string(), last: z.string() }),  // trailing spaces are already trimmed by the parser
  party: z.string(),
  state: z.string().regex(STATE_CODE_PATTERN),
  bioguideId: z.string().regex(BIOGUIDE_ID_PATTERN),
});
export const cvcMemberDataDocumentSchema = z.looseObject({
  senators: z.looseObject({ senator: z.array(cvcSenatorSchema).min(1) }),
});
export type CvcMemberDataDocument = z.output<typeof cvcMemberDataDocumentSchema>;
export const CVC_MEMBER_DATA_ARRAY_PATHS = ['senators.senator'] as const;
```

```ts
// crosswalk/congress-legislators-schema.ts
import { z } from 'zod';
import { BIOGUIDE_ID_PATTERN } from '../federal/congress-gov/schemas/members.js';
import { LIS_MEMBER_ID_PATTERN } from '../senate-gov/roll-call-vote-schema.js';

export const CONGRESS_LEGISLATORS_CURRENT_URL =
  'https://unitedstates.github.io/congress-legislators/legislators-current.json' as const;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const currentLegislatorsSchema = z.array(
  z.looseObject({
    id: z.looseObject({
      bioguide: z.string().regex(BIOGUIDE_ID_PATTERN),
      lis: z.string().regex(LIS_MEMBER_ID_PATTERN).optional(),   // exactly the 100 senators
      govtrack: z.number().int().positive().optional(),           // a JSON number: 412428
      opensecrets: z.string().min(1).optional(),
      fec: z.array(z.string().min(1)).optional(),                 // a list: ['H0IN09070', 'S6IN00191']
      wikidata: z.string().regex(/^Q\d+$/).optional(),
      wikipedia: z.string().min(1).optional(),
    }),
    terms: z.array(z.looseObject({ type: z.enum(['sen', 'rep']), start: isoDate, end: isoDate })).min(1),
  }),
);
export type CurrentLegislators = z.output<typeof currentLegislatorsSchema>;
```

### 3.3 Eastern time: M1-04's shared module with a fixed DST rule, plus the Senate parser

M1-04's `federal/eastern-time.ts` already exposes `easternWallTimeToInstant(date, time)` and
`easternCalendarDate(instant)`, built on Intl `longOffset` with no dependency. This design **fixes the
rule for the two DST edge cases** and adds the test vectors below to that module's test. Its current
description, "offset looked up via Intl 'longOffset', re-checked once at the candidate", handles the
fall-back overlap correctly. In the spring-forward gap it returns 01:30 EST for 02:30, verified during
this design (2026-03-08T06:30Z). That is a different instant from the rule below.

```ts
// federal/eastern-time.ts (M1-04's module; the contract of easternWallTimeToInstant is fixed here)
export const US_EASTERN_TIME_ZONE = 'America/New_York';
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
/** One immutable formatter; 'longOffset' yields 'GMT-04:00' / 'GMT-05:00' ('GMT' for zero). */
const OFFSET_FORMATTER = new Intl.DateTimeFormat('en-US', { timeZone: US_EASTERN_TIME_ZONE, timeZoneName: 'longOffset' });

/** UTC offset of America/New_York in minutes at an instant (−240 in summer, −300 in winter). */
export function easternOffsetMinutesAt(epochMs: number): number;

/**
 * Eastern wall time ('YYYY-MM-DD', 'HH:MM' on a 24-hour clock) → instant, using Temporal's 'compatible'
 * disambiguation (RFC 5545 agrees):
 *   wallAsUtc = Date.UTC(y, m − 1, d, h, min)
 *   offsets   = { easternOffsetMinutesAt(wallAsUtc − 1 day), easternOffsetMinutesAt(wallAsUtc + 1 day) }
 *   valid     = { t = wallAsUtc − o·60 000 : o ∈ offsets, easternOffsetMinutesAt(t) === o }
 *   |valid| = 1 → that instant
 *   |valid| = 2 → the fall-back hour (01:00–01:59, first Sunday of November): the EARLIER instant (EDT)
 *   |valid| = 0 → the spring-forward gap (02:00–02:59, second Sunday of March): use the offset in force
 *                 BEFORE the gap, which moves the wall time forward by the gap (02:30 → 03:30 EDT)
 * The ±1-day probes work because New York changes offset at most once in any 48 h. Only Date.UTC and an Intl
 * formatter with an explicit timeZone are used, so the host TZ never matters (this machine runs America/Indianapolis).
 */
export function easternWallTimeToInstant(date: string, time: string): Date;
/** The America/New_York calendar date of an instant, 'YYYY-MM-DD' (via formatToParts). */
export function easternCalendarDate(instant: Date): string;
```

```ts
// senate-gov/senate-timestamp.ts
import { err, ok, type Result } from '@just-us/shared';

export const ENGLISH_MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'] as const;

export interface SenateTimestamp {
  readonly calendarDate: string;          // 'YYYY-MM-DD' exactly as printed (Eastern) → votes.voted_on
  readonly instant: Date;                 // → votes.voted_at / votes.source_updated_at
}
export interface SenateTimestampError {
  readonly reason: 'unrecognized-format' | 'unknown-month' | 'invalid-calendar-date' | 'invalid-clock-time';
  readonly input: string;
}

/**
 * 'September 24, 2026,  01:45 PM' → { calendarDate: '2026-09-24', instant: 2026-09-24T17:45:00.000Z }.
 * 1. Trim and collapse whitespace, then match /^([A-Z][a-z]+) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}) (AM|PM)$/.
 * 2. month = index in ENGLISH_MONTH_NAMES + 1 ('unknown-month').
 * 3. The date must round-trip through Date.UTC ('invalid-calendar-date': 'February 30').
 * 4. hour12 must be 1–12 and minute 0–59 ('invalid-clock-time'). hour24 = hour12 % 12 + (PM ? 12 : 0),
 *    so 12:05 AM → 00:05 and 12:30 PM → 12:30.
 * 5. instant = easternWallTimeToInstant(calendarDate, 'HH:MM').
 * calendarDate is the printed date, never derived from the instant: 11:30 PM Eastern stays on its own day.
 */
export function parseSenateTimestamp(text: string): Result<SenateTimestamp, SenateTimestampError>;
```

Reference values, all computed with this rule on Node 24.21 and identical under `TZ=UTC`,
`TZ=Asia/Kolkata` and the host's `America/Indianapolis`:

| Wall time (Eastern) | Instant (UTC) | Case |
|---|---|---|
| 2026-09-24 13:45 (vote 244) | 2026-09-24T17:45:00Z | EDT |
| 2026-01-15 15:00 | 2026-01-15T20:00:00Z | EST |
| 2026-03-08 01:59 | 2026-03-08T06:59:00Z | EST, last minute before the gap |
| 2026-03-08 02:30 | **2026-03-08T07:30:00Z** (= 03:30 EDT) | nonexistent → shifted forward (guess-and-recheck gives 06:30Z) |
| 2026-03-08 03:00 | 2026-03-08T07:00:00Z | EDT |
| 2026-11-01 00:59 | 2026-11-01T04:59:00Z | EDT |
| 2026-11-01 01:30 | 2026-11-01T05:30:00Z (EDT, first occurrence) | ambiguous → earlier |
| 2026-11-01 02:00 | 2026-11-01T07:00:00Z | EST |
| 2021-01-01 13:38 (vote 116-2-292) | 2021-01-01T18:38:00Z | EST |

### 3.4 Menu dates and vote numbers

```ts
// senate-gov/menu-dates.ts
import { sessionYear } from '../federal/calendar.js';   // M1-04: 1789 + 2·(c − 1) + (s − 1); (119, 2) → 2026

export const MENU_MONTH_ABBREVIATIONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep',
  'Oct', 'Nov', 'Dec'] as const;

/** '00244' | '244' → 244. The zod regex already guarantees digits; this rejects 0 (RangeError: impossible state). */
export function parseVoteNumber(digitsText: string): number;

export interface MenuDayMonth { readonly voteNumber: number; readonly dayMonth: string }   // '24-Sep'
export interface MenuDateError { readonly voteNumber: number; readonly dayMonth: string; readonly reason: 'unknown-month' | 'invalid-calendar-date' }

/**
 * Gives each 'DD-Mon' menu date its year. Walk the entries in ascending vote-number order starting at
 * `firstYear` = sessionYear(congress, session). Each time the month is lower than the previous entry's month,
 * increment the year. Vote numbers are chronological within a session, so a drop in month means the session
 * ran past December.
 * Example: 116-2 (sessionYear 2020 = <congress_year>) has 00290 '30-Dec' → 2020-12-30, then 00291 '01-Jan' → 2021-01-01.
 * Each result must round-trip through Date.UTC ('29-Feb' in a non-leap year → Err). Returns 'YYYY-MM-DD' by vote number.
 */
export function assignMenuVoteDates(entries: readonly MenuDayMonth[], firstYear: number):
  Result<ReadonlyMap<number, string>, MenuDateError>;
```

The year is **derived from congress/session**. `<congress_year>` is only cross-checked: if the two
differ, the menu fails with the `congress-year-mismatch` invariant.

### 3.5 Field helpers: question, bill references, classification, options, party

```ts
// senate-gov/senate-question.ts
/**
 * string → itself; { '#text': 'On the Amendment', measure: 'S.Amdt. 6776' } → 'On the Amendment S.Amdt. 6776'.
 * The text comes first, then the measure, joined by one space, with whitespace collapsed and trimmed. The parser
 * loses the order of text and element, but senate.gov always puts <measure> last (53/53 in 119-2).
 */
export function flattenSenateQuestion(node: SenateQuestionNode): string;
```

```ts
// senate-gov/senate-bill-reference.ts
import { BILL_TYPES, type BillKey, type BillTypeEntry } from '../federal/bill-types.js';

/** senate.gov document_type is BILL_TYPES[].display verbatim ('S.', 'H.R.', 'H.Con.Res.' …). PN, S.Amdt., H.Amdt., Treaty Doc., '' → undefined. */
export function findBillTypeBySenateDocumentType(documentType: string): BillTypeEntry | undefined;

export interface InvalidBillNumber { readonly documentType: string; readonly documentNumber: string }

/** ('H.Con.Res.', '89', 119) → { congress: 119, type: 'hconres', number: 89 }; ('PN', '999-1') → null; ('S.', '12a') → Err. */
export function billKeyFromSenateDocument(documentType: string, documentNumber: string, congress: number):
  Result<BillKey | null, InvalidBillNumber>;

/** amendment_to_document_number: 'S. 4668' → key (display + ' ' + number); '' | 'PN1012' | 'Treaty Doc. 118-3' → null. Same Err rule. */
export function billKeyFromAmendmentTarget(text: string, congress: number): Result<BillKey | null, InvalidBillNumber>;
```

```ts
// votes/motion-kind.ts — schema.md's votes.motion_kind vocabulary. M1-04 leaves House motion_kind null; M1-06 may reuse it.
export const MOTION_KINDS = ['passage', 'amendment', 'cloture', 'concurrence', 'nomination', 'procedural', 'other'] as const;
export type MotionKind = (typeof MOTION_KINDS)[number];
```

```ts
// senate-gov/vote-classification.ts
/** Ordered: the first match on the flattened short <question> wins; no match → 'other'. */
export const SENATE_MOTION_KIND_RULES = [
  { pattern: /cloture/i, kind: 'cloture' },                  // 'On the Cloture Motion', 'On Cloture on the Motion to Proceed'
  { pattern: /^On the Nomination\b/, kind: 'nomination' },
  { pattern: /^On the Amendment\b/, kind: 'amendment' },
  { pattern: /\bConcur/, kind: 'concurrence' },              // 'On the Motion to Concur in the House Amendment …'
  { pattern: /^On (?:Passage of the Bill|the Joint Resolution|the Concurrent Resolution|the Resolution|the Conference Report|Overriding the Veto)\b/, kind: 'passage' },
  { pattern: /^On the (?:Motion|Point of Order|Decision of the Chair)\b/, kind: 'procedural' }, // to Proceed / Table / Discharge / Recommit / Waive …
] as const satisfies readonly { readonly pattern: RegExp; readonly kind: MotionKind }[];
export function classifySenateMotionKind(question: string): MotionKind;   // 'Guilty or Not Guilty' → 'other'

/**
 * vote_result → passed. The failure list is checked first because its phrases contain words from the pass list
 * ('Not Well Taken', 'Not Guilty', 'Veto Sustained'). Tallies are never used: 00073 is 'Cloture Motion Rejected'
 * at 53-47, and 00009 is 50-50 decided by the Vice President. An unknown phrase → null (the caller logs a warning;
 * `result` keeps the wording).
 */
export const SENATE_FAILED_OUTCOME_SUFFIXES = ['Rejected', 'Not Well Taken', 'Not Sustained', 'Not Guilty', 'Veto Sustained', 'Defeated', 'Failed'] as const;
export const SENATE_PASSED_OUTCOME_SUFFIXES = ['Agreed to', 'Confirmed', 'Passed', 'Well Taken', 'Overridden', 'Sustained', 'Guilty'] as const;
export function classifySenateVoteOutcome(voteResult: string): boolean | null;
```

**Vote options** reuse M1-04's `federal/mappers/vote-option.ts` (`VOTE_CAST_OPTIONS`, `toVoteOption`)
with **two added entries**, `Guilty: 'yes'` and `'Not Guilty': 'no'`. These are impeachment trial
votes, verified in `vote_116_2_00033.xml`, and they are counted in `yeas`/`nays`. For Senate rows,
`toVoteOption(vote_cast) === 'other'` is the `unknown-vote-cast` invariant. Every Senate value
observed maps to a real option, and an `'other'` row would break the tally check anyway, so the error
is raised early and named.

**Party** reuses M1-04's `normalizePartyName`: `'R'` → `'Republican'`, `'D'` → `'Democratic'`,
`'I'` → `'Independent'`. Unknown values pass through; blank becomes null.

### 3.6 Mapped records

```ts
// senate-gov/map-vote-menu.ts
import type { CongressSession } from '../federal/calendar.js';

export interface SenateVoteMenuMatter { readonly issue: string; readonly question: string; readonly result: string }
export interface SenateVoteMenuEntry {
  readonly voteNumber: number;
  readonly votedOn: string;                            // 'YYYY-MM-DD'; year derived (§3.4)
  readonly isEnBloc: boolean;
  readonly matters: readonly SenateVoteMenuMatter[];   // 1 for an ordinary vote; n (74) for en bloc
  readonly yeas: number;
  readonly nays: number;
  readonly title: string;
}
export interface SenateVoteMenu {
  readonly congress: number;
  readonly session: CongressSession;
  readonly sessionYear: number;
  readonly entries: readonly SenateVoteMenuEntry[];    // ascending voteNumber; numbers may have gaps (116-2: 291 of 292)
}
/** Pure; throws SourceDataError with context.invariant (§5). `votes: ''` → zero entries. */
export function mapVoteMenu(document: VoteMenuDocument, requested: { readonly congress: number; readonly session: CongressSession }): SenateVoteMenu;
```

```ts
// senate-gov/map-roll-call-vote.ts
import type { VoteInsert, VoteOption, VotePositionInsert } from '@just-us/db';
import type { BillKey } from '../federal/bill-types.js';

/** The vote row without what only the loader knows (session id, bill id) or what the database defaults. */
export type SenateVoteRow = Omit<VoteInsert, 'id' | 'sessionId' | 'billId' | 'createdAt' | 'updatedAt'> & {
  readonly source: 'senate_gov';
  readonly sourceId: string;
};
export type SenateVotePositionRow = Omit<VotePositionInsert, 'id' | 'voteId'>;

export interface SenateBillLink {
  readonly key: BillKey;
  readonly via: 'document' | 'amendment-target';
  readonly title: string;                  // partial-bill title (§4.4); used only if the bill does not exist yet
  readonly officialTitle: string | null;
}
export interface UnresolvedVoter { readonly lisMemberId: string; readonly memberFull: string }
export interface PositionResolution {
  readonly resolved: number;
  readonly untracked: number;                           // legislator_id null, voter's state not tracked: expected
  readonly unresolved: readonly UnresolvedVoter[];      // tracked state, no 'lis' identifier match: a defect
}
export interface SenateTieBreaker { readonly byWhom: string; readonly option: VoteOption }

export interface SenateVoteRecord {
  readonly vote: SenateVoteRow;
  readonly billLink: SenateBillLink | null;
  readonly positions: readonly SenateVotePositionRow[];  // every member, in document order (see open question 3)
  readonly positionResolution: PositionResolution;
  readonly tieBreaker: SenateTieBreaker | null;           // not a member position; stored in raw
  readonly outcomeRecognized: boolean;                    // false ⇔ vote.passed is null because the phrase is unknown
}

export interface SenateVoteMappingContext {
  readonly congress: number;
  readonly session: CongressSession;
  readonly voteNumber: number;                            // what was requested; asserted against the document
  readonly sourceUrl: string;
  readonly legislatorIdByLisId: ReadonlyMap<string, string>;
  readonly trackedStateCode: string;                      // M1-04's TRACKED_STATE_CODE ('IN')
}

/** Pure. Never returns a partial record: an invariant violation throws SourceDataError with context.invariant (§5). */
export function mapRollCallVote(document: RollCallVoteDocument, context: SenateVoteMappingContext): SenateVoteRecord;
```

If open question 3 is decided as "tracked states only", `mapRollCallVote` filters `members` by
`trackedStateCode` before building rows and drops the tally invariant. `<count>` still supplies the
totals. Nothing else changes.

Field mapping. `‖` means "the first operand that is non-empty after trimming and collapsing
whitespace, else the next one", and `rcv` is `document.roll_call_vote`.

| `votes` column | Value | Vote 244 | Vote 242 |
|---|---|---|---|
| `level`, `chamber`, `source` | `'federal'`, `'senate'`, `'senate_gov'` | | |
| `source_id` | `senateVoteSourceId(c, s, n)` | `119-2-00244` | `119-2-00242` |
| `roll_call_number`, `congress_session` | `parseVoteNumber(rcv.vote_number)`, `s` | 244, 2 | 242, 2 |
| `voted_on`, `voted_at` | `parseSenateTimestamp(rcv.vote_date)` | 2026-09-24, 17:45Z | 2026-09-24, 14:48Z |
| `question` | `flattenSenateQuestion(rcv.question)` | On the Concurrent Resolution | On the Amendment |
| `motion_kind` | `classifySenateMotionKind(question)` | passage | amendment |
| `description` | `rcv.vote_document_text ‖ rcv.vote_title ‖ null` | A concurrent resolution directing … | In the nature of a substitute. |
| `motion_classification` | `[]` (senate.gov publishes none) | | |
| `result`, `passed` | `rcv.vote_result`, `classifySenateVoteOutcome(result)` | Concurrent Resolution Rejected, false | Amendment Agreed to, true |
| `majority_requirement` | `rcv.majority_requirement ‖ null` | 1/2 | 1/2 |
| `yes/no/present/not_voting_count` | `count.yeas/nays/present/absent`, `''` → 0 | 49/50/0/1 | 77/23/0/0 |
| `document_type`, `document_number` | `document[0].document_type ‖ null`, `document[0].document_number ‖ null` | H.Con.Res., 89 | S.Amdt., null |
| `documents` | every `document[i]` in file order → `{ type, number: ‖ null, title: document_title ‖ document_short_title ‖ null }` | 1 entry | 1 entry (`number`/`title` null) |
| `amendment_number` | `amendment[0].amendment_number ‖ null` | null | S.Amdt. 6776 |
| bill link (loader → `bill_id`) | §4.4 | `119-hconres-89` via document | `119-s-4668` via amendment target |
| `source_url` | `rollCallVoteUrl(c, s, n).href` | | |
| `source_updated_at` | `parseSenateTimestamp(rcv.modify_date).instant`, null when absent | 19:05Z | 17:01Z |
| `content_sha256` | `contentSha256(document)` (§3.9) | | |
| `raw` | `document`, the zod output | | |
| `significance`, `significance_source` | null (later cards) | | |

| `vote_positions` column | Value | Young on 244 |
|---|---|---|
| `voter_key` | `lis_member_id` | `S391` |
| `voter_name` | `member_full` (the Senate's own label; it keeps state for QA) | `Young (R-IN)` |
| `option`, `raw_option` | `toVoteOption(vote_cast)` (`'other'` → invariant), `vote_cast` | `no`, `Nay` |
| `party` | `normalizePartyName(party)` | `Republican` |
| `legislator_id` | `legislatorIdByLisId.get(lis_member_id) ?? null` | Young's id |

### 3.7 Fetch planning (pure)

```ts
// senate-gov/plan-vote-fetches.ts
export interface KnownSenateVote { readonly voteNumber: number; readonly votedOn: string; readonly contentSha256: string | null }
export type VoteFetchMode =
  | { readonly kind: 'full-pass' }                                   // every menu vote; menu fetched unconditionally
  | { readonly kind: 'incremental'; readonly sinceDate: string };    // Eastern 'YYYY-MM-DD'
export const VOTE_FETCH_REASONS = ['new', 'since-window', 'full-pass'] as const;
export type VoteFetchReason = (typeof VOTE_FETCH_REASONS)[number];
export interface PlannedVoteFetch { readonly voteNumber: number; readonly reason: VoteFetchReason }
export interface VoteFetchPlan {
  readonly fetches: readonly PlannedVoteFetch[];       // ascending voteNumber, each at most once ('new' wins over 'since-window')
  readonly skippedKnown: number;                       // known votes not re-fetched this run → counts.skipped
  readonly knownMissingFromMenu: readonly number[];    // full pass only: in `votes` but gone from the menu → warn, never deleted
}
/**
 * menu !== null:  new = menu − known;  since-window = menu entries with votedOn ≥ sinceDate;  full-pass = all entries.
 * menu === null (304): new = ∅;  since-window = known votes with votedOn ≥ sinceDate, because a 304 menu does not
 *                     prove that the details are unchanged.  A 'full-pass' mode with menu === null throws (programmer error).
 */
export function planVoteFetches(menu: SenateVoteMenu | null, known: ReadonlyMap<number, KnownSenateVote>, mode: VoteFetchMode): VoteFetchPlan;
```

### 3.8 senate.gov and congress-legislators clients

```ts
// senate-gov/senate-gov-client.ts
import type { HttpClient, HttpResponseMeta } from '@just-us/shared';

export type SenateXmlOutcome<T> =
  | { readonly kind: 'fetched'; readonly document: T; readonly meta: HttpResponseMeta }
  | { readonly kind: 'not-modified'; readonly meta: HttpResponseMeta }
  | { readonly kind: 'not-found'; readonly location: string | null; readonly meta: HttpResponseMeta };

export interface SenateGovClient {
  /** 304 → 'not-modified'. A menu that does not exist yet (120-2 in 2027) is a 302 to file_not_found.htm → 'not-found'. */
  readonly getVoteMenu: (congress: number, session: CongressSession, ifModifiedSince: Date | null) =>
    Promise<SenateXmlOutcome<VoteMenuDocument>>;
  /** Never conditional: a detail's Last-Modified is not a change signal (bulk regeneration). A missing vote is a 301 → 'not-found'. */
  readonly getRollCallVote: (congress: number, session: CongressSession, voteNumber: number) =>
    Promise<SenateXmlOutcome<RollCallVoteDocument>>;
  readonly getCvcMemberData: () => Promise<SenateXmlOutcome<CvcMemberDataDocument>>;
}

/**
 * A thin adapter over http.getXml(url, schema, { ifModifiedSince, xml: { arrayPaths } }). HttpMiss maps to the
 * outcome union. 'unexpected-content' (a 200 HTML page means a senate.gov outage) is thrown as the shared HttpMissError:
 * never parsed, never guessed. Schema mismatches surface as HttpSchemaMismatchError from getXml.
 */
export function createSenateGovClient(http: HttpClient): SenateGovClient;
```

```ts
// crosswalk/congress-legislators-client.ts
export interface CongressLegislatorsClient {
  /** http.getJson(CONGRESS_LEGISLATORS_CURRENT_URL, currentLegislatorsSchema); any miss → HttpMissError (the file must exist). */
  readonly getCurrentLegislators: () => Promise<CurrentLegislators>;
}
export function createCongressLegislatorsClient(http: HttpClient): CongressLegislatorsClient;
```

### 3.9 Change detection and run bookkeeping

```ts
// runs/content-hash.ts
/**
 * JSON with object keys sorted recursively (default UTF-16 order) and arrays in order. It is deterministic for any
 * JSON-shaped value, so a hash computed from `raw` read back from jsonb (which reorders keys) equals the one computed
 * at ingest. Throws TypeError on non-JSON input (undefined, functions, bigint, cycles).
 */
export function canonicalJson(value: unknown): string;
export function sha256Hex(text: string): string;                  // node:crypto
export function contentSha256(value: unknown): string;            // sha256Hex(canonicalJson(value))
```

This card reuses M1-04's run machinery (its §3.6–§3.8) as designed:

- **`IngestRunStore`**: `lastSuccessfulWatermark`, `start`, `finish` and `abandonStaleRuns`, with its
  database and dry-run variants.
- **`resolveSince`**: explicit `--since`, else the watermark minus one day.
- **`foldWatermark`**: `max(previous, …seen)`, then `min(…holds)`.
- **`processItem`**: the per-item wrapper, including `classifyItemError` and the breaker at
  `CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT` (5) → `SourceUnavailableError`.
- **`ItemResult`** and **`tallyCounts`**, which return `FederalRunCounts`.
- **`StepReport`**.

It adds only the two small pieces below:

```ts
// runs/ingest-run-store.ts (M1-04), addition 1: the last full pass (§11, C2)
export interface IngestRunStore {
  // … M1-04's members …
  /** started_at of the latest status = 'succeeded' run for (source, scope) whose `since` is null, i.e. a full pass. */
  readonly lastSuccessfulFullPass: (source: SourceSystem, scope: string) => Promise<Date | null>;
}

// runs/item-results.ts (M1-04), addition 2: a skip reason for a vote the menu lists but whose detail redirects
export const SKIP_REASONS = ['amendment', 'unknown-legislation', 'not-published'] as const;
```

Counts keep M1-04's shape, with its camelCase keys, and add one Senate key. The type is a structural
subtype, so it is accepted by `runs.finish` and `StepReport`, and `packages/db` does not change:

```ts
// federal/steps/senate-votes-step.ts
/** unresolved = tracked-state voters with no 'lis' match; billsCreated = partial bills; skipped = 'not-published' details. */
export type SenateVotesRunCounts = FederalRunCounts & { readonly relinked: number };
```

### 3.10 Readers and writers

```ts
// senate-gov/senate-votes-reader.ts
import type { CongressSession } from '../federal/calendar.js';
export interface SenateVoteScope { readonly sessionId: string; readonly congressSession: CongressSession }
export interface SenateVotesReader {
  /** select roll_call_number, voted_on, content_sha256 from votes where source = 'senate_gov' and session_id = $1 and congress_session = $2 */
  readonly findKnownSenateVotes: (scope: SenateVoteScope) => Promise<ReadonlyMap<number, KnownSenateVote>>;
  /** select value, legislator_id from legislator_identifiers where scheme = 'lis' */
  readonly loadLisLegislatorIds: () => Promise<ReadonlyMap<string, string>>;
  /** identifiers of these legislators ∪ rows holding any desired (scheme, value): the planner's input */
  readonly loadExistingIdentifiers: (legislatorIds: readonly string[], desired: readonly DesiredIdentifier[]) => Promise<readonly ExistingIdentifier[]>;
}
export function createSenateVotesReader(db: Database): SenateVotesReader;
```

```ts
// senate-gov/senate-votes-writer.ts — M1-04's FederalWriter / dry-run split, for the Senate writes
export interface LoadedSenateVote { readonly outcome: 'inserted' | 'updated'; readonly createdBill: boolean }
export interface SenateVotesWriter {
  /** Crosswalk: upsertByNaturalKey(legislator_identifiers, writes, { conflictTarget: [legislatorId, scheme], managedKeys: ['value'] }). */
  readonly applyIdentifierPlan: (plan: IdentifierWritePlan) => Promise<{ readonly inserted: number; readonly updated: number }>;
  /** One transaction: ensure the partial bill (§4.4), upsertBySourceKey(votes), replaceChildSet(vote_positions by voter_key). */
  readonly loadVote: (record: SenateVoteRecord, sessionId: string, known: KnownSenateVote | undefined) => Promise<LoadedSenateVote>;
  /** relinkSenatePositions; returns the number of rows changed. */
  readonly relinkPositions: (scope: SenateVoteScope) => Promise<number>;
}
export function createDatabaseSenateVotesWriter(db: Database): SenateVotesWriter;
/**
 * Writes nothing. applyIdentifierPlan → { inserted: plan.newRows, updated: plan.writes.length − plan.newRows };
 * loadVote → { outcome: known ? 'updated' : 'inserted', createdBill: false }; relinkPositions → 0.
 */
export function createDryRunSenateVotesWriter(): SenateVotesWriter;
```

```ts
// senate-gov/relink-senate-positions.ts (used by the database writer)
/**
 * Re-derives legislator_id for every Senate position in the scope from the CURRENT 'lis' identifiers and writes
 * only the rows that differ. Positions loaded before a legislator existed get linked, and a corrected identifier
 * moves them. One statement:
 *   with current_links as (
 *     select vp.id, (select li.legislator_id from legislator_identifiers li
 *                     where li.scheme = 'lis' and li.value = vp.voter_key) as legislator_id
 *       from vote_positions vp join votes v on v.id = vp.vote_id
 *      where v.source = 'senate_gov' and v.session_id = $1 and v.congress_session = $2)
 *   update vote_positions vp set legislator_id = cl.legislator_id
 *     from current_links cl where vp.id = cl.id and vp.legislator_id is distinct from cl.legislator_id
 */
export function relinkSenatePositions(db: DatabaseExecutor, scope: SenateVoteScope): Promise<number>;
```

**Partial bills.** This card reuses M1-04's vote-loader path. Its §4.5 step 4.1 selects the bill by
`(congress_gov, source_id)` and, only when it is absent, inserts the partial row. That runs inside the
vote's transaction and under the `ingest federal` advisory lock, so there is no race. An existing bill is
**never** overwritten from a vote. Request C2.6 (§11) is to extract that step as one shared function, so
both vote loaders call it:

```ts
// federal/store/vote-loader.ts (M1-04), extracted: the contract this card relies on
export interface PartialBillInput { readonly key: BillKey; readonly sessionId: string; readonly title: string; readonly officialTitle: string | null }
/**
 * Select by (congress_gov, billSourceId(key)); when absent, insert the partial row: level 'federal', source 'congress_gov',
 * billSourceId / billSlug / billDisplayIdentifier, the BILL_TYPES entry's chamber, title, official_title, detail_fetched_at
 * null. Never updates an existing row. House votes pass title = the display identifier; the Senate passes the document
 * title (§4.4).
 */
export function ensurePartialBill(tx: DatabaseExecutor, input: PartialBillInput): Promise<{ readonly billId: string; readonly created: boolean }>;
```

### 3.11 Crosswalk

```ts
// crosswalk/map-legislator-identifiers.ts
export const CROSSWALK_IDENTIFIER_SCHEMES = ['bioguide', 'lis', 'govtrack', 'opensecrets', 'fec', 'wikidata', 'wikipedia'] as const;
export type CrosswalkIdentifierScheme = (typeof CROSSWALK_IDENTIFIER_SCHEMES)[number];
export interface DesiredIdentifier { readonly legislatorId: string; readonly scheme: CrosswalkIdentifierScheme; readonly value: string }
export interface LisDisagreement { readonly bioguideId: string; readonly cvc: string; readonly congressLegislators: string }
export interface CrosswalkMapping {
  readonly desired: readonly DesiredIdentifier[];
  readonly legislatorsWithoutSourceRecord: readonly string[];   // bioguide ids found in neither file → counts.skipped, warn
  readonly lisDisagreements: readonly LisDisagreement[];        // cvc wins; warn (0 today)
}
/**
 * Pure. For each EXISTING federal legislator (M1-04's reader.legislatorIdsByBioguide(); it never creates people):
 *   bioguide ← its own source_id;  lis ← cvc senator with that bioguideId (primary), else congress-legislators id.lis;
 *   govtrack (String(number)), opensecrets, wikidata, wikipedia ← congress-legislators id.*;  fec ← chooseFecCandidateId.
 * Missing values are simply absent (House members have no lis).
 */
export function mapLegislatorIdentifiers(input: {
  readonly legislatorIdsByBioguide: ReadonlyMap<string, string>;
  readonly cvcSenators: CvcMemberDataDocument;
  readonly currentLegislators: CurrentLegislators;
}): CrosswalkMapping;

/**
 * The legislator_identifiers primary key is (legislator_id, scheme), so there is one FEC id per person. Take the LAST id
 * whose office letter matches the latest term (sen → 'S', rep → 'H'), else the last id, else null.
 * Young ['H0IN09070', 'S6IN00191'] → 'S6IN00191'; Banks ['H6IN03229', 'S4IN00196'] → 'S4IN00196'.
 */
export function chooseFecCandidateId(fecIds: readonly string[], latestTermType: 'sen' | 'rep'): string | null;

// crosswalk/plan-identifier-writes.ts
export interface ExistingIdentifier { readonly legislatorId: string; readonly scheme: string; readonly value: string }
export interface IdentifierConflict { readonly desired: DesiredIdentifier; readonly heldByLegislatorId: string }
export interface IdentifierWritePlan {
  readonly writes: readonly DesiredIdentifier[];         // insert, or change the value of (legislator_id, scheme)
  readonly newRows: number;                              // of `writes`, how many are inserts
  readonly unchanged: number;
  readonly conflicts: readonly IdentifierConflict[];     // (scheme, value) already belongs to another legislator: not written
}
/**
 * Pure. Never plans a delete. Removing conflicts up front means the unique (scheme, value) constraint cannot fire during the
 * write, so one bad pair never rolls back the whole crosswalk transaction.
 */
export function planIdentifierWrites(desired: readonly DesiredIdentifier[], existing: readonly ExistingIdentifier[]): IdentifierWritePlan;

// crosswalk/legislator-crosswalk.ts
export const CROSSWALK_SOURCE = 'senate_gov' as const;      // cvc_member_data.xml is the primary source
export const CROSSWALK_SCOPE = 'federal:identifiers' as const;
/**
 * Fetch both files, map, plan, apply, and write one ingest_runs row. counts: fetched = source records read,
 * inserted / updated / unchanged = identifier rows, skipped = legislators with no source record, failed = conflicts.
 * A fetch or parse failure makes the StepReport 'failed'. It never throws, except for processItem's fatal class.
 */
export function runLegislatorCrosswalk(deps: SenateVotesDependencies): Promise<StepReport>;
```

### 3.12 The entry point M1-04's votes step calls

```ts
// federal/steps/senate-votes-step.ts
import type { Database } from '@just-us/db';
import type { Clock, HttpClient, Logger } from '@just-us/shared';

export const SENATE_VOTES_SOURCE = 'senate_gov' as const;
export const REFRESH_INTERVAL_DAYS = 7;              // automatic full pass of the current session

/** 'senate:votes:119-2' (schema.md ingest_runs.scope). */
export function senateVotesScope(congress: number, session: CongressSession): string;

export interface SenateVotesDependencies {
  readonly senateGov: SenateGovClient;
  readonly congressLegislators: CongressLegislatorsClient;
  readonly federalReader: Pick<FederalReader, 'legislatorIdsByBioguide'>;    // M1-04
  readonly federalWriter: Pick<FederalWriter, 'ensureCongressSession'>;      // M1-04 (dry run: existing id or sentinel)
  readonly reader: SenateVotesReader;
  readonly writer: SenateVotesWriter;                                        // database or dry-run
  readonly runs: IngestRunStore;                                             // M1-04's, database or dry-run
  readonly clock: Clock;
  readonly logger: Logger;
}
/** Called once by M1-04's runFederalIngest, with the same db, http client, run store and federal reader/writer it built. */
export function createSenateVotesDependencies(input: {
  readonly db: Database; readonly http: HttpClient; readonly federal: FederalDependencies; readonly dryRun: boolean;
}): SenateVotesDependencies;

/**
 * The Senate half of `--only votes`, and of a full run (members → votes → bills). M1-04's votes step calls it after
 * runHouseVotesStep. It returns one StepReport for the crosswalk and one per session, newest session first, and
 * M1-04's runFederalIngest folds them into the exit code like its own (1 = step failed, 3 = item failures).
 * Reads options.congress, options.explicitSince and options.dryRun (M1-04's FederalIngestOptions).
 * Throws NoTrackedMembersError when no legislator has a 'lis' identifier (§4.1).
 */
export function runSenateVotesStep(deps: SenateVotesDependencies, options: FederalIngestOptions): Promise<readonly StepReport[]>;
```

## 4. Data flow

### 4.1 `runSenateVotesStep` (one invocation)

M1-04's `runFederalIngest` calls it inside the votes step, right after `runHouseVotesStep`, under
`ingest federal`'s advisory lock (no lock in a dry run). `deps` comes from
`createSenateVotesDependencies`: the database or dry-run `SenateVotesWriter`, and M1-04's database or
dry-run `IngestRunStore`.

1. **Housekeeping.** `runs.abandonStaleRuns('senate_gov', 'senate:votes:')` and
   `('senate_gov', 'federal:identifiers')`. M1-04 abandons its own `congress_gov` scopes.
2. **Crosswalk** (§4.5) → the first `StepReport`. If it fails, the step still continues with the
   identifiers already stored. The crosswalk data is almost static, and a GitHub or senate.gov outage
   should not block votes. The precondition in §4.2 step 3 still catches a fresh database.
3. **Session id.** `sessionId = federalWriter.ensureCongressSession(congress)`. This is M1-04's
   idempotent `upsertByNaturalKey`; in a dry run it returns the existing id or its sentinel. The
   federal session row therefore always exists, and no "missing session" error is needed.
4. **Sessions, newest first.** The list is `sessionsToIngest(congress, clock.now())` reversed: `[2, 1]`
   for the 119th today. Each session gets one session run (§4.2), one `ingest_runs` row, and one
   `StepReport`. The first session whose menu exists is the **current session** and is the only one
   eligible for the automatic weekly full pass. If session 2 answers not-found (for example on 3 January
   2027, before the 120th's first vote), session 1 becomes eligible. Earlier sessions (119-1 during 2026)
   get conditional menus, new vote numbers and the `--since` window. They are fully re-fetched only by an
   explicit `--since` that predates them.
5. **Return** `[crosswalkReport, ...sessionReports]`. M1-04 folds them into the exit code: any failed step
   → 1, else any failed item → 3, else 0.

### 4.2 Session run (scope `senate:votes:{congress}-{session}`, source `senate_gov`)

1. **Choose the mode.**
   `previous = runs.lastSuccessfulWatermark('senate_gov', scope)` and
   `lastFullPass = runs.lastSuccessfulFullPass('senate_gov', scope)`. The second is this card's addition.

   It is a **full pass** when `previous` is null (the first run for this scope), or when this is the
   current session and (`lastFullPass` is null or `now − lastFullPass ≥ REFRESH_INTERVAL_DAYS`).

   Otherwise the run is **incremental**, with
   `since = resolveSince({ explicitSince, lastSuccessfulWatermark: previous })` (M1-04: explicit, else
   watermark − 1 day) and `sinceDate = easternCalendarDate(since)`.
2. **Start the run row**: `runId = runs.start({ source: 'senate_gov', scope, since })`, where `since` is
   `undefined` for a full pass. A row with `since is null` **is** a full pass: that is what
   `lastSuccessfulFullPass` finds.
3. **Precondition.** `lisMap = reader.loadLisLegislatorIds()`. An empty map throws `NoTrackedMembersError`
   (M1-04's class; "no legislator has an LIS identifier: run `just ingest federal --only members`"), which
   is a step failure. No vote is requested. Without this check, a fresh database would load about 90k
   positions with every Indiana senator unresolved.
4. **Menu.** `getVoteMenu(c, s, fullPass ? null : previous)`.
   - `not-found`: finish `succeeded` with zero counts and `watermark = previous`, and return.
   - `not-modified` (incremental only): `menu = null`, `seen = []`.
   - `fetched`: `menu = mapVoteMenu(document, { congress, session })`. A `SourceDataError` here is a step
     failure. `seen = [Last-Modified]`: `new Date(meta.headers['last-modified'])`, falling back to
     `meta.headers.date`. That is the server clock, so client clock skew cannot lose a change.
5. **Plan.** `known = reader.findKnownSenateVotes({ sessionId, congressSession: s })` and
   `plan = planVoteFetches(menu, known, mode)`. Votes that are in `votes` but not in the menu are logged
   at `warn` and never deleted.
6. **Load each planned vote in ascending order** through M1-04's `processItem` (§4.3), with
   `holdWatermarkAt` = Eastern midnight of the vote's date (menu date, or `known.votedOn`). Item failures
   are counted. `CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT` (5) `HttpRetryExhaustedError`s in a row throw
   `SourceUnavailableError`, which is a step failure: an outage stops early instead of hammering
   senate.gov for 900 votes.
7. **Relink**: `relinked = writer.relinkPositions({ sessionId, congressSession: s })`.
8. **Counts and watermark.**
   - `counts = { ...tallyCounts(results, { fetched }), relinked }`.
   - `watermark = foldWatermark({ previous, seen, holds })`. `holds` are the `holdWatermarkAt` of failed
     items **and** of `not-published` skips.

   A failed or unpublished vote therefore pulls the watermark back to its own date. The next run's
   `If-Modified-Since` then forces a menu 200, and its `since` window (hold − 1 day) re-covers the vote,
   whether it is new or an existing vote whose re-fetch failed.
9. **Finish**: `runs.finish(runId, { status: 'succeeded', counts, watermark, error: null })`. Log one
   `info` summary. Unresolved voters are logged once per session run at `warn`, aggregated (lis id,
   `member_full`, number of votes), not once per vote.

**Step failure** (M1-04 §5). Anything thrown out of steps 3–8 finishes the row `failed`, with
`error = code: message`, the counts so far and the watermark not advanced. That covers a menu
`Http*Error`, a menu `SourceDataError`, `NoTrackedMembersError`, `SourceUnavailableError` and
`processItem`'s fatal class (401/403, `HttpAbortedError`, a lost database, bugs). The other session still
runs.

### 4.3 One vote: the `processItem` `run` body

1. `outcome = senateGov.getRollCallVote(c, s, n)`.
   - `not-found`: return `{ kind: 'skipped', reason: 'not-published' }`, and record a hold at the vote's
     date. The vote is still absent from `votes`, so it counts as new again next run.
   - `fetched`: `fetched += 1`.
2. `hash = contentSha256(document)`. If `known.get(n)?.contentSha256 === hash`, return
   `{ kind: 'loaded', outcome: 'unchanged', tags: [], unresolved: 0, deferredSummaries: 0, seenUpdate: null }`:
   no mapping, no write, no `updated_at` bump.
3. `record = mapRollCallVote(document, { congress, session, voteNumber: n, sourceUrl, legislatorIdByLisId: lisMap, trackedStateCode: TRACKED_STATE_CODE })`.
   This is pure and throws `SourceDataError`, which `classifyItemError` puts in the `item` class.
4. `loaded = writer.loadVote(record, sessionId, known.get(n))` is **one transaction per vote**: the partial
   bill, the vote and the position set. In a dry run it answers `inserted` or `updated` from `known`.
5. Return
   `{ kind: 'loaded', outcome: loaded.outcome, tags: loaded.createdBill ? ['bill-created'] : [], unresolved: record.positionResolution.unresolved.length, deferredSummaries: 0, seenUpdate: null }`.
   Unresolved voters are aggregated for the warning. When `record.outcomeRecognized === false`, log
   `warn` with the `vote_result` phrase.

`processItem` does the rest, per M1-04 §5's `classifyItemError`:

- `HttpRetryExhaustedError` → `transport` (it feeds the breaker).
- `HttpStatusError` (other than 401/403), `HttpMissError`, `HttpSchemaMismatchError`, `SourceDataError`,
  and integrity errors → `item`.
- Everything else → `fatal` (step failure).

A failed vote is retried next run through the hold.

### 4.4 Bill linking and partial bill rows (product rule)

The card's acceptance criterion reads "votes link to a `bills` row when the document is a bill we
track". The brief adds the product rule: how Indiana's senators voted matters even on bills no Indiana
member sponsored. So **every bill the Senate votes on becomes a tracked bill**. M1-04 already does the
same for House roll calls ("vote-linked partial bills", hydration tier `vote-linked`). `bill_id` is null
only for documents that are not bills: nominations (`PN`), treaties, votes without a document, and
amendment votes whose target is not a bill. Nothing is dropped, because every document stays in
`documents`.

1. **Candidate.** If `findBillTypeBySenateDocumentType(document[0].document_type)` matches, the key is
   `billKeyFromSenateDocument(type, number, document_congress ?? congress)` (`via: 'document'`).
   Otherwise, if `amendment[0].amendment_to_document_number` parses as a bill, the key is
   `billKeyFromAmendmentTarget(…)` (`via: 'amendment-target'`, which covers amendment and cloture-on-
   amendment votes such as 242, 00050 and 00073). Otherwise there is no link. A bill-type document with a
   non-integer number is a `SourceDataError` (invariant `invalid-bill-number`).
2. **Only the primary document is linked.** En bloc votes observed so far are all nominations. If an en
   bloc bill vote ever appears, its other bills are in `documents` and nothing else. "Primary" means
   `document[0]` in **file order**. That is deterministic, and for en bloc it is the reverse of
   `vote_question_text`.
3. **Partial-row fields** (used only when the bill is absent):
   - `title` = `document_short_title ‖ document_title ‖ amendment_to_document_short_title ‖ billDisplayIdentifier(key)`.
     The placeholder "No short title on file" counts as empty. For vote 242 the title is `'S. 4668'`
     until hydration.
   - `official_title` = `document_title ‖ null`.
   - `detail_fetched_at`, `introduced_on` and `raw` are null.
   - The source is **`congress_gov`**, not `senate_gov`. The bill's canonical source is Congress.gov, and
     M1-04's hydration upsert has to land on the same `(source, source_id)`.
4. **`ensurePartialBill`** (M1-04's vote-loader step, extracted; §3.10) selects first and inserts only
   when the bill is absent, so it never updates. When M1-04 later hydrates the bill, `upsertBySourceKey`
   overwrites the partial row with Congress.gov data, which is canonical and wanted, and sets
   `detail_fetched_at`.
5. **Volume.** 119-2 references **54 distinct bills** across 244 votes (486 issue references), so there
   are at most 54 partial rows per session. At about 5 requests per bill, hydrating all of them costs
   M1-04 roughly 270 requests, against a limit of 5,000 per hour.

### 4.5 Crosswalk (`runLegislatorCrosswalk`) and ordering

1. `runId = runs.start({ source: 'senate_gov', scope: 'federal:identifiers', since: undefined })`.
2. `senateGov.getCvcMemberData()` (not-found → step failure) and
   `congressLegislators.getCurrentLegislators()` (1.4 MB from GitHub Pages). Both are fetched
   unconditionally: two requests per run, and cvc is regenerated daily anyway.
3. `legislatorIdsByBioguide = federalReader.legislatorIdsByBioguide()` (M1-04: `congress_gov` legislators,
   `source_id` → id). **The crosswalk never creates people.**
4. `mapping = mapLegislatorIdentifiers(…)`, then
   `existing = reader.loadExistingIdentifiers(…)`, then
   `plan = planIdentifierWrites(mapping.desired, existing)`.
5. `writer.applyIdentifierPlan(plan)`: one transaction through `upsertByNaturalKey` (M1-04's R1 to
   M1-02), which skips unchanged rows in SQL. Nothing is written in a dry run.
6. Counts are recorded:
   - `fetched` = 100 + 539 source records
   - `inserted` / `updated` / `unchanged` = identifier rows
   - `skipped` = our legislators found in neither file
   - `failed` = conflicts

   Warnings are logged for conflicts, lis disagreements (cvc wins), and legislators without a record.
   The watermark is null: the crosswalk has no incremental mode.

**Ordering with M1-04.** Federal `legislators` rows are created by M1-04's members step. M1-04's
`FEDERAL_STEP_ORDER` is **members → votes → bills**, and within votes, House then Senate. That order
already guarantees three things: members exist before positions are resolved, partial bills from both
chambers exist before the bills step, and those bills are hydrated in the same run (tier
`vote-linked`).

When `--only votes` runs on an empty database, the crosswalk writes nothing (0 legislators, and a
`warn` naming the fix), then each session run fails its precondition with `NoTrackedMembersError`. After
members exist, re-running fixes everything: the crosswalk adds the `lis` ids, and the relink step links
any positions loaded earlier. After every Senate run, each Senate position's `legislator_id` matches the
current `lis` mapping, so the result does not depend on ingest order.

For Indiana today, the crosswalk writes 7 schemes for Young and Banks (bioguide, lis, govtrack,
opensecrets, fec, wikidata, wikipedia) and up to 6 for each of the 9 House members (no lis). That is at
most 68 rows on the first run and 0 writes afterwards. M1-04's member loader writes the same
`bioguide` row, so the plan counts it `unchanged`, and M1-04's tests already check that our `lis` row
survives its member loads.

### 4.6 Watermark and `--since` semantics

| `ingest_runs` column | Meaning for `senate:votes:{c}-{s}` |
|---|---|
| `since` | Lower bound of the re-fetch window: `--since`, or the watermark minus 1 day (`resolveSince`). Its Eastern calendar date is compared with `voted_on` or the menu date. **Null means a full pass.** |
| `watermark` | `foldWatermark({ previous, seen: [menu Last-Modified], holds })`. On the server clock, it is sent as `If-Modified-Since` next time and carried forward on a 304 (`seen = []`). A failed or unpublished vote **holds** it at that vote's date. |
| `counts` | `SenateVotesRunCounts` = M1-04's `FederalRunCounts` + `relinked` (§3.9) |
| `status` | `succeeded` means the session run completed, and item failures are counted (exit code 3). `failed` means a step failure (exit code 1), and `error` holds the code and message. |

**Why not `modify_date`.** It lags the vote by hours to months: 12 of 40 were modified on a later day,
and vote 00050 four months later. senate.gov has no "modified since" query. HTTP `Last-Modified` on
detail files changes on bulk regeneration. So `modify_date` is stored per vote as `source_updated_at`,
where QA can report lag, and freshness comes from two mechanisms:

- **The rolling window.** The previous day of votes is re-fetched every run, at most 14 votes/day
  observed, so at most about 28 requests. This catches the common case where the record is modified the
  same day (28 of 40), usually within 1–2 hours of the vote.
- **The weekly full pass.** Every vote of the current session is re-fetched and compared by
  `content_sha256`. For 119-2 that is 244 requests, about 2 minutes at 2 req/s. This catches the long
  tail.

**Worked timeline for 119-2:**

| Run | Mode | Menu | Fetched | Watermark |
|---|---|---|---|---|
| Day 0, first run | full pass (no watermark) | 200, unconditional | all 244 | L0 = menu Last-Modified |
| Day 1 | incremental, `since` = L0 − 1 d | 200 (votes 245–250 added) | 245–250 (new) + votes dated ≥ since, hash-compared; **247 fails** (5xx ×4) | min(L1, hold 247's date 00:00 ET) |
| Day 2 | incremental, `since` = hold − 1 d | 200 (Last-Modified > hold) | 247 (still new) + the window | L2 |
| Day 3, recess | incremental, `since` = L2 − 1 d | 304 | known votes dated ≥ since (from `votes`) | L2, carried |
| Day 7 | full pass (last one ≥ 7 d ago) | 200, unconditional | all 250, hash-compared | L7 |
| `--since 2025-01-01` | incremental with a window covering everything | 200 or 304 | every known vote of 119-2 **and** 119-1 (+ new), hash-compared | unchanged by the explicit since (`foldWatermark` takes the max with `previous`) |

The last row is the manual full re-fetch, for example after a suspected upstream correction to an old
vote. It needs no extra flag, and it does not reset the weekly schedule, because `since` is not null.

### 4.7 Dry run

It is the same as M1-04's (its §4.7). The same fetches, parsing, mapping and plans run, and the step
reads the database: known votes, the lis map, existing identifiers and watermarks. It writes **nothing**:
the dry-run `SenateVotesWriter` and M1-04's dry-run run store write no identifiers, partial bills, votes,
positions, relinks or `ingest_runs` rows. `ensureCongressSession` returns the existing id or its sentinel.
Counts describe what *would* happen: `inserted` means absent from `known`, `updated` means the hash
differs, and identifier counts come from the plan. `billsCreated` stays 0, because only the insert can
tell. There is no advisory lock.

## 5. Error taxonomy

This card uses M1-04's taxonomy (its §5) unchanged. There are three blast radii:

- **Typed result**, when the caller has a sensible branch for it.
- **Item failure**, caught by `processItem`, counted, and logged at `error`.
- **Step failure**, thrown out of a session run or the crosswalk: the row is marked `failed` and the
  other steps still run.

It adds **no error class**. It widens M1-04's `SourceDataError` to name senate.gov and gives Senate
invariants a discriminator:

```ts
// errors.ts (M1-04): SourceDataError widened for this card
export class SourceDataError extends JustUsError<typeof INGEST_ERROR_CODES.INGEST_SOURCE_DATA> {
  readonly source: 'congress.gov' | 'house-clerk' | 'senate.gov' | 'congress-legislators';
  readonly entity: /* M1-04's … */ | 'senate-vote' | 'senate-vote-menu' | 'cvc-member-data' | 'current-legislators';
  readonly key: string;                        // '119-2-00244', 'menu 119-2'
  // context.invariant: SenateXmlInvariant for senate.gov
  // message: "senate.gov senate-vote 119-2-00244: tally-mismatch: yes 48 ≠ yeas 49"
}

// senate-gov/senate-xml-invariants.ts
/** What a parsed senate.gov document violated. Each is an "impossible state" per the research, so the unit fails loudly. */
export const SENATE_XML_INVARIANTS = [
  'vote-identity-mismatch',   // detail congress/session/vote_number ≠ the URL we requested
  'session-identity-mismatch',// menu congress/session ≠ requested
  'congress-year-mismatch',   // <congress_year> ≠ sessionYear(congress, session) (M1-04 calendar)
  'invalid-timestamp',        // vote_date / modify_date failed parseSenateTimestamp (context: field, reason, value)
  'invalid-menu-date',        // assignMenuVoteDates Err
  'duplicate-vote-number',    // the same number twice in one menu
  'menu-entry-shape',         // a menu vote with neither top-level question/result nor en_bloc
  'duplicate-member',         // the same lis_member_id twice in one roll call
  'unknown-vote-cast',        // toVoteOption(vote_cast) === 'other' (context: value, lis id)
  'tally-mismatch',           // #yes/#no/#present/#not_voting ≠ count yeas/nays/present/absent
  'invalid-bill-number',      // bill-type document or amendment target whose number is not a positive integer
] as const;
export type SenateXmlInvariant = (typeof SENATE_XML_INVARIANTS)[number];
```

Reused as-is: `NoTrackedMembersError`, for the empty lis map (§4.2 step 3), and
`SourceUnavailableError`, the transport breaker.

| Situation | Modelled as | Blast radius | Effect |
|---|---|---|---|
| Menu 304 | `SenateXmlOutcome` `not-modified` | none | window from `votes`; watermark carried |
| Menu redirect (session not started / future) | `not-found` outcome | none | session `succeeded` with zero counts |
| Detail redirect (listed, not published yet) | `not-found` → `skipped: 'not-published'` | none | counted in `skipped`; watermark **held** at the vote's date; retried next run |
| cvc redirect | `not-found` outcome | crosswalk step | crosswalk `failed`; votes continue on stored identifiers |
| 200 with HTML (outage page), invalid XML | `HttpMissError` (`unexpected-content`), thrown by the adapter | item (detail) / step (menu, crosswalk) | never parsed |
| XML parses but fails the zod schema | `HttpSchemaMismatchError` (M1-03) | item (detail) / step (menu, crosswalk) | counted, or run `failed` |
| Document violates an invariant (list above) | `SourceDataError` with `context.invariant` | item (detail) / step (menu) | as above |
| Unknown `vote_result` phrase | `passed = null`, `outcomeRecognized: false` | none | `warn`; the wording is kept in `result` |
| Unknown `motion_kind` | `'other'` | none | none (derived convenience field) |
| Unknown party letter | passed through by `normalizePartyName` | none | none (open vocabulary) |
| Tracked-state voter without a `lis` match | `PositionResolution.unresolved` | none | `counts.unresolved`; aggregated `warn` |
| Voter from an untracked state | `legislator_id` null, counted `untracked` (log only) | none | expected (98 per vote today) |
| Identifier `(scheme, value)` held by another legislator | `IdentifierWritePlan.conflicts` | none (planned around) | crosswalk `failed += 1`; `warn` names both legislators |
| lis disagreement cvc vs congress-legislators | `CrosswalkMapping.lisDisagreements` | none | cvc wins; `warn` |
| Retries exhausted on a detail | `HttpRetryExhaustedError` | item (`transport`) | `failed += 1`; hold |
| 5 consecutive transport failures | `SourceUnavailableError` | step | session `failed`; the other session still runs |
| Menu cannot be read (retries, 4xx, schema, invariant) | M1-03 errors / `SourceDataError` | step | session `failed` |
| No legislator has a `lis` identifier | `NoTrackedMembersError` | step (each session) | no vote requested; message names `--only members` |
| 401/403, Ctrl-C (`HttpAbortedError`), lost database, `TypeError`, unknown throws | `processItem` `fatal` | step | fail fast; never counted per item |
| `DuplicateKeyInBatchError` from the M1-02 primitives | `item` (M1-04's classifier) | item | cannot happen after `duplicate-member`; if it does, the vote fails loudly |

Nothing is swallowed. Every non-fatal branch is counted in `ingest_runs.counts` and logged with the key.
Log lines carry `meta.endpoint`. senate.gov and GitHub URLs contain no personal data, so
`logQueryString: true` is safe for these hosts.

## 6. Idempotency, rate limits, and retries

### Why a re-run is a no-op (data tables)

| Write | Key | Re-run with identical sources |
|---|---|---|
| `votes` | `upsertBySourceKey` on `(senate_gov, '119-2-00244')` | **skipped before the write**: `content_sha256` equals the stored hash, so there is no statement and no `updated_at` bump. If the content changed, it is updated in place with the same `id`. |
| `vote_positions` | `replaceChildSet`, parent `vote_id`, key `voter_key` (= `lis_member_id`) | not reached (the parent was skipped). On a change, rows keep their ids and a member who vanished is deleted, in the vote's transaction. |
| `bills` (partial rows) | `ensurePartialBill`: select by `(congress_gov, source_id)`, insert only if absent, under the advisory lock | no-op; an existing (possibly hydrated) row is never touched |
| `legislator_identifiers` | plan-then-write through `upsertByNaturalKey` on `(legislator_id, scheme)`, managed `value` | plan says 0 writes; any residual row is skipped-unchanged in SQL |
| `vote_positions.legislator_id` relink | `… where legislator_id is distinct from …` | 0 rows |
| `ingest_runs` | append-only log | one row per session scope + one crosswalk row per invocation, by design; none in a dry run |

Other properties:

- **Crash safety.** Each vote commits in its own transaction: bill stub, vote row and position set
  together. A crash leaves every vote either fully old or fully new. The interrupted run's row stays
  `running` until `abandonStaleRuns` closes it at the next start, and lookups ignore it because they filter on
  `succeeded`. So the next run's watermark is the last *completed* one, and the diff refetches whatever
  did not commit.
- **Order independence.** Ingest order does not change the result: the crosswalk and the relink step
  make `legislator_id` a function of the current identifiers (§4.5). Partial bills never overwrite
  hydrated bills, and hydration overwrites partial bills, so members/bills/votes order only affects
  *when* data arrives, not *what* ends up stored.
- **Determinism of the hash.** `content_sha256` is computed with `canonicalJson` over the zod output. A
  test proves `contentSha256(rowFromDb.raw) === row.contentSha256` after a jsonb round trip.

### Rate limits and politeness

- **senate.gov** (`www.senate.gov`): the M1-03 default policy of 2 req/s with burst 2 and the shared
  `User-Agent`. Requests are **sequential**: fetch → map → load → next. Concurrency would buy nothing
  under a 2 req/s bucket and would complicate per-vote failure accounting. The menu uses
  `If-Modified-Since` (verified 304); `If-None-Match` is not used because it is ignored. gzip comes from
  undici's `Accept-Encoding`.
- **Volumes.** A first backfill of the 119th is 659 + 244 details + 2 menus + 2 crosswalk files, about
  907 requests or roughly 7.6 minutes. A daily incremental run is 2 conditional menus + 0–28 details +
  2 crosswalk files. The weekly full pass is 244 (today) to about 650 (end of a session) requests, 2–5.5
  minutes.
- **GitHub Pages** (`unitedstates.github.io`): one 1.4 MB request per invocation. The host must be
  registered in M1-03's defaults (request R1). Otherwise the unknown-host policy applies (1 req/s, a
  `warn` per host) with a 30 s timeout, which is too short for 1.4 MB on a slow link.

### Retries

The M1-03 client owns them: 4 attempts, full-jitter backoff, `Retry-After` honoured, 30 s per-attempt
timeout. This card adds no retry loop. Its only retry policy is structural:

- a failed or not-published vote is retried by the next run, because `foldWatermark` holds the watermark at
  that vote's date
- M1-04's `processItem` breaker: 5 consecutive transport failures (`SourceUnavailableError`) stop the
  session run instead of hammering an unhealthy host for 900 votes

## 7. Configuration

**Environment.** Only what M1-03's `loadEnv()` already provides: `DATABASE_URL` (the pg client) and
`LOG_LEVEL`. senate.gov and GitHub Pages need **no API key**.

**CLI flags.** They belong to M1-04's `ingest federal` command; this card defines only how the Senate
step reads them:

| Flag | Default | Senate meaning |
|---|---|---|
| `--congress <n>` | M1-04's default (119) | `sessionsToIngest(congress, now)`; `ensureCongressSession` guarantees the federal session row |
| `--only votes` | all steps (M1-04 order: members → votes → bills) | runs House votes (M1-04), then crosswalk + Senate votes (this card) |
| `--since <date>` | `resolveSince`: last watermark − 1 day, per session scope | start of the re-fetch window, compared with Eastern vote dates; the menu still uses `If-Modified-Since`. A date before the session re-fetches every vote (the manual full re-fetch). |
| `--dry-run` | off | §4.7 |
| `--record-fixtures <dir>` | off | M1-03's recording decorator on the shared client (M1-04 owns the flag). This card's fixtures are recorded with the dev script instead (§8) |

**Constants** (`as const`, in code, not env; change them in a reviewed commit):

| Constant | Value | Why |
|---|---|---|
| `REFRESH_INTERVAL_DAYS` | 7 | weekly digest cadence; bounds how long a late correction can stay stale |
| one-day overlap | M1-04's `WATERMARK_OVERLAP_MS` | the CLAUDE.md ingestion rule; covers same-day `modify_date` corrections (28 of 40 same day) |
| `CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT` | 5 (M1-04) | outage detection without aborting on one bad record |
| session order | `sessionsToIngest(…)` reversed | newest (current) session first |
| `US_EASTERN_TIME_ZONE` | `'America/New_York'` (M1-04) | senate.gov prints Eastern wall time without a zone |
| `CROSSWALK_IDENTIFIER_SCHEMES` | 7 schemes | the acceptance criterion's six plus `wikipedia` (brief) |
| Host policy `www.senate.gov` | 2 req/s, burst 2 (M1-03 default) | no published limit; be polite |
| Host policy `unitedstates.github.io` | 2 req/s, burst 2, 60 s timeout (request R1) | 1.4 MB file |

**Tracked state** is M1-04's `TRACKED_STATE_CODE` (`'IN'`), the same constant its members and House
votes steps use.

## 8. Test plan

### Fixtures to record

These are recorded with `senate-gov/record-senate-fixtures.ts`. That dev script builds
`createHttpClient({ fetch: recordingFetch({ directory, trim }) })` and fetches a fixed `as const` URL list.
It uses the M1-03 fixture format and naming (`${slug}.${hash}.json`), so tests replay by URL with
`replayFetch`. **Trimming** removes whole `<vote>…</vote>` blocks from menus and whole
`<senator …>…</senator>` blocks from cvc, and filters the JSON array for congress-legislators. Kept
blocks are byte-identical to the source; nothing is fabricated. Details are **not** trimmed: the tally
invariant needs all 100 members, and they are 28–87 KB each.

| Fixture (URL basename) | Kept / why |
|---|---|
| `vote_menu_119_2.xml` | trimmed to exactly the 8 votes whose details are recorded below: 00009 (`14-Jan`), 00050, 00073, 00225 (en bloc, 74 matters), 00228, 00241, 00242 (mixed `<question>`), 00244. This gives padded numbers, mixed content, en bloc, and a year from `congress_year`. The ingest tests do full passes over it, so every listed vote needs a detail fixture. |
| `vote_menu_119_1.xml` + `vote_119_1_00015.xml` | menu trimmed to 00015 only, plus its detail: the Hegseth confirmation, VP tie-break on a **nomination**. Session 1 of the 119th also runs in every ingest test, and without this fixture replay would throw `HttpFixtureMissingError`. |
| `vote_menu_116_2.xml` | trimmed to 00001 and 00288–00292: **year rollover** (`30-Dec` 2020 → `01-Jan` 2021), and a number gap if one falls in range. Unit tests only, so details are not needed. |
| `vote_119_2_00244.xml` | **both Indiana senators** (Young S391 Nay, Banks S429 Nay); H.Con.Res. 89 → bill via document; `absent` 1, `present` empty; `vote_date` `September 24, 2026,  01:45 PM` |
| `vote_119_2_00241.xml` | **nomination** PN999-1 (number with a `-1` part) → `bill_id` null; `absent` 3 |
| `vote_119_2_00242.xml` | **amendment**: `document_number` empty, bill `S. 4668` in `amendment_to_document_number`; unpadded `vote_number` |
| `vote_119_2_00225.xml` | **en bloc**: 74 `<document>` + 74 `<amendment>`; all 74 in `documents`, in file order |
| `vote_119_2_00009.xml` | **tie_breaker** populated (VP, Yea), 50-50, "Point of Order Well Taken" → passed true; S.J.Res. 98 |
| `vote_119_2_00073.xml` | cloture **rejected 53-47** (3/5) → passed false; bill via amendment target `S. 1383` |
| `vote_119_2_00050.xml` | one `Present` and one `Not Voting` (tallies 1/1); `modify_date` four months after `vote_date`; `H.R. 6644` via amendment target |
| `vote_119_2_00228.xml` | "On Passage of the Bill" `H.R. 6500` → motion `passage`, House-origin partial bill |
| `vote_116_2_00292.xml` | veto override, 2/3, "Veto Overridden", `January 1, 2021` (matches the rollover menu) |
| `vote_116_2_00033.xml` | impeachment: `Guilty` / `Not Guilty` vote casts, "Guilty or Not Guilty" → motion `other`, result "Not Guilty" → passed false |
| `vote_119_2_00999.xml` | **301** → `roll-call-vote-not-available.htm` (recorded bodiless per M1-03) |
| `vote_menu_120_1.xml`, `vote_menu_120_2.xml` | **302** → `file_not_found.htm` (menus that do not exist yet): the `menu-not-found` path, end to end, with `congress: 120` |
| `roll-call-vote-not-available.htm` | the real 200 `text/html` redirect target, served in place of a detail URL to prove HTML is never parsed |
| `cvc_member_data.xml` | trimmed to S391 (Young), S429 (Banks), S428 (Alsobrooks, untracked), S440 (Armstrong) |
| `legislators-current.json` (crosswalk/fixtures) | the 11 Indiana members + Alsobrooks + Armstrong |

A menu 304 cannot be a fixture, because M1-03 keys fixtures by method + URL. The 304 path uses an
injected fetch that returns `new Response(null, { status: 304, headers: { 'last-modified': … } })` for the
menu URL and delegates everything else to `replayFetch`. Integration tests pin `clock.now` and use a
`sleep` that resolves immediately (M1-03 §4).

### Acceptance criteria → tests

| Acceptance criterion | Tests |
|---|---|
| **Crosswalk loads `lis`, `bioguide`, `govtrack`, `opensecrets`, `fec`, `wikidata` for current senators; Young = S391 and Banks = S429 resolve** | `crosswalk/map-legislator-identifiers.test.ts` (fixtures, pure). Young → `{bioguide Y000064, lis S391, govtrack '412428', opensecrets N00030670, fec S6IN00191, wikidata Q25483, wikipedia 'Todd Young'}`. Banks → `{B001299, S429, '412702', N00037185, S4IN00196, Q16146788, 'Jim Banks'}`. A House member (Carson C001072) gets no `lis`. A legislator in neither file → `legislatorsWithoutSourceRecord`. A cvc/congress-legislators lis disagreement (constructed input) → cvc wins and is reported. `chooseFecCandidateId` table: sen/rep letter match, no match → last, empty → null. `plan-identifier-writes.test.ts`: insert, value change → write, unchanged, `(scheme, value)` held by another legislator → conflict and not written; never plans a delete. `legislator-crosswalk.integration.test.ts` (replay): with Young, Banks and Carson inserted as `congress_gov` legislators, the run writes the expected rows. `loadLisLegislatorIds` returns S391 → Young and S429 → Banks. A second run writes 0 rows (`unchanged` = all). A pre-existing `lis S391` on another legislator is counted `failed` and left untouched. There is one `ingest_runs` row `federal:identifiers`. |
| **Menu parsing: missing year, padded vs unpadded numbers, mixed-content `<question>`** | M1-04's `calendar.test.ts` gains `sessionYear` vectors 116/2 → 2020 and 101/1 → 1989. `menu-dates.test.ts`: `parseVoteNumber('00244') === parseVoteNumber('244') === 244`; `'0'` → RangeError. `assignMenuVoteDates`: rollover on a month drop, no rollover within a year, `29-Feb` in 2025 → Err, `31-Apr` → Err, unknown `Sept` → Err. `senate-question.test.ts`: plain string, `{ '#text', measure }` → `'On the Amendment S.Amdt. 6776'`, measure-only, whitespace collapse (the menu's `'On the Concurrent Resolution\n         '`). `map-vote-menu.test.ts` (both menu fixtures through `parseXml` + `voteMenuDocumentSchema`, as `getXml` does): 00244 → `{ voteNumber 244, votedOn '2026-09-24' }`; 00242 → question `'On the Amendment S.Amdt. 6776'`; 00225 → `isEnBloc`, 74 matters, first `PN961-1`; 116-2 00291 → `'2021-01-01'` and 00290 → `'2020-12-30'`; entries ascending; mismatched `congress_year` (edited inline, a unit test of the invariant) → `congress-year-mismatch`; `votes: ''` → 0 entries. |
| **Detail parsing: `vote_date` Eastern, nominations, amendments, en bloc, `tie_breaker`** | `federal/eastern-time.test.ts` (M1-04's file; this card adds the vectors): every row of the §3.3 table, including the DST gap (07:30Z, not 06:30Z) and overlap. Host independence: the file sets `process.env.TZ = 'Asia/Kolkata'` in `beforeAll` (restored in `afterAll`) and asserts identical instants. `easternCalendarDate` around midnight UTC (2026-09-25T03:30Z → '2026-09-24'). `senate-timestamp.test.ts`: `September 24, 2026,  01:45 PM` → `2026-09-24` / 17:45Z; 12:05 AM → 00:05; 12:30 PM → 12:30; one space and two spaces both accepted; `February 30` / `13:00 PM` / `Sept` → typed Err. `map-roll-call-vote.test.ts` (each detail fixture): 244 → the whole §3.6 column table, 100 positions, Young and Banks `no`/`Nay`/`Republican`, both resolved with an injected lis map, 98 untracked, 0 unresolved; 241 → `document_type 'PN'`, `document_number '999-1'`, `billLink` null, motion `nomination`; 242 → `amendment_number 'S.Amdt. 6776'`, `document_number` null, `billLink { key 119-s-4668, via 'amendment-target', title 'S. 4668' }`; 225 → `documents.length === 74`, `documents[0]` = the first `<document>` (PN730-11), `billLink` null; 00009 → `tieBreaker { byWhom 'Vice President of the United States', option 'yes' }`, counts 50/50, passed true; 00073 → passed false at 53-47; 00050 → present 1 / not voting 1 and `source_updated_at` 2026-07-21T20:46Z; 116-2 00033 → `Guilty` → `yes` and tallies hold (M1-04's `VOTE_CAST_OPTIONS` plus the two entries); 116-2 00292 → passed true, majority '2/3'. Invariants, each with a one-field inline edit of a parsed fixture: identity mismatch, duplicate member, unknown `vote_cast`, tally mismatch, `S.` with number `12a`. Unknown `vote_result` → `passed` null, `outcomeRecognized` false. `vote-classification.test.ts`: the 13 observed 119-2 questions and historical ones → kinds; every `vote_result` in the research inventory → passed (including 'Veto Sustained' → false, 'Decision of the Chair Sustained' → true). |
| **Votes link to a `bills` row when the document is a bill; otherwise `bill_id` null and nothing dropped** | `senate-bill-reference.test.ts`: all 8 bill types, and `PN` / `S.Amdt.` / `Treaty Doc.` / `''` → null; amendment targets `'S. 4668'`, `'H.R. 6644'`, `''`, `'PN1012'`. `findBillTypeBySenateDocumentType` for all 8 `BILL_TYPES[].display` values; key formatting itself is tested by M1-04's `bill-types.test.ts`. The partial-bill ensure integration test is M1-04's loader test, and this card requires these cases: absent → created with `detail_fetched_at` null and source `congress_gov`; second call → same id, `wasCreated` false; **a hydrated row (title and `detail_fetched_at` set by a direct insert) is never modified** (every column deep-equal before and after). `load-senate-vote.integration.test.ts`: 244 → `bill_id` = the partial row for `119-hconres-89`; 241 → `bill_id` null, vote and 100 positions stored; 225 → `bill_id` null, `documents` has 74 entries; 242 → linked to `119-s-4668`. |
| **Incremental: `If-Modified-Since`, new numbers fetched, periodic full re-fetch compares `content_sha256`** | `plan-vote-fetches.test.ts` (pure): new − known; since window on menu dates; 304 → window from known only; full pass → all; ascending and deduplicated (a new vote inside the window is listed once, as `new`); `knownMissingFromMenu`; full-pass + null menu → throws. `content-hash.test.ts`: key order does not matter, array order does; a jsonb-shaped round trip (parse/stringify with shuffled keys) keeps the hash; non-JSON → TypeError. `senate-votes-step.integration.test.ts` (replay + request log): **(a)** the first run is a full pass: every menu vote is fetched with no `If-Modified-Since`, the row has `since` null and `watermark` = the fixture's `Last-Modified`. **(b)** Second run, menu 304: the recorded request shows `If-Modified-Since` = watermark; only votes dated ≥ watermark − 1 day are fetched; all `unchanged`; `votes.updated_at` and position ids are untouched. **(c)** New vote: the first run is served a menu with 00244 trimmed out, the second the fixture menu, so the second run fetches 00244 as `new` (plus the window) and nothing else. **(d)** Full pass: `clock.now` + 7 days → every vote is re-fetched; with one stored `content_sha256` altered in the database, exactly that vote is `updated`, and it keeps its `id`. **(e)** `explicitSince` 2025-01-01 → both sessions re-fetch every known vote (8 + 1), hash-compared. The rows get a non-null `since`, so the weekly schedule is unaffected. Without it, session 1 (not current) stays incremental after its first run. **(e′)** `congress: 120`, with `clock.now` pinned to 2028-02-01 so that `sessionsToIngest` yields [1, 2] (`ensureCongressSession` creates the 120 row) → both menus replay their recorded 302s, both session `StepReport`s are `succeeded` with zero counts, and there are two zero-count rows. **(f)** One listed detail served the recorded 301 → `skipped` 1 (`not-published`), vote absent, watermark **held** at that vote's date (Eastern midnight); the next run sends that as `If-Modified-Since` and retries it. The same holds for a detail that fails with 500 ×4 (`failed` 1). **(g)** `dryRun` → the row count of every table is unchanged. |
| **Redirect-to-HTML is not-found, never parsed** | `senate-gov-client.test.ts` (replay): detail 00999 (301) → `{ kind: 'not-found', location: '…/roll-call-vote-not-available.htm' }`; menu 120-1 (302) → `not-found`. The schema passed to `getXml` is wrapped in a spy that fails the test if it is invoked. The recorded 200 `text/html` page served for a detail URL → `HttpMissError` (`unexpected-content`), with the spy never invoked. |
| **`just check` green; parsers unit-tested on recorded XML fixtures** | Every parser test above reads fixtures from `senate-gov/fixtures/` and `crosswalk/fixtures/` (no inline XML except one-field invariant edits of parsed fixtures). Integration files use `useTestDatabase()` from `@just-us/db/testing` and fail fast without `TEST_DATABASE_URL`. The implementer runs `just check`; the tester re-runs it. |

Milestone-plan criteria for this card:

- **"All Indiana senator positions resolve"**: `senate-votes-step.integration.test.ts` asserts that
  every vote loaded from the fixtures has non-null `legislator_id` for S391 and S429, and that
  `counts.unresolved === 0`.
- **"Votes without bills load"**: covered by 241 and 225.
- **"Incremental run only fetches new/modified votes"**: covered by (b), (c) and (d).

Also covered:

- `relink-senate-positions.integration.test.ts`: positions loaded with an empty lis map are null; after
  the lis identifiers are inserted, relink sets exactly those rows; changing an identifier moves them;
  a second relink returns 0.
- `NoTrackedMembersError` (no `lis` identifiers): each session `StepReport` is `failed`, and no detail
  request is made (the request log is empty after the crosswalk).
- The breaker: every detail returns 500 through a fake fetch (each vote ends in `HttpRetryExhaustedError`
  under a no-op sleep). After exactly 5 votes, `SourceUnavailableError` fails the session `StepReport`
  and its row. The other session still runs.
- M1-04's run-store integration test gains `lastSuccessfulFullPass`: it ignores `running`, `failed` and
  non-null-`since` rows.
- M1-04's `vote-option.test.ts` gains `Guilty` → `yes` and `Not Guilty` → `no`.

## 9. Alternatives considered

**Positions and people**

- **Store only Indiana's two positions per vote.** Rejected.
  - It saves about 88k small rows per Congress, which is irrelevant at Postgres scale.
  - It loses party breakdowns and full roll calls for vote pages (the SEO engine).
  - It loses the tally invariant, the only automatic check that array forcing and option mapping are
    right on every vote.

  M1-04 made the opposite choice for House votes, so that every null is a failure. Open question 3
  asks for one rule across both chambers.
- **Create `legislators` rows for all 100 senators** so every position resolves. Rejected: it creates
  people outside the Indiana MVP, who would then need slugs, pages and terms. `untracked` versus
  `unresolved` gives QA the distinction it needs without that.
- **Vice President's tie-break as a `vote_positions` row** (`voter_key 'VP'`). Rejected: the VP is not a
  senator and has no LIS id, and the row would break `#yes === yeas`. **Dedicated columns** are deferred;
  see open question 2. `passed` is correct either way, because it comes from `vote_result`.
- **`voter_name` = `"Todd Young"` instead of `member_full` `"Young (R-IN)"`.** Rejected: `member_full` is
  the Senate's own label, it disambiguates same-surname senators, and it keeps the state visible for QA
  on unresolved rows. Resolved rows display `legislators.display_name` anyway.
- **Tracked states derived from the seeded `districts` rows.** This card's first draft did that.
  Rejected: M1-04 already exports `TRACKED_STATE_CODE`, and one constant for every federal step beats a
  query that could disagree with it.

**Hashing, watermarks and refresh**

- **`content_sha256` = `meta.bodySha256`** (bytes). Rejected: a formatting-only regeneration (every
  119-2 file on 2026-08-24) would look like 244 changes, and the hash could not be recomputed from `raw`.
  The canonical-JSON hash costs about 15 lines.
- **Put a mapper version into the hash**, so a mapper change forces rewrites on the next full pass.
  Rejected: it muddies "hash of the source document" and depends on someone remembering to bump a
  constant. Re-mapping from `raw` belongs to a later card.
- **`modify_date` as the watermark or change filter.** Rejected (§4.6): it lags by up to months, and
  there is no server-side filter on it.
- **Conditional requests for details** (`If-Modified-Since` per file). Rejected: detail `Last-Modified`
  reflects bulk regeneration, not content (research gap 5), so a 304 would not prove the content is
  unchanged.
- **Refresh "every Nth run", or only with a `--refresh` flag.** Rejected: every-Nth depends on how often
  the scheduler runs, and flag-only depends on a scheduler that does not exist until M5. The design uses
  a time-based automatic pass instead: 7 days, found through `ingest_runs.since is null`, which needs no
  new state. A dedicated `--refresh` flag was drafted and dropped. `--since <date before the session>`
  already re-fetches and hash-compares everything, so there is no new CLI surface to coordinate with
  M1-04.
- **Skip the since-window on a menu 304.** Rejected: senate.gov edits details (`modify_date`) without
  necessarily touching the menu, so the window re-reads recent votes from `votes`.
- **One `ingest_runs` row for the whole Congress.** Rejected: schema.md already names the per-session
  scope `senate:votes:119-2`, and each session has its own menu and therefore its own `Last-Modified`.

**Writes**

- **`upsertBySourceKey` for partial bills.** Rejected: it overwrites every column on conflict, so a
  vote would clobber a bill M1-04 had hydrated. The shared `ensurePartialBill` contract (§3.10) is
  insert-if-absent instead. Promoting it to a `packages/db` primitive (`insertIfAbsentBySourceKey`) is
  reasonable if M1-06 needs it too; it is not done speculatively.
- **Leave `bill_id` null unless the bill already exists** (the literal acceptance criterion). Rejected
  under the product rule (§4.4): the vote would be unlinkable, and M1-04 would never hydrate the bill.
- **`replaceChildSet` for `legislator_identifiers`.** Not possible: the table has no `id`, and
  `ChildTable` requires one. It would also be wrong: replacing a legislator's identifier set would delete
  schemes other sources own (`openstates`, `iga`). The crosswalk plans inserts and updates for its own
  schemes and never deletes.
- **A schema delta to allow several FEC ids** (primary key `(legislator_id, scheme, value)`). Rejected:
  FEC ids are not used in the MVP, so the design keeps the id for the office the person holds now
  (`chooseFecCandidateId`).

**Parsing, time and fetching**

- **Senate-local copies of the Eastern-time, calendar, bill-type, party and vote-option helpers**
  (this design's first draft, written before M1-04's §3 existed). Rejected: two `bills.slug` formatters
  can break the unique constraint, and two DST rules produce two instants for one timestamp. This card
  imports M1-04's modules and fixes the one rule that differs (§3.3).
- **`Temporal` polyfill, date-fns-tz or luxon.** Rejected: there is one zone, the `Intl` algorithm is
  about 30 lines, and it is verified at both DST edges. Node 24.21 has no native `Temporal`.
- **A fixed offset by month** (EST November–March). Rejected: it is wrong on transition days, and the
  Senate has voted past midnight during vote-a-ramas.
- **fast-xml-parser `preserveOrder: true`** to keep mixed-content order. Rejected: it changes the shape
  of every element for one field whose order is fixed (`<measure>` last, 53 of 53).
- **`question` = `vote_question_text`** ("On the Cloture Motion S.Amdt. 4308 to H.R. 6644 …").
  Rejected: schema.md's examples use the short form, `motion_kind` classifies the short form, and the
  document parts already have their own columns. The long form stays in `raw`.
- **Warn and load on a tally mismatch.** Rejected: a record that is internally inconsistent about who
  voted how must not reach a digest. The vote fails loudly and is retried; the research observed exact
  equality in every sample.
- **Run the crosswalk inside M1-04's members step.** Rejected as the only place: positions must be
  resolved against identifiers refreshed just before. `runLegislatorCrosswalk` is still exported, so
  M1-04 may also call it after members.
- **Fetch details concurrently.** Rejected: nothing gained under a 2 req/s bucket, and it would lose
  sequential per-vote failure accounting.

## 10. Open questions for Dakota

1. **Partial bills for every bill the Senate votes on.** The acceptance criterion says to link "when the
   document is a bill we track". The brief's product rule says to create a partial `bills` row for any
   bill-type document. That is at most about 54 per session, and roughly 270 extra hydration requests
   for M1-04. Can you confirm, and should the criterion be reworded to "every bill-type document links to
   `bills` (partial row if needed)"?
2. **Vice President tie-breaks.** They are parsed and kept in `raw`, and `passed` is correct (vote
   119-2-00009). Should the design add `tie_breaker_by` / `tie_breaker_option` columns now, as an additive
   migration, or wait for M2 or M4? The design's default is to wait.
3. **One positions rule for both chambers.** This design stores all 100 senators: that gives party
   context, full roll-call pages, and a tally self-check on every vote. M1-04 recommends Indiana-only
   (its open question 2). Which rule do you want for both? The recommendation is all, for votes. Either
   choice is a one-line filter in each mapper.

## 11. Requests to M1-03 and coordination with M1-04

**Requests to M1-03** (its design is provisional; nothing here adds a parallel mechanism):

- **R1: register `unitedstates.github.io`.** Add it to `KNOWN_HOSTS` / `DEFAULT_HOST_POLICIES` as
  `{ rateLimit: perSecond(2, 2), timeoutMs: 60_000, logQueryString: true }`.
  `legislators-current.json` is 1.4 MB. The one per-process client is built by M1-04's command, so a step
  cannot register hosts itself, and the unknown-host fallback (1 req/s, 30 s, a `warn`) is the wrong
  policy.
- **R2: confirm the public surface this design imports from `@just-us/shared`.** That surface is
  `HttpClient`, `HttpResponseMeta`, `HttpMissError`, `JustUsError`, `Result` / `ok` / `err`, `Clock`,
  `recordingFetch` / `replayFetch` and `createLogger`. Two specific points:
  - `HttpMissError` is constructible from an `HttpMiss`, as in M1-03 §4(b).
  - `XmlParseOptions.arrayPaths` matches nested paths (`vote_summary.votes.vote.en_bloc.matter`) and
    elements that carry attributes (`senators.senator`).

  Both were verified with fast-xml-parser 5.11.1 during this design. The §4(b) example omits
  `roll_call_vote.amendment`, which M1-05 passes itself, so no change is needed.
- No other gaps. `If-Modified-Since` / 304, `redirect: 'manual'` → `not-found` with `location`, and the
  captured `last-modified` and `date` headers are all present. A 304 is tested with an injected fetch,
  because fixture keys exclude conditional headers.

**Coordination with M1-04.** Names below are from M1-04's complete design, read on 2026-09-27.

- **C1: wiring.** The votes step (`FEDERAL_STEP_ORDER`: members → votes → bills) calls
  `runSenateVotesStep(createSenateVotesDependencies({ db, http, federal, dryRun }), options)` after
  `runHouseVotesStep`, and adds the returned `StepReport`s to `FederalIngestReport.steps`. Exit codes then
  work unchanged (1 = step failed, 3 = item failures). **No new CLI flag.** The Senate step reads
  `congress`, `explicitSince` and `dryRun` from `FederalIngestOptions`.
- **C2: six small additions to M1-04 modules.** No parallel mechanisms:
  1. `federal/eastern-time.ts`: `easternWallTimeToInstant` must implement §3.3's `compatible` rule.
     "Re-check once" maps 02:30 on 2026-03-08 to 06:30Z (01:30 EST) instead of 07:30Z (03:30 EDT),
     verified during this design. Add the §3.3 vectors to its DST tests.
  2. `federal/mappers/vote-option.ts`: add `Guilty: 'yes'` and `'Not Guilty': 'no'` (Senate impeachment
     trials, verified live).
  3. `runs/ingest-run-store.ts`: add `lastSuccessfulFullPass(source, scope)`, the `started_at` of the
     latest `succeeded` row with `since is null` (database and dry-run stores).
  4. `runs/item-results.ts`: add `'not-published'` to `SKIP_REASONS`.
  5. `errors.ts`: widen `SourceDataError`'s `source` / `entity` unions with the senate.gov values (§5).
     No new codes or classes.
  6. `federal/store/vote-loader.ts`: extract the select-then-insert partial-bill step (M1-04 §4.5 step
     4.1) as `ensurePartialBill(tx, { key, sessionId, title, officialTitle })` (§3.10). The House passes
     its display identifier as the title, and the Senate passes the document title.

  Used unchanged:
  - `BILL_TYPES`, `BillKey`, `billSourceId`, `billSlug`, `billDisplayIdentifier`
  - `CongressSession`, `sessionYear`, `sessionsToIngest`
  - `normalizePartyName`, `BIOGUIDE_ID_PATTERN`, `TRACKED_STATE_CODE`
  - `FederalReader.legislatorIdsByBioguide`, `FederalWriter.ensureCongressSession`
  - `IngestRunStore` (database and dry-run), `resolveSince`, `foldWatermark`
  - `processItem`, `classifyItemError`, `tallyCounts`, `StepReport`
  - `NoTrackedMembersError`, `SourceUnavailableError`, and the advisory lock

  This card's own new shared-looking files are `votes/motion-kind.ts` and `runs/content-hash.ts`. They
  are new because M1-04 leaves `motion_kind` null and does not hash.
- **C3: M1-04's R1 to M1-02** (export `upsertReferenceRows` as `upsertByNaturalKey`) is also this card's
  identifier write path (§3.10). If it is declined, both cards hand-write the same
  `on conflict (legislator_id, scheme) do update … where value is distinct` statement, so it should
  live in one place.
- **C4: legislator key.** Federal members are `legislators(source 'congress_gov', source_id bioguideId)`;
  the crosswalk reads them through `legislatorIdsByBioguide`. M1-04's member loader also writes the
  `bioguide` identifier with the same value, so the crosswalk plan counts it `unchanged`. M1-04's
  members-step test already checks that a seeded `lis` identifier survives.
- **C5: ingest_runs.** Senate scopes are `senate:votes:{c}-{s}` and `federal:identifiers` with source
  `senate_gov`. M1-04's are `federal:*` with source `congress_gov`, so `(source, scope)` never collides
  (M1-04 §3.1 says the same). The Senate step abandons its own stale rows.
- **C6: positions rule.** Open question 3 is M1-04's open question 2 applied to the Senate. Dakota's
  answer should set one rule for both chambers.
- **C7: QA (M1-08).** Senate positions with `legislator_id` null are expected for untracked states. The
  defects are `counts.unresolved` in the session rows (tracked-state voters with no `lis` match), also
  recognisable as null-linked rows whose `voter_name` ends in a tracked state, such as `-IN)`.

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

---

## Addendum (orchestrator, 2026-09-28): vanished votes are marked, not warned about

The M1-10 design's §4.9 bullet for this card ("keep `knownMissingFromMenu` as it is … not marked") contradicted
the soft-delete convention and is superseded. On a full pass (weekly, `refresh`, or first run) any previously
loaded vote absent from a complete 200 menu is marked `removed_at` via `markRowsRemoved` scoped to
(`senate_gov`, session, `congress_session`), with every menu entry (secret-session entries included) as keep-keys;
incremental runs never mark; a redirecting menu marks nothing; reappearing votes are restored. Positions are not
touched and are hidden through the removed parent. Known hazard: an empty-but-valid menu would mark the whole
session until the next good menu restores it; M1-08's QA report surfaces `removed` counts per run.
