# M1-10 design — Soft deletes for set-replaced rows (v0.1 — 2026-09-27)

Status: **proposal, awaiting gate 1.** Card: `kanban/cards/M1-10-soft-deletes.md`. It depends on M1-02,
which has merged. It must land before M1-04, M1-05, M1-06 and M1-07 are implemented, because they build
on the loader contract below.

## 1. Context and scope

Dakota, 2026-09-27: "personally i prefer soft deletes where possible, and only removing data from the
database where it is not an option to keep it." CLAUDE.md now carries this as the **Deletion**
convention.

Today one statement in `packages/db` hard-deletes ingested data: the stale-row `DELETE` in
`replaceChildSet` (`src/loaders/replace-child-set.ts:153`). Approved designs plan two more:
- M1-06 deletes an Indiana bill's vanished vote events (its §4.3 step 6.3).
- M1-04 deletes a member's corrected `congress:c` terms (its §4.2 step 3.4.1).

Every ingest card also sends its child collections through `replaceChildSet`.

This card delivers the following, all inside `packages/db`:

1. **Migration `0001_soft_deletes`.** Adds `removed_at timestamptz` to seven tables (§1.1): nullable,
   no default, no index. It only adds.
2. **Loader contract.**
   - `replaceChildSet` sets `removed_at = now()` on stale children, but only on rows where it is still
     null.
   - It restores a child that reappears in place, with the same id.
   - `upsertBySourceKey` and `upsertByNaturalKey` restore any removed row they touch.
   - Each row gets a new outcome, `restored`.
   - `removedCount` and `restoredCount` replace `deletedCount`.
   - No `DELETE` remains in `src/loaders/`.
3. **`markRowsRemoved`.** The one statement that sets `removed_at`. `replaceChildSet` uses it. It is
   exported for the scoped sets that are not parent/child collections: M1-06 votes per bill, M1-04
   terms per member, and M2 subscriber districts.
4. **Read side.** `notRemoved(table)`, `isRemovableTable`, `listRemovableTables`, the reader rule
   (§4.6), and the M1-04 to M1-08 queries that must adopt it (§4.7).
5. **Test helper `withDeletesForbidden`** in `@just-us/db/testing`. It proves that a code path issues no
   `DELETE`.
6. **Doc deltas** for `docs/design/schema.md` and CLAUDE.md (§1.3).

**Non-goals.**
- Implementing readers. M1-07, M1-08 and M2+ apply the filters listed in §4.7 in their own cards.
- Purging removed rows. Their growth is bounded by real upstream changes, and QA reports it (§4.7).
- Code for the permitted hard deletes (expired-token purge, account deletion). That belongs to M2 and
  M5; §4.8 fixes where it lives.
- Column history. A corrected value is still overwritten in place; only set membership is kept.
- Showing removed rows publicly ("dropped by the source on …"). That is a product call for M2.
- M1-09's items: the insert-only placeholder for non-removable tables, the automated drizzle-kit diff,
  and PG 18 `RETURNING old`. §6 notes where they overlap.

### 1.1 Schema changes: the per-table decision

A table gets `removed_at` when an approved design takes rows out of it because they vanished from a
source or a set. M2's address re-entry also counts. No other table gets the column.

| Table | Who takes rows out (approved designs) | `removed_at` | Why |
|---|---|---|---|
| `bill_actions` | `replaceChildSet` per bill (M1-04 hydration, M1-06) | **yes** | Set-replaced. A corrected federal action gets a new content-hash key (M1-04 §6.2), so its old row vanishes |
| `bill_versions` | `replaceChildSet` per bill (M1-04, M1-06) | **yes** | Set-replaced. Removing softly keeps `summaries` attached, because their `on delete cascade` never fires. A version that comes back keeps its id and its summaries. This settles M1-09's "summaries cascade" decision |
| `sponsorships` | `replaceChildSet` per bill (M1-04 discovery and hydration, M1-06) | **yes** | Cosponsors vanish upstream. Indiana rows are re-keyed when a name resolves to a person id (M1-06 §6.1) |
| `vote_positions` | `replaceChildSet` per vote (M1-04, M1-05, M1-06) | **yes** | Voters vanish upstream, and Indiana voters are re-keyed the same way as sponsors |
| `votes` | M1-06: an Indiana bill's complete vote set (§4.5) | **yes** | Dakota's answer to M1-06 Q4: "soft delete, not hard delete". The same applies to hash-keyed votes whose motion text changed |
| `terms` | M1-04 §4.2 step 3.4.1: a member's `congress:c` terms that are missing from the mapped set (a source correction) | **yes; not in the card's list** | M1-04 deletes these rows as designed, and CLAUDE.md requires a mark instead. M1-06 only closes terms (`end_on`), which is not removal |
| `subscriber_districts` | M2: a subscriber re-enters an address (§4.5) | **yes** | User data, so the convention applies. There is no M1 writer; the column costs nothing now and M2's design inherits it |
| `legislator_identifiers` | Nobody. M1-04 and M1-06 upsert on `(legislator_id, scheme)`. M1-05's planner "never plans a delete". A corrected value is updated in place | **no; in the card's list** | Neither set-replaced nor prone to vanishing. Worse, `unique (scheme, value)` spans legislators, so a removed row would keep its value. M1-05's reassignment would then hit a unique violation raised by a row that no reader can see. The fix is a partial unique index in place of the constraint, which is not additive. See open question 1 |
| `legislators` | Never (CLAUDE.md) | no | `is_active = false` plus closed terms already say "gone". Sponsorships and positions stay attached |
| `bills` | Nobody. Roots are upserted, and an upstream 404 is an item failure (M1-04 §5) | no | Nothing makes a bill vanish in M1. The card that adds such a path adds the column |
| `summaries` | Nobody. Rows are immutable; `is_current` and `supersedes_id` keep history; CRS rows that leave the source stay as non-current rows (M1-04 §4.4) | no | A summary is visible when its parent version or vote is (§4.6) |
| `sends` | Nobody. It is the never-double-send log; account deletion cascades | no | Append-only |
| `magic_link_tokens` | Expired tokens are a permitted hard delete | no | The hash of a spent credential is not worth keeping |
| `subscribers` | The status lifecycle (`unsubscribed`, `bounced`, `complained`). Account deletion is a permitted hard delete | no | `status` is the soft state |
| `districts`, `legislative_sessions`, `digest_issues`, `ingest_runs` | Nobody (reference data and append-only logs) | no | — |

**Indexes: none.** Every read path in M1-07 and M1-08, and the obvious M2 to M4 ones, reaches rows
through an existing index on another column:
- `sponsorships_legislator_idx`
- `vote_positions_legislator_idx`
- the unique indexes `(bill_id, source_key)` and `(vote_id, voter_key)`
- `terms_current_idx`, `votes_date_idx` and `bill_actions_date_idx`
- the `subscriber_districts` primary key

`removed_at is null` is then a residual filter over the few rows the index returns. Removed rows come
from withdrawals, corrections and re-keys, so they stay a small fraction of each table. A partial index
`where removed_at is null` would duplicate an existing index just to skip that filter, and it would
double the write cost.

Revisit if QA shows removed rows above roughly a tenth of a table, or if a hot path starts selecting
removed rows. Add any new partial index beside the current one, because changing an existing index's
predicate is not additive. M4's digest query by `subscriber_districts.district_id` needs an index
regardless of this card. That is M4's call, and M4 can make it partial then.

**Unique constraints stay as they are, on purpose.** Every soft-deleted table's natural key is scoped to
its parent:
- `(bill_id, source_key)`
- `(vote_id, voter_key)`
- `(source, source_id)`
- `(legislator_id, district_id, start_on)`
- `(subscriber_id, district_id)`

A removed row keeps its key, so the only row that can ever claim that key again is the same row. A
reappearing row conflicts with its removed self and is restored in place, never duplicated. That is
what keeps ids stable across removal and restoration.

### 1.2 Migration `0001_soft_deletes`

Generate it from the schema; never write it by hand: `npm run -w @just-us/db generate -- --name soft_deletes`.

```sql
-- packages/db/drizzle/0001_soft_deletes.sql   (statement order is whatever drizzle-kit emits)
ALTER TABLE "bill_actions" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bill_versions" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sponsorships" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriber_districts" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "vote_positions" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "votes" ADD COLUMN "removed_at" timestamp with time zone;
```

The command also writes `drizzle/meta/0001_snapshot.json` and a second entry in `_journal.json`.

- **It only adds.** Seven nullable columns, with no default, no index and no constraint change. On
  Postgres 11 and later, such an `ADD COLUMN` changes only the catalog and does not rewrite the table.
  It holds a brief `ACCESS EXCLUSIVE` lock per table. Existing rows read `NULL`, which means live. That
  is correct: nothing stored today has been removed.
- **Journal order matters.** Drizzle's migrator applies a migration only if its journal `when` is later
  than the newest migration already applied. Clock skew on the generating machine could stamp `0001`
  earlier than `0000`, and then every existing database would skip it silently. §8 adds a test for
  this.
- **Zero diff.** Running `generate` again must print "No schema changes, nothing to migrate". M1-09 will
  automate this check in `just check`. Until then it is a manual step in the implementation log, and the
  tester repeats it.

### 1.3 Documentation changes (AC 4)

The orchestrator added the convention and the permitted hard deletes on 2026-09-27: CLAUDE.md's
**Deletion** paragraph and schema.md's rule 6 already carry them. The text below is still stale.

*docs/design/schema.md*
- **Rule 2.** Replace "Set replacement handles withdrawals and corrections without tombstones" with
  "Children missing from the new set are marked `removed_at` (rule 6) and restored in place if they
  reappear, so withdrawals and corrections keep their history."
- **Rule 5.** Take "identifiers" out of the list of set-replaced children. Identifiers are upserted,
  never replaced (M1-04 §6.2, M1-05 §9). Like the children, they still carry only the columns the DDL
  shows.
- **Rule 6.** Name the tables: `bill_actions`, `bill_versions`, `sponsorships`, `vote_positions`,
  `votes`, `terms`, `subscriber_districts`. Add: "Readers filter with `notRemoved(table)` for every
  removable table on the join path, so a row under a removed parent is hidden too."
- **DDL.** Add `removed_at timestamptz, -- rule 6: set when the row vanishes from its source or set; null
  = live` to the seven tables. Add `restored, removed` to the comment on `ingest_runs.counts`.
- **Loader contract.**
  - Replace the signatures with the ones in §3.
  - Delete the paragraph "Soft deletes (M1-10, pending)".
  - Add `markRowsRemoved` and `notRemoved`.
  - In the concurrency paragraph, change "because its DELETE can otherwise cross-lock" to "because its
    stale-row UPDATE can otherwise cross-lock".

*CLAUDE.md*
- **Ingestion rules.** After "replaced as a set inside the parent's transaction keyed by a natural
  `source_key`", add "; children missing from the new set are marked `removed_at`, never deleted".
- **Deletion.** Append "Readers filter with `notRemoved(table)` from `@just-us/db`."

Both files are outside `packages/`, so the orchestrator decides who applies these edits. Either the
implementer applies them on the card branch with the orchestrator's OK, or the orchestrator applies them
itself. In both cases they merge together with the code.

## 2. Module layout

Everything is in `packages/db`. This card has no client, mapper or command layer. It changes loader
primitives, the schema, and the read helper that all the higher layers use.

```
src/schema/column-helpers.ts          + removedAtColumn(): `removed_at timestamptz`, nullable, no default
src/schema/legislation.ts             + removedAt (last column) on billActions, billVersions, sponsorships
src/schema/votes.ts                   + removedAt on votes, votePositions
src/schema/people.ts                  + removedAt on terms
src/schema/subscribers.ts             + removedAt on subscriberDistricts
src/schema/json-types.ts              IngestRunCounts gains `restored`, `removed`
src/removable-table.ts                NEW  REMOVED_AT_COLUMN_KEY, RemovableTable, isRemovableTable, notRemoved,
                                           listRemovableTables
src/loaders/upsert-outcome.ts         LOAD_OUTCOMES (5 values); UPSERT_OUTCOMES gains 'restored'; countChildSetOutcomes
src/loaders/managed-columns.ts        removedAt becomes loader-owned; assertRowsLeaveRemovedAtUnset
src/loaders/conflict-update.ts        removable tables: SET removed_at = null; setWhere also true while removed
src/loaders/mark-rows-removed.ts      NEW  markRowsRemoved: the only statement that sets removed_at
src/loaders/replace-child-set.ts      stale rows → markRowsRemoved; restore in place; removedCount / restoredCount
src/loaders/upsert-by-source-key.ts   pre-read of removed keys; outcome 'restored'
src/loaders/upsert-by-natural-key.ts  pre-read of removed keys per chunk; counts gain `restored`
src/loaders/child-set-lock.ts         comment only ("its DELETE" → "its stale-row UPDATE")
src/loaders/index.ts, src/index.ts    exports (§3.11)
src/testing/forbid-deletes.ts         NEW  withDeletesForbidden; exported from @just-us/db/testing
drizzle/0001_soft_deletes.sql         generated, with drizzle/meta/0001_snapshot.json and drizzle/meta/_journal.json
```

§8 lists the test files.

## 3. Public interfaces

The code below is compilable in spirit. Existing imports are elided, and the implementer settles the
exact Drizzle generics.

### 3.1 Schema

```ts
// src/schema/column-helpers.ts
/**
 * `removed_at timestamptz` (design rule 6). Null while the row is live. Only the loaders set it (when
 * the row vanishes from its source or set) and clear it (when the row reappears). No default, no index.
 */
export function removedAtColumn(): PgTimestampBuilderInitial<'removed_at'> {
  return timestamptzColumn('removed_at');
}

// src/schema/legislation.ts. The same shape applies to billActions, billVersions, votes, votePositions,
// terms and subscriberDistricts.
export const sponsorships = pgTable(
  'sponsorships',
  {
    // ...existing columns, unchanged...
    sourceKey: text('source_key').notNull(),
    /** Set when the sponsorship vanishes from its bill's set; null = live (design rule 6). */
    removedAt: removedAtColumn(),
  },
  (table) => [/* unchanged: no index on removed_at (§1.1) */],
);
```

`Sponsorship` (`$inferSelect`) gains `removedAt: Date | null`, and `SponsorshipInsert` gains an optional
`removedAt`. The loaders reject any row that sets it (§3.4). Making the loader row type forbid the key
(`& { removedAt?: never }`) would stop every caller that types its rows as `SponsorshipInsert` from
compiling, so the check happens at runtime instead.

### 3.2 `src/removable-table.ts` (new; exported from `@just-us/db`)

```ts
/**
 * Soft deletes (design rule 6): which tables mark rows removed instead of deleting them, and the
 * predicate every reader of those tables applies.
 */
import { getTableColumns, is, isNull, type SQL } from 'drizzle-orm';
import { type AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import * as schema from './schema/index.js';

/** TypeScript key of the soft-delete column. Its SQL name is `removed_at`. */
export const REMOVED_AT_COLUMN_KEY = 'removedAt';

/** A table with `removed_at timestamptz` (null = live). Only the `@just-us/db` loaders write that column. */
export type RemovableTable = PgTable & {
  readonly removedAt: AnyPgColumn<{ data: Date; notNull: false }>;
};

/** Whether `table` has `removed_at`. For runtime guards and schema walks; the types already say it statically. */
export function isRemovableTable(table: PgTable): table is RemovableTable {
  return Object.hasOwn(getTableColumns(table), REMOVED_AT_COLUMN_KEY);
}

/**
 * `<table>.removed_at is null`. Every query over a removable table applies this to that table and to
 * every removable table on its join path (§4.6). Only the loaders, the QA report and tests read removed
 * rows, and each place that does says so in a comment. Works on `alias()`ed tables too.
 *
 * @example
 * db.select({ votedOn: votes.votedOn, option: votePositions.option })
 *   .from(votePositions)
 *   .innerJoin(votes, and(eq(votes.id, votePositions.voteId), notRemoved(votes)))
 *   .where(and(eq(votePositions.legislatorId, legislatorId), notRemoved(votePositions)));
 */
export function notRemoved(table: RemovableTable): SQL {
  return isNull(table.removedAt);
}

/**
 * The schema's removable tables, sorted by export name (module namespaces sort their keys). `just qa`
 * reports live and removed counts for each. The list is derived from the schema, so a new removable
 * table cannot be left off a hand-kept list.
 */
export function listRemovableTables(): ReadonlyArray<RemovableTable> {
  const exported: ReadonlyArray<unknown> = Object.values(schema);
  return exported.filter((value): value is PgTable => is(value, PgTable)).filter(isRemovableTable);
}
```

### 3.3 Outcome vocabulary (`src/loaders/upsert-outcome.ts`)

```ts
/** Everything a load can do to a row. `ingest_runs.counts` records the same keys. */
export const LOAD_OUTCOMES = ['inserted', 'updated', 'unchanged', 'restored', 'removed'] as const;
/** One of `LOAD_OUTCOMES`. */
export type LoadOutcome = (typeof LOAD_OUTCOMES)[number];

/**
 * What a load did to one incoming row:
 * - `inserted`: the row is new.
 * - `updated`: a managed column changed.
 * - `unchanged`: nothing was written.
 * - `restored`: the row had been removed and is live again, with the same id. Its managed columns now
 *   match the incoming row, whether or not they differed, so `restored` takes precedence over `updated`.
 * `removed` never applies to an incoming row. It is counted separately (`removedCount`).
 */
export const UPSERT_OUTCOMES = ['inserted', 'updated', 'unchanged', 'restored'] as const satisfies ReadonlyArray<LoadOutcome>;
/** One of `UPSERT_OUTCOMES`. */
export type UpsertOutcome = (typeof UPSERT_OUTCOMES)[number];

/** How many incoming rows ended in each outcome. Always has all four keys. */
export type UpsertOutcomeCounts = Readonly<Record<UpsertOutcome, number>>;
/** How many rows a load touched per outcome, removals included. Always has all five keys. */
export type LoadOutcomeCounts = Readonly<Record<LoadOutcome, number>>;

/** Tallies per-row outcomes, e.g. of `upsertBySourceKey` or `replaceChildSet(...).rows`. */
export function countUpsertOutcomes(
  rows: ReadonlyArray<{ readonly outcome: UpsertOutcome }>,
): UpsertOutcomeCounts;

/** A child-set replacement's per-row outcomes plus the children it marked removed, for `ingest_runs.counts`. */
export function countChildSetOutcomes(replacement: {
  readonly rows: ReadonlyArray<{ readonly outcome: UpsertOutcome }>;
  readonly removedCount: number;
}): LoadOutcomeCounts;
```

### 3.4 Managed columns (`src/loaders/managed-columns.ts`)

```ts
/**
 * Columns the loaders maintain themselves, so no call may manage them: the surrogate key, the row
 * timestamps, and the soft-delete mark.
 */
export const LOADER_OWNED_COLUMN_KEYS = ['id', 'createdAt', UPDATED_AT_COLUMN_KEY, REMOVED_AT_COLUMN_KEY] as const;

/**
 * Fails fast with `InvalidLoaderArgumentError` when a row sets `removedAt`, with any value, null
 * included. A row handed to a loader is live by definition, and removal and restoration are the
 * loaders' job. Without this check, a mapper that copied a stored row could insert a row already
 * removed, or pin a stale mark.
 */
export function assertRowsLeaveRemovedAtUnset(tableName: string, rows: ReadonlyArray<object>): void;
```

What this means for `managedColumns`:
- `removedAt` is loader-owned. Listing it fails at compile time, because `ManagedColumnKey` excludes it,
  and at runtime, because `resolveManagedColumns` throws the existing "maintained by the loader itself"
  error.
- `managedColumnsFromPayload` never lists it.
- `removedAt` is not "managed" in the sense of being copied from `excluded`. Set membership decides it,
  not column ownership. A row that a call writes is present in the source, so the loader clears the mark
  whatever `managedColumns` says. Stale rows are marked only by `markRowsRemoved`.

### 3.5 Conflict update (`src/loaders/conflict-update.ts`): what changes for removable tables

`buildConflictUpdate(table, managed, conflictTarget)` keeps its signature. When
`isRemovableTable(table)`:

| | `set` | `setWhere` |
|---|---|---|
| managed columns | managed columns from `excluded`, **`removed_at = null`**, `updated_at = now()` if the table has it | `(stored managed) is distinct from (excluded managed)` **`or <table>.removed_at is not null`** |
| `managedColumns: []` (insert-only) | **`removed_at = null`**, `updated_at = now()` if the table has it. No placeholder is needed | **`<table>.removed_at is not null`** |

Consequences:
- A removed row that reappears is written, and so restored, even when its managed columns are
  unchanged. The skip for unchanged rows never skips a removed row.
- In insert-only mode a removed row is restored and every other column keeps its stored value.
- The restore happens inside the same sorted `INSERT … ON CONFLICT` statement, so rows are still locked
  in conflict-key order (§6).
- The insert-only assignment is to `removed_at`, a column outside every unique index. Conflicting rows
  therefore take `FOR NO KEY UPDATE`. M1-09 asks for that lock for non-removable tables as well.

For non-removable tables nothing changes.

### 3.6 `markRowsRemoved` (`src/loaders/mark-rows-removed.ts`; new)

```ts
/** One equality condition that bounds the set, e.g. `{ column: votes.billId, value: billId }`. */
export interface RemovalScopeCondition {
  readonly column: AnyPgColumn;
  /** Compared with `=`. null is rejected: it never matches with `=`. */
  readonly value: string | number | boolean;
}

/** Arguments of `markRowsRemoved`. */
export interface MarkRowsRemovedInput<TTable extends RemovableTable> {
  readonly table: TTable;
  /**
   * The rows the set covers: every condition must hold. There must be at least one, so a call can never
   * cover a whole table by accident.
   */
  readonly scope: readonly [RemovalScopeCondition, ...ReadonlyArray<RemovalScopeCondition>];
  /** Identifies a member of the set, e.g. `votes.sourceId`, `terms.id`, `subscriberDistricts.districtId`. */
  readonly keyColumn: AnyPgColumn<{ data: string; notNull: true }>;
  /** Members that stay live. Every other live row in scope is marked removed; empty marks them all. */
  readonly keepKeys: ReadonlyArray<string>;
}

/** Result of `markRowsRemoved`. */
export interface MarkRowsRemovedResult {
  /** `keyColumn` values of the rows this call marked, so callers can count and log what vanished. */
  readonly removedKeys: ReadonlyArray<string>;
}

/**
 * Marks the live rows in `scope` whose key is not in `keepKeys` as removed:
 * `update <table> set removed_at = now()[, updated_at = now()]
 *  where <scope> and removed_at is null and not (<keyColumn> = any($keepKeys)) returning <keyColumn>`.
 *
 * Contract:
 * - The only statement that sets `removed_at`. Nothing is deleted.
 * - Marks only rows that are still null, so a row keeps the time it first vanished and a repeat call
 *   writes nothing.
 * - The mark is the enclosing transaction's `now()`, so every row removed in one transaction carries
 *   the same instant. `updated_at` gets the same stamp when the table has it.
 * - Never restores. Restoration is the upsert loaders' job (§4.3, §4.4).
 * - Fails fast, before any statement, with `InvalidLoaderArgumentError` in these cases: the table has
 *   no `removed_at`, the scope is empty, a scope or key column belongs to another table, or a scope
 *   value is null or undefined.
 * - Takes no lock of its own. The caller serializes writers of the scope: `replaceChildSet` holds its
 *   child-set lock, and ingest commands hold a per-scope lock. The marked rows are locked `FOR NO KEY
 *   UPDATE` (`removed_at` is in no unique index), which does not block foreign-key checks from rows
 *   being inserted under them. The old DELETE's `FOR UPDATE` did block those checks.
 * - Do not call it on the four child tables that `replaceChildSet` manages (`bill_actions`,
 *   `bill_versions`, `sponsorships`, `vote_positions`). Their marks come only from `replaceChildSet`,
 *   which keeps its `restored` outcomes exact (§4.1).
 */
export async function markRowsRemoved<TTable extends RemovableTable>(
  executor: DatabaseExecutor,
  input: MarkRowsRemovedInput<TTable>,
): Promise<MarkRowsRemovedResult>;
```

### 3.7 `replaceChildSet` (`src/loaders/replace-child-set.ts`)

```ts
/** Any removable table with a uuid `id`. The parent and key columns are named per call. */
export type ChildTable = RemovableTable & {
  readonly id: AnyPgColumn<{ data: string; notNull: true }>;
};

/** Arguments of `replaceChildSet`: unchanged apart from the `ChildTable` bound. */
export interface ReplaceChildSetInput<TTable extends ChildTable> {
  readonly table: TTable;
  readonly parentColumn: AnyPgColumn<{ data: string; notNull: true }>;
  readonly childKeyColumn: AnyPgColumn<{ data: string; notNull: true }>;
  readonly parentId: string;
  readonly rows: ReadonlyArray<PgInsertValue<TTable>>;
  readonly managedColumns: ReadonlyArray<ManagedColumnKey<TTable>>;
  readonly maxRowsPerStatement?: number;
}

/** One incoming child after replacement. */
export interface ReplacedChildRow {
  readonly id: string;
  readonly childKey: string;
  /** `inserted`, `updated`, `unchanged`, or `restored` (it had been removed; same id, live again). */
  readonly outcome: UpsertOutcome;
}

/** Result of `replaceChildSet`. */
export interface ChildSetReplacement {
  /** One entry per input row, in input order. Rows are written in child-key order. */
  readonly rows: ReadonlyArray<ReplacedChildRow>;
  /** Live children of the parent missing from the new set, now marked removed. Children already removed are not counted again. */
  readonly removedCount: number;
  /** How many `rows` are `restored`. */
  readonly restoredCount: number;
}

export async function replaceChildSet<TTable extends ChildTable>(
  executor: DatabaseExecutor,
  input: ReplaceChildSetInput<TTable>,
): Promise<ChildSetReplacement>;
```

Requiring `RemovableTable` in `ChildTable` makes breaking the convention a compile error: a table
that cannot mark rows removed cannot be set-replaced.

The contract in the JSDoc changes as follows:
- **"The parent's live children become exactly `rows`."** Children missing from the set are marked
  removed and kept. Children in the set are inserted, updated, left unchanged, or restored in place with
  the same id.
- **Empty `rows`** marks every live child of the parent removed.
- **Removed rows keep the time they first vanished.** A repeat of the same replacement writes nothing.
- **Validation** now also rejects, before any statement: a table without `removed_at`, and any row that
  sets `removedAt` (§5).
- **Concurrency.** The text is unchanged, except that the crossing is now caused by the stale-row UPDATE
  rather than the DELETE (§6).
- **Outcomes are exact.** They are read under the child-set lock, and only this function writes the
  marks of its child tables.

### 3.8 `upsertBySourceKey` and `upsertByNaturalKey`: contract deltas

Both keep their signatures.
- `UpsertedRow.outcome` can now be `restored`.
- `upsertByNaturalKey` returns `UpsertOutcomeCounts` with four keys: `{ inserted, updated, unchanged, restored }`.

Both gain the following JSDoc bullets:
- **Upserting a key asserts that the row is present in its source.** If the table is removable
  (`votes` for `upsertBySourceKey`; `terms` and `subscriber_districts` for `upsertByNaturalKey`), a
  removed row the call touches is restored in place with the same id. This holds even when its managed
  columns are unchanged, and even in insert-only mode. The outcome is `restored`. Non-removable tables
  never report `restored` and run no extra statement.
- **How `restored` is known.** In the same transaction, before the write, one read finds which incoming
  keys are removed. That is one SELECT per call for `upsertBySourceKey`, and one per chunk for
  `upsertByNaturalKey`. A row that the upsert writes and that the read saw as removed is `restored`.
  This is exact when no other transaction removes or restores the same keys at the same time, which
  ingest's per-scope locks guarantee. Otherwise a row can be reported `updated` instead of `restored`,
  or the reverse, but the stored data is right either way. PG 18's `RETURNING old.removed_at` would make
  the read unnecessary (M1-09's note).
- **Validation** now also rejects any row that sets `removedAt`.

### 3.9 `IngestRunCounts` (`src/schema/json-types.ts`)

```ts
/** `ingest_runs.counts`: `{ fetched, inserted, updated, unchanged, restored, removed, skipped, failed }`. */
export interface IngestRunCounts {
  readonly fetched?: number;
  readonly inserted?: number;
  readonly updated?: number;
  readonly unchanged?: number;
  readonly restored?: number;
  readonly removed?: number;
  readonly skipped?: number;
  readonly failed?: number;
}
```

### 3.10 Test helper (`src/testing/forbid-deletes.ts`; exported from `@just-us/db/testing`)

```ts
/**
 * Runs `use` while every table in `tableNames` rejects DELETE. A statement-level BEFORE DELETE trigger
 * raises, so even a DELETE that matches no row fails. TRUNCATE, the per-test cleanup, does not fire it.
 * The triggers and their function are dropped afterwards, also on failure. Test files hold the
 * test-database lock, so the triggers never leak into another file's tests. Ingest cards reuse this to
 * prove their loaders only soft-delete.
 */
export async function withDeletesForbidden<T>(
  pool: pg.Pool,
  tableNames: ReadonlyArray<string>,
  use: () => Promise<T>,
): Promise<T>;
```

### 3.11 Exports

- `src/index.ts` adds `export * from './removable-table.js'`.
- `src/loaders/index.ts` adds:
  - `markRowsRemoved`, `MarkRowsRemovedInput`, `MarkRowsRemovedResult`, `RemovalScopeCondition`;
  - `LOAD_OUTCOMES`, `LoadOutcome`, `LoadOutcomeCounts`, `countChildSetOutcomes`;
  - `assertRowsLeaveRemovedAtUnset` is not exported (internal, like `assertRowsCarryManagedColumns`).
- `src/testing/index.ts` adds `withDeletesForbidden`.
- There are no new dependencies.

## 4. Data flow

### 4.1 `replaceChildSet`

**Before any statement (fail fast).**
1. The existing checks: managed columns resolve, every row names `parentId`, keys are non-empty
   strings, no key repeats, and every row carries each managed column.
2. New: `isRemovableTable(table)` holds (the type already requires it), and no row sets `removedAt`.

**In one transaction** (a savepoint when `executor` is already a transaction):

3. `lockChildSet(tx, tableName, parentId)`, first. Unchanged.
4. **Mark the stale children:**
   `markRowsRemoved(tx, { table, scope: [{ column: parentColumn, value: parentId }], keyColumn: childKeyColumn, keepKeys: childKeys })`.
   ```sql
   update sponsorships set removed_at = now()
   where bill_id = $1 and removed_at is null and not (source_key = any($2))
   returning source_key
   ```
   `removedCount = removedKeys.length`.
5. **Pre-read the rows that will be restored.** This step is skipped when `rows` is empty.
   ```sql
   select source_key from sponsorships
   where bill_id = $1 and removed_at is not null and source_key = any($2)
   ```
   The result is `removedBefore`. It is exact, because it is read under the child-set lock and only this
   function marks these tables.
6. **Write each chunk in child-key order** (the §3.5 conflict update):
   ```sql
   insert into sponsorships (…) values (…), (…)
   on conflict (bill_id, source_key) do update
     set sponsor_name = excluded.sponsor_name, …, removed_at = null
     where (sponsorships.sponsor_name, …) is distinct from (excluded.sponsor_name, …)
        or sponsorships.removed_at is not null
   returning id, source_key, (xmax = 0)
   ```
   Each row is classified as follows:
   - `xmax = 0`: `inserted`.
   - Returned, and its key is in `removedBefore`: `restored`.
   - Returned otherwise: `updated`.
   - Not returned: `unchanged`. Its id comes from the existing follow-up SELECT, which can only find live
     rows, because a removed row is always written.
7. Return the rows in input order, with `removedCount` and `restoredCount`.

Compared with today, the DELETE has become an UPDATE and there is one more SELECT (step 5).

**Worked example.** Sponsorships of one bill, with managed `sponsorName, role, isPrimary, withdrawnOn`:

| Call | Incoming | Stored afterwards | Outcomes | removed / restored |
|---|---|---|---|---|
| 1 | A, B, C | A, B, C live | inserted ×3 | 0 / 0 |
| 2 | A, C′ (C′ sets `withdrawn_on`) | A live; **B removed at t₂**; C live, updated | A unchanged, C updated | 1 / 0 |
| 3 | A, C′ | as after call 2; B keeps t₂ | A, C unchanged; **nothing written** | 0 / 0 |
| 4 | A, B, C′ | all live; **B has the same id**, `removed_at` null | A unchanged, **B restored**, C unchanged | 0 / 1 |
| 5 | (empty) | A, B, C removed at t₅ | — | 3 / 0 |

The row count never goes down.

### 4.2 `markRowsRemoved`

1. Validate, before any statement: the table is removable, the scope is non-empty, every column belongs
   to the table, and no scope value is null.
2. Run the single UPDATE shown in §3.6. `updated_at = now()` is added when the table has that column.
3. Return the marked keys.

It opens no transaction of its own, because one statement is atomic. Callers run it inside the
transaction that also writes the kept rows (§4.5).

### 4.3 `upsertBySourceKey` on a removable table (`votes`)

1. Validate as today, and also reject rows that set `removedAt`.
2. In the transaction, and only if `isRemovableTable(table)`, run one SELECT for the batch's removed
   keys. It reuses the key predicate of the existing unchanged-row lookup, factored into one helper:
   ```sql
   select source, source_id from votes
   where removed_at is not null
     and ((source = $1 and source_id = any($2)) or (source = $3 and source_id = any($4)))
   ```
   The result is `removedBefore`, keyed by `formatSourceKey`.
3. Write the chunks as today, with the §3.5 conflict update. Rows are classified as in §4.1 step 6.

Non-removable tables (`legislators`, `bills`) follow exactly today's path.

### 4.4 `upsertByNaturalKey` on a removable table (`terms`, `subscriber_districts`)

For each chunk:
1. Read which keys in the chunk are removed:
   ```sql
   select legislator_id, district_id, start_on from terms
   where removed_at is not null
     and (legislator_id, district_id, start_on) in (($1, $2, $3), ($4, $5, $6), …)
   ```
   Each value is bound through its column (`sql.param(value, column)`) so column encoders apply. The
   result is `removedBefore`: the JSON of each returned key tuple.
2. The chunk's insert returns `(xmax = 0)` and the conflict-target columns. A returned row whose key
   tuple is in `removedBefore` is `restored`. Both sides are values the driver returned for the same
   columns, so they serialize the same way.
3. Count the outcomes:
   - `inserted`: returned rows with `xmax = 0`.
   - `restored`: as in step 2.
   - `updated`: returned rows minus inserted minus restored.
   - `unchanged`: rows in the chunk minus returned rows.

On non-removable tables (districts, sessions, `legislator_identifiers`) it runs no extra statement and
`restored` is 0.

### 4.5 Scoped set replacement outside `replaceChildSet`

These are recipes for the addenda (§4.9). Each runs inside the caller's per-item transaction, under the
command's per-scope lock. In every recipe the stale rows are marked first and the kept rows are
upserted second, as in `replaceChildSet`.

**M1-06: an Indiana bill's vote set.** This replaces the `delete from votes …` in M1-06's §4.3 step 6.3.
1. Mark the stale votes, then log `removedKeys` with their keys and count them as `votesRemoved`:
   ```ts
   markRowsRemoved(tx, {
     table: votes,
     scope: [{ column: votes.source, value: 'openstates' }, { column: votes.billId, value: billId }],
     keyColumn: votes.sourceId,
     keepKeys: incomingSourceIds,
   });
   ```
2. `upsertBySourceKey(votes, incoming)`. A vote that vanished and came back is `restored`, and those
   restores are counted as `votesRestored`.
3. `replaceChildSet(vote_positions, …)` for each vote.

The positions of a removed vote stay as they are. Readers hide them through the vote (§4.6), and a vote
that returns comes back with them. When `bundle.votes === null` (the vote include is absent), step 1 is
skipped, just as today's delete is. The stale set and the kept set never overlap, so for correctness the
order of steps 1 and 2 does not matter. Marking first only keeps the recipe shaped like `replaceChildSet`.

**M1-04: a member's `congress:c` terms.** This replaces the delete in M1-04's §4.2 step 3.4.1.
1. Read the member's live `congress:c` terms. `loadMember` already reads them for its unchanged check.
2. Mark the stale terms:
   ```ts
   markRowsRemoved(tx, {
     table: terms,
     scope: [{ column: terms.legislatorId, value: legislatorId }, { column: terms.sourceRef, value: `congress:${congress}` }],
     keyColumn: terms.id,
     keepKeys: idsOfLiveTermsWhoseDistrictAndStartAreMapped,
   });
   ```
3. `upsertByNaturalKey(terms, drafts, …)`. A mapped term that had been removed is restored with the same
   id.
4. The chain-close and `deactivateMissingMembers` touch only live open terms (`notRemoved(terms)`).

**M2: a subscriber's four districts when an address is entered or re-entered.** This runs in the
subscriber's transaction.
1. `markRowsRemoved(tx, { table: subscriberDistricts, scope: [{ column: subscriberDistricts.subscriberId, value: subscriberId }], keyColumn: subscriberDistricts.districtId, keepKeys: fourDistrictIds })`.
2. `upsertByNaturalKey(tx, subscriberDistricts, fourRows, { conflictTarget: [subscriberDistricts.subscriberId, subscriberDistricts.districtId], managedColumns: [] })`.
   Districts the subscriber had before come back `restored`.

Exactly four live rows remain. The removed rows keep the subscriber's earlier districts, never an address
(CLAUDE.md, Privacy). Account deletion removes them together with the subscriber (§4.8).

### 4.6 Reading: the rule

1. **Every query over a removable table applies `notRemoved(table)` to it and to every removable table
   on its join path.** A row whose removable parent is removed is hidden, whatever its own `removed_at`:
   - `vote_positions` also filters `votes`.
   - `summaries` also filters `bill_versions`, or `votes`.
   - `bill_actions`, `bill_versions` and `sponsorships` sit under `bills`, which is not removable.
   - `terms` sits under `legislators`, which is not removable.
   - `subscriber_districts` sits under `subscribers`, where `status` filters apply rather than removal.
2. **Existence checks follow the same rule.** "The bill has versions" means it has a live version.
3. **Some readers read removed rows on purpose:** the loaders, the QA report, tests, and any future
   audit or transparency page. Each such query carries a comment saying so.
4. **Writers outside the loaders** that enrich rows choose their work with `notRemoved` and never write
   `removed_at`. Examples: M1-06's re-resolution of `legislator_id`, and M3's text fetch and summaries.
5. **Why a removal does not cascade to children:**
   - "Removed" keeps one meaning: vanished from its own set.
   - A vote that returns comes back whole, because its positions were never touched.
   - Readers must join the parent for summaries anyway.
   - A cascading mark would need its own restore path, and it could not tell "removed with the parent"
     from "removed on its own".

### 4.7 Readers that must adopt `notRemoved`, per design

**M1-07 lookup** (its §4.1 steps 4.7 and 5):

| Query | Change |
|---|---|
| `findCurrentLegislators` (terms ⋈ legislators) | `and notRemoved(terms)` |
| `listRecentSponsorships` (sponsorships ⋈ bills) | `and notRemoved(sponsorships)` |
| `listRecentVotePositions` (vote_positions ⋈ votes ⟕ bills) | `notRemoved(votePositions)` in `where`; `notRemoved(votes)` in the join |
| `findDistrictsByCodes` | none: districts are not removable |
| `lookupLegislatorsForDistricts` | none inside; M2's caller reads `subscriber_districts` with `notRemoved` |

M1-07's §8.5 integration tests each gain one case:
- a removed term is not current and does not make the roster look overfull;
- a vanished sponsorship is not listed;
- a removed position is not listed;
- a position on a removed vote is not listed.

**M1-08 `just qa`** (its design is not written yet):
- **Per-table counts.** For each table from `listRemovableTables()`, report live and removed rows
  (`count(*) filter (where removed_at is null)` and `… is not null`), e.g.
  `sponsorships  2,114 live  37 removed`.
- **Unresolved voters and sponsors.** Count only live rows under live parents. An Indiana voter re-keyed
  from `name:…` to a person id leaves a removed, unresolved row behind, and that row must not count.
- **Bills without versions** means bills with no live version. **Votes without bills** counts live votes
  only.
- **Suggested:** rows removed since the previous run, per table, to show upstream churn. M1-08 decides.
- **"Re-running every ingest command is a no-op"** now means the live and the removed counts are both
  unchanged, and each run's `ingest_runs.counts` shows `removed 0, restored 0`.

**M1-04:**
- `reader.hydratedIndianaPairs`: live sponsorships only. Otherwise a returning Indiana cosponsorship
  would look present and the refresh would be skipped.
- `reader.hydrationCandidates`: the text-missing tier means no live version; "exists vote" means a live
  vote; "Indiana primary sponsorship" means a live one.
- The stored partial sponsorships behind `isStoredChildSetEqual`: live only. A mapped key that matches
  only a removed row must compare unequal, so the write path restores it.
- The stored `congress:c` terms, `reader.trackedMembers` (if it reads `terms`) and
  `storedHouseVotes`: live only.

**M1-05:** `findKnownSenateVotes` and the position re-resolution queries: live only.

**M1-06:**
- `readExistingBillState`: vote hashes from live votes; sticky resolutions from live positions.
- `reresolveUnresolved`: live positions and sponsorships under live votes.
- Term reconciliation reads: live only.

**M2 to M4:** every page and digest query. M3 picks only live versions and votes to summarize. The
digest reads a subscriber's live districts.

### 4.8 Permitted hard deletes, and where they live

| Delete (CLAUDE.md) | Home | Statement |
|---|---|---|
| Expired magic-link tokens | M2's subscription package, as one function, e.g. `purgeExpiredMagicLinkTokens(executor, now)`. M5 schedules it | `delete from magic_link_tokens where expires_at < $1` |
| Account-deletion requests | M2's subscription package, e.g. `deleteSubscriberAccount(executor, subscriberId)` | `delete from subscribers where id = $1`. The FK cascades remove `subscriber_districts` (removed rows included), `magic_link_tokens` and `sends` |
| Test databases | `src/testing/test-database.ts` (`truncateAllTables`), `src/database-admin.ts` (`dropDatabase`, `recreateDatabase`), `src/reset.ts` (`just db-reset`), and test code | truncate, drop database, and deletes inside tests |

Each production delete is one named function, and its JSDoc cites the CLAUDE.md exception. After this
card, `src/loaders/` contains no delete at all.

The reviewer checks this with `rg -n -i 'delete from|\.delete\(' packages/*/src --glob '!**/*.test.ts'`.
Every hit must be one of the homes above, or a `Map`/`Set` method. After this card there are none.

### 4.9 Addenda to M1-04 to M1-07 (AC 6; the orchestrator writes them)

**M1-04:**
- §4.2 step 3.4.1 becomes the terms recipe in §4.5.
- The §4.3 to §4.5 tallies change from `deleted` to `removed` plus `restored`.
- Three §6.2 rows change:
  - `sponsorships`: "Withdrawn/removed rows deleted" becomes "marked removed".
  - `bill_versions`: "deleted, and its summaries cascade" becomes "marked removed; its summaries stay
    attached and return with the version".
  - `terms`: "scoped delete" becomes "scoped `markRowsRemoved`".
- Readers change as listed in §4.7.

**M1-05:**
- Position tallies use `removedCount`.
- Keep `knownMissingFromMenu` as it is: the vote stays live and a warning is logged. The Senate menu is
  an index, not the record. A vote missing from the menu has not vanished from the source, so it is not
  marked.
- Readers change as listed in §4.7.

**M1-06:**
- §4.3 step 6.3 becomes the votes recipe in §4.5.
- `ChildSetCounts.deleted` becomes `removed` plus `restored`, and `votesDeleted` becomes `votesRemoved`
  plus `votesRestored`.
- The `votes` row in §6.1 changes from "the per-bill delete removes the stale row" to "marks it removed;
  readers never count it". This answers open question 4.
- Its custom term SQL (`insert … on conflict … do update set end_on = null`) must also set
  `removed_at = null`, or move to `upsertByNaturalKey`. That way "a write asserts presence" holds for
  every writer.
- Readers change as listed in §4.7.

**M1-07:**
- The queries and tests change as listed in §4.7.
- M1-07 itself still has no schema change.

**Overlap with M1-09:**
- This card settles M1-09's "summaries cascade" decision: summaries stay attached.
- Both cards edit `conflict-update.ts` and the JSDoc of `replaceChildSet`. Land M1-10 first and rebase
  M1-09 onto it. Its insert-only placeholder item then concerns only non-removable tables, and its
  READ COMMITTED sentence goes into the rewritten JSDoc.

## 5. Error taxonomy

Every new failure is a programmer error. Each one throws the existing `InvalidLoaderArgumentError`
(`DB_INVALID_LOADER_ARGUMENT`) before any statement runs. There are no typed results, because nothing
here is an expected outcome, and there are no new error classes or codes.

| Condition | Raised by | Message (shape) |
|---|---|---|
| A row sets `removedAt` (any value, null included) | `replaceChildSet`, `upsertBySourceKey`, `upsertByNaturalKey` | `Row 3 for "votes" sets "removedAt", which the loaders maintain: leave it out (a row passed to a loader is live)` |
| `removedAt` is listed in `managedColumns` | the three upserts, through `resolveManagedColumns` | existing: `"removedAt" in managedColumns is maintained by the loader itself and cannot be managed` |
| The table has no `removed_at` | `replaceChildSet` (its types normally prevent this), `markRowsRemoved` | `"legislator_identifiers" has no removed_at column, so its rows cannot be marked removed (design rule 6)` |
| The scope is empty | `markRowsRemoved` | `markRowsRemoved on "votes" needs at least one scope condition` |
| A scope or key column belongs to another table | `markRowsRemoved` | existing `findColumnEntry` message |
| A scope value is null or undefined | `markRowsRemoved` | `Scope condition on "votes"."bill_id" needs a value: null never matches with =` |

These errors are unchanged: `ChildParentMismatchError`, `DuplicateKeyInBatchError`, and
`UpsertRowMissingError`. The last is still thrown inside the transaction, so the marks and restorations
roll back with everything else.

**Postgres errors: none new.** Soft deletes cannot cause unique violations, because a row is restored in
place under unchanged constraints. `legislator_identifiers` is the one table where a hidden row could
raise one, through its global `unique (scheme, value)`, and that is why it is excluded (§1.1).

**Atomicity.** `replaceChildSet` still runs in one transaction. A failure at any step rolls back the
removal marks and the restorations together with the writes. A caller that passes its own transaction
still gets all-or-nothing with the parent upsert.

## 6. Idempotency, rate limits, and retries

**What "a re-run changes nothing" means now.** The live rows, the removed rows, every id and every
`removed_at` instant stay the same, and no new row version is written.

- **The same set, replaced twice.** In the second call:
  - Step 4 of §4.1 matches nothing. Removed rows fail `removed_at is null`, and every live row is kept.
  - Step 5 finds nothing.
  - Step 6 skips every row, because `setWhere` is false.

  So `removedCount` and `restoredCount` are 0, every row is `unchanged`, and `xmin` is unchanged on
  every row, removed rows included.
- **`removed_at` is the moment the row first vanished.** Later replacements leave it alone.
- **A restore is idempotent.** Once restored, the row is live, and the next identical run reports it
  `unchanged`.
- **`markRowsRemoved` twice.** The second call marks nothing.
- **`updated_at`** (on `bill_versions`, `votes` and `terms`) is stamped when a row is removed or
  restored, and never on a no-op. It still means "the last time a loader wrote this row".
- **Flapping.** Some sources drop a row and re-add it on alternate runs. Each flip writes one row
  version and keeps the id, and QA's "removed since the last run" makes the pattern visible.

**Concurrency: the guarantees are unchanged.**
- **`replaceChildSet` still takes the child-set advisory lock** before it touches any child, for the
  same reason as before. The stale-row UPDATE locks rows that another replacement keeps, while that
  replacement's upsert needs rows this one marks. That crosses the lock order exactly as the DELETE did.
  Serializing also still leaves exactly one call's set live, never a union of both. The existing
  deadlock test keeps its shape (§8.3).
- **The restore happens inside the sorted upsert statement.** All three loaders therefore still lock
  conflicting rows in conflict-key order. The pre-reads are plain SELECTs and take no row locks. A
  separate restore UPDATE would lock rows in scan order and break that guarantee (§9).
- **Marking takes `FOR NO KEY UPDATE`**, not DELETE's `FOR UPDATE`. Inserting a row that references a
  child being removed (a summary under a version, a position under a vote) no longer waits for it.
- **`markRowsRemoved` takes no lock of its own.** Callers serialize: ingest commands hold per-scope
  locks, and M1-09 tracks M1-06's.
- **Retries.** The contract that callers running loaders concurrently on overlapping keys retry on
  SQLSTATE 40P01/40001 is unchanged. The guarantees hold under READ COMMITTED, the default and what
  ingest uses; M1-09 will state this in the JSDoc.

**Rate limits:** none apply, because nothing here makes HTTP requests. **Retries:** the loaders never
retry; commands retry as their own designs specify.

## 7. Configuration

None: no environment variables, CLI flags or tunables. `removed_at` uses the database clock, the
transaction's `now()`, just like `updated_at`. `REMOVED_AT_COLUMN_KEY` is a code constant, not
configuration. There are no new dependencies.

## 8. Test plan

Every test runs against Postgres except the unit tests in `*.test.ts`. There are no HTTP fixtures to
record (§8.4).

### 8.1 Acceptance criteria → tests

| AC | Tests | Kind |
|---|---|---|
| **1.** `removed_at` on the chosen tables and nowhere else | `schema-conformance.acceptance.integration.test.ts`: seven table specs gain `{ name: 'removed_at', dataType: 'timestamp with time zone', nullable: true }` with no default. Its existing "column exists but is not in the design" check proves no other table has the column, `legislator_identifiers` included. `removable-table.test.ts`: `listRemovableTables()` returns exactly the seven | integration, unit |
| **1.** Migration is additive, applied and ordered | `migrations.integration.test.ts`: two migrations applied, and re-applying them is a no-op. Every statement in `0001_soft_deletes.sql` matches `ALTER TABLE "<t>" ADD COLUMN "removed_at" timestamp with time zone`. Journal `when` values strictly increase. No index definition mentions `removed_at`, which pins §1.1's decision. `migration-and-scripts.acceptance…`: two migrations, and every journal entry's SQL is committed | integration |
| **2.** Stale children get `removed_at = now()`, only while it is null | §8.2 `replace-child-set.soft-delete…` cases 1, 2, 14 | integration |
| **2.** Reappearing rows are restored with outcome `restored` | cases 4 to 7 and 9 | integration |
| **2.** `removedCount`/`restoredCount` replace `deletedCount` | cases 1 to 4 and the updated tests (§8.3). `tsc` proves `deletedCount` no longer exists | integration, typecheck |
| **2.** No `DELETE` remains in the loaders | Every new soft-delete test runs inside `withDeletesForbidden`, so any DELETE on those tables fails the test, even one that matches no row. `forbid-deletes.integration.test.ts` proves the helper fires. The reviewer greps as well (§8.5) | integration, review |
| **3.** The read helper exists and excludes removed rows | `removable-table.test.ts`: the rendered SQL and the type guard. `removable-table.integration.test.ts`: live-only results, a join through a removed vote, an aliased table | unit, integration |
| **3.** The design lists the future queries and cross-references `lookup` and `qa` | §4.7, checked in design review and carried into the addenda (AC 6) | review |
| **4.** The convention is documented | Review checklist: the §1.3 edits are present in CLAUDE.md and schema.md | review |
| **5.** Replace twice is a no-op | case 3, plus the updated idempotency tests (§8.3) | integration |
| **5.** Remove then reappear restores the same row id | case 4; `upsert-by-source-key.soft-delete…` case 1 (votes); `upsert-by-natural-key.soft-delete…` case 1 (terms) | integration |
| **5.** The helper excludes removed rows | `removable-table.integration.test.ts` | integration |
| **5.** Unique constraints hold across removal and restoration | case 10; the votes and terms cases above assert one row per key | integration |
| **5.** Concurrency is unchanged and the advisory lock is still taken | case 11, plus the updated deadlock test (§8.3) | integration |
| **5.** `just check` is green; drizzle-kit shows no diff | the full suite; the manual `generate` check (§8.5) | suite, manual |
| **6.** The M1-04 to M1-07 addenda | Written by the orchestrator; §4.9 provides the content | — |

### 8.2 New tests

**`src/removable-table.test.ts`** (unit)
- `listRemovableTables()` returns these names, sorted: `bill_actions, bill_versions, sponsorships,
  subscriber_districts, terms, vote_positions, votes`.
- `isRemovableTable` is false for `legislators`, `bills`, `legislatorIdentifiers`, `summaries`,
  `subscribers`, `sends` and `magicLinkTokens`.
- `notRemoved(sponsorships)` renders `"sponsorships"."removed_at" is null` (checked with
  `new PgDialect().sqlToQuery`).

**`src/loaders/upsert-outcome.test.ts`** (unit, extended)
- `restored` is counted.
- `countChildSetOutcomes` adds `removed`.
- An empty load gives all zeros, with all five keys present.

**`src/loaders/loader-validation.soft-delete.test.ts`** (unit; uses round 2's `untouchableExecutor`,
which proves validation runs before the executor is touched)
- Each of the three upserts and `replaceChildSet` rejects a row with `removedAt: new Date()` and a row
  with `removedAt: null`.
- Each rejects `removedAt` in `managedColumns`.
- `replaceChildSet` and `markRowsRemoved` reject `legislatorIdentifiers` (passed through a cast).
- `markRowsRemoved` rejects an empty scope (cast), a column from another table, and `value: null`
  (cast).

**`src/testing/forbid-deletes.integration.test.ts`**
- Inside `withDeletesForbidden`, a DELETE that matches no row fails.
- TRUNCATE still works.
- After the helper returns, and after it throws, `pg_trigger` has none of its triggers and its function
  is gone.

**`src/loaders/mark-rows-removed.integration.test.ts`** (runs inside `withDeletesForbidden(['votes', 'terms'])`)
1. It marks the live rows in scope that are not kept, and returns their keys. Kept rows and rows out of
   scope (another bill, another source) are untouched.
2. `removed_at` equals the caller transaction's `now()` and is the same for every marked row.
   `updated_at` is stamped.
3. Rows already removed keep their `removed_at` and their `xmin`. A second identical call returns `[]`.
4. Empty `keepKeys` marks every live row in scope.
5. With the M1-04 terms recipe (scope `legislatorId` + `sourceRef`, `keyColumn: terms.id`), exactly the
   unmatched term is marked.

**`src/loaders/replace-child-set.soft-delete.integration.test.ts`** (sponsorships and bill_versions;
every case runs inside `withDeletesForbidden`)
1. Stale children are marked, not deleted. The row count is unchanged, the stale rows' `removed_at`
   equals the transaction's `now()`, and `removedCount` equals the number marked.
2. The mark is set only while null. A removed child keeps its first `removed_at` and its `xmin` through
   two more replacements that omit it, and `removedCount` is 0 both times.
3. Replacing twice is a no-op. The second call has `removedCount` 0, `restoredCount` 0, and every row
   `unchanged`. `xmin` and `updated_at` are unchanged on every row, live or removed.
4. Remove, then reappear. The row keeps its id, its outcome is `restored`, `removed_at` is null, and
   `restoredCount` is 1.
5. A child that reappears unchanged is `restored`, not `unchanged`, so the unchanged-row skip never
   hides a removed row. It is written once (`xmin` changes).
6. A child that reappears changed is `restored`, and its managed column is updated in the same write. An
   unmanaged column (`bill_versions.text_content`) keeps its stored value.
7. In insert-only mode (`managedColumns: []`) the child is `restored`, and every other column stays as
   stored. `updated_at` is stamped on `bill_versions`.
8. `updated_at` is stamped on removal and on restoration for `bill_versions`. `sponsorships`, which has
   no `updated_at`, is unaffected.
9. A mixed batch across chunks (`maxRowsPerStatement: 2`) reports `inserted`, `updated`, `unchanged`
   and `restored`, in input order.
10. Unique constraints hold. A raw insert of a removed row's `(bill_id, source_key)` fails with 23505
    (`expectConstraintViolation`). After remove, restore, remove, restore, there is exactly one row per
    key, with its original id.
11. The advisory lock is still taken. `runWritersBehindLocks` runs with a lock stage
    `select pg_advisory_xact_lock(CHILD_SET_ADVISORY_LOCK_NAMESPACE, computeChildSetLockKey('sponsorships', billId))`.
    The writer is observed blocked, and it completes once the holder commits.
12. When a caller transaction rolls back, the marks and the restorations roll back with it.
13. Another parent's children, live or removed, are untouched.
14. An empty set marks every live child removed, and nothing is deleted.

**`src/loaders/upsert-by-source-key.soft-delete.integration.test.ts`** (votes)
1. A vote is marked removed with `markRowsRemoved` and then upserted again. It keeps its id, its outcome
   is `restored`, `removed_at` is null, and `updated_at` is bumped. Its positions were never touched, and
   they are visible again through `notRemoved(votes)`.
2. An unchanged payload is still `restored`. In insert-only mode the vote is `restored` and its columns
   stay as stored.
3. A mixed batch across chunks, with two sources, reports outcomes in input order.
4. `legislators`, which is not removable, never reports `restored`, and its results match today's tests.

**`src/loaders/upsert-by-natural-key.soft-delete.integration.test.ts`**
1. A term is marked removed with `markRowsRemoved` and upserted again. The counts include
   `restored: 1`, and the id is the same.
2. The M2 `subscriber_districts` recipe from §4.5, inside `withDeletesForbidden`:
   - Start with four live rows.
   - Re-enter an address with one district changed. The counts are `{ inserted: 1, unchanged: 3,
     restored: 0, updated: 0 }`, and one row is removed.
   - Move back. The counts are `{ restored: 1, unchanged: 3, … }`, and one row is removed.
   - There are exactly four live rows at every step, and the row count only grows.
3. Tables that are not removable report `restored: 0`.

**`src/removable-table.integration.test.ts`**
- A query with `notRemoved(sponsorships)` returns only live rows.
- The shape of M1-07's position query:
  - A live position on a removed vote is hidden by `notRemoved(votes)` in the join.
  - A removed position on a live vote is hidden by `notRemoved(votePositions)`.
- The helper works with `alias(votes, 'v')`.

### 8.3 Existing tests whose contract changes

These are 40 tests in 12 files. The rest of the existing suite of about 315 tests passes unchanged.

| File | Tests | What changes |
|---|---|---|
| `loaders/replace-child-set.integration.test.ts` | 8 | `deletedCount` becomes `removedCount`, with `restoredCount` added. Three tests change further: "applies a changed set … deletes the rest", "deletes every child when given an empty set" and "touches only the named parent". They now assert the live rows (through `notRemoved`) and that the stale rows still exist with `removed_at` set. The concurrency test compares the **live** set with the second call's rows and still expects removed counts `[1, 2]`. The key the second call keeps is `restored`, because the first call had removed it |
| `loaders/replace-child-set.round2.integration.test.ts` | 2 | `deletedCount` becomes `removedCount`. `enr` still exists, marked removed. `countUpsertOutcomes` gains `restored: 0` |
| `loaders/replace-child-set.acceptance.integration.test.ts` | 5 | A withdrawn cosponsor disappears from the live rows. The empty-set test expects `toEqual({ rows: [], removedCount: 2, restoredCount: 0 })`. The rollback test asserts that C002 is live again (`removed_at` null), because the mark rolled back |
| `loaders/upsert-outcome.test.ts` | 2 | The counts gain `restored` |
| `loaders/upsert-by-natural-key.integration.test.ts`, `.round2.integration.test.ts` | 6 | The count objects gain `restored: 0` |
| `loaders/upsert-by-source-key.round2.integration.test.ts` | 2 | The `countUpsertOutcomes` objects gain `restored: 0` |
| `seed/seed.integration.test.ts`, `seed/seed-all.acceptance.integration.test.ts` | 6 | The `SeedReport` counts gain `restored: 0` |
| `migrations.integration.test.ts`, `migration-and-scripts.acceptance.integration.test.ts` | 2 | The `__drizzle_migrations` count goes from 1 to 2. The committed-file check covers every journal entry |
| `schema/schema-conformance.acceptance.integration.test.ts` | 7 | Seven table specs gain `removed_at` |
| `loaders/managed-columns.test.ts`, `loaders/loader-validation.round2.test.ts` | — | The lists of loader-owned keys gain `removedAt`. Cases are added and none are removed |

### 8.4 Fixtures

None. The loaders talk only to Postgres, and every test builds its own rows.

### 8.5 Manual and review checks

- After `0001` is committed, `npm run -w @just-us/db generate` must print "No schema changes, nothing to
  migrate". The implementer records this in the log and the tester repeats it. M1-09 will automate it.
- `rg -n -i 'delete from|\.delete\(' packages/db/src/loaders` must print nothing. The repo-wide variant
  in §4.8 may list only the permitted homes.
- `rg -n 'deletedCount' packages docs/design/schema.md` must print nothing.
- The §1.3 doc edits are present.
- `just check` is green.

## 9. Alternatives considered

**How to mark a row**

- **`removed_at timestamptz`: chosen.** It records both the state and the moment the row vanished. That
  moment is what QA needs for "removed since the last run", for diagnosing flapping, and for any later
  "dropped by the source on …" page. CLAUDE.md already names the column.
- **`is_removed boolean`.** It costs the same to filter and index, but it loses the "when". Eight bytes
  against one does not matter at this scale.
- **A `status` enum** (`live | removed`). There are only two states, and the timestamp already carries
  both of them plus the time.

**Where removed rows live**

- **In place, in the same table: chosen.** A reappearing row is restored with its id, so summaries,
  positions and every reference built on that id survive.
- **A history or audit table** (`<table>_history`, or one generic `removed_rows(table, row jsonb,
  removed_at)`, written just before the delete).
  - For: readers of the main tables need no filter.
  - Against: a reappearing row is inserted again with a new id. Summaries lose their version, positions
    lose their vote, and every id-based reference breaks. That is M1-09's cascade problem again, and
    "restore" becomes a new row plus a lookup in the archive.
  - Against: it needs triggers or a second write path per table.
  - Against: a JSON archive drops types and constraints.
  - The convention asks for restore in place.
- **Postgres temporal or system-versioned tables.**
  - PostgreSQL 17 has no SQL:2011 system versioning. The `temporal_tables` extension is written in C,
    and managed hosts may not offer it. PG 18's `WITHOUT OVERLAPS` / `PERIOD` covers application-time
    keys, not system history.
  - It would version every column change, which is more than asked (column history is a non-goal), and
    it doubles the writes.
  - Readers would still need a "current row" filter for rows that vanished.
  - Heavyweight, dependent on the host, and it answers a different question.

**How readers skip removed rows**

- **The `notRemoved(table)` predicate, a written rule, and a removed-row case in each reader's tests:
  chosen.**
- **Views** (`live_sponsorships`, …) would make readers safe by default. But a view's `select *` is
  expanded when the view is created, so a column added later silently does not appear until the view is
  recreated. drizzle-kit would not notice, because the view's text has not changed. That makes seven
  views to keep in step with every future migration, and joins would still need the parent rule. Revisit
  if a reader forgets the filter in practice.
- **Row-level security** would need a separate role for the loaders, which must see removed rows in
  order to restore them. It adds role management to every connection.

**Constraints and indexes**

- **Plain unique constraints: chosen.** They are what makes restore in place work.
- **Partial unique indexes `where removed_at is null`** instead of the plain constraints would let a
  reappearing key insert a new row beside its removed self. Ids would not be stable, and restoring would
  need a lookup. `legislator_identifiers` is the one table whose global key would need partial
  uniqueness, which is part of why it is excluded.
- **Partial indexes `where removed_at is null` now:** rejected in §1.1 until the data says otherwise.

**Loader mechanics**

- **Restore inside the sorted upsert, and label with a pre-read: chosen.**
- **A separate `UPDATE … set removed_at = null` before the upsert.** RETURNING would give an exact
  `restored` label with no pre-read. But the UPDATE locks rows in scan order and the upsert then locks in
  key order, so two writers can deadlock. That breaks the loaders' lock-order guarantee. A restored row
  whose columns changed would also be written twice.
- **Reading `restored` from the upsert's RETURNING alone.** PG 17 cannot return old values (`RETURNING
  old.*` arrives in PG 18). The subquery-on-its-own-table trick depends on subtle snapshot behaviour. Use
  the pre-read now and switch in PG 18 (M1-09).
- **Cascading the mark to children.** See §4.6, item 5.
- **Generalizing `replaceChildSet`** to tables without an id and to multi-column scopes, to cover terms,
  votes per bill and subscriber districts. Its result type carries per-row ids, and the scopes of votes
  and terms are not a single parent column. `markRowsRemoved` plus the upserts compose the same
  semantics with less surface.

**Which tables**

- **Leave `terms` out, and keep M1-04's delete as an exception.** CLAUDE.md's list of permitted deletes
  does not include source corrections. Closing a wrong term with `end_on` instead would invent history.
- **Include `legislator_identifiers`, as the card lists it.** See §1.1: there is no writer, and it would
  need a constraint change that is not additive. See open question 1.

## 10. Open questions for Dakota

1. **The table list in AC 1.** The card lists `legislator_identifiers` and not `terms`. This design
   does the reverse.
   - `terms` gains `removed_at`. M1-04 (approved) deletes a member's corrected `congress:c` terms, and
     CLAUDE.md requires a mark instead.
   - `legislator_identifiers` does not, for two reasons. First, no writer removes identifiers: all three
     ingest designs upsert them, and M1-05 "never plans a delete". Second, its global
     `unique (scheme, value)` would be held by removed rows that no reader can see, so M1-05's
     reassignment of a value would fail with a unique violation. Including it properly means replacing
     that constraint with a partial unique index. That change is not additive and would need its own
     card.

   Recommended: amend AC 1 to "`bill_actions`, `bill_versions`, `sponsorships`, `vote_positions`,
   `votes`, `terms`, `subscriber_districts`". Is that OK?
