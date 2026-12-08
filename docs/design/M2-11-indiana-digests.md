# M2-11 design — Indiana digests ingestion (v0.1 — 2026-11-15)

Status: **proposal, awaiting Gate 1.** Inputs: the card (three acceptance criteria), `docs/research/indiana-lsa-digests.md`
(M2-01), `docs/design/schema.md` (Summaries), `docs/design/M1-06-open-states.md`, `docs/plan/milestone-2.md`, CLAUDE.md
("official text only at launch"), and `main` at `babce20`: `packages/ingest/src/indiana/**` (DTOs, records, bulk reader
and assembler, `map/map-bill.ts`, `load/load-bill-bundle.ts`, `command/bills-step.ts`), the CRS precedent
(`federal/mappers/crs-summary-mapper.ts`, `federal/store/crs-summary-loader.ts`), `packages/db` (schema, enums,
`replaceChildSet`), and `packages/ingest/src/qa/**`. Read-only queries against the dev database (`justus`) and the
production stand-in (`justus_production`); no network call was made.

## 1. Context and scope

### 1.1 What this card delivers

The Legislative Services Agency (LSA) digest of each Indiana bill, stored in `summaries` as official text so the bill
page (M2-07) can show it. M2-01 settled the source: Open States already returns the digest as `abstracts[]` with
`note: "Digest"`, one per bill, copied by its scraper from IGA's `latestVersion.digest`. Our ingest already requests
it (`include=abstracts`), parses it (`dtos.ts:172`), reads the bulk `bill_abstracts.csv`, and keeps it in `bills.raw`,
but no mapper stores it. This card adds that mapping and storage. There is **no new fetch, no PDF step and no new
dependency.**

Verified facts this design rests on (dev database and production stand-in, 2026-11-15, read from `bills.raw`):

| Fact | Value |
|---|---|
| Indiana 2026 bills | 935 (HB 452, SB 290, HR 55, SR 70, HCR 25, SCR 26, HJR 4, SJR 13), all hydrated, all with ≥ 1 live version |
| Bills whose raw carries a real digest | 871 |
| Literal `"None"` | 62 (HB 25, SB 37); **every one is titled `Vehicle Bill.`**: placeholder bills with no content, so no digest is expected |
| No abstract row | 2 (HR 15, HR 50) |
| Abstracts per bill | at most 1; `note` is always `Digest` |
| Length | 4 (`None`) to 9,893 characters; leading/trailing whitespace: none; embedded newline in 6, all line wraps (HB 1273 breaks mid-sentence: `would⏎have`) |
| Markdown or HTML specials (`* _ \` < > [ ] #`) | none today |
| Existing `summaries` | 1,386 `crs` rows (1,383 current), `auto_approved`, `model`/`prompt_version` null; no duplicate (version, generator, hash) among model-less rows |

### 1.2 The model of a digest

**One official digest per bill, attached to the bill's latest live version.** The source gives only the latest
version's digest (research §2.2), so we do not pretend to per-version history we do not have. Invariant maintained
by the loader and checked by QA: **at most one current `lsa` row per bill, and it sits on the bill's latest live
version.** When the bill gains a version or its digest text changes, a new row is written on the latest version with
`supersedes_id` pointing at the previous current row, which becomes non-current. Rows are never updated in content
and never deleted (`summaries` is append-only by design: "rows are immutable").

### 1.3 Acceptance criteria

- **AC1** Every 2026 Indiana bill with a published digest has a current summary row.
- **AC2** QA gains a digest-coverage check.
- **AC3** No generated text anywhere in the pipeline.

### 1.4 Non-goals

- Per-version digests, the `Effective:` and `Citations Affected:` lines, and the 62 vehicle bills: only the PDFs or
  the keyed IGA API carry them (research §4); a later card if wanted.
- Rendering. M2-05/M2-07 read the row; §3.6 states the reader rule they should use.
- Any LLM path, review queue or neutrality evaluation (CLAUDE.md: official text only at launch).
- Federal CRS behaviour: unchanged apart from moving one private helper (§2).
- The bulk zip's entry-name case drift: **already handled and tested.** `findTableEntry`
  (`bulk/read-bulk-csv-archive.ts`) tries the README's spelling, lower case and upper case;
  `read-bulk-csv-archive.test.ts` ("finds lower-case entry names too") and the acceptance test on the real upper-case
  2026 export cover it. No change; §8 adds one assertion that the abstracts table is found under `IN/2026/`.

## 2. Module layout

Layering as in M1-06: record (adapter-neutral) → pure mapper → loader inside `loadBillBundle` → bills step tally → QA.

**`packages/db`**
- `drizzle/0003_summary_generator_lsa.sql` — new: adds `lsa` to `summary_generator`; adds `summaries_official_idx` (§3.1).
- `src/schema/enums.ts` — `SUMMARY_GENERATORS` gains `'lsa'`.
- `src/schema/summaries.ts` — the new index; JSDoc of `generator` lists `lsa`.

**`packages/ingest/src/common`**
- `markdown-text.ts` — new: `escapeMarkdownText(text)`, moved verbatim from the private `escapeText` of
  `federal/mappers/crs-summary-mapper.ts` (which then imports it; CRS output unchanged).

**`packages/ingest/src/indiana`**
- `records/bill-record.ts` — `OpenStatesAbstractRecord`; `OpenStatesBillRecord.abstracts` (null = not provided).
- `records/api-bill-record.ts` — maps `bill.abstracts` (always an array from the API).
- `bulk/assemble-bulk-bill-records.ts` — `abstracts`: null when the archive has no `bill_abstracts.csv`, else the
  bill's rows (empty when it has none).
- `map/map-digest.ts` — new, pure: abstracts + title → `IndianaDigestDraft` (normalisation, `"None"`, headline, hash).
- `map/map-bill.ts` — `BillBundle.digest` from `mapDigest`; digest issues join `issues`.
- `map/mapping-issues.ts` — two issue kinds: `digest-ambiguous`, `abstract-not-digest`.
- `load/reconcile-indiana-digest.ts` — new: the summaries writer for one bill, called inside the bill transaction.
- `load/load-bill-bundle.ts` — calls it after the version set; `BillLoadOutcome.digest`.
- `command/indiana-report.ts`, `command/bills-step.ts` — digest counts in `IndianaBillsRunCounts` and the CLI report.

**`packages/ingest/src/qa`**
- `sections/digests.ts` — new: `readIndianaDigestCoverage`.
- `qa-report.ts`, `collect-qa-report.ts`, `evaluate-qa-checks.ts`, `qa-thresholds.ts`, `render-qa-report.ts` — two
  checks: `indiana-digest-coverage`, `summaries-official-only`.

**`docs/design/schema.md`** (orchestrator applies on approval; this agent writes only this file) — §3.1.

## 3. Public interfaces

### 3.1 Schema changes

**Generator.** Extend the enum with `lsa` (decision requested in §10 Q1; recommended). Parallel to `crs`: the
generator names *who wrote the text*, and an LSA digest is neither a model's nor our staff's.

`packages/db/src/schema/enums.ts`:

```ts
export const SUMMARY_GENERATORS = ['llm', 'crs', 'lsa', 'human'] as const;
```

**Official-text identity index.** Today the cache index `(bill_version_id, model, prompt_version, input_sha256)`
does not constrain official rows (both nullable columns are null, and nulls are distinct), so the "one row per
(version, text)" rule of CRS and LSA lives only in loader code. Make it a constraint (no existing duplicates: checked
on both databases):

```ts
uniqueIndex('summaries_official_idx')
  .on(table.billVersionId, table.generator, table.inputSha256)
  .where(sql`${table.model} is null and ${table.billVersionId} is not null`),
```

Migration (`drizzle-kit generate` output, hand-checked):

```sql
-- 0003_summary_generator_lsa.sql
ALTER TYPE "public"."summary_generator" ADD VALUE 'lsa' BEFORE 'human';--> statement-breakpoint
CREATE UNIQUE INDEX "summaries_official_idx" ON "summaries" USING btree ("bill_version_id","generator","input_sha256") WHERE "summaries"."model" is null and "summaries"."bill_version_id" is not null;
```

`ADD VALUE` is legal inside the migrator's transaction (Postgres ≥ 12); the new value is not used in the same
transaction (the index predicate does not mention it), so a fresh database migrates in one pass. If drizzle-kit
emits `ADD VALUE 'lsa'` without `BEFORE`, either order is acceptable; the tuple order above is what TypeScript sees.
Enum values cannot be removed, so the migration has no down step (consistent with 0000–0002).

**schema.md edits** for the orchestrator:

```sql
create type summary_generator as enum ('llm', 'crs', 'lsa', 'human');
```

```sql
  generator        summary_generator not null,     -- llm | crs (Congressional Research Service text)
                                                   -- | lsa (Indiana Legislative Services Agency digest) | human
...
-- official text (crs, lsa): one row per (version, generator, text)
create unique index summaries_official_idx
  on summaries (bill_version_id, generator, input_sha256) where model is null and bill_version_id is not null;
```

and one sentence under the Summaries heading: "Indiana: at most one current `lsa` row per bill, on its latest live
version (M2-11); older digests stay as non-current rows linked by `supersedes_id`."

### 3.2 Record

```ts
// records/bill-record.ts
/** One element of Open States `abstracts[]` (API) or one `bill_abstracts.csv` row (bulk). */
export interface OpenStatesAbstractRecord {
  /** As received; may be the literal 'None' (the upstream scraper writes Python None as text). */
  readonly abstract: string;
  /** 'Digest' for Indiana; '' when absent. */
  readonly note: string;
}

export interface OpenStatesBillRecord {
  // ...existing fields...
  /**
   * null = the source did not provide abstracts (a bulk archive without bill_abstracts.csv): stored digests stay
   * untouched. [] = provided, and the bill has none.
   */
  readonly abstracts: readonly OpenStatesAbstractRecord[] | null;
}
```

### 3.3 Mapper

```ts
// map/map-digest.ts
/** `summaries.structured` of an `lsa` row. */
export interface IndianaDigestStructured {
  readonly source: 'openstates';
  readonly note: 'Digest';
}

/** Why a bill has no digest this run (counted, never stored). */
export const DIGEST_ABSENCE_REASONS = ['no-abstract', 'none-literal', 'blank'] as const;
export type DigestAbsenceReason = (typeof DIGEST_ABSENCE_REASONS)[number];

/** What the bill's abstracts say about its digest. */
export type IndianaDigestDraft =
  | {
      readonly kind: 'digest';
      /** The bill's short title, trimmed; else the digest's first sentence. */
      readonly headline: string;
      /** escapeMarkdownText(normalised digest). */
      readonly bodyMarkdown: string;
      readonly structured: IndianaDigestStructured;
      /** sha256 hex of `${DIGEST_HASH_PREFIX}\n${headline}\n${normalised digest}`. */
      readonly inputSha256: string;
    }
  | { readonly kind: 'absent'; readonly reason: DigestAbsenceReason }
  /** abstracts null, or two different digests: leave the stored digest as it is. */
  | { readonly kind: 'not-provided' };

export interface MappedDigest {
  readonly digest: IndianaDigestDraft;
  readonly issues: readonly MappingIssue[];
}

/** Versioned so a future change to normalisation produces new rows deliberately, not by accident. */
export const DIGEST_HASH_PREFIX = 'lsa-digest/v1' as const;
/** The upstream placeholder for a null digest (research §3.2). */
export const DIGEST_NONE_LITERAL = 'None' as const;
export const DIGEST_NOTE = 'Digest' as const;

/** Collapses every whitespace run (line wraps included) to one space and trims. Pure. */
export function normalizeDigestText(text: string): string;

/** Pure. See §4.1 for the rules. */
export function mapDigest(
  abstracts: readonly OpenStatesAbstractRecord[] | null,
  billTitle: string,
): MappedDigest;
```

`BillBundle` gains `readonly digest: IndianaDigestDraft;`.

### 3.4 Loader

```ts
// load/reconcile-indiana-digest.ts
export const INDIANA_DIGEST_OUTCOMES = [
  'inserted',     // first lsa row for the bill, now current
  'superseded',   // new row (text or latest version changed); the previous current row now non-current
  'restored',     // an earlier row with the same (latest version, hash) is current again; no insert
  'unchanged',    // the current row already matches
  'retired',      // source has no digest now; the current row is now non-current
  'absent',       // source has no digest and nothing was current
  'deferred',     // a digest, but the bill has no live version to attach it to
  'ceded',        // a non-lsa summary holds the version's current slot; the lsa row is stored non-current
  'not-provided', // abstracts not provided or ambiguous; nothing touched
] as const;
export type IndianaDigestOutcome = (typeof INDIANA_DIGEST_OUTCOMES)[number];

export interface ReconcileIndianaDigestInput {
  readonly billId: string;
  /** version source_key → bill_versions.id, from the version set just written (live versions only). */
  readonly versionIdsByKey: ReadonlyMap<string, string>;
  /** source_key of the incoming version with the highest sequence; null when the bill has none. */
  readonly latestVersionKey: string | null;
  readonly digest: IndianaDigestDraft;
}

/** Runs inside the bill's transaction, after its advisory lock and its version set. */
export function reconcileIndianaDigest(
  transaction: DatabaseExecutor,
  input: ReconcileIndianaDigestInput,
): Promise<IndianaDigestOutcome>;

/** Pure: the sourceKey with the highest `sequence`, or null for no versions. */
export function latestVersionKey(versions: readonly IndianaBillVersionRow[]): string | null;
```

`BillLoadOutcome` gains `readonly digest: IndianaDigestOutcome;`.

### 3.5 Run counts and QA

```ts
// command/indiana-report.ts — IndianaBillsRunCounts gains (always present, 0 when none):
readonly digestsInserted: number;
readonly digestsSuperseded: number;   // includes 'restored'
readonly digestsUnchanged: number;
readonly digestsRetired: number;
readonly digestsAbsent: number;       // 'absent'
readonly digestsUnattached: number;   // 'deferred' + 'ceded' + 'not-provided'

// qa/qa-report.ts
export interface QaDigestCoverage {
  readonly session: string;
  /** hb, sb, hjr, sjr. */
  readonly eligibleBills: number;
  readonly eligibleWithCurrentDigest: number;
  /** Eligible bills whose stored source payload has no real digest ('None', blank or no row). */
  readonly eligibleWithoutSourceDigest: number;
  /** Of those, titled 'Vehicle Bill.' (placeholders: no digest expected). */
  readonly vehicleBillsWithoutSourceDigest: number;
  /** hr, sr, hcr, scr: reported, not judged. */
  readonly resolutions: number;
  readonly resolutionsWithCurrentDigest: number;
  /** Any type: the source payload has a real digest but no current lsa row is on the latest live version. AC1. */
  readonly sourceDigestNotCurrent: number;
  /** Any type: more than one current lsa row. */
  readonly multipleCurrentDigests: number;
  /** First 25 identifiers per anomaly. */
  readonly examples: {
    readonly sourceDigestNotCurrent: readonly string[];
    readonly multipleCurrentDigests: readonly string[];
    readonly nonVehicleWithoutSourceDigest: readonly string[];
  };
}
export interface QaSummaryProvenance {
  /** generator not in (crs, lsa), or model / prompt_version not null. */
  readonly generatedRows: number;
  readonly byGenerator: Readonly<Record<string, number>>;
}
// QaReport gains: readonly digests: readonly QaDigestCoverage[]; readonly summaryProvenance: QaSummaryProvenance;
// QA_CHECK_IDS: 'indiana-digest-coverage' after 'indiana-sponsors-resolved'; 'summaries-official-only' last.
// QA_THRESHOLDS: indianaDigestCoverageMin: 0.85
```

Adding keys is a compatible JSON change, so `QA_REPORT_SCHEMA_VERSION` stays 1.

### 3.6 Reader rule (for M2-05, informational)

"The Indiana bill's digest" = the `summaries` row with `generator = 'lsa' and is_current` joined to a
`notRemoved(bill_versions)` row of the bill. With the invariant of §1.2 there is at most one. Label it "Digest of the
latest version (Legislative Services Agency)" and link the version; never show a non-current row.

## 4. Data flow

### 4.1 Mapping (pure, `mapDigest`)

1. `abstracts === null` → `not-provided`.
2. Keep elements whose `note.trim()` equals `Digest` (case-insensitive). Every other element adds an
   `abstract-not-digest` issue and is ignored (none exist today).
3. Normalise each kept text with `normalizeDigestText` (whitespace runs, including the 6 line wraps, → one space;
   trim). Characters are otherwise untouched: no Unicode normalisation, no quote straightening (official text is
   reproduced, not edited).
4. Drop texts that are `''` (`blank`) or exactly `None` (`none-literal`). Exact match only: a real digest that
   begins "None of …" is kept.
5. Distinct remaining texts: 0 → `absent` with the most specific reason (`none-literal` if one was `None`, `blank`
   if one was blank, else `no-abstract`); 1 → `digest`; ≥ 2 → `not-provided` plus a `digest-ambiguous` issue
   (identical duplicates count as one).
6. `headline` = `billTitle.trim()` (all 935 titles are non-empty; HB 1001 `Housing matters.`, HR 1 `Honoring John
   Kautzman.`); when empty, the digest's first sentence (up to and including the first `. ` boundary, the whole
   text if none). Titles are official text too, so the headline stays non-generated.
7. `bodyMarkdown` = `escapeMarkdownText(normalised)`; one paragraph, as the source has. Resolutions keep their
   one-line digest even when it equals the title.
8. `inputSha256` = `sha256Hex(utf8(`${DIGEST_HASH_PREFIX}\n${headline}\n${normalised}`))`. The headline is in the
   hash because rows are immutable: a retitled bill gets a new row rather than a stale headline.

No length cap and no truncation: the longest digest is 9,893 characters, `text` is unbounded, and cutting official
text would alter it.

### 4.2 Loading (inside `loadBillBundle`, per bill)

`loadBillBundle` already opens a transaction and takes `pg_advisory_xact_lock(INDIANA_BILL_ADVISORY_LOCK_NAMESPACE,
hashtext(bill.sourceId))`. After step 2 (versions), it builds `versionIdsByKey` from the version
`ChildSetReplacement.rows` (`childKey → id`; after the replace, the incoming set is exactly the live set) and calls
`reconcileIndianaDigest` with `latestVersionKey(bundle.versions)` (highest `sequence`; the mapper assigns sequence by
IGA print number, so `.06.ENRS` beats `.05.ENGS` whatever the listing order). Steps of the reconciler:

1. `not-provided` → return `not-provided` (no query).
2. Read the bill's `lsa` rows across all its versions, removed versions included: `id, bill_version_id,
   input_sha256, is_current` (`summaries join bill_versions on bill_id`). Let `current` be the current one(s).
3. `absent` → if `current` is non-empty: `update … set is_current = false` on them → `retired`; else `absent`.
4. `digest` and `latestVersionKey === null` → `deferred` (nothing written; a stored current row, which can then only
   sit on a removed version, is left as is and readers hide it with `notRemoved`).
5. `target` = `versionIdsByKey.get(latestVersionKey)` (missing → throw: impossible state). If a non-`lsa` row is
   current on `target` (not possible at launch; mirrors the CRS loader so a future LLM or human row is never
   displaced): insert the `lsa` row non-current if its identity is new → `ceded`.
6. Existing row with `(target, inputSha256)`:
   - it is the only current `lsa` row → `unchanged` (no write);
   - otherwise clear `is_current` on the bill's other current `lsa` rows, set it current → `restored`.
7. No such row: insert `{ billVersionId: target, generator: 'lsa', headline, bodyMarkdown, structured,
   inputSha256, reviewStatus: 'auto_approved', model: null, promptVersion: null, inputTokens: null, outputTokens:
   null, supersedesId: <the single current lsa row's id, or null>, isCurrent: false }`; then clear `is_current` on the
   bill's current `lsa` rows; then set the new row current (the order `summaries_current_bv_idx` requires) →
   `inserted` when `current` was empty, else `superseded`. `generated_at` keeps its default (`now()`, the time we
   first saw the text; the source gives no publication time for the digest).

The three cases of the brief, concretely:

| Change upstream | Rows after the run |
|---|---|
| same digest, same latest version | none written (`unchanged`) |
| digest text changes | new row on the same version, `supersedes_id` → old; old non-current (`superseded`) |
| a new version appears (text same or not) | new row on the new latest version, `supersedes_id` → old; old stays on its version, non-current (`superseded`) |
| latest version removed upstream (falls back to an earlier one) | the earlier row on that version is current again if the text matches (`restored`), else a new row |
| digest becomes `None` / blank / missing | current row non-current (`retired`); returns later → `restored` |

### 4.3 Paths

- **API (full, incremental `--since`, `--bill`)**: `toBillRecordFromApi` maps `bill.abstracts` (the include is
  already sent; the field is required by the DTO, so a vanished field is a schema failure, not a mass retirement).
  Incremental needs nothing new: a rescraped digest moves the bill's `updated_at`, which stream U already follows;
  the weekly rescan catches the rest.
- **Bulk (`--from-bulk`)**: the assembler passes the bill's `bill_abstracts.csv` rows (`abstract`, `note` columns),
  `null` when the archive has no such file. The stale guard (skip a bulk bill the API refreshed later) applies as for
  every other child.
- **Dry run**: mapping runs, the loader does not; the report counts `digestsAbsent` from drafts only.
- **Bills step**: adds the outcome to the tally (§3.5) and logs `digest-ambiguous` bills at `warn` with the bill id
  and identifier (never the text).

### 4.4 Backfill (production stand-in and dev)

No new command. The stored bills were last loaded on 2026-10-02 (dev) and 2026-11-07 (stand-in), both older than the
nightly bulk archive, so the bulk path loads every bill (no stale-guard skips) at zero API quota:

```
just db-migrate                                   # with DATABASE_URL pointing at the database
just qa --json | jq -r '.sessions[] | select(.identifier=="2026") | .bulkCsvUrl'
just ingest indiana --session 2026 --from-bulk <that url>
just qa
```

Fallback: `just ingest indiana --session 2026 --full` (about 47 requests of the 250/day budget). Expected on either
database:

| Measure | First run | Re-run |
|---|---|---|
| bills fetched | 935 | 935 |
| `digestsInserted` | 871 | 0 |
| `digestsUnchanged` | 0 | 871 |
| `digestsAbsent` | 64 (62 `None`, HR 15, HR 50) | 64 |
| `digestsSuperseded`, `digestsRetired`, `digestsUnattached` | 0 | 0 |
| `summaries` where `generator = 'lsa' and is_current` | 871 | 871 |
| `indiana-digest-coverage` | pass: 697 of 759 eligible (91.8%); 62 without a source digest, all vehicle bills; resolutions 174 of 176 | same |

## 5. Error taxonomy

| Situation | Handling |
|---|---|
| `"None"`, blank, no abstract | typed result `absent` with a reason; counted |
| abstracts not provided (bulk file missing) | typed result `not-provided`; nothing touched |
| two different digests on one bill | `digest-ambiguous` issue + `not-provided`; counted; QA flags it (`sourceDigestNotCurrent`) |
| non-`Digest` abstract | `abstract-not-digest` issue; ignored |
| no live version | outcome `deferred`; counted in `digestsUnattached` |
| unique violation (`summaries_current_bv_idx`, `summaries_official_idx`) | thrown by Postgres; the existing `isUniqueViolation` path in the bills step rolls back that bill only and records `load-conflict` (with the advisory lock it indicates a bug or an outside writer) |
| `latestVersionKey` not in `versionIdsByKey`; insert returns no row | `throw new Error(...)` (impossible states, as in the CRS loader); fails the run |
| DTO shape drift (`abstracts` missing or not strings) | existing `HTTP_SCHEMA_MISMATCH` / bulk `record-schema` handling |

No new error class: every expected outcome is a typed result, every unexpected one already has a class or is an
invariant throw.

## 6. Idempotency, rate limits, and retries

- **Re-runs are no-ops**: identical input gives the same hash; step 6 finds the current row and writes nothing. The
  existing `rerun-noop` QA tests (table digests over primary keys and live flags) cover `summaries` once the fixture
  bills carry digests.
- **Set semantics with append-only rows**: the "set" is one element per bill. Disappearance is modelled the way the
  deletion convention models it for removable tables, translated to this table's own flag: `is_current = false`
  instead of `removed_at`, restored in place (same row id) when the same text returns on the same version. Nothing is
  ever deleted.
- **Concurrency**: the per-bill advisory lock already serialises writers of one bill; `summaries_official_idx` and
  `summaries_current_bv_idx` make a lock bug fail loudly instead of duplicating rows.
- **Rate limits**: no new requests. The API path rides the existing bills pages; the bulk path is one
  unauthenticated download.
- **Retries**: none of its own; a failed bill transaction is retried by the next run like any other bill.

## 7. Configuration

None new. No env var, no flag: digests ride every existing `ingest indiana` mode. The only tunable is
`QA_THRESHOLDS.indianaDigestCoverageMin = 0.85` (code, reviewed like an acceptance criterion, as M1-08 set).

### 7.1 The QA checks

**`indiana-digest-coverage`**, per Indiana session present in `bills`:

- **fail** when `sourceDigestNotCurrent > 0` (a bill whose stored source payload, `bills.raw.payload.abstracts[]`,
  has a real digest under the §4.1 rules but no current `lsa` row on its latest live version) or
  `multipleCurrentDigests > 0`. This is AC1 measured directly. Remedy text: "re-run `just ingest indiana --session
  <s> --bill <ids>` (or `--full`); if it persists, the digest loader is wrong: open a defect".
  The SQL reads `abstract` from each array element; both adapters store that key (API objects, bulk CSV rows), and
  normalises with `btrim(regexp_replace(abstract, '\s+', ' ', 'g'))` before comparing with `''` and `'None'`.
- **warn** when `eligibleWithCurrentDigest / eligibleBills < 0.85`, or when an eligible bill without a source
  digest is not titled `Vehicle Bill.` (listed). Remedy: "upstream has no digest yet (new introductions take a day
  or two); the bill page shows 'no official summary yet'; re-check after the next run".
- **pass** otherwise. Observed: `2026: 697 of 759 bills and joint resolutions have a current digest (91.833%); 62
  without one upstream (62 vehicle bills, 0 others); resolutions 174 of 176`.

Eligible = `hb, sb, hjr, sjr`: joint resolutions are constitutional amendments and carry real digests (17 of 17);
simple and concurrent resolutions are reported but never judged.

**`summaries-official-only`** (AC3, continuous on production): **fail** when any `summaries` row has a generator
other than `crs`/`lsa`, or a non-null `model` or `prompt_version`. Expectation: "every summary is official text
(CRS or LSA); no generated text at launch (CLAUDE.md)". Remedy: "find the writer; generated summaries need their
own card".

## 8. Test plan

### 8.1 Fixtures

- Existing, already carrying digests: `client/fixtures/v3-openstates-org-bills.{c81d062d961e,2093af9bbf22,b6df0dea1ee7,c6c2e29ebafc,e1b9a5252562}.json`
  (12 distinct bills, each with one real `Digest`: HB 1065, HB 1032, SB 164, SB 2, SB 179, SB 80, SB 246, SB 67, HB 1108,
  HB 1073, SB 172, HB 1221) and `bulk/fixtures/in-2026-csv-trimmed.zip` (3 `bill_abstracts.csv` rows for HB 1065,
  HB 1032, SB 164, under upper-case `IN/2026/`).
- **New, to record** (one request, `--record-fixtures`, trimmed of votes beyond the first, never edited otherwise):
  `GET /bills?…&session=2026&identifier=HB 1001&identifier=HB 1273&identifier=SB 40&identifier=HR 1&identifier=HR 15&identifier=HCR 16&include=…`
  → `client/fixtures/v3-openstates-org-bills.<hash>.json`, exported as `RECORDED_DIGEST_EDGE_IDENTIFIERS` in
  `test-support/recorded-fixtures.ts`. Covers: six versions and a 2,919-character digest (HB 1001), a mid-sentence
  line wrap (HB 1273), `"None"` on a vehicle bill (SB 40), a one-line resolution digest (HR 1), no abstract at all
  (HR 15), a wrapped resolution digest (HCR 16).
- Changes over time (new text, new version, `None` after a digest) are produced in integration tests by loading two
  real records in sequence (e.g. SB 2's record, then the same record with its last version dropped or its abstracts
  replaced by SB 40's `None` element). Recombining recorded parts is how the M1-06 tests already build sequences;
  no text is invented.

### 8.2 Tests by acceptance criterion

| AC | Test | Kind | File |
|---|---|---|---|
| AC1 | `normalizeDigestText`: wraps, double spaces, tabs → one space; trim; other characters untouched (curly quotes, en dash from the corpus) | unit | `map/map-digest.test.ts` |
| AC1 | `mapDigest`: real digest → `digest`; `None` → `absent/none-literal`; `''`, `'   '`, `'\n'` → `absent/blank`; `[]` → `absent/no-abstract`; `null` → `not-provided`; two identical → one digest; two different → `not-provided` + `digest-ambiguous`; non-`Digest` note ignored with issue; `"None of the…"` kept | unit | same |
| AC1 | headline = trimmed title; empty title → first sentence; hash stable across calls, changes with text, with headline, and with `DIGEST_HASH_PREFIX`; body escapes `* _ [ ] \` < > &` | unit | same |
| AC1 | `latestVersionKey`: highest sequence regardless of input order (SB 2's unordered prints); `[]` → null | unit | same or `load/` |
| AC1 | API adapter carries `abstracts`; bulk assembler carries rows, `null` without the file, `[]` for a bill without rows; the trimmed real zip yields 3 digests found under `IN/2026/` | unit | `records/api-bill-record.test.ts`, `bulk/assemble-bulk-bill-records.test.ts` |
| AC1 | `mapBillRecord` over every recorded bill: `digest.kind === 'digest'` for the 12, edge set as listed above | unit | `map/map-bill.test.ts` |
| AC1 | `reconcileIndianaDigest`: first load `inserted` (one current row on the latest version, `auto_approved`, model null); re-run `unchanged` with no UPDATE/INSERT issued (recording database); text change `superseded` with `supersedes_id`; version added `superseded` onto the new version; latest version dropped `restored` (same id); `None` → `retired`; digest back → `restored`; bill with no versions `deferred`; `not-provided` touches nothing; a current `llm` row on the version → `ceded`, no unique violation; no DELETE ever (`forbid-deletes`) | integration | `load/reconcile-indiana-digest.integration.test.ts` |
| AC1 | full Indiana run with the fake Open States over all recorded bill pages plus the edge fixture: every bill whose record has a real digest has exactly one current `lsa` row on its max-sequence live version; SB 40, HR 15 have none; counts in `ingest_runs` match; second run all `unchanged` and table digests equal | integration | `command/run-indiana-ingest.integration.test.ts`, `qa/no-op-rerun.integration.test.ts` |
| AC1 | `--from-bulk` with the trimmed zip: 3 current rows; then an API run of the same bills with unchanged text: no new rows (bulk and API map to the same hash) | integration | `command/bulk-archive-source.acceptance.integration.test.ts` |
| AC1 | migration 0003: `lsa` accepted; `summaries_official_idx` rejects a second model-less row with the same (version, generator, hash); schema conformance with the edited schema.md | integration | `packages/db/src/migrations.integration.test.ts`, `schema-conformance` |
| AC2 | evaluator: pass / warn (coverage < 0.85; non-vehicle without digest) / fail (`sourceDigestNotCurrent`, `multipleCurrentDigests`) with the observed and remedy strings | unit | `qa/evaluate-qa-checks.test.ts` |
| AC2 | `readIndianaDigestCoverage` over a database loaded from the fixtures, including a bill whose current row was forced off (fail) and a removed latest version (fail) | integration | `qa/collect-qa-report.integration.test.ts` |
| AC3 | `summaries-official-only`: pass on crs + lsa; fail on an `llm` row and on an `lsa` row with a model | unit + integration | `qa/evaluate-qa-checks.test.ts`, `qa/collect-qa-report.integration.test.ts` |
| AC3 | after a full fixture run, every `summaries` row has generator in (`crs`, `lsa`), `model` and `prompt_version` null, `review_status = 'auto_approved'`, and `body_markdown` equals the escaped normalised source text byte for byte | integration | `command/run-indiana-ingest.integration.test.ts` |
| AC3 | no package depends on an LLM SDK (`@anthropic-ai/sdk` absent from every `package.json`) | unit | `packages/ingest/src/consolidation.acceptance.test.ts` (extend) |
| — | CRS unchanged after moving `escapeMarkdownText`: existing CRS mapper tests pass untouched | unit | existing |

`IndianaBillsRunCounts` gains six always-present keys, so tests asserting whole `counts` objects need the new keys
(mechanical churn, expected).

## 9. Alternatives considered

- **Reuse `generator = 'human'`.** No migration, but it lies about provenance: `human` means our own edit, and M2-07
  and the methodology page must say "LSA" and could not tell the two apart. A future human correction of a digest
  would also be indistinguishable from the digest. Rejected.
- **A generic `official` generator** for both CRS and LSA. Loses which body wrote it, which the page cites. Rejected.
- **Keep the old row current on its old version when a new version appears** (per-version history for free). It
  attributes text to a version on a guess: Open States' abstract lags rescrapes (research §4), so the text seen
  while version N was latest may be N−1's. It also lets several current `lsa` rows coexist per bill and pushes "which
  one" onto every reader. Rejected for one current row per bill.
- **Keep the last digest when the source says `None`** (sticky). Shows text the source no longer stands behind, and
  breaks the deletion convention's "vanished means marked". Rejected, but listed as Q2 because it is a product call.
- **Backfill from `bills.raw` with SQL or a one-off script.** Zero network, but a second writer with its own rules.
  Rejected: the normal bulk run is free in quota and exercises the real path.
- **Hash only the digest text** (as the brief sketched). Then a retitled bill keeps a stale headline on an immutable
  row. Including the headline costs nothing; retitles are rare.
- **IGA keyed API or PDFs for per-version digests and the 62 gaps.** Needs a token, terms, and (for PDFs) a new
  dependency; the 62 gaps are vehicle bills with nothing to digest. Out of scope (§1.4).
- **Only a loader-side identity check, no new index.** That is how CRS works today; one index line turns the rule
  into a constraint for both. Kept the index.

## 10. Open questions for Dakota

1. **Generator value:** extend `summary_generator` with `lsa` (migration 0003), or reuse `human`?
   *Recommendation: `lsa`, parallel to `crs`; provenance is what the page cites.*
2. **Digest disappears upstream (`None`, blank, removed):** retire the current row (bill page falls back to "no
   official summary yet") or keep showing the last digest?
   *Recommendation: retire; it is reversible (restored in place) and follows the deletion convention.*
3. **Coverage check scope and bar:** judge bills and joint resolutions (`hb, sb, hjr, sjr`) and warn below 85%,
   with simple and concurrent resolutions reported only?
   *Recommendation: yes; today 91.8%, and the whole gap is vehicle bills.*
4. **Latest-version-only digests:** accept one digest per bill, labelled "digest of the latest version", and defer
   per-version digests (IGA API token or PDFs) to a later card if pages need them?
   *Recommendation: accept; request an IGA API token in parallel so the option exists for 2027.*
