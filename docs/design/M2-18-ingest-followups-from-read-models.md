# M2-18 design: ingest follow-ups from the read-model reviews

Card: `kanban/cards/M2-18-ingest-followups-from-read-models.md` (depends on M2-05, done). Research:
`docs/research/ingest-followups-from-read-models.md` (2026-12-20). Designer, 2026-12-20. The designer re-checked two
facts on the dev database `justus` with read-only `psql` (no source was called):

- The per-source rule in U1 (newest `acted_on`, then Indiana highest `sequence` / federal lowest `sequence`) gives
  **62 changed Indiana bills and 0 changed federal bills of 2,993**. No hydrated bill lacks live actions.
- Indiana `introduced_on` matches the earliest live action on **all 935** bills, so the first-by-order rule has no drift.

Recorded fixtures already in the repo cover every test case below, so this card records no new fixtures:

- `indiana/client/fixtures/v3-openstates-org-bills.e06a55659cc8.json` holds HB 1001 (2026), whose actions are not in
  date order.
- 13 Congress.gov `*-actions.*.json` fixtures have matching bill-detail fixtures. H.R. 1, H.R. 10556, H.R. 361,
  H.R. 9535, H.R. 9663, S. 3359 and S. 5451 have two or more actions on the newest date. In every one, the detail's
  `latestAction` is the action with the lowest `sequence` (it comes first in the list).

## 1. Context and scope

One implementer pass, five independent units. Each has its own tests and its own commits.

| Unit | Delivers | Card item |
|---|---|---|
| **U1** latest action | A pure rule that picks the newest live action for each source, used by both mappers. A SQL recompute inside each bill transaction, run after `replaceChildSet(bill_actions)`. A `repair-latest-actions` command for the one-time backfill. QA check `latest-action-drift`. | goal 2, log item 4 |
| **U2** URL hygiene | Shared `httpUrlSchema` and `parseHttpUrl` in `@just-us/shared`. Every stored URL field that comes from a source is validated in its mapper. A bad URL is a typed `rejected-url` outcome and counted on the run (`counts.rejectedUrls`). | log item 5 |
| **U3** pending detail | QA check `federal-detail-pending`: warns when a federal bill still has `detail_fetched_at` null after N completed successful `federal:bills:<c>` runs since its `created_at`, and fails at 2N. Hint: `--hydrate`. | goal 1 |
| **U4** transactions | `withTransaction` in `@just-us/db`. It keeps the original error when the rollback also fails, and handles nested savepoints. `createDatabase` gives every pooled client an `error` listener. All 17 `.transaction(` call sites move to it. | goal 3 |
| **U5** web leftovers | One error-code wrapper module (sync and async). A Name column that does not break mid-word at 320 px. The `test` recipe installs Chromium up front. | log item 6, M2-08 log |

**Order:** U4 → U1 → U3 → U2 → U5.

- U1's repair command uses `withTransaction`.
- U1 and U3 both edit `QA_CHECK_IDS`, the evaluator and the renderer, so they go one after the other.
- U5 touches only `packages/web` and the `justfile`.

**Non-goals.**

- No migration and no DDL change.
- Indiana `introduced_on` keeps first-by-order (0 drift, verified).
- Federal `introduced_on` stays the API's `introducedDate`.
- No DB `CHECK` constraint on URL columns.
- The boundary DTO schemas (`z.url()` and `z.string()` fields) stay as they are. The scheme check happens in the mappers, so one bad link cannot fail a whole response page.
- The title truncators are already one implementation; nothing to do.
- No over-budget CRS body policy. No body comes close today (largest is 45.1 KiB gzip against 80 KiB), and the weight check already fails the build.
- The test-database lock contention belongs to M2-19.
- No change to the hydration queue order or budget code.
- This card does not edit `deploy/`, except as Open question 2 allows.

## 2. Module layout

```
packages/db/src/
  with-transaction.ts                      U4 withTransaction, DatabaseTransaction type, classifyTransactionFailure (pure)
  with-transaction.test.ts                 U4 unit: fake executors (pass-through, wrap, nested re-throw, config on nested)
  with-transaction.integration.test.ts     U4 killed backend: outer, nested savepoint, idle checked-out client; pool recovers
  transaction-call-sites.test.ts           U4 convention: no `.transaction(` in packages/*/src outside with-transaction.ts
  client.ts                                U4 (edit) pool 'connect' hook attaches the checked-out-client error listener
  errors.ts                                U4 (edit) DB_TRANSACTION_ROLLBACK_FAILED, TransactionRollbackFailedError
  loaders/latest-action.ts                 U1 tie-break vocabulary; selectLatestAction (pure); newest-live-action SQL;
                                              recomputeLatestActions; readLatestActionDrift
  loaders/latest-action.test.ts            U1 unit: selectLatestAction ordering, ties, empty set
  loaders/latest-action.integration.test.ts U1 SQL ≡ pure on the same sets; removed action moves latest back; no-op when equal
  testing/recording-database.ts            U4 (edit) same client error hook
  + 4 loader call sites and seed/index.ts, testing/lock-contention.ts → withTransaction

packages/shared/src/
  url/http-url.ts                          U2 httpUrlSchema, parseHttpUrl, parseOptionalHttpUrl, HttpUrlRejection
  url/http-url.test.ts                     U2 unit: accepted/rejected table incl. javascript:, data:, ftp:, mailto:, glued ://

packages/ingest/src/
  common/latest-action-rule.ts             U1 LATEST_ACTION_TIE_BREAK_BY_SOURCE (source knowledge lives in ingest)
  common/rejected-url.ts                   U2 URL_FIELDS vocabulary, RejectedUrl, toRejectedUrl, logRejectedUrls
  common/rejected-url.test.ts              U2 unit: log payload never carries path/query/fragment
  commands/repair-latest-actions.ts        U1 `ingest repair-latest-actions [--source s] [--dry-run]`
  commands/repair-latest-actions.integration.test.ts   U1 dry run counts, repair, re-run no-op, lock held → exit 1
  indiana/map/map-bill.ts                  U1, U2 (edit) latest action by rule; links/text_url/source_url validated
  indiana/map/map-person.ts                U2 (edit) image_url, source_url, website_url through parseHttpUrl
  indiana/map/map-vote.ts                  U2 (edit) source_url candidates through parseHttpUrl
  indiana/map/mapping-issues.ts            U2 (edit) issue kind 'rejected-url'
  indiana/load/load-bill-bundle.ts         U1 (edit) recompute after the actions replace; U4 withTransaction
  indiana/command/{bills,people}-step.ts   U1, U2 (edit) tally latestActionsCorrected, rejectedUrls
  federal/mappers/bill-detail-mapper.ts    U1, U2 (edit) latest action by rule (fallback detail.latestAction); links, source_url
  federal/mappers/member-mapper.ts         U2 (edit) image_url, website_url
  federal/mappers/house-vote-mapper.ts     U2 (edit) source_url
  federal/store/bill-loader.ts             U1 (edit) recompute in loadHydratedBill; U4 withTransaction
  common/item-results.ts                   U1, U2 (edit) optional rejectedUrls / latestActionsCorrected on 'loaded'; tallies
  qa/qa-report.ts                          U1, U3 (edit) two ids; QaLatestActionDrift, QaFederalDetailPending
  qa/qa-thresholds.ts                      U3 (edit) federalDetailPendingRunsWarn
  qa/sections/latest-action-drift.ts       U1 section reader (uses readLatestActionDrift)
  qa/sections/federal-detail-pending.ts    U3 section reader
  qa/evaluate-qa-checks.ts                 U1, U3 (edit) two pure checks
  qa/render-qa-report.ts                   U1, U3 (edit) BILLS section lines
  qa/collect-qa-report.ts                  U1, U3, U4 (edit) two reads; withTransaction
  cli.ts                                   U1 (edit) registerRepairLatestActionsCommand

packages/web/src/
  server/error-code-in-message.ts          U5 rethrowWithErrorCode, withErrorCode (sync), withErrorCodeAsync
  server/error-code-in-message.test.ts     U5 merged unit tests (from render-errors.test.ts + static-paths-errors.test.ts)
  server/render-errors.ts, static-paths-errors.ts   U5 deleted; acceptance test renamed/retargeted
  styles/global.css                        U5 (edit) Name column min-width + overflow-wrap: break-word
  testing/table-reflow-in-browser.ts       U5 (edit) launchChromium without lazy install; word-split measurement
  read-models/read-site-pages.ts           U4 (edit) withTransaction
justfile                                   U5 (edit) playwright_install variable used by test and a11y-browser
tools/just-test-recipe.integration.test.ts U5 (edit) stub playwright_install; assert it runs first
```

## 3. Public interfaces

### U4: `@just-us/db` `with-transaction.ts`

```ts
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import { is } from 'drizzle-orm';
import { PgTransaction, type PgTransactionConfig } from 'drizzle-orm/pg-core';
import type { DatabaseExecutor, DatabaseSchema } from './client.js';

/** The handle a transaction body receives (a `DatabaseExecutor`, so loaders accept it unchanged). */
export type DatabaseTransaction = PgTransaction<
  NodePgQueryResultHKT,
  DatabaseSchema,
  ExtractTablesWithRelations<DatabaseSchema>
>;

/**
 * Runs `body` in a transaction (a savepoint when `executor` is already a transaction). On success
 * returns the body's result. When the body throws and the rollback succeeds, re-throws the body's
 * error unchanged (identity preserved). When the rollback (or rollback to savepoint) itself fails,
 * which happens when the connection is gone, throws TransactionRollbackFailedError with
 * the body's error as `cause` and the rollback's error as `rollbackError`. Isolation `config` is only
 * valid at the top level: a savepoint cannot change it (InvalidLoaderArgumentError).
 */
export async function withTransaction<Result>(
  executor: DatabaseExecutor,
  body: (transaction: DatabaseTransaction) => Promise<Result>,
  config?: PgTransactionConfig,
): Promise<Result>;

/** Pure: what to throw after Drizzle's transaction rejected. Exported for unit tests. */
export function classifyTransactionFailure(input: {
  readonly caught: unknown;
  /** Present only when the body itself threw. */
  readonly bodyFailure: { readonly error: unknown } | undefined;
}): unknown;
```

Rules for `classifyTransactionFailure`:

| `bodyFailure` | `caught` | result |
|---|---|---|
| undefined | any | `caught`, unchanged: begin or commit failed. If the rollback after a failed commit also failed, Drizzle reports the rollback error, whose `cause` is the connection error. See §5, limitation L1. |
| `{ error }` | `=== error` | `error`, unchanged (the common path: unique violation, deadlock, a domain error) |
| `{ error }`, `error` is already a `TransactionRollbackFailedError` | different | `error`, unchanged. An inner savepoint already reported the dead connection; the outer rollback failed on that same connection. |
| `{ error }` | different | `new TransactionRollbackFailedError({ original: error, rollbackError: caught })` |

`errors.ts` additions:

```ts
// DB_ERROR_CODES gains:
transactionRollbackFailed: 'DB_TRANSACTION_ROLLBACK_FAILED',

/**
 * A transaction body failed and so did its rollback (the connection was lost). `cause` is the body's
 * error. The message leads with the root cause's SQLSTATE and message, for example
 * "Transaction failed (57P01: terminating connection due to administrator command); rollback also failed
 * (Connection terminated unexpectedly)". The root cause is the deepest `Error` in the cause chain, so
 * Drizzle's "Failed query: … params: …" wrapper text, and the SQL parameters in it, stay out of the message.
 */
export class TransactionRollbackFailedError extends DbError {
  readonly rollbackError: unknown;
  constructor(input: { readonly original: unknown; readonly rollbackError: unknown });
  // context: { originalCode: string | null, rollbackCode: string | null }   (SQLSTATE or pg/Node error code)
}

/** Deepest Error in a cause chain (bounded depth 8) and its string `code`, if any. Pure. */
export function rootCauseOf(error: unknown): { readonly message: string; readonly code: string | null };
```

`client.ts` change. `createDatabase` installs one listener for each pooled client's whole life:

```ts
/**
 * pg-pool removes its own idle `error` listener while a client is checked out, so a backend that dies
 * mid-query or mid-transaction emits an unhandled `error` event and crashes the process. The failure
 * itself always reaches the caller: the in-flight or next query rejects with it. This listener only
 * stops the crash. pg-pool then removes the dead client from the pool on release (`!client._queryable`).
 */
export function attachCheckedOutClientErrorListener(pool: pg.Pool): void; // pool.on('connect', c => c.on('error', …))
```

### U1: `@just-us/db` `loaders/latest-action.ts`, and ingest `common/latest-action-rule.ts`

```ts
/** How two live actions on the same `acted_on` are ordered: which `sequence` is newer. */
export const LATEST_ACTION_TIE_BREAKS = ['highest-sequence', 'lowest-sequence'] as const;
export type LatestActionTieBreak = (typeof LATEST_ACTION_TIE_BREAKS)[number];

/** The fields the rule reads, as mapped rows carry them. */
export interface LatestActionCandidate {
  readonly sequence: number;
  readonly actedOn: string;       // ISO date
  readonly description: string;
  readonly sourceKey: string;
}

/**
 * The rule, in TypeScript. Newest `actedOn`; then the tie-break on `sequence`; then the lowest `sourceKey`
 * in code-unit order (a determinism guard only: both mappers give every action of a bill a unique
 * sequence). `actedAt` is ignored: Indiana never has it, and the federal rule matches the API without it.
 * Returns undefined for an empty set. Pure.
 */
export function selectLatestAction<Action extends LatestActionCandidate>(
  actions: readonly Action[],
  tieBreak: LatestActionTieBreak,
): Action | undefined;

/** Which bills one call covers. */
export type LatestActionScope =
  | { readonly kind: 'bill'; readonly billId: string }
  | { readonly kind: 'source'; readonly source: SourceSystem };

export interface LatestActionRecompute {
  /** Bills in scope with at least one live action. */
  readonly billsWithLiveActions: number;
  /** Bills whose latest_action_on/text were rewritten (updated_at set to now()). */
  readonly changed: number;
}

/**
 * The same rule in SQL (`distinct on (bill_id) … order by acted_on desc, sequence <asc|desc>,
 * source_key collate "C"`, live rows only), written to `bills` only where it differs
 * (`is distinct from`). A bill with no live action is left as it is. Call it under READ COMMITTED
 * inside the transaction that replaced the action set.
 */
export async function recomputeLatestActions(
  executor: DatabaseExecutor,
  input: { readonly tieBreak: LatestActionTieBreak; readonly scope: LatestActionScope },
): Promise<LatestActionRecompute>;

export interface LatestActionDrift {
  readonly billsWithLiveActions: number;
  readonly drifted: number;
  /** Up to `exampleLimit` slugs, ordered by slug. */
  readonly exampleSlugs: readonly string[];
}

/** Read-only twin of recomputeLatestActions: the same SQL fragment, counting instead of writing. */
export async function readLatestActionDrift(
  executor: DatabaseExecutor,
  input: { readonly tieBreak: LatestActionTieBreak; readonly scope: LatestActionScope; readonly exampleLimit: number },
): Promise<LatestActionDrift>;
```

```ts
// packages/ingest/src/common/latest-action-rule.ts
/**
 * Per source, which same-day action is newest (research Q1, verified on dev):
 * - openstates: `sequence` is the upstream `order`; within a day the later order is newer.
 * - congress_gov: `sequence` is the /actions list position, newest first; within a day the LOWER
 *   sequence is newer. This reproduces the API's own `latestAction` on all 2,993 dev bills.
 */
export const LATEST_ACTION_TIE_BREAK_BY_SOURCE = {
  openstates: 'highest-sequence',
  congress_gov: 'lowest-sequence',
} as const satisfies Readonly<Partial<Record<SourceSystem, LatestActionTieBreak>>>;
/** The sources that write bills. */
export type BillSource = keyof typeof LATEST_ACTION_TIE_BREAK_BY_SOURCE;
export const BILL_SOURCES = ['openstates', 'congress_gov'] as const satisfies readonly BillSource[];
```

Loader outcome additions:

- Indiana: `BillLoadOutcome.latestActionCorrected: boolean`.
- Federal: `LoadResult.latestActionCorrected?: true`.

Run counts gain the optional key `latestActionsCorrected` (written only when non-zero). It is 0 in steady state; anything
else means the mapper rule and the SQL rule disagree.

Repair command:

```ts
// packages/ingest/src/commands/repair-latest-actions.ts
/** `ingest repair-latest-actions [--source openstates|congress_gov] [--dry-run]`. Exit 0 ok · 1 failure or a run in progress · 2 usage. */
export const REPAIR_EXIT_CODES = { ok: 0, failure: 1, invalidUsage: 2 } as const;
export const repairLatestActionsOptionsSchema = z
  .object({ source: z.enum(BILL_SOURCES).optional(), dryRun: z.boolean().optional() })
  .strict();
export function registerRepairLatestActionsCommand(program: Command): void;
export interface RepairLatestActionsReport {
  readonly dryRun: boolean;
  readonly sources: readonly { readonly source: BillSource; readonly billsWithLiveActions: number; readonly drifted: number; readonly changed: number; readonly exampleSlugs: readonly string[] }[];
}
```

### U2: `@just-us/shared` `url/http-url.ts`, and ingest `common/rejected-url.ts`

```ts
export const HTTP_URL_SCHEMES = ['http', 'https'] as const;
export const HTTP_URL_REJECTION_REASONS = ['not-a-url', 'scheme', 'host', 'glued-urls'] as const;
export type HttpUrlRejectionReason = (typeof HTTP_URL_REJECTION_REASONS)[number];

/** Why a value was refused. Scheme and host only: never the path, query, or fragment. */
export interface HttpUrlRejection {
  readonly reason: HttpUrlRejectionReason;
  /** Lower-case scheme without ':' ('javascript', 'ftp'); null when the value does not parse. */
  readonly scheme: string | null;
  /** Hostname; null when there is none or the value does not parse. */
  readonly host: string | null;
}

/**
 * An absolute http(s) URL with a domain hostname. Whitespace is trimmed; the value is otherwise kept
 * as given, so stored values do not change. Rejects `javascript:`, `data:`, `mailto:`, `ftp:`, relative
 * paths, hostless URLs, IP-literal hosts, and two URLs glued together (a second '://', moved here
 * from map-person.ts). zod's own `z.url()` accepts all of these schemes (research Q3), which is
 * why this is a separate schema.
 */
export const httpUrlSchema: z.ZodType<string>;

/** Result-style wrapper (shared `Result`): ok(trimmed) or err(rejection). Pure. */
export function parseHttpUrl(value: string): Result<string, HttpUrlRejection>;
/** null, undefined, or blank → ok(null), with no rejection (an absent link is not a bad link). */
export function parseOptionalHttpUrl(value: string | null | undefined): Result<string | null, HttpUrlRejection>;
```

```ts
// packages/ingest/src/common/rejected-url.ts
/** Every stored URL field a source supplies (fields we build from constants are not validated). */
export const URL_FIELDS = [
  'bill.source_url',
  'bill_version.links.url',
  'legislator.image_url',
  'legislator.website_url',
  'legislator.source_url',
  'vote.source_url',
] as const;
export type UrlField = (typeof URL_FIELDS)[number];

/** A typed outcome, never thrown: the field is nulled (or the link dropped) and the run counts it. */
export interface RejectedUrl extends HttpUrlRejection {
  readonly field: UrlField;
}

/** One warn line per rejection: { key, field, reason, scheme, host }. Never the URL itself. */
export function logRejectedUrls(logger: Logger, key: string, rejected: readonly RejectedUrl[]): void;
```

How rejections are carried:

- **Indiana.** `MAPPING_ISSUE_KINDS` gains `'rejected-url'`, with `detail` set to `` `${field} ${reason} ${scheme ?? '-'}://${host ?? '-'}` ``.
  `BillBundle` and the person draft carry their issues as today.
- **Federal.** `HydratedBillRecord`, the member record (`records.ts`) and the House vote record each gain
  `rejectedUrls: readonly RejectedUrl[]`. `ItemResult` `'loaded'` gains `rejectedUrls?: number`.
- **Run counts.** Both sources write the optional key `rejectedUrls` (written only when non-zero). Steps covered:
  `federal:members`, `federal:bills`, `federal:votes`, `indiana:people` and `indiana:bills:<s>`.

What each field does on rejection:

| Field | Writer | On rejection |
|---|---|---|
| `bill_versions.links[].url` | Indiana `mapVersions`; federal `mapVersions` | drop that link entry. `text_url` is then picked from the remaining links (Indiana). Federal `text_url` is built by `govInfoTextUrl`, so it is untouched. |
| `bills.source_url` | Indiana `igaPage?.url ?? openstatesUrl`; federal `legislationUrl ?? billWebUrl(key)` | Indiana: the next candidate, else null. Federal: the built `billWebUrl(key)`. |
| `legislators.image_url` | Indiana `person.image`; federal `depiction.imageUrl` | null |
| `legislators.website_url` | Indiana `chooseWebsiteUrl` (now uses `parseHttpUrl`); federal `officialWebsiteUrl` | Indiana: the next link (current behaviour, now counted). Federal: null. |
| `legislators.source_url` | Indiana `person.openstates_url` | null. Federal is built from `MEMBER_SOURCE_URL_BASE`. |
| `votes.source_url` | Indiana `rollCall.pdfUrl ?? sources[0].url`; federal House `sourceDataURL` | Indiana: the next candidate, else null. Federal: null. Senate and Clerk URLs are built. |

### U3: QA types

```ts
// qa-report.ts: QA_CHECK_IDS gains, in report order,
//   'federal-detail-pending'   right after 'federal-partial-bills'
//   'latest-action-drift'      right after 'identifier-conflicts'

/** One federal bill still without its detail. */
export interface QaPendingFederalBill {
  readonly slug: string;
  /** Succeeded, finished `federal:bills:<congress>` runs that started after the bill's created_at. */
  readonly runsSinceCreated: number;
}
/** Per congress: partial bills and how long they have waited, oldest (most runs) first. */
export interface QaFederalDetailPending {
  readonly congress: string;
  readonly scope: string;                  // 'federal:bills:119'
  readonly partialBills: number;
  /** Only bills with runsSinceCreated ≥ warn threshold, at most 20, most runs first then slug. */
  readonly overdue: readonly QaPendingFederalBill[];
  readonly overdueAtWarn: number;          // count with runs ≥ N
  readonly overdueAtFail: number;          // count with runs ≥ 2N
  readonly maxRunsSinceCreated: number;    // 0 when none
}
export interface QaLatestActionDrift {
  readonly source: BillSource;
  readonly billsWithLiveActions: number;
  readonly drifted: number;
  readonly exampleSlugs: readonly string[];
}
// QaReport gains: federalDetailPending: readonly QaFederalDetailPending[]; latestActionDrift: readonly QaLatestActionDrift[].
// Additive, so QA_REPORT_SCHEMA_VERSION stays 1.

// qa-thresholds.ts
/** Warn at this many completed successful bills runs since a federal bill was created without its detail; fail at twice it. */
federalDetailPendingRunsWarn: 12,
```

These are exactly the thresholds the AC asks for: warn when `runsSinceCreated ≥ N`, fail when `runsSinceCreated ≥ 2N`.

### U5: web `server/error-code-in-message.ts`

```ts
/**
 * Re-throws a project error as an Error whose message starts with its code
 * ('WEB_DATABASE_UNAVAILABLE: Cannot reach …'), keeps the original class name in `name`, and holds the
 * original as `cause`. Anything else is re-thrown unchanged. Astro prints only the message from
 * getStaticPaths, and `<name>: <message>` from a render, so both keep the code.
 */
export function rethrowWithErrorCode(error: unknown): never;
export function withErrorCode<Result>(work: () => Result): Result;                  // page render (was withErrorCodeInRenderError)
export function withErrorCodeAsync<Result>(work: () => Promise<Result>): Promise<Result>; // getStaticPaths, routes (was withErrorCodeInMessage)
```

The only behaviour change is that the async variant now also keeps `name`. Astro does not print `name` for
getStaticPaths errors, so build logs stay the same.

## 4. Data flow

### U1: Indiana bill load (incremental or full)

1. `mapBillRecord` → `mapActions` (sorted by `order`, `sequence = order`, unchanged). The latest action becomes
   `selectLatestAction(actions, 'highest-sequence')` instead of `actions.at(-1)`. `introducedOn` keeps `actions[0]`.
   With no actions the result is null/null, as today.
2. `loadBillBundle` (now `withTransaction`): advisory lock, then upsert bill. `latestActionOn` and `latestActionText`
   stay managed columns, so the mapper's value is written. Then the `replaceChildSet` calls for sponsorships and
   actions.
3. **New:** `recomputeLatestActions(tx, { tieBreak: LATEST_ACTION_TIE_BREAK_BY_SOURCE.openstates, scope: { kind: 'bill', billId } })`.
   After the replace, the live action set is exactly the incoming set, so in steady state the SQL agrees with step 1
   and `changed = 0` (no write, no `updated_at` bump). `changed = 1` sets `latestActionCorrected`, and the step counts
   `latestActionsCorrected`.
4. The versions replace, the digest and the votes run as today.

**Removed action.** When upstream drops action B (the newest), the incoming set lacks B. The mapper picks the newest
remaining action, `replaceChildSet` marks B `removed_at`, and the recompute confirms the newest live action. The bill
row now shows the previous action. If B comes back later, it is restored, and both the mapper and the recompute pick
it again.

### U1: federal hydration

1. `mapHydratedBill`: `const latest = selectLatestAction(actions, 'lowest-sequence')`. Then
   `latestActionOn = latest?.actedOn ?? detail.latestAction?.actionDate ?? null`, and the text likewise. The API's
   `latestAction` is used only when the action list is empty. On dev the result is identical for all 2,993 bills.
2. `loadHydratedBill`: upsert, then sponsorships, then actions `replaceChildSet`. **New:** recompute with
   `'lowest-sequence'` and scope `{ kind: 'bill', billId }`. Then versions and CRS summaries.
3. Discovery (`loadPartialBill`) is unchanged. Partial bills have no actions, so they keep the member list's
   `latestAction`, and the drift check skips them (it only looks at bills with live actions).
4. `touchBillDetailFetchedAt` (unchanged short-circuit): no actions change, so no recompute.

### U1: one-time backfill (`just ingest repair-latest-actions`)

1. Parse options (zod, strict). Open `createDatabase`.
2. Take the run-level advisory locks of the sources being repaired with `withTryAdvisoryLock`:
   `INDIANA_INGEST_ADVISORY_LOCK_KEY` for openstates, `FEDERAL_INGEST_ADVISORY_LOCK_KEY` for congress_gov, nested in
   that fixed order. A held lock means `IngestAlreadyRunningError` and exit 1.
   - **Why the locks:** a concurrent bill load could commit a new action set between the repair's read and its write.
     Under READ COMMITTED, the `UPDATE … FROM (subquery)` re-checks the target row but not the subquery.
3. For each source:
   - `--dry-run`: `readLatestActionDrift(db, { scope: { kind: 'source', source }, exampleLimit: 5 })`.
   - Otherwise: `withTransaction(db, tx => recomputeLatestActions(tx, …))`.
4. Print one line per source to stderr (`source, bills with live actions, drifted|changed, examples`). Also write one
   pino info line. Exit 0.
5. This is a database-only repair with no source call, so it writes no `ingest_runs` row. That keeps
   `latest-runs-succeeded` and scope parsing untouched (see Alternatives).

**Expected on dev:**

| Run | openstates | congress_gov |
|---|---|---|
| `--dry-run` | 935 bills with live actions, 62 drifted (HB 1001, HB 1003, HB 1004, …) | 2,993, 0 drifted |
| real run | 62 changed | 0 changed |
| second run | 0 changed | 0 changed |

### U1: QA `latest-action-drift`

`readLatestActionDriftSection(tx)` calls `readLatestActionDrift` once per `BILL_SOURCES` entry, using that source's
tie-break, inside the existing repeatable-read snapshot. The evaluator fails when any source has `drifted > 0`.

- Observed text: `openstates 62 of 935 (HB 1001 2026 …)`.
- Expectation text: `0 bills whose latest_action_* differs from the newest live action (fix: just ingest repair-latest-actions)`.

### U3: QA `federal-detail-pending`

```sql
-- sections/federal-detail-pending.ts (sketch)
select s.identifier as congress, b.slug,
       (select count(*) from ingest_runs r
         where r.scope = 'federal:bills:' || s.identifier
           and r.status = 'succeeded' and r.finished_at is not null
           and r.started_at > b.created_at)::int as runs_since_created
  from bills b join legislative_sessions s on s.id = b.session_id
 where b.source = 'congress_gov' and b.detail_fetched_at is null
 order by congress, runs_since_created desc, b.slug
```

- **Why `started_at > created_at`:** the run that created the bill does not count. Every later run had the chance to
  hydrate it in phase D, because partial bills rank first in `orderHydrationCandidates`.
- **Every succeeded run counts, whatever its `--hydrate` budget**, including budget 0. That is deliberate: a schedule
  that never hydrates is exactly the starvation the check exists to show (see Open question 2).
- `ingest_runs_scope_idx (scope, started_at desc)` serves the correlated count. Rows are grouped per congress in
  TypeScript.

The evaluator:

- **fail** if any bill has runs ≥ 2N; **warn** if any has runs ≥ N; **pass** otherwise.
- Observed text: `3 federal bills without detail after ≥ 12 bills runs (oldest: hr-123-119 after 30 runs); 41 partial in total`.
- Expectation text: `no federal bill without detail after 12 completed bills runs (warn) / 24 (fail); run: just ingest federal --congress <c> --only bills --hydrate`.

`federal-partial-bills` stays as it is: it is the snapshot count of linked partial bills, and stays warn only.

### U4: a transaction

1. `withTransaction(executor, body, config)`:
   - `config` given and `is(executor, PgTransaction)` → throw `InvalidLoaderArgumentError`.
   - Otherwise call `executor.transaction(wrapped, config)`. Drizzle issues BEGIN on a pooled client, or a SAVEPOINT
     when `executor` is a transaction.
2. `wrapped(tx)` runs `body(tx)` and, on a throw, records `bodyFailure = { error }` and re-throws.
3. When Drizzle rejects, `classifyTransactionFailure` decides what to throw (table in §3).
4. **Connection loss.** The checked-out client emits `error`; the `createDatabase` listener absorbs the event (no
   crash). The in-flight statement rejects, which is the body's error. Drizzle's rollback then fails, so we throw
   `TransactionRollbackFailedError(cause = body error)`. Drizzle's `finally` releases the client, and pg-pool drops it
   because it is not queryable. The next `pool.connect()` opens a fresh connection.

**Adoption.** All 17 sites change mechanically, `x.transaction(fn[, cfg])` → `withTransaction(x, fn[, cfg])`:

- **db:** `loaders/upsert-by-source-key.ts:227`, `loaders/upsert-by-natural-key.ts:186`, `loaders/replace-child-set.ts:209`,
  `seed/index.ts:46`, `testing/lock-contention.ts:66`.
- **ingest:** `federal/store/bill-loader.ts:85,118`, `federal/store/vote-loader.ts:93`, `federal/store/member-loader.ts:147,275`,
  `federal/senate/load-senate-vote.ts:83`, `indiana/load/load-sessions.ts:34`, `indiana/load/load-people.ts:157,255`,
  `indiana/load/load-bill-bundle.ts:232`, `qa/collect-qa-report.ts:40` (with config).
- **web:** `server/read-models/read-site-pages.ts:40` (with config).

The research counted 18 sites by including a docstring in `client.ts`. The convention test then forbids `.transaction(`
anywhere in `packages/*/src/**/*.ts` (tests included) except in `with-transaction.ts`. Test files that call
`.transaction(` move to `withTransaction` too, or go on the test's named allowlist with a reason. The allowlist starts
with only the tests that probe Drizzle itself.

### U2: one mapped item

1. The mapper calls `parseOptionalHttpUrl` on each source-supplied URL.
2. An `err` pushes a `RejectedUrl` (Indiana: a `rejected-url` issue) and applies the table in §3.
3. The step sums the rejections into `rejectedUrls` and calls `logRejectedUrls` (warn: key, field, reason, scheme,
   host).
4. Expected on dev: 0 rejections. Every stored value is https today.

### U5

- The pages import `withErrorCode` / `withErrorCodeAsync` from `@/server/error-code-in-message`.
- The `justfile`:

  ```
  playwright_install := "npx -w @just-us/web playwright install --only-shell chromium"
  ```

  `test` runs `{{playwright_install}}` before any vitest invocation, in both branches; it is a quick no-op when the
  browser is present. `a11y-browser` uses the same variable.
- `launchChromium()` in the reflow helper no longer installs anything. A missing browser throws an Error saying
  `Chromium is not installed: run just test, or <command>`.

## 5. Error taxonomy

| Failure | Kind | Code / class | Surfaces as |
|---|---|---|---|
| Body throws, rollback OK | pass-through | the original (`DrizzleQueryError` with pg cause, `OpenStatesVoteKeyConflictError`, …) | unchanged; `isUniqueViolation` and the 40P01/40001 retries keep working |
| Body throws, rollback fails (connection lost) | thrown | `DB_TRANSACTION_ROLLBACK_FAILED` / `TransactionRollbackFailedError` | `cause` = original; message leads with root SQLSTATE + message; `context.originalCode`, `rollbackCode` |
| Isolation config on a nested transaction | thrown (programmer error) | `DB_INVALID_LOADER_ARGUMENT` / `InvalidLoaderArgumentError` | fails at the call |
| Checked-out client `error` event | absorbed listener, not swallowed | none | the in-flight or next query rejects with the same error |
| **L1:** commit fails because the connection dropped, then rollback fails too | thrown, not wrapped | Drizzle's rollback `DrizzleQueryError` whose `cause` is the connection error | documented limitation. Drizzle does not expose the commit error. The root cause is still in the chain. |
| Bad URL from a source | typed result | `HttpUrlRejection` → `RejectedUrl` / issue `rejected-url` | field nulled or link dropped; `counts.rejectedUrls`; warn log with scheme and host only |
| Mapper/SQL latest-action disagreement | typed outcome | `latestActionCorrected` | `counts.latestActionsCorrected` (non-zero means a bug to file); never thrown |
| Repair while an ingest runs | thrown | `IngestAlreadyRunningError` (existing) | exit 1, message names the lock |
| Repair usage | typed | zod issues | exit 2 |
| Latest-action drift present | QA | `latest-action-drift` = fail | `just qa` exit 3 |
| Pending detail ≥ N / ≥ 2N runs | QA | `federal-detail-pending` = warn / fail | exit 0 / 3 |

## 6. Idempotency, rate limits, and retries

- **U1.**
  - The mapper and the SQL use the same rule, so a re-run writes nothing extra: `upsertBySourceKey` skips equal
    managed columns, and the recompute writes only `is distinct from` rows.
  - The repair is idempotent; its second run changes 0.
  - No source requests. No new lock inside the bill transaction: the bill row is already locked by the upsert, and the
    per-bill advisory lock (Indiana) and the run lock (federal) still serialise writers.
  - `bills_session_idx` ordering changes for the 62 repaired bills. That is the intended correction.
- **U2.** Accepted values are stored trimmed but otherwise as given, so no stored value changes. A rejected value is
  nulled on every run, which is stable.
- **U3.** Read-only, inside the QA snapshot.
- **U4.**
  - No retry is added. Retrying stays the callers' existing decision (SQLSTATE 40P01/40001); see Alternatives.
  - A rollback-failed error is not retryable inside the same run, because the connection is gone. The bill counts as
    an item failure where the step's `processItem` already catches errors, and its watermark hold retries it on the
    next run.
- **U5.** `playwright install` is idempotent. The CSS change is static.

## 7. Configuration

No new environment variables.

| Item | Default | Notes |
|---|---|---|
| `ingest repair-latest-actions --source <openstates\|congress_gov>` | both | |
| `ingest repair-latest-actions --dry-run` | off | counts drift, writes nothing |
| `QA_THRESHOLDS.federalDetailPendingRunsWarn` | **12** (fail at 24) | reviewed like code, not configuration |
| `justfile` `playwright_install` | `npx -w @just-us/web playwright install --only-shell chromium` | overridable with `--set` for the recipe test |

**Why N = 12.**

- **Draining a backlog.** One bare `--hydrate` run hydrates up to `DEFAULT_HYDRATION_BUDGET = 250` bills, partial bills
  first. The largest backlog the system has handled is the whole 119th Congress: 2,993 bills = ⌈2,993 / 250⌉ = 12
  runs.
- **What a bill still partial after 12 runs means.** Either the backlog is larger than a full Congress backfill at the
  bare budget, or the runs do not hydrate at all.
- **Fail at 2N = 24.** That leaves one full backfill's worth of margin.
- **Weekly volume.** About 20 to 50 new Indiana-linked federal bills a week fit in one run's budget. A hydrating
  schedule therefore clears a new bill on the next run and never comes near 12.
- **Production timer caveat.** The hourly production timer (`deploy/systemd/just-us-ingest-federal.service`) runs
  `ingest federal --rate …` **without `--hydrate`**, so its budget is 0 and phase D is skipped. Unless Open question 2
  changes that, a newly discovered bill there warns after about 12 h and fails after about 24 h.

## 8. Test plan

| Criterion | Test | Kind | Fixture / data |
|---|---|---|---|
| **AC1** QA gains `federal-detail-pending` with warn/fail thresholds and the `--hydrate` hint | `evaluate-qa-checks.test.ts`: pass at N−1, warn at N, warn at 2N−1, fail at 2N; expectation contains `--hydrate` and the congress; observed names the oldest slug and run count | unit | in-memory `QaReportSections` |
| AC1 | `qa-checks.boundaries.acceptance.test.ts`: boundaries with a thresholds variation (N = 2) | unit | — |
| AC1 | `sections/federal-detail-pending.integration.test.ts`: a partial bill and succeeded/failed/running runs before and after `created_at`. Only succeeded, finished runs that started after it count; a hydrated bill is absent; grouping is per congress | integration | rows inserted by the test |
| AC1 | `render-qa-report.test.ts`, `qa.integration.test.ts`, `index.process.acceptance.integration.test.ts`: the id appears in order; exit 3 at 2N | unit / integration | — |
| **AC2** after an action is removed, `latest_action_*` show the newest live action | `load-bill-bundle.latest-action.integration.test.ts`. Load HB 1001 from `v3-openstates-org-bills.e06a55659cc8.json`: the bill shows the newest-dated action (not the last by order). Reload with the newest action dropped: `removed_at` is set and the bill shows the previous action. Reload with it back: it is restored and the bill shows it again | integration | recorded fixture; the second load is the same DTO with one action filtered out in the test (never a fabricated file) |
| AC2 (federal) | `bill-loader.latest-action.integration.test.ts`: hydrate H.R. 1 (detail + actions fixtures); the stored value equals detail `latestAction`. Re-hydrate with the newest action filtered out: the bill shows the next action by the lowest-sequence rule | integration | `api-congress-gov-v3-bill-119-hr-1.a7fc692bb089.json`, `…-hr-1-actions.fdbd9f650ca9.json` |
| AC2 (SQL path alone) | `latest-action.integration.test.ts`: seed actions, mark the newest removed with `markRowsRemoved`, call `recomputeLatestActions`: changed 1, value moves back; second call changed 0, `updated_at` unchanged; a bill with no live action is left as written | integration | — |
| U1 rule | `latest-action.test.ts`: date desc beats sequence; same-day highest vs lowest; sourceKey guard; empty → undefined; `actedAt` ignored | unit | — |
| U1 SQL ≡ pure | `latest-action.integration.test.ts`: for each of 6 generated action sets × both tie-breaks, SQL result equals `selectLatestAction` | integration | — |
| U1 federal rule matches API | `bill-detail-mapper.test.ts`: for all 13 recorded detail/actions pairs, the mapped `latestAction*` equals detail `latestAction`. Same-day ties: H.R. 1, H.R. 10556, H.R. 361, H.R. 9535, H.R. 9663, S. 3359, S. 5451. Empty actions fall back to detail | unit | existing recorded fixtures |
| U1 Indiana mapper | `map-bill.test.ts`: HB 1001 latest action is the newest-dated one; `introducedOn` unchanged | unit | `v3-openstates-org-bills.e06a55659cc8.json` |
| U1 steady state | existing `rerun-noop.acceptance.integration.test.ts` / `no-op-rerun.integration.test.ts` stay green; add an assertion that `latestActionsCorrected` is absent | integration | — |
| U1 repair | `repair-latest-actions.integration.test.ts`: two drifted Indiana bills and none federal → dry run reports 2/0 and writes nothing; real run 2/0; second run 0; with the Indiana run lock held → exit 1; bad `--source` → exit 2 | integration | — |
| U1 QA drift | `evaluate-qa-checks.test.ts` (fail with examples, pass at 0); `qa-sections.acceptance.integration.test.ts` (a drifted bill shows; a partial federal bill without actions does not) | unit / integration | — |
| **AC3** a simulated connection error inside a transaction surfaces the original error code and message | `with-transaction.integration.test.ts`, outer case. In a pool of 2: run `select pg_backend_pid()` in the body, terminate that pid from a second connection, then run a statement. The thrown error is `TransactionRollbackFailedError`, `code` `DB_TRANSACTION_ROLLBACK_FAILED`, `cause` is the exact error the body saw, the message contains the root cause message and code, and the message is not `Failed query: rollback`. No unhandled `error` event (vitest fails on one). Afterwards `pool.totalCount` has dropped and a new transaction succeeds | integration | — |
| AC3 nested | same test, but the kill happens inside a nested `withTransaction` (savepoint). The outer re-throws the inner `TransactionRollbackFailedError` unchanged (one wrap, not two) | integration | — |
| AC3 listener | client checked out and idle (no query in flight) when its backend is terminated: the process survives; the next query rejects; release removes the client | integration | — |
| U4 pure rules | `with-transaction.test.ts`: fake executors cover the four rows of the §3 table, identity pass-through, and config on nested → `InvalidLoaderArgumentError` | unit | — |
| U4 adoption | `transaction-call-sites.test.ts`: scans sources; fails on any `.transaction(` outside `with-transaction.ts` and the allowlist | unit | — |
| U2 schema | `http-url.test.ts`: accepts https/http with a domain and keeps the value verbatim (after trim). Rejects `javascript:alert(1)`, `data:text/html,hi`, `mailto:a@b.c`, `ftp://x.y/z`, `/relative`, `https://`, `http://127.0.0.1/`, glued `https://a.orghttps://b.org/x`, garbage; each with its reason/scheme/host. Blank → ok(null) | unit | — |
| U2 mappers | per mapper, table-driven: for each `UrlField` the mapper writes, substitute `javascript:alert(1)` into the recorded DTO in the test. Assert the field is nulled or the link dropped per §3, one `RejectedUrl` with the right field, and the rest of the record unchanged. The unmodified recorded fixture yields 0 rejections | unit | Indiana: `v3-openstates-org-bills.e06a55659cc8.json`, `v3-openstates-org-people.21c975b91234.json`. Federal: `api-congress-gov-v3-bill-119-hr-361.28f62fd71133.json` + `…-text.*`, a member detail fixture, a house-vote fixture already in `congress-gov/fixtures/` |
| U2 counts and logs | `common/rejected-url.test.ts`: log payload keys are exactly key/field/reason/scheme/host, with no path or query. Step tests: `rejectedUrls` appears only when non-zero | unit | — |
| U5 wrapper | `error-code-in-message.test.ts`: both variants; code prefix; `name` kept; cause; a non-project error unchanged. Acceptance test retargeted | unit | — |
| U5 Name column | `votes-build.integration.test.ts` (reflow at 320 px). Existing assertion: no sideways scroll. New: no word of any `tbody th` name spans two line boxes (Range client rects per word) on the vote fixtures with the longest names | integration (browser) | existing vote fixtures |
| U5 recipe | `tools/just-test-recipe.integration.test.ts`: `playwright_install` stub runs before the first vitest stub in both branches; `a11y-browser` uses the variable | integration | — |

## 9. Alternatives considered

- **U1: recompute only in the loader; mappers unchanged.** Rejected. The mapper (`at(-1)`) and the SQL would disagree
  on the 62 Indiana bills, so every run would write the row twice and bump `updated_at`.
- **U1: drop the latest-action columns from managed columns, so the SQL recompute is the only writer.** Rejected for
  two reasons:
  - It needs a fallback parameter for bills without live actions (federal empty lists, Indiana bills whose actions
    were all removed).
  - It splits insert from update semantics.
- **U1: mapper-only fix, with no in-transaction recompute.** This is enough by construction, since the live set
  equals the incoming set after `replaceChildSet`. The recompute is kept anyway, for three reasons:
  - The coordinator asked for it.
  - It is the same SQL the repair and the QA check use.
  - It holds the invariant "column = rule(live actions)" even if a mapper drifts.

  Its cost is one indexed statement per bill and no write in steady state. See Open question 1.
- **U1: one rule for both sources.** Rejected. "Highest sequence on ties" would rewrite 2,439 federal texts away from
  the API's official `latestAction`, and "lowest sequence" is wrong for Indiana.
- **U1: backfill with `ingest indiana --full`.** Rejected. It spends Open States quota, needs every session, and does
  nothing for federal. Weekly full runs would converge eventually, but the repair is immediate, free and checks itself
  through `--dry-run`.
- **U1: the repair writes an `ingest_runs` row.** Rejected. A new scope family would ripple through
  `parseIngestScope`, `latest-runs-succeeded` and the run renderer for a command that never calls a source.
- **U2: validate at the DTO boundary (replace `z.url()` and `z.string()` in the schemas).** Rejected. One bad link
  would fail the whole page of bills (`HTTP_SCHEMA_MISMATCH`), which is worse than nulling one field.
- **U2: a DB CHECK constraint.** Rejected. It turns bad data into a failed transaction for the whole bill, and it is a
  migration.
- **U2: a branded `HttpUrl` type on record fields.** It would make "every stored URL validated" a compile-time fact,
  but built URLs would need trusted constructors and the records and loaders would churn. Not worth it at this size;
  the table-driven tests list every field.
- **U3: count days instead of runs.** Rejected. It does not track the hydration budget, which is spent per run.
- **U3: count only runs with `counts.hydrated > 0` or a non-zero budget.** Rejected. It would hide the budget-0
  starvation the check exists to catch.
- **U3: replace `federal-partial-bills`.** Deferred to Open question 3. The AC only says "gains".
- **U4: take over checkout (`pool.connect()` + `drizzle(client)`, our own BEGIN/COMMIT).** This would also capture
  commit errors (L1). Rejected:
  - It builds a Drizzle instance per transaction.
  - A stray `.transaction()` on the client-bound handle would issue a nested BEGIN and commit the outer transaction
    early.
  - It duplicates Drizzle's savepoint logic.

  Hooking `pool.on('connect')` fixes the crash for every query, not just transactions.
- **U4: patch Drizzle (`patch-package`).** Rejected. It is a new dependency and would break on upgrade.
- **U4: add automatic retry on a lost connection.** Rejected. Retrying is out of scope, the item-level watermark hold
  already retries next run, and a retry of a non-idempotent body is not safe in general.
- **U5: merge into `static-paths-errors.ts`, as briefed.** Rejected in favour of a neutral file name
  (`error-code-in-message.ts`). Render errors are not static-path errors; the content is the same.
- **U5: keep the lazy Chromium install as a fallback.** Rejected. Two install paths drift apart, and an explicit error
  tells the developer exactly what to run.

## 10. Open questions for Dakota

The research's seven questions are answered inline below (R1 to R7). Recommendations are in bold.

1. **R1. Latest-action rule and where it lives.** Use per-source rules:
   - **Indiana:** newest `acted_on`, then highest `sequence`.
   - **Federal:** newest `acted_on`, then lowest `sequence`. This reproduces the API's `latestAction` on all 2,993 dev
     bills.
   - **Both:** ties fall back to the lowest `source_key`. Only live actions count. A bill with no live action keeps
     what its mapper wrote (federal: the API's `latestAction`; Indiana: null).

   **Recommendation: apply the rule in both mappers, plus a shared SQL recompute in `@just-us/db` that both loaders
   call after `replaceChildSet(bill_actions)`.** Keep the in-transaction recompute even though it is redundant by
   construction? **Recommendation: keep it** (one statement per bill, no write in steady state; the invariant does not
   depend on mapper correctness).
2. **(New, from U3) The production hourly federal job never hydrates.** `just-us-ingest-federal.service` passes no
   `--hydrate`, so the budget is 0. Once U3 merges, any new federal bill makes `federal-detail-pending` warn after about
   12 h and fail after about 24 h, and the QA timer alerts. **Recommendation: add bare `--hydrate` (budget 250) to that
   service as a one-line deploy change in this card.** Partial bills sort first and are few in steady state. A run
   that finds nothing to hydrate spends almost nothing.
   - **Before merging:** run `select count(*) from bills where source='congress_gov' and detail_fetched_at is null` on
     production.
   - If you prefer a separate deploy card, U3 must merge after it.
3. **R4. `federal-detail-pending` details.**
   - Count runs, not days: succeeded and finished `federal:bills:<congress>` runs started after `created_at`, every
     budget included.
   - **N = 12, fail at 24** (⌈2,993 / 250⌉).
   - Cover **all** partial federal bills, not only linked ones.
   - **Keep `federal-partial-bills` alongside it, unchanged.**
4. **R2. QA drift check.** Same rule and same SQL as the recompute, so federal shows 0 today rather than 2,439.
   **Recommendation: `fail` status.** It will fail on dev and production until the repair runs, so run the operator
   steps below right after deploy.
5. **R3. `introduced_on`.** Verified 0 drift across 935 Indiana bills. **Recommendation: out of scope.**
6. **R5. URL guard placement.** **Recommendation: in the mappers, through the shared `parseHttpUrl`. Null the field
   or drop the link, never reject the item. Include `image_url`. Count `rejectedUrls`. No DB constraint, and no
   boundary change.**
7. **R6. Transaction wrapper.** **Recommendation: an exported `withTransaction` helper. Leave `db.transaction`
   unwrapped, and let the convention test enforce adoption.**
   - Error listener: on the pool `connect` hook, for each client's whole life. This replaces the per-transaction
     listener in the brief, because it also covers plain queries on checked-out clients.
   - No explicit `release(err)`: pg-pool already discards non-queryable clients.
   - New code `DB_TRANSACTION_ROLLBACK_FAILED`, raised only when the rollback fails; otherwise the original error
     passes through untouched.
   - Accept limitation L1 (a commit-time connection loss keeps Drizzle's rollback error, with the connection error as
     its `cause`)? **Recommendation: accept.**
8. **R7. Web leftovers.**
   - **Merge the wrappers into `server/error-code-in-message.ts`.**
   - **Name column: `overflow-wrap: break-word` plus a `min-width` floor, starting at `6em`; the 320 px browser test
     decides the value.**
   - **Install Chromium in `test` setup and drop the lazy install.**
   - **No CRS over-budget policy: leave it as a build failure** (worst case 45.1 KiB gzip against 80 KiB).

### Post-merge operator steps

**Dev (`justus`):**

1. `just ingest repair-latest-actions --dry-run`. Expect openstates 62 drifted, congress_gov 0.
2. `just ingest repair-latest-actions`. Expect 62 changed.
3. Run it again. Expect 0 changed.
4. `just qa`. Expect `latest-action-drift` pass and `federal-detail-pending` pass (0 partial). The new ids appear in
   the report.
5. Optional: re-record the web read-model and bill fixtures. `hb-1001-2026.json` holds the pre-fix latest action. The
   tests use fixtures as data, so nothing breaks if you skip this.

**Production:**

1. Before merging, check the partial-bill count from Open question 2.
2. Deploy the image.
3. `just-us-job ingest repair-latest-actions --dry-run`, then run it without `--dry-run`.
4. `just-us-job qa`.
5. `just-us-job release-site`, so bill pages and listings (HB 1001, …) show the corrected latest action.
6. If Open question 2 is approved, reinstall the federal service unit.

No `--full` run is needed for any source.

### Schema changes

- **No DDL. No migration.**
- **Documentation deltas for `docs/design/schema.md`**, made by the implementer:
  - `ingest_runs.counts` gains the optional keys `rejectedUrls?` (M2-18 U2) and `latestActionsCorrected?` (M2-18 U1),
    both written only when non-zero.
  - The loader contract lists `recomputeLatestActions`, `readLatestActionDrift` and `withTransaction` (every
    transaction goes through it).
  - Under "Other decisions": the per-source latest-action rule.

### New dependencies

None.
